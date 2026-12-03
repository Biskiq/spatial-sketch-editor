import type { LayoutVec2 } from '../coordinates';
import { convexRings, intersectRings, signedArea } from './clip';

/**
 * The exact area two simple X/Z rings share, by the stage's own convex clipping.
 * Either ring may be concave or clockwise. A support qualifier reads this as
 * contact only above its own positive-area threshold.
 */
export function ringOverlapArea(a: readonly LayoutVec2[], b: readonly LayoutVec2[]): number {
	const left = convexRings(a.map(([x, z]) => [x, z] as LayoutVec2));
	const right = convexRings(b.map(([x, z]) => [x, z] as LayoutVec2));
	if (left.length === 0 || right.length === 0) return 0;
	return intersectRings(left, right).reduce((sum, ring) => sum + Math.abs(signedArea(ring)), 0);
}
