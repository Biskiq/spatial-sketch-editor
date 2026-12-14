/**
 * T2 D8p — the shared group-copy placement session.
 *
 * The harness drives the real session over the real Stage seams: a `GroupTemplate`
 * captured from an accepted cluster (or authored as a fixture), the D8b planner
 * and support authorities through the one F.4 coordinator, a lease that behaves
 * like the Stage's, and the project-keyed arm store the entry slices will use.
 *
 * The cases are the acceptance gate's own:
 *
 * 1. **Three origins, one intent.** `support`, `overhead` and `wall` each write
 *    exactly one `place-group-copy` whose origin is the one previewed.
 * 2. **Preview is acceptance.** Every previewed member pose equals the installed
 *    pose, because both call the same preparation with the same captured inputs.
 * 3. **Refusal and recovery.** An open overhead, a missed wall and a member that
 *    would reach the floor refuse with the approved words, write nothing, and the
 *    same session places correctly afterwards.
 * 4. **Stale generation.** A pinned support whose Layout generation moved refuses
 *    rather than silently re-resolving.
 * 5. **One lifecycle.** Escape writes nothing and releases the lease; placement
 *    stays armed after a commit and mints fresh identities for the next copy; the
 *    new group is selected; Undo and Redo restore exact bytes.
 * 6. **The complete ghost.** A refused member still draws every composed member in
 *    refusal ink, and the mount line is the approved label.
 *
 * No mount relation, group frame or persistent template reference is installed:
 * the copy is ordinary Scene entities and one ordinary cluster.
 */
import { describe, expect, it } from 'vitest';
import {
	canonicalGroupLibraryBytes,
	groupLibraryContentId,
	groupLibraryPayloadFromTemplate,
	groupLibraryTemplate,
	readGroupLibraryBytes,
} from '@portfolio/project-model/library';
import {
	createScenePlanners,
	groupTemplateFromCluster,
	sceneSupportGenerationId,
	shippedModelResourceEntry,
	type GroupTemplate,
	type NormalizedPlacementDefinition,
} from '@portfolio/project-model/scene-planning';
import type { AcceptanceCoordinator } from '$lib/authoring/f4';
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import type { AcceptedRevision } from '@portfolio/project-model/references';
import type {
	SceneEntity,
	SceneLightEntity,
	SceneObjectCluster,
	ScenePrimitiveEntity,
	Vec3,
} from '@portfolio/project-model/scene';
import {
	SCENE_UNIT_FORMAT_VERSION,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentFields,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	floorSupportSnapshotOf,
	planCreateRegion,
	queryFloorSupports,
} from '@portfolio/layout-core/room';
import {
	box as footprintBox,
	slab,
} from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import {
	catalogueModelDefinition,
	nativePlacementDefinition,
} from '$lib/authoring/scene/object-definition-policy';
import { curatedFixtureDefinition } from '$lib/authoring/scene/fixture-definitions';
import { CURATED_FIXTURES, type CuratedFixture } from '$lib/content/fixtures';
import { curatedFixtureVerification } from '$lib/content/fixture-verifications';
import { ceilingFixtureMountWitness } from '$lib/authoring/look/fixture-mount-support';
import type { ArmedFixtureMount } from '$lib/authoring/adapters/scene/group-copy-arm';
import type {
	GestureAcquisition,
	StageAdapterContext,
} from '$lib/authoring/stage/stage-adapter-host';
import {
	armGroupCopy,
	clearArmedGroupCopy,
	createGroupCopyPlacementSession,
	groupCopyPointerAt,
	peekArmedGroupCopy,
	type ArmedGroupCopy,
	type GroupCopyOriginMode,
	type GroupCopyPlacementSession,
	type GroupCopyPointer,
} from '$lib/authoring/adapters/scene/group-copy-placement-session';
import {
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject,
} from '../__fixtures__/unit-envelope-fixtures';
import { FRAME, PROJECT_WORLD } from '$lib/authoring/adapters/scene/scene-placement-support';

const PROJECT_ID = 'project-d8p-session';
const ASSET_ID = 'paris-salon-chair';
const REVISION: AcceptedRevision = { projectId: PROJECT_ID, revisionId: 'revision-1' };
const SESSION = 'session-d8p';

function supportedLayout(elevation = 0): LayoutDocumentFields {
	const empty = createEmptyWallFirstLayoutDocument();
	const baseline = { ...empty, levels: [{ ...empty.levels[0]!, elevation }] };
	const planned = planWallChain({
		baseline,
		points: [
			[0, 0],
			[7, 0],
			[7, 6],
			[0, 6],
		],
		close: true,
		capture: freshCapture(),
		levelId: baseline.levels[0]!.id,
	});
	if (planned.kind !== 'success') throw new Error('the support fixture enclosure was refused');
	return planned.document;
}

/** A floor with no enclosure: nothing overhead, and the floor carries support. */
function openFloorLayout(): LayoutDocumentFields {
	const planned = planCreateRegion({
		baseline: createEmptyWallFirstLayoutDocument(),
		capture: freshCapture(),
		intent: {
			role: 'floor',
			footprint: [
				[0, 0],
				[8, 0],
				[8, 8],
				[0, 8],
			],
			elevation: 0,
			thickness: 0.2,
		},
	});
	if (planned.kind !== 'success') throw new Error('the open-floor fixture was refused');
	return planned.document;
}

function overheadLayout(name = 'Soffit'): LayoutDocumentFields {
	const planned = planCreateRegion({
		baseline: supportedLayout(),
		capture: freshCapture(),
		intent: {
			role: 'overhead',
			footprint: [
				[2.5, 2.5],
				[3.5, 2.5],
				[3.5, 3.5],
				[2.5, 3.5],
			],
			elevation: 2.2,
			thickness: 0.2,
		},
	});
	if (planned.kind !== 'success') throw new Error('the overhead fixture was refused');
	return {
		...planned.document,
		regions: planned.document.regions.map((region) =>
			region.role === 'overhead' ? { ...region, name } : region,
		),
	};
}

function box(
	id: string,
	position: Vec3,
	dimensions: { readonly width: number; readonly height: number; readonly depth: number } = {
		width: 1,
		height: 1,
		depth: 1,
	},
): ScenePrimitiveEntity {
	return {
		kind: 'primitive',
		primitive: 'box',
		id,
		name: id,
		dimensions,
		materialId: 'plaster-warm',
		castShadow: true,
		receiveShadow: true,
		position,
		rotation: [0, 0, 0],
		scale: 1,
	};
}

function spot(id: string, position: Vec3, rotation: Vec3 = [-Math.PI / 2, 0, 0]): SceneLightEntity {
	return {
		kind: 'light',
		light: 'spot',
		id,
		name: id,
		color: '#ffd9a0',
		intensity: 12,
		angle: 0.9,
		penumbra: 0.5,
		castShadow: false,
		position,
		rotation,
	};
}

function sceneWith(
	entities: readonly SceneEntity[],
	clusters?: readonly SceneObjectCluster[],
): CameraFreeSceneDocument {
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		materials: [],
		entities: [...entities],
		...(clusters === undefined ? {} : { clusters: [...clusters] }),
	};
}

/** A seat, a back and a downward spot: the cluster a creator would copy. */
function sourceScene(): CameraFreeSceneDocument {
	return sceneWith(
		[
			box('seat-src', [2, 0.25, 1], { width: 1, height: 0.5, depth: 1 }),
			box('back-src', [2, 1, 1.4], { width: 1, height: 1, depth: 0.2 }),
			spot('lamp-src', [2, 1.8, 1]),
		],
		[{ id: 'cluster-pair', name: 'Pair', memberIds: ['seat-src', 'back-src', 'lamp-src'] }],
	);
}

/** Two weights that only a wall can hold: the lower one would reach the floor. */
function suspendedTemplate(): GroupTemplate {
	return {
		name: 'Suspended',
		members: [
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Weight',
				dimensions: { width: 0.3, height: 0.3, depth: 0.3 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [0, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Anchor',
				dimensions: { width: 0.2, height: 0.2, depth: 0.2 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [0, 3, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
		],
	};
}

type Harness = {
	readonly session: GroupCopyPlacementSession;
	readonly coordinator: AcceptanceCoordinator<ProjectEnvelope>;
	readonly intents: AuthoringIntent[];
	readonly selections: string[];
	readonly armFromCluster: (clusterId: string, origin: GroupCopyOriginMode) => ArmedGroupCopy;
	readonly armTemplate: (
		template: GroupTemplate,
		name: string,
		origin: GroupCopyOriginMode,
		fixture?: ArmedFixtureMount,
	) => ArmedGroupCopy;
	readonly armCuratedFixture: (fixture: CuratedFixture) => ArmedGroupCopy;
	readonly escape: () => void;
	readonly hold: (owner: string) => void;
	readonly held: () => string | null;
	readonly releaseHeld: () => void;
	readonly scene: () => CameraFreeSceneDocument;
	readonly sourceContentId: () => string;
	readonly revisionId: () => string;
	readonly bumpRevision: (revisionId: string) => void;
	readonly resetRevision: () => void;
};

async function boot(input: {
	readonly layout?: LayoutDocumentFields;
	readonly scene?: CameraFreeSceneDocument;
	readonly chair?: boolean;
	readonly fixtureId?: string;
	readonly dependencyLock?: ProjectEnvelope['dependencyLock'];
	/** A second project in the same run: its own coordinator and its own arm. */
	readonly projectId?: string;
}): Promise<Harness> {
	const projectId = input.projectId ?? PROJECT_ID;
	// A second project in the same run carries its own revision identity.
	const revision: AcceptedRevision = { projectId, revisionId: REVISION.revisionId };
	const project = await createUnitProject({
		id: projectId,
		name: 'D8p session harness',
		acceptedRevision: revision,
		...(input.layout === undefined ? {} : { layout: input.layout }),
		...(input.scene === undefined ? {} : { scene: input.scene }),
		...(input.dependencyLock === undefined ? {} : { dependencyLock: input.dependencyLock }),
	});
	const admitted = await admitUnitProject(project, revision);
	if (admitted.kind !== 'admitted') throw new Error(JSON.stringify(admitted.issues));
	const fixtureDefinition =
		input.fixtureId === undefined ? null : await curatedFixtureDefinition(input.fixtureId);
	if (input.fixtureId !== undefined && fixtureDefinition === null) {
		throw new Error(`the fixture ${input.fixtureId} has no admitted definition`);
	}
	const definitions: readonly NormalizedPlacementDefinition[] = [
		await nativePlacementDefinition('box'),
		...(fixtureDefinition === null ? [] : [fixtureDefinition]),
		...(input.chair === true
			? [
					await (async () => {
						const chair = await catalogueModelDefinition(ASSET_ID);
						if (chair === null) throw new Error('the salon chair has no admitted definition');
						return chair;
					})(),
				]
			: []),
	];
	const coordinator = await createUnitCoordinator({
		sessionEpoch: SESSION,
		baseline: {
			revision: admitted.project.acceptedRevision,
			source: admitted.project,
			canonicalJson: admitted.canonicalJson,
			sourceContentId: admitted.sourceContentId,
		},
		planners: createScenePlanners({ definitions: () => definitions }),
		mintRevisionId: (ordinal: number) => `revision-${ordinal + 1}`,
	});
	const intents: AuthoringIntent[] = [];
	const selections: string[] = [];
	let holder: string | null = null;
	let epoch = 0;
	let minted = 0;
	// A test can present a newer accepted revision without installing one.
	let forcedRevision: string | null = null;
	const session = createGroupCopyPlacementSession({
		read: () => {
			const state = coordinator.current();
			return {
				projectId: state.revision.projectId,
				sourceContentId: state.sourceContentId,
				layout: state.source.units.layout.data,
				geometry: compileWallFirstLayoutGeometry(state.source.units.layout.data).geometry,
				scene: state.source.units.scene.data,
				envelope: state.source,
				definitions,
			};
		},
		accept: async (intent) => {
			intents.push(intent);
			const result = await coordinator.accept(intent);
			if (result.kind !== 'rejected') return { kind: 'installed' as const };
			return {
				kind: 'refused' as const,
				code: result.reason ?? result.code,
				message: result.message,
			};
		},
		acceptedRevisionId: () => forcedRevision ?? coordinator.acceptedRevision().revisionId,
		acquireGesture: (request): GestureAcquisition => {
			if (holder !== null) {
				return { kind: 'refused', code: 'gesture-held', owner: holder };
			}
			holder = request.owner;
			const owner = request.owner;
			const lease = {
				owner,
				evaluationId: request.evaluationId,
				acceptedRevision: coordinator.acceptedRevision(),
				policy: request.policy,
				token: { sessionEpoch: SESSION, epoch: (epoch += 1) },
				active: true,
				release: () => {
					lease.active = false;
					if (holder === owner) holder = null;
				},
			};
			return { kind: 'granted', lease };
		},
		selectGroup: (clusterId) => selections.push(clusterId),
		notify: () => {},
		mint: () => `id-${(minted += 1)}`,
	});

	function armFromCluster(clusterId: string, origin: GroupCopyOriginMode): ArmedGroupCopy {
		const state = coordinator.current();
		const extracted = groupTemplateFromCluster({
			scene: state.source.units.scene.data,
			layout: state.source.units.layout.data,
			sourceContentId: state.sourceContentId,
			clusterId,
		});
		if (extracted.kind !== 'template') throw new Error(JSON.stringify(extracted));
		return armTemplate(extracted.template, extracted.template.name, origin);
	}

	function armTemplate(
		template: GroupTemplate,
		name: string,
		origin: GroupCopyOriginMode,
		fixture?: ArmedFixtureMount,
	): ArmedGroupCopy {
		const copy: ArmedGroupCopy = {
			template,
			name,
			origin,
			...(fixture === undefined ? {} : { fixture }),
		};
		armGroupCopy(projectId, copy);
		session.arm(peekArmedGroupCopy(projectId));
		return copy;
	}

	function armCuratedFixture(fixture: CuratedFixture): ArmedGroupCopy {
		const verification = curatedFixtureVerification(fixture.id);
		if (verification === undefined) {
			throw new Error(`the fixture ${fixture.id} has no qualified verification`);
		}
		const facts: ArmedFixtureMount = {
			id: fixture.id,
			mount: verification.mount,
			contact: {
				width: verification.contact.width,
				depth: verification.contact.depth,
				outline: verification.contact.outline,
			},
			body: {
				outline: verification.footprint.outline,
				minY: verification.contactMinY,
				maxY: verification.contactMaxY,
			},
		};
		return armTemplate(
			fixture.template,
			fixture.label,
			fixture.mount === 'ceiling' ? 'overhead' : 'wall',
			facts,
		);
	}

	return {
		session,
		coordinator,
		intents,
		selections,
		armFromCluster,
		armTemplate,
		armCuratedFixture,
		escape: () => {
			clearArmedGroupCopy(projectId);
			session.cancel();
		},
		hold: (owner) => {
			holder = owner;
		},
		held: () => holder,
		releaseHeld: () => {
			holder = null;
		},
		scene: () => coordinator.current().source.units.scene.data,
		sourceContentId: () => coordinator.current().sourceContentId,
		revisionId: () => forcedRevision ?? coordinator.acceptedRevision().revisionId,
		bumpRevision: (revisionId) => {
			forcedRevision = revisionId;
		},
		resetRevision: () => {
			forcedRevision = null;
		},
	};
}

/** The pointer's any-hit point, with no visible floor support under it. */
function pointerAt(x: number, z: number): GroupCopyPointer {
	return { point: [x, 0, z], wallNormal: null, support: null };
}

function undersideContext(
	geometry: ReturnType<typeof compileWallFirstLayoutGeometry>['geometry'],
	sourceContentId: string,
): StageAdapterContext {
	return {
		evaluation: { rect: { left: 0, top: 0 } },
		snapshot: { sourceContentId, domain: { geometry, datumMeters: 0, scene: { entities: [] } } },
		ray: () => ({ origin: [3, 2.5, 3], direction: [0, 1, 0] }),
		pickScene: () => ({ entityId: null, normal: [0, -1, 0], worldPoint: [3, 3, 3] }),
	} as unknown as StageAdapterContext;
}

/** Place's visible, snapped support at one point. */
function supportPointer(
	x: number,
	z: number,
	sourceContentId: string,
	elevation = 0,
): GroupCopyPointer {
	return {
		point: [x, 0, z],
		wallNormal: null,
		support: {
			x,
			z,
			elevation,
			choice: {
				kind: 'elevation',
				elevation,
				generationId: sceneSupportGenerationId(sourceContentId),
			},
		},
	};
}

function wallPointer(position: Vec3, normal: Vec3 | null): GroupCopyPointer {
	return { point: position, wallNormal: normal, support: null };
}

function installed(scene: CameraFreeSceneDocument, ids: readonly string[]): SceneEntity[] {
	return ids.map((id) => {
		const entity = scene.entities.find((candidate) => candidate.id === id);
		if (entity === undefined) throw new Error(`missing installed entity ${id}`);
		return entity;
	});
}

describe('group-copy placement session — support origin', () => {
	it('previews what acceptance installs, writes one intent and selects the new group', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const baseline = harness.scene();
		const armed = harness.armFromCluster('cluster-pair', 'support');
		expect(peekArmedGroupCopy(PROJECT_ID)).toBe(armed);

		const begun = harness.session.begin(
			armed,
			supportPointer(4, 3, harness.sourceContentId()),
			'eval-1',
		);
		expect(begun.kind).toBe('candidate');
		const candidate = harness.session.candidate();
		expect(candidate).not.toBeNull();
		if (candidate === null) return;

		// The captured name, with G1's collision suffix because the source holds it.
		expect(candidate.name).toBe('Pair 2');
		expect(candidate.origin).toMatchObject({ kind: 'support', worldXZ: [4, 3] });
		expect(candidate.yaw).toBe(0);
		expect(candidate.anchor).toEqual([4, 0, 3]);
		expect(candidate.mount).toBe('On the floor');
		expect(candidate.contacts).toEqual([-0.25, -0.5, null]);
		expect(candidate.entityIds).toHaveLength(3);
		expect(new Set(candidate.entityIds).size).toBe(3);
		// Every solid member proposes its own body; a light has no body ghost.
		expect(harness.session.ghosts()).toHaveLength(2);
		expect(harness.session.proposalLive()).toBe(true);

		const committed = await harness.session.commit();
		expect(committed).toEqual({ kind: 'committed', clusterId: candidate.clusterId });
		expect(harness.intents).toHaveLength(1);
		expect(harness.intents[0]!.kind).toBe('place-group-copy');
		expect(harness.intents[0]!.payload).toMatchObject({
			kind: 'place-group-copy',
			name: 'Pair 2',
			origin: { kind: 'support', worldXZ: [4, 3] },
			yaw: 0,
			entityIds: [...candidate.entityIds],
			clusterId: candidate.clusterId,
			contacts: [-0.25, -0.5, null],
		});

		const scene = harness.scene();
		const copies = installed(scene, candidate.entityIds);
		// The previewed pose is the installed pose, member for member.
		for (const [index, copy] of copies.entries()) {
			expect(copy.position).toEqual(candidate.members[index]!.position);
			expect(copy.rotation).toEqual(candidate.members[index]!.rotation);
		}
		expect(scene.clusters).toContainEqual({
			id: candidate.clusterId,
			name: 'Pair 2',
			memberIds: [...candidate.entityIds],
		});
		// The new group is selected, and the template is not stored on the copy.
		expect(harness.selections).toEqual([candidate.clusterId]);
		expect(scene.clusters).toHaveLength(2);
		expect(scene.entities).toHaveLength(6);
		expect(harness.session.candidate()).toBeNull();
		expect(harness.session.armed()).not.toBeNull();
		expect(peekArmedGroupCopy(PROJECT_ID)).toBe(armed);

		// Atomic history: Undo restores the exact baseline, Redo the exact copy.
		await harness.coordinator.undo();
		expect(harness.scene().entities.map((entity) => entity.id)).toEqual(
			baseline.entities.map((entity) => entity.id),
		);
		expect(harness.scene().clusters).toHaveLength(1);
		await harness.coordinator.redo();
		expect(harness.scene().entities).toHaveLength(6);
		expect(harness.scene().clusters).toHaveLength(2);
	});

	it('stays armed and mints fresh identities for the next copy', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'support');
		harness.session.begin(armed, supportPointer(4, 3, harness.sourceContentId()), 'eval-1');
		const first = harness.session.candidate()!;
		await harness.session.commit();

		// Placement stays armed after a commit.
		const second = harness.session.begin(
			armed,
			supportPointer(5, 4, harness.sourceContentId()),
			'eval-2',
		);
		expect(second.kind).toBe('candidate');
		const copy = harness.session.candidate()!;
		expect(copy.clusterId).not.toBe(first.clusterId);
		expect(copy.entityIds.some((id) => first.entityIds.includes(id))).toBe(false);
		// G1's collision rule names the second cluster.
		expect(copy.name).toBe('Pair 3');
		await harness.session.commit();
		expect(harness.intents).toHaveLength(2);
		expect(harness.scene().clusters).toHaveLength(3);
	});

	it('Escape writes nothing, releases the lease and disarms', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'support');
		harness.session.begin(armed, supportPointer(4, 3, harness.sourceContentId()), 'eval-1');
		expect(harness.session.proposalLive()).toBe(true);
		harness.escape();
		expect(harness.session.candidate()).toBeNull();
		expect(harness.session.proposalLive()).toBe(false);
		expect(harness.session.armed()).toBeNull();
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
		expect(harness.intents).toHaveLength(0);
		expect(harness.held()).toBeNull();
		expect(harness.revisionId()).toBe('revision-1');
		expect(harness.scene().entities).toHaveLength(3);
	});

	it('refuses a stale support generation without writing', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'support');
		const outcome = harness.session.begin(
			armed,
			{
				point: [4, 0, 3],
				wallNormal: null,
				support: {
					x: 4,
					z: 3,
					elevation: 0,
					choice: { kind: 'elevation', elevation: 0, generationId: 'stale-generation' },
				},
			},
			'eval-1',
		);
		expect(outcome.kind).toBe('refused');
		expect(harness.session.refusal()?.code).toBe('stale-generation');
		expect(harness.session.ghosts()).toHaveLength(0);
		expect(harness.intents).toHaveLength(0);
		expect(harness.scene().entities).toHaveLength(3);
	});

	it('stands on the snapped visible support, not the raw ray hit', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'support');
		// The any-hit point is deliberately elsewhere: the support origin must use
		// Place's snapped witness and its pinned elevation.
		const outcome = harness.session.begin(
			armed,
			{
				point: [6.4, 0.3, 4.9],
				wallNormal: null,
				support: {
					x: 4.5,
					z: 3.5,
					elevation: 0,
					choice: {
						kind: 'elevation',
						elevation: 0,
						generationId: sceneSupportGenerationId(harness.sourceContentId()),
					},
				},
			},
			'eval-1',
		);
		expect(outcome.kind).toBe('candidate');
		const candidate = harness.session.candidate()!;
		expect(candidate.origin).toMatchObject({ kind: 'support', worldXZ: [4.5, 3.5] });
		expect(harness.intents).toHaveLength(0);
	});

	it('refuses when the pointer sees no visible floor support, like Place', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'support');
		const outcome = harness.session.begin(armed, pointerAt(4, 3), 'eval-1');
		expect(outcome).toEqual({
			kind: 'refused',
			code: 'no-support',
			message: 'Nothing below to stand on here',
		});
		expect(harness.session.ghosts()).toHaveLength(0);
		expect(harness.intents).toHaveLength(0);
	});

	it('refuses a candidate whose accepted revision changed under it', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'support');
		harness.session.begin(armed, supportPointer(4, 3, harness.sourceContentId()), 'eval-1');
		expect(harness.session.candidate()).not.toBeNull();

		// A newer accepted source now exists; the shown candidate still belongs to
		// the revision it previewed.
		harness.bumpRevision('revision-newer');
		const refused = await harness.session.commit();
		expect(refused).toMatchObject({ kind: 'refused', code: 'stale-revision' });
		expect(harness.intents).toHaveLength(0);
		expect(harness.scene().entities).toHaveLength(3);
		expect(harness.session.candidate()).toBeNull();

		// A fresh press binds the next candidate to the current revision.
		harness.resetRevision();
		expect(
			harness.session.begin(armed, supportPointer(4, 3, harness.sourceContentId()), 'eval-2').kind,
		).toBe('candidate');
		const committed = await harness.session.commit();
		expect(committed.kind).toBe('committed');
		expect(harness.intents).toHaveLength(1);
	});

	it('refuses a begin while another owner holds the gesture lease', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'support');
		harness.hold('scene-transform');
		const outcome = harness.session.begin(
			armed,
			supportPointer(4, 3, harness.sourceContentId()),
			'eval-1',
		);
		expect(outcome).toMatchObject({ kind: 'refused', code: 'gesture-held' });
		expect(harness.intents).toHaveLength(0);
		harness.releaseHeld();
		expect(
			harness.session.begin(armed, supportPointer(4, 3, harness.sourceContentId()), 'eval-2').kind,
		).toBe('candidate');
	});
});

describe('group-copy placement session — overhead origin', () => {
	it('hangs from the named face and installs the previewed elevation', async () => {
		const harness = await boot({ layout: overheadLayout('Soffit'), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'overhead');
		const begun = harness.session.begin(armed, pointerAt(3, 3), 'eval-1');
		expect(begun.kind).toBe('candidate');
		const candidate = harness.session.candidate()!;
		expect(candidate.origin).toEqual({ kind: 'overhead', worldXZ: [3, 3] });
		expect(candidate.anchor).toEqual([3, 2.2, 3]);
		expect(candidate.mount).toBe('Hangs from Soffit · 2.20 m');

		await harness.session.commit();
		const scene = harness.scene();
		const [seat] = installed(scene, [candidate.entityIds[0]!]);
		expect(seat!.position[1]).toBeCloseTo(2.2 + 0.25, 9);
		expect(seat!.position).toEqual(candidate.members[0]!.position);
		expect(harness.intents[0]!.payload).toMatchObject({
			origin: { kind: 'overhead', worldXZ: [3, 3] },
		});
	});

	it('hangs a qualified ceiling fixture at its mount datum with its emitter', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const harness = await boot({ layout: overheadLayout('Soffit'), scene: sourceScene(), fixtureId: fixture.id });
		const armed = harness.armTemplate(fixture.template, fixture.template.name, 'overhead');
		const begun = harness.session.begin(armed, pointerAt(3, 3), 'eval-1');
		expect(begun.kind).toBe('candidate');
		const candidate = harness.session.candidate()!;
		const verification = fixture.template.members.find((member) => member.kind === 'light');
		if (verification?.kind !== 'light') throw new Error('fixture template has no light');
		expect(candidate.origin).toEqual({ kind: 'overhead', worldXZ: [3, 3] });
		expect(candidate.anchor).toEqual([3, 2.2, 3]);
		// The model's negative contact is the measured drop below the mount datum;
		// the light has no body contact.
		expect(candidate.contacts[0]).toBeCloseTo(-1.3553501134738326, 9);
		expect(candidate.contacts[1]).toBeNull();

		expect((await harness.session.commit()).kind).toBe('committed');
		const scene = harness.scene();
		const [body, emitter] = installed(scene, candidate.entityIds);
		expect(body?.kind).toBe('model');
		expect(body?.position).toEqual([3, 2.2, 3]);
		expect(emitter?.kind).toBe('light');
		if (emitter?.kind !== 'light' || emitter.light !== 'point') throw new Error('emitter');
		expect(emitter.position[0]).toBeCloseTo(3, 9);
		expect(emitter.position[1]).toBeCloseTo(2.2 - 1.07433720549196, 9);
		expect(emitter.position[2]).toBeCloseTo(3, 9);
		expect(emitter.color).toBe('#ffd6a5');
		expect(emitter.intensity).toBeCloseTo(Math.PI, 9);
		expect(emitter.castShadow).toBe(false);
		expect(emitter.range).toBe(6);
		expect(harness.intents).toHaveLength(1);
		expect(harness.intents[0]!.payload).toMatchObject({
			origin: { kind: 'overhead', worldXZ: [3, 3] },
		});
	});

	it('mounts over the highest floor beneath a picked underside when witness order favors a lower floor', async () => {
		const baseline = createEmptyWallFirstLayoutDocument();
		const levelId = baseline.levels[0]!.id;
		const footprint = footprintBox(2, 2, 5, 5);
		const layout: LayoutDocumentFields = {
			...baseline,
			regions: [
				slab('a-lower', levelId, 'floor', 0.25, footprint, 0.1),
				slab('middle-canopy', levelId, 'overhead', 0.7, footprint, 0.1),
				slab('z-higher', levelId, 'floor', 1.2, footprint, 0.1),
				slab('host', levelId, 'floor', 3.25, footprint, 0.25),
			],
		};
		const fixture = CURATED_FIXTURES[0]!;
		const harness = await boot({ layout, fixtureId: fixture.id });
		const geometry = compileWallFirstLayoutGeometry(layout).geometry;
		const sourceContentId = harness.sourceContentId();
		const generationId = sceneSupportGenerationId(sourceContentId);
		const supports = queryFloorSupports(floorSupportSnapshotOf(geometry), {
			generationId,
			x: 3,
			z: 3,
		});
		if (supports.kind !== 'candidates') throw new Error('Expected stacked floor supports');
		expect(supports.candidates.map(({ elevation }) => elevation)).toEqual([0.25, 3.25, 1.2]);
		const pointer = groupCopyPointerAt(undersideContext(geometry, sourceContentId), [0, 0], null);
		const armed = harness.armTemplate(fixture.template, fixture.template.name, 'overhead');
		expect(harness.session.begin(armed, pointer, 'eval-1').kind).toBe('candidate');
		expect(harness.session.candidate()?.anchor).toEqual([3, 3, 3]);
		expect((await harness.session.commit()).kind).toBe('committed');
	});

	it('keeps a picked underside ambiguous when two floor contexts share the highest support', () => {
		const baseline = createEmptyWallFirstLayoutDocument();
		const levelId = baseline.levels[0]!.id;
		const layout: LayoutDocumentFields = {
			...baseline,
			levels: [...baseline.levels, { id: 'upper', name: 'Upper', elevation: 0.75 }],
			regions: [
				slab('a-lower', levelId, 'floor', 0.25, footprintBox(2, 2, 5, 5), 0.1),
				slab('east', levelId, 'floor', 1.2, footprintBox(3, 2, 5, 5), 0.1),
				slab('west', 'upper', 'floor', 0.45, footprintBox(1, 2, 3, 5), 0.1),
				slab('host', levelId, 'floor', 3.25, footprintBox(2, 2, 5, 5), 0.25),
			],
		};
		// Exercise the retained compiler directly so this witness leaves the ML8 admission gate intact.
		const geometry = compileWallFirstLayoutGeometry(layout).geometry;
		const pointer = groupCopyPointerAt(undersideContext(geometry, 'accepted-source'), [0, 0], null);
		expect(pointer?.overheadFloor).toMatchObject({
			kind: 'refused',
			code: 'support-choice-required',
			candidates: [{ elevation: 1.2 }, { elevation: 1.2 }],
		});
	});

	it('stands a Plan pointer at the Plan cut, never on a storey the Plan does not draw (ML9)', () => {
		const geometry = compileWallFirstLayoutGeometry(supportedLayout()).geometry;
		const context = {
			evaluation: { rect: { left: 0, top: 0 }, renderedReading: 'plan' },
			snapshot: {
				sourceContentId: 'accepted-source',
				domain: { geometry, datumMeters: 0, scene: { entities: [] } },
			},
			ray: () => ({ origin: [3, 20, 3], direction: [0, -1, 0] }),
			intersect: (_ray: unknown, plane: { datumMeters: number }) => ({
				kind: 'intersected',
				distanceMeters: 20 - plane.datumMeters,
				worldPoint: [3, plane.datumMeters, 3],
			}),
			// The rendered world still holds the storey above: its floor faces the ray.
			pickScene: () => ({ entityId: null, normal: [0, 1, 0], worldPoint: [3, 3.25, 3] }),
		} as unknown as StageAdapterContext;
		const stage = {
			plan: () => ({ kind: 'evaluated', plan: { cutElevationMeters: 1.2, depthMeters: 1.2 } }) as never,
		};
		const pointer = groupCopyPointerAt(context, [0, 0], null, stage);
		// An overhead host is sought above the cut (the slab over this storey), and
		// the support is this storey's floor, as Place reads it.
		expect(pointer?.point).toEqual([3, 1.2, 3]);
		expect(pointer?.overheadFloor).toBeUndefined();
		expect(pointer?.support).toMatchObject({ x: 3, z: 3, elevation: 0 });
		// Without the Plan port the 3D path is unchanged: the rendered hit answers.
		expect(groupCopyPointerAt(context, [0, 0], null)?.point).toEqual([3, 3.25, 3]);
	});

	it('refuses a qualified ceiling fixture on a gabled underside', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const flat = overheadLayout('Canopy');
		const layout: LayoutDocumentFields = {
			...flat,
			regions: flat.regions.map((region) =>
				region.role === 'overhead'
					? { ...region, form: { kind: 'gable', rise: 0.2, azimuth: 0, ridgeOffset: 0 } }
					: region,
			),
		};
		const harness = await boot({ layout, fixtureId: fixture.id });
		const armed = harness.armTemplate(fixture.template, fixture.template.name, 'overhead');
		expect(harness.session.begin(armed, pointerAt(3.1, 3.1), 'eval-1')).toMatchObject({
			kind: 'refused',
			code: 'unsupported-surface',
		});
	});

	it('saves a placed pendant and inserts it on another floor at its own height', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const definition = await curatedFixtureDefinition(fixture.id);
		if (definition === null) throw new Error('the fixture has no admitted definition');
		// 1. Place the curated fixture on a soffit: the pendant this project holds.
		const source = await boot({ layout: overheadLayout('Soffit'), fixtureId: fixture.id });
		const placed = source.armTemplate(fixture.template, fixture.template.name, 'overhead');
		expect(source.session.begin(placed, pointerAt(3, 3), 'eval-1').kind).toBe('candidate');
		expect((await source.session.commit()).kind).toBe('committed');

		// 2. Save reads the accepted cluster, exactly as the Card does.
		const clusterId = source.selections.at(-1);
		if (clusterId === undefined) throw new Error('the placement selected no group');
		const extracted = groupTemplateFromCluster({
			scene: source.scene(),
			layout: source.coordinator.current().source.units.layout.data,
			sourceContentId: source.sourceContentId(),
			clusterId,
			definitions: [definition],
		});
		if (extracted.kind !== 'template') throw new Error(JSON.stringify(extracted));
		const sourceBody = extracted.template.members.find((member) => member.kind === 'model');
		const sourceEmitter = extracted.template.members.find((member) => member.kind === 'light');
		if (sourceBody?.kind !== 'model' || sourceEmitter?.kind !== 'light') {
			throw new Error('the saved pendant is not a body and an emitter');
		}
		// The saved template is the placed pendant's own frame, not the catalogue's.
		expect(sourceBody.position[1]).toBeCloseTo(2.2, 9);
		expect(sourceEmitter.position[1]).toBeCloseTo(2.2 - 1.07433720549196, 9);

		// 3. The canonical Library bytes, read back through the strict codec.
		const payload = groupLibraryPayloadFromTemplate(extracted.template);
		const contentId = await groupLibraryContentId(payload);
		const parsed = await readGroupLibraryBytes(canonicalGroupLibraryBytes(payload), { contentId });
		if (!parsed.success) throw new Error(JSON.stringify(parsed.issues));
		const saved = groupLibraryTemplate(parsed.payload);
		expect(saved.members).toEqual(extracted.template.members);

		// 4. Insert into another project: a raised floor, and nothing overhead to hang from.
		const target = await boot({
			layout: supportedLayout(0.4),
			fixtureId: fixture.id,
			projectId: 'project-d8p-target',
		});
		const armed = target.armTemplate(saved, saved.name, 'support');
		expect(
			target.session.begin(armed, supportPointer(4, 3, target.sourceContentId(), 0.4), 'eval-1')
				.kind,
		).toBe('candidate');
		const candidate = target.session.candidate()!;
		expect((await target.session.commit()).kind).toBe('committed');

		const envelope = target.coordinator.current().source;
		const [body, emitter] = installed(envelope.units.scene.data, candidate.entityIds);
		// 5. The body keeps the height it stood at above the source floor.
		expect(body?.kind).toBe('model');
		expect(body!.position[1] - 0.4).toBeCloseTo(sourceBody.position[1], 9);
		// 2.2 m above the source floor, so 2.6 m above this one — not on it.
		expect(body!.position[1]).toBeCloseTo(2.6, 6);
		expect(emitter?.position[1]).toBeCloseTo(2.6 - 1.07433720549196, 6);
		expect(emitter?.kind).toBe('light');
		if (emitter?.kind !== 'light' || emitter.light !== 'point') throw new Error('emitter');
		// The emitter keeps its pose relative to the body, and every setting.
		for (const axis of [0, 1, 2] as const) {
			expect(emitter.position[axis] - body!.position[axis]).toBeCloseTo(
				sourceEmitter.position[axis] - sourceBody.position[axis],
				9,
			);
		}
		expect(sourceEmitter.light).toBe('point');
		if (sourceEmitter.light !== 'point') return;
		expect(emitter.color).toBe(sourceEmitter.color);
		expect(emitter.intensity).toBeCloseTo(sourceEmitter.intensity, 9);
		expect(emitter.range).toBe(sourceEmitter.range);
		expect(emitter.castShadow).toBe(false);

		// 6. The insert installs the immutable grant the fixture is pinned to.
		const asset = envelope.units.resources.data.resources.find(
			(resource) => resource.kind === 'asset' && resource.id === fixture.id,
		);
		expect(asset?.contentRevision).toMatch(/^sha256-6c189036928e0852/);
		expect(
			envelope.dependencyLock.entries.filter((entry) => entry.subjectId === fixture.id),
		).toEqual([
			expect.objectContaining({
				domain: 'resource:asset',
				contentRevision: asset?.contentRevision,
			}),
		]);
	});

	it('refuses an open overhead with the approved words, then recovers', async () => {
		const harness = await boot({ layout: openFloorLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'overhead');
		const refused = harness.session.begin(armed, pointerAt(3, 3), 'eval-1');
		expect(refused).toEqual({
			kind: 'refused',
			code: 'no-overhead-support',
			message: 'Nothing overhead to hang from here',
		});
		expect(harness.session.refusal()?.message).toBe('Nothing overhead to hang from here');
		expect(harness.session.ghosts()).toHaveLength(0);
		expect(harness.intents).toHaveLength(0);
		expect(harness.scene().entities).toHaveLength(3);

		// The same session recovers on a floor placement.
		harness.escape();
		const support = harness.armFromCluster('cluster-pair', 'support');
		expect(
			harness.session.begin(support, supportPointer(4, 3, harness.sourceContentId()), 'eval-2')
				.kind,
		).toBe('candidate');
		expect((await harness.session.commit()).kind).toBe('committed');
		expect(harness.scene().entities).toHaveLength(6);
	});
});

describe('group-copy placement session — wall origin', () => {
	it('faces the pointer’s wall normal and keeps the stored height', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'wall');
		const begun = harness.session.begin(armed, wallPointer([1.2, 1.6, 5.9], [0, 0, 1]), 'eval-1');
		expect(begun.kind).toBe('candidate');
		const candidate = harness.session.candidate()!;
		expect(candidate.origin).toEqual({ kind: 'wall', position: [1.2, 1.6, 5.9] });
		expect(candidate.yaw).toBeCloseTo(0, 9);
		expect(candidate.anchor).toEqual([1.2, 1.6, 5.9]);
		expect(candidate.mount).toBe('On the wall · 1.60 m · faces out');

		await harness.session.commit();
		const [seat] = installed(harness.scene(), [candidate.entityIds[0]!]);
		expect(seat!.position).toEqual(candidate.members[0]!.position);
		expect(harness.intents[0]!.payload).toMatchObject({
			origin: { kind: 'wall', position: [1.2, 1.6, 5.9] },
		});
	});

	it('refuses a pointer that did not hit a wall', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armFromCluster('cluster-pair', 'wall');
		expect(harness.session.begin(armed, wallPointer([1.2, 1.6, 5.9], null), 'eval-1')).toEqual({
			kind: 'refused',
			code: 'not-a-wall',
			message: 'Point at a wall',
		});
		// A ceiling or floor face is not a wall either.
		expect(
			harness.session.begin(armed, wallPointer([1.2, 1.6, 5.9], [0, 1, 0]), 'eval-2'),
		).toMatchObject({ kind: 'refused', code: 'not-a-wall' });
		expect(harness.intents).toHaveLength(0);
	});

	it('draws the complete refused ghost and names the member that reaches the floor', async () => {
		const harness = await boot({ layout: supportedLayout(), scene: sourceScene() });
		const armed = harness.armTemplate(suspendedTemplate(), 'Suspended', 'wall');
		const outcome = harness.session.begin(armed, wallPointer([2, 0, 2], [0, 0, 1]), 'eval-1');
		expect(outcome).toMatchObject({ kind: 'refused', code: 'no-support' });
		expect(harness.session.refusal()?.message).toBe('Weight would reach the floor here');
		const ghosts = harness.session.ghosts();
		expect(ghosts).toHaveLength(2);
		expect(ghosts.every((ghost) => ghost.treatment === 'refused')).toBe(true);
		expect(harness.intents).toHaveLength(0);
		expect(harness.scene().entities).toHaveLength(3);
	});
});

describe('group-copy placement session — D8a grant admissibility', () => {
	function chairTemplate(): GroupTemplate {
		return {
			name: 'Chair',
			members: [
				{
					kind: 'model',
					name: 'Salon chair',
					assetId: ASSET_ID,
					fallback: 'chair',
					position: [0, 0, 0],
					rotation: [0, 0, 0],
					scale: 1,
				},
				{
					kind: 'primitive',
					primitive: 'box',
					name: 'Block',
					dimensions: { width: 0.4, height: 0.4, depth: 0.4 },
					materialId: 'plaster-warm',
					castShadow: true,
					receiveShadow: true,
					position: [1.2, 0.2, 0],
					rotation: [0, 0, 0],
					scale: 1,
				},
			],
		};
	}

	it('refuses an orphan asset lock in preview and acceptance alike', async () => {
		const shipped = shippedModelResourceEntry(ASSET_ID);
		if (shipped === null) throw new Error('the salon chair has no shipped resource');
		const orphan = { ...shipped.lock, contentRevision: `sha256-${'f'.repeat(64)}` };
		const harness = await boot({
			layout: supportedLayout(),
			scene: sourceScene(),
			chair: true,
			dependencyLock: { formatVersion: 1, entries: [orphan] },
		});
		const chair = await catalogueModelDefinition(ASSET_ID);
		if (chair === null) throw new Error('the salon chair has no admitted definition');
		const template = chairTemplate();
		const armed = harness.armTemplate(template, template.name, 'support');

		const refused = harness.session.begin(
			armed,
			supportPointer(4, 3, harness.sourceContentId()),
			'eval-1',
		);
		expect(refused).toMatchObject({ kind: 'refused', code: 'incompatible-resource' });
		expect(harness.session.refusal()?.message).toBe(
			'This project holds a different copy of Chair.',
		);
		// The composed ghost is still shown, in refusal ink, and nothing is written.
		expect(harness.session.ghosts()).toHaveLength(2);
		expect(harness.session.ghosts().every((ghost) => ghost.treatment === 'refused')).toBe(true);
		expect(harness.intents).toHaveLength(0);

		// The planner's own acceptance of the same copy refuses for the same reason.
		const accepted = await harness.coordinator.accept({
			version: 1,
			kind: 'place-group-copy',
			operationId: 'op-chair-orphan',
			expectedRevision: { projectId: PROJECT_ID, revisionId: harness.revisionId() },
			targets: [],
			capturedInputs: [],
			allocatedIds: [],
			payload: {
				kind: 'place-group-copy',
				template,
				name: 'Chair',
				origin: {
					kind: 'support',
					worldXZ: [4, 3],
					supportChoice: {
						kind: 'elevation',
						elevation: 0,
						generationId: sceneSupportGenerationId(harness.sourceContentId()),
					},
				},
				yaw: 0,
				frame: FRAME,
				frameReference: PROJECT_WORLD,
				entityIds: ['chair-copy', 'block-copy'],
				clusterId: 'cluster-chair-orphan',
				contacts: [chair.contactMinY, -0.2],
			},
		} satisfies AuthoringIntent);
		expect(accepted.kind).toBe('rejected');
		if (accepted.kind === 'rejected') expect(accepted.reason).toBe('incompatible-resource');
		expect(harness.scene().entities).toHaveLength(3);
	});
});

describe('group-copy placement session — fixture mount witness (T2 P8)', () => {
	function ceilingEvidence(
		harness: Harness,
		facts: ArmedFixtureMount,
		point: readonly [number, number, number],
		revisionId = harness.revisionId(),
	) {
		const layout = harness.coordinator.current().source.units.layout.data;
		return ceilingFixtureMountWitness({
			facts,
			snapshot: {
				sourceContentId: harness.sourceContentId(),
				revisionId,
				geometry: compileWallFirstLayoutGeometry(layout).geometry,
			},
			point,
		});
	}

	it('previews, installs, undoes and redoes one qualified fixture placement', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const harness = await boot({ layout: overheadLayout('Soffit'), scene: sourceScene(), fixtureId: fixture.id });
		const armed = harness.armCuratedFixture(fixture);
		const evidence = ceilingEvidence(harness, armed.fixture!, [3, 2.1, 3]);
		if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
		const begun = harness.session.begin(armed, pointerAt(3, 3), 'eval-1', null, evidence);
		expect(begun.kind).toBe('candidate');
		const candidate = harness.session.candidate()!;
		expect(candidate.anchor).toEqual([3, 2.2, 3]);
		expect(candidate.mount).toMatch(/^Hangs from region-underside:region\./);
		expect(candidate.mountWitness).toBe(evidence.witness);

		expect((await harness.session.commit()).kind).toBe('committed');
		expect(harness.intents).toHaveLength(1);
		expect(JSON.stringify(harness.scene())).not.toContain('mountWitness');
		expect(harness.scene().entities).toHaveLength(5);
		expect(harness.selections.at(-1)).toBe(candidate.clusterId);

		// One accepted write, one Undo, and Redo restores the exact copy.
		await harness.coordinator.undo();
		expect(harness.scene().entities.map((entity) => entity.id)).toEqual([
			'seat-src',
			'back-src',
			'lamp-src',
		]);
		expect(harness.scene().clusters).toHaveLength(1);
		await harness.coordinator.redo();
		expect(harness.scene().entities).toHaveLength(5);
		expect(harness.scene().clusters).toHaveLength(2);
	});

	it('previews a stale witness but refuses the commit with no project write', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const harness = await boot({ layout: overheadLayout('Soffit'), scene: sourceScene(), fixtureId: fixture.id });
		const armed = harness.armCuratedFixture(fixture);
		const evidence = ceilingEvidence(harness, armed.fixture!, [3, 2.1, 3], 'revision-0');
		if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
		expect(
			harness.session.begin(armed, pointerAt(3, 3), 'eval-1', null, evidence).kind,
		).toBe('candidate');
		expect(await harness.session.commit()).toMatchObject({
			kind: 'refused',
			code: 'stale-revisions',
		});
		expect(harness.intents).toHaveLength(0);
		expect(harness.scene().entities).toHaveLength(3);
		expect(harness.session.armed()).not.toBeNull();
	});

	it('previews a stale compiled Layout but refuses the commit with no write', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const harness = await boot({ layout: overheadLayout('Soffit'), scene: sourceScene(), fixtureId: fixture.id });
		const armed = harness.armCuratedFixture(fixture);
		const evidence = ceilingEvidence(harness, armed.fixture!, [3, 2.1, 3], 'revision-0');
		if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
		const stale = {
			...evidence,
			witness: {
				...evidence.witness,
				revisions: { ...evidence.witness.revisions, layoutGenerationId: 'stale-layout' },
			},
		};
		expect(harness.session.begin(armed, pointerAt(3, 3), 'eval-1', null, stale).kind).toBe('candidate');
		expect(await harness.session.commit()).toMatchObject({
			kind: 'refused',
			code: 'stale-revisions',
		});
		expect(harness.intents).toHaveLength(0);
		expect(harness.scene().entities).toHaveLength(3);
		expect(harness.session.armed()).not.toBeNull();
	});

	it('keeps a refused canopy over the soffit edge out of the project', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const harness = await boot({ layout: overheadLayout('Soffit'), scene: sourceScene(), fixtureId: fixture.id });
		const armed = harness.armCuratedFixture(fixture);
		const evidence = ceilingEvidence(harness, armed.fixture!, [3.499, 2.1, 3]);
		expect(evidence.kind).toBe('refused');
		expect(
			harness.session.begin(armed, pointerAt(3.499, 3), 'eval-1', null, evidence),
		).toMatchObject({ kind: 'refused', code: 'host-does-not-cover' });
		expect(harness.intents).toHaveLength(0);
		expect(harness.scene().entities).toHaveLength(3);
		expect(harness.session.armed()).not.toBeNull();
	});

	it('refuses a fixture press with no mount evidence before any write', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const harness = await boot({ layout: overheadLayout('Soffit'), scene: sourceScene(), fixtureId: fixture.id });
		const armed = harness.armCuratedFixture(fixture);
		expect(harness.session.begin(armed, pointerAt(3, 3), 'eval-1')).toMatchObject({
			kind: 'refused',
			code: 'mount-unqualified',
		});
		expect(harness.intents).toHaveLength(0);
		expect(harness.session.armed()).not.toBeNull();
	});
});

describe('group-copy placement session — arm store', () => {
	it('keeps one project’s armed copy and clears it on request', () => {
		const armed: ArmedGroupCopy = {
			template: suspendedTemplate(),
			name: 'Suspended',
			origin: 'wall',
		};
		armGroupCopy(PROJECT_ID, armed);
		expect(peekArmedGroupCopy(PROJECT_ID)).toBe(armed);
		expect(peekArmedGroupCopy('another-project')).toBeNull();
		clearArmedGroupCopy(PROJECT_ID);
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
	});
});
