import { MAX_LAYOUT_DIMENSION_METERS } from '../geometry/limits';
import type { CompiledLayoutGeometry } from '../geometry/types';
import type { LayoutDocumentIssue } from '../plan/issue';
import type { LayoutIdCapture } from '../plan/id-capture';
import { LayoutIdCollisionError, allocateCapturedId } from '../plan/id-capture';
import type { LayoutSurfaceLineage } from '../plan/surface-reference';
import type { LayoutDocument, LayoutLevel, LayoutLevelProjection } from '../wall/types';
import { validateLayoutDocument } from './document-gate';
import { levelIndexOf, levelOf, projectLevel, spliceLevel } from './projection';

/**
 * Level planners (§6.8, §6.9, §6.11) — the document operations that create,
 * rename, re-datum and delete a Level.
 *
 * Each planner returns one complete candidate `LayoutDocument` that has already
 * passed the one document gate (§4.4): a refusal anywhere refuses the whole
 * operation and writes nothing. No planner promotes identity; new references are
 * minted at the install seam, exactly as every other Layout planner.
 */

export type LevelPlanRejectionCode =
	| 'unknown_level'
	| 'invalid_value'
	| 'no_op'
	| 'level_order'
	| 'level_range'
	| 'last_level'
	| 'captured_id_in_use'
	| (string & {});

export type LevelPlanRejection = {
	readonly kind: 'rejected';
	readonly code: LevelPlanRejectionCode;
	readonly message: string;
	readonly issues?: readonly LayoutDocumentIssue[];
};

/** The records one Level owns, for the deletion disclosure (§6.11). */
export type LevelContents = {
	readonly spaces: number;
	readonly walls: number;
	readonly openings: number;
	readonly regions: number;
	readonly objects: number;
	/** Authored openings whose Level this is (§6.11). */
	readonly voids: number;
};

/** What a planner created or removed, beyond the edited Level itself. */
export type LevelPlanExtras = {
	/** Set by `planRemoveLevel`. */
	readonly removed?: LevelContents;
	/** Set by `planAddFloorAbove`. */
	readonly floorAbove?: {
		/** True when a new Level was inserted; false when one within 1 mm was reused. */
		readonly levelCreated: boolean;
		readonly roomId: string;
		/** Absent when the slab thickness is 0. */
		readonly slabRegionId?: string;
		readonly liftedRegionIds: readonly string[];
		readonly createdWallIds: readonly string[];
		readonly createdJunctionIds: readonly string[];
	};
};

export type LevelPlan =
	| ({
			readonly kind: 'planned';
			readonly document: LayoutDocument;
			readonly levelId: string;
			/** Surface identities that survive the edit; empty for a pure datum or name edit. */
			readonly surfaceLineage: LayoutSurfaceLineage;
	  } & LevelPlanExtras)
	| LevelPlanRejection;

/** A Level datum's display string, as every refusal names it. */
export function formatLevelElevation(elevation: number): string {
	return `${elevation.toFixed(2)} m`;
}

export function levelReject(
	code: LevelPlanRejectionCode,
	message: string,
	issues?: readonly LayoutDocumentIssue[],
): LevelPlanRejection {
	return { kind: 'rejected', code, message, ...(issues ? { issues } : {}) };
}

const REGION_OVERLAP = /^Regions '(.+)' and '(.+)' overlap in volume$/;

/**
 * Run the document gate on a final candidate. A G5 overlap is renamed into the
 * creator's words (§6.10): the edited datum and both Regions with their Levels.
 */
export function gateLevelCandidate(
	candidate: LayoutDocument,
	levelId: string,
	surfaceLineage: LayoutSurfaceLineage,
	extra: LevelPlanExtras = {},
): LevelPlan {
	const gated = validateLayoutDocument(candidate);
	if (gated.success) {
		return {
			kind: 'planned',
			document: candidate,
			levelId,
			surfaceLineage,
			...extra,
		};
	}
	const first = gated.issues[0]!;
	if (first.code === 'region_overlap') {
		const match = REGION_OVERLAP.exec(first.message);
		const regionById = new Map(candidate.regions.map((region) => [region.id, region] as const));
		const words = (id: string) => {
			const region = regionById.get(id);
			const level = candidate.levels.find((entry) => entry.id === region?.levelId);
			return `${region?.name ?? id} on ${level?.name ?? region?.levelId ?? '?'}`;
		};
		if (match) {
			const level = candidate.levels.find((entry) => entry.id === levelId);
			const at = level ? `At ${formatLevelElevation(level.elevation)}, ` : '';
			// Name the edited Level's Region first: it is the one the creator moved.
			const [a, b] =
				regionById.get(match[2]!)?.levelId === levelId
					? [match[2]!, match[1]!]
					: [match[1]!, match[2]!];
			return levelReject(
				'region_overlap',
				`${at}${words(a)} would overlap ${words(b)}`,
				gated.issues,
			);
		}
	}
	return levelReject(first.code, first.message, gated.issues);
}

export function guardedLevelPlan(run: () => LevelPlan): LevelPlan {
	try {
		return run();
	} catch (error) {
		if (error instanceof LayoutIdCollisionError) {
			return levelReject('captured_id_in_use', error.message);
		}
		throw error;
	}
}

/** `Level N` for the smallest N no Level is called. */
export function nextLevelName(document: LayoutDocument): string {
	const taken = new Set(document.levels.map((level) => level.name));
	let n = 1;
	while (taken.has(`Level ${n}`)) n += 1;
	return `Level ${n}`;
}

/** Insert one Level in datum order, with a captured id. */
export function insertLevel(
	document: LayoutDocument,
	elevation: number,
	capture: LayoutIdCapture,
	name = nextLevelName(document),
): { readonly document: LayoutDocument; readonly level: LayoutLevel } {
	const id = allocateCapturedId(new Set(document.levels.map(({ id }) => id)), 'level', capture);
	const level: LayoutLevel = { id, name, elevation };
	const levels = [...document.levels, level].sort((a, b) => a.elevation - b.elevation);
	return { document: { ...document, levels }, level };
}

function rangeIssue(elevation: number): LevelPlanRejection | null {
	if (!Number.isFinite(elevation)) {
		return levelReject('invalid_value', 'A Level elevation must be a finite number of metres');
	}
	if (Math.abs(elevation) > MAX_LAYOUT_DIMENSION_METERS) {
		return levelReject('level_range', 'Levels stay within ±1000 m.');
	}
	return null;
}

/**
 * The storey height on a Level (§6.9): the largest compiled Room
 * `ceilingElevation − datum`, else the largest Wall height, else `fallback`.
 */
export function levelStoreyHeight(
	document: LayoutDocument,
	geometry: CompiledLayoutGeometry,
	levelId: string,
	fallback: number,
): number {
	const datum = levelOf(document, levelId).elevation;
	let height = 0;
	for (const room of geometry.rooms) {
		if (room.floorId === levelId) height = Math.max(height, room.ceilingElevation - datum);
	}
	if (height > 0) return height;
	for (const wall of document.walls) {
		if (wall.levelId === levelId) height = Math.max(height, wall.height);
	}
	return height > 0 ? height : fallback;
}

/**
 * `Add level above` / `Add level below` (§6.9): one Layout write with no slab.
 *
 * The new datum is the source datum ± its storey height. When that meets the
 * neighbour, the new Level takes the midpoint rounded to 0.01 m; a midpoint that
 * cannot sit strictly between them is `level_order`, and a datum outside
 * ±1000 m is `level_range`.
 */
export function planCreateLevel(
	document: LayoutDocument,
	geometry: CompiledLayoutGeometry,
	intent: {
		readonly sourceLevelId: string;
		readonly direction: 'above' | 'below';
		/** The Wall default, used when the source Level has no Room or Wall. */
		readonly defaultStoreyHeight: number;
	},
	capture: LayoutIdCapture,
): LevelPlan {
	const index = levelIndexOf(document, intent.sourceLevelId);
	if (index < 0) {
		return levelReject('unknown_level', `Unknown level '${intent.sourceLevelId}'`);
	}
	const source = document.levels[index]!;
	const step = levelStoreyHeight(document, geometry, source.id, intent.defaultStoreyHeight);
	const up = intent.direction === 'above';
	const neighbour = document.levels[up ? index + 1 : index - 1];
	let elevation = source.elevation + (up ? step : -step);
	if (
		neighbour !== undefined &&
		(up ? elevation >= neighbour.elevation : elevation <= neighbour.elevation)
	) {
		elevation = Math.round(((source.elevation + neighbour.elevation) / 2) * 100) / 100;
		const lower = up ? source : neighbour;
		const upper = up ? neighbour : source;
		if (!(elevation > lower.elevation && elevation < upper.elevation)) {
			return levelReject(
				'level_order',
				`There is no room for a level between ${lower.name} (${formatLevelElevation(lower.elevation)}) and ${upper.name} (${formatLevelElevation(upper.elevation)})`,
			);
		}
	}
	const range = rangeIssue(elevation);
	if (range) return range;
	return guardedLevelPlan(() => {
		const inserted = insertLevel(document, elevation, capture);
		return gateLevelCandidate(inserted.document, inserted.level.id, []);
	});
}

/** Level Card `Name` (§6.8): empty is refused, duplicates are allowed. */
export function planSetLevel(
	document: LayoutDocument,
	levelId: string,
	patch: { readonly name: string },
): LevelPlan {
	if (levelIndexOf(document, levelId) < 0) {
		return levelReject('unknown_level', `Unknown level '${levelId}'`);
	}
	const name = typeof patch.name === 'string' ? patch.name.trim() : '';
	if (name.length === 0) return levelReject('invalid_value', 'A level needs a name');
	const level = levelOf(document, levelId);
	if (level.name === name) return levelReject('no_op', `Level is already called ${name}`);
	return gateLevelCandidate(
		{
			...document,
			levels: document.levels.map((entry) => (entry.id === levelId ? { ...entry, name } : entry)),
		},
		levelId,
		[],
	);
}

/**
 * Datum edit (§6.10): only the Level record changes. Every record on the Level
 * keeps its floor-local values, so its architecture moves rigidly with the datum.
 * Refusals come only from the order, the range and the document gate.
 */
export function planSetLevelElevation(
	document: LayoutDocument,
	levelId: string,
	elevation: number,
): LevelPlan {
	const index = levelIndexOf(document, levelId);
	if (index < 0) return levelReject('unknown_level', `Unknown level '${levelId}'`);
	const range = rangeIssue(elevation);
	if (range) return range;
	const level = document.levels[index]!;
	if (level.elevation === elevation) {
		return levelReject('no_op', `${level.name} is already at ${formatLevelElevation(elevation)}`);
	}
	const below = document.levels[index - 1];
	const above = document.levels[index + 1];
	if (
		(below !== undefined && elevation <= below.elevation) ||
		(above !== undefined && elevation >= above.elevation)
	) {
		const at = (entry: LayoutLevel) => `${entry.name} (${formatLevelElevation(entry.elevation)})`;
		const message =
			below && above
				? `${level.name} must stay between ${at(below)} and ${at(above)}`
				: below
					? `${level.name} must stay above ${at(below)}`
					: `${level.name} must stay below ${at(above!)}`;
		return levelReject('level_order', message);
	}
	return gateLevelCandidate(
		{
			...document,
			levels: document.levels.map((entry) =>
				entry.id === levelId ? { ...entry, elevation } : entry,
			),
		},
		levelId,
		[],
	);
}

/** Counts of what one Level owns. */
export function levelContents(document: LayoutDocument, levelId: string): LevelContents {
	const projection = projectLevel(document, levelId);
	return {
		spaces: projection.rooms.length,
		walls: projection.walls.length,
		openings: projection.openings.length,
		regions: projection.regions.length,
		objects: projection.objects.length,
		voids: projection.voids.length,
	};
}

/**
 * Delete a Level and everything it owns (§6.11). The last Level cannot be
 * deleted. Surface identities of the removed records retire with no successor,
 * so their Finish assignments are pruned by lineage and Undo restores them.
 */
export function planRemoveLevel(document: LayoutDocument, levelId: string): LevelPlan {
	const index = levelIndexOf(document, levelId);
	if (index < 0) return levelReject('unknown_level', `Unknown level '${levelId}'`);
	if (document.levels.length === 1) {
		return levelReject('last_level', 'A project keeps at least one level');
	}
	const level = document.levels[index]!;
	const removed = levelContents(document, levelId);
	// The one splice seam removes exactly this Level's records: an empty
	// projection of the Level replaces them, and every other Level keeps order.
	const empty = {
		units: document.units,
		formatVersion: document.formatVersion,
		levels: [level],
		junctions: [],
		walls: [],
		rooms: [],
		openings: [],
		objects: [],
		regions: [],
		voids: [],
	} as unknown as LayoutLevelProjection;
	const spliced = spliceLevel(document, levelId, empty);
	// Openings on surviving Levels may name a Region that just left. A deleted
	// target is dropped from their explicit cuts, never silently re-homed: the
	// gate then checks the lighter opening like any other edit, and an opening
	// that exposed an overlap refuses as `region_overlap`.
	const remainingRegionIds = new Set(spliced.regions.map((region) => region.id));
	const voids = spliced.voids
		.map((voidRecord) => {
			if (voidRecord.cuts.every((id) => remainingRegionIds.has(id))) return voidRecord;
			return { ...voidRecord, cuts: voidRecord.cuts.filter((id) => remainingRegionIds.has(id)) };
		})
		.filter((voidRecord) => voidRecord.cuts.length > 0);
	return gateLevelCandidate(
		{
			...spliced,
			voids,
			levels: spliced.levels.filter((entry) => entry.id !== levelId),
		},
		levelId,
		[],
		{ removed },
	);
}
