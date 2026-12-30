/**
 * G4 · CP3C.2 a fault of the GPU that is told of only after it has solved the light.
 *
 * The solve reads gathered light where the GPU keeps it, and watches only for faults of its own time.
 * What went wrong while that light was gathered may be reported later still, when a field that looks
 * whole has already come back.
 */
import { Mesh, PlaneGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import type { ResidentLight, ResidentLightSolver } from '$lib/render/gpu-photons/resident-light';
import type { GatherBlock } from '$lib/render/g4/gather-block';
import { GATHER_BATCHES } from '$lib/render/g4/gathered-light';
import {
	GATHERED_PLANE,
	type GatheredPlanes,
	type ResidentPhotonLight,
	type SolveHelp,
} from '$lib/render/g4/solve-help';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { mirrorScene } from './stage-6a-fixtures';
import { residentLightOf } from './ws6-correct/resident-light-fixture';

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

type Gpu = {
	failed: boolean;
	solved: number;
	/** Holds on the light that was solved, those of the solver that keeps it included. */
	held: number;
	read: number;
	judged: number;
	/** Told when the CPU begins to reconstruct what it was brought. */
	smoothing?: () => void;
};

/** A GPU that keeps all light. `solve` is what its solver makes of it. */


function helpOf(gpu: Gpu, solve: (light: ResidentLight) => Awaited<ReturnType<ResidentLightSolver['solve']>>): SolveHelp {
	let cells = 0;
	let sources = 0;
	const notes = () => ({ lit: new Float64Array(2 * GATHER_BATCHES), queries: 0, sheetLit: new Float64Array(0) });
	const planes = (): GatheredPlanes => ({
		device: {} as GatheredPlanes['device'],
		buffer: {} as GatheredPlanes['buffer'],
		cells,
		sheetPaths: [],
		at: Array.from({ length: sources }, (_, s) => ({ from: s * GATHERED_PLANE.values * cells, count: GATHERED_PLANE.values * cells, quantum: 1 })),
		failed: () => gpu.failed,
		notes: async () => (gpu.failed ? null : Array.from({ length: sources }, () => ({ direct: notes(), reflected: notes() }))),
		async read() {
			gpu.read++;
			return gpu.failed ? null : new Float64Array(GATHERED_PLANE.values * cells).fill(1 / 8, 0, 24 * cells);
		},
		letGo() {},
	});
	const light = {
		get cells() {
			return cells;
		},
		pages: new Map(),
		// Whoever takes the solve for good asks for these next.
		get tallies(): never {
			gpu.judged++;
			throw new Error('judged');
		},
		gone: false,
		letGo: () => (gpu.held--, null),
	} as unknown as ResidentLight;
	/** The light that the solver keeps to go on from, and whether its sources failed. */
	let kept: (() => boolean) | null = null;
	return {
		beginSolve: () => ({
			refused: () => null,
			gathersOnDevice: () => true,
			gather: (setup) => void (sources = setup.sources.length),
			gathered: planes,
			trace: () => {},
			gatherers: () => [{ alone: true, room: Number.MAX_SAFE_INTEGER, gather: async () => KEPT }],
			tracers: () => [],
			smoothers: () => (gpu.smoothing?.(), []),
			end: () => {},
			lightSolver: async () => ({
				async solve({ failed }: Parameters<ResidentLightSolver['solve']>[0]) {
					gpu.solved++;
					expect(failed!()).toBe(false);
					// It is kept before the fault is told, so what the solver asked for itself was sound.
					const found = solve(light);
					if (!found || 'refused' in found) return found;
					gpu.held += 2;
					kept = failed!;
					return found;
				},
				dropFailed() {
					if (kept?.()) light.letGo();
					kept = null;
				},
			}) as unknown as ResidentLightSolver,
			residentPhotons: ({ mesh, replicates }) => {
				cells = mesh.cells.filter((cell) => cell.isLeaf).length;
				const traceSource = async ({ sourceId, rootsPerReplicate, firstOrdinal = 0 }: { sourceId: string; rootsPerReplicate: number; firstOrdinal?: number }) =>
					residentLightOf({ sourceId, rootsPerReplicate, firstOrdinal }, mesh, replicates);
				return {
					ready: Promise.resolve(true),
					accepts: () => true,
					traceSource,
					async traceLight(input) {
						const own = await traceSource(input);
						return { ...own, kept: { letGo() {} }, mirror: async () => own } as unknown as ResidentPhotonLight;
					},
					end: () => {},
				};
			},
		}),
	};
}

/** The first look at a floor under a frosted pane, whose light all stays with that GPU. */
async function look(
	solve: (light: ResidentLight, gpu: Gpu) => Awaited<ReturnType<ResidentLightSolver['solve']>>,
	smoothing?: (gpu: Gpu) => void,
) {
	const fixture = await mirrorScene({ noMirror: true });
	const pane = new Mesh(new PlaneGeometry(1.5, 1.5), createThinPaneMaterial({ colour: '#ffffff', roughness: 0.3 }).material);
	pane.uuid = 'pane';
	pane.position.set(0.5, 0, 1);
	fixture.floor.add(pane);
	await fixture.world.install();
	fixture.host.installed(fixture.world.take());
	const epoch = fixture.epoch();
	const job = fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true });
	expect((await fixture.host.run(1, epoch, fixture.d1Job())).status).toBe('published');
	const common = { scene: fixture.world.scene, d1: fixture.host, epoch, job, stopped: () => false };
	const planned = await allocateCausticProductionPlan({ ...common, observers: {}, id: 2 });
	if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 1000));
	const gpu: Gpu = { failed: false, solved: 0, held: 0, read: 0, judged: 0 };
	if (smoothing) gpu.smoothing = () => smoothing(gpu);
	const opened = await openCausticContinuation({
		...common,
		observers: { helpers: helpOf(gpu, (light) => solve(light, gpu)) },
		job: { ...job, ws6Allocation: planned.allocation },
		id: 3,
		continuationId: 'late-fault',
		plan: planned.plan,
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 1000));
	const { milestones } = planned.plan;
	const outcome = await opened.continuation
		.runStep({ step: 0, ranges: milestones[0]!.ranges, finalSeal: milestones.length === 1 })
		.catch((error: Error) => error);
	opened.continuation.release('disposed');
	return { gpu, outcome };
}

const labelsOf = (outcome: Awaited<ReturnType<typeof look>>['outcome']) => {
	if (outcome instanceof Error || !('report' in outcome) || !outcome.report) throw outcome;
	return outcome.report.labels;
};

describe('a fault that is told of after the GPU solved its light', () => {
	it('lets go of that solve, with the solver that kept it, and publishes nothing', async () => {
		const { gpu, outcome } = await look((light, own) => {
			own.failed = true;
			return light;
		});
		expect(outcome).toMatchObject({ status: 'withheld', reason: 'gathered-light-lost' });
		expect(labelsOf(outcome)).toContain('resident-light-brought:gathered-failed');
		expect(labelsOf(outcome)).not.toContain('gpu-resident-light');
		expect(gpu).toMatchObject({ solved: 1, held: 0, judged: 0 });
	}, 60_000);

	it('is all that stands between that solve and its use', async () => {
		const { gpu, outcome } = await look((light) => light);
		expect(outcome).toBeInstanceOf(Error);
		expect(gpu).toMatchObject({ solved: 1, judged: 1, read: 0 });
	}, 60_000);

	it('also stops the light that the CPU would go on with, which it takes from a sound GPU', async () => {
		const sound = await look(() => ({ refused: 'busy' }));
		expect(sound.outcome).toMatchObject({ status: 'published' });
		expect(labelsOf(sound.outcome)).toContain('resident-light-brought:busy');
		expect(sound.gpu.read).toBeGreaterThan(0);
		const { outcome } = await look((_, gpu) => ((gpu.failed = true), { refused: 'busy' }));
		expect(outcome).toMatchObject({ status: 'withheld', reason: 'gathered-light-lost' });
	}, 60_000);

	it('also stops light that was brought here whole before the fault was told', async () => {
		let told = 0;
		const { gpu, outcome } = await look(
			() => ({ refused: 'busy' }),
			(own) => {
				// The planes were read by now, and the field is being made of them.
				if (own.read > 0) told++;
				own.failed ||= own.read > 0;
			},
		);
		expect(told).toBeGreaterThan(0);
		expect(gpu.read).toBeGreaterThan(0);
		expect(outcome).toMatchObject({ status: 'withheld', reason: 'gathered-light-lost' });
	}, 60_000);
});
