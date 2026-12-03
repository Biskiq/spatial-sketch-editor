/**
 * The qualified ML4 surface base under one Scene subject.
 *
 * Kept apart from `subject-base` because only Scene subjects need the support
 * query. Wall and Unfold controllers read the plain Level/Wall base, and must
 * not inherit the whole support planner (or the Layout kernel it reaches)
 * through a shared module.
 */
import { resolveSceneSupportAtOrBelowOnGeometry } from '@portfolio/project-model/scene-planning';
import type { StageDomainRead } from './accepted-read';
import { sceneEntityBaseY } from './subject-base';

type SubjectSurfaceDomain = Pick<StageDomainRead, 'geometry' | 'datumMeters' | 'references'>;

/** How far above a resting entity's base a Ceiling or hanging reading may look. */
const SCENE_SURFACE_CEILING_METERS = 0.05;

/**
 * The qualified ML4 surface base under a Scene entity's X/Z, or its Level base.
 *
 * A mark on a mezzanine measures from the slab it stands on, not from the Room
 * floor below it. The support query is the canonical lifted-support rule; the
 * Level reader is the floor when no surface is under the entity (for example a
 * wall face outside every floor outline) or when that query cannot pick one of
 * two coplanar surfaces. The two facts never disagree in elevation for a
 * surface on the entity's own Level, so taking the higher base never lifts a
 * Ground object onto a mezzanine above it.
 */
export function sceneEntitySurfaceBaseY(
	domain: SubjectSurfaceDomain,
	position: readonly [number, number, number] | undefined,
): number {
	const levelBase = sceneEntityBaseY(domain, position);
	if (position === undefined) return levelBase;
	const resolved = resolveSceneSupportAtOrBelowOnGeometry({
		geometry: domain.geometry,
		generationId: domain.references.generationId ?? 'stage-subject-surface',
		point: [position[0], position[2]],
		ceiling: position[1] + SCENE_SURFACE_CEILING_METERS,
	});
	return resolved.kind === 'resolved' ? Math.max(levelBase, resolved.support.elevation) : levelBase;
}
