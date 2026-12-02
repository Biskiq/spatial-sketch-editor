/**
 * The retainer's Level-below trace, assembled from retained entries.
 *
 * This is the incremental twin of `levelBelowTrace`: it reads the entries the
 * retainer already measured instead of re-measuring candidates, so the trace
 * costs no derivation work when the plan is assembled.
 */
import { compareFragments, hasPlanGeometry } from './geometry';
import type { CompiledLayoutGeometry } from '../../geometry/types';
import { fragmentFor } from './membership';
import type {
	PlanFragment,
	PlanLevelBelow,
	PlanSourceKind,
	PlanSubRef,
	PlanTiers,
	SourceExtent,
	SourcePlan,
} from './types';
import { PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS } from './types';

/** The retained fields the trace reads; every other entry field is ignored. */
export type LevelBelowEntry = {
	readonly extent: SourceExtent;
	readonly subRef: PlanSubRef | null;
	readonly plan: SourcePlan;
};

/** The compiled Floor/Level identity of each Plan source, by source id. */
export function sourceLevelsOf(
	compiled: CompiledLayoutGeometry,
): (sourceId: string) => string | undefined {
	const levels = new Map<string, string>();
	for (const wall of compiled.walls) {
		levels.set(wall.wallId, wall.floorId);
		for (const opening of wall.openings) levels.set(opening.openingId, wall.floorId);
	}
	for (const room of compiled.rooms) levels.set(room.roomId, room.floorId);
	for (const region of compiled.regions) levels.set(region.regionId, region.floorId);
	const floorByRoom = new Map(compiled.rooms.map((room) => [room.roomId, room.floorId] as const));
	for (const object of compiled.objects) {
		const level = object.roomId === undefined ? undefined : floorByRoom.get(object.roomId);
		if (level !== undefined) levels.set(object.objectId, level);
	}
	return (sourceId) => levels.get(sourceId);
}

export type LevelBelowSource = {
	readonly entries: readonly LevelBelowEntry[];
};

const TIER_EPSILON_METERS = 1e-6;

export function levelBelowOfRecords(
	tiers: PlanTiers | null,
	generationId: string,
	eachSource: (visit: (kind: PlanSourceKind, id: string, record: LevelBelowSource) => void) => void,
	levelOf: (sourceId: string) => string | undefined,
	filter: ReadonlySet<PlanSourceKind> | null = null,
): PlanLevelBelow | null {
	if (tiers === null || tiers.below === null) return null;
	const below = tiers.below;
	const cutElevationMeters = below.datumMeters + PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS;
	const rows: PlanFragment[] = [];
	eachSource((kind, id, record) => {
		if (filter !== null && !filter.has(kind)) return;
		const levelId = levelOf(id);
		if (levelId !== undefined && levelId !== below.levelId) return;
		for (const entry of record.entries) {
			if (!hasPlanGeometry(entry.plan)) continue;
			if (levelId === undefined) {
				if (
					entry.extent.maxY < below.datumMeters - TIER_EPSILON_METERS ||
					entry.extent.maxY >= tiers.datumMeters - TIER_EPSILON_METERS
				)
					continue;
			}
			rows.push(
				fragmentFor(
					generationId,
					id,
					kind,
					entry.subRef,
					entry.plan,
					'hidden',
					'outside-depth',
					cutElevationMeters,
				),
			);
		}
	});
	rows.sort(compareFragments);
	return {
		levelId: below.levelId,
		datumMeters: below.datumMeters,
		cutElevationMeters,
		fragments: rows,
	};
}
