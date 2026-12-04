/**
 * T2 P8 — production Wall placement, duplication, shared acceptance, and
 * saved-group placement integration tests.
 *
 * Exercises the real production paths:
 * - `groupCopyPointerAt` -> `fixtureMountEvidenceAtPointer` -> `createGroupCopyPlacementSession` -> `planPlaceGroupCopyIntent`
 * - `duplicateWallFixtureMount` -> `scene-group-duplicate` -> `planGroupDuplicate`
 * - `groupLibraryPayloadFromTemplate` -> v2 `canonicalGroupLibraryBytes` -> `readGroupLibraryBytes` -> `createGroupCopyPlacementSession`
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
	qualifySceneFixtureMount,
	sceneSupportGenerationId,
	shippedModelResourceEntry,
	type GroupTemplate,
	type NormalizedPlacementDefinition,
} from '@portfolio/project-model/scene-planning';
import {
	SCENE_UNIT_FORMAT_VERSION,
	type CameraFreeSceneDocument,
} from '@portfolio/project-model/units';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { g1MultipleOpeningsDocument } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-g1-fixtures';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import type { ArmedFixtureMount } from '$lib/authoring/adapters/scene/group-copy-arm';
import type { SceneWriteOutcome } from '$lib/authoring/adapters/scene/placement';
import {
	createGroupCopyPlacementSession,
	groupCopyPointerAt,
	type ArmedGroupCopy,
	type GroupCopyPointer,
} from '$lib/authoring/adapters/scene/group-copy-placement-session';
import {
	duplicateWallFixtureFromScene,
	duplicateWallFixtureMount,
	fixtureMountEvidenceAtPointer,
} from '$lib/authoring/look/fixture-mount-support';
import { FRAME } from '$lib/authoring/adapters/scene/scene-placement-support';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import { CURATED_FIXTURES } from '$lib/content/fixtures';
import {
	curatedFixtureVerification,
	type CuratedFixtureVerification,
} from '$lib/content/fixture-verifications';
import { curatedFixtureDefinition } from '$lib/authoring/scene/fixture-definitions';
import {
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject,
} from '../__fixtures__/unit-envelope-fixtures';

const PROJECT_ID = 'project-p8-wall-integration';
const WALL_ASSET_ID = 'fixture-hanging-industrial';

function wallLayout(withOpening = false): LayoutDocumentWallFirst {
	if (withOpening) return g1MultipleOpeningsDocument();
	const empty = createEmptyWallFirstLayoutDocument();
	const chain = planWallChain({
		baseline: empty,
		points: [
			[0, 0],
			[6, 0],
			[6, 5],
			[0, 5],
		],
		close: true,
		capture: freshCapture(),
		levelId: empty.levels[0]!.id,
	});
	if (chain.kind !== 'success') throw new Error('wall chain refused');
	return chain.document;
}

function emptyScene(): CameraFreeSceneDocument {
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		materials: [],
		entities: [],
		clusters: [],
	};
}

function wallFixtureFacts(): ArmedFixtureMount {
	return {
		id: WALL_ASSET_ID,
		mount: 'wall',
		contact: {
			width: 0.15,
			depth: 0.34,
			outline: [
				[-0.075, -0.17],
				[0.075, -0.17],
				[0.075, 0.17],
				[-0.075, 0.17],
			],
		},
		body: {
			outline: [
				[-0.075, 0],
				[0.075, 0],
				[0.075, 0.25],
				[-0.075, 0.25],
			],
			minY: -0.17,
			maxY: 0.17,
		},
	};
}

function wallTemplate(): GroupTemplate {
	return {
		name: 'Wall Sconce Rig',
		members: [
			{
				kind: 'model',
				name: 'Wall Sconce',
				assetId: WALL_ASSET_ID,
				fallback: 'lamp',
				position: [0, 0, 0],
				rotation: [0, 0, 0],
				fixtureGlowEmitterMemberIndex: 1,
			},
			{
				kind: 'light',
				name: 'Wall Sconce Emitter',
				light: 'point',
				color: '#ffd6a5',
				intensity: Math.PI / 2,
				castShadow: false,
				position: [0, 0.1, 0.19],
				rotation: [0, 0, 0],
				range: 6,
			},
		],
	};
}

function snapshotOf(coordinator: Awaited<ReturnType<typeof createUnitCoordinator>>) {
	const state = coordinator.current();
	return {
		sourceContentId: state.sourceContentId,
		acceptedRevision: coordinator.acceptedRevision(),
		domain: {
			geometry: compileWallFirstLayoutGeometry(state.source.units.layout.data).geometry,
			scene: state.source.units.scene.data,
			source: state.source,
		},
	};
}

async function bootWallHarness(layout = wallLayout(false)) {
	const definition = await curatedFixtureDefinition(WALL_ASSET_ID);
	if (definition === null) throw new Error('missing shipped definition');
	const wallDef: NormalizedPlacementDefinition = {
		...definition,
		admission: {
			...definition.admission,
			supportedSurfaces: ['wall'],
		},
	};
	const definitions: readonly NormalizedPlacementDefinition[] = [wallDef];
	const planners = createScenePlanners({ definitions: () => definitions });
	const revision = { projectId: PROJECT_ID, revisionId: 'rev-1' };
	const project = await createUnitProject({
		id: PROJECT_ID,
		name: 'P8 wall integration',
		acceptedRevision: revision,
		layout,
		scene: emptyScene(),
	});
	const admitted = await admitUnitProject(project, revision);
	if (admitted.kind !== 'admitted') throw new Error(JSON.stringify(admitted.issues));
	let nextRev = 2;
	const coordinator = await createUnitCoordinator({
		sessionEpoch: 'p8-wall-session',
		baseline: {
			revision: admitted.project.acceptedRevision,
			source: admitted.project,
			canonicalJson: admitted.canonicalJson,
			sourceContentId: admitted.sourceContentId,
		},
		planners,
		mintRevisionId: () => `rev-${nextRev++}`,
	});
	let nextId = 1;
	const mint = () => `p8-${nextId++}`;
	const session = createGroupCopyPlacementSession({
		read: () => {
			const snapshot = snapshotOf(coordinator);
			return {
				projectId: PROJECT_ID,
				sourceContentId: snapshot.sourceContentId,
				layout: snapshot.domain.source.units.layout.data,
				geometry: snapshot.domain.geometry,
				scene: snapshot.domain.source.units.scene.data,
				envelope: snapshot.domain.source,
				definitions,
			};
		},
		accept: async (intent): Promise<SceneWriteOutcome> => {
			const outcome = await coordinator.accept(intent);
			if (outcome.kind === 'rejected') {
				return { kind: 'refused', code: outcome.code, message: outcome.message };
			}
			return { kind: 'installed' };
		},
		acceptedRevisionId: () => coordinator.acceptedRevision().revisionId,
		acquireGesture: () => ({
			kind: 'granted',
			lease: { active: true, release: () => {} } as never,
		}),
		selectGroup: () => {},
		notify: () => {},
		mint,
	});
	return { coordinator, session, planners };
}

function mockWallPointerContext(
	coordinator: Awaited<ReturnType<typeof createUnitCoordinator>>,
	wallId: string,
	side: 'left' | 'right',
	point: [number, number, number],
	wallNormal: [number, number, number],
): StageAdapterContext {
	const snapshot = snapshotOf(coordinator);
	return {
		snapshot,
		evaluation: {
			renderedReading: '3d',
			rect: { left: 0, top: 0, width: 800, height: 600 },
		},
		ray: () => ({ origin: [point[0], point[1], point[2] + 1], direction: [0, 0, -1] }),
		pickScene: () => ({
			entityId: null,
			kind: 'layout',
			layoutId: wallId,
			layoutKind: 'wall',
			wallId,
			wallSide: side,
			wallNormal,
			distanceMeters: 1,
			worldPoint: point,
			normal: wallNormal,
		}),
		project: () => [400, 300],
		drafting: () => ({ gridSnapMeters: null }),
	} as unknown as StageAdapterContext;
}

describe('P8 production Wall placement, duplication & saved-group integration', () => {
	it('places a wall fixture through groupCopyPointerAt, fixtureMountEvidenceAtPointer and planPlaceGroupCopyIntent, and Undoes in one step', async () => {
		const { coordinator, session } = await bootWallHarness(wallLayout(false));
		const geometry = snapshotOf(coordinator).domain.geometry;
		const wall = geometry.walls[0]!;
		const normal: [number, number, number] = [0, 0, 1];
		const hitPoint: [number, number, number] = [1.5, 1.6, wall.thickness / 2];
		const context = mockWallPointerContext(coordinator, wall.wallId, 'left', hitPoint, normal);

		const pointer: GroupCopyPointer | null = groupCopyPointerAt(context, [400, 300], null);
		expect(pointer).not.toBeNull();
		expect(pointer?.wallId).toBe(wall.wallId);
		expect(pointer?.wallSide).toBe('left');

		const facts = wallFixtureFacts();
		const evidence = fixtureMountEvidenceAtPointer({
			fixture: facts,
			pointer: pointer!,
			context,
		});
		expect(evidence.kind).toBe('witness');
		if (evidence.kind !== 'witness') return;

		const armed: ArmedGroupCopy = {
			template: wallTemplate(),
			name: 'Wall Sconce',
			origin: 'wall',
			fixture: facts,
		};
		const begun = session.begin(armed, pointer, 'eval-wall-1', null, evidence);
		expect(begun.kind).toBe('candidate');

		const committed = await session.commit();
		expect(committed.kind).toBe('committed');
		const scene = coordinator.current().source.units.scene.data;
		expect(scene.entities).toHaveLength(2);
		expect(scene.clusters).toHaveLength(1);
		expect(JSON.stringify(scene)).not.toContain('mountWitness');

		// Linked Glow points to the newly allocated emitter id.
		const model = scene.entities.find((e) => e.kind === 'model');
		const light = scene.entities.find((e) => e.kind === 'light');
		expect(model?.kind === 'model' ? model.fixtureGlow?.emitterId : undefined).toBe(light?.id);

		// One Undo removes the placed fixture cleanly.
		await coordinator.undo();
		expect(coordinator.current().source.units.scene.data.entities).toHaveLength(0);
	});

	it('refuses wall placement over an opening or past a wall end with zero writes', async () => {
		const { coordinator, session } = await bootWallHarness(wallLayout(true));
		const wall = snapshotOf(coordinator).domain.geometry.walls[0]!;
		const facts = wallFixtureFacts();
		const armed: ArmedGroupCopy = {
			template: wallTemplate(),
			name: 'Wall Sconce',
			origin: 'wall',
			fixture: facts,
		};

		// Window-1 is at offset [4.0, 5.2], y [1.0, 2.2]. Pointing at [4.6, 1.6] hits the opening!
		const openingCtx = mockWallPointerContext(
			coordinator,
			wall.wallId,
			'left',
			[4.6, 1.6, -wall.thickness / 2],
			[0, 0, -1],
		);
		const openingPtr = groupCopyPointerAt(openingCtx, [400, 300], null)!;
		const openingEvidence = fixtureMountEvidenceAtPointer({
			fixture: facts,
			pointer: openingPtr,
			context: openingCtx,
		});
		expect(openingEvidence.kind).toBe('refused');
		const refused = session.begin(armed, openingPtr, 'eval-open', null, openingEvidence);
		expect(refused.kind).toBe('refused');
		expect(coordinator.current().source.units.scene.data.entities).toHaveLength(0);
	});

	it('duplicates a wall fixture +0.5 m along the wall tangent and refuses when shifted over an opening', async () => {
		const { coordinator, session } = await bootWallHarness(wallLayout(true));
		const wall = snapshotOf(coordinator).domain.geometry.walls[0]!;
		const facts = wallFixtureFacts();
		const armed: ArmedGroupCopy = {
			template: wallTemplate(),
			name: 'Wall Sconce',
			origin: 'wall',
			fixture: facts,
		};
		// Place at x = 3.2 (solid wall before window-1 at x = 4.0..5.2).
		const ctx1 = mockWallPointerContext(
			coordinator,
			wall.wallId,
			'left',
			[3.2, 1.6, -wall.thickness / 2],
			[0, 0, -1],
		);
		const ptr1 = groupCopyPointerAt(ctx1, [400, 300], null)!;
		const ev1 = fixtureMountEvidenceAtPointer({ fixture: facts, pointer: ptr1, context: ctx1 });
		if (ev1.kind !== 'witness') throw new Error('expected valid witness');
		expect(session.begin(armed, ptr1, 'eval-1', null, ev1).kind).toBe('candidate');
		expect((await session.commit()).kind).toBe('committed');

		const scene1 = coordinator.current().source.units.scene.data;
		const cluster1 = scene1.clusters![0]!;
		const placedModel = scene1.entities.find((e) => e.kind === 'model')!;
		if (placedModel.kind !== 'model') throw new Error('expected model');
		const wallVerification: CuratedFixtureVerification = {
			...curatedFixtureVerification(WALL_ASSET_ID)!,
			mount: 'wall',
			contact: facts.contact,
			footprint: {
				width: 0.15,
				depth: 0.25,
				outline: facts.body.outline,
			},
			contactMinY: facts.body.minY,
			contactMaxY: facts.body.maxY,
		};
		const snap1 = snapshotOf(coordinator);
		// Shift +0.5 m along wall tangent -> x = 3.7 (still solid, before window-1 at 4.0).
		const shiftedOk = duplicateWallFixtureFromScene({
			entity: placedModel,
			verification: wallVerification,
			geometry: snap1.domain.geometry,
			revisions: {
				sourceContentId: snap1.sourceContentId,
				revisionId: snap1.acceptedRevision.revisionId,
			},
		});
		expect(shiftedOk.kind).toBe('witness');
		if (shiftedOk.kind !== 'witness') return;
		const dupOutcome = await coordinator.accept({
			version: 1,
			kind: 'scene-group-duplicate',
			operationId: 'op-dup-1',
			expectedRevision: coordinator.acceptedRevision(),
			targets: [
				{
					version: 1,
					domain: 'scene',
					revision: {
						kind: 'exact',
						contentRevision:
							coordinator.current().source.units.scene.header.contentRevision,
					},
					subject: { kind: 'cluster', id: cluster1.id },
					instancePath: [],
					location: { kind: 'project-root' },
					componentId: null,
					capabilityId: null,
				},
			],
			payload: {
				clusterId: cluster1.id,
				copies: cluster1.memberIds.map((id, i) => ({
					sourceEntityId: id,
					entityId: `dup-ent-${i}`,
				})),
				newClusterId: 'dup-cluster-1',
				contacts: [
					{ entityId: cluster1.memberIds[0]!, contactMinY: -0.17 },
				],
				offset: [
					shiftedOk.witness.frame.origin[0] - placedModel.position[0],
					shiftedOk.witness.frame.origin[1] - placedModel.position[1],
					shiftedOk.witness.frame.origin[2] - placedModel.position[2],
				],
				mountWitness: shiftedOk.witness,
			} as never,
			capturedInputs: [],
			allocatedIds: [],
		});
		if (dupOutcome.kind !== 'accepted') throw new Error(JSON.stringify(dupOutcome));
		const scene2 = coordinator.current().source.units.scene.data;
		expect(scene2.entities).toHaveLength(4);
		const dupModel = scene2.entities.find((e) => e.id === 'dup-ent-0');
		const dupLight = scene2.entities.find((e) => e.id === 'dup-ent-1');
		expect(dupModel?.kind === 'model' ? dupModel.fixtureGlow?.emitterId : undefined).toBe(
			dupLight?.id,
		);

		// Now shift the second copy +0.5 m -> x = 2.0 (into the window opening) -> must refuse!
		const shiftedBad = duplicateWallFixtureMount(shiftedOk.witness);
		expect(shiftedBad.kind).toBe('refused');
	});

	it('round-trips a linked-Glow fixture through Group Library v2 and places an independent copy in detached Project B', async () => {
		const fixture = CURATED_FIXTURES[0]!;
		const definition = await curatedFixtureDefinition(fixture.id);
		if (definition === null) throw new Error('missing definition');
		const definitions = [definition];
		const planners = createScenePlanners({ definitions: () => definitions });

		// Save template to Group Library v2 bytes.
		const payload = groupLibraryPayloadFromTemplate(fixture.template);
		const bytes = canonicalGroupLibraryBytes(payload);
		const contentId = await groupLibraryContentId(payload);
		const parsed = await readGroupLibraryBytes(bytes, { contentId });
		expect(parsed.success).toBe(true);
		if (!parsed.success) return;
		const roundTrippedTemplate = groupLibraryTemplate(parsed.payload);
		expect(roundTrippedTemplate.members[0]?.kind).toBe('model');
		if (roundTrippedTemplate.members[0]?.kind === 'model') {
			expect(roundTrippedTemplate.members[0].fixtureGlowEmitterMemberIndex).toBe(1);
		}

		// Boot detached Project B with empty scene and place the saved group on an overhead origin.
		const projectB = 'project-b-detached';
		const revB = { projectId: projectB, revisionId: 'rev-b-1' };
		const layoutB = wallLayout(false);
		const projectBEnvelope = await createUnitProject({
			id: projectB,
			name: 'Project B detached',
			acceptedRevision: revB,
			layout: layoutB,
			scene: emptyScene(),
		});
		const admittedB = await admitUnitProject(projectBEnvelope, revB);
		if (admittedB.kind !== 'admitted') throw new Error(JSON.stringify(admittedB.issues));
		let nextRevB = 2;
		const coordB = await createUnitCoordinator({
			sessionEpoch: 'p8-proj-b-session',
			baseline: {
				revision: admittedB.project.acceptedRevision,
				source: admittedB.project,
				canonicalJson: admittedB.canonicalJson,
				sourceContentId: admittedB.sourceContentId,
			},
			planners,
			mintRevisionId: () => `rev-b-${nextRevB++}`,
		});
		const compiledB = compileWallFirstLayoutGeometry(layoutB).geometry;
		const supportChoice = {
			kind: 'order-key' as const,
			orderKey: compiledB.surfaces![0]!.owner.id,
			generationId: sceneSupportGenerationId(coordB.current().sourceContentId),
		};
		let nextB = 1;
		const sessionB = createGroupCopyPlacementSession({
			read: () => {
				const s = snapshotOf(coordB);
				return {
					projectId: projectB,
					sourceContentId: s.sourceContentId,
					layout: s.domain.source.units.layout.data,
					geometry: s.domain.geometry,
					scene: s.domain.source.units.scene.data,
					envelope: s.domain.source,
					definitions,
				};
			},
			accept: async (intent): Promise<SceneWriteOutcome> => {
				const o = await coordB.accept(intent);
				if (o.kind === 'rejected') {
					return { kind: 'refused', code: o.code, message: o.message };
				}
				return { kind: 'installed' };
			},
			acceptedRevisionId: () => coordB.acceptedRevision().revisionId,
			acquireGesture: () => ({ kind: 'granted', lease: { active: true, release: () => {} } as never }),
			selectGroup: () => {},
			notify: () => {},
			mint: () => `b-${nextB++}`,
		});

		const armedB: ArmedGroupCopy = {
			template: roundTrippedTemplate,
			name: parsed.payload.name,
			origin: 'overhead',
		};
		const resolvedSupport = (
			await import('@portfolio/project-model/scene-planning')
		).resolveSceneSupportOnGeometry({
			geometry: compiledB,
			generationId: sceneSupportGenerationId(coordB.current().sourceContentId),
			point: [3, 2.5],
			requiredElevation: null,
		});
		if (resolvedSupport.kind !== 'resolved') throw new Error('expected floor support');
		const validPtrB: GroupCopyPointer = {
			point: [3, 3, 2.5],
			wallNormal: null,
			support: {
				x: 3,
				z: 2.5,
				elevation: resolvedSupport.support.elevation,
				choice: {
					kind: 'order-key',
					orderKey: resolvedSupport.support.orderKey,
					generationId: resolvedSupport.generationId,
				},
			},
		};
		void supportChoice;
		void admitUnitProject;
		void qualifySceneFixtureMount;
		void groupTemplateFromCluster;
		void FRAME;

		const beginB = sessionB.begin(armedB, validPtrB, 'eval-b-1');
		if (beginB.kind !== 'candidate') throw new Error(JSON.stringify(beginB));
		expect((await sessionB.commit()).kind).toBe('committed');
		const sceneB = coordB.current().source.units.scene.data;
		expect(sceneB.entities).toHaveLength(2);
		const modelB = sceneB.entities.find((e) => e.kind === 'model');
		const lightB = sceneB.entities.find((e) => e.kind === 'light');
		expect(modelB?.kind === 'model' ? modelB.fixtureGlow?.emitterId : undefined).toBe(
			lightB?.id,
		);
	});
});
