import type { LayoutVec2 } from './coordinates';
import type { LayoutBounds2 } from './types';

/** Expand a compiled `LayoutBounds2` in place. */
export function includeBounds2(bounds: LayoutBounds2, min: LayoutVec2, max: LayoutVec2): void {
	bounds.min[0] = Math.min(bounds.min[0], min[0]);
	bounds.min[1] = Math.min(bounds.min[1], min[1]);
	bounds.max[0] = Math.max(bounds.max[0], max[0]);
	bounds.max[1] = Math.max(bounds.max[1], max[1]);
}
