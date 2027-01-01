/**
 * G4 · light that the solver keeps to go on from, when a fault of what it was made of is told late.
 *
 * Every light that is solved stays with the solver after everybody let go of it. A device that goes on
 * after an error tells nobody but those who watch, so a light has to be asked about its sources before
 * it is kept, and again before anything goes on from it.
 */
import { describe, expect, it } from 'vitest';
import { createResidentLightSolver, type ResidentLight, type ResidentSourceLight } from '$lib/render/gpu-photons/resident-light';
import type { ResidentFieldGpuOps } from '$lib/render/gpu-photons/resident-field-gpu';
import type { GpuNeumannReconstructor, PackedGpuNeumannOperator } from '$lib/render/gpu-photons/resident-reconstruct-gpu';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

const CELLS = 2;
const REPLICATES = 8;
/** Two cells apart from one another. */
const operator: PackedGpuNeumannOperator = {
	operatorKey: 'two',
	cellCount: CELLS,
	edgeCount: 0,
	maxTerms: 1,
	allSeriesEligible: true,
	ineligibleComponentIndices: [],
	rowStart: new Uint32Array(CELLS + 1),
	colIdx: new Uint32Array(),
	colWeightDf: new Float32Array(),
	ownWeightDf: new Float32Array(2 * CELLS),
	cellTauDf: new Float32Array(2 * CELLS),
	cellAreaDf: new Float32Array(2 * CELLS),
	cellComp: Uint32Array.of(0, 1),
	compCount: CELLS,
	compCellStart: Uint32Array.of(0, 1, 2),
	compCellIdx: Uint32Array.of(0, 1),
	compTermsDf: new Float32Array(),
	compTermCounts: Uint32Array.of(1, 1),
};

async function setup() {
	const fake = fakeDevice();
	const capacity = createOpticalCapacity({ gpu: 2 ** 24, cpu: 2 ** 24 });
	const during = { solve: () => {} };
	const ops = {
		device: fake.device,
		scope: () => ops,
		sure: async () => true,
		unpackLight: async () => (during.solve(), true),
	} as unknown as ResidentFieldGpuOps;
	// Its device keeps no light, so nothing here is ever reconstructed.
	const reconstructor = { device: fake.device } as unknown as GpuNeumannReconstructor;
	const solver = await createResidentLightSolver(fake.device, ops, reconstructor, capacity);
	const source: ResidentSourceLight = {
		sourceId: 'sun',
		photons: [{ kept: { device: fake.device, leafQ: 1, momentQ: 1 } as never, settled: null as never, rootsPerReplicate: 16 }],
		gathered: null,
		planar: null,
		extraMoments: null,
		fieldOperator: operator,
		momentOperator: operator,
	};
	return {
		...fake,
		capacity,
		solver,
		during,
		solve: (failed?: () => boolean) =>
			solver.solve({
				names: ['a', 'b'],
				areasM2: [1, 1],
				replicates: REPLICATES,
				signed: [false, false, false],
				sources: [source],
				slots: [0, 1, 2].map((channel) => ({ cells: [0, 1], channel })),
				noise: false,
				stopped: () => false,
				...(failed ? { failed } : {}),
			}),
		/** Bytes that are charged once all that was let go of has retired. */
		async held() {
			for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
			return capacity.held().gpu;
		},
		buffers: () => fake.alive.size,
	};
}
const lightOf = (found: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['solve']>>): ResidentLight => {
	if (!found || 'refused' in found) throw new Error(found?.refused ?? 'stopped');
	return found;
};

describe('light that the solver keeps', () => {
	it('stays when its sources are sound, also after everybody let go of it', async () => {
		const { solver, solve, held } = await setup();
		const light = lightOf(await solve(() => false));
		light.letGo();
		solver.dropFailed();
		expect(light.gone).toBe(false);
		expect(await held()).toBeGreaterThan(0);
		solver.clear();
		expect(light.gone).toBe(true);
		expect(await held()).toBe(0);
	});

	it('is none at all when the fault was told while it was solved', async () => {
		const { during, solve, held, buffers } = await setup();
		let failed = false;
		during.solve = () => (failed = true);
		expect(await solve(() => failed)).toEqual({ refused: 'gathered-failed' });
		expect(await held()).toBe(0);
		expect(buffers()).toBe(0);
	});

	it('goes when the fault is told after it, at once or before the next solve', async () => {
		for (const told of ['at once', 'by the next solve'] as const) {
			const { solver, solve, held, buffers } = await setup();
			let failed = false;
			const light = lightOf(await solve(() => failed));
			// Whoever asked for it lets go, as a session does; the solver still holds it.
			light.letGo();
			expect(light.gone).toBe(false);
			failed = true;
			if (told === 'at once') {
				solver.dropFailed();
				expect(await held()).toBe(0);
				expect(buffers()).toBe(0);
			}
			const next = lightOf(await solve());
			expect(light.gone).toBe(true);
			next.letGo();
			solver.clear();
			expect(await held()).toBe(0);
		}
	});

	it('answers for the light that it went on from', async () => {
		const { solver, during, solve, held } = await setup();
		let failed = false;
		const first = lightOf(await solve(() => failed));
		first.letGo();
		// The second gathers nothing itself, and is kept under the watch of the first.
		const second = lightOf(await solve());
		second.letGo();
		// Told while a third goes on from both: it is refused, and neither is left to the next.
		during.solve = () => (failed = true);
		expect(await solve()).toEqual({ refused: 'gathered-failed' });
		during.solve = () => {};
		solver.dropFailed();
		expect([first.gone, second.gone]).toEqual([true, true]);
		expect(await held()).toBe(0);
	});

	it('is not written to a World that goes while there is room to be made', async () => {
		for (const goes of [false, true]) {
			const { device, log, solver, solve, held, buffers } = await setup();
			const light = lightOf(await solve());
			const before = buffers();
			const target = device.createBuffer({ size: 64, usage: 0 });
			const name = (target as unknown as { name: string }).name;
			let gone = false;
			log.length = 0;
			const shown = light.show({
				target,
				cellsAt: 0,
				bandsAt: 0,
				cells: new Uint32Array(8),
				matte: new Float32Array(2),
				bandWorth: new Float32Array(2),
				gains: {},
				gone: () => gone,
			});
			if (goes) {
				gone = true;
				target.destroy();
			}
			expect(await shown).toBe(!goes);
			expect(log.some((line) => line.startsWith('group') && line.includes(name))).toBe(!goes);
			if (!goes) target.destroy();
			expect(buffers()).toBe(before);
			light.letGo();
			solver.clear();
			expect(await held()).toBe(0);
		}
	});

	it('is not taken from those who still hold it', async () => {
		const { solver, solve, held } = await setup();
		let failed = false;
		const light = lightOf(await solve(() => failed));
		failed = true;
		solver.dropFailed();
		expect(light.gone).toBe(false);
		light.letGo();
		expect(await held()).toBe(0);
	});

	it('releases workshop CPU readback charge immediately while retaining GPU charge until confirmed retirement', async () => {
		const { device, capacity, solver, solve } = await setup();
		const pendingRetirements: (() => void)[] = [];
		device.queue.onSubmittedWorkDone = () =>
			new Promise<void>((resolve) => {
				pendingRetirements.push(resolve);
			});

		const light = lightOf(await solve());
		light.letGo();
		solver.clear();

		// Queue retirement is blocked: workshop staging buffers were already unmapped and destroyed,
		// so CPU job-scratch must be 0 while GPU job-scratch stays charged until retirement.
		expect(pendingRetirements.length).toBeGreaterThan(0);
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(0);
		expect(capacity.stats().byClass['job-scratch'].gpu).toBeGreaterThan(0);

		for (const finish of pendingRetirements.splice(0)) finish();
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
	});

	it('keeps GPU charge on unconfirmed retirement until device loss, with CPU charge already zero', async () => {
		const { device, lose, capacity, solver, solve } = await setup();
		device.queue.onSubmittedWorkDone = () => Promise.reject(new Error('queue-stalled'));

		const light = lightOf(await solve());
		light.letGo();
		solver.clear();
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));

		// Unconfirmed retirement retains GPU bytes until the device ends, while host CPU is already 0.
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(0);
		expect(capacity.stats().byClass['job-scratch'].gpu).toBeGreaterThan(0);

		lose({ reason: 'destroyed' });
		for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
	});
});
