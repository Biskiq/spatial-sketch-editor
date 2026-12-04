/**
 * 3D pick ranking by depth along the pointer's ray (ML9, §6.6).
 *
 * In 3D every visible subject is pickable, and a Wall behind another (a Ground
 * Wall behind the Gallery Wall stacked on it, or behind the Gallery floor)
 * projects under the same pixel. The surface the creator sees is the nearest
 * one the ray crosses; identity order is only the Plan's rank.
 */
import type { Vec3 } from '@portfolio/camera-core/camera';
import {
	pointerRay,
	type PointerRay,
	type ViewportEvaluation,
	type ViewportEvaluationToken,
} from '@portfolio/camera-core/viewport';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { surfaceDepth, type StagePick } from './plan-pick-geometry';

/** A 3D pick reads every storey; the Plan pick reads its own vertical reading. */
export const WHOLE = { vertical: 'whole' } as const;

/** The pointer's ray and the best candidate so far, with the depth it was ranked at. */
export type DepthRank<T> = { readonly ray: PointerRay; winner: T | null; depth: number | null };

/** The depth rank of a 3D pick, or `null` where the Plan's identity rank applies. */
export function depthRankFor<T>(
	css: readonly [number, number],
	evaluation: ViewportEvaluation,
	token: ViewportEvaluationToken,
	ranked: boolean,
): DepthRank<T> | null {
	if (!ranked || evaluation.renderedReading === 'plan') return null;
	const result = pointerRay(css, evaluation, token);
	return result.kind === 'ray' ? { ray: result.ray, winner: null, depth: null } : null;
}

/**
 * Offer a candidate; the rank owns it, so this answers `true`. A surface the ray
 * truly crosses beats a near miss, nearer beats farther, and otherwise the first
 * candidate stands.
 */
export function offerByDepth<T extends { readonly pick: StagePick }>(
	rank: DepthRank<T>,
	candidate: T,
): true {
	const depth =
		candidate.pick.distanceCss === 0 ? surfaceDepth(rank.ray, candidate.pick.surface) : null;
	if (
		rank.winner === null ||
		(depth !== null && (rank.depth === null || depth < rank.depth - 1e-6))
	) {
		rank.winner = candidate;
		rank.depth = depth;
	}
	return true;
}

/**
 * The point on a level segment nearest a ray: the closest-points solution of the
 * two lines, clamped to the segment. Screen-space interpolation is not
 * perspective-correct along a receding edge.
 */
export function rayPointOnSegment(
	ray: {
		readonly origin: readonly [number, number, number];
		readonly direction: readonly [number, number, number];
	},
	start: LayoutVec2,
	end: LayoutVec2,
	elevation: number,
): Vec3 {
	const amount = rayClosestOnSegment(ray.origin, ray.direction, start, end, elevation);
	return [
		start[0] + (end[0] - start[0]) * amount,
		elevation,
		start[1] + (end[1] - start[1]) * amount,
	];
}

function rayClosestOnSegment(
	origin: readonly [number, number, number],
	direction: readonly [number, number, number],
	start: LayoutVec2,
	end: LayoutVec2,
	elevation: number,
): number {
	const u: Vec3 = [end[0] - start[0], 0, end[1] - start[1]];
	const w: Vec3 = [start[0] - origin[0], elevation - origin[1], start[1] - origin[2]];
	const a = u[0] * u[0] + u[2] * u[2];
	const b = u[0] * direction[0] + u[2] * direction[2];
	const c = direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2];
	const d = u[0] * w[0] + u[2] * w[2];
	const e = direction[0] * w[0] + direction[1] * w[1] + direction[2] * w[2];
	const denom = a * c - b * b;
	if (!(a > 0) || !(Math.abs(denom) > 1e-12)) return 0;
	return Math.min(1, Math.max(0, (b * e - c * d) / denom));
}
