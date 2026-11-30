/**
 * What a Library action names.
 *
 * The Stage calls Apply/Use, but the Library talks about "this surface" or
 * "this object". This maps the accepted selection to exactly the entity or
 * Layout surface a Finish writer already understands, and resolves an
 * inspected user list back to one selection — never to a write.
 */
import type { SceneSurfaceRef } from '@portfolio/project-model/scene';
import type { SemanticReference } from '@portfolio/project-model/references';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import {
	finishKeyOfSurface,
	finishOf,
	inspectFinish,
	isFinishPaintable,
	surfaceFinishFor,
	type FinishKey,
} from '@portfolio/project-model/scene-planning';
import { resolveLayoutSurface, surfaceKey } from '@portfolio/layout-core/plan';
import type { StageAdapterServices } from '../stage/stage-adapter-host';
import type { StageSelectionEntry } from '$lib/authoring/stage/semantic-selection';
import { layoutSurfaceTarget, sceneEntityTarget } from '../look/colour-coat-port';
import type { InspectedFinishUser } from '@portfolio/project-model/scene-planning';
import type { LibraryFinishEntry } from './library-catalogue';
import type { FinishCardTarget } from '../look/finish-card-contract';
import { surfaceTargetComponent, surfaceTargetSubject } from '../look/finish-authoring-contract';

type Snapshot = ReturnType<StageAdapterServices['stage']['snapshot']>;

/** An exact Scene entity target for a Finish registration. */
export function entityReferenceOf(source: ProjectEnvelope, entityId: string): SemanticReference {
	return {
		version: 1,
		domain: 'scene',
		revision: { kind: 'exact', contentRevision: source.units.scene.header.contentRevision },
		subject: { kind: 'entity', id: entityId },
		instancePath: [],
		location: { kind: 'project-root' },
		componentId: null,
		capabilityId: null,
	};
}

/** An exact qualified Layout surface target for a Finish registration. */
export function surfaceReferenceOf(
	source: ProjectEnvelope,
	surface: SceneSurfaceRef,
): SemanticReference {
	return {
		version: 1,
		domain: 'layout',
		revision: { kind: 'exact', contentRevision: source.units.layout.header.contentRevision },
		subject: surfaceTargetSubject(surface),
		instancePath: [],
		location: {
			kind: 'layout-location',
			levelId: source.units.layout.data.levels[0]!.id,
			structureInstancePath: [],
		},
		componentId: surfaceTargetComponent(surface),
		capabilityId: null,
	};
}

export type LibraryTarget =
	| {
			readonly kind: 'entity';
			readonly key: string;
			readonly entityId: string;
			readonly label: string;
			readonly finishKey: FinishKey | null;
	  }
	| {
			readonly kind: 'surface';
			readonly key: string;
			readonly surface: SceneSurfaceRef;
			readonly label: string;
			readonly finishKey: FinishKey | null;
	  };

export function surfaceLabel(surface: SceneSurfaceRef): string {
	if (surface.kind === 'wall-side') return `Wall · ${surface.side}`;
	if (surface.kind === 'room-floor') return 'Floor';
	if (surface.kind === 'room-lid') return 'Ceiling';
	return `Region · ${surface.face}`;
}

function surfaceOfReference(reference: SemanticReference): SceneSurfaceRef | null {
	if (reference.domain !== 'layout') return null;
	const component = reference.componentId;
	if (reference.subject.kind === 'wall') {
		if (component !== 'side:left' && component !== 'side:right') return null;
		return {
			kind: 'wall-side',
			wallId: reference.subject.id,
			side: component === 'side:left' ? 'left' : 'right',
		};
	}
	if (reference.subject.kind === 'room') {
		if (component !== 'floor' && component !== 'lid') return null;
		return component === 'floor'
			? { kind: 'room-floor', roomId: reference.subject.id }
			: { kind: 'room-lid', roomId: reference.subject.id };
	}
	if (reference.subject.kind === 'region') {
		if (component !== 'top' && component !== 'underside') return null;
		return { kind: 'region-face', regionId: reference.subject.id, face: component };
	}
	return null;
}

/**
 * The Finish target the current selection names, or null when it cannot take
 * one (an empty selection, a light, an Artwork, an edge, a dormant surface).
 */
export function libraryTargetOf(
	reference: SemanticReference | null,
	envelope: ProjectEnvelope,
): LibraryTarget | null {
	if (reference === null) return null;
	const scene = envelope.units.scene.data;
	if (reference.domain === 'scene' && reference.subject.kind === 'entity') {
		const entity = scene.entities.find((candidate) => candidate.id === reference.subject.id);
		if (entity === undefined || !isFinishPaintable(entity)) return null;
		return {
			kind: 'entity',
			key: `entity:${entity.id}`,
			entityId: entity.id,
			label: entity.name,
			finishKey: finishOf(entity, scene.materials),
		};
	}
	if (reference.domain !== 'layout') return null;
	const surface = surfaceOfReference(reference);
	if (surface === null) return null;
	const layout = envelope.units.layout.data;
	if (resolveLayoutSurface(layout, surface) !== 'present') return null;
	const assignment = surfaceFinishFor(scene, surface);
	return {
		kind: 'surface',
		key: `surface:${surfaceKey(surface)}`,
		surface,
		label: surfaceLabel(surface),
		finishKey: assignment === null ? null : finishKeyOfSurface(scene, assignment),
	};
}

/**
 * The Library target a Stage pick names (the draft editor's retarget), read
 * fresh from the accepted envelope: null when it cannot take a Finish.
 */
export function libraryTargetOfPick(
	pick:
		| { readonly kind: 'entity'; readonly entityId: string }
		| { readonly kind: 'surface'; readonly surface: SceneSurfaceRef },
	envelope: ProjectEnvelope,
): LibraryTarget | null {
	const scene = envelope.units.scene.data;
	if (pick.kind === 'entity') {
		const entity = scene.entities.find((candidate) => candidate.id === pick.entityId);
		if (entity === undefined || !isFinishPaintable(entity)) return null;
		return {
			kind: 'entity',
			key: `entity:${entity.id}`,
			entityId: entity.id,
			label: entity.name,
			finishKey: finishOf(entity, scene.materials),
		};
	}
	const layout = envelope.units.layout.data;
	if (resolveLayoutSurface(layout, pick.surface) !== 'present') return null;
	const assignment = surfaceFinishFor(scene, pick.surface);
	return {
		kind: 'surface',
		key: `surface:${surfaceKey(pick.surface)}`,
		surface: pick.surface,
		label: surfaceLabel(pick.surface),
		finishKey: assignment === null ? null : finishKeyOfSurface(scene, assignment),
	};
}

/** A selection of every present user an inspection found; dormant surfaces are listed but not selected. */
export function selectionEntriesOfFinishUsers(
	users: readonly InspectedFinishUser[],
	snapshot: Snapshot,
): StageSelectionEntry[] {
	const entries: StageSelectionEntry[] = [];
	for (const user of users) {
		if (user.kind === 'entity') {
			entries.push({ reference: sceneEntityTarget(snapshot, user.entityId) });
		} else if (user.lifecycle === 'present') {
			entries.push({ reference: layoutSurfaceTarget(snapshot, user.surface) });
		}
	}
	return entries;
}

/** Whether a target already wears the Finish: the draft's one pre-condition. */
export function targetWears(target: LibraryTarget | null, finishKey: FinishKey): boolean {
	return target !== null && target.finishKey === finishKey;
}

/** A Finish user as the World sampler's target. */
function worldTargetOf(user: InspectedFinishUser): FinishCardTarget | null {
	return user.kind === 'entity'
		? { kind: 'entity', entityId: user.entityId }
		: user.lifecycle === 'present'
			? { kind: 'surface', surface: user.surface }
			: null;
}

/**
 * The placed use a Finish Detail samples in *This World*.
 *
 * The selected target qualifies when it is one of the Finish's present users.
 * Otherwise a Finish with exactly one present user samples that use; a shared
 * Finish with no selected use is ambiguous and says so rather than guessing.
 * An entry that is not in this project (a saved item, or a curated material
 * nothing wears) has no placed use to sample.
 */
export function libraryWorldTargetOf(
	entry: Pick<LibraryFinishEntry, 'ref'>,
	selection: SemanticReference | null,
	envelope: ProjectEnvelope,
): { readonly target: FinishCardTarget | null; readonly reason: string | null } {
	if (entry.ref === null) return { target: null, reason: 'Place it to see it in this room' };
	const inspection = inspectFinish(envelope, entry.ref);
	if (inspection === null) {
		return { target: null, reason: 'Read the Finish again from the accepted project.' };
	}
	const present = inspection.users.filter(
		(user) => user.kind === 'entity' || user.lifecycle === 'present',
	);
	const selected = libraryTargetOf(selection, envelope);
	const chosen =
		selected !== null && present.some((user) => user.key === selected.key)
			? worldTargetOf(present.find((user) => user.key === selected.key)!)
			: present.length === 1
				? worldTargetOf(present[0]!)
				: null;
	if (chosen !== null) return { target: chosen, reason: null };
	return {
		target: null,
		reason:
			present.length === 0
				? 'Place it to see it in this room'
				: 'Select a placed use to see it in this room',
	};
}
