import type { CompiledLayoutGeometry, LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	planBodyReading,
	type PlanBodyReading,
	type PlanEvaluation,
} from '@portfolio/layout-core/world';
import type { PointerRay } from '@portfolio/camera-core/viewport';
import type { Vec3 } from '@portfolio/camera-core/camera';
import type { SceneRenderedHit } from './scene-pick-source';
import {
	planSceneFootprintInReading,
	type PlanSceneBodyBounds,
	type PlanSceneFootprint,
} from './plan-scene-footprint';

/** CSS-pixel tolerance used by Scene Plan's footprint edge hit target. */
export const PLAN_SCENE_HIT_HALO_PX = 6;

/** Out-of-reading bodies one Plan pick may look through, and the step past each. */
const PLAN_SCENE_PICK_SKIPS = 16;
const PLAN_SCENE_PICK_STEP_METERS = 1e-4;

export type PlanSceneHitReason = 'containment' | 'edge-halo';

export type PlanSceneHit = {
	entityId: string;
	footprint: PlanSceneFootprint;
	reason: PlanSceneHitReason;
};

/**
 * Resolve one Scene footprint at a Plan-world point.
 *
 * Containment is resolved for every footprint before the edge halo is
 * considered. Within either pass, reverse projection order wins, matching
 * SVG's last-rendered-is-topmost rule. `edgeHaloMeters` is already converted
 * from CSS pixels by the caller, so zoom cannot change the visual tolerance.
 */
export function resolvePlanSceneHit(
	footprints: readonly PlanSceneFootprint[],
	point: LayoutVec2,
	edgeHaloMeters = 0,
): PlanSceneHit | null {
	for (let index = footprints.length - 1; index >= 0; index -= 1) {
		const footprint = footprints[index]!;
		if (pointInPlanFootprintMaterial(footprint, point)) {
			return { entityId: footprint.entityId, footprint, reason: 'containment' };
		}
	}

	if (!Number.isFinite(edgeHaloMeters) || edgeHaloMeters < 0) return null;
	for (let index = footprints.length - 1; index >= 0; index -= 1) {
		const footprint = footprints[index]!;
		if (distanceToPlanFootprintEdge(footprint, point) <= edgeHaloMeters) {
			return { entityId: footprint.entityId, footprint, reason: 'edge-halo' };
		}
	}
	return null;
}

/** Whether a Plan point falls in a footprint's material, not in one of its holes. */
export function pointInPlanFootprintMaterial(
	footprint: Pick<PlanSceneFootprint, 'points' | 'polygons' | 'holes'>,
	point: LayoutVec2,
): boolean {
	if (
		!(footprint.polygons ?? [footprint.points]).some((polygon) =>
			pointInPlanPolygon(point, polygon),
		)
	)
		return false;
	return !(footprint.holes ?? []).some((ring) => pointInPlanPolygon(point, ring));
}

/** The nearest footprint boundary, including every hole edge. */
export function distanceToPlanFootprintEdge(
	footprint: Pick<PlanSceneFootprint, 'points' | 'polygons' | 'holes'>,
	point: LayoutVec2,
): number {
	let minimum = Number.POSITIVE_INFINITY;
	for (const polygon of footprint.polygons ?? [footprint.points])
		minimum = Math.min(minimum, distanceToPlanPolygonEdge(point, polygon));
	for (const ring of footprint.holes ?? [])
		minimum = Math.min(minimum, distanceToPlanPolygonEdge(point, ring));
	return minimum;
}

/** Resolve six CSS pixels at current Plan zoom. */
export function resolvePlanSceneHitAtZoom(
	footprints: readonly PlanSceneFootprint[],
	point: LayoutVec2,
	pixelsPerMeter: number,
	haloPixels = PLAN_SCENE_HIT_HALO_PX,
): PlanSceneHit | null {
	if (!Number.isFinite(pixelsPerMeter) || pixelsPerMeter <= 0) return null;
	return resolvePlanSceneHit(footprints, point, haloPixels / pixelsPerMeter);
}

export function pointInPlanPolygon(point: LayoutVec2, polygon: readonly LayoutVec2[]): boolean {
	if (
		polygon.length < 3 ||
		!finitePoint(point) ||
		polygon.some((candidate) => !finitePoint(candidate))
	) {
		return false;
	}

	let inside = false;
	for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
		const current = polygon[index]!;
		const prior = polygon[previous]!;
		if (pointOnPlanSegment(point, prior, current)) return true;
		const crosses =
			current[1] > point[1] !== prior[1] > point[1] &&
			point[0] <
				((prior[0] - current[0]) * (point[1] - current[1])) / (prior[1] - current[1]) + current[0];
		if (crosses) inside = !inside;
	}
	return inside;
}

export function distanceToPlanPolygonEdge(
	point: LayoutVec2,
	polygon: readonly LayoutVec2[],
): number {
	if (
		polygon.length < 2 ||
		!finitePoint(point) ||
		polygon.some((candidate) => !finitePoint(candidate))
	) {
		return Number.POSITIVE_INFINITY;
	}
	let minimum = Number.POSITIVE_INFINITY;
	for (let index = 0; index < polygon.length; index += 1) {
		const start = polygon[index]!;
		const end = polygon[(index + 1) % polygon.length]!;
		minimum = Math.min(minimum, distanceToPlanSegment(point, start, end));
	}
	return minimum;
}

function finitePoint(point: LayoutVec2): boolean {
	return point.length === 2 && point.every((value) => Number.isFinite(value));
}

function pointOnPlanSegment(point: LayoutVec2, start: LayoutVec2, end: LayoutVec2): boolean {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const lengthSquared = dx * dx + dz * dz;
	if (lengthSquared <= Number.EPSILON)
		return Math.hypot(point[0] - start[0], point[1] - start[1]) <= 1e-9;
	const cross = (point[0] - start[0]) * dz - (point[1] - start[1]) * dx;
	if (Math.abs(cross) > 1e-9) return false;
	const dot = (point[0] - start[0]) * dx + (point[1] - start[1]) * dz;
	return dot >= -1e-9 && dot <= lengthSquared + 1e-9;
}

function distanceToPlanSegment(point: LayoutVec2, start: LayoutVec2, end: LayoutVec2): number {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const lengthSquared = dx * dx + dz * dz;
	if (lengthSquared <= Number.EPSILON) return Math.hypot(point[0] - start[0], point[1] - start[1]);
	const t = Math.max(
		0,
		Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / lengthSquared),
	);
	return Math.hypot(point[0] - (start[0] + t * dx), point[1] - (start[1] + t * dz));
}

/**
 * Resolve the Scene subject under a Plan pointer.
 *
 * This is the Scene footprint **policy** the Scene adapter applies in Plan: a
 * rendered entity under the pointer limits the candidate footprints to that
 * entity; otherwise a footprint may only win through its edge halo, and the halo
 * must probe its own visible silhouette. Extracted so the drawn/picked test can
 * exercise the same policy against real mounted meshes instead of a copy of it.
 *
 * `point` is the pointer's intersection with the level datum and `datumDistanceMeters`
 * is the ray distance to it; the adapter keeps both because they are already the
 * answer when the ray hit no entity.
 *
 * ML8: with a vertical `reading`, a body outside it is neither a footprint
 * candidate nor a rendered hit, by the same qualification Paper draws with.
 */
export function pickPlanSceneSubject(input: {
	readonly footprints: readonly PlanSceneFootprint[];
	readonly reading?: PlanBodyReading | null;
	readonly bounds?: PlanSceneBodyBounds;
	readonly point: LayoutVec2;
	readonly edgeHaloMeters: number;
	readonly datumMeters: number;
	readonly datumDistanceMeters: number;
	readonly pixelsPerMeter: number;
	readonly ray: PointerRay;
	readonly pickScene: (ray: PointerRay) => SceneRenderedHit | null;
	readonly projectWorld: (point: Vec3) => readonly [number, number] | null;
	readonly rayAtCss: (css: readonly [number, number]) => PointerRay | null;
}): {
	readonly entityId: string;
	readonly componentId?: string;
	readonly distanceMeters: number;
	readonly cssDistance: number;
} | null {
	const outside = outsideReading(input.footprints, input.reading ?? null, input.bounds);
	const footprints = input.footprints.filter(({ entityId }) => !outside.has(entityId));
	// A body outside the reading is not drawn, so it must not occlude one that is:
	// continue the ray past it rather than stopping on it.
	const pickScene = (ray: PointerRay): SceneRenderedHit | null => {
		let travelled = 0;
		for (let skipped = 0; skipped <= PLAN_SCENE_PICK_SKIPS; skipped += 1) {
			const origin = ray.origin.map(
				(value, axis) => value + ray.direction[axis]! * travelled,
			) as unknown as Vec3;
			const rendered = input.pickScene({ origin, direction: ray.direction });
			if (rendered?.kind !== 'entity' || !outside.has(rendered.entityId ?? '')) {
				return rendered === null || travelled === 0
					? rendered
					: { ...rendered, distanceMeters: rendered.distanceMeters + travelled };
			}
			travelled += rendered.distanceMeters + PLAN_SCENE_PICK_STEP_METERS;
		}
		return null;
	};
	const drawn = pickScene(input.ray);
	if (drawn?.kind === 'layout') return null;
	const eligible =
		drawn?.kind === 'entity'
			? footprints.filter(
					(footprint) =>
						footprint.entityId === drawn.entityId &&
						(drawn.componentId === undefined || footprint.componentId === drawn.componentId),
				)
			: footprints;
	const hit = resolvePlanSceneHit(eligible, input.point, input.edgeHaloMeters);
	if (hit === null) return null;
	let cssDistance = 0;
	if (hit.reason === 'edge-halo') {
		if (!(input.pixelsPerMeter > 0) || !Number.isFinite(input.pixelsPerMeter)) return null;
		cssDistance = distanceToPlanFootprintEdge(hit.footprint, input.point) / input.pixelsPerMeter;
	}
	if (drawn?.kind !== 'entity') {
		// A footprint cannot select an unmounted or hidden body through a floor. Only
		// an edge halo may probe its own visible silhouette.
		if (hit.reason !== 'edge-halo') return null;
		const probe = planSceneHaloProbe(hit.footprint, input.point);
		const projected =
			probe === null
				? null
				: input.projectWorld([probe[0], hit.footprint.worldY ?? input.datumMeters, probe[1]]);
		const probeRay = projected === null ? null : input.rayAtCss(projected);
		if (probeRay === null || pickScene(probeRay)?.entityId !== hit.entityId) return null;
	}
	return {
		entityId: hit.entityId,
		...(hit.footprint.componentId === undefined ? {} : { componentId: hit.footprint.componentId }),
		distanceMeters: drawn?.distanceMeters ?? input.datumDistanceMeters,
		cssDistance,
	};
}

function outsideReading(
	footprints: readonly PlanSceneFootprint[],
	reading: PlanBodyReading | null,
	bounds: PlanSceneBodyBounds = () => null,
): ReadonlySet<string> {
	if (reading === null) return new Set();
	const outside = footprints.filter(
		(entry) => !planSceneFootprintInReading(entry, reading, bounds),
	);
	return new Set(outside.map(({ entityId }) => entityId));
}

/** The Plan's vertical reading for Scene bodies; `null` (keep every body) off an evaluated Plan. */
export function planSceneReading(
	geometry: CompiledLayoutGeometry,
	result: { readonly kind: string; readonly plan?: PlanEvaluation },
): PlanBodyReading | null {
	return result.kind === 'evaluated' && result.plan !== undefined
		? planBodyReading(geometry, result.plan)
		: null;
}

/** A point just inside the nearest footprint edge, for rendered visibility of a halo hit. */
export function planSceneHaloProbe(
	footprint: PlanSceneFootprint,
	point: LayoutVec2,
): LayoutVec2 | null {
	let nearest: { distance: number; point: LayoutVec2 } | null = null;
	const rings: { ring: readonly LayoutVec2[]; material: 1 | -1 }[] = [
		...(footprint.polygons ?? [footprint.points]).map((ring) => ({ ring, material: 1 as const })),
		...(footprint.holes ?? []).map((ring) => ({ ring, material: -1 as const })),
	];
	for (const { ring, material } of rings) {
		let area = 0;
		for (let i = 0; i < ring.length; i++) {
			const a = ring[i]!,
				b = ring[(i + 1) % ring.length]!;
			area += a[0] * b[1] - b[0] * a[1];
		}
		if (Math.abs(area) < 1e-12) continue;
		for (let i = 0; i < ring.length; i++) {
			const a = ring[i]!,
				b = ring[(i + 1) % ring.length]!;
			const dx = b[0] - a[0],
				dz = b[1] - a[1],
				length = Math.hypot(dx, dz);
			if (length < 1e-9) continue;
			const t = Math.max(
				0.00001,
				Math.min(0.99999, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / (length * length)),
			);
			const x = a[0] + t * dx,
				z = a[1] + t * dz;
			const distance = Math.hypot(point[0] - x, point[1] - z);
			const epsilon = Math.min(length * 0.000001, 0.000001) * Math.sign(area) * material;
			const inside: LayoutVec2 = [x - (dz / length) * epsilon, z + (dx / length) * epsilon];
			if (
				(nearest === null || distance < nearest.distance) &&
				pointInPlanFootprintMaterial(footprint, inside)
			)
				nearest = { distance, point: inside };
		}
	}
	return nearest?.point ?? null;
}
