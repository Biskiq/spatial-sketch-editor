import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	DYNAMIC_TAKE,
	EXHIBITION_IDS,
	EXHIBITION_RECEIVERS,
	EXHIBITION_SUN_HOUR,
	exhibitionEnvelope,
	exhibitionEvaluation,
	exhibitionLayout,
	exhibitionMaterials,
	exhibitionScene,
} from './exhibition';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { prepareUnitRuntime } from '@portfolio/project-model/units';

describe('G4 Stage 6b WS0 exhibition World (ordinary F2 source)', () => {
	it('compile the three-room gallery, openings and material resources deterministically', async () => {
		const layout = exhibitionLayout();
		const compiled = compileWallFirstLayoutGeometry(layout);
		expect(compiled.issues ?? []).toEqual([]);
		expect(compiled.geometry.rooms.length).toBe(3);
		const kinds = layout.openings.map((entry) => entry.kind);
		expect(kinds.filter((kind) => kind === 'door').length).toBe(2);
		expect(kinds.filter((kind) => kind === 'window').length).toBe(5);

		const first = await exhibitionEnvelope();
		const second = await exhibitionEnvelope();
		expect(JSON.stringify(first.units.layout.data)).toBe(JSON.stringify(second.units.layout.data));
		expect(JSON.stringify(first.units.scene.data)).toBe(JSON.stringify(second.units.scene.data));
		expect(JSON.stringify(first.units.resources.data)).toBe(JSON.stringify(second.units.resources.data));
		expect(first.acceptedRevision).toEqual(second.acceptedRevision);
	});

	it.each([undefined, 'hall'] as const)('edits the World it was asked for (%s)', async (variant) => {
		const scene = async (options = {}) =>
			JSON.stringify((await exhibitionEnvelope({ ...(variant ? { variant } : {}), ...options })).units.scene.data);
		const id = variant ? 'hall-column-0' : EXHIBITION_IDS.entities.benchCentre;
		const edits = [{ localHour: 11 }, { skyGain: 1.5 }, { lampGain: 0.5 }, { moved: { id, by: [0.5, 0, 0] } }];
		const scenes = await Promise.all([{}, ...edits].map(scene));
		expect(new Set(scenes).size).toBe(edits.length + 1);
		await expect(scene({ moved: { id: 'nothing', by: [1, 0, 0] } })).rejects.toThrow('nothing');
	});

	it('admits the Grand Hall as a second World', async () => {
		const envelope = await exhibitionEnvelope({ variant: 'hall' });
		const revision = { sessionEpoch: 'g4-stage-6b', acceptedRevision: envelope.acceptedRevision };
		expect((await admitSource(envelope, revision)).kind).toBe('admitted');
		const runtime = prepareUnitRuntime(envelope);
		expect(runtime.kind).toBe('ready');
		if (runtime.kind === 'ready') expect(runtime.geometry.rooms.length).toBe(5);
	});

	it('admits several galleries that stand apart', async () => {
		const envelope = await exhibitionEnvelope({ galleries: 5 });
		const revision = { sessionEpoch: 'g4-stage-6b', acceptedRevision: envelope.acceptedRevision };
		expect((await admitSource(envelope, revision)).kind).toBe('admitted');
		const runtime = prepareUnitRuntime(envelope);
		expect(runtime.kind).toBe('ready');
		if (runtime.kind === 'ready') expect(runtime.geometry.rooms.length).toBe(15);
	}, 30_000);

	it('admits resources and locks, prepares the runtime, and carries a low-sun geographic sky', async () => {
		const envelope = await exhibitionEnvelope();
		const admitted = await admitSource(envelope, {
			sessionEpoch: 'g4-stage-6b',
			acceptedRevision: envelope.acceptedRevision,
		});
		expect(admitted.kind).toBe('admitted');
		const runtime = prepareUnitRuntime(envelope);
		expect(runtime.kind).toBe('ready');
		if (runtime.kind !== 'ready') return;

		const { recipes } = await exhibitionMaterials();
		expect(recipes.glazing.profile).toBe('pbr-thin-pane/v1');
		expect(recipes.opticalClear.profile).toBe('optical-solid/v1');
		expect(recipes.opticalAmber.profile).toBe('optical-solid/v1');
		expect(recipes.mirror.profile).toBe('pbr-metallic-roughness/v1');
		if (recipes.mirror.profile !== 'pbr-metallic-roughness/v1') return;
		expect(recipes.mirror.metalness).toBe(1);
		expect(recipes.mirror.roughness).toBe(0.03);

		const resources = envelope.units.resources.data.resources;
		expect(resources.length).toBe(5);
		expect(resources.every((resource) => resource.kind === 'material')).toBe(true);
		const lockEntries = envelope.dependencyLock.entries.filter(
			(entry) => entry.domain === 'resource:material',
		);
		expect(lockEntries.length).toBe(5);
		const capabilities = lockEntries.flatMap((entry) => entry.requiredCapabilities.map((c) => c.id));
		expect(capabilities).toContain('pbr-thin-pane');
		expect(capabilities).toContain('optical-solid');
		expect(capabilities).toContain('pbr-metallic-roughness');

		const scene = runtime.runtimeScene;
		const ids = scene.entities.map((entity) => entity.id);
		expect(ids).toContain(EXHIBITION_IDS.entities.glassOrb);
		expect(ids).toContain(EXHIBITION_IDS.entities.glassBlock);
		expect(ids).toContain(EXHIBITION_IDS.entities.mirrorSphere);
		expect(ids).toContain(EXHIBITION_IDS.entities.matteArtwork);
		for (const pane of EXHIBITION_IDS.entities.panes) expect(ids).toContain(pane);
		const sky = scene.environment?.sky;
		expect(sky && typeof sky === 'object' && 'site' in sky).toBe(true);
		expect(EXHIBITION_SUN_HOUR).toBeGreaterThan(6);
	});

	it('builds the labelled noDielectric control and a distinct epoch edit source', async () => {
		const full = await exhibitionEnvelope();
		const control = await exhibitionEnvelope({ variant: 'noDielectric' });
		const edited = await exhibitionEnvelope({ localHour: 9.6 });
		const idsOf = async (envelope: typeof full) => {
			const runtime = prepareUnitRuntime(envelope);
			if (runtime.kind !== 'ready') throw new Error('runtime refused');
			return runtime.runtimeScene.entities.map((entity) => entity.id);
		};
		const fullIds = await idsOf(full);
		const controlIds = await idsOf(control);
		expect(fullIds).toContain(EXHIBITION_IDS.entities.glassOrb);
		expect(controlIds).not.toContain(EXHIBITION_IDS.entities.glassOrb);
		expect(controlIds).not.toContain(EXHIBITION_IDS.entities.glassBlock);
		expect(controlIds).toContain(EXHIBITION_IDS.entities.mirrorSphere);
		expect(JSON.stringify(edited.units.scene.data)).not.toBe(JSON.stringify(full.units.scene.data));
		expect(JSON.stringify(edited.units.layout.data)).toBe(JSON.stringify(full.units.layout.data));
	});

	it('builds a matte court whose only opaque surfaces are the Artwork and polished metal', async () => {
		const envelope = await exhibitionEnvelope({ variant: 'matteCourt', compact: true });
		const admitted = await admitSource(envelope, {
			sessionEpoch: 'g4-stage-6b',
			acceptedRevision: envelope.acceptedRevision,
		});
		expect(admitted.kind).toBe('admitted');
		const runtime = prepareUnitRuntime(envelope);
		if (runtime.kind !== 'ready') throw new Error('runtime refused');
		expect(runtime.runtimeScene.entities.map((entity) => entity.id).sort()).toEqual(
			[
				EXHIBITION_IDS.entities.matteArtwork,
				EXHIBITION_IDS.entities.mirrorSphere,
				EXHIBITION_IDS.entities.mirrorPanel,
				EXHIBITION_IDS.entities.glassOrb,
			].sort(),
		);
	});

	it('lights every dynamic take alike, and its control differs in the coloured wall alone', async () => {
		const taken = async (options = {}) => {
			const envelope = await exhibitionEnvelope({ variant: 'dynamic', ...options });
			const revision = { sessionEpoch: 'g4-stage-6b', acceptedRevision: envelope.acceptedRevision };
			expect((await admitSource(envelope, revision)).kind).toBe('admitted');
			const runtime = prepareUnitRuntime(envelope);
			if (runtime.kind !== 'ready') throw new Error('runtime refused');
			return runtime.runtimeScene;
		};
		const { colourWall, neutralPanel, baffle, lights } = EXHIBITION_IDS.entities;
		const [red, black] = [await taken(), await taken({ blackWall: true })];
		const held = { mode: 'held', baselineEV: DYNAMIC_TAKE.exposureEV };
		expect(red.environment?.exposureHold).toMatchObject(held);
		expect((await taken({ localHour: 11 })).environment?.exposureHold).toMatchObject(held);
		const ids = red.entities.map((entity) => entity.id);
		expect(ids).toEqual(expect.arrayContaining([colourWall, neutralPanel, baffle, ...lights]));
		const changed = red.entities.filter((entity, n) => JSON.stringify(entity) !== JSON.stringify(black.entities[n]));
		expect(changed.map((entity) => entity.id)).toEqual([colourWall]);
	});

	it('evaluates the pinned Stage poses and has named receivers', async () => {
		const evaluation = exhibitionEvaluation(
			{
				eye: [0.85, 1.65, 5.55],
				target: [9.6, 1.05, 4.0],
				fov: 60,
			},
			{ width: 960, height: 600 },
		);
		expect(evaluation.rect.width).toBe(960);
		expect(Number.isFinite(evaluation.viewProjectionMatrix[0])).toBe(true);
		expect(EXHIBITION_RECEIVERS.length).toBeGreaterThanOrEqual(6);
		const materials = await exhibitionMaterials();
		const scene = exhibitionScene(exhibitionLayout(), materials.hashes);
		expect(scene.environment?.sky).toBeDefined();
	});
});
