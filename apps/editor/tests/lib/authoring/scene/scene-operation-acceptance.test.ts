/**
 * Scene operation acceptance through the landed F.4 coordinator: atomic install/history,
 * Undo/Redo, refusals without mutation, native forms, catalogue/creator model grants,
 * My Objects copies and correspondence. The shared project fixture and planners live once here.
 */
import { describe, expect, it } from 'vitest';
import {
	createScenePlanners,
	checkSceneRecordScope,
	creatorModelDefinition,
	creatorModelResourceEntry,
	creatorModelResourcePayload,
	evaluateSceneForm,
	finalizeSceneCandidate,
	type NormalizedPlacementDefinition
} from '@portfolio/project-model/scene-planning';
import { formMeshDigest } from '@portfolio/geometry-core';
import type { AuthoringIntent, DomainPlanner } from '@portfolio/project-model/f4';
import type { SceneDocument, SceneEntity, ScenePrimitiveEntity, Vec3 } from '@portfolio/project-model/scene';
import type { SemanticReference } from '@portfolio/project-model/references';
import {
	replaceUnitData,
	serializeProjectEnvelope,
	validateProjectEnvelope,
	captureUnitSave,
	readUnitEnvelopeForSave,
	type CameraFreeSceneDocument,
	type ExperienceUnitPayload,
	type ProjectEnvelope
} from '@portfolio/project-model/units';
import {
	canonicalFormLibraryBytes,
	formLibraryContentId,
	formLibraryPayloadFromEntity,
	readFormLibraryBytes
} from '@portfolio/project-model/library';
import { createEmptyWallFirstLayoutDocument, planCommitLayoutObjectPreset, planWallChain, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { nextLayoutPresetObjectId } from '@portfolio/layout-core/plan';
import {
	catalogueModelDefinition,
	nativePlacementDefinition,
} from '$lib/authoring/scene/object-definition-policy';
import { composeColdReleaseBundle } from '$lib/visitor/visitor-cold-runtime';
import type { AcceptanceCoordinator } from '$lib/authoring/f4/acceptance-coordinator';
import {
	PROOF_LAYOUT_TRANSFORM_KIND,
	createProofLayoutPlanner,
	layoutObjectReference,
	proofIntent
} from '../__fixtures__/f4-current-source-fixtures';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { EXPERIENCE } from '../../experience/fixtures';
import {
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	admitUnitContent,
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject
} from '../__fixtures__/unit-envelope-fixtures';


const BOOT_REVISION = { projectId: 'project-scene-operations', revisionId: 'revision-1' };
const ELEVATION = 2.5;

function box(id: string, position: Vec3, scale = 1): ScenePrimitiveEntity {
	return {
		kind: 'primitive',
		primitive: 'box',
		id,
		name: id,
		dimensions: { width: 1, height: 1, depth: 1 },
		materialId: 'plaster-warm',
		castShadow: true,
		receiveShadow: true,
		position,
		rotation: [0, 0, 0],
		scale
	};
}

function sceneWith(
	entities: readonly SceneEntity[],
	clusters: SceneDocument['clusters'] = undefined
): SceneDocument {
	return {
		formatVersion: 1,
		textures: [],
		materials: [],
		entities: [...entities],
		...(clusters === undefined ? {} : { clusters }),
		navigationNodes: [
			{
				id: 'tour-a',
				label: 'Tour A',
				position: [1, 1.65, 1],
				cameraTarget: [1, 1.25, -2],
				fov: 54,
				connectedNodeIds: ['tour-b'],
			},
			{
				id: 'tour-b',
				label: 'Tour B',
				position: [4, 1.65, 3],
				cameraTarget: [4, 1.25, 0],
				fov: 54,
				connectedNodeIds: ['tour-a'],
			}
		],
		connections: [
			{
				id: 'tour-a-b',
				fromNodeId: 'tour-a',
				toNodeId: 'tour-b',
				clearance: 0.35,
				positionPath: { kind: 'auto-bezier', anchors: [] }
			}
		]
	};
}

function enclosedLayout(elevation = 0): LayoutDocumentFields {
	const base = createEmptyWallFirstLayoutDocument();
	const planned = planWallChain({
		baseline: { ...base, levels: [{ ...base.levels[0]!, elevation }] },
		points: [
			[0, 0],
			[7, 0],
			[7, 6],
			[0, 6]
		],
		close: true,
		capture: freshCapture(),
		levelId: base.levels[0]!.id
	});
	if (planned.kind !== 'success') throw new Error('the conformance enclosure was refused');
	return planned.document;
}

type LegacyConformanceProject = {
	readonly id: string;
	readonly name: string;
	readonly layout: LayoutDocumentFields;
	readonly scene: SceneDocument;
};

/** A supported project plus one real Layout object for the mixed-domain history. */
function conformanceProject(
	elevation = ELEVATION,
	projectId = BOOT_REVISION.projectId
): {
	readonly project: LegacyConformanceProject;
	readonly layoutObjectId: string;
} {
	const objectDocument = enclosedLayout(elevation);
	const objectCapture = freshCapture();
	const objectPlan = planCommitLayoutObjectPreset(
		objectDocument,
		'plinth',
		[0, 0],
		0,
		nextLayoutPresetObjectId(objectDocument, objectCapture),
		objectDocument.levels[0]!.id
	);
	if (objectPlan.kind !== 'success' || objectPlan.createdObjectId === undefined) {
		throw new Error('the conformance Layout object was refused');
	}
	const entity = box('entity-a', [3, elevation + 0.5, 2]);
	return {
		project: {
			id: projectId,
			name: 'Scene operations conformance',
			layout: objectPlan.document,
			scene: sceneWith(
				[entity, box('entity-b', [1, elevation + 0.5, 1]), box('entity-c', [2, elevation + 0.5, 1])],
				[{ id: 'cluster-1', name: 'Group', memberIds: ['entity-b', 'entity-c'] }]
			)
		},
		layoutObjectId: objectPlan.createdObjectId
	};
}

function entityTarget(contentId: string, entityId: string): SemanticReference {
	return {
		version: 1,
		domain: 'scene',
		revision: { kind: 'exact', contentRevision: contentId },
		subject: { kind: 'entity', id: entityId },
		instancePath: [],
		location: { kind: 'project-root' },
		componentId: null,
		capabilityId: null
	};
}

function sceneIntent(input: {
	readonly kind: string;
	readonly operationId: string;
	readonly intentRevision: { projectId: string; revisionId: string };
	readonly contentId: string;
	readonly entityId: string;
	readonly payload: unknown;
	readonly allocatedId?: string;
}): AuthoringIntent {
	return {
		version: 1,
		kind: input.kind,
		operationId: input.operationId,
		expectedRevision: input.intentRevision,
		targets: [entityTarget(input.contentId, input.entityId)],
		payload: input.payload as AuthoringIntent['payload'],
		capturedInputs: [],
		allocatedIds:
			input.allocatedId === undefined ? [] : [{ kind: 'scene-entity', id: input.allocatedId }]
	};
}

function createFormIntent(input: {
	readonly intentRevision: { projectId: string; revisionId: string };
	readonly operationId: string;
	readonly entityId: string;
	readonly payload: Record<string, unknown>;
}): AuthoringIntent {
	return {
		version: 1,
		kind: 'create-form',
		operationId: input.operationId,
		expectedRevision: input.intentRevision,
		targets: [],
		payload: input.payload as AuthoringIntent['payload'],
		capturedInputs: [],
		allocatedIds: [{ kind: 'scene-entity', id: input.entityId }]
	};
}

function placeIntent(input: {
	readonly intentRevision: { projectId: string; revisionId: string };
	readonly operationId: string;
	readonly entityId: string;
	readonly payload: Record<string, unknown>;
}): AuthoringIntent {
	return {
		version: 1,
		kind: 'place-object',
		operationId: input.operationId,
		expectedRevision: input.intentRevision,
		targets: [],
		payload: input.payload as AuthoringIntent['payload'],
		capturedInputs: [],
		allocatedIds: [{ kind: 'scene-entity', id: input.entityId }]
	};
}

/** One My Objects insertion: no existing target, exactly one allocated entity. */
function placeFormCopyIntent(input: {
	readonly intentRevision: { projectId: string; revisionId: string };
	readonly operationId: string;
	readonly entityId: string;
	readonly payload: Record<string, unknown>;
	readonly targets?: AuthoringIntent['targets'];
}): AuthoringIntent {
	return {
		version: 1,
		kind: 'place-form-copy',
		operationId: input.operationId,
		expectedRevision: input.intentRevision,
		targets: input.targets ?? [],
		payload: input.payload as AuthoringIntent['payload'],
		capturedInputs: [],
		allocatedIds: [{ kind: 'scene-entity', id: input.entityId }]
	};
}

function cameraBytes(camera: ProjectEnvelope['units']['camera']['data']): string {
	return JSON.stringify({ views: camera.views, connections: camera.connections });
}

async function boot(
	options: {
		readonly elevation?: number;
		/** A distinct project identity for cross-project library journeys. */
		readonly projectId?: string;
		/** Extra admitted definitions, e.g. an approved creator model's. */
		readonly definitions?: readonly NormalizedPlacementDefinition[];
		/** Replace the default empty Experience exactly, e.g. with a linked Presentation. */
		readonly experience?: (envelope: ProjectEnvelope) => ExperienceUnitPayload;
	} = {}
) {
	const revision = {
		projectId: options.projectId ?? BOOT_REVISION.projectId,
		revisionId: BOOT_REVISION.revisionId
	};
	const { project, layoutObjectId } = conformanceProject(options.elevation ?? ELEVATION, revision.projectId);
	const projectInput = {
		id: project.id,
		name: project.name,
		acceptedRevision: revision,
		layout: project.layout,
		scene: project.scene
	};
	let envelope = await createUnitProject(projectInput);
	if (options.experience !== undefined) {
		envelope = await createUnitProject({ ...projectInput, experience: options.experience(envelope) });
	}
	const admitted = await admitUnitProject(envelope, revision);
	if (admitted.kind !== 'admitted') {
		throw new Error(`the conformance project was not admitted: ${JSON.stringify(admitted.issues)}`);
	}
	const definition = await nativePlacementDefinition('box');
	const definitions = [definition, ...(options.definitions ?? [])];
	// A provider, as the adapter registers it: a definition captured after mount
	// (an approved creator model) is reachable without re-registering a planner.
	const scenePlanners = createScenePlanners({ definitions: () => definitions });
	const coordinator = await createUnitCoordinator({
		sessionEpoch: 'session-1',
		baseline: {
			revision,
			source: admitted.project,
			canonicalJson: admitted.canonicalJson,
			sourceContentId: admitted.sourceContentId
		},
		planners: [...scenePlanners, createProofLayoutPlanner(layoutObjectId)],
		mintRevisionId: (ordinal: number) => `revision-${ordinal + 1}`
	});
	return { coordinator, fixture: { project: envelope, layoutObjectId }, definition, admitted, scenePlanners };
}

/** The current accepted revision/content, as a caller captures an intent. */
function now(coordinator: AcceptanceCoordinator<ProjectEnvelope>) {
	const state = coordinator.current();
	return {
		intentRevision: state.revision,
		contentId: state.source.units.scene.header.contentRevision,
		layoutContentId: state.source.units.layout.header.contentRevision
	};
}

/** The one accepted form with this id, narrowed for the library payload. */
function acceptedForm(coordinator: AcceptanceCoordinator<ProjectEnvelope>, entityId: string) {
	const entity = coordinator.current().source.units.scene.data.entities.find(
		(candidate) => candidate.id === entityId
	);
	if (entity?.kind !== 'form') throw new Error(`expected the accepted form ${entityId}`);
	return entity;
}

/**
 * T2.P02.S02 — a creator model's first placement is one accepted result.
 *
 * The resource, its exact lock and the entity install together, Undo removes all
 * three and Redo restores the captured identities; a later instance reuses the
 * accepted pins and adds only a distinct entity. The resource is read from the
 * accepted envelope, never from a second catalogue.
 */

const PROJECT_ID = 'project-d8a-catalogue';
const REVISION = { projectId: PROJECT_ID, revisionId: 'revision-1' };
const ASSET_ID = 'paris-salon-chair';
const ASSET_REVISION = 'sha256-480698dafa0c4d17960db4d218e7db462a327ea86a8e7d22a8f49fb25ab6ff9e';

function catalogueIntent(input: {
	readonly revision: { projectId: string; revisionId: string };
	readonly operationId: string;
	readonly entityId: string;
	readonly definition: NormalizedPlacementDefinition;
	readonly worldXZ: readonly [number, number];
}): AuthoringIntent {
	return {
		version: 1,
		kind: 'place-object',
		operationId: input.operationId,
		expectedRevision: { ...input.revision },
		targets: [],
		payload: {
			definitionKey: input.definition.definitionKey,
			metadataContentId: input.definition.metadataContentId,
			worldXZ: [input.worldXZ[0], input.worldXZ[1]],
			yaw: 0,
			frame: { origin: [0, 0, 0], yaw: 0 },
			frameReference: { version: 1, kind: 'project-world' },
		},
		capturedInputs: [],
		allocatedIds: [{ kind: 'scene-entity', id: input.entityId }],
	};
}

async function bootCatalogue() {
	const project = await createUnitProject({
		id: PROJECT_ID,
		name: 'D8a catalogue placement',
		acceptedRevision: REVISION,
	});
	const admitted = await admitUnitProject(project, REVISION);
	if (admitted.kind !== 'admitted') throw new Error(JSON.stringify(admitted.issues));
	const chair = await catalogueModelDefinition(ASSET_ID);
	if (chair === null) throw new Error('the salon chair has no admitted definition');
	const definitions = [await nativePlacementDefinition('box'), chair];
	const coordinator = await createUnitCoordinator({
		sessionEpoch: 'session-d8a',
		baseline: {
			revision: admitted.project.acceptedRevision,
			source: admitted.project,
			canonicalJson: admitted.canonicalJson,
			sourceContentId: admitted.sourceContentId,
		},
		planners: createScenePlanners({ definitions }),
		mintRevisionId: (ordinal: number) => `revision-${ordinal + 1}`,
	});
	return { coordinator, chair, admitted };
}

function nowCatalogue(coordinator: AcceptanceCoordinator<ProjectEnvelope>) {
	return coordinator.current();
}

function lockEntries(envelope: ProjectEnvelope) {
	return envelope.dependencyLock.entries.filter((entry) => entry.domain === 'resource:asset');
}

const HASH_A = `sha256-${'a'.repeat(64)}`;
const HASH_B = `sha256-${'b'.repeat(64)}`;
const REPORT = `sha256-${'c'.repeat(64)}`;

function approval() {
	return {
		derivative: { hash: HASH_A, mime: 'model/gltf-binary', size: 4096, locator: `models/${HASH_A}.glb` },
		source: { manifestHash: HASH_B, size: 8192, fileCount: 2 },
		recipe: { id: 'creator-import@1', version: 1 },
		reportDigest: REPORT,
		placement: {
			metresPerSourceUnit: 1,
			pivot: [0, 0, 0] as [number, number, number],
			footprint: { width: 0.8, depth: 0.6 },
			contactMinY: -0.25
		}
	};
}

function modelResource(id = 'model-chair') {
	const entry = creatorModelResourceEntry(id, approval());
	if (entry === null) throw new Error('the fixture approval is not a well-formed resource');
	return entry;
}

async function savedFormA() {
	const a = await boot();
	const created = await a.coordinator.accept(
		createFormIntent({
			intentRevision: now(a.coordinator).intentRevision,
			operationId: 'op-saved-create',
			entityId: 'entity-saved',
			payload: {
				plane: 'plan',
				outline: [
					{ u: 0, v: 0, smooth: false },
					{ u: 2, v: 0, smooth: true },
					{ u: 2, v: 1, smooth: false },
					{ u: 0, v: 1, smooth: false }
				],
				extent: 0.8,
				position: [3, 0, 2],
				yaw: 0.2,
				materialId: 'plaster-warm',
				name: 'Saved plinth'
			}
		})
	);
	expect(created.kind).toBe('accepted');
	const sized = await a.coordinator.accept(
		sceneIntent({
			kind: 'set-form-size',
			operationId: 'op-saved-size',
			intentRevision: now(a.coordinator).intentRevision,
			contentId: now(a.coordinator).contentId,
			entityId: 'entity-saved',
			payload: { entityId: 'entity-saved', scale: [1.25, 1.5, 0.75] }
		})
	);
	expect(sized.kind).toBe('accepted');
	const entity = acceptedForm(a.coordinator, 'entity-saved');
	expect(entity.form.scale).toEqual([1.25, 1.5, 0.75]);
	expect(entity.form.generator.outline.some((anchor) => anchor.smooth)).toBe(true);

	const historyBeforeSave = a.coordinator.history();
	const canonicalBeforeSave = a.coordinator.current().canonicalJson;
	const item = formLibraryPayloadFromEntity(entity);
	const bytes = canonicalFormLibraryBytes(item);
	const contentId = await formLibraryContentId(item);
	// Save is not an edit: deriving and writing the payload adds no history entry
	// and does not touch the project.
	expect(a.coordinator.history()).toEqual(historyBeforeSave);
	expect(a.coordinator.current().canonicalJson).toBe(canonicalBeforeSave);
	// The stored item is the accepted source exactly, and the bytes the client
	// would send are the canonical bytes the content id covers.
	expect(item.form).toEqual(entity.form);
	expect(new TextDecoder().decode(bytes)).toBe(
		JSON.stringify(item)
	);
	const verified = await readFormLibraryBytes(bytes, { contentId });
	expect(verified.success).toBe(true);
	if (!verified.success) throw new Error('the saved bytes refused');
	expect(verified.payload.form).toEqual(entity.form);
	return { a, entity, item, bytes, contentId };
}

function insert(
	coordinator: AcceptanceCoordinator<ProjectEnvelope>,
	input: {
		readonly entityId: string;
		readonly item: unknown;
		readonly worldXZ: [number, number];
		readonly yaw: number;
		readonly contactMinY: number;
		readonly operationId: string;
		readonly targets?: AuthoringIntent['targets'];
	}
) {
	return coordinator.accept(
		placeFormCopyIntent({
			intentRevision: now(coordinator).intentRevision,
			operationId: input.operationId,
			entityId: input.entityId,
			payload: {
				item: input.item,
				worldXZ: input.worldXZ,
				yaw: input.yaw,
				contactMinY: input.contactMinY
			},
			...(input.targets === undefined ? {} : { targets: input.targets })
		})
	);
}

describe('Scene operation acceptance', () => {
	it('installs entity, pinned resource and lock once, and Undo removes all three', async () => {
		const { coordinator, chair, admitted } = await bootCatalogue();
		const placed = await coordinator.accept(
			catalogueIntent({
				revision: nowCatalogue(coordinator).revision,
				operationId: 'op-chair-1',
				entityId: 'entity-chair-1',
				definition: chair,
				worldXZ: [1, 1],
			}),
		);
		expect(placed.kind).toBe('accepted');
		if (placed.kind !== 'accepted') return;

		const accepted = nowCatalogue(coordinator);
		const resource = accepted.source.units.resources.data.resources.find(
			(candidate) => candidate.kind === 'asset' && candidate.id === ASSET_ID,
		);
		expect(resource).toMatchObject({
			kind: 'asset',
			id: ASSET_ID,
			contentRevision: ASSET_REVISION,
			pin: null,
			unresolved: null,
		});
		expect(lockEntries(accepted.source)).toEqual([
			expect.objectContaining({ subjectId: ASSET_ID, contentRevision: ASSET_REVISION }),
		]);
		expect(accepted.source.units.scene.data.entities).toContainEqual(
			expect.objectContaining({ id: 'entity-chair-1', kind: 'model', assetId: ASSET_ID }),
		);

		const undo = await coordinator.undo();
		expect(undo.kind).toBe('restored');
		expect(nowCatalogue(coordinator).canonicalJson).toBe(admitted.canonicalJson);
		expect(nowCatalogue(coordinator).source.units.resources.data.resources).toEqual([]);
		expect(lockEntries(nowCatalogue(coordinator).source)).toEqual([]);

		const redo = await coordinator.redo();
		expect(redo.kind).toBe('restored');
		expect(nowCatalogue(coordinator).canonicalJson).toBe(accepted.canonicalJson);
		expect(nowCatalogue(coordinator).source.units.resources.data.resources).toHaveLength(1);
	});

	it('reuses the held resource on a second placement', async () => {
		const { coordinator, chair } = await bootCatalogue();
		const first = await coordinator.accept(
			catalogueIntent({
				revision: nowCatalogue(coordinator).revision,
				operationId: 'op-chair-1',
				entityId: 'entity-chair-1',
				definition: chair,
				worldXZ: [1, 1],
			}),
		);
		expect(first.kind).toBe('accepted');
		const second = await coordinator.accept(
			catalogueIntent({
				revision: nowCatalogue(coordinator).revision,
				operationId: 'op-chair-2',
				entityId: 'entity-chair-2',
				definition: chair,
				worldXZ: [2, 2],
			}),
		);
		expect(second.kind).toBe('accepted');

		const source = nowCatalogue(coordinator).source;
		expect(
			source.units.resources.data.resources.filter((entry) => entry.id === ASSET_ID),
		).toHaveLength(1);
		expect(lockEntries(source)).toHaveLength(1);
		expect(
			source.units.scene.data.entities.filter(
				(entity) => entity.kind === 'model' && entity.assetId === ASSET_ID,
			),
		).toHaveLength(2);
	});

	it('preserves the grant across Save and reopen, and refuses a tampered revision at cold Load', async () => {
		const { coordinator, chair } = await bootCatalogue();
		const placed = await coordinator.accept(
			catalogueIntent({
				revision: nowCatalogue(coordinator).revision,
				operationId: 'op-chair-save',
				entityId: 'entity-chair-save',
				definition: chair,
				worldXZ: [1.5, 1.5],
			}),
		);
		expect(placed.kind).toBe('accepted');
		const accepted = nowCatalogue(coordinator);
		const captured = await captureUnitSave({
			snapshot: {
				acceptedRevision: accepted.revision,
				sourceContentId: accepted.sourceContentId,
				sourceKind: 'unit-envelope',
				sourceVersion: 1,
				domain: {
					identity: {
						acceptedRevision: accepted.revision,
						sourceContentId: accepted.sourceContentId,
					},
					source: accepted.source,
				},
			},
			operationId: 'op-chair-save-capture',
			precondition: { kind: 'create-only' },
		});
		expect(captured.kind).toBe('captured');
		if (captured.kind !== 'captured') return;

		const read = await readUnitEnvelopeForSave(captured.capture.canonicalJson);
		expect(read.kind).toBe('read');
		if (read.kind !== 'read') return;
		const reopened = await admitUnitProject(read.envelope, accepted.revision);
		expect(reopened.kind).toBe('admitted');
		if (reopened.kind !== 'admitted') return;
		expect(
			reopened.project.units.resources.data.resources.find((entry) => entry.id === ASSET_ID),
		).toMatchObject({ contentRevision: ASSET_REVISION });
		expect(lockEntries(reopened.project)).toHaveLength(1);

		// The visitor cold runtime composes the same body from the saved document.
		const bundle = composeColdReleaseBundle({
			document: JSON.parse(captured.capture.canonicalJson) as unknown,
			manifest: { releaseId: 'release-d8a', bytesByUri: new Map() },
		});
		expect(bundle.scene.entities).toContainEqual(
			expect.objectContaining({ kind: 'model', assetId: ASSET_ID }),
		);
		bundle.dispose();

		const tampered = JSON.parse(captured.capture.canonicalJson) as {
			units: {
				resources: { data: { resources: { id: string; contentRevision: string | null }[] } };
			};
		};
		for (const resource of tampered.units.resources.data.resources) {
			if (resource.id === ASSET_ID) resource.contentRevision = `sha256-${'0'.repeat(64)}`;
		}
		const refused = await admitUnitProject(tampered, accepted.revision);
		expect(refused.kind).toBe('rejected');
		if (refused.kind === 'rejected') {
			expect(refused.issues.map((issue) => issue.code)).toContain('asset-revision-mismatch');
		}
	});

	it('installs resource, exact lock and entity once, then Undo removes all three and Redo restores them', async () => {
		const entry = modelResource();
		const definition = await creatorModelDefinition(entry.resource, 'Chair');
		expect(definition).not.toBeNull();
		const { coordinator, admitted } = await boot({ definitions: [definition!] });
		const placed = await coordinator.accept(
			placeIntent({
				intentRevision: now(coordinator).intentRevision,
				operationId: 'op-model-place',
				entityId: 'entity-chair',
				payload: {
					definitionKey: definition!.definitionKey,
					metadataContentId: definition!.metadataContentId,
					worldXZ: [3, 2],
					yaw: 0,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					modelResource: creatorModelResourcePayload(entry)
				}
			})
		);
		expect(placed.kind).toBe('accepted');
		if (placed.kind !== 'accepted') return;

		const accepted = coordinator.current();
		const resources = accepted.source.units.resources.data.resources;
		expect(resources.map((resource) => resource.id)).toEqual(['model-chair']);
		expect(resources[0]!.pin).toEqual({ hash: HASH_A, mime: 'model/gltf-binary', size: 4096, locator: `models/${HASH_A}.glb` });
		expect(resources[0]!.model?.placement.contactMinY).toBe(-0.25);
		const locks = accepted.source.dependencyLock.entries.filter((lock) => lock.subjectId === 'model-chair');
		expect(locks).toHaveLength(1);
		expect(locks[0]).toMatchObject({ domain: 'resource:model', contentRevision: HASH_A });
		const entity = accepted.source.units.scene.data.entities.at(-1)!;
		expect(entity).toMatchObject({ id: 'entity-chair', kind: 'model', assetId: 'model-chair' });
		// One accepted result installs the entity, and the resource and lock arrive in
		// the same candidate envelope they are pinned from.
		expect(placed.correspondence).toEqual([
			{ relation: 'created', before: null, after: expect.objectContaining({ subject: { kind: 'entity', id: 'entity-chair' } }) }
		]);
		expect(validateProjectEnvelope(accepted.source).success).toBe(true);

		const undo = await coordinator.undo();
		expect(undo.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(admitted.canonicalJson);
		expect(coordinator.current().source.units.resources.data.resources).toHaveLength(0);
		expect(coordinator.current().source.dependencyLock.entries.some((lock) => lock.subjectId === 'model-chair')).toBe(false);
		expect(coordinator.current().source.units.scene.data.entities.some((candidate) => candidate.id === 'entity-chair')).toBe(false);

		const redo = await coordinator.redo();
		expect(redo.kind).toBe('restored');
		const restored = coordinator.current();
		expect(restored.canonicalJson).toBe(accepted.canonicalJson);
		expect(restored.source.units.resources.data.resources[0]?.pin?.hash).toBe(HASH_A);
		expect(restored.source.units.scene.data.entities.at(-1)!.id).toBe('entity-chair');
	});

	it('places another instance from the accepted pins without introducing a second resource', async () => {
		const entry = modelResource();
		const definition = await creatorModelDefinition(entry.resource, 'Chair');
		const { coordinator } = await boot({ definitions: [definition!] });
		const payload = (worldXZ: [number, number], metadataContentId: string) => ({
			definitionKey: definition!.definitionKey,
			metadataContentId,
			worldXZ,
			yaw: 0,
			frame: { origin: [0, 0, 0], yaw: 0 },
			frameReference: { version: 1, kind: 'project-world' }
		});
		const first = await coordinator.accept(
			placeIntent({
				intentRevision: now(coordinator).intentRevision,
				operationId: 'op-model-1',
				entityId: 'entity-chair-1',
				payload: { ...payload([3, 2], definition!.metadataContentId), modelResource: creatorModelResourcePayload(entry) }
			})
		);
		expect(first.kind).toBe('accepted');

		// The second placement resolves the definition from the accepted envelope:
		// same pins, a different entity identity, no new resource.
		const acceptedResource = coordinator
			.current()
			.source.units.resources.data.resources.find((resource) => resource.id === 'model-chair')!;
		const secondDefinition = await creatorModelDefinition(acceptedResource, 'Chair');
		expect(secondDefinition!.definitionKey).toBe(definition!.definitionKey);
		const second = await coordinator.accept(
			placeIntent({
				intentRevision: now(coordinator).intentRevision,
				operationId: 'op-model-2',
				entityId: 'entity-chair-2',
				payload: payload([5, 2], secondDefinition!.metadataContentId)
			})
		);
		expect(second.kind).toBe('accepted');
		if (second.kind !== 'accepted') return;
		expect(second.correspondence).toEqual([
			{ relation: 'created', before: null, after: expect.objectContaining({ subject: { kind: 'entity', id: 'entity-chair-2' } }) }
		]);

		const source = coordinator.current().source;
		expect(source.units.resources.data.resources).toHaveLength(1);
		expect(source.dependencyLock.entries.filter((lock) => lock.subjectId === 'model-chair')).toHaveLength(1);
		const models = source.units.scene.data.entities.filter((entity) => entity.kind === 'model');
		expect(models.map((entity) => entity.id)).toEqual(['entity-chair-1', 'entity-chair-2']);
		expect(new Set(models.map((entity) => entity.assetId))).toEqual(new Set(['model-chair']));
		// The approved contact resolves the floor pose: contact -0.25 m under the
		// 2.5 m elevation seat.
		expect(models[0]!.position[1]).toBeCloseTo(ELEVATION + 0.25, 6);
	});

	it('refuses a mismatched, duplicated or stale resource introduction without writing anything', async () => {
		const entry = modelResource();
		const other = modelResource('model-other');
		const definition = await creatorModelDefinition(entry.resource, 'Chair');
		const { coordinator, admitted } = await boot({ definitions: [definition!] });

		const mismatched = await coordinator.accept(
			placeIntent({
				intentRevision: now(coordinator).intentRevision,
				operationId: 'op-model-mismatch',
				entityId: 'entity-chair',
				payload: {
					definitionKey: definition!.definitionKey,
					metadataContentId: definition!.metadataContentId,
					worldXZ: [3, 2],
					yaw: 0,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					modelResource: creatorModelResourcePayload(other)
				}
			})
		);
		expect(mismatched.kind).toBe('rejected');
		expect(coordinator.current().canonicalJson).toBe(admitted.canonicalJson);

		const accepted = await coordinator.accept(
			placeIntent({
				intentRevision: now(coordinator).intentRevision,
				operationId: 'op-model-ok',
				entityId: 'entity-chair',
				payload: {
					definitionKey: definition!.definitionKey,
					metadataContentId: definition!.metadataContentId,
					worldXZ: [3, 2],
					yaw: 0,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					modelResource: creatorModelResourcePayload(entry)
				}
			})
		);
		expect(accepted.kind).toBe('accepted');
		const afterAccept = coordinator.current();

		const duplicate = await coordinator.accept(
			placeIntent({
				intentRevision: now(coordinator).intentRevision,
				operationId: 'op-model-duplicate',
				entityId: 'entity-chair-dup',
				payload: {
					definitionKey: definition!.definitionKey,
					metadataContentId: definition!.metadataContentId,
					worldXZ: [5, 2],
					yaw: 0,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					modelResource: creatorModelResourcePayload(entry)
				}
			})
		);
		expect(duplicate.kind).toBe('rejected');
		expect(coordinator.current().canonicalJson).toBe(afterAccept.canonicalJson);

		const stale = await coordinator.accept(
			placeIntent({
				intentRevision: now(coordinator).intentRevision,
				operationId: 'op-model-stale',
				entityId: 'entity-chair-stale',
				payload: {
					definitionKey: definition!.definitionKey,
					metadataContentId: `sha256-${'d'.repeat(64)}`,
					worldXZ: [6, 2],
					yaw: 0,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			})
		);
		expect(stale.kind).toBe('rejected');
		expect(coordinator.current().canonicalJson).toBe(afterAccept.canonicalJson);
	});

	it('saves A\'s accepted source and inserts an exact, independent copy in B', async () => {
		const { a, entity, item, contentId } = await savedFormA();
		const b = await boot({ projectId: 'project-my-objects-b' });
		const aCanonical = a.coordinator.current().canonicalJson;
		const bBefore = b.coordinator.current();
		const bHistoryBefore = b.coordinator.history();
		const contactMinY = evaluateSceneForm(item.form).contactMinY;

		const inserted = await insert(b.coordinator, {
			entityId: 'entity-copy',
			item,
			worldXZ: [1.5, 2.5],
			yaw: 0.3,
			contactMinY,
			operationId: 'op-insert-copy'
		});
		expect(inserted.kind).toBe('accepted');
		if (inserted.kind !== 'accepted') return;
		expect(b.coordinator.history()).toEqual({
			depth: bHistoryBefore.depth + 1,
			position: bHistoryBefore.position + 1,
			limit: bHistoryBefore.limit
		});
		const copy = acceptedForm(b.coordinator, 'entity-copy');
		expect(copy.form).toEqual(item.form);
		expect(copy.form.generator.outline.map((anchor) => anchor.key)).toEqual(
			entity.form.generator.outline.map((anchor) => anchor.key)
		);
		expect(copy.form.scale).toEqual([1.25, 1.5, 0.75]);
		expect(copy.form.nextKey).toBe(entity.form.nextKey);
		expect(copy.name).toBe('Saved plinth');
		expect(copy.materialId).toBe('plaster-warm');
		expect(copy.rotation).toEqual([0, 0.3, 0]);
		expect(copy.position).toEqual([1.5, ELEVATION - contactMinY, 2.5]);
		// The golden digest is A's original body, not a re-drawn equivalent.
		expect(formMeshDigest(evaluateSceneForm(copy.form))).toBe(
			formMeshDigest(evaluateSceneForm(entity.form))
		);
		const afterInsert = b.coordinator.current();

		const undone = await b.coordinator.undo();
		expect(undone.kind).toBe('restored');
		expect(b.coordinator.current().canonicalJson).toBe(bBefore.canonicalJson);
		const redone = await b.coordinator.redo();
		expect(redone.kind).toBe('restored');
		expect(b.coordinator.current().canonicalJson).toBe(afterInsert.canonicalJson);

		// Refining B's copy reaches neither A nor the item.
		const bSized = await b.coordinator.accept(
			sceneIntent({
				kind: 'set-form-size',
				operationId: 'op-copy-size',
				intentRevision: now(b.coordinator).intentRevision,
				contentId: now(b.coordinator).contentId,
				entityId: 'entity-copy',
				payload: { entityId: 'entity-copy', scale: [2, 1, 1] }
			})
		);
		expect(bSized.kind).toBe('accepted');
		expect(acceptedForm(b.coordinator, 'entity-copy').form.scale).toEqual([2, 1, 1]);
		expect(await formLibraryContentId(item)).toBe(contentId);
		expect(a.coordinator.current().canonicalJson).toBe(aCanonical);
		const bAfterCopyEdit = b.coordinator.current().canonicalJson;

		// Refining A's original reaches neither B's copy nor the item.
		const aSized = await a.coordinator.accept(
			sceneIntent({
				kind: 'set-form-size',
				operationId: 'op-original-size',
				intentRevision: now(a.coordinator).intentRevision,
				contentId: now(a.coordinator).contentId,
				entityId: 'entity-saved',
				payload: { entityId: 'entity-saved', scale: [0.5, 0.5, 0.5] }
			})
		);
		expect(aSized.kind).toBe('accepted');
		expect(acceptedForm(a.coordinator, 'entity-saved').form.scale).toEqual([0.5, 0.5, 0.5]);
		expect(await formLibraryContentId(item)).toBe(contentId);
		expect(b.coordinator.current().canonicalJson).toBe(bAfterCopyEdit);

		// A second insertion is a second independent entity, not a shared instance.
		const secondInserted = await insert(b.coordinator, {
			entityId: 'entity-copy-two',
			item,
			worldXZ: [5, 4],
			yaw: -0.4,
			contactMinY,
			operationId: 'op-insert-copy-two'
		});
		expect(secondInserted.kind).toBe('accepted');
		const firstCopyBeforeSecondEdit = acceptedForm(b.coordinator, 'entity-copy').form;
		const secondCopy = acceptedForm(b.coordinator, 'entity-copy-two');
		expect(secondCopy.form).toEqual(item.form);
		expect(secondCopy.id).not.toBe('entity-copy');
		const secondSized = await b.coordinator.accept(
			sceneIntent({
				kind: 'set-form-size',
				operationId: 'op-second-size',
				intentRevision: now(b.coordinator).intentRevision,
				contentId: now(b.coordinator).contentId,
				entityId: 'entity-copy-two',
				payload: { entityId: 'entity-copy-two', scale: [1, 2.25, 1] }
			})
		);
		expect(secondSized.kind).toBe('accepted');
		expect(acceptedForm(b.coordinator, 'entity-copy').form).toEqual(firstCopyBeforeSecondEdit);
		expect(acceptedForm(b.coordinator, 'entity-copy-two').form.scale).toEqual([1, 2.25, 1]);
		expect(acceptedForm(a.coordinator, 'entity-saved').form.scale).toEqual([0.5, 0.5, 0.5]);
	});

	it('saves and cold-reopens B exactly, keeps A unchanged and never stores the item as project data', async () => {
		const { a, item, contentId } = await savedFormA();
		const b = await boot({ projectId: 'project-my-objects-c' });
		const contactMinY = evaluateSceneForm(item.form).contactMinY;
		const inserted = await insert(b.coordinator, {
			entityId: 'entity-copy',
			item,
			worldXZ: [2, 2],
			yaw: 0.6,
			contactMinY,
			operationId: 'op-reopen-insert'
		});
		expect(inserted.kind).toBe('accepted');
		const yawed = await b.coordinator.accept(
			sceneIntent({
				kind: 'set-yaw',
				operationId: 'op-reopen-yaw',
				intentRevision: now(b.coordinator).intentRevision,
				contentId: now(b.coordinator).contentId,
				entityId: 'entity-copy',
				payload: {
					entityId: 'entity-copy',
					yaw: 1.1,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			})
		);
		expect(yawed.kind).toBe('accepted');
		const savedB = b.coordinator.current();
		const liveCopy = acceptedForm(b.coordinator, 'entity-copy');
		expect(savedB.canonicalJson).not.toContain(contentId);

		const reopenedB = await admitUnitProject(JSON.parse(savedB.canonicalJson) as ProjectEnvelope, {
			projectId: savedB.revision.projectId,
			revisionId: 'revision-reopen-b'
		});
		expect(reopenedB.kind).toBe('admitted');
		if (reopenedB.kind !== 'admitted') return;
		expect(reopenedB.canonicalJson).toBe(savedB.canonicalJson);
		const reopenedCopy = reopenedB.project.units.scene.data.entities.find(
			(entity) => entity.id === 'entity-copy'
		);
		expect(reopenedCopy?.kind).toBe('form');
		if (reopenedCopy?.kind !== 'form') return;
		expect(reopenedCopy.form).toEqual(liveCopy.form);
		expect(formMeshDigest(evaluateSceneForm(reopenedCopy.form))).toBe(
			formMeshDigest(evaluateSceneForm(liveCopy.form))
		);
		// The copy is plain Scene source: no item id, content id, resource, lock
		// entry or reference travels with it, so removing the item cannot reach it.
		expect(Object.keys(reopenedCopy).sort()).toEqual(
			[
				'castShadow',
				'form',
				'id',
				'kind',
				'materialId',
				'name',
				'position',
				'receiveShadow',
				'rotation'
			].sort()
		);
		expect(JSON.stringify(reopenedB.project)).not.toContain(contentId);
		expect(JSON.stringify(reopenedB.project)).not.toContain('library');

		// A still reopens byte-identically.
		const savedA = a.coordinator.current();
		const reopenedA = await admitUnitProject(JSON.parse(savedA.canonicalJson) as ProjectEnvelope, {
			projectId: savedA.revision.projectId,
			revisionId: 'revision-reopen-a'
		});
		expect(reopenedA.kind).toBe('admitted');
		if (reopenedA.kind !== 'admitted') return;
		expect(reopenedA.canonicalJson).toBe(savedA.canonicalJson);
		expect(reopenedA.project.units.scene.data.entities.find((entity) => entity.id === 'entity-saved')).toEqual(
			savedA.source.units.scene.data.entities.find((entity) => entity.id === 'entity-saved')
		);

		// Removal needs no project-side step: the copy holds its own source and no
		// item identity or reference, so deleting the item cannot reach it. The
		// DB-backed API test owns the storage side of that journey.
		expect(Object.keys(reopenedCopy)).not.toContain('libraryItemId');
		expect(JSON.stringify(reopenedCopy)).not.toContain('sha256-');
	});

	it('refuses a mismatched contact, a wrong format, bad source, a target, a duplicate id and a stale request without writing', async () => {
		const { item } = await savedFormA();
		const b = await boot({ projectId: 'project-my-objects-d' });
		const state = now(b.coordinator);
		const before = b.coordinator.current();
		const historyBefore = b.coordinator.history();
		const installsBefore = b.coordinator.installs();
		const contactMinY = evaluateSceneForm(item.form).contactMinY;
		let attemptIndex = 0;

		const attempt = async (input: {
			readonly item: unknown;
			readonly contactMinY?: number;
			readonly entityId?: string;
			readonly targets?: AuthoringIntent['targets'];
			readonly revision?: { projectId: string; revisionId: string };
		}) =>
			b.coordinator.accept(
				placeFormCopyIntent({
					intentRevision: input.revision ?? state.intentRevision,
					operationId: `op-refuse-${++attemptIndex}`,
					entityId: input.entityId ?? 'entity-refused',
					targets: input.targets,
					payload: {
						item: input.item,
						worldXZ: [3, 2],
						yaw: 0,
						contactMinY: input.contactMinY ?? contactMinY
					}
				})
			);

		expect((await attempt({ item, contactMinY: contactMinY + 0.25 })).kind).toBe('rejected');
		expect((await attempt({ item: { ...item, formatVersion: 4 } })).kind).toBe('rejected');
		expect(
			(
				await attempt({
					item: { ...item, form: { ...item.form, generator: { ...item.form.generator, extent: 0 } } }
				})
			).kind
		).toBe('rejected');
		expect(
			(await attempt({ item, targets: [entityTarget(state.contentId, 'entity-a')] })).kind
		).toBe('rejected');
		expect((await attempt({ item, entityId: 'entity-a' })).kind).toBe('rejected');
		expect(
			(
				await attempt({
					item,
					revision: { projectId: state.intentRevision.projectId, revisionId: 'revision-stale' }
				})
			).kind
		).toBe('rejected');

		expect(b.coordinator.current()).toEqual(before);
		expect(b.coordinator.history()).toEqual(historyBefore);
		expect(b.coordinator.installs()).toBe(installsBefore);
	});

	it('creates and sizes a native form with one history entry each, exact Undo/Redo and an identical cold reopen', async () => {
		const { coordinator } = await boot();
		expect(coordinator.history().depth).toBe(1);
		const state = now(coordinator);
		const created = await coordinator.accept(
			createFormIntent({
				intentRevision: state.intentRevision,
				operationId: 'op-create-form',
				entityId: 'entity-form',
				payload: {
					plane: 'plan',
					outline: [
						{ u: 0, v: 0, smooth: false },
						{ u: 2, v: 0, smooth: false },
						{ u: 2, v: 1, smooth: false },
						{ u: 0, v: 1, smooth: false }
					],
					extent: 0.8,
					position: [3, 0, 2],
					yaw: 0,
					materialId: 'plaster-warm',
					name: 'Drawn plinth'
				}
			})
		);
		expect(created.kind).toBe('accepted');
		if (created.kind !== 'accepted') return;
		expect(coordinator.history()).toEqual({ depth: 2, position: 1, limit: 100 });
		const afterCreate = coordinator.current();
		const createdForm = afterCreate.source.units.scene.data.entities.find(
			(entity) => entity.id === 'entity-form'
		);
		expect(createdForm?.kind).toBe('form');
		if (createdForm?.kind !== 'form') return;
		expect(createdForm.position).toEqual([4, ELEVATION, 2.5]);
		expect(createdForm.form.scale).toEqual([1, 1, 1]);

		const resizeState = now(coordinator);
		const resized = await coordinator.accept(
			sceneIntent({
				kind: 'set-form-size',
				operationId: 'op-form-size',
				intentRevision: resizeState.intentRevision,
				contentId: resizeState.contentId,
				entityId: 'entity-form',
				payload: { entityId: 'entity-form', scale: [2, 1.5, 1] }
			})
		);
		expect(resized.kind).toBe('accepted');
		if (resized.kind !== 'accepted') return;
		expect(coordinator.history().depth).toBe(3);
		const afterResize = coordinator.current();
		const resizedForm = afterResize.source.units.scene.data.entities.find(
			(entity) => entity.id === 'entity-form'
		);
		expect(resizedForm?.kind).toBe('form');
		if (resizedForm?.kind !== 'form') return;
		expect(resizedForm.form.scale).toEqual([2, 1.5, 1]);
		// A plan form's contact is its base, so the per-axis scale moves no Y.
		expect(resizedForm.position).toEqual([4, ELEVATION, 2.5]);

		const undo = await coordinator.undo();
		expect(undo.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterCreate.canonicalJson);
		const undoState = coordinator.current();
		const undoneForm = undoState.source.units.scene.data.entities.find(
			(entity) => entity.id === 'entity-form'
		);
		expect(undoneForm?.kind === 'form' ? undoneForm.form.scale : null).toEqual([1, 1, 1]);

		const redo = await coordinator.redo();
		expect(redo.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterResize.canonicalJson);

		// A refused no-op size neither adds history nor rewrites the source.
		const noopState = now(coordinator);
		const noop = await coordinator.accept(
			sceneIntent({
				kind: 'set-form-size',
				operationId: 'op-form-size-noop',
				intentRevision: noopState.intentRevision,
				contentId: noopState.contentId,
				entityId: 'entity-form',
				payload: { entityId: 'entity-form', scale: [2, 1.5, 1] }
			})
		);
		expect(noop.kind).toBe('no-op');
		expect(coordinator.current().canonicalJson).toBe(afterResize.canonicalJson);
		expect(coordinator.history().depth).toBe(3);

		// Save is the captured canonical bytes; a cold reopen admits them again and
		// the form evaluates to the identical mesh.
		const saved = coordinator.current();
		const reopened = await admitUnitProject(
			JSON.parse(saved.canonicalJson) as ProjectEnvelope,
			{ projectId: saved.revision.projectId, revisionId: 'revision-reopen' }
		);
		expect(reopened.kind).toBe('admitted');
		if (reopened.kind !== 'admitted') return;
		expect(reopened.canonicalJson).toBe(saved.canonicalJson);
		const liveForm = saved.source.units.scene.data.entities.find(
			(entity) => entity.id === 'entity-form'
		);
		const reopenedForm = reopened.project.units.scene.data.entities.find(
			(entity) => entity.id === 'entity-form'
		);
		if (liveForm?.kind !== 'form' || reopenedForm?.kind !== 'form') {
			throw new Error('the form did not survive the cold reopen');
		}
		expect(formMeshDigest(evaluateSceneForm(reopenedForm.form))).toBe(
			formMeshDigest(evaluateSceneForm(liveForm.form))
		);
	});

	it('revises an existing form outline as one entry, with exact Undo/Redo and a refused no-op', async () => {
		const { coordinator } = await boot();
		const bootState = now(coordinator);
		const created = await coordinator.accept(
			createFormIntent({
				intentRevision: bootState.intentRevision,
				operationId: 'op-create-profile-form',
				entityId: 'entity-form',
				payload: {
					plane: 'plan',
					outline: [
						{ u: 0, v: 0, smooth: false },
						{ u: 2, v: 0, smooth: false },
						{ u: 2, v: 1, smooth: false },
						{ u: 0, v: 1, smooth: false }
					],
					extent: 0.8,
					position: [3, 0, 2],
					yaw: 0,
					materialId: 'plaster-warm',
					name: 'Drawn plinth'
				}
			})
		);
		expect(created.kind).toBe('accepted');
		if (created.kind !== 'accepted') return;
		const original = acceptedForm(coordinator, 'entity-form');
		const outline = original.form.generator.outline.map((anchor, index) =>
			index === 0 ? { ...anchor, u: anchor.u + 0.5 } : { ...anchor }
		);

		const state = now(coordinator);
		const revised = await coordinator.accept(
			sceneIntent({
				kind: 'set-form-profile',
				operationId: 'op-profile-form',
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-form',
				payload: { entityId: 'entity-form', outline, holes: [], extent: 1.1 }
			})
		);
		expect(revised.kind).toBe('accepted');
		if (revised.kind !== 'accepted') return;
		expect(coordinator.history().depth).toBe(3);
		const revisedForm = acceptedForm(coordinator, 'entity-form');
		expect(revisedForm.form.generator.outline).toEqual(outline);
		expect(revisedForm.form.generator.kind === 'extrude' && revisedForm.form.generator.extent).toBe(1.1);
		// Keys, the next key and the placement are the form's own preserved facts.
		expect(revisedForm.form.nextKey).toBe(original.form.nextKey);
		expect(revisedForm.position).toEqual(original.position);
		const afterRevision = coordinator.current();

		const undo = await coordinator.undo();
		expect(undo.kind).toBe('restored');
		expect(acceptedForm(coordinator, 'entity-form').form.generator.outline).toEqual(
			original.form.generator.outline
		);
		const redo = await coordinator.redo();
		expect(redo.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterRevision.canonicalJson);

		const noopState = now(coordinator);
		const noop = await coordinator.accept(
			sceneIntent({
				kind: 'set-form-profile',
				operationId: 'op-profile-form-noop',
				intentRevision: noopState.intentRevision,
				contentId: noopState.contentId,
				entityId: 'entity-form',
				payload: { entityId: 'entity-form', outline, holes: [], extent: 1.1 }
			})
		);
		expect(noop.kind).toBe('no-op');
		expect(coordinator.history().depth).toBe(3);
		expect(coordinator.current().canonicalJson).toBe(afterRevision.canonicalJson);
	});

	it('installs one placement once, undoes it exactly and redoes the captured identity without planning', async () => {
		const { admitted, scenePlanners, fixture } = await boot();
		const scenePlanner = scenePlanners.find((planner) => planner.kind === 'place-object')!;
		let preparationCount = 0;
		const counted: DomainPlanner<ProjectEnvelope> = {
			...scenePlanner,
			prepare(request) {
				preparationCount += 1;
				return scenePlanner.prepare(request);
			}
		};
		const wrappedCoordinator = await createUnitCoordinator({
			sessionEpoch: 'session-1',
			baseline: {
				revision: BOOT_REVISION,
				source: admitted.project,
				canonicalJson: admitted.canonicalJson,
				sourceContentId: admitted.sourceContentId
			},
			planners: [
				counted,
				...scenePlanners.filter((planner) => planner.kind !== 'place-object'),
				createProofLayoutPlanner(fixture.layoutObjectId)
			],
			mintRevisionId: (ordinal: number) => `revision-${ordinal + 1}`
		});
		const state = now(wrappedCoordinator);
		const placement = placeIntent({
			intentRevision: state.intentRevision,
			operationId: 'op-place',
			entityId: 'entity-new',
			payload: {
				definitionKey: 'native:box',
				metadataContentId: (await nativePlacementDefinition('box')).metadataContentId,
				worldXZ: [3, 2],
				yaw: 0.5,
				frame: { origin: [0, 0, 0], yaw: 0 },
				frameReference: { version: 1, kind: 'project-world' }
			}
		});
		const accepted = await wrappedCoordinator.accept(placement);
		expect(accepted.kind).toBe('accepted');
		if (accepted.kind !== 'accepted') return;
		expect(accepted.correspondence).toEqual([
			{
				relation: 'created',
				before: null,
				after: expect.objectContaining({ subject: { kind: 'entity', id: 'entity-new' } })
			}
		]);
		expect(wrappedCoordinator.installs()).toBe(2);
		expect(wrappedCoordinator.history()).toEqual({ depth: 2, position: 1, limit: 100 });
		expect(preparationCount).toBe(1);

		const placed = wrappedCoordinator.current();
		expect(placed.source.units.scene.data.entities.at(-1)!.position).toEqual([3, ELEVATION + 0.5, 2]);
		expect(cameraBytes(placed.source.units.camera.data)).toBe(
			cameraBytes(admitted.envelope.units.camera.data)
		);

		const undo = await wrappedCoordinator.undo();
		expect(undo.kind).toBe('restored');
		expect(wrappedCoordinator.current().canonicalJson).toBe(admitted.canonicalJson);
		expect(wrappedCoordinator.current().sourceContentId).toBe(admitted.sourceContentId);
		expect(wrappedCoordinator.acceptedRevision()).not.toEqual(BOOT_REVISION);
		expect(preparationCount).toBe(1);

		const redo = await wrappedCoordinator.redo();
		expect(redo.kind).toBe('restored');
		const redone = wrappedCoordinator.current();
		expect(redone.canonicalJson).toBe(placed.canonicalJson);
		expect(redone.sourceContentId).toBe(placed.sourceContentId);
		// Redo restored the captured id and pose; no planner ran again.
		expect(redone.source.units.scene.data.entities.at(-1)!.id).toBe('entity-new');
		expect(redone.source.units.scene.data.entities.at(-1)!.position).toEqual([3, ELEVATION + 0.5, 2]);
		expect(preparationCount).toBe(1);
	});

	it('undoes chronologically across Layout and Scene through one stack (L1→S1→L2)', async () => {
		const { coordinator, fixture, admitted } = await boot();
		const bootState = coordinator.current();
		expect(bootState.canonicalJson).toBe(admitted.canonicalJson);

		const layoutIntent = (
			state: ReturnType<typeof now>,
			operationId: string,
			position: [number, number, number]
		) =>
			proofIntent({
				kind: PROOF_LAYOUT_TRANSFORM_KIND,
				operationId,
				expectedRevision: state.intentRevision.revisionId,
				projectId: state.intentRevision.projectId,
				contentRevision: state.layoutContentId,
				targets: [layoutObjectReference(state.layoutContentId, fixture.layoutObjectId)],
				payload: { objectId: fixture.layoutObjectId, position }
			});
		const moveIntent = (state: ReturnType<typeof now>, operationId: string, x: number, z: number) =>
			sceneIntent({
				kind: 'move-horizontal',
				operationId,
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					worldXZ: [x, z],
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					contactMinY: -0.5
				}
			});

		const l1 = await coordinator.accept(layoutIntent(now(coordinator), 'op-l1', [2, 0, 0]));
		expect(l1.kind).toBe('accepted');
		const afterL1 = coordinator.current();
		const s1 = await coordinator.accept(moveIntent(now(coordinator), 'op-s1', 4, 3));
		expect(s1.kind).toBe('accepted');
		const afterS1 = coordinator.current();
		const l2 = await coordinator.accept(layoutIntent(now(coordinator), 'op-l2', [5, 0, 0]));
		expect(l2.kind).toBe('accepted');
		const afterL2 = coordinator.current();
		expect(coordinator.history()).toEqual({ depth: 4, position: 3, limit: 100 });

		const undo1 = await coordinator.undo();
		expect(undo1.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterS1.canonicalJson);
		const undo2 = await coordinator.undo();
		expect(undo2.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterL1.canonicalJson);
		const undo3 = await coordinator.undo();
		expect(undo3.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(bootState.canonicalJson);
		if (undo3.kind !== 'restored') return;
		expect(undo3.restoredContentId).toBe(bootState.sourceContentId);
		expect(coordinator.acceptedRevision()).not.toEqual(bootState.revision);
		expect(await coordinator.undo()).toEqual({
			kind: 'unavailable',
			direction: 'undo',
			revision: coordinator.current().revision
		});

		// Redo walks forward through the same order, restoring each exact state.
		expect((await coordinator.redo()).kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterL1.canonicalJson);
		expect((await coordinator.redo()).kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterS1.canonicalJson);
		expect((await coordinator.redo()).kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterL2.canonicalJson);
	});

	it('truncates redo when a new Scene edit follows an undo', async () => {
		const { coordinator } = await boot();
		const bootState = coordinator.current();
		const yawIntent = (state: ReturnType<typeof now>, operationId: string, yaw: number) =>
			sceneIntent({
				kind: 'set-yaw',
				operationId,
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					yaw,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			});

		const first = await coordinator.accept(yawIntent(now(coordinator), 'op-first', 0.6));
		expect(first.kind).toBe('accepted');
		expect((await coordinator.undo()).kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(bootState.canonicalJson);

		// The new edit is planned from the restored state and replaces the redo
		// branch instead of extending it.
		const second = await coordinator.accept(yawIntent(now(coordinator), 'op-second', -0.4));
		expect(second.kind).toBe('accepted');
		const afterSecond = coordinator.current();
		const rotation = afterSecond.source.units.scene.data.entities[0]!.rotation;
		expect(rotation[0]).toBe(0);
		expect(rotation[1]).toBeCloseTo(-0.4, 12);
		expect(rotation[2]).toBe(0);
		expect(coordinator.history()).toEqual({ depth: 2, position: 1, limit: 100 });
		expect(await coordinator.redo()).toEqual({
			kind: 'unavailable',
			direction: 'redo',
			revision: afterSecond.revision
		});
		expect(coordinator.current().canonicalJson).toBe(afterSecond.canonicalJson);
	});

	it('undoes a delete to the exact prior snapshot, restoring its cluster cleanup', async () => {
		const { coordinator } = await boot();
		const before = coordinator.current();
		const state = now(coordinator);
		const deleted = await coordinator.accept(
			sceneIntent({
				kind: 'delete-one',
				operationId: 'op-delete-undo',
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-b',
				payload: { entityId: 'entity-b' }
			})
		);
		expect(deleted.kind).toBe('accepted');
		if (deleted.kind !== 'accepted') return;
		expect(deleted.correspondence).toEqual([
			{
				relation: 'retired',
				before: expect.objectContaining({ subject: { kind: 'entity', id: 'entity-b' } }),
				after: null
			}
		]);
		const afterDelete = coordinator.current();
		expect(afterDelete.source.units.scene.data.entities.map((entity) => entity.id)).not.toContain(
			'entity-b'
		);
		// The two-member cluster falls below the format minimum, so the accepted
		// candidate drops it in the same operation.
		expect(afterDelete.source.units.scene.data.clusters ?? []).toEqual([]);

		const undo = await coordinator.undo();
		expect(undo.kind).toBe('restored');
		// Exact prior snapshot, not a re-derived equivalent: same bytes, same content.
		expect(coordinator.current().canonicalJson).toBe(before.canonicalJson);
		expect(coordinator.current().sourceContentId).toBe(before.sourceContentId);
		expect(coordinator.current().source.units.scene.data.clusters).toEqual([
			{ id: 'cluster-1', name: 'Group', memberIds: ['entity-b', 'entity-c'] }
		]);

		const redo = await coordinator.redo();
		expect(redo.kind).toBe('restored');
		expect(coordinator.current().canonicalJson).toBe(afterDelete.canonicalJson);
	});

	it('delete-one unlinks a Presentation with the last effective name, and one Undo restores object, link and label', async () => {
		const linked = (envelope: ProjectEnvelope): ExperienceUnitPayload => ({
			...EXPERIENCE,
			experiences: EXPERIENCE.experiences.map((experience) => ({
				...experience,
				presentations: experience.presentations.map((presentation, index) =>
					index === 0
						? {
								...presentation,
								label: null,
								subject: {
									version: 1 as const,
									domain: 'scene' as const,
									revision: { kind: 'exact' as const, contentRevision: envelope.units.scene.header.contentRevision },
									subject: { kind: 'entity' as const, id: 'entity-b' },
									instancePath: [],
									location: { kind: 'project-root' as const },
									componentId: null,
									capabilityId: null
								}
							}
						: presentation
				)
			}))
		});
		const { coordinator } = await boot({ experience: linked });
		const before = serializeProjectEnvelope(coordinator.current().source);
		const state = now(coordinator);
		const deleted = await coordinator.accept(
			sceneIntent({
				kind: 'delete-one',
				operationId: 'op-delete-linked',
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-b',
				payload: { entityId: 'entity-b' }
			})
		);
		expect(deleted.kind).toBe('accepted');
		const unlinked = coordinator.current().source.units.experience.data.experiences[0]!.presentations[0]!;
		expect(unlinked).toMatchObject({ subject: null, label: 'entity-b' });
		expect(coordinator.current().source.units.scene.data.entities.map((entity) => entity.id)).not.toContain('entity-b');

		const undone = await coordinator.undo();
		expect(undone.kind).toBe('restored');
		expect(serializeProjectEnvelope(coordinator.current().source)).toBe(before);
		expect(coordinator.current().source.units.experience.data.experiences[0]!.presentations[0]!.label).toBeNull();
	});

	it('keeps Camera-bearing bytes identical through every accepted operation', async () => {
		const { coordinator, admitted } = await boot();
		const bootCamera = cameraBytes(admitted.envelope.units.camera.data);

		const placeState = now(coordinator);
		const placed = await coordinator.accept(
			placeIntent({
				intentRevision: placeState.intentRevision,
				operationId: 'journey-place',
				entityId: 'entity-new',
				payload: {
					definitionKey: 'native:box',
					metadataContentId: (await nativePlacementDefinition('box')).metadataContentId,
					worldXZ: [3, 2],
					yaw: 0,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			})
		);
		expect(placed.kind).toBe('accepted');
		expect(cameraBytes(coordinator.current().source.units.camera.data)).toBe(bootCamera);

		const operations: Array<{
			readonly kind: string;
			readonly operationId: string;
			readonly entityId: string;
			readonly payload: Record<string, unknown>;
			readonly allocatedId?: string;
		}> = [
			{
				kind: 'move-horizontal',
				operationId: 'journey-move',
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					worldXZ: [4, 3],
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					contactMinY: -0.5
				}
			},
			{
				kind: 'set-yaw',
				operationId: 'journey-yaw',
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					yaw: 0.7,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			},
			{
				kind: 'place-on-floor',
				operationId: 'journey-reseat',
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					worldXZ: [1, 1],
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					contactMinY: -0.5
				}
			},
			{
				kind: 'resize-on-floor',
				operationId: 'journey-resize',
				entityId: 'entity-a',
				payload: { entityId: 'entity-a', scale: 2, contactMinY: -0.5 }
			},
			{
				kind: 'duplicate-one',
				operationId: 'journey-duplicate',
				entityId: 'entity-a',
				payload: { entityId: 'entity-a', contactMinY: -0.5 },
				allocatedId: 'entity-copy'
			},
			{
				kind: 'delete-one',
				operationId: 'journey-delete',
				entityId: 'entity-new',
				payload: { entityId: 'entity-new' }
			}
		];
		for (const operation of operations) {
			const state = now(coordinator);
			const result = await coordinator.accept(
				sceneIntent({
					kind: operation.kind,
					operationId: operation.operationId,
					intentRevision: state.intentRevision,
					contentId: state.contentId,
					entityId: operation.entityId,
					payload: operation.payload,
					...(operation.allocatedId === undefined ? {} : { allocatedId: operation.allocatedId })
				})
			);
			expect(result.kind, operation.operationId).toBe('accepted');
			expect(
				cameraBytes(coordinator.current().source.units.camera.data),
				operation.operationId
			).toBe(bootCamera);
		}
		expect(validateProjectEnvelope(coordinator.current().source).success).toBe(true);
	});

	it('writes nothing for a no-op, a refused operation or a stale request', async () => {
		const { coordinator } = await boot();
		const before = coordinator.current();
		const historyBefore = coordinator.history();
		const installsBefore = coordinator.installs();

		const state = now(coordinator);
		const noOp = await coordinator.accept(
			sceneIntent({
				kind: 'set-yaw',
				operationId: 'op-noop',
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					yaw: 0,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			})
		);
		expect(noOp.kind).toBe('no-op');
		expect(coordinator.current()).toEqual(before);
		expect(coordinator.history()).toEqual(historyBefore);
		expect(coordinator.installs()).toBe(installsBefore);

		const outside = await coordinator.accept(
			sceneIntent({
				kind: 'move-horizontal',
				operationId: 'op-outside',
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-missing',
				payload: {
					entityId: 'entity-missing',
					worldXZ: [20, 20],
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' },
					contactMinY: -0.5
				}
			})
		);
		expect(outside.kind).toBe('rejected');
		expect(coordinator.current()).toEqual(before);
		expect(coordinator.history()).toEqual(historyBefore);
		expect(coordinator.installs()).toBe(installsBefore);

		// A valid edit, then an intent captured before it is stale.
		const moved = await coordinator.accept(
			sceneIntent({
				kind: 'set-yaw',
				operationId: 'op-yaw',
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					yaw: 0.8,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			})
		);
		expect(moved.kind).toBe('accepted');
		const afterMove = coordinator.current();
		const installsAfterMove = coordinator.installs();
		const stale = await coordinator.accept(
			sceneIntent({
				kind: 'set-yaw',
				operationId: 'op-yaw-stale',
				intentRevision: state.intentRevision,
				contentId: state.contentId,
				entityId: 'entity-a',
				payload: {
					entityId: 'entity-a',
					yaw: 1.1,
					frame: { origin: [0, 0, 0], yaw: 0 },
					frameReference: { version: 1, kind: 'project-world' }
				}
			})
		);
		expect(stale).toMatchObject({ kind: 'rejected', code: 'stale-revision' });
		expect(coordinator.current()).toEqual(afterMove);
		expect(coordinator.installs()).toBe(installsAfterMove);
	});

	it('refuses a mutation-control candidate the adapter admits, through the T2 record-scope guard', async () => {
		const { coordinator } = await boot();
		const before = coordinator.current();
		const mutatedScene: CameraFreeSceneDocument = {
			...before.source.units.scene.data,
			entities: before.source.units.scene.data.entities.map((entity) =>
				entity.id === 'entity-b' ? box('entity-b', [6, ELEVATION + 0.5, 5]) : entity
			)
		};
		const clusterMutatedScene: CameraFreeSceneDocument = {
			...before.source.units.scene.data,
			clusters: [{ id: 'cluster-1', name: 'Group', memberIds: ['entity-b', 'entity-a'] }]
		};

		// The landed adapter itself admits these documents: record-level scope is not
		// its concern, which is exactly why T2 must own it.
		expect(
			(await admitUnitContent(replaceUnitData(before.source, 'scene', mutatedScene))).kind
		).toBe('admitted');
		expect(
			(await admitUnitContent(replaceUnitData(before.source, 'scene', clusterMutatedScene))).kind
		).toBe('admitted');

		function mutationControl(input: {
			readonly kind: string;
			readonly scene: CameraFreeSceneDocument;
			readonly changedEntityIds: readonly string[];
			readonly changedEntityFields: readonly string[];
		}): DomainPlanner<ProjectEnvelope> {
			return {
				id: `conformance.${input.kind}`,
				kind: input.kind,
				admission: { domain: 'scene', compound: false, units: false, resources: false },
				sourceKinds: [UNIT_SOURCE_KIND],
				sourceVersions: [UNIT_SOURCE_VERSION],
				prepare({ snapshot, intent }) {
					const finalized = finalizeSceneCandidate({
						before: snapshot.domain.source.units.scene.data,
						after: input.scene,
						scope: {
							operationKind: 'move-horizontal',
							changedEntityIds: input.changedEntityIds,
							changedEntityFields: input.changedEntityFields,
							createdEntityIds: [],
							removedEntityIds: []
						}
					});
					if (finalized.kind === 'rejected') {
						return {
							kind: 'rejected',
							code: finalized.code,
							message: finalized.message,
							diagnostics: finalized.diagnostics
						};
					}
					return {
						kind: 'prepared',
						candidate: {
							operationId: intent.operationId,
							sourceKind: snapshot.sourceKind,
							sourceVersion: snapshot.sourceVersion,
							source: replaceUnitData(snapshot.domain.source, 'scene', finalized.scene),
							changes: [],
							correspondence: [],
							diagnostics: []
						}
					};
				}
			};
		}

		for (const [kind, plan] of [
			[
				'conformance-record-scope-entity',
				mutationControl({
					kind: 'conformance-record-scope-entity',
					scene: mutatedScene,
					changedEntityIds: ['entity-a'],
					changedEntityFields: ['position']
				})
			],
			[
				'conformance-record-scope-cluster',
				mutationControl({
					kind: 'conformance-record-scope-cluster',
					scene: clusterMutatedScene,
					changedEntityIds: [],
					changedEntityFields: []
				})
			]
		] as const) {
			expect(coordinator.register(plan).kind).toBe('registered');
			const state = now(coordinator);
			const result = await coordinator.accept(
				sceneIntent({
					kind,
					operationId: `op-${kind}`,
					intentRevision: state.intentRevision,
					contentId: state.contentId,
					entityId: 'entity-a',
					payload: { entityId: 'entity-a' }
				})
			);
			expect(result.kind, kind).toBe('rejected');
			if (result.kind !== 'rejected') return;
			expect(result.code, kind).toBe('planner-rejected');
			expect(result.reason, kind).toBe('record-scope-violation');
			expect(coordinator.current(), kind).toEqual(before);
		}
		expect(coordinator.installs()).toBe(1);
		expect(coordinator.history()).toEqual({ depth: 1, position: 0, limit: 100 });
		// The guard reports the untargeted records, not just a generic refusal.
		expect(
			checkSceneRecordScope(before.source.units.scene.data, mutatedScene, {
				operationKind: 'move-horizontal',
				changedEntityIds: ['entity-a'],
				changedEntityFields: ['position'],
				createdEntityIds: [],
				removedEntityIds: []
			}).some((issue) => issue.path.includes('entity-b'))
		).toBe(true);
		expect(
			checkSceneRecordScope(before.source.units.scene.data, clusterMutatedScene, {
				operationKind: 'move-horizontal',
				changedEntityIds: [],
				changedEntityFields: [],
				createdEntityIds: [],
				removedEntityIds: []
			}).some((issue) => issue.path === '$.scene.clusters')
		).toBe(true);
	});
});
