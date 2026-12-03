import { pointStrictlyInsidePolygon } from '../face-extraction/polygons';
import type { CompiledRegion } from './region-types';
import type { LayoutVec2 } from '../coordinates';
import { orientXZ } from '../robust-orientation';
import { convexRings, signedArea, subtractRings } from './clip';
import type { CarrierEdge, CarrierEdgeProvenance, CarrierMaterial, SurfaceVoid } from './types';

type RegionMaterialInput = {
	readonly footprint: LayoutVec2[];
	readonly bottomY: number;
	readonly topY: number;
};

type Entry = {
	readonly band: readonly [number, number];
	readonly coordinates: LayoutVec2[];
	readonly immutable: boolean;
	readonly material: CarrierMaterial;
};
const uncutMaterials = new WeakMap<LayoutVec2[], Entry>();

export function pointOnSegmentAt(a: LayoutVec2, b: LayoutVec2, t: number): LayoutVec2 {
	if (t === 0) return a;
	if (t === 1) return b;
	return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function stationOnSegment(a: LayoutVec2, b: LayoutVec2, p: LayoutVec2): number {
	const dx = b[0] - a[0];
	const dz = b[1] - a[1];
	return Math.abs(dx) >= Math.abs(dz) ? (p[0] - a[0]) / dx : (p[1] - a[1]) / dz;
}

function breakpoints(a: LayoutVec2, b: LayoutVec2, rings: readonly LayoutVec2[][]): number[] {
	const stations = new Set([0, 1]);
	for (const ring of rings) {
		for (let i = 0; i < ring.length; i++) {
			const p = ring[i]!;
			const q = ring[(i + 1) % ring.length]!;
			const dp = orientXZ(a, b, p);
			const dq = orientXZ(a, b, q);
			if (dp === 0) {
				const at = stationOnSegment(a, b, p);
				if (at > 0 && at < 1) stations.add(at);
			}
			if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
				const at = stationOnSegment(a, b, pointOnSegmentAt(p, q, dp / (dp - dq)));
				if (at > 0 && at < 1) stations.add(at);
			}
		}
	}
	return [...stations].sort((left, right) => left - right);
}

function boundaryEdges(
	ring: LayoutVec2[],
	region: RegionMaterialInput,
	partitionBy: readonly LayoutVec2[][],
	include: (point: LayoutVec2) => boolean,
	provenanceOf: (edge: number) => CarrierEdgeProvenance,
	reverse: boolean,
): CarrierEdge[] {
	const edges: CarrierEdge[] = [];
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i]!;
		const b = ring[(i + 1) % ring.length]!;
		const stations = breakpoints(a, b, partitionBy);
		for (let j = 1; j < stations.length; j++) {
			const lo = stations[j - 1]!;
			const hi = stations[j]!;
			if (!include(pointOnSegmentAt(a, b, (lo + hi) / 2))) continue;
			const start = pointOnSegmentAt(a, b, lo);
			const end = pointOnSegmentAt(a, b, hi);
			edges.push({
				from: reverse ? end : start,
				to: reverse ? start : end,
				bottom: region.bottomY,
				top: region.topY,
				provenance: provenanceOf(i),
			});
		}
	}
	return edges;
}

/** The shared G5 and stage material evaluation. Only authored contour edges become physical edges. */
export function evaluateCarrierMaterial(
	region: RegionMaterialInput,
	targetingVoids: readonly SurfaceVoid[] = [],
): CarrierMaterial {
	const { footprint, bottomY, topY } = region;
	const cached = targetingVoids.length === 0 && uncutMaterials.get(footprint);
	if (
		cached &&
		cached.band[0] === bottomY &&
		cached.band[1] === topY &&
		(cached.immutable ||
			(cached.coordinates.length === footprint.length &&
				cached.coordinates.every(
					([x, z], i) => Object.is(x, footprint[i]?.[0]) && Object.is(z, footprint[i]?.[1]),
				)))
	)
		return cached.material;

	const voids = [...targetingVoids].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const cuts = voids.map(({ ring }) => ring);
	const coordinates = footprint.map(([x, z]): LayoutVec2 => [x, z]);
	const intact = convexRings(coordinates);
	const pieces = subtractRings(intact, cuts.flatMap(convexRings));
	const outline =
		pieces.length === intact.length && pieces.every((piece, index) => piece === intact[index])
			? coordinates
			: null;
	const edges = boundaryEdges(
		coordinates,
		region,
		cuts,
		(point) => !cuts.some((cut) => pointStrictlyInsidePolygon(cut, point)),
		(edge) => ({ kind: 'carrier', edge }),
		false,
	);
	for (const cut of voids) {
		const others = voids.filter((other) => other !== cut).map(({ ring }) => ring);
		edges.push(
			...boundaryEdges(
				cut.ring,
				region,
				[footprint, ...others],
				(point) =>
					pointStrictlyInsidePolygon(footprint, point) &&
					!others.some((ring) => pointStrictlyInsidePolygon(ring, point)),
				(edge) => ({ kind: 'void', voidId: cut.id, edge: cut.edgeIds[edge]! }),
				signedArea(cut.ring) > 0,
			),
		);
	}
	const material = { outline, pieces, edges };
	if (voids.length === 0) {
		uncutMaterials.set(footprint, {
			band: [bottomY, topY],
			material,
			coordinates,
			immutable: Object.isFrozen(footprint) && footprint.every(Object.isFrozen),
		});
	}
	return material;
}

/** Keep the original outline when the canonical material has no cuts. */
export function carrierPlanRings(region: CompiledRegion): LayoutVec2[][] {
	const material = region.material;
	if (!material) return [region.footprint];
	return material.outline ? [material.outline] : material.pieces;
}
