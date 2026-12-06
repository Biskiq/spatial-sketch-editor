import { regionUndersideAt } from '../room/region/form';
import type { LayoutVec2 } from './coordinates';
import { LAYOUT_GEOMETRY_EPSILON } from './openings';
import { convexRings, intersectRings } from './surface-stage/clip';
import type { CompiledRegion } from './types';

/** Once plan overlap is established, qualify the roof's underside over that overlap. */
export function overheadRegionRisesAbove(
	region: CompiledRegion,
	outline: LayoutVec2[],
	elevation: number,
): boolean {
	if (region.role !== 'overhead') return false;
	const minHeight = elevation + LAYOUT_GEOMETRY_EPSILON;
	if (region.bottomY > minHeight) return true;
	const form = region.form;
	if (form === undefined || form.kind === 'flat') return false;
	const outlineRings = convexRings(outline);
	const facts = {
		role: region.role,
		form,
		datumY: region.datumY ?? region.bottomY,
		thickness: region.thickness ?? region.topY - region.bottomY,
		footprint: region.footprint,
	};
	// The underside over each facet is affine, so a maximum over a positive-area
	// intersection is attained on one of the intersection's vertices.
	return region.faces.some(({ surface, polygon }) => {
		if (surface !== 'underside' || !polygon.some(([, y]) => y > minHeight)) return false;
		const facet = polygon.map(([x, , z]): LayoutVec2 => [x, z]);
		return intersectRings(outlineRings, convexRings(facet)).some((ring) =>
			ring.some((point) => regionUndersideAt(facts, point) > minHeight),
		);
	});
}
