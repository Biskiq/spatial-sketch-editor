/** WS6 · the paths of the next look, traced while this one is reconstructed. */
import { describe, expect, it, vi } from 'vitest';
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

type Asked = Parameters<typeof residentLightOf>[0];
type Behaviour = {
	/** Told before it answers; `null` gives nothing, an error fails. */
	readonly answer?: (asked: Asked, call: number) => 'light' | 'nothing' | 'fault';
	readonly onAsk?: (asked: Asked) => void;
	/** The light stays where it was traced until somebody asks for it. */
	readonly stays?: boolean;
	/** Owners that get no room. */
	readonly refuse?: RegExp;
};

/** Stands in for the GPU. What it adds up are eighths, so prefixes merge bit for bit. */
function resident({ answer, onAsk, stays }: Behaviour) {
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
			...(stays ? { lightSolver: async () => null } : {}),
			residentPhotons: ({ mesh, replicates }) => {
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
					ready: Promise.resolve(true),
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

async function open(behaviour: Behaviour, stopped = () => false, early?: 'fits' | 'other-aims') {
	const fixture = await mirrorScene({ twoSources: true });
	expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
	const epoch = fixture.epoch();
	const capacity = createOpticalCapacity();
	const charged = new Set<string>();
	const reserve = capacity.reserve;
	capacity.reserve = (owner, ...rest) => {
		if (behaviour.refuse?.test(owner)) return null;
		charged.add(owner);
		return reserve(owner, ...rest);
	};
	const common = {
		scene: fixture.world.scene,
		d1: fixture.host,
		epoch,
		job: fixture.causticJob({ rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true }),
	};
	const planned = await allocateCausticProductionPlan({ ...common, id: 2, stopped: () => false });
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	const { sources, replicateCount, partitionRefinement, terminalTargets } = planned.plan;
	const again = createWs6ProductionPlan({
		sources,
		replicateCount,
		twoLooks: true,
		...(partitionRefinement ? { partitionRefinement } : {}),
		...(terminalTargets ? { terminalTargets: drainSteps(openWs6TerminalTargetsSteps(terminalTargets))! } : {}),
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
	if (begun) await vi.waitFor(() => expect(gpu.asked).toHaveLength(sources.length), 20_000);
	const adopted = begun ? await begun.adopt(opening) : null;
	if (begun && !adopted) await begun.end();
	const opened = adopted ?? (await openCausticContinuation(opening));
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
	expect(capacity.stats().used.cpu).toBeGreaterThan(0);
	const { continuation } = opened;
	const [first, final] = again.plan.milestones;
	return {
		gpu,
		adopted: adopted !== null,
		capacity,
		charged,
		continuation,
		first: () => continuation.runStep({ step: 0, ranges: first!.ranges, finalSeal: false }),
		final: () => continuation.runStep({ step: 1, ranges: final!.ranges, finalSeal: true }),
	};
}

const fieldOf = (outcome: Awaited<ReturnType<Awaited<ReturnType<typeof open>>['final']>>) => {
	if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
	return outcome.candidate.field;
};

async function solve(behaviour: Behaviour, early?: 'fits' | 'other-aims') {
	const run = await open(behaviour, undefined, early);
	const first = fieldOf(await run.first());
	const asked = run.gpu.asked.length;
	const final = fieldOf(await run.final());
	run.continuation.release('disposed');
	return { ...run, first, final, askedByFirst: asked };
}

describe('the next look, traced ahead', () => {
	it('is the light of a look traced in its turn, whether it came or was refused', async () => {
		const served = await solve({});
		// Every root once: the first look, and what only the second one adds.
		const later = served.gpu.asked.filter(({ firstOrdinal }) => firstOrdinal > 0);
		expect(later.length).toBeGreaterThan(0);
		expect(new Set(served.gpu.asked.map((own) => JSON.stringify(own))).size).toBe(served.gpu.asked.length);
		expect(served.askedByFirst).toBeGreaterThan(served.gpu.asked.length - later.length);
		expect(served.first).not.toEqual(served.final);
		const seen = new Set<string>();
		const refused = await solve({
			answer: ({ sourceId, firstOrdinal }) => {
				const key = `${sourceId}|${firstOrdinal}`;
				if (firstOrdinal === 0 || seen.has(key)) return 'light';
				seen.add(key);
				return 'nothing';
			},
		});
		expect(refused.gpu.asked.length).toBeGreaterThan(served.gpu.asked.length);
		expect(refused.first).toEqual(served.first);
		expect(refused.final).toEqual(served.final);
		// The session has one set of buffers.
		for (const { gpu, capacity } of [served, refused]) {
			expect(gpu.state).toMatchObject({ ended: 1, tracing: 0, together: 1, kept: 0 });
			expect(capacity.stats().used.cpu).toBe(0);
		}
	}, 120_000);

	it('lets everything go when the solve ends while it runs', async () => {
		let over = false;
		const run = await open({ onAsk: ({ firstOrdinal }) => void (over ||= firstOrdinal > 0) }, () => over);
		const outcome = await run.first();
		expect(over).toBe(true);
		expect(outcome.status).toBe('cancelled');
		run.continuation.release('disposed');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(run.gpu.state).toMatchObject({ ended: 1, tracing: 0 });
		expect(run.gpu.asked.filter(({ firstOrdinal }) => firstOrdinal > 0)).toHaveLength(1);
		expect(run.capacity.stats().used.cpu).toBe(0);
	}, 60_000);

	it('tells of a fault once that look is asked for, and not the one before', async () => {
		const run = await open({ answer: ({ firstOrdinal }) => (firstOrdinal > 0 ? 'fault' : 'light') });
		expect((await run.first()).status).toBe('published');
		const outcome = await run.final().catch((error: Error) => ({ status: 'threw', reason: error.message }));
		expect(outcome.status).not.toBe('published');
		run.continuation.release('disposed');
		expect(run.capacity.stats().used.cpu).toBe(0);
	}, 60_000);
});

describe('the roots that lit each goal', () => {
	const unproven = (outcome: Awaited<ReturnType<Awaited<ReturnType<typeof open>>['final']>>) =>
		JSON.stringify('report' in outcome ? outcome.report.labels : []).includes('scored-roots-capacity-refused');

	it('are charged while they are counted, and given back with the solve', async () => {
		const run = await open({ stays: true });
		await run.first();
		const final = await run.final();
		expect(unproven(final)).toBe(false);
		expect([...run.charged]).toEqual(expect.arrayContaining(['g4-scored-table', 'g4-scored-roots']));
		run.continuation.release('disposed');
		expect(run.capacity.stats().used.cpu).toBe(0);
	}, 60_000);

	it.each([/g4-scored-table/, /g4-scored-roots/])(
		'are not counted without room (%s): the light is the same, and says so',
		async (refuse) => {
			const [full, short] = [await open({ stays: true }), await open({ stays: true, refuse })];
			await full.first();
			await short.first();
			const [own, other] = [await full.final(), await short.final()];
			expect(fieldOf(other)).toEqual(fieldOf(own));
			expect(unproven(other)).toBe(true);
			for (const run of [full, short]) {
				run.continuation.release('disposed');
				expect(run.capacity.stats().used.cpu).toBe(0);
			}
		},
		60_000,
	);
});

describe('the first look, begun before the plan is made', () => {
	it('is the light of a look begun after it, and no root is traced twice', async () => {
		const [after, before] = [await solve({ stays: true }), await solve({ stays: true }, 'fits')];
		expect(before.adopted).toBe(true);
		expect(before.gpu.asked).toEqual(after.gpu.asked);
		expect(before.first).toEqual(after.first);
		expect(before.final).toEqual(after.final);
		expect(before.gpu.state).toMatchObject({ ended: 1, tracing: 0, together: 1, kept: 0 });
		expect(before.capacity.stats().used.cpu).toBe(0);
		// Roots traced under the plan are counted by goal, also where a look was traced without one.
		const planned = after.gpu.asked.filter(({ firstOrdinal }) => firstOrdinal > 0).length;
		expect(planned).toBeGreaterThan(0);
		expect(before.gpu.state.counted).toHaveLength(planned);
	}, 120_000);

	it('makes way for a new solve when the plan aims otherwise', async () => {
		const [after, before] = [await solve({ stays: true }), await solve({ stays: true }, 'other-aims')];
		expect(before.adopted).toBe(false);
		expect(before.first).toEqual(after.first);
		expect(before.final).toEqual(after.final);
		expect(before.gpu.state).toMatchObject({ ended: 2, tracing: 0, kept: 0 });
		expect(before.capacity.stats().used.cpu).toBe(0);
	}, 120_000);
});
