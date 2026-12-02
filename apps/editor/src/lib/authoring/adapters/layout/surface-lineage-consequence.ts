/** The Join gesture's preview reads the exact Scene transfer used by its planner. */
import {
	applySurfaceLineage,
	surfaceLineageConsequence,
} from '@portfolio/project-model/scene-planning';
import type { LayoutSurfaceLineage } from '@portfolio/layout-core/plan';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import type { ProjectEnvelope } from '@portfolio/project-model/units';

export function layoutSurfaceLineageConsequence(input: {
	readonly source: ProjectEnvelope;
	readonly beforeLayout: LayoutDocumentWallFirst;
	readonly afterLayout: LayoutDocumentWallFirst;
	readonly lineage: LayoutSurfaceLineage;
}): string {
	const result = applySurfaceLineage({
		beforeScene: input.source.units.scene.data,
		beforeLayout: input.beforeLayout,
		afterLayout: input.afterLayout,
		lineage: input.lineage,
		source: input.source,
	});
	return result.kind === 'ready' ? surfaceLineageConsequence(result.report) : result.message;
}
