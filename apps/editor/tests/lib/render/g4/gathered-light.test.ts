/** G4 Stage 6b WS8 · gathered light does not depend on who computes its blocks. */
import { describe, expect, it } from 'vitest';
import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import { createGatheredLightSteps, type GatherHelper } from '$lib/render/g4/gathered-light';
import {
	eachGathered,
	openGatherBlocks,
	type GatherBlock,
	type GatherRequest,
	type GatherSamples,
} from '$lib/render/g4/gather-block';
import type { GatheredDeposit } from '$lib/render/g4/production-u-store';
import { projectSpectralBundle } from '$lib/render/g4/wavelength-lanes';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { gatherSheetsSteps, isGatheredSource, newGatherWork } from '$lib/render/g4/receiver-gather';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { createTileHelpers } from '$lib/render/transport/tile-helpers';
import { lateWorker } from './late-worker';

/** Cells along each side of the floor. */
const N = 24;
const gloss: SurfaceShading = {
	rho: [0.6, 0.4, 0.2],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.6,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

/** A glossy floor and wall under a frosted skylight, with the sun and a sky above it. */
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
		{ project: 'gathered', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	expect(scene.install(captured.update).status).toBe('installed');
	const { admitted } = admitForwardSources([
		{
			kind: 'distant',
			sourceId: 'sun',
			cone: { kind: 'cone', direction: [0.36, 0.8, 0.48], angularRadius: 0.01 },
			irradiance: [90, 80, 60],
			calibration: 'exact-normal-irradiance',
		},
		{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [3, 4, 5] } },
	]);
	const materials = [...scene.occurrences.values()].flatMap((o) => o.materials);
	const matte = materials.find((m) => m?.surface.kind === 'opaque')!.id;
	const cells = Array.from({ length: N * N }, (_, k) => {
		const [i, j] = [k % N, Math.floor(k / N)];
		const at = (a: number, b: number): [number, number] => [(a * 2) / N - 1, (b * 2) / N - 1];
		return {
			cellId: `c${String(k).padStart(4, '0')}`,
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
		sheets: drainSteps(gatherSheetsSteps(scene)),
		sources: admitted.filter(isGatheredSource),
		seed: 5,
		shadingByMaterialId: new Map([[matte, gloss]]),
		reflected: { sourceIds: new Set(['sun']), shading: new Map([[floor.uuid, gloss]]) },
	};
}
type Room = Awaited<ReturnType<typeof room>>;
const lightOf = (input: Room) => drainSteps(createGatheredLightSteps(input));

async function gather(
	input: Room,
	helpers?: () => readonly GatherHelper[],
	options?: Parameters<ReturnType<typeof lightOf>['ask']>[2],
) {
	const samples: GatheredDeposit[] = [];
	const opening = createGatheredLightSteps({
		...input,
		onSample: (deposit) => samples.push(deposit),
		...(helpers ? { helpers } : {}),
	});
	const light = drainSteps(opening);
	light.ask(8, 2, options);
	const steps = light.finishSteps();
	for (let step = steps.next(); !step.done; step = steps.next())
		await new Promise((resolve) => setTimeout(resolve));
	return { fields: light.sourceIds.map((id) => light.read(id)), samples, work: light.work };
}

describe('gathered light', () => {
	it('is the same whoever computes its blocks', async () => {
		const input = await room();
		const alone = await gather(input);
		expect(alone.fields.map((field) => field?.samplesPerCell)).toEqual([16, 16]);
		for (const field of alone.fields) expect(Math.max(...field!.density)).toBeGreaterThan(0);
		expect(new Set(alone.samples.map((s) => s.sourceId))).toEqual(new Set(['sun', 'sky']));
		// Every cell lies on the floor and looks up.
		expect(alone.samples.every((s) => String(s.shadingNormal) === '0,1,0')).toBe(true);

		// Real workers' code, answering late and out of order; the second one leaves half-way.
		let asked = 0;
		const spawn = () =>
			lateWorker(
				(message) => message.kind === 'gather-block' && asked++,
				() => asked % 3,
			);
		const capacity = createOpticalCapacity();
		const pool = createTileHelpers({ spawn, capacity });
		const setup = drainSteps(createGatheredLightSteps(input)).setup;
		const task = pool.beginSolve(input.ctx.scene, null, () => {});
		task.gather(setup);
		while (task.gatherers().length < 2) await new Promise((resolve) => setTimeout(resolve));
		expect(capacity.stats().used.cpu).toBeGreaterThan(0);
		let leaving = 6;
		const helped = await gather(input, () => {
			const [first, second] = task.gatherers();
			if (!first || !second) return first ? [first] : [];
			return [
				first,
				{
					get room() {
						return second.room;
					},
					gather: (request: GatherRequest): Promise<GatherBlock | null> =>
						leaving-- > 0 ? second.gather(request) : Promise.resolve(null),
				},
			];
		});
		expect(asked).toBeGreaterThan(6);
		expect(helped.fields).toEqual(alone.fields);
		expect(helped.samples).toEqual(alone.samples);
		task.end();
		pool.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('tells the U receivers as much light as it draws when it is seen directly and reflected at unequal counts', async () => {
		const input = await room();
		const options = { distantSamples: 7, reflectedSamples: 3 };
		const whole = await gather(input, undefined, options);
		const power = (samples: readonly GatheredDeposit[], source: string) => {
			const by = new Map<string, number>();
			for (const { leafId, sourceId, payload } of samples)
				if (sourceId === source && payload.kind === 'spectral-bundle')
					by.set(leafId, (by.get(leafId) ?? 0) + projectSpectralBundle(payload)[1]);
			return by;
		};
		for (const field of whole.fields) {
			const own = power(whole.samples, field!.source.sourceId);
			let [most, off] = [0, 0];
			for (let k = 0; k < N * N; k++) {
				// One count per source divides all of it, and what eye paths see for themselves is not told.
				const drawn = (field!.density[3 * k + 1]! - (field!.direct?.[3 * k + 1] ?? 0)) * field!.samplesPerCell;
				most = Math.max(most, drawn);
				off = Math.max(off, Math.abs(drawn - (own.get(`c${String(k).padStart(4, '0')}`) ?? 0)));
			}
			expect(most).toBeGreaterThan(0);
			expect(off).toBeLessThan(1e-9 * most);
		}
		// More looks at the reflected light change its noise and not its amount.
		const [sun, denser] = [whole, await gather(input, undefined, { distantSamples: 7, reflectedSamples: 24 })].map(
			({ fields }) => fields.find((field) => field!.source.sourceId === 'sun')!.density.reduce((sum, v) => sum + v, 0),
		);
		expect(Math.abs(denser! / sun! - 1)).toBeLessThan(0.05);
		// A helper that leaves in the middle of the sun: what it did stays, the rest is computed here.
		let asked = 0;
		const blocks = openGatherBlocks(input.ctx.scene, input.sheets, lightOf(input).setup);
		const half = await gather(
			input,
			() => [
				{
					room: asked < 5 ? 1 : 0,
					gather: async (request: GatherRequest) => (++asked < 4 ? drainSteps(blocks.steps(request)) : null),
				},
			],
			options,
		);
		expect(asked).toBeGreaterThanOrEqual(4);
		expect(half.fields).toEqual(whole.fields);
		expect(half.samples).toEqual(whole.samples);
	});

	it('says when some of it is still elsewhere, whoever gathered the rest', async () => {
		const input = await room();
		const light = drainSteps(
			createGatheredLightSteps({
				...input,
				helpers: () => [
					{
						room: 1,
						alone: true,
						gather: async (request: GatherRequest) =>
							request.from === 0
								? null
								: ({ kept: true, work: newGatherWork() } as unknown as GatherBlock),
					},
				],
			}),
		);
		expect(light.away).toBe(false);
		light.ask(8, 2);
		const steps = light.finishSteps();
		for (let step = steps.next(); !step.done; step = steps.next())
			await new Promise((resolve) => setTimeout(resolve));
		expect([light.away, light.kept]).toEqual([true, false]);
		light.release();
	});

	it('is the same from samples that were taken elsewhere', async () => {
		const input = await room();
		const setup = drainSteps(createGatheredLightSteps(input)).setup;
		const blocks = openGatherBlocks(input.ctx.scene, input.sheets, setup);
		const source = setup.sources.findIndex(({ kind }) => kind === 'sky');
		const [from, to] = [100, 300];
		const request = { source, from, to, samples: 4, batches: 1, batch: null, visit: 0 };
		const own = drainSteps(blocks.steps(request));
		const taken: { cell: number; sample: Parameters<Parameters<typeof eachGathered>[1]> }[] = [];
		eachGathered(own, (...sample) => taken.push({ cell: sample[0], sample }));
		expect(taken.length).toBeGreaterThan(50);
		const starts = Uint32Array.from({ length: to - from + 1 }, (_, i) =>
			taken.filter(({ cell }) => cell < from + i).length,
		);
		const samples: GatherSamples = {
			work: own.work,
			starts,
			payload: (k) => taken[k]!.sample[1],
			direction: (k) => taken[k]!.sample[2],
		};
		const rebuilt = drainSteps(blocks.fromSamples(request, samples));
		// `eachGathered` carries sample payloads and directions (not draw/sheet grouping metadata).
		expect(rebuilt.sums).toEqual(own.sums);
		expect(rebuilt.shown).toEqual(own.shown);
		expect(rebuilt.flux).toEqual(own.flux);
		expect(rebuilt.cells).toEqual(own.cells);
		expect(rebuilt.light).toEqual(own.light);
		expect(rebuilt.work).toEqual(own.work);
	});
});
