/**
 * G4 · CP3C.2 light that a GPU kept and light computed here are never added up together.
 *
 * The planes of a GPU hold the cells of the reverse integral before anything is asked, so a block
 * that comes back here and covers one of them used to count it twice.
 */
import { describe, expect, it } from 'vitest';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import { openGatherBlocks, type GatherBlock, type GatherRequest } from '$lib/render/g4/gather-block';
import {
	createGatheredLightSteps,
	GATHER_BATCHES,
	type GatheredLight,
	type GatherHelper,
} from '$lib/render/g4/gathered-light';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import { GATHERED_PLANE, type GatheredPlanes } from '$lib/render/g4/solve-help';
import { ownedCellsOf, ownedSeedSteps, writeOwnedSeeds } from '$lib/render/gpu-photons/owned-gather';
import type { GpuBuffer, GpuDevice } from '$lib/render/gpu-view/device';
import { drainSteps } from '$lib/render/optics/cooperative';
import { buildEastCohortScene, buildEastRig } from './c2-fixture';

/** A cell of the reverse integral in the east cohort under its sun. */
const OWNED_CELL = 71;

async function east() {
	const { scene, dispose } = await buildEastCohortScene();
	const rig = buildEastRig(scene);
	const sky = admitForwardSources([
		{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [3, 4, 5] } },
	]).admitted[0]!;
	const sources = [rig.sun, sky].filter(isGatheredSource);
	return {
		dispose,
		ctx: { scene },
		mesh: rig.v1.mesh,
		bindings: rig.v1.patchBindings,
		leafPatchKeys: rig.v1.leafPatchKeys,
		sheets: drainSteps(gatherSheetsSteps(scene, sources)),
		sources,
		seed: 1,
		shadingByMaterialId: rig.shading,
		reflected: { sourceIds: new Set(['sun']), shading: rig.shading },
		deviceGather: true,
	};
}

/** What a GPU answers when the light of a block stays with it. */
const KEPT: GatherBlock = {
	kept: true,
	sums: new Float64Array(0),
	shown: null,
	flux: new Float64Array(0),
	lit: new Float64Array(0),
	cells: new Uint32Array(0),
	light: new Float64Array(0),
	work: { queries: 0, triangles: 0, unresolved: 0 },
};

async function finish(light: GatheredLight) {
	const steps = light.finishSteps();
	for (let step = steps.next(); !step.done; step = steps.next()) await step.value;
}

/** Gathers with a GPU that gives back the blocks that `back` names, or with none. */
async function gather(
	input: Awaited<ReturnType<typeof east>>,
	samples: number,
	back: ((request: GatherRequest) => boolean) | null,
	whenTold = () => {},
	other?: GatherHelper,
) {
	const told: string[] = [];
	const deposits: { leafId: string; sourceId: string; moments: readonly number[]; bands: number[] }[] = [];
	const blocks: { viaHelper: boolean; again: boolean; elapsedMs: number }[] = [];
	let moments = 0;
	const device: GatherHelper = {
		alone: true,
		room: Number.MAX_SAFE_INTEGER,
		gather: async (request) => (back!(request) ? null : KEPT),
	};
	const light = drainSteps(
		createGatheredLightSteps({
			...input,
			helpers: () => (other ? [other] : back ? [device] : []),
			onBlock: (block) => blocks.push(block),
			onSample: ({ leafId, sourceId, incomingDirection, payload }) => {
				whenTold();
				told.push(JSON.stringify([leafId, sourceId, incomingDirection, payload]));
			},
			onMoments({ leafId, sourceId, moments: own, bands }) {
				moments++;
				deposits.push({ leafId, sourceId, moments: own, bands: Array.from(bands ?? []) });
			},
		}),
	);
	light.ask(GATHER_BATCHES, samples, { reflectedSamples: 2 });
	await finish(light);
	return { light, told, deposits, blocks, moments: () => moments };
}

/** Planes as a GPU has them before its first block: the cells of the integral, and nothing else. */
function seededPlanes(
	input: Awaited<ReturnType<typeof east>>,
	light: GatheredLight,
	samples: number,
) {
	const cells = light.cellIds.length;
	const quantum = 2 ** 30;
	const paths = [...input.sheets.byPath.keys()];
	const noteWords = 4 + 4 * paths.length;
	const planes = new BigInt64Array(input.sources.length * GATHERED_PLANE.values * cells);
	const notes = new Uint32Array(input.sources.length * 16 * noteWords);
	const owner = light.setup;
	const seeds = drainSteps(
		ownedSeedSteps(
			openGatherBlocks(input.ctx.scene, input.sheets, owner),
			owner,
			input.sources.map(() => samples),
		),
	);
	const device = {
		queue: {
			writeBuffer: (to: ArrayBufferView, at: number, data: ArrayBufferView) =>
				new Uint8Array(to.buffer).set(
					new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
					at,
				),
		},
	} as unknown as GpuDevice;
	writeOwnedSeeds(
		device,
		{ planes: planes as unknown as GpuBuffer, notes: notes as unknown as GpuBuffer },
		seeds,
		{
			cells,
			planesFrom: [0, 1, 2].map((s) => s * GATHERED_PLANE.values * cells),
			quanta: input.sources.map(() => quantum),
			noteWords,
			sheetPaths: paths,
		},
	);
	let reads = 0;
	const empty = () => ({
		lit: new Float64Array(2 * GATHER_BATCHES),
		queries: 0,
		sheetLit: new Float64Array(3 * GATHER_BATCHES * paths.length),
	});
	return {
		reads: () => reads,
		planes: {
			sheetPaths: paths,
			failed: () => false,
			notes: async () => (reads++, input.sources.map(() => ({ direct: empty(), reflected: empty() }))),
			read: async (source: number) => {
				reads++;
				const from = source * GATHERED_PLANE.values * cells;
				return Float64Array.from(
					planes.subarray(from, from + GATHERED_PLANE.values * cells),
					(value) => Number(value) / quantum,
				);
			},
		} as unknown as GatheredPlanes,
	};
}

/** Planes full of light of both sources, direct and reflected, with moments and notes. */
function filledPlanes(input: Awaited<ReturnType<typeof east>>, light: GatheredLight): GatheredPlanes {
	const sheetPaths = [...input.sheets.byPath.keys()];
	const some = (count: number, seed: number) => Float64Array.from({ length: count }, (_, i) => ((i * 7919 + seed) % 101) / 8);
	const notes = (seed: number) => ({ lit: some(2 * GATHER_BATCHES, seed), queries: 100 + seed, sheetLit: some(3 * GATHER_BATCHES * sheetPaths.length, seed) });
	return {
		sheetPaths,
		failed: () => false,
		notes: async () => input.sources.map((_, s) => ({ direct: notes(s), reflected: notes(s + 10) })),
		read: async (source: number) => some(GATHERED_PLANE.values * light.cellIds.length, 3 * source + 1),
	} as unknown as GatheredPlanes;
}

/** The largest difference between two arrays, over the largest value of the second. */
function apart(a: ArrayLike<number>, b: ArrayLike<number>): number {
	let [most, off] = [1e-30, 0];
	for (let i = 0; i < b.length; i++) {
		most = Math.max(most, Math.abs(b[i]!));
		off = Math.max(off, Math.abs(a[i]! - b[i]!));
	}
	return a.length === b.length ? off / most : Infinity;
}

function expectSame(mine: GatheredLight, fresh: GatheredLight) {
	for (const id of fresh.sourceIds) {
		const [a, b] = [mine.read(id)!, fresh.read(id)!];
		expect(a.samplesPerCell).toBe(b.samplesPerCell);
		expect(apart(a.density, b.density)).toBeLessThan(1e-12);
		expect(apart(a.batches.sums, b.batches.sums)).toBeLessThan(1e-12);
		expect(apart(a.flux, b.flux)).toBeLessThan(1e-12);
		expect(apart(a.covariance!.flat(), b.covariance!.flat())).toBeLessThan(1e-9);
		if (b.shown) expect(apart(a.shown!, b.shown)).toBeLessThan(1e-12);
		const evidence = (field: typeof a) =>
			[field.evidence, ...[...field.sheetEvidence.values()]].flatMap((batches) =>
				batches.flatMap((e) => [e.positiveRoots, e.absoluteTotal, e.maxAbsolute]),
			);
		expect([...a.sheetEvidence.keys()].sort()).toEqual([...b.sheetEvidence.keys()].sort());
		expect(apart(evidence(a), evidence(b))).toBeLessThan(1e-12);
		expect([...a.unwatchedSheets]).toEqual([...b.unwatchedSheets]);
		expect(mine.unresolvedOf(id)).toBe(fresh.unresolvedOf(id));
	}
}

const covers = (request: GatherRequest, cell: number) => request.from <= cell && cell < request.to;

describe('light through a fallback', () => {
	it.each([16, 128])('counts each cell once when a block comes back, at %i samples', async (samples) => {
		const input = await east();
		const fresh = await gather(input, samples, null);
		const mine = await gather(
			input,
			samples,
			(request) => request.source === 0 && request.batch === null && covers(request, OWNED_CELL),
		);
		expect(ownedCellsOf(mine.light.setup).has(0, OWNED_CELL)).toBe(true);
		expect(mine.light.away).toBe(true);
		expect(mine.light.kept).toBe(false);
		const device = seededPlanes(input, mine.light, samples);
		expect(await mine.light.bringHere(device.planes)).toBe(true);
		expect(device.reads()).toBe(0);
		expectSame(mine.light, fresh.light);
		// What U receives is what it receives afresh, each sample once.
		expect([...mine.told].sort()).toEqual([...fresh.told].sort());
		expect(mine.moments()).toBe(0);
		// Asking again adds nothing.
		expect(await mine.light.bringHere(device.planes)).toBe(true);
		expect(mine.light.away).toBe(false);
		expectSame(mine.light, fresh.light);
		input.dispose();
	});

	it('gathers again what stayed when only a reflected batch came back, without the planes', async () => {
		const input = await east();
		const fresh = await gather(input, 16, null);
		const mine = await gather(input, 16, (request) => request.batch === 3);
		expect(await mine.light.bringHere(null)).toBe(true);
		expectSame(mine.light, fresh.light);
		expect([...mine.told].sort()).toEqual([...fresh.told].sort());
		input.dispose();
	});

	it('says that light is lost when all of it stayed and its planes are gone, or when stopped', async () => {
		const input = await east();
		const all = await gather(input, 16, () => false);
		expect(all.light.kept).toBe(true);
		expect(await all.light.bringHere(null)).toBe(false);
		const mixed = await gather(input, 16, (request) => request.batch === 3);
		expect(await mixed.light.bringHere(null, () => true)).toBe(false);
		input.dispose();
	});

	it('goes on where it was stopped, until all light is here once', async () => {
		const input = await east();
		const fresh = await gather(input, 128, null);
		const mine = await gather(input, 128, (request) => request.batch === 3);
		let stops = 0;
		for (let patience = 1; ; patience *= 2) {
			let asked = 0;
			if (await mine.light.bringHere(null, () => ++asked > patience)) break;
			stops++;
			// What is here is a part, and says so.
			expect(mine.light.away).toBe(true);
		}
		expect(stops).toBeGreaterThan(1);
		expect(mine.light.away).toBe(false);
		expectSame(mine.light, fresh.light);
		expect([...mine.told].sort()).toEqual([...fresh.told].sort());
		// Each block that stayed was gathered again once, and that work is told.
		const again = mine.blocks.filter((block) => block.again);
		expect(again).toHaveLength(mine.blocks.filter(({ viaHelper }) => viaHelper).length);
		expect(again.every(({ viaHelper, elapsedMs }) => !viaHelper && elapsedMs > 0)).toBe(true);
		input.dispose();
	});

	it('takes the light of each source out of the planes once, though reading them fails between', async () => {
		const input = await east();
		const whole = await gather(input, 16, () => false);
		const mine = await gather(input, 16, () => false);
		const planes = filledPlanes(input, whole.light);
		expect(await whole.light.bringHere(planes)).toBe(true);
		const failing = (source: number) => ({ ...planes, read: async (own: number) => (own === source ? null : planes.read(own)) }) as GatheredPlanes;
		expect(await mine.light.bringHere(failing(1))).toBe(false);
		expect(mine.light.away).toBe(true);
		expect(await mine.light.bringHere(null)).toBe(false);
		expect(await mine.light.bringHere({ ...planes, notes: async () => null } as GatheredPlanes)).toBe(false);
		// Two at once are one after the other.
		expect(await Promise.all([mine.light.bringHere(planes), mine.light.bringHere(planes)])).toEqual([true, true]);
		expectSame(mine.light, whole.light);
		expect(mine.deposits).toEqual(whole.deposits);
		expect(new Set(mine.deposits.map(({ sourceId }) => sourceId)).size).toBe(input.sources.length);
		expect(mine.light.work.queries).toBe(whole.light.work.queries);
		input.dispose();
	});

	it('takes nothing from planes that failed, and keeps nothing that it took before it knew', async () => {
		const input = await east();
		const sources = input.sources.length;
		/** Planes of a GPU that reports a fault once `after` of them were read; its data still looks fine. */
		const faulty = (own: GatheredLight, after: number) => {
			let reads = 0;
			const planes = filledPlanes(input, own);
			return { ...planes, failed: () => reads >= after, read: (source: number) => (reads++, planes.read(source)) } as GatheredPlanes;
		};
		for (let after = 0; after <= sources; after++) {
			const mine = await gather(input, 16, () => false);
			expect(await mine.light.bringHere(faulty(mine.light, after))).toBe(false);
			expect(mine.light.away).toBe(true);
			// Where nothing was added yet, sound planes still serve; else what is here cannot be told apart.
			expect(await mine.light.bringHere(filledPlanes(input, mine.light))).toBe(after <= 1);
		}
		input.dispose();
	});

	it('gives up light of planes that fail between two tries, whatever the next one brings', async () => {
		const input = await east();
		const whole = await gather(input, 16, () => false);
		expect(await whole.light.bringHere(filledPlanes(input, whole.light))).toBe(true);
		/** One source of the first planes is here, and the second did not come. Nobody knows of a fault. */
		const half = async () => {
			const mine = await gather(input, 16, () => false);
			const sound = filledPlanes(input, mine.light);
			const gpu = { failed: false };
			const first = {
				...sound,
				failed: () => gpu.failed,
				read: async (source: number) => (source === 1 ? null : sound.read(source)),
			} as GatheredPlanes;
			expect(await mine.light.bringHere(first)).toBe(false);
			const added = mine.deposits.length;
			expect(added).toBeGreaterThan(0);
			expect(added).toBeLessThan(whole.deposits.length);
			return { ...mine, sound, first, gpu, added };
		};
		const silent = (own: GatheredPlanes) => ({ ...own, notes: async () => null }) as GatheredPlanes;

		// Without a fault other planes of the same light go on where the first ones ended.
		const healthy = await half();
		expect(await healthy.light.bringHere(silent(healthy.first))).toBe(false);
		expect(await healthy.light.bringHere(null)).toBe(false);
		expect(await healthy.light.bringHere(healthy.sound)).toBe(true);
		expectSame(healthy.light, whole.light);
		expect(healthy.deposits).toEqual(whole.deposits);

		type Half = Awaited<ReturnType<typeof half>>;
		const tries: Record<string, (own: Half) => (GatheredPlanes | null)[]> = {
			'other planes at once': ({ sound }) => [sound],
			'planes that say nothing, then others': ({ first, sound }) => [silent(first), sound],
			'others that say nothing, then sound ones': ({ sound }) => [silent(sound), sound],
			'no planes, then others': ({ sound }) => [null, sound],
		};
		for (const [name, planesOf] of Object.entries(tries)) {
			const mine = await half();
			mine.gpu.failed = true;
			for (const planes of [...planesOf(mine), mine.sound])
				expect(await mine.light.bringHere(planes), name).toBe(false);
			expect(mine.light.away, name).toBe(true);
			expect(mine.deposits, name).toHaveLength(mine.added);
		}

		// The report comes while others answer: before their notes, with them, and after their light.
		const during: Record<string, (own: Half) => Partial<GatheredPlanes>> = {
			'null notes': ({ gpu }) => ({ notes: async () => ((gpu.failed = true), null) }),
			notes: ({ gpu, sound }) => ({ notes: () => ((gpu.failed = true), sound.notes()) }),
			light: ({ gpu, sound }) => ({ read: (source) => ((gpu.failed = true), sound.read(source)) }),
		};
		for (const [name, over] of Object.entries(during)) {
			const mine = await half();
			expect(await mine.light.bringHere({ ...mine.sound, ...over(mine) } as GatheredPlanes), name).toBe(false);
			expect(await mine.light.bringHere(mine.sound), name).toBe(false);
			expect(mine.deposits, name).toHaveLength(mine.added);
		}
		input.dispose();
	});

	it('reads nothing of light that is away, partly here, spoiled or let go of', async () => {
		const input = await east();
		const ids = input.sources.map(({ sourceId }) => sourceId);
		const readable = (light: GatheredLight) => ids.filter((id) => light.read(id) !== null);
		const mine = await gather(input, 16, () => false);
		const sound = filledPlanes(input, mine.light);
		const gpu = { failed: false };
		const planes = { ...sound, failed: () => gpu.failed } as GatheredPlanes;
		// All of it is with the GPU: zeros here are not its light.
		expect([mine.light.sound, readable(mine.light)]).toEqual([false, []]);
		// One source is here and the others are not.
		expect(await mine.light.bringHere({ ...planes, read: async (source: number) => (source === 1 ? null : planes.read(source)) } as GatheredPlanes)).toBe(false);
		expect([mine.light.sound, readable(mine.light)]).toEqual([false, []]);
		expect(await mine.light.bringHere(planes)).toBe(true);
		expect([mine.light.sound, readable(mine.light)]).toEqual([true, ids]);
		// The fault is told when all is here, between that and the reading.
		gpu.failed = true;
		expect([mine.light.sound, readable(mine.light)]).toEqual([false, []]);

		const own = await gather(input, 16, null);
		expect(readable(own.light)).toEqual(ids);
		own.light.release();
		expect([own.light.sound, readable(own.light)]).toEqual([false, []]);
		input.dispose();
	});

	it('does not try again after its light was half added', async () => {
		const input = await east();
		let left = Number.POSITIVE_INFINITY;
		const mine = await gather(input, 16, (request) => request.batch === 3, () => {
			if (--left === 0) throw new Error('no room');
		});
		left = 5;
		await expect(mine.light.bringHere(null)).rejects.toThrow('no room');
		expect(await mine.light.bringHere(null)).toBe(false);
		input.dispose();
	});

	it('counts a block once when the GPU answers after this thread computed it', async () => {
		const input = await east();
		const fresh = await gather(input, 16, null);
		const late: (() => void)[] = [];
		const slow: GatherHelper = {
			// It takes every block, and answers for the ones over the owned cell when all is over.
			room: Number.MAX_SAFE_INTEGER,
			gather: (request) =>
				request.source === 0 && request.batch === null && covers(request, OWNED_CELL)
					? new Promise((resolve) => late.push(() => resolve(KEPT)))
					: Promise.resolve(KEPT),
		};
		const mine = await gather(input, 16, null, undefined, slow);
		expect(late.length).toBeGreaterThan(0);
		expect(mine.light.kept).toBe(false);
		for (const answer of late) answer();
		await new Promise((resolve) => setTimeout(resolve));
		expect(await mine.light.bringHere(null)).toBe(true);
		expectSame(mine.light, fresh.light);
		expect([...mine.told].sort()).toEqual([...fresh.told].sort());
		input.dispose();
	});
});
