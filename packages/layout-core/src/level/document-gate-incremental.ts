import type { LayoutDocumentIssue } from '../plan/issue';
import type { LayoutDocument, LayoutLevel } from '../wall/types';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION } from '../wall/types';
import { MAX_LAYOUT_DIMENSION_METERS } from '../geometry/limits';
import { parseIdentityLedger, parseLevel } from '../wall/codec/parse-structure';
import { ROOT_KEYS } from '../wall/codec/schema';
import {
	FAMILIES,
	assembleFamilies,
	buildIndex,
	diffFamily,
	emptyCounters,
	parseChanged,
	type Family,
	type GateStructureCounters,
	type GateStructureResult,
	type GateStructureState,
} from './document-gate-index';
import {
	checkChangedReferences,
	checkChangedRest,
	type ChangedCheckContext,
} from './document-gate-changed';

export type {
	GateStructureCounters,
	GateStructureResult,
	GateStructureState,
} from './document-gate-index';
export { createGateStructureState } from './document-gate-index';

const ROOT_KEY_SET = new Set<string>(ROOT_KEYS);
const FAMILY_ARRAYS = [
	'levels',
	'junctions',
	'walls',
	'rooms',
	'openings',
	'objects',
	'regions',
	'voids',
] as const;

/**
 * Cheap shape guard for the retained session. A stored document may still be
 * untrusted JSON at the acceptance boundary: an unknown root key or a missing
 * array must go to the full reader, not make an incremental pass throw. Record
 * keys are not checked here; a changed record is fully parsed in step 1, and an
 * unchanged record was admitted by the previous pass.
 */
export function isIncrementalLayoutCandidate(input: unknown): input is LayoutDocument {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
	const record = input as Record<string, unknown>;
	if (record.units !== 'meters' || record.formatVersion !== LAYOUT_WALL_FIRST_FORMAT_VERSION) {
		return false;
	}
	if (Object.keys(record).some((key) => !ROOT_KEY_SET.has(key))) return false;
	for (const key of FAMILY_ARRAYS) {
		const value = record[key];
		if (!Array.isArray(value)) return false;
		for (const entry of value) {
			if (
				typeof entry !== 'object' ||
				entry === null ||
				typeof (entry as { id?: unknown }).id !== 'string'
			) {
				return false;
			}
		}
	}
	return (
		record.identity === undefined ||
		(typeof record.identity === 'object' && record.identity !== null)
	);
}

/** Steps 1–5 against the changed records and the per-document index. */
export function incrementalStructure(
	state: GateStructureState,
	next: LayoutDocument,
): GateStructureResult {
	const counters = emptyCounters();
	const issues: LayoutDocumentIssue[] = [];
	const result = resultWith(issues, counters);

	const identity = next.identity;
	const previousIdentity = state.previousIdentity;
	let parsedIdentity = state.parsed.identity;
	if (identity !== undefined && identity === previousIdentity && identity !== parsedIdentity) {
		if (!state.identityProof) return fallbackResult(issues, counters);
	}
	if (identity !== previousIdentity && identity !== parsedIdentity) {
		counters.recordsParsed += 1;
		parsedIdentity = parseIdentityLedger(identity, '$.identity', issues) ?? undefined;
		if (identity !== undefined && parsedIdentity === undefined)
			return fallbackResult(issues, counters);
	}
	if (next.units !== 'meters') {
		issues.push({
			path: '$.units',
			code: 'invalid_value',
			message: "Expected units 'meters'",
		});
	}
	if (next.formatVersion !== LAYOUT_WALL_FIRST_FORMAT_VERSION) {
		issues.push({
			path: '$.formatVersion',
			code: 'unsupported_format_version',
			message: `Unsupported Layout formatVersion ${next.formatVersion}`,
		});
	}
	if (issues.length > 0) return result;

	// Step 1/2 — shape and Levels. Levels are a short table, so re-reading it is
	// cheap and keeps elevation order exact; changed records are parsed below.
	const levelDiff = diffFamily(
		state.previousFamilies.levels,
		state.parsed.levels,
		next.levels,
		state.inputProof,
	);
	if (levelDiff.fallback) return fallbackResult(issues, counters);
	const levels = parseChanged(
		levelDiff.parsed,
		levelDiff.change,
		parseLevel,
		'$.levels',
		issues,
		counters,
	) as LayoutLevel[] | undefined;
	if (!levels) return fallbackResult(issues, counters);
	if (levels.length === 0) {
		return resultWith(
			[{ path: '$.levels', code: 'empty_levels', message: 'A Layout needs at least one Level' }],
			counters,
		);
	}
	for (const [index, level] of levels.entries()) {
		counters.levelsChecked += 1;
		if (Math.abs(level.elevation) > MAX_LAYOUT_DIMENSION_METERS) {
			return resultWith(
				[
					{
						path: `$.levels[${index}].elevation`,
						code: 'dimension_out_of_range',
						message: 'Levels stay within ±1000 m.',
					},
				],
				counters,
			);
		}
		if (index > 0 && level.elevation <= levels[index - 1]!.elevation) {
			const previous = levels[index - 1]!;
			return resultWith(
				[
					{
						path: `$.levels[${index}].elevation`,
						code: 'level_order',
						message: `Level '${level.id}' at ${level.elevation} m must be above Level '${previous.id}' at ${previous.elevation} m`,
					},
				],
				counters,
			);
		}
	}
	// Step 1 — every family in authored order, reusing unchanged parsed records.
	const families = assembleFamilies(state, next, levelDiff.change, counters);
	if (!families) return fallbackResult(issues, counters);
	const { junctions, walls, rooms, openings, objects, regions, voids, changes } = families;
	// Build the current index once from canonical records. It is a map, not a
	// validation pass: only the changed records below are checked against it.
	const document: LayoutDocument = {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels,
		junctions,
		walls,
		rooms,
		openings,
		objects,
		regions,
		voids,
		...(parsedIdentity ? { identity: parsedIdentity } : {}),
	};
	const gateIndex = buildIndex(document);
	counters.indexRecords =
		document.levels.length +
		document.junctions.length +
		document.walls.length +
		document.rooms.length +
		document.openings.length +
		document.objects.length +
		document.regions.length +
		document.voids.length;

	// Step 3 — one document-scoped ID ledger. Only IDs introduced by this edit can
	// collide with the retained document; the index holds every current location.
	const changedIdList: string[] = [];
	for (const family of FAMILIES) {
		for (const id of changes[family].changed) changedIdList.push(id);
	}
	const duplicateIssues: Array<{ path: string; code: string; message: string; order: number }> = [];
	const familyOrder: Record<Family, number> = {
		levels: 0,
		junctions: 1,
		walls: 2,
		rooms: 3,
		openings: 4,
		objects: 5,
		regions: 6,
		voids: 7,
	};
	for (const id of changedIdList) {
		counters.idsChecked += 1;
		const locations = gateIndex.idLocations.get(id) ?? [];
		if (locations.length < 2) continue;
		for (const [locationIndex, location] of locations.entries()) {
			if (locationIndex === 0) continue;
			duplicateIssues.push({
				path: location.path,
				code: 'duplicate_id',
				message: `Duplicate Layout id '${id}'`,
				order: familyOrder[location.family] * 1_000_000 + location.index,
			});
		}
	}
	if (duplicateIssues.length > 0) {
		duplicateIssues.sort((a, b) => a.order - b.order);
		for (const issue of duplicateIssues) {
			issues.push({ path: issue.path, code: issue.code, message: issue.message });
		}
		return result;
	}

	const context: ChangedCheckContext = {
		document,
		levels,
		walls,
		rooms,
		openings,
		objects,
		regions,
		voids,
		changes,
		gateIndex,
		previousIndex: state.index,
		counters,
		issues,
	};
	const scopes = checkChangedReferences(context);
	checkChangedRest(context, scopes);

	return { document, issues, counters, fallback: false };
}

function resultWith(
	issues: LayoutDocumentIssue[],
	counters: GateStructureCounters,
): GateStructureResult {
	return { issues, counters, fallback: false };
}

function fallbackResult(
	issues: LayoutDocumentIssue[],
	counters: GateStructureCounters,
): GateStructureResult {
	return { issues, counters, fallback: true };
}
