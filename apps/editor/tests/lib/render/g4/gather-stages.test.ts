/** G4 CP09B · light gathered in two stages is the light of one ask, and only where that is legal. */
import { describe, expect, it } from 'vitest';
import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import {
	createGatheredLightSteps,
	gatheredLightBytes,
	type GatheredField,
	type GatherHelper,
} from '$lib/render/g4/gathered-light';
import {
	openGatherBlocks,
	type GatherBlock,
	type GatherRequest,
} from '$lib/render/g4/gather-block';
import {
	gatherPopulationOf,
	stagedGatherRefusal,
	stageGatherPopulation,
} from '$lib/render/g4/gather-populations';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import {
	gatherCell,
	gatherSheetsSteps,
	gatherStream,
	isGatheredSource,
	newGatherWork,
	prepareGatherCell,
	type GatheredSource,
} from '$lib/render/g4/receiver-gather';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';

const N = 6;
const gloss: SurfaceShading = {
	rho: [0.6, 0.4, 0.2],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.6,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

/** A floor and a wall under a pane, with a bright sun, a dim one and an even sky. */
async function room() {
	const part = (material: Material, size: number, at: [number, number, number], tilt: number) => {
		const mesh = new Mesh(new PlaneGeometry(size, size), material);
		mesh.position.set(...at);
		mesh.rotation.set(tilt, 0, 0);
		mesh.receiveShadow = true;
		mesh.updateMatrixWorld();
		return mesh;
	};
	const pane = createThinPaneMaterial({ colour: '#e8c0a0', roughness: 0.04 }).material;
	const floor = new MeshStandardMaterial({ side: FrontSide });
	const captured = await createOpticalCapture()(
		[
			part(pane, 1, [0, 1.5, 0], -Math.PI / 2),
			part(floor, 2, [0, 0, 0], -Math.PI / 2),
			part(floor, 2, [0, 1, -1], 0),
		],
		{ project: 'stages', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	expect(scene.install(captured.update).status).toBe('installed');
	const sun = (sourceId: string, irradiance: [number, number, number]) => ({
		kind: 'distant' as const,
		sourceId,
		cone: { kind: 'cone' as const, direction: [0.36, 0.8, 0.48] as const, angularRadius: 0.01 },
		irradiance,
		calibration: 'exact-normal-irradiance' as const,
	});
	const { admitted } = admitForwardSources([
		sun('moon', [0.3, 0.2, 0.1]),
		sun('sun', [90, 80, 60]),
		{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [3, 4, 5] } },
	] as Parameters<typeof admitForwardSources>[0]);
	const occurrences = [...scene.occurrences.entries()];
	const floorAt = occurrences.filter(([, o]) => o.materials.some((m) => m?.surface.kind === 'opaque'));
	const occurrencePath = floorAt[0]![0];
	const matte = floorAt[0]![1].materials.find((m) => m?.surface.kind === 'opaque')!.id;
	const cells = Array.from({ length: N * N }, (_, k) => {
		const [i, j] = [k % N, Math.floor(k / N)];
		const at = (a: number, b: number): [number, number] => [(a * 2) / N - 1, (b * 2) / N - 1];
		return {
			cellId: `c${String(k).padStart(4, '0')}`,
			occurrencePath,
			isLeaf: true,
			polygon: [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)],
			chartAreaScaleM2: 1,
			coveredAreaM2: (2 / N) ** 2,
		};
	});
	return {
		ctx: { scene },
		mesh: { cells } as unknown as ReceiverMesh,
		bindings: [
			{
				patchKey: 'floor',
				material: matte,
				frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 0, -1], normal: [0, 1, 0] },
			},
		] as unknown as V1PatchChartBinding[],
		leafPatchKeys: Object.fromEntries(cells.map((cell) => [cell.cellId, 'floor'])),
		sheets: drainSteps(gatherSheetsSteps(scene, admitted)),
		sources: admitted.filter(isGatheredSource),
		seed: 5,
		shadingByMaterialId: new Map([[matte, gloss]]),
		reflected: {
			sourceIds: new Set(['sun', 'moon']),
			shading: new Map([[floor.uuid, gloss]]),
		},
	};
}
type Room = Awaited<ReturnType<typeof room>>;
type Light = ReturnType<typeof open>;
const open = (input: Room, more: Partial<Parameters<typeof createGatheredLightSteps>[0]> = {}) =>
	drainSteps(createGatheredLightSteps({ ...input, ...more }));

async function finish(light: Light) {
	const steps = light.finishSteps();
	for (let step = steps.next(); !step.done; step = steps.next())
		await new Promise((resolve) => setTimeout(resolve));
	return light.sourceIds.map((id) => light.read(id)!);
}
const counts = (scale = 1) =>
	[8, scale * 32, { distantSamples: scale * 8, reflectedSamples: scale * 16 }] as const;

const near = (a: ArrayLike<number>, b: ArrayLike<number>, what: string) => {
	expect(a.length, what).toBe(b.length);
	let [most, off] = [0, 0];
	for (let i = 0; i < a.length; i++) {
		most = Math.max(most, Math.abs(b[i]!));
		off = Math.max(off, Math.abs(a[i]! - b[i]!));
	}
	// The same numbers, added up in another order.
	expect(off, what).toBeLessThanOrEqual(1e-12 * most);
};
function same(staged: GatheredField, whole: GatheredField) {
	const id = whole.source.sourceId;
	expect(staged.samplesPerCell, id).toBe(whole.samplesPerCell);
	expect(staged.batches.roots, id).toEqual(whole.batches.roots);
	near(staged.density, whole.density, `${id} density`);
	near(staged.batches.sums, whole.batches.sums, `${id} replicates`);
	near(staged.flux, whole.flux, `${id} flux`);
	near(staged.covariance!.flat(), whole.covariance!.flat(), `${id} covariance`);
	expect(staged.direct, id).toEqual(whole.direct);
	expect(staged.shown, id).toEqual(whole.shown);
	for (const [b, own] of staged.evidence.entries()) {
		const other = whole.evidence[b]!;
		expect(own.positiveRoots, id).toBe(other.positiveRoots);
		near([own.absoluteTotal], [other.absoluteTotal], `${id} total`);
		near([own.maxAbsolute], [other.maxAbsolute], `${id} most`);
	}
	expect(staged.unwatchedSheets).toEqual(whole.unwatchedSheets);
	expect([...staged.sheetEvidence.keys()].sort()).toEqual([...whole.sheetEvidence.keys()].sort());
	for (const [path, own] of staged.sheetEvidence)
		for (const [b, { positiveRoots, absoluteTotal, maxAbsolute }] of own.entries()) {
			const other = whole.sheetEvidence.get(path)![b]!;
			expect(positiveRoots, path).toBe(other.positiveRoots);
			near([absoluteTotal, maxAbsolute], [other.absoluteTotal, other.maxAbsolute], path);
		}
}

describe('gather populations', () => {
	const distant = (irradiance: number) =>
		({ kind: 'distant', irradiance: [irradiance, 0, 0] }) as unknown as GatheredSource;
	const sky = (kind: string) => ({ kind: 'sky', field: { kind } }) as unknown as GatheredSource;
	const production = (scale: number) => ({
		samples: 32 * scale,
		distantSamples: 128 * scale,
		reflectedSamples: 16 * scale,
	});

	it.each([1, 2, 3])('settles each source once, caps after the scale: %i', (scale) => {
		const of = (source: GatheredSource, reflects = true) =>
			gatherPopulationOf(source, reflects, production(scale));
		expect(of(distant(90))).toEqual({ direct: 128 * scale, reflected: 16 * scale });
		expect(of(distant(0.9))).toEqual({ direct: 2, reflected: 16 * scale });
		expect(of(distant(1)).direct).toBe(128 * scale);
		expect(of(distant(90), false).reflected).toBe(0);
		expect(of(sky('uniform'))).toEqual({ direct: 16, reflected: 0 });
		expect(of(sky('gradient'))).toEqual({ direct: 32 * scale, reflected: 0 });
	});

	it('never splits a direct population, and covers a reflected one without gap or repeat', () => {
		for (const reflected of [16, 32, 48]) {
			const staged = stageGatherPopulation({ direct: 128, reflected });
			expect(staged.direct).toEqual({ base: { first: 0, count: 128 }, extension: null });
			const { base, extension } = staged.reflected!;
			expect([base.first, extension!.first]).toEqual([0, base.count]);
			expect(base.count + extension!.count).toBe(reflected);
		}
		// What does not divide, and what there is none of, is no stage.
		expect(stageGatherPopulation({ direct: 2, reflected: 2 }).reflected!.extension).toBeNull();
		expect(stageGatherPopulation({ direct: 2, reflected: 0 }).reflected).toBeNull();
	});

	it('says why a session cannot gather in stages', () => {
		const populations = [{ direct: 128, reflected: 16 }];
		const asked = { staysOnGpu: false, collectsDirections: false, populations };
		expect(stagedGatherRefusal(asked)).toBeNull();
		expect(stagedGatherRefusal({ ...asked, staysOnGpu: true })).toBe('gather-planes-single-visit');
		expect(stagedGatherRefusal({ ...asked, collectsDirections: true })).toBe(
			'gather-collector-scale',
		);
		expect(stagedGatherRefusal({ ...asked, populations: [{ direct: 16, reflected: 0 }] })).toBe(
			'gather-nothing-to-stage',
		);
	});
});

describe('the discrepancies that two asks would bring', () => {
	it('caps each part for itself: a quarter and the rest are another population', () => {
		const ask = (share: number) => ({
			samples: 32 * share,
			distantSamples: 128 * share,
			reflectedSamples: 16 * share,
		});
		const moon = { kind: 'distant', irradiance: [0.3, 0.2, 0.1] } as unknown as GatheredSource;
		const sky = { kind: 'sky', field: { kind: 'uniform' } } as unknown as GatheredSource;
		const split = (source: GatheredSource) =>
			[1 / 4, 3 / 4].reduce((n, k) => n + gatherPopulationOf(source, false, ask(k)).direct, 0);
		expect([split(moon), gatherPopulationOf(moon, false, ask(1)).direct]).toEqual([4, 2]);
		expect([split(sky), gatherPopulationOf(sky, false, ask(1)).direct]).toEqual([24, 16]);
	});

	it('takes the first samples of a direct design from one part of the cell', async () => {
		const input = await room();
		const sun = input.sources.find(({ sourceId }) => sourceId === 'sun')!;
		const cell = prepareGatherCell(input.mesh, input.mesh.cells[14]!, input.bindings[0]!);
		const [count, batches] = [32, 50];
		/** Of each sample, whether it lies in the first of the two triangles of the cell. */
		const first: boolean[][] = [];
		for (let batch = 0; batch < batches; batch++) {
			const own: boolean[] = [];
			const corners = new Proxy(cell.corners, {
				get(target, key) {
					// A point reads the three corners of its triangle, and only the first is a multiple of 3.
					if (typeof key === 'string' && Number(key) % 3 === 0) own.push(key === '0');
					return Reflect.get(target, key);
				},
			});
			const stream = gatherStream(5, 14, batch, 0);
			gatherCell(input.ctx, input.sheets, sun, { ...cell, corners }, count, stream, newGatherWork(), () => {});
			expect(own.length).toBe(count);
			first.push(own);
		}
		const share = (of: (own: boolean[]) => boolean[]) =>
			first.flatMap(of).filter(Boolean).length / first.flatMap(of).length;
		// The triangles are equal halves. All samples know that, and the first quarter does not.
		expect(share((own) => own)).toBe(0.5);
		expect(share((own) => own.slice(0, count / 4))).toBe(1);
	});

	it('refuses another ask at another ratio, which one divisor cannot hold', async () => {
		const light = open(await room());
		light.ask(8, 8, { distantSamples: 32, reflectedSamples: 4 });
		await finish(light);
		expect(() => light.ask(8, 24, { distantSamples: 96, reflectedSamples: 12 })).toThrow(
			'gather-ask-changes-population',
		);
	});
});

describe('light gathered in stages', () => {
	it.each([1, 2])('is the light of a single ask at scale %i', async (scale) => {
		const input = await room();
		const single = open(input);
		single.ask(...counts(scale));
		const whole = await finish(single);

		const light = open(input, { staged: true });
		light.ask(...counts(scale));
		const base = await finish(light);
		const sun = base.find(({ source }) => source.sourceId === 'sun')!;
		expect(light.samplesOf('sun')).toEqual({ direct: 8 * scale, reflected: 4 * scale });
		expect(light.samplesOf('moon')).toEqual({ direct: 2, reflected: 4 * scale });
		expect(light.samplesOf('sky')).toEqual({ direct: 16, reflected: 0 });
		// All eight batches are there, and what every cell takes directly is final already.
		for (const field of base) expect(field.batches.roots.length).toBe(8);
		expect(sun.direct).toEqual(
			whole.find(({ source }) => source.sourceId === 'sun')!.direct,
		);
		const before = structuredClone(base);

		expect(light.extend()).toBe(true);
		// Until all of the rest is here there is no light to read, not a mixture of both.
		expect(light.read('sun')).toBeNull();
		const final = await finish(light);
		for (const [i, field] of final.entries()) same(field, whole[i]!);
		expect(light.samplesOf('sun')).toEqual(single.samplesOf('sun'));
		for (const id of light.sourceIds)
			expect(light.unresolvedOf(id)).toBe(single.unresolvedOf(id));
		// The base that was published is what it was.
		expect(base).toEqual(before);
		expect(light.extend()).toBe(false);
		// The sun's base is light of fewer samples, so this test would notice a stage left out.
		expect(sun.density).not.toEqual(final[light.sourceIds.indexOf('sun')]!.density);
	}, 60_000);

	it('keeps cells of the reverse integral whole in the base, beside cells that are sampled', async () => {
		const input = await room();
		const light = open(input, { staged: true });
		const { rows } = light.setup.reverse!;
		const sun = light.sourceIds.indexOf('sun');
		const owned = rows.find(({ source }) => source === sun)!.cells;
		// Both kinds stand in one source, under one divisor.
		expect(owned.length).toBeGreaterThan(0);
		expect(owned.length).toBeLessThan(N * N);
		const without = open(input, { staged: true, reverseAdmitted: new Set() });
		for (const own of [light, without]) own.ask(...counts());
		const [base, sampled] = [await finish(light), await finish(without)];
		const cells = new Set(owned);
		const differs = [...base[sun]!.direct!].flatMap((v, i) =>
			v === sampled[sun]!.direct![i] ? [] : [Math.floor(i / 3)],
		);
		expect(differs.length).toBeGreaterThan(0);
		expect(differs.every((cell) => cells.has(cell))).toBe(true);
	}, 60_000);

	it('is the same when helpers answer late, leave, or kept what must be gathered again', async () => {
		const input = await room();
		const single = open(input);
		single.ask(...counts());
		const whole = await finish(single);
		const blocks = openGatherBlocks(input.ctx.scene, input.sheets, single.setup);
		let asked = 0;
		const helper: GatherHelper = {
			get room() {
				return asked < 60 ? 2 : 0;
			},
			gather: async (request: GatherRequest) => {
				const k = asked++;
				await new Promise((resolve) => setTimeout(resolve, k % 3));
				if (k % 7 === 3) return null;
				// A GPU keeps direct light, and refuses to keep any part of a population.
				if (request.batch === null)
					return { kept: true, work: newGatherWork() } as unknown as GatherBlock;
				return drainSteps(blocks.steps(request));
			},
		};
		const light = open(input, { staged: true, helpers: () => [helper] });
		light.ask(...counts());
		await finish(light);
		expect(light.kept).toBe(false);
		expect(light.away).toBe(true);
		expect(await light.bringHere(null)).toBe(true);
		const base = light.sourceIds.map((id) => structuredClone(light.read(id)!));
		const alone = open(input, { staged: true });
		alone.ask(...counts());
		expect(base).toEqual((await finish(alone)).map((field) => structuredClone(field)));
		light.extend();
		for (const [i, field] of (await finish(light)).entries()) same(field, whole[i]!);
	}, 60_000);

	it('draws the reflected stream on, and not from its start or under another name', async () => {
		const input = await room();
		const { setup } = open(input);
		const blocks = openGatherBlocks(input.ctx.scene, input.sheets, setup);
		const source = setup.sources.findIndex(({ sourceId }) => sourceId === 'sun');
		const ask = { source, from: 0, to: N * N, batches: 8, batch: 3, visit: 0 };
		const run = (more: { samples: number; after?: number; visit?: number }) =>
			drainSteps(blocks.steps({ ...ask, ...more }));
		const whole = run({ samples: 16 });
		const [first, rest] = [run({ samples: 4, after: 0 }), run({ samples: 12, after: 4 })];
		near(first.sums.map((v, i) => v + rest.sums[i]!), whole.sums, 'sums');
		expect(first.lit[0]! + rest.lit[0]!).toBe(whole.lit[0]);
		expect(Math.max(first.lit[1]!, rest.lit[1]!)).toBe(whole.lit[1]);
		expect(first.work.unresolved + rest.work.unresolved).toBe(whole.work.unresolved);
		for (const wrong of [
			run({ samples: 12 }),
			run({ samples: 12, after: 3 }),
			run({ samples: 12, visit: 1 }),
		])
			expect(wrong.sums).not.toEqual(rest.sums);
		expect(() => run({ samples: 12, after: 4, batch: null } as never)).toThrow(
			'gather-direct-in-stages',
		);
	});

	it('refuses what it could not rescale, and a second stage without a first', async () => {
		const input = await room();
		expect(() => open(input, { staged: true, onSample: () => {} })).toThrow(
			'gather-collector-scale',
		);
		const light = open(input, { staged: true });
		light.ask(...counts());
		expect(() => light.extend()).toThrow('gather-extended-before-its-base');
		await finish(light);
		expect(() => light.ask(...counts())).toThrow('gather-ask-changes-population');
		// Released light is not read, and takes nothing more.
		light.release();
		expect(light.read('sun')).toBeNull();
		expect(() => light.extend()).toThrow('gather-extended-before-its-base');
	});

	it('states the bytes that the part kept apart holds', async () => {
		const input = await room();
		const cells = N * N;
		expect(open(input).bytes).toBe(gatheredLightBytes(cells, 3));
		expect(open(input, { staged: true }).bytes).toBe(gatheredLightBytes(cells, 3, 2));
		// Its sums and their joined copy, of each batch, each cell and channel.
		expect(gatheredLightBytes(cells, 3, 1) - gatheredLightBytes(cells, 3)).toBeGreaterThanOrEqual(
			2 * 8 * cells * 3 * 8,
		);
	});
});
