/** A WS6 continuation of the real scene host, with a stand-in for the GPU that answers as it is told. */
import { expect, vi } from 'vitest';
import type { ResidentPhotonLight, ResidentPhotonSession, SolveHelp } from '$lib/render/g4/solve-help';
import { createWs6ProductionPlan, WS6_BASE_ROOTS } from '$lib/render/g4/ws6-allocation';
import {
	allocateCausticProductionPlan,
	beginCausticLook,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { openWs6TerminalTargetsSteps } from '$lib/render/g4/ws6-terminal-checks';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
import { mirrorScene } from '../stage-6a-fixtures';
import { residentLightOf } from './resident-light-fixture';
import { createStubResidentLight } from './stub-resident-light';

type Asked = Parameters<typeof residentLightOf>[0];
type Begun = Parameters<NonNullable<ReturnType<NonNullable<SolveHelp['beginSolve']>>['residentPhotons']>>[0];
export type Behaviour = {
	/** Told before it answers; `null` gives nothing, an error fails. */
	readonly answer?: (asked: Asked, call: number) => 'light' | 'nothing' | 'fault';
	readonly onAsk?: (asked: Asked) => void;
	/** The light stays where it was traced until somebody asks for it. */
	readonly stays?: boolean;
	/** It is solved there too, by a stand-in. */
	readonly solves?: boolean;
	/** When its session is open; at once without one. Told what it was begun with. */
	readonly ready?: (input: Begun) => Promise<boolean>;
	/** Owners that get no room. */
	readonly refuse?: RegExp;
	/** Whether this one gets no room, counted from the first that the continuation asks for. */
	readonly refuseAt?: (call: number, owner: string) => boolean;
};

/** Stands in for the GPU. What it adds up are eighths, so prefixes merge bit for bit. */
function resident({ answer, onAsk, stays, solves, ready }: Behaviour) {
	const counters = { readCalls: 0, letGoCalls: 0, holders: 0 };
	const solver = solves
		? {
				solve: async (input: Parameters<typeof createStubResidentLight>[0]) =>
					createStubResidentLight(input, { mode: 'ok', counters }),
				dropFailed() {},
				status: () => ({
					mappedBytes: 0,
					mapCount: 0,
					work: { field: 0, moments: 0, kept: 0, written: 0, dark: 0, noise: 0 },
				}),
				clear() {},
			}
		: null;
	const asked: Asked[] = [];
	const state = { ended: 0, tracing: 0, together: 0, kept: 0, counted: [] as string[] };
	const help: SolveHelp = {
		beginSolve: () => ({
			refused: () => null,
			gather: () => {},
			trace: () => {},
			gatherers: () => [],
			tracers: () => [],
			smoothers: () => [],
			end: () => {},
			...(stays ? { lightSolver: async () => solver } : {}),
			residentPhotons: (begun) => {
				const { mesh, replicates } = begun;
				const traceSource: ResidentPhotonSession['traceSource'] = async ({ sourceId, rootsPerReplicate, firstOrdinal = 0, scored, stopped }) => {
					const own = { sourceId, rootsPerReplicate, firstOrdinal };
					asked.push(own);
					if (scored) state.counted.push(`${sourceId}|${firstOrdinal}`);
					onAsk?.(own);
					state.together = Math.max(state.together, ++state.tracing);
					await new Promise((resolve) => setTimeout(resolve, 5));
					state.tracing--;
					const kind = answer?.(own, asked.length) ?? 'light';
					if (kind === 'fault') throw new Error('device-lost');
					if (kind === 'nothing' || stopped()) return null;
					return {
						...residentLightOf(own, mesh, replicates),
						...(scored
							? { scored: { key: scored.key, lit: [], counts: new Uint32Array(), notes: null, stride: 0, loose: new Uint32Array(), cellIds: scored.cellIds } }
							: {}),
					};
				};
				return {
					ready: ready?.(begun) ?? Promise.resolve(true),
					accepts: () => true,
					traceSource,
					...(stays
						? {
								async traceLight(input: Parameters<typeof traceSource>[0]) {
									const light = await traceSource(input);
									if (!light) return null;
									state.kept++;
									let held = true;
									const letGo = () => {
										if (held) state.kept--;
										held = false;
									};
									return { ...light, kept: { letGo }, mirror: async () => light } as unknown as ResidentPhotonLight;
								},
							}
						: {}),
					end: () => void state.ended++,
				};
			},
		}),
	};
	return { help, asked, state };
}

/** As `open`, and tells an opening that failed instead of throwing. */
export async function tryOpen(behaviour: Behaviour, stopped = () => false, early?: 'fits' | 'other-aims' | 'base') {
	const fixture = await mirrorScene({ twoSources: true });
	expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
	const epoch = fixture.epoch();
	const capacity = createOpticalCapacity();
	const charged = new Set<string>();
	const reserve = capacity.reserve;
	let calls = 0;
	let refusals = 0;
	capacity.reserve = (owner, ...rest) => {
		calls++;
		if (behaviour.refuse?.test(owner) || behaviour.refuseAt?.(calls, owner)) {
			refusals++;
			return null;
		}
		charged.add(owner);
		return reserve(owner, ...rest);
	};
	const common = {
		scene: fixture.world.scene,
		d1: fixture.host,
		epoch,
		job: {
			...fixture.causticJob({
				rootsPerReplicate: 8192,
				cellSizeM: 0.5,
				maxLeaves: 4096,
				pathBudgets: true,
			}),
			// The stand-in solves no coupling.
			...(behaviour.solves ? { route: 'studio-no-d1' as const } : {}),
		},
	};
	const planned = await allocateCausticProductionPlan({ ...common, id: 2, stopped: () => false });
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	const { sources, replicateCount, partitionRefinement, terminalTargets } = planned.plan;
	const again = createWs6ProductionPlan({
		sources,
		replicateCount,
		twoLooks: true,
		...(partitionRefinement ? { partitionRefinement } : {}),
		// A plan with goals needs the records of its base's roots, which the stand-in does not write.
		...(terminalTargets && early !== 'base'
			? { terminalTargets: drainSteps(openWs6TerminalTargetsSteps(terminalTargets))! }
			: {}),
	});
	if (!again.ok) throw new Error(again.message);
	const gpu = resident(behaviour);
	const opening = {
		...common,
		id: 3,
		stopped,
		observers: { helpers: gpu.help, capacity },
		continuationId: 'ahead',
		plan: again.plan,
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	};
	const look = createWs6ProductionPlan({
		sources: sources.map(({ sourceId, aims }) => ({
			sourceId,
			targetRoots: WS6_BASE_ROOTS,
			exponent: 0,
			...(aims && early !== 'other-aims' ? { aims } : {}),
		})),
		replicateCount,
		oneLook: true,
		...(partitionRefinement ? { partitionRefinement } : {}),
	});
	if (!look.ok) throw new Error(look.message);
	const begun = early && beginCausticLook({ ...opening, plan: look.plan });
	// All of the first look is asked for before anybody has the plan.
	// A look that found no room asks the GPU for nothing.
	if (begun)
		await vi.waitFor(
			() => expect(refusals > 0 || gpu.asked.length === sources.length).toBe(true),
			20_000,
		);
	// A base goes on from its look alone, and is given the whole plan later.
	const asBase = early === 'base';
	const adopted = begun
		? await begun.adopt(asBase ? { ...opening, plan: look.plan, provisional: true } : opening)
		: null;
	if (begun && !adopted) await begun.end();
	const opened = adopted ?? (await openCausticContinuation(opening));
	const [first, final] = again.plan.milestones;
	const told = { scene: fixture.world.scene, gpu, adopted: adopted !== null, capacity, charged, calls: () => calls };
	if (!opened.ok) return { ok: false as const, outcome: opened.outcome, ...told };
	expect(capacity.stats().used.cpu).toBeGreaterThan(0);
	const { continuation } = opened;
	return {
		ok: true as const,
		...told,
		continuation,
		/** The plan that the base is extended to. */
		whole: again.plan,
		first: () => continuation.runStep({ step: 0, ranges: first!.ranges, finalSeal: false }),
		final: () => continuation.runStep({ step: 1, ranges: final!.ranges, finalSeal: true }),
		base: () =>
			continuation.runStep({
				step: 0,
				ranges: look.plan.milestones[0]!.ranges,
				finalSeal: false,
			}),
		/** As the job that brings the whole plan does; `over` says that this job was stopped. */
		extend: (over: () => boolean) =>
			continuation.extend({ ...opening, plan: again.plan, stopped: over }),
	};
}

export async function open(...asked: Parameters<typeof tryOpen>) {
	const run = await tryOpen(...asked);
	if (!run.ok) throw new Error(JSON.stringify(run.outcome));
	return run;
}

export const fieldOf = (outcome: Awaited<ReturnType<Awaited<ReturnType<typeof open>>['final']>>) => {
	if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
	return outcome.candidate.field;
};

export async function solve(behaviour: Behaviour, early?: 'fits' | 'other-aims') {
	const run = await open(behaviour, undefined, early);
	const first = fieldOf(await run.first());
	const asked = run.gpu.asked.length;
	const final = fieldOf(await run.final());
	run.continuation.release('disposed');
	return { ...run, first, final, askedByFirst: asked };
}
