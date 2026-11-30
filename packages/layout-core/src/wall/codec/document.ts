import { countWork } from '../../kernel/work-observer';
import type { LayoutDocument, LayoutWall, OrientedWallRef } from '../types';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION } from '../types';
import { emptyLayoutIdentityLedger } from '../../plan/identity';
import type { LayoutDocumentIssue } from '../../plan/issue';
import { layoutDimensionLimitIssues } from '../../geometry/limits';
import { parseDocument } from './parse-document';
import { invalidJsonMessage } from './readers';
import type { WallFirstLayoutValidationResult } from './schema';
import { UNITS } from './schema';

/**
 * Build an empty current-format Layout with its reference ledger.
 *
 * The starter document has exactly one Level, whose stable id is `floor`, so a
 * single-Level project keeps the id it had before format 13.
 */
export function createEmptyWallFirstLayoutDocument(): LayoutDocument {
	return {
		units: UNITS,
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor', name: 'Floor', elevation: 0 }],
		junctions: [],
		walls: [],
		rooms: [],
		openings: [],
		objects: [],
		regions: [],
		identity: emptyLayoutIdentityLedger(),
	};
}

/**
 * Strict **structural** read of a format-13 document: steps 1–5 and 7 of the
 * document gate. The per-Level topology pass is `validateLayoutDocument` in
 * `level/document-gate.ts`; this function stays the one shape/identity/reference
 * reader every planner and projection can call without running topology. Final
 * admission, Save/Load and serialization use `validateLayoutDocument` instead.
 *
 * Reference rules enforced here:
 * - IDs are unique across Levels and every family, in one document-scoped
 *  ledger (R1: a per-Level projection cannot catch a cross-Level duplicate);
 * - every Wall references two existing, distinct Junction IDs;
 * - duplicate Walls between the same two Junctions are invalid, except the
 *  exactly-two curved Walls of a two-Wall lens (topology must then prove the
 *  loop closed, simple and bounded);
 * - Room boundary references point at existing Walls; a Room boundary must
 *  not use the same directed Wall ref twice (undirected reuse across two
 *  Rooms is the shared-wall case and stays valid);
 * - openings reference existing Walls (document-global `wallId`);
 * - `LayoutObject.roomId` still references a persistent Room — the optional
 *  semantic association survives the schema change unchanged.
 */
export function validateWallFirstLayoutDocument(input: unknown): WallFirstLayoutValidationResult {
	return readLayoutDocument(input, true);
}

/**
 * Structural read for the full document gate: steps 1–5 and Round
 * certification, **without** physical G5. The gate runs per-Level topology
 * before its own G5 pass, so this function must never report step 7.
 */
export function validateWallFirstLayoutStructure(input: unknown): WallFirstLayoutValidationResult {
	return readLayoutDocument(input, false);
}

function readLayoutDocument(input: unknown, physical: boolean): WallFirstLayoutValidationResult {
	const issues: LayoutDocumentIssue[] = [];
	countWork('validation:layout-document');
	const parsed = parseDocument(input, '$', issues, { physical });
	if (!parsed || issues.length > 0) {
		return { success: false, issues };
	}
	// The unsupported-dimension gate is part of the read contract: an imported
	// source is refused here, before the compiler, Paper drawing or Camera ever
	// samples it. The limit and its measurement live in layout-geometry-limits.
	const limitIssues = layoutDimensionLimitIssues(parsed);
	if (limitIssues.length > 0) {
		return { success: false, issues: limitIssues };
	}

	let memoizedCanonicalJson: string | undefined;
	return {
		success: true,
		document: parsed,
		get canonicalJson(): string {
			if (memoizedCanonicalJson === undefined) {
				memoizedCanonicalJson = JSON.stringify(parsed, null, 2) + '\n';
			}
			return memoizedCanonicalJson;
		},
	};
}

export function parseWallFirstLayoutDocumentJson(json: string): WallFirstLayoutValidationResult {
	try {
		return validateWallFirstLayoutDocument(JSON.parse(json) as unknown);
	} catch (error) {
		return {
			success: false,
			issues: [
				{
					path: '$',
					code: 'invalid_json',
					message: invalidJsonMessage(error, json),
				},
			],
		};
	}
}

/**
 * The canonical *writer* format requirement (S1b).
 *
 * The canonical writers receive canonical current-format state, so a document
 * declaring any other format version rejects fail-closed instead of being
 * persisted as if it were current. This is current-format strictness, not a
 * compatibility branch: the codec recognizes exactly one version, so there is no
 * historical payload that could be rewritten on the way out.
 *
 * Returns `undefined` when the input is not an object at all, so structural
 * validation owns that report.
 */
export function wallFirstCanonicalFormatVersionIssue(
	input: unknown,
): LayoutDocumentIssue | undefined {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
	const declared = (input as { formatVersion?: unknown }).formatVersion;
	if (declared === LAYOUT_WALL_FIRST_FORMAT_VERSION) return undefined;
	return {
		path: '$.formatVersion',
		code: 'unsupported_format_version',
		message: `Canonical Layout Save requires formatVersion ${LAYOUT_WALL_FIRST_FORMAT_VERSION}; got ${String(
			declared,
		)}. Canonical writers never migrate a historical payload.`,
	};
}

/** True when oriented Wall references form one closed chain. */
export function closedBoundaryChains(
	boundary: readonly OrientedWallRef[],
	wallById: ReadonlyMap<string, LayoutWall>,
): boolean {
	let firstStart: string | undefined;
	let previousEnd: string | undefined;
	for (const ref of boundary) {
		const wall = wallById.get(ref.wallId);
		if (!wall) return false;
		const start = ref.direction === 'forward' ? wall.startJunctionId : wall.endJunctionId;
		const end = ref.direction === 'forward' ? wall.endJunctionId : wall.startJunctionId;
		if (firstStart === undefined) firstStart = start;
		if (previousEnd !== undefined && previousEnd !== start) return false;
		previousEnd = end;
	}
	return boundary.length > 0 && previousEnd === firstStart;
}
