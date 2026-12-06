/**
 * The F.2 Layout subject scope.
 *
 * Every authored Level is addressable as a `level` subject, and every other
 * subject belongs to the Level its owning record names (a Room's and an
 * Opening's Level are derived from their Walls). A `layout-location`
 * qualification must name an authored Level and, for a non-Level subject, the
 * subject's own Level; `project-root` remains an equally valid qualification of
 * the same subject. A Level that has been deleted takes its subjects with it, so
 * every reference that named them answers `missing`.
 */
import { junctionLevel, layoutJunctionOwnership, roomLevelOf } from '@portfolio/layout-core/wall';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import type {
	ReferenceFailureCode,
	ReferenceLocation,
	ReferenceResolverOutcome,
	SemanticReference,
} from './types';
import { QUALIFY, REACQUIRE } from './unit-repairs';

export type UnitSubject = {
	kind: string;
	id: string;
	instancePath: readonly string[];
	revision: string | null;
	repair?: string;
	failure?: Exclude<ReferenceFailureCode, 'incompatible'>;
	/** The subject's canonical location; project-root when absent. */
	location?: ReferenceLocation;
	/** The authored Level the subject belongs to; absent when it has none. */
	levelId?: string;
};

/**
 * Every addressable Layout subject and the Level ids the unit authors.
 *
 * A subject's Level is its owning record's; a Room's and an Opening's are
 * derived from their Walls. A subject with no single Level (a conflicted
 * Junction or a spanning Room) stays addressable only by `project-root`.
 */
export function layoutUnitSubjects(
	layout: LayoutDocumentWallFirst,
	layoutRevision: string,
): { readonly subjects: UnitSubject[]; readonly levelIds: readonly string[] } {
	const levelIds = layout.levels.map((level) => level.id);
	const levelLocation = (levelId: string): ReferenceLocation => ({
		kind: 'layout-location',
		levelId,
		structureInstancePath: [],
	});
	const wallLevelById = new Map(layout.walls.map((wall) => [wall.id, wall.levelId] as const));
	const regionLevelById = new Map(
		layout.regions.map((region) => [region.id, region.levelId] as const),
	);
	const ownership = layoutJunctionOwnership(layout);
	const onLevel = (levelId: string | undefined) =>
		levelId === undefined ? {} : { levelId, location: levelLocation(levelId) };
	const subjects: UnitSubject[] = [
		...layout.levels.map((level) => ({
			kind: 'level',
			id: level.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			// A Level is the unit root: `project-root` is its canonical location,
			// whichever valid qualification resolved it. Its id is still carried so a
			// `layout-location` naming the Level itself can narrow to it.
			levelId: level.id,
		})),
		...layout.rooms.map((room) => ({
			kind: 'room',
			id: room.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			...onLevel(roomLevelOf(room, wallLevelById, regionLevelById)),
		})),
		...layout.regions.map((region) => ({
			kind: 'region',
			id: region.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			...onLevel(region.levelId),
		})),
		// A void is level-owned like a Region; its explicit target list does not
		// change its level qualification.
		...layout.voids.map((voidRecord) => ({
			kind: 'void',
			id: voidRecord.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			...onLevel(voidRecord.levelId),
		})),
		...layout.walls.map((wall) => ({
			kind: 'wall',
			id: wall.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			...onLevel(wall.levelId),
		})),
		...layout.openings.map((opening) => ({
			kind: 'opening',
			id: opening.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			...onLevel(wallLevelById.get(opening.wallId)),
		})),
		...layout.junctions.map((junction) => ({
			kind: 'junction',
			id: junction.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			...onLevel(junctionLevel(ownership, junction.id)),
		})),
		...layout.objects.map((object) => ({
			kind: 'object',
			id: object.id,
			instancePath: [] as readonly string[],
			revision: layoutRevision,
			...onLevel(object.levelId),
		})),
	];
	return { subjects, levelIds };
}

export function layoutScoped(
	subjects: readonly UnitSubject[],
	reference: SemanticReference,
	contentRevision: string,
	levelIds: readonly string[],
): ReferenceResolverOutcome {
	const component = reference.componentId;
	const validComponent =
		component === null ||
		(reference.subject.kind === 'wall' &&
			(component === 'side:left' || component === 'side:right')) ||
		(reference.subject.kind === 'room' && (component === 'floor' || component === 'lid')) ||
		(reference.subject.kind === 'region' &&
			(component === 'top' || component === 'underside' || component === 'edge'));
	if (!validComponent || reference.capabilityId !== null) {
		return {
			kind: 'missing',
			message: 'this unit authors no such component or capability',
			repairs: REACQUIRE,
		};
	}
	const location = reference.location;
	if (location.kind === 'layout-location') {
		if (!levelIds.includes(location.levelId)) {
			return {
				kind: 'missing',
				message: `the Layout unit authors levels ${levelIds.map((id) => `"${id}"`).join(', ')} and no level "${location.levelId}"`,
				repairs: REACQUIRE,
			};
		}
		if (location.structureInstancePath.length > 0) {
			return {
				kind: 'missing',
				message: 'the Layout unit authors no structure instances',
				repairs: REACQUIRE,
			};
		}
	}
	if (reference.instancePath.length > 0) {
		return {
			kind: 'missing',
			message: 'the Layout unit authors no nested instances',
			repairs: REACQUIRE,
		};
	}
	const byId = subjects.filter(
		(subject) => subject.kind === reference.subject.kind && subject.id === reference.subject.id,
	);
	// A Layout location narrows to the subjects that live on that Level; the
	// Level subject itself names its own. An unqualified reference may find a
	// subject that is genuinely unique.
	const candidates =
		location.kind === 'layout-location'
			? byId.filter((subject) => subject.levelId === location.levelId)
			: byId;
	if (candidates.length === 0) {
		return {
			kind: 'missing',
			message:
				byId.length > 0 && location.kind === 'layout-location'
					? `${reference.subject.kind} "${reference.subject.id}" is not on level "${location.levelId}"`
					: `the Layout unit has no ${reference.subject.kind} "${reference.subject.id}"`,
			repairs: REACQUIRE,
		};
	}
	if (candidates.length > 1) {
		return {
			kind: 'repair-required',
			message: `${candidates.length} ${reference.subject.kind} subjects carry the id "${reference.subject.id}"; the reference names no qualified subject`,
			repairs: QUALIFY,
		};
	}
	const found = candidates[0]!;
	if (found.revision === null || found.repair !== undefined) {
		return {
			kind: found.failure ?? 'repair-required',
			message:
				found.repair ??
				`${reference.subject.kind} "${reference.subject.id}" has no resolved content revision`,
			repairs: REACQUIRE,
		};
	}
	if (contentRevision !== found.revision) {
		return {
			kind: 'repair-required',
			message: 'the reference revision names content this unit does not hold',
			repairs: REACQUIRE,
		};
	}
	return {
		kind: 'resolved',
		contentRevision: found.revision,
		location: found.location ?? { kind: 'project-root' },
	};
}
