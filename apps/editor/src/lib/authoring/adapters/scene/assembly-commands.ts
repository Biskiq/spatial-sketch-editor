import type { AuthoringIntent } from '@portfolio/project-model/f4';
import {
	objectDefinitionLibraryDefinition,
	type ObjectDefinitionLibraryPayload,
} from '@portfolio/project-model/library';
import {
	EDIT_OBJECT_DEFINITION,
	allObjectDefinitionMemberIds,
	componentForm,
	evaluateObjectDefinition,
	objectDefinitionBounds,
	objectDefinitionOf,
	type ObjectComponent,
} from '@portfolio/project-model/scene-planning';
import type {
	StageAdapterServices,
	StageReadSnapshot,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageEnvelope, stageScene } from '$lib/authoring/stage/stage-adapter-host';
import { sceneEntityReference } from './placement';
import { objectDefinitionCopyIntent } from './object-definition-copy-intent';
import { DEFAULT_REVOLVE_MERIDIAN, standardOutline } from './shape/outline';

export function assemblyOf(snapshot: StageReadSnapshot, rootId: string) {
	const root = stageScene(snapshot).entities.find((entity) => entity.id === rootId);
	if (root?.kind !== 'assembly') return null;
	const definition = objectDefinitionOf(stageEnvelope(snapshot), root)?.objectDefinition;
	return definition === undefined ? null : { root, definition };
}

export function assemblyActiveComponents(snapshot: StageReadSnapshot, rootId: string) {
	const assembly = assemblyOf(snapshot, rootId);
	if (assembly === null) return [];
	const evaluated = evaluateObjectDefinition(assembly.definition);
	return evaluated.kind === 'evaluated'
		? evaluated.activeComponents
		: assembly.definition.components;
}

export function assemblyPartOf(snapshot: StageReadSnapshot, rootId: string, componentId: string) {
	const assembly = assemblyOf(snapshot, rootId);
	if (assembly === null) return null;
	const literal = assembly.definition.components.find((entry) => entry.id === componentId) ?? null;
	const evaluated = evaluateObjectDefinition(assembly.definition);
	if (evaluated.kind === 'evaluated') {
		const entry = evaluated.parts.find((p) => p.id === componentId);
		if (entry === undefined) return null;
		return {
			kind: entry.kind,
			part: entry.component,
			source: entry.kind === 'literal' ? literal : null,
			form: componentForm(assembly.root, entry.component),
			suppressed: entry.suppressed,
			...(entry.repeatId === undefined ? {} : { repeatId: entry.repeatId }),
			...(entry.ordinal === undefined ? {} : { ordinal: entry.ordinal }),
		};
	}
	return literal === null
		? null
		: {
				kind: 'literal' as const,
				part: literal,
				source: literal,
				form: componentForm(assembly.root, literal),
				suppressed: false,
			};
}

export function objectPartReference(
	snapshot: StageReadSnapshot,
	rootId: string,
	componentId: string | null,
) {
	return { ...sceneEntityReference(rootId, snapshot.domain.unitRevisions.scene), componentId };
}

export function selectObjectPart(
	services: StageAdapterServices,
	rootId: string,
	componentId: string | null,
) {
	const reference = objectPartReference(services.stage.snapshot(), rootId, componentId);
	services.stage.setSelection({ ordered: [{ reference }], primary: reference });
}

function allocate(kind: string) {
	return { kind, id: crypto.randomUUID() };
}

type Action = 'promote' | 'add' | 'revise' | 'duplicate-part' | 'remove' | 'duplicate-object';

export function assemblyIntent(
	snapshot: StageReadSnapshot,
	rootId: string,
	componentId: string | null,
	action: Action,
	allocations: AuthoringIntent['allocatedIds'] = [],
	component?: ObjectComponent,
): AuthoringIntent {
	return {
		version: 1,
		kind: EDIT_OBJECT_DEFINITION,
		operationId: crypto.randomUUID(),
		expectedRevision: snapshot.acceptedRevision,
		targets: [objectPartReference(snapshot, rootId, componentId)],
		payload: component === undefined ? { action } : { action, component },
		capturedInputs: [],
		allocatedIds: [allocate('object-definition-revision'), ...allocations],
	};
}

export async function promoteObject(services: StageAdapterServices, rootId: string) {
	const intent = assemblyIntent(services.stage.snapshot(), rootId, null, 'promote', [
		allocate('object-definition'),
		allocate('object-component'),
	]);
	return services.authoring.accept(intent);
}

export async function duplicateAssembly(services: StageAdapterServices, rootId: string) {
	const snapshot = services.stage.snapshot();
	const assembly = assemblyOf(snapshot, rootId);
	if (assembly === null) return { kind: 'refused' as const, message: 'The object is unavailable.' };
	const id = allocate('scene-entity');
	const intent = assemblyIntent(snapshot, rootId, null, 'duplicate-object', [
		id,
		allocate('object-definition'),
		...allObjectDefinitionMemberIds(assembly.definition).map(() => allocate('object-component')),
		...(assembly.definition.parameters ?? []).map(() => allocate('object-parameter')),
		...(assembly.definition.bindings ?? []).map(() => allocate('object-binding')),
		...(assembly.definition.repeats ?? []).map(() => allocate('object-repeat')),
	]);
	const outcome = await services.authoring.accept(intent);
	if (outcome.kind === 'installed' && !services.stage.postureScoped())
		selectObjectPart(services, id.id, null);
	return outcome;
}

export async function addAssemblyPart(
	services: StageAdapterServices,
	rootId: string,
	shape: 'box' | 'round' | 'revolve',
) {
	const snapshot = services.stage.snapshot();
	const assembly = assemblyOf(snapshot, rootId);
	if (assembly === null) return { kind: 'refused' as const, message: 'The object is unavailable.' };
	const id = allocate('object-component');
	let form: ObjectComponent['leaf']['form'];
	let name: string;
	if (shape === 'revolve') {
		name = 'Turned';
		form = {
			generator: {
				kind: 'revolve',
				axis: 'y',
				seam: 0,
				outline: DEFAULT_REVOLVE_MERIDIAN.map((point, index) => ({ ...point, key: index + 1 })),
			},
			scale: [1, 1, 1],
			nextKey: DEFAULT_REVOLVE_MERIDIAN.length + 1,
		};
	} else {
		const outline = standardOutline(shape, { u: 0, v: 0 });
		if (outline.kind !== 'outline')
			return { kind: 'refused' as const, message: 'The part outline is unavailable.' };
		name = shape === 'box' ? 'Box' : 'Round';
		form = {
			generator: {
				kind: 'extrude',
				plane: 'plan',
				outline: outline.outline.map((point, index) => ({ ...point, key: index + 1 })),
				extent: 0.2,
				holes: [],
			},
			scale: [1, 1, 1],
			nextKey: outline.outline.length + 1,
		};
	}
	const component: ObjectComponent = {
		id: id.id,
		name,
		position: [0, objectDefinitionBounds(assembly.definition).max[1], 0],
		rotation: [0, 0, 0],
		leaf: {
			kind: 'form',
			form,
			materialId: assembly.definition.components[0]!.leaf.materialId,
			castShadow: true,
			receiveShadow: true,
		},
	};
	const outcome = await services.authoring.accept(
		assemblyIntent(snapshot, rootId, null, 'add', [id], component),
	);
	if (outcome.kind === 'installed') selectObjectPart(services, rootId, id.id);
	return outcome;
}

/**
 * Insert one detached saved assembly at a support-resolved world X/Z.
 *
 * The item is the source: the new root, definition and definition revision are
 * captured before planning, and every part gets an explicit fresh identity in
 * `componentRemap`. The one `place-object-definition-copy` intent installs the
 * root, definition resource and exact lock as one accepted result, so a refusal
 * leaves the project unchanged. The copy holds no link to the library item.
 */
export async function insertObjectDefinitionCopy(
	services: StageAdapterServices,
	item: ObjectDefinitionLibraryPayload,
	options: {
		readonly worldXZ?: readonly [number, number];
		readonly yaw?: number;
		/** The destination still owns this request; a retired task writes nothing. */
		readonly isCurrent?: () => boolean;
	} = {},
) {
	const snapshot = services.stage.snapshot();
	const definition = objectDefinitionLibraryDefinition(item);
	const contactMinY = objectDefinitionBounds(definition).min[1];
	const entity = allocate('scene-entity');
	const definitionId = allocate('object-definition');
	const revision = allocate('object-definition-revision');
	const componentRemap = allObjectDefinitionMemberIds(definition).map((from) => ({
		from,
		to: crypto.randomUUID(),
	}));
	const parameterRemap = (item.parameters ?? []).map((p) => ({
		from: p.id,
		to: crypto.randomUUID(),
	}));
	const bindingRemap = (item.bindings ?? []).map((b) => ({
		from: b.id,
		to: crypto.randomUUID(),
	}));
	const repeatRemap = (item.repeats ?? []).map((r) => ({
		from: r.id,
		to: crypto.randomUUID(),
	}));
	const worldXZ = options.worldXZ ?? [0, 0];
	const intent = objectDefinitionCopyIntent({
		expectedRevision: snapshot.acceptedRevision,
		item,
		name: item.name,
		worldXZ,
		yaw: options.yaw ?? 0,
		contactMinY,
		componentRemap,
		parameterRemap,
		bindingRemap,
		repeatRemap,
		entityId: entity.id,
		definitionId: definitionId.id,
		revisionId: revision.id,
		operationId: crypto.randomUUID(),
	});
	// The read that produced this item awaited the network. Check the destination
	// immediately before acceptance, so a cancelled task or replaced project
	// cannot install the source it was still reading.
	if (options.isCurrent !== undefined && !options.isCurrent()) {
		return {
			kind: 'refused' as const,
			code: 'cancelled',
			message: 'The Stage changed before the saved object could be inserted.',
		};
	}
	const outcome = await services.authoring.accept(intent);
	if (outcome.kind === 'installed' && options.isCurrent?.() !== false)
		selectObjectPart(services, entity.id, null);
	return outcome;
}

export async function changeAssemblyPart(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	partId: string,
	action: 'revise' | 'duplicate-part' | 'remove',
	part?: ObjectComponent,
) {
	const copy = action === 'duplicate-part' ? allocate('object-component') : null;
	const outcome = await services.authoring.accept(
		assemblyIntent(snapshot, rootId, partId, action, copy === null ? [] : [copy], part),
	);
	if (outcome.kind === 'installed' && action !== 'revise')
		selectObjectPart(services, rootId, copy?.id ?? null);
	return outcome;
}

export function assemblyPartCardName(
	services: StageAdapterServices,
	rootId: string,
	componentId: string,
) {
	const partInfo = assemblyPartOf(services.stage.snapshot(), rootId, componentId);
	if (partInfo === null || partInfo.kind !== 'literal') return null;
	return {
		value: partInfo.part.name,
		async commit(name: string) {
			const opening = services.stage.snapshot();
			const current = assemblyPartOf(opening, rootId, componentId)?.source ?? null;
			if (current === null)
				return { kind: 'refused' as const, code: 'refused', message: 'The part is unavailable.' };
			const result = await changeAssemblyPart(services, opening, rootId, componentId, 'revise', {
				...current,
				name: name.trim(),
			});
			return result.kind === 'refused'
				? { kind: 'refused' as const, code: 'refused', message: result.message }
				: { kind: 'accepted' as const };
		},
	};
}
