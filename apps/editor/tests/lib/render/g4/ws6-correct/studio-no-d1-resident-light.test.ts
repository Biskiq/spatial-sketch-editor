/**
 * G4 · skyless (`studio-no-d1`) regression coverage for resident GPU light.
 *
 * Exercises the real production `openCausticContinuation` + `runStep` route
 * with `route: 'studio-no-d1'` and a GPU-resident `ResidentLight` returned from
 * `lightSolver()`, ensuring the host retrieves GPU pages (`own.late.fill()`)
 * before `buildStudioWorldReadback` reads cells on the CPU.
 */
import { describe, expect, it } from 'vitest';
import type {
	LightPage,
	ResidentLight,
	ResidentLightSolver,
	SourceTallies,
} from '$lib/render/gpu-photons/resident-light';
import { PAGE } from '$lib/render/gpu-photons/wgsl/resident-light';
import type { ResidentPhotonLight, ResidentPhotonSession, SolveHelp } from '$lib/render/g4/solve-help';
import { createWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { lateSolveIn, lateSolveOf } from '$lib/render/g4/resident-solve';
import { openWs6TerminalTargetsSteps } from '$lib/render/g4/ws6-terminal-checks';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
import { mirrorScene } from '../stage-6a-fixtures';
import { residentLightOf } from './resident-light-fixture';

type ReadMode = 'ok' | 'fail' | 'cancel-during-read' | 'pre-filled-consumer';

function createStubResidentLight(
	input: Parameters<ResidentLightSolver['solve']>[0],
	options: {
		readonly mode: ReadMode;
		readonly onReadStart?: (sourceId: string) => Promise<void> | void;
		readonly counters: { readCalls: number; letGoCalls: number; holders: number };
	},
): ResidentLight {
	const cells = input.areasM2.length;
	const pages = new Map<string, LightPage>();
	const tallies = new Map<string, SourceTallies>();
	for (const src of input.sources) {
		pages.set(src.sourceId, {
			runs: [null, null as never],
			places: new Uint32Array(cells),
			placed: null as never,
			checks: [0, 1, 2].map((lane) => ({
				lane,
				ok: true,
				massBefore: 1,
				massAfter: 1,
				massRelativeError: 0,
				maxComponentMassDrift: 0,
				residualInf: 0,
				minValue: 0,
			})),
			origin: null as never,
		});
		const kept = Math.min(3, input.slots.length) * input.replicates;
		const photons = new Float64Array(kept);
		photons.fill(0.25);
		tallies.set(src.sourceId, {
			photons,
			gathered: null,
			planar: null,
			variance: new Float32Array(input.slots.length),
			gatheredScale: new Float32Array(input.slots.length),
		});
	}
	let holders = 1;
	options.counters.holders = holders;
	const light: ResidentLight = {
		device: null as never,
		cells,
		pages,
		tallies,
		irradiance: null as never,
		noise: input.noise ? 0.01 : null,
		work: { field: cells, moments: 0, kept: 0, written: cells, dark: 0, noise: 0 },
		bytes: 0,
		get gone() {
			return holders === 0;
		},
		get alone() {
			return holders === 1;
		},
		hold() {
			if (holders > 0) {
				holders++;
				options.counters.holders = holders;
			}
		},
		letGo() {
			if (holders > 0) {
				holders--;
				options.counters.holders = holders;
				if (holders === 0) options.counters.letGoCalls++;
			}
			return null;
		},
		show: async () => false,
		shown: null,
		readCells: async () => null,
		takeAlong: () => {},
		regained: async () => null,
		readShown: async () => null,
		readIrradiance: async () => new Float32Array(cells * 3),
		async read(sourceId: string) {
			options.counters.readCalls++;
			await options.onReadStart?.(sourceId);
			if (options.mode === 'fail') return null;
			const out = new Float32Array(cells * PAGE.stride);
			for (let c = 0; c < cells; c++) {
				out[c * PAGE.stride] = 0.25;
				out[c * PAGE.stride + 1] = 0.25;
				out[c * PAGE.stride + 2] = 0.25;
			}
			return out;
		},
	};
	return light;
}

async function runStudioResidentScenario(mode: ReadMode) {
	const fixture = await mirrorScene({ twoSources: false });
	const epoch = fixture.epoch();
	const capacity = createOpticalCapacity({ gpu: 1 << 28, cpu: 1 << 28 });
	const counters = { readCalls: 0, letGoCalls: 0, holders: 0, lightBroughtCalls: 0 };
	let stopFlag = false;
	const stopped = () => stopFlag;

	const lastLightRef: { current: ResidentLight | null } = { current: null };
	const solver: ResidentLightSolver = {
		async solve(input) {
			const built = createStubResidentLight(input, {
				mode,
				counters,
				onReadStart:
					mode === 'cancel-during-read'
						? async () => {
								stopFlag = true;
								await new Promise((resolve) => setTimeout(resolve, 5));
							}
						: undefined,
			});
			lastLightRef.current = built;
			return built;
		},
		dropFailed() {},
		status: () => ({
			mappedBytes: 0,
			mapCount: 0,
			work: { field: 0, moments: 0, kept: 0, written: 0, dark: 0, noise: 0 },
		}),
		clear() {},
	};

	const photonState = { ended: 0, kept: 0 };
	const help: SolveHelp = {
		beginSolve: () => ({
			refused: () => null,
			gather: () => {},
			trace: () => {},
			gatherers: () => [],
			tracers: () => [],
			smoothers: () => [],
			end: () => {},
			lightSolver: async () => solver,
			residentPhotons: ({ mesh, replicates }) => {
				const traceSource: ResidentPhotonSession['traceSource'] = async ({
					sourceId,
					rootsPerReplicate,
					firstOrdinal = 0,
					scored,
					stopped: s,
				}) => {
					if (s()) return null;
					const own = { sourceId, rootsPerReplicate, firstOrdinal };
					return {
						...residentLightOf(own, mesh, replicates),
						...(scored
							? {
									scored: {
										key: scored.key,
										lit: [],
										counts: new Uint32Array(),
										notes: null,
										stride: 0,
										loose: new Uint32Array(),
										cellIds: scored.cellIds,
									},
								}
							: {}),
					};
				};
				return {
					ready: Promise.resolve(true),
					accepts: () => true,
					traceSource,
					async traceLight(input) {
						const light = await traceSource(input);
						if (!light) return null;
						photonState.kept++;
						let held = true;
						const letGo = () => {
							if (held) photonState.kept--;
							held = false;
						};
						return { ...light, kept: { letGo }, mirror: async () => light } as unknown as ResidentPhotonLight;
					},
					end: () => void photonState.ended++,
				};
			},
		}),
	};

	const job = {
		...fixture.causticJob({
			rootsPerReplicate: 8192,
			cellSizeM: 0.5,
			maxLeaves: 4096,
			pathBudgets: true,
		}),
		route: 'studio-no-d1' as const,
	};
	const common = { scene: fixture.world.scene, d1: fixture.host, epoch, job };
	const planned = await allocateCausticProductionPlan({ ...common, id: 1, stopped: () => false });
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	const { sources, replicateCount, partitionRefinement, terminalTargets } = planned.plan;
	const oneLook = createWs6ProductionPlan({
		sources,
		replicateCount,
		oneLook: true,
		...(partitionRefinement ? { partitionRefinement } : {}),
		...(terminalTargets
			? { terminalTargets: drainSteps(openWs6TerminalTargetsSteps(terminalTargets))! }
			: {}),
	});
	if (!oneLook.ok) throw new Error(oneLook.message);

	const opened = await openCausticContinuation({
		...common,
		id: 2,
		stopped,
		observers: {
			helpers: help,
			capacity,
			onLightBrought: () => {
				counters.lightBroughtCalls++;
			},
		},
		continuationId: `studio-no-d1-${mode}`,
		plan: oneLook.plan,
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));

	const [milestone] = oneLook.plan.milestones;
	const outcome = await opened.continuation.runStep({
		step: 0,
		ranges: milestone!.ranges,
		finalSeal: true,
		d1Id: 2,
		stopped,
	});
	opened.continuation.release('done');
	return {
		outcome,
		counters,
		capacity,
		photonState,
		lastLight: lastLightRef.current,
		sourceCount: sources.length,
	};
}

describe('studio-no-d1 with GPU-resident light', () => {
	it('retrieves GPU light before CPU readback and publishes cleanly', async () => {
		const { outcome, counters, capacity, photonState, sourceCount } =
			await runStudioResidentScenario('ok');
		expect(outcome.status).toBe('published');
		if (outcome.status !== 'published') return;
		expect(outcome.report.route).toBe('studio-no-d1');
		expect(outcome.report.labels).toContain('studio-no-d1');
		expect(counters.readCalls).toBe(sourceCount);
		expect(counters.lightBroughtCalls).toBe(1);
		// Releasing the published field releases the copied host light and ResidentLight.
		expect(lateSolveIn(outcome.candidate.field)).toBeNull(); // already filled
		expect(photonState.kept).toBe(0);
		expect(capacity.stats().byClass['job-scratch']).toEqual({ gpu: 0, cpu: 0 });
	}, 60_000);

	it('withholds safely as studio-light-lost and releases without stale publication when retrieval fails', async () => {
		const { outcome, counters, capacity, photonState, lastLight } =
			await runStudioResidentScenario('fail');
		expect(outcome).toMatchObject({ status: 'withheld', reason: 'studio-light-lost' });
		expect(counters.readCalls).toBeGreaterThan(0);
		expect(counters.letGoCalls).toBe(1);
		expect(lastLight?.gone).toBe(true);
		expect(photonState.kept).toBe(0);
		expect(capacity.stats().used).toEqual({ gpu: 0, cpu: 0 });
	}, 60_000);

	it('cancels cleanly during retrieval and releases without stale publication', async () => {
		const { outcome, counters, capacity, photonState, lastLight } =
			await runStudioResidentScenario('cancel-during-read');
		expect(outcome.status).toBe('cancelled');
		expect(counters.readCalls).toBeGreaterThan(0);
		expect(counters.letGoCalls).toBe(1);
		expect(lastLight?.gone).toBe(true);
		expect(photonState.kept).toBe(0);
		expect(capacity.stats().used).toEqual({ gpu: 0, cpu: 0 });
	}, 60_000);

	it('does not perform redundant GPU retrieval when LateSolve is already filled', async () => {
		const counters = { readCalls: 0, letGoCalls: 0, holders: 0 };
		const capacity = createOpticalCapacity({ gpu: 1 << 20, cpu: 1 << 20 });
		const light = createStubResidentLight(
			{
				names: ['c0', 'c1'],
				areasM2: [1, 1],
				replicates: 8,
				signed: [false, false, false],
				sources: [{ sourceId: 's0' } as never],
				slots: [{ cells: [0, 1], channel: 0 }],
				noise: false,
				stopped: () => false,
			},
			{ mode: 'ok', counters },
		);
		let copies = 0;
		const late = lateSolveOf(light, capacity, () => copies++);
		expect(late.filled).toBe(false);
		expect(await late.fill()).toBe(true);
		expect(late.filled).toBe(true);
		expect(counters.readCalls).toBe(1);
		expect(copies).toBe(1);
		// Second fill is a no-op with zero additional GPU reads.
		expect(await late.fill()).toBe(true);
		expect(counters.readCalls).toBe(1);
		expect(copies).toBe(1);
		late.letGo();
		expect(light.gone).toBe(true);
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
	});
});
