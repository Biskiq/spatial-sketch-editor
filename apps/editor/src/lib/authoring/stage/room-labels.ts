import {
	faceArea,
	ownedFloorArea,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import type { PlanBodyReading } from '@portfolio/layout-core/world';

/**
 * Presentation over the compiler's usable floor. No Room is inferred from a draft.
 * ML8: with a multi-Level Plan `reading`, only Rooms whose floor lies in the
 * working storey (its datum up to the next Level) are labelled.
 * A floor-backed Space's label uses its owned floor for area and placement.
 * A walled Room keeps its usable floor polygon.
 */
export function roomLabelFacts(
	geometry: CompiledLayoutGeometry,
	rooms: readonly { id: string; name: string; floorRegionId?: string }[],
	reading: PlanBodyReading | null = null,
) {
	const names = new Map(rooms.map((room) => [room.id, room.name]));
	const floorBacked = new Set(
		rooms.filter((room) => room.floorRegionId !== undefined).map((room) => room.id),
	);
	return geometry.rooms.flatMap((room) => {
		if (!floorInReading(room.floorElevation, reading)) return [];
		const followsFloor = floorBacked.has(room.roomId);
		const area = followsFloor
			? (ownedFloorArea(geometry, room.roomId) ?? 0)
			: faceArea({ polygon: room.floorPolygon });
		if (!Number.isFinite(area) || area <= 0) return [];
		const best = widestFloorSpan(followsFloor ? (room.floorRings ?? []) : [room.floorPolygon]);
		if (!best) return [];
		return [
			{
				id: room.roomId,
				name: names.get(room.roomId) || 'Room',
				area,
				world: [best.point[0], room.floorElevation, best.point[1]] as [number, number, number],
				span: best.span,
			},
		];
	});
}

type ScanSpan = [left: number, right: number];

function scanSpans(ring: readonly LayoutVec2[], z: number): ScanSpan[] {
	const intersections: number[] = [];
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i]!;
		const b = ring[(i + 1) % ring.length]!;
		if (a[1] > z !== b[1] > z)
			intersections.push(a[0] + ((z - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
	}
	intersections.sort((a, b) => a - b);
	const spans: ScanSpan[] = [];
	for (let i = 1; i < intersections.length; i += 2)
		spans.push([intersections[i - 1]!, intersections[i]!]);
	return spans;
}

function widestFloorSpan(rings: readonly (readonly LayoutVec2[])[]) {
	// Scan between vertices to avoid boundary ambiguity. Join adjacent intervals
	// across surface piece seams so partitioning does not narrow the label space.
	const heights = [...new Set(rings.flatMap((ring) => ring.map((point) => point[1])))].sort(
		(a, b) => a - b,
	);
	let best: { point: LayoutVec2; span: number } | null = null;
	for (let i = 1; i < heights.length; i++) {
		const z = (heights[i - 1]! + heights[i]!) / 2;
		const spans = rings.flatMap((ring) => scanSpans(ring, z)).sort((a, b) => a[0] - b[0]);
		const merged: ScanSpan[] = [];
		for (const span of spans) {
			const previous = merged.at(-1);
			if (previous && span[0] <= previous[1]) previous[1] = Math.max(previous[1], span[1]);
			else merged.push(span);
		}
		for (const [left, right] of merged) {
			const span = right - left;
			if (span > (best?.span ?? 0)) best = { point: [(left + right) / 2, z], span };
		}
	}
	return best;
}

function floorInReading(elevation: number, reading: PlanBodyReading | null): boolean {
	if (reading === null) return true;
	const { depthBottomMeters, ceilingMeters } = reading.tiers;
	return (
		elevation >= depthBottomMeters - 1e-6 &&
		(ceilingMeters === null || elevation < ceilingMeters - 1e-6)
	);
}
export type RoomLabelView = {
	id: string;
	name: string;
	area: number;
	css: readonly [number, number];
};
/** Hide labels too small for the text or overlapping a prior label, at any DPR. */
export function projectRoomLabels(
	facts: ReturnType<typeof roomLabelFacts>,
	project: (point: [number, number, number]) => readonly [number, number] | null,
	metersPerCssPixel: number,
): readonly RoomLabelView[] {
	const labels: RoomLabelView[] = [];
	for (const fact of facts) {
		const width = Math.max(60, fact.name.length * 6);
		if (!(metersPerCssPixel > 0) || fact.span / metersPerCssPixel < width + 12) continue;
		const css = project(fact.world);
		if (
			!css ||
			labels.some(
				(label) =>
					Math.abs(label.css[0] - css[0]) < (Math.max(60, label.name.length * 6) + width) / 2 + 8 &&
					Math.abs(label.css[1] - css[1]) < 38,
			)
		)
			continue;
		labels.push({ id: fact.id, name: fact.name, area: fact.area, css });
	}
	return labels;
}
