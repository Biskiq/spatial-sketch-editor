/**
 * Plan tiers, physical presence and the Level-below ghost trace.
 *
 * A multi-Level Plan keeps only the storey its depth window reaches: §6.4 bottoms
 * that window at the highest Level datum at or below the horizon, so the storey
 * beneath the working one is never pickable Plan content. That storey is replayed
 * as `levelBelow` — the below Level's own Plan at its datum + 1.2, reduced to
 * hairline ink and deliberately kept outside the evaluation's `fragments`,
 * membership and bounds, so no pick path can reach it.
 */
import type { CompiledLayoutGeometry } from '../../geometry/types';
import { LAYOUT_SLICE_CONTACT_METERS } from '../../room/region-validation';
import { compareFragments } from './geometry';
import type { MeasurementContext } from './membership';
import type {
	Candidate,
	Evaluated,
	PlanFragment,
	PlanLevelBelow,
	PlanSourceKind,
	PlanTiers,
} from './types';
import { PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS } from './types';

/** Contact tolerance for a Level datum: a base resting exactly on it is on it. */
export const TIER_EPSILON_METERS = 1e-6;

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

/**
 * Whether a candidate is physically beyond the working Plan's tier.
 *
 * Only a source based at or above the next Level's datum is outside. The next
 * Level's own flat floor carrier is the exception: its top is that datum, and it
 * is the overhead slab the cut is clamped under, so it is drawn as an overhead
 * carrier rather than treated as absent.
 */
export function tierExcludes(candidate: Candidate, tiers: PlanTiers): boolean {
	if (tiers.ceilingMeters === null) return false;
	if (candidate.extent.minY < tiers.ceilingMeters - TIER_EPSILON_METERS) return false;
	return !(
		candidate.sourceKind === 'room-floor' &&
		candidate.extent.maxY <= tiers.ceilingMeters + TIER_EPSILON_METERS
	);
}

/**
 * A flat carrier or lid above the cut: §6.4's overhead tier.
 *
 * Room floors and Regions are the Plan's flat carriers and lids. Between the cut
 * and the next datum they are still drawn — as an outline — but never picked.
 */
export function overheadCarrier(candidate: Candidate, cutElevation: number): boolean {
	if (candidate.sourceKind !== 'room-floor' && candidate.sourceKind !== 'region') return false;
	return candidate.extent.minY >= cutElevation - LAYOUT_SLICE_CONTACT_METERS;
}

/**
 * The below Level's Plan measurement: its own datum and cut, the working datum as
 * its ceiling, and its own depth window. The cut is clamped under that ceiling, as
 * the below Plan's own would be. Reveal and lateral narrowing are not inherited.
 */
export function levelBelowMeasurement(
	below: { readonly datumMeters: number },
	workingDatumMeters: number,
	target: MeasurementContext['target'],
	filter: ReadonlySet<PlanSourceKind> | null,
): MeasurementContext {
	const cutHeightMeters = levelBelowCutHeight(below.datumMeters, workingDatumMeters);
	return {
		datumMeters: below.datumMeters,
		cutHeightMeters,
		cutElevation: below.datumMeters + cutHeightMeters,
		depthMeters: cutHeightMeters,
		lateralSpanHalfWidthMeters: null,
		filter,
		reveal: new Set(),
		target,
		tiers: {
			datumMeters: below.datumMeters,
			below: null,
			ceilingMeters: workingDatumMeters,
			depthBottomMeters: below.datumMeters,
		},
	};
}

/**
 * The below Level's own Plan cut: 1.2 m above its datum, clamped below the next
 * datum with the same 0.05 m clearance `measurementContext` uses for the working cut.
 */
function levelBelowCutHeight(datumMeters: number, workingDatumMeters: number): number {
	return Math.max(
		0,
		Math.min(PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS, workingDatumMeters - datumMeters - 0.05),
	);
}

/**
 * The unpickable ghost trace of the Level directly below, from candidates already
 * measured at **that Level's own cut**.
 *
 * A placement exists only where the below Plan draws, so filtered kinds, absent
 * geometry, above-datum sources and out-of-depth sources are already gone. What
 * remains is reduced to `hidden` ink at the below cut; the trace carries no
 * membership row, no bound and no pick target of its own.
 */
export function levelBelowTrace(
	evaluated: readonly Evaluated[],
	below: { readonly levelId: string; readonly datumMeters: number } | null,
	workingDatumMeters: number,
	generationId: string,
	levelOf: (sourceId: string) => string | undefined,
): PlanLevelBelow | null {
	if (below === null) return null;
	const cutElevationMeters =
		below.datumMeters + levelBelowCutHeight(below.datumMeters, workingDatumMeters);
	const fragments: PlanFragment[] = [];
	for (const entry of evaluated) {
		if (entry.placement === null) continue;
		const sourceLevel = levelOf(entry.candidate.sourceId);
		if (sourceLevel !== undefined && sourceLevel !== below.levelId) continue;
		// A hand-built source with no compiled Level identity falls back to its band.
		if (
			sourceLevel === undefined &&
			(entry.candidate.extent.maxY < below.datumMeters - TIER_EPSILON_METERS ||
				entry.candidate.extent.maxY >= workingDatumMeters - TIER_EPSILON_METERS)
		)
			continue;
		fragments.push({
			ref: {
				sourceId: entry.candidate.sourceId,
				sourceKind: entry.candidate.sourceKind,
				generationId,
				stream: 'hidden',
				subRef: entry.candidate.subRef,
			},
			elevationMeters: cutElevationMeters,
			geometry: entry.candidate.plan,
			membership: 'outside-depth',
		});
	}
	fragments.sort(compareFragments);
	return {
		levelId: below.levelId,
		datumMeters: below.datumMeters,
		cutElevationMeters,
		fragments,
	};
}
