import { countWork } from '../kernel/work-observer';
import { validateWallFirstLayoutStructure } from '../wall/codec/document';
import type {
	LayoutDocument,
	LayoutDocumentWallFirst,
	LayoutLevelProjection,
	LayoutRegion,
} from '../wall/types';
import type { LayoutDocumentIssue } from '../plan/issue';
import { validateWallFirstTopology } from '../topology/wall-first';
import {
	admitRegionGeometry,
	regionOverlapIssue,
	voidConsumptionIssues,
	type RegionGeometryCandidate,
} from '../room/region-validation';
import { compiledLayoutVoids, voidsTargetingRegion } from '../geometry/voids';
import type { SurfaceVoid } from '../geometry/surface-stage/types';
import type { WallFirstLayoutValidationResult } from '../wall/codec/schema';
import { layoutDimensionLimitIssues } from '../geometry/limits';
import { projectLevel } from './projection';
import { validateLayoutDocument } from './document-gate';
import {
	createGateStructureState,
	incrementalStructure,
	isIncrementalLayoutCandidate,
	type GateStructureCounters,
	type GateStructureState,
} from './document-gate-incremental';

/**
 * The incremental document gate (§4.2).
 *
 * The full gate is the reference implementation. This session keeps the last
 * admitted document's per-document index and per-Level projection, then:
 *
 * - steps 1–5 reuse unchanged records and check only changed records against
 *   the retained ID/reference index; malformed typed records fall back to the
 *   full structural reader;
 * - step 6 is reused **by projection identity** when a Level's projected
 *   records are the same authored objects as last time;
 * - step 7 re-admits only changed Regions and compares only pairs that touch a
 *   changed Region. A datum edit changes every Region on that Level, so its
 *   band neighbours are compared again.
 *
 * The session is deliberately opt-in. `validateLayoutDocument` remains the one
 * untrusted-input gate; callers that hold a stored `LayoutDocument` and apply
 * splice/planner edits can retain this state across candidates. It never
 * mutates the input and never accepts a projection as a document.
 */
export type LayoutDocumentGateStats = {
	readonly fullCalls: number;
	readonly incrementalCalls: number;
	readonly levelsReused: number;
	readonly levelsEvaluated: number;
	readonly regionsReused: number;
	readonly regionsEvaluated: number;
	readonly regionPairsCompared: number;
	readonly recordsParsed: number;
	readonly recordsReused: number;
	readonly idsChecked: number;
	readonly levelsChecked: number;
	readonly wallPairsChecked: number;
	readonly indexRecords: number;
	readonly referencesChecked: number;
	readonly roomsChecked: number;
	readonly openingsChecked: number;
	readonly objectsChecked: number;
	readonly regionsChecked: number;
	readonly voidsChecked: number;
	readonly ownershipJunctionsChecked: number;
	readonly roundRoomsChecked: number;
	readonly fallbacks: number;
};

export type LayoutDocumentGateSession = {
	/** Admit a stored document. The first call is full; later calls are incremental. */
	validate(document: LayoutDocument): WallFirstLayoutValidationResult;
	/** A snapshot of deterministic work performed by this session. */
	stats(): LayoutDocumentGateStats;
	/** Drop retained state, e.g. when the project epoch changes. */
	reset(): void;
};

type ProjectionSnapshot = Pick<
	LayoutLevelProjection,
	'junctions' | 'walls' | 'rooms' | 'openings' | 'objects' | 'regions'
>;

type LevelCache = {
	readonly projection: ProjectionSnapshot;
};

type RegionCache = {
	readonly region: LayoutRegion;
	readonly elevation: number;
	readonly candidate: RegionGeometryCandidate;
	/** The explicit target voids the material was evaluated with, by identity. */
	readonly voids: readonly SurfaceVoid[];
};

/** Compiled voids are memoised per record, so element identity is equality. */
function sameVoids(left: readonly SurfaceVoid[], right: readonly SurfaceVoid[]): boolean {
	return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

type SessionState = {
	readonly levels: Map<string, LevelCache>;
	readonly regions: Map<string, RegionCache>;
	readonly structure: GateStructureState;
};

const ZERO_STATS: LayoutDocumentGateStats = {
	fullCalls: 0,
	incrementalCalls: 0,
	levelsReused: 0,
	levelsEvaluated: 0,
	regionsReused: 0,
	regionsEvaluated: 0,
	regionPairsCompared: 0,
	recordsParsed: 0,
	recordsReused: 0,
	idsChecked: 0,
	levelsChecked: 0,
	wallPairsChecked: 0,
	indexRecords: 0,
	referencesChecked: 0,
	roomsChecked: 0,
	openingsChecked: 0,
	objectsChecked: 0,
	regionsChecked: 0,
	voidsChecked: 0,
	ownershipJunctionsChecked: 0,
	roundRoomsChecked: 0,
	fallbacks: 0,
};

function projectionSnapshot(projection: LayoutLevelProjection): ProjectionSnapshot {
	return {
		junctions: projection.junctions,
		walls: projection.walls,
		rooms: projection.rooms,
		openings: projection.openings,
		objects: projection.objects,
		regions: projection.regions,
	};
}

function sameRecords<T>(left: readonly T[], right: readonly T[]): boolean {
	if (left === right) return true;
	if (left.length !== right.length) return false;
	for (let index = 0; index < left.length; index += 1) {
		if (left[index] !== right[index]) return false;
	}
	return true;
}

function sameProjection(left: ProjectionSnapshot, right: ProjectionSnapshot): boolean {
	return (
		sameRecords(left.junctions, right.junctions) &&
		sameRecords(left.walls, right.walls) &&
		sameRecords(left.rooms, right.rooms) &&
		sameRecords(left.openings, right.openings) &&
		sameRecords(left.objects, right.objects) &&
		sameRecords(left.regions, right.regions)
	);
}

function levelElevations(document: LayoutDocumentWallFirst): Map<string, number> {
	return new Map(document.levels.map((level) => [level.id, level.elevation] as const));
}

/**
 * Admit the Regions G5 has not seen, then compare only pairs that reach a new or
 * changed Region. Bands are world bands, so a Level datum edit re-tests exactly
 * that Level's Regions against the neighbours they can now reach.
 */
function incrementalRegionIssues(
	document: LayoutDocumentWallFirst,
	previous: SessionState | null,
): {
	issues: LayoutDocumentIssue[];
	caches: Map<string, RegionCache>;
	counts: { reused: number; evaluated: number; pairsCompared: number };
} {
	const elevations = levelElevations(document);
	const voids = compiledLayoutVoids(document);
	const issues: LayoutDocumentIssue[] = [];
	const caches = new Map<string, RegionCache>();
	const candidates: RegionGeometryCandidate[] = [];
	const changed = new Set<number>();
	let reused = 0;
	let evaluated = 0;
	for (const [index, region] of document.regions.entries()) {
		const elevation = elevations.get(region.levelId) ?? 0;
		const targeting = voidsTargetingRegion(voids, region.id);
		const retained = previous?.regions.get(region.id);
		if (
			retained &&
			retained.region === region &&
			retained.elevation === elevation &&
			sameVoids(retained.voids, targeting)
		) {
			const candidate =
				retained.candidate.index === index ? retained.candidate : { ...retained.candidate, index };
			caches.set(region.id, { ...retained, candidate });
			candidates[index] = candidate;
			reused += 1;
			continue;
		}
		countWork('validation:gate:region-evaluated');
		evaluated += 1;
		changed.add(index);
		const admission = admitRegionGeometry(
			region,
			index,
			(levelId) => elevations.get(levelId) ?? 0,
			targeting,
		);
		issues.push(...admission.issues);
		if (!admission.candidate) continue;
		caches.set(region.id, {
			region,
			elevation,
			candidate: admission.candidate,
			voids: targeting,
		});
		candidates[index] = admission.candidate;
	}
	countWork('validation:gate:region-reused', reused);

	// A vertical-band sweep, not every pair: a changed Region is compared only
	// with candidates whose world band it actually reaches. Active candidates are
	// sorted by band start, so a tall Region does not make every later pair run.
	const ordered = candidates.filter((candidate): candidate is RegionGeometryCandidate =>
		Boolean(candidate),
	);
	ordered.sort((a, b) => a.band[0] - b.band[0] || a.index - b.index);
	let pairsCompared = 0;
	const pairIssues: Array<{
		issue: LayoutDocumentIssue;
		first: number;
		second: number;
	}> = [];
	let active: RegionGeometryCandidate[] = [];
	for (const current of ordered) {
		active = active.filter((candidate) => candidate.band[1] > current.band[0]);
		for (const previous of active) {
			if (!changed.has(previous.index) && !changed.has(current.index)) continue;
			pairsCompared += 1;
			const first = previous.index < current.index ? previous : current;
			const second = first === previous ? current : previous;
			const issue = regionOverlapIssue(first, second);
			if (issue) pairIssues.push({ issue, first: first.index, second: second.index });
		}
		active.push(current);
	}
	pairIssues.sort((a, b) => a.second - b.second || a.first - b.first);
	for (const pair of pairIssues) issues.push(pair.issue);
	countWork('validation:gate:region-pairs', pairsCompared);
	return { issues, caches, counts: { reused, evaluated, pairsCompared } };
}

function seedState(document: LayoutDocument, parsed: LayoutDocument): SessionState {
	const levels = new Map<string, LevelCache>();
	for (const level of parsed.levels) {
		levels.set(level.id, { projection: projectionSnapshot(projectLevel(parsed, level.id)) });
	}
	const elevations = levelElevations(parsed);
	const compiledVoids = compiledLayoutVoids(parsed);
	const regions = new Map<string, RegionCache>();
	for (const [index, region] of parsed.regions.entries()) {
		const targeting = voidsTargetingRegion(compiledVoids, region.id);
		const admission = admitRegionGeometry(
			region,
			index,
			(levelId) => elevations.get(levelId) ?? 0,
			targeting,
		);
		if (admission.candidate) {
			regions.set(region.id, {
				region,
				elevation: elevations.get(region.levelId) ?? 0,
				candidate: admission.candidate,
				voids: targeting,
			});
		}
	}
	return { levels, regions, structure: createGateStructureState(document, parsed) };
}

function structureCounters(counters: GateStructureCounters): Partial<LayoutDocumentGateStats> {
	return {
		recordsParsed: counters.recordsParsed,
		recordsReused: counters.recordsReused,
		idsChecked: counters.idsChecked,
		levelsChecked: counters.levelsChecked,
		wallPairsChecked: counters.wallPairsChecked,
		indexRecords: counters.indexRecords,
		referencesChecked: counters.referencesChecked,
		roomsChecked: counters.roomsChecked,
		openingsChecked: counters.openingsChecked,
		objectsChecked: counters.objectsChecked,
		regionsChecked: counters.regionsChecked,
		voidsChecked: counters.voidsChecked,
		ownershipJunctionsChecked: counters.ownershipJunctionsChecked,
		roundRoomsChecked: counters.roundRoomsChecked,
	};
}

/** Create one retained gate for a sequence of stored Layout documents. */
export function createLayoutDocumentGateSession(): LayoutDocumentGateSession {
	let state: SessionState | null = null;
	let stats: LayoutDocumentGateStats = ZERO_STATS;

	function record(next: Partial<LayoutDocumentGateStats>): void {
		stats = {
			fullCalls: stats.fullCalls + (next.fullCalls ?? 0),
			incrementalCalls: stats.incrementalCalls + (next.incrementalCalls ?? 0),
			levelsReused: stats.levelsReused + (next.levelsReused ?? 0),
			levelsEvaluated: stats.levelsEvaluated + (next.levelsEvaluated ?? 0),
			regionsReused: stats.regionsReused + (next.regionsReused ?? 0),
			regionsEvaluated: stats.regionsEvaluated + (next.regionsEvaluated ?? 0),
			regionPairsCompared: stats.regionPairsCompared + (next.regionPairsCompared ?? 0),
			recordsParsed: stats.recordsParsed + (next.recordsParsed ?? 0),
			recordsReused: stats.recordsReused + (next.recordsReused ?? 0),
			idsChecked: stats.idsChecked + (next.idsChecked ?? 0),
			levelsChecked: stats.levelsChecked + (next.levelsChecked ?? 0),
			wallPairsChecked: stats.wallPairsChecked + (next.wallPairsChecked ?? 0),
			indexRecords: next.indexRecords ?? stats.indexRecords,
			referencesChecked: stats.referencesChecked + (next.referencesChecked ?? 0),
			roomsChecked: stats.roomsChecked + (next.roomsChecked ?? 0),
			openingsChecked: stats.openingsChecked + (next.openingsChecked ?? 0),
			objectsChecked: stats.objectsChecked + (next.objectsChecked ?? 0),
			regionsChecked: stats.regionsChecked + (next.regionsChecked ?? 0),
			voidsChecked: stats.voidsChecked + (next.voidsChecked ?? 0),
			ownershipJunctionsChecked:
				stats.ownershipJunctionsChecked + (next.ownershipJunctionsChecked ?? 0),
			roundRoomsChecked: stats.roundRoomsChecked + (next.roundRoomsChecked ?? 0),
			fallbacks: stats.fallbacks + (next.fallbacks ?? 0),
		};
	}

	function counted(delta: Partial<LayoutDocumentGateStats>): void {
		record(delta);
		for (const [key, value] of Object.entries(delta)) {
			if (value) countWork(`validation:gate:${key}`, value);
		}
	}

	function succeed(document: LayoutDocument): WallFirstLayoutValidationResult {
		return {
			success: true,
			document,
			canonicalJson: `${JSON.stringify(document, null, 2)}\n`,
		};
	}

	return {
		validate(document) {
			if (state === null || !isIncrementalLayoutCandidate(document)) {
				countWork('validation:gate:full');
				const full = validateLayoutDocument(document);
				const levels = Array.isArray(document?.levels) ? document.levels.length : 0;
				const regions = Array.isArray(document?.regions) ? document.regions.length : 0;
				record({ fullCalls: 1, levelsEvaluated: levels, regionsEvaluated: regions });
				if (!full.success) return full;
				state = seedState(document, full.document);
				return full;
			}

			countWork('validation:gate:incremental');
			const structure = incrementalStructure(state.structure, document);
			if (structure.fallback) {
				// A reference cannot be trusted, so this candidate leaves the
				// incremental path entirely. The full gate is the authority.
				counted({ fallbacks: 1, incrementalCalls: 1 });
				countWork('validation:gate:full');
				const full = validateLayoutDocument(document);
				record({
					fullCalls: 1,
					levelsEvaluated: document.levels.length,
					regionsEvaluated: document.regions.length,
				});
				if (full.success) state = seedState(document, full.document);
				return full;
			}
			if (structure.issues.length > 0) {
				counted(structureCounters(structure.counters));
				record({ incrementalCalls: 1 });
				return { success: false, issues: structure.issues };
			}
			const parsed = structure.document!;
			const structureState: GateStructureState = createGateStructureState(document, parsed);
			counted(structureCounters(structure.counters));

			const limitIssues = layoutDimensionLimitIssues(parsed);
			if (limitIssues.length > 0) {
				record({ incrementalCalls: 1 });
				return { success: false, issues: limitIssues };
			}

			let levelsReused = 0;
			let levelsEvaluated = 0;
			for (const [index, level] of parsed.levels.entries()) {
				const projection = projectLevel(parsed, level.id);
				const snapshot = projectionSnapshot(projection);
				const retained = state.levels.get(level.id);
				if (retained && sameProjection(retained.projection, snapshot)) {
					countWork('validation:gate:level-topology-reused');
					levelsReused += 1;
					continue;
				}
				countWork('validation:gate:level-topology-evaluated');
				levelsEvaluated += 1;
				const projected =
					projection === (parsed as unknown)
						? { success: true as const, document: parsed }
						: validateWallFirstLayoutStructure(projection);
				if (!projected.success) {
					record({ incrementalCalls: 1, levelsReused, levelsEvaluated });
					return {
						success: false,
						issues: projected.issues.map((issue) => ({
							path: `$.levels[${index}].projection${issue.path.slice(1)}`,
							code: issue.code,
							message: `Level '${level.id}': ${issue.message}`,
						})),
					};
				}
				const topology = validateWallFirstTopology(projection);
				if (topology) {
					record({ incrementalCalls: 1, levelsReused, levelsEvaluated });
					return {
						success: false,
						issues: [
							{
								path: `$.levels[${index}].${topology.path}`,
								code: topology.code,
								message: `Level '${level.id}': ${topology.message}`,
							},
						],
					};
				}
			}

			const regions = incrementalRegionIssues(parsed, state);
			record({
				incrementalCalls: 1,
				levelsReused,
				levelsEvaluated,
				regionsReused: regions.counts.reused,
				regionsEvaluated: regions.counts.evaluated,
				regionPairsCompared: regions.counts.pairsCompared,
			});
			// An opening may never remove a carrier whole. The full gate owns this
			// pass too; both return the same concatenated issue list, not only the
			// first family, so a candidate with an overlap and a consumed carrier is
			// indistinguishable between the incremental and fresh readers.
			const elevations = levelElevations(parsed);
			const consumed = voidConsumptionIssues(
				parsed.voids,
				parsed.regions,
				(levelId) => elevations.get(levelId) ?? 0,
			);
			if (regions.issues.length > 0 || consumed.length > 0)
				return { success: false, issues: [...regions.issues, ...consumed] };

			state = {
				levels: new Map(
					parsed.levels.map((level) => [
						level.id,
						{ projection: projectionSnapshot(projectLevel(parsed, level.id)) },
					]),
				),
				regions: regions.caches,
				structure: structureState,
			};
			return succeed(parsed);
		},
		stats() {
			return stats;
		},
		reset() {
			state = null;
			stats = ZERO_STATS;
		},
	};
}
