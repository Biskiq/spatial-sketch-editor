/**
 * `layout-voids.ts` — the one void contour and span evaluation.
 *
 * A void is authored as a rectangle in its Level's plan frame plus a floor-local
 * `span`. Compiled voids are **world** values: the ring is world X/Z and the
 * span is a world Y band. Every reader (the surface stage, G5, Plan symbology,
 * target discovery, Section) shares this module, so a contour is turned into a
 * ring exactly once.
 *
 * Ring order and edge ids are part of the contract:
 *
 * ```text
 * ring = [back-left, back-right, front-right, front-left]  (positive X/Z area)
 * edge 0 = back  (-local Z)   edge 1 = right (+local X)
 * edge 2 = front (+local Z)   edge 3 = left  (-local X)
 * ```
 *
 * A chord never carries identity: these four logical ids rotate with the
 * contour, so a resized or moved opening keeps its reveal provenance.
 */
import type { LayoutVec2 } from './coordinates';
import type { LayoutDocumentFields, LayoutVoid, LayoutVoidContour } from '../wall/types';
import type { SurfaceVoid } from './surface-stage/types';

const TAU = Math.PI * 2;

/** The span inset §6.14 uses when it proposes an opening's reach. */
export const VOID_SPAN_MARGIN_METERS = 0.01;

/** Canonical void rotation: `(-pi, pi]`, with `-0` normalised to `0`. */
export function normalizeVoidRotation(rotation: number): number {
	if (!Number.isFinite(rotation)) return rotation;
	let value = rotation % TAU;
	if (value <= -Math.PI) value += TAU;
	else if (value > Math.PI) value -= TAU;
	return value === 0 ? 0 : value;
}

/**
 * The contour's four ring points in world X/Z, in the contract order above.
 *
 * `rotation` turns the local frame about +Y in the document's own X/Z
 * handedness, exactly as the shipped Room-unit rotation turns architecture.
 */
export function layoutVoidRing(contour: LayoutVoidContour): LayoutVec2[] {
	const [cx, cz] = contour.center;
	const halfWidth = contour.width / 2;
	const halfDepth = contour.depth / 2;
	const cos = Math.cos(contour.rotation);
	const sin = Math.sin(contour.rotation);
	const at = (u: number, v: number): LayoutVec2 => [cx + u * cos + v * sin, cz - u * sin + v * cos];
	return [
		at(-halfWidth, -halfDepth),
		at(halfWidth, -halfDepth),
		at(halfWidth, halfDepth),
		at(-halfWidth, halfDepth),
	];
}

/** Ring-edge index → stable logical edge id (`back`, `right`, `front`, `left`). */
export const LAYOUT_VOID_RING_EDGE_IDS = ['back', 'right', 'front', 'left'] as const;

/** The ring's edge ids, in the same order as its segments. */
export function layoutVoidEdgeIds(): string[] {
	return [...LAYOUT_VOID_RING_EDGE_IDS];
}

/**
 * The world band of a void's absent material. `span` is floor-local and its
 * world band is `level.elevation + span`.
 */
export function layoutVoidWorldSpan(
	voidRecord: LayoutVoid,
	levelElevation: number,
): [number, number] {
	return [levelElevation + voidRecord.span.bottom, levelElevation + voidRecord.span.top];
}

/**
 * Compile one authored void into the stage's world input.
 *
 * The compiled value is memoised by record identity and Level elevation, so the
 * surface stage's dirty-set comparison keeps every untouched void entry by
 * reference and a datum edit re-evaluates exactly the voids that moved.
 */
const compiledVoids = new WeakMap<
	LayoutVoid,
	{ readonly elevation: number; readonly value: SurfaceVoid }
>();

export function compileLayoutVoid(voidRecord: LayoutVoid, levelElevation: number): SurfaceVoid {
	const retained = compiledVoids.get(voidRecord);
	if (retained !== undefined && retained.elevation === levelElevation) return retained.value;
	const value: SurfaceVoid = {
		id: voidRecord.id,
		ring: layoutVoidRing(voidRecord.contour),
		edgeIds: layoutVoidEdgeIds(),
		cuts: [...voidRecord.cuts],
		span: layoutVoidWorldSpan(voidRecord, levelElevation),
	};
	compiledVoids.set(voidRecord, { elevation: levelElevation, value });
	return value;
}

/** Every void of a document, in canonical id order, as world stage inputs. */
export function compiledLayoutVoids(document: LayoutDocumentFields): SurfaceVoid[] {
	const elevationById = new Map(
		document.levels.map((level) => [level.id, level.elevation] as const),
	);
	return document.voids
		.map((voidRecord) => compileLayoutVoid(voidRecord, elevationById.get(voidRecord.levelId) ?? 0))
		.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

/** The voids whose explicit `cuts` name `regionId`. */
export function voidsTargetingRegion(
	voids: readonly SurfaceVoid[],
	regionId: string,
): SurfaceVoid[] {
	return voids.filter((voidRecord) => voidRecord.cuts.includes(regionId));
}
