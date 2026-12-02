import type {
	CompiledLayoutObject,
	CompiledOpening,
	CompiledPhysicalWall,
	CompiledRoom,
} from '../../geometry/types';
import type { LayoutVec2 } from '../../geometry/coordinates';
import { wallPeakHeight } from './geometry';
import type {
	PlanMembershipReason,
	PlanStream,
	PlanSubRef,
	SourceExtent,
	SourcePlan,
} from './types';

/**
 * One candidate's measured placement, retained **independently of any generation**.
 *
 * This is the unit of reuse. Nothing here depends on the compile generation (only the
 * fragment's `ref` does), so a new generation — every accepted edit — reuses it and
 * recreates only the fragments. Nothing here depends on the parameters either, which is
 * why a parameter change re-derives and a geometry change does not.
 *
 * `extent` is kept although the fragment does not expose it: it is how the next
 * evaluation recognises that this placement is still the one the compiled record
 * describes, without re-deriving it (see `wallUnchanged` and friends).
 */
export type PlanEntry = {
	readonly regionKey?: string;
	/** The compiled Level this placement belongs to; part of what the trace filter reads. */
	readonly levelId: string | undefined;
	readonly reason: PlanMembershipReason;
	/** Whether this placement is a pick target; overhead ink is drawn but not picked. */
	readonly eligible: boolean;
	readonly subRef: PlanSubRef | null;
	readonly plan: SourcePlan;
	readonly extent: SourceExtent;
	readonly placement: { readonly stream: PlanStream; readonly elevationMeters: number } | null;
};

export function samePoint(left: LayoutVec2, right: LayoutVec2): boolean {
	return left[0] === right[0] && left[1] === right[1];
}

export function samePoints(left: readonly LayoutVec2[], right: readonly LayoutVec2[]): boolean {
	if (left === right) return true;
	if (left.length !== right.length) return false;
	for (let index = 0; index < left.length; index += 1) {
		const a = left[index]!;
		const b = right[index]!;
		if (a[0] !== b[0] || a[1] !== b[1]) return false;
	}
	return true;
}

/**
 * Does a retained Wall still describe this compiled Wall?
 *
 * The comparison reads **exactly the fields the derivation reads** — the attributes a
 * source's placement is made of — so "unchanged" here means "re-deriving would produce
 * these same entries". It allocates nothing, which is the whole point: an untouched
 * source costs a handful of numeric comparisons instead of a candidate object, a measured
 * candidate, a membership row and a sort insertion.
 *
 * Spans are compared **by interval**, not by array position. The derivation sorts its
 * placements by interval (`compareEntries`), while `solidSpans` arrives in whatever order
 * the compiler emitted, so pairing index to index is only valid when the two orders agree.
 * When they do not, the positional pass fails and the interval-keyed pass decides — which
 * is why an untouched Wall is proved unchanged rather than re-derived. The positional pass
 * exists because it allocates nothing and is the common case.
 */
export function wallUnchanged(
	entries: readonly PlanEntry[],
	wall: CompiledPhysicalWall,
	baseY: number,
): boolean {
	if (entries[0]?.levelId !== wall.floorId) return false;
	if (wall.solidSpans.length === 0) {
		// A solid-less Wall still has a **declared height**, and the derivation reads it
		// for the candidate's extent — which is what the depth window measures. Checking
		// only the (empty) plan geometry here would let a height change keep a stale
		// `reason` and `depthBelowCutMeters` on the membership row.
		const entry = entries[0];
		return (
			entries.length === 1 &&
			entry !== undefined &&
			entry.plan.kind === 'polyline' &&
			entry.extent.minY === baseY &&
			entry.extent.maxY === baseY + wallPeakHeight(wall)
		);
	}
	if (entries.length !== wall.solidSpans.length) return false;
	let positional = true;
	for (let index = 0; index < wall.solidSpans.length; index += 1) {
		if (!spanMatchesEntry(entries[index]!, wall.solidSpans[index]!, baseY)) {
			positional = false;
			break;
		}
	}
	if (positional) return true;
	// Same set, different order — or two spans that share an interval at different
	// elevations, which a Wall genuinely has where a lower and an upper solid start and end
	// together. Pair by the **whole derived placement** instead: interval, elevation and
	// plan points. Two spans agreeing on all three are interchangeable, so a bucket is not
	// a guess.
	const expected = new Map<string, number>();
	for (const span of wall.solidSpans) {
		const key = `${span.startDistance}|${span.endDistance}|${baseY + span.bottomY}|${baseY + span.topY}|${span.start[0]}|${span.start[1]}|${span.end[0]}|${span.end[1]}`;
		expected.set(key, (expected.get(key) ?? 0) + 1);
	}
	for (const entry of entries) {
		const plan = entry.plan;
		if (entry.subRef?.kind !== 'interval' || plan.kind !== 'span') return false;
		const key = `${entry.subRef.start}|${entry.subRef.end}|${entry.extent.minY}|${entry.extent.maxY}|${plan.start[0]}|${plan.start[1]}|${plan.end[0]}|${plan.end[1]}`;
		const remaining = expected.get(key) ?? 0;
		if (remaining === 0) return false;
		expected.set(key, remaining - 1);
	}
	return true;
}

/** Does this retained placement still describe that compiled span, field for field? */
export function spanMatchesEntry(
	entry: PlanEntry,
	span: CompiledPhysicalWall['solidSpans'][number],
	baseY: number,
): boolean {
	if (entry.extent.minY !== baseY + span.bottomY || entry.extent.maxY !== baseY + span.topY)
		return false;
	if (
		entry.subRef?.kind !== 'interval' ||
		entry.subRef.start !== span.startDistance ||
		entry.subRef.end !== span.endDistance
	)
		return false;
	const plan = entry.plan;
	return plan.kind === 'span' && samePoint(plan.start, span.start) && samePoint(plan.end, span.end);
}

export function openingUnchanged(
	entries: readonly PlanEntry[],
	opening: CompiledOpening,
	baseY: number,
	levelId: string | undefined,
): boolean {
	if (entries.length !== 1) return false;
	const entry = entries[0]!;
	if (entry.levelId !== levelId) return false;
	const plan = entry.plan;
	return (
		entry.extent.minY === baseY + opening.sillHeight &&
		entry.extent.maxY === baseY + opening.sillHeight + opening.height &&
		entry.subRef?.kind === 'interval' &&
		entry.subRef.start === opening.offset &&
		entry.subRef.end === opening.offset + opening.width &&
		plan.kind === 'polyline' &&
		samePoints(plan.polyline, opening.centerPolyline)
	);
}

export function objectUnchanged(
	entries: readonly PlanEntry[],
	object: CompiledLayoutObject,
	levelId: string | undefined,
): boolean {
	if (entries.length !== 1) return false;
	const entry = entries[0]!;
	if (entry.levelId !== levelId) return false;
	const plan = entry.plan;
	return (
		entry.extent.minY === object.worldAabb.min[1] &&
		entry.extent.maxY === object.worldAabb.max[1] &&
		entry.subRef === null &&
		plan.kind === 'polygon' &&
		samePoints(plan.polygon, object.planFootprint)
	);
}

export function roomFloorUnchanged(entries: readonly PlanEntry[], room: CompiledRoom): boolean {
	const rings = room.floorRings ?? [room.floorPolygon];
	return (
		entries.length === rings.length &&
		entries.every((entry, index) => {
			const plan = entry.plan;
			return (
				entry.levelId === room.floorId &&
				entry.extent.minY === room.floorElevation &&
				entry.extent.maxY === room.floorElevation &&
				entry.subRef === null &&
				plan.kind === 'polygon' &&
				samePoints(plan.polygon, rings[index]!)
			);
		})
	);
}
