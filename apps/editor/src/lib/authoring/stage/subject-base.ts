/**
 * ML6b — the Stage's subject base.
 *
 * `StageDomainRead.datumMeters` is a **view** fact: the working datum the Plan
 * cut, the Sheet and the creation plane stand on. A mark, handle, readout or
 * gesture on an *existing* subject reads that subject's own **geometry** fact
 * instead — its Level datum (plus a Wall's `baseOffset` once ML11b lands) —
 * through layout-core's one `subjectBaseReader` (C1, §2.4.2). Reading the
 * working datum for a subject on another Level makes the thing being dragged,
 * measured or drawn jump by the storey height (#460 §8.2).
 *
 * Every lookup here is total. A subject the compiled geometry does not carry
 * (an empty source, a hand-built snapshot) has no geometry fact to read; it is
 * drawn where it would be created, on the working datum. That is the only
 * fallback, and it never answers a silent origin.
 */
import { floorDatumMap, subjectBaseReader } from '@portfolio/layout-core/geometry';
import { resolveSceneSupportAtOrBelowOnGeometry } from '@portfolio/project-model/scene-planning';
import type { StageDomainRead } from './accepted-read';

type SubjectBaseDomain = Pick<StageDomainRead, 'geometry' | 'datumMeters'>;
type SubjectSurfaceDomain = SubjectBaseDomain & Pick<StageDomainRead, 'references'>;

/** The world base of a compiled Level, or the working datum when it is not compiled. */
export function levelBaseY(domain: SubjectBaseDomain, levelId: string | undefined): number {
	if (levelId === undefined) return domain.datumMeters;
	const floor = domain.geometry.floors.find((candidate) => candidate.floorId === levelId);
	return floor === undefined ? domain.datumMeters : subjectBaseReader(domain.geometry)(floor);
}

/** The world base of a Wall: its Level datum plus (ML11b) its own offset. */
export function wallBaseY(domain: SubjectBaseDomain, wallId: string): number {
	const wall = domain.geometry.walls.find((candidate) => candidate.wallId === wallId);
	return wall === undefined ? domain.datumMeters : subjectBaseReader(domain.geometry)(wall);
}

/** The world base of a Junction: the Level its incident Walls share. */
export function junctionBaseY(domain: SubjectBaseDomain, junctionId: string): number {
	const junction = (domain.geometry.junctions ?? []).find(
		(candidate) => candidate.junctionId === junctionId,
	);
	return junction === undefined ? domain.datumMeters : subjectBaseReader(domain.geometry)(junction);
}

/** The world base of a Room: its own Level datum. */
export function roomBaseY(domain: SubjectBaseDomain, roomId: string): number {
	const room = domain.geometry.rooms.find((candidate) => candidate.roomId === roomId);
	return room === undefined ? domain.datumMeters : subjectBaseReader(domain.geometry)(room);
}

/** Below this, a Scene entity resting exactly on a datum still reads as on that Level. */
const SCENE_LEVEL_TOLERANCE_METERS = 1e-6;

/**
 * The Level datum a Scene entity stands in: the highest compiled datum at or
 * below its position, or the lowest datum when it is below every Level.
 *
 * A Scene entity names no Level, so its readouts (a Light's height, an
 * Artwork's hang) measure from the storey it occupies. On a single-level
 * project this is that one datum, exactly as before. The qualified-surface base
 * a placed entity rests on or hangs from (§2.4.2) is T2 P9's; this reader is the
 * interim Level-datum base it will refine, and the only one the Stage uses.
 */
export function sceneEntityBaseY(
	domain: SubjectBaseDomain,
	/** An absent entity (a Card with no Light) is drawn where it would be created. */
	position: readonly [number, number, number] | undefined,
): number {
	return (
		(position === undefined ? undefined : sceneEntityLevel(domain, position)?.baseY) ??
		domain.datumMeters
	);
}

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

/** The compiled Level a Scene entity stands in and its base, or `null` with no compiled Level. */
export function sceneEntityLevel(
	domain: Pick<StageDomainRead, 'geometry'>,
	position: readonly [number, number, number],
): { readonly levelId: string; readonly baseY: number } | null {
	let below: { levelId: string; baseY: number } | null = null;
	let lowest: { levelId: string; baseY: number } | null = null;
	for (const [levelId, baseY] of floorDatumMap(domain.geometry)) {
		if (lowest === null || baseY < lowest.baseY) lowest = { levelId, baseY };
		if (
			baseY <= position[1] + SCENE_LEVEL_TOLERANCE_METERS &&
			(below === null || baseY > below.baseY)
		)
			below = { levelId, baseY };
	}
	return below ?? lowest;
}
