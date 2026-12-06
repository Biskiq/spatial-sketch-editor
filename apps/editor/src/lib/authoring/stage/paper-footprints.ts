/** The outline-only drawing of one projected footprint, including hole rings. */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { PaperFootprintDraw, PaperSegment } from './paper-plan';

type FootprintDrawSource = {
	readonly entityId: string;
	readonly componentId?: string;
	readonly kind: PaperFootprintDraw['kind'];
	readonly points: readonly LayoutVec2[];
	readonly polygons?: readonly (readonly LayoutVec2[])[];
	readonly holes?: readonly (readonly LayoutVec2[])[];
};

export function footprintDraw(
	footprint: FootprintDrawSource,
	drawing: {
		readonly layer: PaperFootprintDraw['layer'];
		readonly elevationMeters: number;
		readonly unionOutline: (polygons: readonly (readonly LayoutVec2[])[]) => PaperSegment[];
		readonly ringSegments: (ring: readonly LayoutVec2[]) => PaperSegment[];
	},
): PaperFootprintDraw {
	const polygons =
		footprint.polygons !== undefined && footprint.polygons.length > 0
			? footprint.polygons
			: footprint.points.length >= 2
				? [footprint.points]
				: [];
	const holes = footprint.holes ?? [];
	const segments =
		footprint.polygons !== undefined && footprint.polygons.length > 0
			? drawing.unionOutline(footprint.polygons)
			: drawing.ringSegments(footprint.points);
	for (const hole of holes) segments.push(...drawing.ringSegments(hole));
	return {
		key:
			footprint.componentId === undefined
				? `paper:footprint:${footprint.entityId}`
				: `paper:part:${JSON.stringify([footprint.entityId, footprint.componentId])}`,
		entityId: footprint.entityId,
		...(footprint.componentId === undefined ? {} : { componentId: footprint.componentId }),
		kind: footprint.kind,
		layer: drawing.layer,
		treatment: 'footprint',
		elevationMeters: drawing.elevationMeters,
		segments,
		polygons,
		holes,
	};
}
