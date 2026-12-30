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
) {
	const told: string[] = [];
	let moments = 0;
	const device: GatherHelper = {
		alone: true,
		room: Number.MAX_SAFE_INTEGER,
		gather: async (request) => (back!(request) ? null : KEPT),
	};
	const light = drainSteps(
		createGatheredLightSteps({
			...input,
			helpers: () => (back ? [device] : []),
			onSample: ({ leafId, sourceId, incomingDirection, payload }) =>
				told.push(JSON.stringify([leafId, sourceId, incomingDirection, payload])),
			onMoments: () => moments++,
		}),
	);
	light.ask(GATHER_BATCHES, samples, { reflectedSamples: 2 });
	await finish(light);
	return { light, told, moments: () => moments };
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
});
