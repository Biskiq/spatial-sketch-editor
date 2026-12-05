/**
 * The one Wall base reader.
 *
 * A Wall's authored `baseOffset` is floor-local metres above its Level datum;
 * absent means zero. It lives here rather than in the topology layer so the
 * compiler, the planner and the topology gate read exactly one definition.
 */
import type { LayoutWall } from './types';

/** The one base reader: floor-local metres above the Wall's Level datum. */
export function wallBase(wall: Pick<LayoutWall, 'baseOffset'>): number {
	return wall.baseOffset ?? 0;
}
