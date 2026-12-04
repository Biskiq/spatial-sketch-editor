/**
 * ML5 exit: Level operations through the one F.4 acceptance port.
 *
 * - A datum edit with carry is one compound candidate: its preview is the
 *   commit, and one Undo restores both the Layout and Scene units.
 * - Add a floor above copies Finish lineage into the Scene in the same entry.
 * - Gate refusals install nothing.
 *
 * Multilevel stays behind the production capability gate until ML8, so these
 * tests admit through a test adapter that runs the Layout document gate in
 * place of the single-Level payload check and every other unit through its
 * production payload reader. Everything else is the production profile,
 * registry and coordinator.
 */
import { describe, expect, it } from 'vitest';
import { compileLayoutDocumentFreshly } from '@portfolio/layout-core/geometry';
import { planAddFloorAbove, validateLayoutDocument } from '@portfolio/layout-core/level';
import { layoutIdCaptureInput, type LayoutIdCapture } from '@portfolio/layout-core/plan';
import type { LayoutDocument } from '@portfolio/layout-core/wall';
import type { AcceptanceSourceAdapter, AuthoringIntent } from '@portfolio/project-model/f4';
import type { SceneEntity } from '@portfolio/project-model/scene';
import {
	canonicalUnitJson,
	computeEnvelopeSourceContentId,
	normalizeUnitEnvelope,
	replaceUnitData,
	serializeValidatedProjectEnvelope,
	UNIT_DOMAINS,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	validateUnitPayload,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { createUnitAcceptanceProfile } from '@portfolio/project-model/units/planning';

import { createAcceptanceCoordinator } from '$lib/authoring/f4/acceptance-coordinator';
import {
	createLevelPlanners,
	LAYOUT_LEVEL_ELEVATION_KIND,
	LAYOUT_LEVEL_REMOVE_KIND,
	LAYOUT_ROOM_FLOOR_ABOVE_KIND,
	levelElevationHistoryLabel,
} from '$lib/authoring/adapters/layout/level-planners';
import { layoutSubjectReference } from '$lib/authoring/adapters/layout/precision';
import {
	levelAttentionRoots,
	levelCarryDisclosure,
	levelEntityNames,
	levelRestingCount,
	previewLevelDatum,
} from '$lib/authoring/adapters/layout/level-card';
import { architecturalMovementHost } from '$lib/authoring/movement-carry-host';
import { layoutLevelActions } from '$lib/authoring/adapters/layout/level-actions';
import { workHereActions } from '$lib/authoring/adapters/layout/work-here-action';
import { levelDatumProposalFor } from '$lib/authoring/adapters/layout/level-datum-proposal';
import { acceptFloorAbove, planFloorAbove } from '$lib/authoring/adapters/layout/floor-above-accept';
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
import { attachUnitStageSource } from '$lib/authoring/stage/unit-stage-source';
import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { storey } from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

/**
 * The production adapter with only the Layout capability gate bypassed: the
 * Layout document gate admits several Levels, and every other unit (Scene
 * included) is read by its production payload reader.
 */
function multilevelAdapter(
	base: AcceptanceSourceAdapter<ProjectEnvelope>,
): AcceptanceSourceAdapter<ProjectEnvelope> {
	return {
		...base,
		async admit(candidate) {
			const envelope = structuredClone(candidate) as ProjectEnvelope;
			const gate = validateLayoutDocument(envelope.units.layout.data);
			if (!gate.success) {
				return {
					kind: 'rejected',
					code: 'invalid-envelope',
					message: gate.issues[0]!.message,
					issues: [],
				};
			}
			for (const domain of UNIT_DOMAINS) {
				if (domain === 'layout') continue;
				const read = validateUnitPayload(domain, envelope.units[domain].data);
				if (!read.success) {
					return {
						kind: 'rejected',
						code: 'invalid-envelope',
						message: `${domain}: ${read.issues[0]!.message}`,
						issues: [],
					};
				}
			}
			const normalized = await normalizeUnitEnvelope(envelope);
			return {
				kind: 'admitted',
				source: normalized,
				canonicalJson: serializeValidatedProjectEnvelope(normalized),
				sourceContentId: await computeEnvelopeSourceContentId(normalized),
				blockingIssues: [],
			};
		},
	};
}

function bench(id: string, [x, base, z]: readonly number[]): SceneEntity {
	return {
		id,
		name: id,
		kind: 'primitive',
		primitive: 'box',
		dimensions: { width: 1, height: 0.5, depth: 0.4 },
		position: [x!, base! + 0.25, z!],
		rotation: [0, 0, 0],
		materialId: 'plaster-warm',
		castShadow: true,
		receiveShadow: true,
	} as unknown as SceneEntity;
}

async function boot(
	layout: LayoutDocument,
	entities: SceneEntity[] = [],
	surfaceFinishes: readonly unknown[] = [],
) {
	// The fixture builder admits through the capability gate, so the Levels and
	// the Scene content enter by unit replacement, exactly as a candidate would.
	const project = await createUnitProject({ id: 'ml5-project', name: 'ML5' });
	const withLayout = replaceUnitData(project, 'layout', layout as never);
	const scene = withLayout.units.scene.data;
	const source = await normalizeUnitEnvelope(
		replaceUnitData(withLayout, 'scene', {
			...scene,
			entities: [...scene.entities, ...entities],
			...(surfaceFinishes.length > 0 ? { surfaceFinishes: surfaceFinishes as never } : {}),
		}),
	);
	const profile = createUnitAcceptanceProfile({
		compound: true,
		sessionEpoch: 'session-ml5',
	});
	const coordinator = createAcceptanceCoordinator<ProjectEnvelope>({
		adapter: multilevelAdapter(profile.adapter),
		sessionEpoch: 'session-ml5',
		baseline: {
			revision: source.acceptedRevision,
			source,
			canonicalJson: serializeValidatedProjectEnvelope(source),
			sourceContentId: await computeEnvelopeSourceContentId(source),
		},
		mintRevisionId: (ordinal) => `revision-${ordinal + 1}`,
		preparation: { registry: profile.registry, prepare: profile.prepare },
	});
	// The production host: the Card's preview and the commit read the same one.
	for (const planner of createLevelPlanners({ carryHost: architecturalMovementHost })) {
		expect(coordinator.register(planner).kind).toBe('registered');
	}
	const now = () => coordinator.acceptedSnapshot().domain.source;
	const intent = (
		kind: string,
		target: { kind: 'level' | 'room'; id: string; levelId: string },
		payload: AuthoringIntent['payload'],
		capture?: LayoutIdCapture,
	): AuthoringIntent => ({
		version: 1,
		kind,
		operationId: `op-${kind}-${coordinator.history().depth}`,
		expectedRevision: coordinator.acceptedRevision(),
		targets: [
			layoutSubjectReference({
				...target,
				contentRevision: now().units.layout.header.contentRevision,
			}),
		],
		payload,
		capturedInputs: capture ? [layoutIdCaptureInput(capture)] : [],
		allocatedIds: [],
	});
	const preview = (built: AuthoringIntent) => {
		const prepared = profile.prepare(coordinator.acceptedSnapshot(), built, built.capturedInputs);
		if (prepared.kind !== 'prepared') throw new Error(JSON.stringify(prepared));
		return prepared.candidate;
	};
	return { coordinator, now, intent, preview };
}

function twoStoreys() {
	const ground = storey('ground', 0, 3);
	const raised = planAddFloorAbove(
		ground,
		compileLayoutDocumentFreshly(ground).geometry,
		{ roomId: ground.rooms[0]!.id },
		captureFor('ml5-editor-floor'),
	);
	if (raised.kind !== 'planned') throw new Error(raised.message);
	return {
		document: raised.document,
		galleryId: raised.levelId,
		groundRoomId: ground.rooms[0]!.id,
	};
}

const units = (source: ProjectEnvelope) => ({
	layout: canonicalUnitJson(source.units.layout.data),
	scene: canonicalUnitJson(source.units.scene.data),
});

describe('ML5 · Level planners through F.4', () => {
	it('moves a Level and carries what rests on it in one entry; preview equals commit; one Undo restores both units', async () => {
		const { document, galleryId } = twoStoreys();
		const s = await boot(document, [
			bench('gallery-bench', [2, 3.25, 1]),
			bench('ground-bench', [2, 0, 1]),
		]);
		const before = units(s.now());
		const depth = s.coordinator.history().depth;
		const built = s.intent(
			LAYOUT_LEVEL_ELEVATION_KIND,
			{ kind: 'level', id: galleryId, levelId: galleryId },
			{ levelId: galleryId, elevation: 3.5, carry: true },
		);
		const candidate = s.preview(built);
		expect(candidate.changes.map(({ kind }) => kind)).toEqual([
			LAYOUT_LEVEL_ELEVATION_KIND,
			`${LAYOUT_LEVEL_ELEVATION_KIND}.carry`,
		]);
		expect(levelElevationHistoryLabel(candidate.changes[1]!.subjectIds.length)).toBe(
			'Move level and what rests on it',
		);

		const outcome = await s.coordinator.accept(built);
		expect(outcome.kind).toBe('accepted');
		expect(s.coordinator.history().depth).toBe(depth + 1);
		expect(units(s.now())).toEqual(units(candidate.source));
		const after = new Map(
			s.now().units.scene.data.entities.map((entity) => [entity.id, entity.position]),
		);
		expect(after.get('gallery-bench')).toEqual([2, 3.75, 1]);
		expect(after.get('ground-bench')).toEqual([2, 0.25, 1]);
		expect(s.now().units.layout.data.levels.find(({ id }) => id === galleryId)!.elevation).toBe(
			3.5,
		);

		expect((await s.coordinator.undo()).kind).toBe('restored');
		expect(units(s.now())).toEqual(before);
		expect((await s.coordinator.redo()).kind).toBe('restored');
		expect(units(s.now())).toEqual(units(candidate.source));
	});

	it("the Card's disclosure is the committed carry: same roots, same count, same host", async () => {
		const { document, galleryId } = twoStoreys();
		const s = await boot(document, [
			bench('gallery-bench', [2, 3.25, 1]),
			bench('gallery-bench-2', [6, 3.25, 2]),
			bench('ground-bench', [2, 0, 1]),
		]);
		const envelope = s.now();
		const geometry = compileLayoutDocumentFreshly(envelope.units.layout.data).geometry;
		const preview = previewLevelDatum({
			envelope,
			document: envelope.units.layout.data,
			geometry,
			levelId: galleryId,
			elevation: 3.5,
		});
		if (preview.kind !== 'planned') throw new Error('expected a planned preview');
		expect(preview.delta).toBeCloseTo(0.25, 9);
		expect([...preview.movement.carried].sort()).toEqual(['gallery-bench', 'gallery-bench-2']);
		const disclosure = levelCarryDisclosure(
			preview.movement,
			levelEntityNames(envelope.units.scene.data),
			() => 'a surface',
			() => 'a room',
		);
		expect(disclosure.line).toContain('2');
		// Delete's "N things resting on it" reads the same qualifier.
		expect(levelRestingCount({ envelope, geometry, levelId: galleryId })).toBe(2);

		const built = s.intent(
			LAYOUT_LEVEL_ELEVATION_KIND,
			{ kind: 'level', id: galleryId, levelId: galleryId },
			{ levelId: galleryId, elevation: 3.5, carry: true },
		);
		const candidate = s.preview(built);
		expect([...candidate.changes[1]!.subjectIds].sort()).toEqual([
			...[...preview.movement.carried].sort(),
		]);
		// The preview's moved Scene is the commit's Scene.
		const previewed = new Map(preview.movement.entities.map((entity) => [entity.id, entity]));
		for (const entity of candidate.source.units.scene.data.entities) {
			if (previewed.has(entity.id)) expect(entity.position).toEqual(previewed.get(entity.id)!.position);
		}
		expect(preview.document.levels).toEqual(candidate.source.units.layout.data.levels);

		// Carry off: the line says the architecture moves alone.
		const off = levelCarryDisclosure(
			preview.movement,
			levelEntityNames(envelope.units.scene.data),
			() => 'a surface',
			() => 'a room',
			false,
		);
		// The disclosure is the movement carry off actually proposes: nothing
		// moves, so both benches are left behind their floor and need attention.
		expect(off.line).toBe('Moves only the architecture · 2 things stay where they are · 2 need attention');
		expect(off.warnings.slice(0, 2)).toEqual([
			'gallery-bench · Left behind as its floor moves',
			'gallery-bench-2 · Left behind as its floor moves',
		]);
		expect(levelAttentionRoots(preview.movement, false)).toEqual(['gallery-bench', 'gallery-bench-2']);
		expect(levelAttentionRoots(preview.movement, true)).toEqual([]);
	});

	it("Delete names the Level's slab as the Card does, and the things that stay", async () => {
		const { document, galleryId } = twoStoreys();
		const s = await boot(document, [
			bench('gallery-bench', [2, 3.25, 1]),
			bench('gallery-bench-2', [6, 3.25, 2]),
		]);
		const envelope = s.now();
		const geometry = compileLayoutDocumentFreshly(envelope.units.layout.data).geometry;
		const snapshot = attachUnitStageSource(
			{
				sourceKind: UNIT_SOURCE_KIND,
				sourceVersion: UNIT_SOURCE_VERSION,
				domain: { geometry },
			} as unknown as StageReadSnapshot,
			envelope,
		);
		const services = { stage: { snapshot: () => snapshot } } as unknown as StageAdapterServices;
		const remove = layoutLevelActions(services, galleryId).find(
			({ id }) => id === 'layout-level-delete',
		);
		expect(remove?.detail).toMatch(
			/^Deletes Level 1 and its 1 space, 4 walls, 1 slab\. 2 things resting on it stay where they are\.$/,
		);
	});

	it('Add a floor above navigates to the Level and selects the Room the installed operation used, a reused Level included', async () => {
		const ground = storey('ground', 0, 3);
		const upper = { ...ground.levels[0]!, id: 'upper', name: 'Upper', elevation: 3.25 };
		const document = { ...ground, levels: [...ground.levels, upper] } as LayoutDocument;
		const s = await boot(document);
		const snapshotOf = () => {
			const envelope = s.now();
			return attachUnitStageSource(
				{
					sourceKind: UNIT_SOURCE_KIND,
					sourceVersion: UNIT_SOURCE_VERSION,
					acceptedRevision: s.coordinator.acceptedRevision(),
					compileGeneration: `g${s.coordinator.history().depth}`,
					domain: {
						geometry: compileLayoutDocumentFreshly(envelope.units.layout.data).geometry,
						layoutLevelId: 'ground',
					},
				} as unknown as StageReadSnapshot,
				envelope,
			);
		};
		const navigated: string[] = [];
		const selected: string[] = [];
		const services = {
			stage: {
				snapshot: snapshotOf,
				notifySurfaceChange: () => undefined,
				select: (selection: { sourceId: string; sourceKind: string }) =>
					selected.push(`${selection.sourceKind}:${selection.sourceId}`),
			},
			levels: { navigate: (levelId: string) => navigated.push(levelId) },
			authoring: {
				acceptedRevision: () => s.coordinator.acceptedRevision(),
				accept: async (built: AuthoringIntent) => {
					const candidate = s.preview(built);
					const result = await s.coordinator.accept(built);
					return result.kind === 'rejected'
						? { kind: 'refused', message: result.message }
						: { kind: 'installed', changes: candidate.changes };
				},
			},
		} as unknown as StageAdapterServices;
		const roomId = ground.rooms[0]!.id;
		const capture = mintLayoutIdCapture();
		const disclosed = planFloorAbove(services, { roomId }, capture);
		if (disclosed.kind !== 'planned') throw new Error(disclosed.message);
		expect(disclosed.floorAbove?.levelCreated).toBe(false);
		const outcome = await acceptFloorAbove(services, { roomId }, capture);
		expect(outcome).toEqual({ kind: 'accepted' });
		// The previewed identities are the installed ones: the reused Level and its new Room.
		expect(navigated).toEqual(['upper']);
		expect(selected).toEqual([`room-floor:${disclosed.floorAbove!.roomId}`]);
		expect(s.now().units.layout.data.rooms.map(({ id }) => id)).toContain(disclosed.floorAbove!.roomId);
		expect(s.now().units.layout.data.levels.map(({ id }) => id).sort()).toEqual(['ground', 'upper']);
	});

	it('leaves content where it is when carry is off, and refuses a gate failure without installing', async () => {
		const { document, galleryId } = twoStoreys();
		const s = await boot(document, [bench('gallery-bench', [2, 3.25, 1])]);
		const off = s.preview(
			s.intent(
				LAYOUT_LEVEL_ELEVATION_KIND,
				{ kind: 'level', id: galleryId, levelId: galleryId },
				{ levelId: galleryId, elevation: 3.5, carry: false },
			),
		);
		expect(off.changes.map(({ kind }) => kind)).toEqual([LAYOUT_LEVEL_ELEVATION_KIND]);
		expect(units(off.source).scene).toBe(units(s.now()).scene);

		const revision = s.coordinator.acceptedRevision();
		const refused = await s.coordinator.accept(
			s.intent(
				LAYOUT_LEVEL_ELEVATION_KIND,
				{ kind: 'level', id: galleryId, levelId: galleryId },
				{ levelId: galleryId, elevation: -1, carry: true },
			),
		);
		expect(refused).toMatchObject({ kind: 'rejected' });
		expect(JSON.stringify(refused)).toContain('Level 1 must stay above ground (0.00 m)');
		expect(s.coordinator.acceptedRevision()).toEqual(revision);
	});

	it('refuses the whole compound movement when the carried Scene fails Scene validation', async () => {
		const { document, galleryId } = twoStoreys();
		// The carried bench names a material instance the Scene does not hold;
		// only the production Scene reader can refuse it.
		const broken = {
			...bench('gallery-bench', [2, 3.25, 1]),
			materialInstanceId: 'no-such-instance',
		} as SceneEntity;
		const s = await boot(document, [broken]);
		const before = units(s.now());
		const revision = s.coordinator.acceptedRevision();
		const depth = s.coordinator.history().depth;
		const built = s.intent(
			LAYOUT_LEVEL_ELEVATION_KIND,
			{ kind: 'level', id: galleryId, levelId: galleryId },
			{ levelId: galleryId, elevation: 3.5, carry: true },
		);
		// The candidate is compound: a valid Layout edit and the carried root.
		const candidate = s.preview(built);
		expect(candidate.changes.map(({ kind }) => kind)).toEqual([
			LAYOUT_LEVEL_ELEVATION_KIND,
			`${LAYOUT_LEVEL_ELEVATION_KIND}.carry`,
		]);
		expect(validateLayoutDocument(candidate.source.units.layout.data).success).toBe(true);

		const refused = await s.coordinator.accept(built);
		expect(refused).toMatchObject({ kind: 'rejected' });
		expect(JSON.stringify(refused)).toContain('Unknown material instance: no-such-instance');
		// Neither unit moved: the Level keeps its datum and the bench its place.
		expect(units(s.now())).toEqual(before);
		expect(s.coordinator.acceptedRevision()).toEqual(revision);
		expect(s.coordinator.history().depth).toBe(depth);
	});

	it('adds a floor above with copied Finish lineage in one entry, and one Undo removes it all', async () => {
		const ground = storey('ground', 0, 3);
		const finish = { materialId: 'marble-light' };
		const s = await boot(
			ground,
			[],
			[
				{
					surface: {
						kind: 'wall-side',
						wallId: ground.walls[0]!.id,
						side: 'left',
					},
					finish,
				},
			],
		);
		const before = units(s.now());
		const roomId = ground.rooms[0]!.id;
		const built = s.intent(
			LAYOUT_ROOM_FLOOR_ABOVE_KIND,
			{ kind: 'room', id: roomId, levelId: 'ground' },
			{ roomId },
			captureFor('ml5-editor-above'),
		);
		const candidate = s.preview(built);
		expect(candidate.changes.map(({ kind }) => kind)).toEqual([
			LAYOUT_ROOM_FLOOR_ABOVE_KIND,
			'scene-surface-lineage',
		]);
		const outcome = await s.coordinator.accept(built);
		expect(outcome.kind).toBe('accepted');
		expect(units(s.now())).toEqual(units(candidate.source));
		// The upper copy of the Wall carries the same Finish on the same side.
		const finishes = s.now().units.scene.data.surfaceFinishes ?? [];
		expect(finishes).toHaveLength(2);
		const copied = finishes.find(
			(entry) => entry.surface.kind === 'wall-side' && entry.surface.wallId !== ground.walls[0]!.id,
		)!;
		expect(copied).toMatchObject({
			surface: { kind: 'wall-side', side: 'left' },
			finish,
		});
		const created = s
			.now()
			.units.layout.data.walls.find(
				({ id }) => id === (copied.surface as { wallId: string }).wallId,
			)!;
		expect(created.levelId).not.toBe('ground');
		const layout = s.now().units.layout.data;
		expect(layout.levels.map(({ elevation }) => elevation)).toEqual([0, 3.25]);
		expect(layout.rooms).toHaveLength(2);
		expect(layout.regions).toHaveLength(1);
		expect((await s.coordinator.undo()).kind).toBe('restored');
		expect(units(s.now())).toEqual(before);
	});

	it('deletes a Level with its contents in one entry and keeps the last one', async () => {
		const { document, galleryId } = twoStoreys();
		const s = await boot(document);
		const before = units(s.now());
		const removed = await s.coordinator.accept(
			s.intent(
				LAYOUT_LEVEL_REMOVE_KIND,
				{ kind: 'level', id: galleryId, levelId: galleryId },
				{ levelId: galleryId },
			),
		);
		expect(removed.kind).toBe('accepted');
		expect(s.now().units.layout.data.levels.map(({ id }) => id)).toEqual(['ground']);
		const last = await s.coordinator.accept(
			s.intent(
				LAYOUT_LEVEL_REMOVE_KIND,
				{ kind: 'level', id: 'ground', levelId: 'ground' },
				{ levelId: 'ground' },
			),
		);
		expect(JSON.stringify(last)).toContain('A project keeps at least one level');
		expect((await s.coordinator.undo()).kind).toBe('restored');
		expect(units(s.now())).toEqual(before);
	});
});

describe('ML8 · a Level elevation commits only its live revision-qualified proposal', () => {
	it('refuses a stale, different or refused draft and returns the live planned one', async () => {
		const { document, galleryId } = twoStoreys();
		const s = await boot(document, [bench('gallery-bench', [2, 3.25, 1])]);
		let envelope = s.now();
		const snapshotOf = () =>
			attachUnitStageSource(
				{
					sourceKind: UNIT_SOURCE_KIND,
					sourceVersion: UNIT_SOURCE_VERSION,
					domain: { geometry: compileLayoutDocumentFreshly(envelope.units.layout.data).geometry },
				} as unknown as StageReadSnapshot,
				envelope,
			);
		const services = {
			stage: {
				snapshot: snapshotOf,
				notifySurfaceChange: () => undefined,
				session: { registerProposal: () => ({ active: true, release: () => undefined }) },
			},
			authoring: {},
		} as unknown as StageAdapterServices;
		const store = levelDatumProposalFor(services);
		store.propose({ levelId: galleryId, elevation: 3.5, carry: true });
		expect(store.committable({ levelId: galleryId, elevation: 3.5, carry: true })?.elevation).toBe(3.5);
		// Another draft value or carry choice is not what the Stage previewed.
		expect(store.committable({ levelId: galleryId, elevation: 3.6, carry: true })).toBeNull();
		expect(store.committable({ levelId: galleryId, elevation: 3.5, carry: false })).toBeNull();
		// A refused value never commits.
		store.propose({ levelId: galleryId, elevation: -1, carry: true });
		expect(store.committable({ levelId: galleryId, elevation: -1, carry: true })).toBeNull();
		// An install under the proposal (another writer, Undo) makes it stale.
		store.propose({ levelId: galleryId, elevation: 3.5, carry: true });
		await s.coordinator.accept(
			s.intent(
				LAYOUT_LEVEL_ELEVATION_KIND,
				{ kind: 'level', id: galleryId, levelId: galleryId },
				{ levelId: galleryId, elevation: 3.4, carry: false },
			),
		);
		envelope = s.now();
		expect(store.committable({ levelId: galleryId, elevation: 3.5, carry: true })).toBeNull();
		expect(store.current()).toBeNull();
	});
});

describe('Work here (§6.6, ML9)', () => {
	it('offers the subject\'s own Level only while the sheet is elsewhere, and only moves the sheet', async () => {
		const { document, galleryId } = twoStoreys();
		const s = await boot(document);
		const envelope = s.now();
		const geometry = compileLayoutDocumentFreshly(envelope.units.layout.data).geometry;
		const snapshot = attachUnitStageSource(
			{
				sourceKind: UNIT_SOURCE_KIND,
				sourceVersion: UNIT_SOURCE_VERSION,
				domain: { geometry, layoutLevelId: 'ground' },
			} as unknown as StageReadSnapshot,
			envelope,
		);
		const wallId = envelope.units.layout.data.walls.find(
			(wall: { levelId?: string }) => wall.levelId === 'ground',
		)!.id;
		const navigatedLevel: string[] = [];
		const navigatedSurface: string[] = [];
		const depth = s.coordinator.history().depth;
		const servicesOn = (levelId: string) =>
			({
				stage: { snapshot: () => snapshot, heightSheet: () => ({ levelId: () => levelId }) },
				levels: {
					navigate: (id: string) => navigatedLevel.push(id),
					navigateSurface: (id: string) => navigatedSurface.push(id),
				},
			}) as unknown as StageAdapterServices;
		expect(workHereActions(servicesOn('ground'), 'wall', wallId)).toEqual([]);
		const [action] = workHereActions(servicesOn(galleryId), 'wall', wallId);
		expect(action?.compactLabel).toBe('On ground · Work here');
		expect(await action!.run()).toEqual({ kind: 'accepted' });
		expect(navigatedLevel).toEqual([]);
		expect(navigatedSurface).toEqual(['ground']);
		expect(s.coordinator.history().depth).toBe(depth);
	});
});
