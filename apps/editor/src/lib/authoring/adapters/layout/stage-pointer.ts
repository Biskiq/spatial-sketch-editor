/**
 * Layout's pointer-to-plane reads, shared by every Layout controller that aims
 * at the Stage (Wall manipulation, Ink drawing, Opening placement).
 *
 * Both functions are pure over what the Stage already evaluated: the accepted
 * Layout document, the compiled geometry and the live projection. They own no
 * state, mint no identity and write nothing.
 */
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';

import {
	datumWorkingPlane,
	junctionBaseY,
	type StageAdapterContext,
	type StageReadSnapshot,
	wallBaseY,
} from '$lib/authoring/stage/stage-adapter-host';

import type { ProjectedJunction, ProjectedWall } from './ink';

/**
 * The working-plane point a Stage-local pointer position names.
 *
 * The ray uses the viewport's CSS space (its origin includes the surface offset,
 * exactly as the Scene adapter's floor query does), while pointer intents use
 * Stage-local pixels; the one accepted evaluation rect is the only translation
 * between them. Overlay contributions are viewport CSS and are translated once
 * by `StageFacade.overlays`, never here.
 */
export function pointerDatumPoint(
	context: StageAdapterContext,
	css: readonly [number, number],
	datumMeters = context.snapshot.domain.datumMeters,
): readonly [number, number] | null {
	return pointerWorkingPlanePoint(context, css, datumMeters);
}

/**
 * The point a Stage-local pointer names on the plane at `elevationMeters`.
 *
 * Plan is a projected view, not a symbol drawing: a raised subject is drawn
 * away from the floor-datum point under the same pixel. A gesture that edits
 * a Region at its own elevation must therefore project onto that elevation's
 * plane, or the subject trails the pointer by the elevation's parallax.
 */
/**
 * The viewport-space ray a Stage-local pointer names.
 *
 * A gesture that reads a ray directly (the height ray) needs the same one
 * translation `pointerWorkingPlanePoint` applies; passing Stage-local CSS
 * straight to `context.ray` shifts the ray by the surface offset.
 */
export function pointerViewportRay(context: StageAdapterContext, css: readonly [number, number]) {
	return context.ray([css[0] + context.evaluation.rect.left, css[1] + context.evaluation.rect.top]);
}

export function pointerWorkingPlanePoint(
	context: StageAdapterContext,
	css: readonly [number, number],
	elevationMeters: number,
): readonly [number, number] | null {
	const ray = pointerViewportRay(context, css);
	if (ray === null) return null;
	const hit = context.intersect(ray, datumWorkingPlane(elevationMeters));
	return hit.kind === 'intersected' ? [hit.worldPoint[0], hit.worldPoint[2]] : null;
}

/**
 * The base a subject stands on (ML6b). The working datum is a view fact; only
 * a subject the compiled geometry does not carry falls back to it.
 */
export function wallBaseOf(snapshot: StageReadSnapshot, wallId: string): number {
	return wallBaseY(snapshot.domain, wallId);
}

/** A plan point as the world point on a subject's own base plane. */
export function planPointOnBase(
	point: readonly [number, number],
	baseY: number,
): [number, number, number] {
	return [point[0], baseY, point[1]];
}

/** The pointer on an existing Wall's own base plane, never the working datum. */
export function wallPointer(
	context: StageAdapterContext,
	css: readonly [number, number],
	wallId: string,
): readonly [number, number] | null {
	return pointerWorkingPlanePoint(context, css, wallBaseOf(context.snapshot, wallId));
}

/**
 * The base an active gesture draws its candidate on: the subject captured at
 * press, or the working datum when the preview has no subject yet.
 */
export function subjectBaseOf(
	stage: { snapshot(): StageReadSnapshot },
	subjectId: string | undefined,
	workingY: number,
): number {
	return subjectId === undefined ? workingY : wallBaseOf(stage.snapshot(), subjectId);
}

/**
 * The Stage-local distance from a pointer to a Junction's mark, which stands on
 * that Junction's own base (ML6b). `null` when the mark cannot be projected.
 */
export function junctionMarkDistance(
	context: StageAdapterContext,
	css: readonly [number, number],
	junction: { readonly junctionId: string; readonly point: readonly [number, number] },
): number | null {
	const baseY = junctionBaseY(context.snapshot.domain, junction.junctionId);
	const projected = context.project([junction.point[0], baseY, junction.point[1]]);
	if (projected === null) return null;
	const left = projected[0] - context.evaluation.rect.left;
	const top = projected[1] - context.evaluation.rect.top;
	return Math.hypot(css[0] - left, css[1] - top);
}

/**
 * Every Junction and Wall of the accepted source, projected once on its own
 * base. A different-base subject therefore keeps its true projected mark even
 * when it shares plan coordinates with the working base (ML11b).
 */
export function projectedScene(
	document: LayoutDocumentWallFirst,
	adapterContext: StageAdapterContext,
	fallbackBaseY = adapterContext.snapshot.domain.datumMeters,
): {
	junctions: readonly ProjectedJunction[];
	walls: readonly ProjectedWall[];
} {
	const junctionById = new Map(document.junctions.map((junction) => [junction.id, junction]));
	const domain = adapterContext.snapshot.domain;
	const compiledJunctionIds = new Set(
		(domain.geometry.junctions ?? []).map((junction) => junction.junctionId),
	);
	const compiledWallIds = new Set(domain.geometry.walls.map((wall) => wall.wallId));
	const junctionBase = (junctionId: string): number =>
		compiledJunctionIds.has(junctionId) ? junctionBaseY(domain, junctionId) : fallbackBaseY;
	const wallBase = (wallId: string): number =>
		compiledWallIds.has(wallId) ? wallBaseY(domain, wallId) : fallbackBaseY;
	const junctions: ProjectedJunction[] = [];
	for (const junction of document.junctions) {
		const base = junctionBase(junction.id);
		const css = adapterContext.project([junction.point[0], base, junction.point[1]]);
		if (css === null) continue;
		junctions.push({
			id: junction.id,
			css: [
				css[0] - adapterContext.evaluation.rect.left,
				css[1] - adapterContext.evaluation.rect.top,
			],
			point: [junction.point[0], junction.point[1]],
			base,
		});
	}
	const walls: ProjectedWall[] = [];
	// Curved and closed Walls are hit-tested against the compiled samples the
	// Stage actually drew. A chord between their endpoints would miss the
	// body entirely and turn an aimed Opening or T-junction into a free point.
	const compiledByWallId = new Map(
		adapterContext.snapshot.domain.geometry.walls.map((compiled) => [compiled.wallId, compiled]),
	);
	const localCss = (css: readonly [number, number]): readonly [number, number] => [
		css[0] - adapterContext.evaluation.rect.left,
		css[1] - adapterContext.evaluation.rect.top,
	];
	for (const wall of document.walls) {
		const start = junctionById.get(wall.startJunctionId)?.point;
		const end = junctionById.get(wall.endJunctionId)?.point;
		if (start === undefined || end === undefined) continue;
		const base = wallBase(wall.id);
		const startCss = adapterContext.project([start[0], base, start[1]]);
		const endCss = adapterContext.project([end[0], base, end[1]]);
		if (startCss === null || endCss === null) continue;
		let path: readonly LayoutVec2[] | undefined;
		let pathCss: readonly (readonly [number, number])[] | undefined;
		if (wall.centerline.kind !== 'line') {
			const compiled = compiledByWallId.get(wall.id);
			if (compiled !== undefined && compiled.samples.length >= 2) {
				const worldPath = compiled.samples.map(
					(sample) => [sample.point[0], sample.point[1]] as LayoutVec2,
				);
				// The compiled run is canonical, but a Wall's Junction is the authored
				// endpoint. Keep the host path joined to it even at sampling tolerance.
				const near = (a: LayoutVec2, b: readonly [number, number]): boolean =>
					Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-6;
				if (!near(worldPath[0]!, start)) worldPath.unshift([start[0], start[1]]);
				if (!near(worldPath.at(-1)!, end)) worldPath.push([end[0], end[1]]);
				const cssPath: (readonly [number, number])[] = [];
				for (const point of worldPath) {
					const projected = adapterContext.project([point[0], base, point[1]]);
					if (projected === null) {
						cssPath.length = 0;
						break;
					}
					cssPath.push(localCss(projected));
				}
				if (cssPath.length === worldPath.length) {
					path = worldPath;
					pathCss = cssPath;
				}
			}
		}
		walls.push({
			id: wall.id,
			startCss: localCss(startCss),
			endCss: localCss(endCss),
			start: [start[0], start[1]],
			end: [end[0], end[1]],
			base,
			...(path === undefined || pathCss === undefined ? {} : { path, pathCss }),
		});
	}
	return { junctions, walls };
}
