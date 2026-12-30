/** CP3C.2 · what a brighter or dimmer light keeps: its moments, the pilots' verdict and the budget's. */
import { describe, expect, it } from 'vitest';
import { WS6_FIELD_NOISE_TARGET, validWs6FieldPilot, scaleWs6FieldPilot, ws6DominantSource, ws6FieldTargetsUnder, ws6GainAllocation, ws6MostRoots, ws6PilotSignal, ws6PlanAllocation, ws6ShortfallReason, type Ws6FieldPilot } from '$lib/render/g4/ws6-field-targets';
import { allocateCausticProductionPlan, openCausticContinuation } from '$lib/render/g4/ws6-caustic-continuation';
import { createCausticRelightableStore } from '$lib/render/g4/relightable-store';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { mirrorScene } from './stage-6a-fixtures';
import { ws6RetainedNoise } from '$lib/render/g4/receiver-bandwidth';
import { variabilityFromRetainedStatistics, type RetainedSourceMoment } from '$lib/render/g4/relightable-store';
import { evaluateWs6TerminalChecks, type Ws6TerminalTargets } from '$lib/render/g4/ws6-terminal-checks';

const BASE = 32_768;
const CAP = 131_072;
/** Raw noise that the reconstruction of `roots` brings to the target for a signal of 1. */
const allowed = (roots: number) => (WS6_FIELD_NOISE_TARGET ** 2 / ws6RetainedNoise(roots)) * roots;
const pilot = (sky: number, sun: number, products: readonly number[]): Ws6FieldPilot => ({
	sources: [
		{ sourceId: 'sky', meanWork: 1, rootNoise: sky, broad: false },
		{ sourceId: 'sun', meanWork: 1, rootNoise: sun, broad: false },
	],
	products,
});

describe('allocation of kept light under new gains', () => {
	it('weighs the noise by squared gains and the light by the products of the sources', () => {
		const own = pilot(1, 1, [4, 1, 1, 9]);
		expect(ws6PilotSignal(own)).toBe(15);
		expect(ws6PilotSignal(own, { sky: 1.5 })).toBeCloseTo(2.25 * 4 + 2 * 1.5 + 9, 12);
		expect(ws6PilotSignal(own, { sky: 0 })).toBe(9);
		// Gains one after another weigh as their product at once.
		const [first, then] = [{ sky: 1.5, sun: 0.5 }, { sky: 2, sun: 3 }];
		const at = scaleWs6FieldPilot(own, first);
		expect(at.sources.map(({ rootNoise }) => rootNoise)).toEqual([2.25, 0.25]);
		expect(at.products).toEqual([9, 0.75, 0.75, 2.25]);
		expect(ws6PilotSignal(at, then)).toBeCloseTo(ws6PilotSignal(own, { sky: 3, sun: 1.5 }), 12);
	});

	it('keeps the roots when every source changes alike', () => {
		const own = pilot(allowed(BASE) * 1.5, 0, [1, 0, 0, 0]);
		expect(ws6FieldTargetsUnder(own, CAP, { sky: 3, sun: 3 })).toEqual(ws6FieldTargetsUnder(own, CAP));
	});

	it('asks for a new design only once the noisy source outshines what its roots allow', () => {
		// The sun carries the light and the sky the noise.
		const own = pilot(allowed(BASE) * 0.9, 0, [0.01, 0, 0, 0.99]);
		const kept = { sky: BASE, sun: BASE };
		expect(ws6GainAllocation(own, kept, CAP, {})).toEqual({ short: [], capped: [] });
		expect(ws6GainAllocation(own, kept, CAP, { sky: 1.5 })).toEqual({ short: ['sky'], capped: [] });
		// Without room for more roots there is nothing to design, only a shortfall to tell.
		expect(ws6GainAllocation(own, kept, BASE, { sky: 1.5 })).toEqual({ short: [], capped: ['sky'] });
	});

	it('still says of a reused plan that the budget kept a source from its target', () => {
		const source = (sourceId: string) => ({ sourceId, targetRoots: BASE, targetPerReplicate: BASE / 8, sparse: false, unresolvedFlags: [] });
		const under = (...planReasons: string[]) =>
			ws6PlanAllocation({ planKey: 'k', sources: [source('sun'), source('sky')], unresolvedFlags: [], planReasons } as never, 'relight-reused', { leaves: 1, bytes: 1 });
		const capped = under('unresolved-discovery', ws6ShortfallReason('sky'));
		expect(capped.sources.map((own) => [own.sourceId, own.budgetCapped])).toEqual([['sky', true], ['sun', false]]);
		expect(capped.budgetCapped).toBe(true);
		expect(under('unresolved-discovery').budgetCapped).toBe(false);
	});

	it('raises the ceiling of the one source that makes most of the noise, and only where the field misses', () => {
		const loud = allowed(CAP) * 2;
		expect(ws6DominantSource(pilot(loud, loud / 10, [1, 0, 0, 0]), CAP)).toBe('sky');
		expect(ws6DominantSource(pilot(loud, loud, [1, 0, 0, 0]), CAP)).toBeNull();
		expect(ws6DominantSource(pilot(allowed(CAP) * 0.9, 0, [1, 0, 0, 0]), CAP)).toBeNull();
		const budget = { replicates: 8, rootsPerReplicate: CAP / 8 };
		expect([1, 4].map((dominantRootsScale) => ws6MostRoots({ ...budget, dominantRootsScale }))).toEqual([CAP, 4 * CAP]);
		expect(ws6MostRoots(budget)).toBe(CAP);
		// Kept light that was given more is not short of it, nor capped by what the others may have.
		const own = pilot(allowed(CAP) * 1.5, 0, [1, 0, 0, 0]);
		expect(ws6GainAllocation(own, { sky: 2 ** 24, sun: BASE }, CAP, {})).toEqual({ short: [], capped: [] });
		// Where a design may give the loudest source more, kept light below that is short of it.
		const kept = { sky: CAP, sun: BASE };
		expect(ws6GainAllocation(own, kept, CAP, {})).toEqual({ short: [], capped: ['sky'] });
		expect(ws6GainAllocation(own, kept, CAP, {}, 4 * CAP)).toEqual({ short: ['sky'], capped: [] });
	});

	it('takes no pilots that do not add up', () => {
		const valid = (own: unknown, sourceIds = ['sun', 'sky']) => validWs6FieldPilot(own, sourceIds);
		const own = pilot(1, 1, [1, 0, 0, 1]);
		expect(valid(own)).toBe(true);
		expect(valid(pilot(1, 1, [1, 0, 0]))).toBe(false);
		expect(valid(pilot(Number.NaN, 1, [1, 0, 0, 1]))).toBe(false);
		expect(valid(undefined)).toBe(false);
		// Pilots of one source twice, or of other sources than the plan has, say nothing of the plan.
		const named = (...ids: string[]) => ({ ...own, sources: own.sources.map((source, i) => ({ ...source, sourceId: ids[i]! })) });
		expect(valid(named('moon', 'moon'))).toBe(false);
		expect(valid(named('sun', 'sun'))).toBe(false);
		expect(valid(named('sun', 'moon'))).toBe(false);
		expect(valid(own, ['sun', 'sky', 'moon'])).toBe(false);
	});
});

describe('statistics of kept light under new gains', () => {
	const covariance = [[4, 1, 0.5], [1, 3, -0.25], [0.5, -0.25, 2]];
	const moment = (sourceId: string): RetainedSourceMoment => ({
		sourceId,
		roots: 8,
		baseGain: 1,
		integratedFluxBase: [10, 20, 30],
		integratedCovarianceBase: covariance,
		covarianceEstimator: 'joint',
		covarianceSamplingLaw: null,
	});

	it('scales the sky by 1.5 and its variance by 2.25, channels together, and leaves the sun alone', () => {
		const statistics = [moment('sky'), moment('sun')];
		const design = { replicates: 8, rootsPerReplicate: 4096 };
		const before = variabilityFromRetainedStatistics(statistics, design)!;
		const after = variabilityFromRetainedStatistics(statistics, design, { sky: 1.5, sun: 1 })!;
		// By the whole matrix: the covariances of the channels count.
		const w = [0.2126, 0.7152, 0.0722];
		const variance = w.reduce((sum, a, i) => sum + w.reduce((row, b, j) => row + a * b * covariance[i]![j]!, 0), 0);
		expect(before.perSource.sky!.standardError ** 2).toBeCloseTo(variance, 12);
		expect(after.perSource.sky!.standardError ** 2).toBeCloseTo(2.25 * variance, 12);
		expect(after.perSource.sky!.flux / before.perSource.sky!.flux).toBeCloseTo(1.5, 12);
		expect(after.perSource.sun).toEqual(before.perSource.sun);
	});

	it('keeps the noise of the field only where all sources change alike, and else says that it is open', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sky', 'sun'],
			leafCount: 1,
			objectives: [],
			requiredCasters: [[], []],
		};
		const fieldNoise = { relativeRms: 0.02, target: 0.05, met: true, contrasts: 7 };
		const evidence = { varianceBySource: [[], []], casters: [], fieldNoise };
		const under = (gains: Record<string, number>) => {
			const { fieldNoise: told, fieldNoiseUnresolved } = evaluateWs6TerminalChecks(targets, evidence, gains);
			return [told ?? null, fieldNoiseUnresolved ?? null];
		};
		expect(under({})).toEqual([fieldNoise, null]);
		expect(under({ sky: 1.5, sun: 1.5 })).toEqual([fieldNoise, null]);
		expect(under({ sky: 1.5, sun: 1 })).toEqual([null, 'relit-sources-reweighed']);
		expect(under({ sky: 0, sun: 0 })).toEqual([null, 'relit-sources-reweighed']);
		const { fieldNoise: _, ...unmeasured } = evidence;
		expect(evaluateWs6TerminalChecks(targets, unmeasured, {}).fieldNoiseUnresolved).toBe('unmeasured');
		// Nor does a number that is none, a looser target or a verdict of its own pass for a measurement.
		for (const broken of [{ relativeRms: Number.NaN }, { relativeRms: -0.01 }, { target: 0.5 }, { relativeRms: 0.06 }, { met: false }, { contrasts: 0 }, { contrasts: 1 }, { contrasts: 6 }, { contrasts: 8 }]) {
			const told = evaluateWs6TerminalChecks(targets, { ...evidence, fieldNoise: { ...fieldNoise, ...broken } }, {});
			expect([told.fieldNoise, told.fieldNoiseUnresolved]).toEqual([undefined, 'unmeasured']);
		}
		const at = (relativeRms: number, met: boolean) =>
			evaluateWs6TerminalChecks(targets, { ...evidence, fieldNoise: { ...fieldNoise, relativeRms, met } }, {}).fieldNoise?.met;
		expect([at(0.05, true), at(0.0501, false)]).toEqual([true, false]);
	});
});

describe('kept light on its way through a new solve', () => {
	/** Solves, makes the moon `gain` times as bright, and solves again over what the first one kept. */
	async function edited(gain: number, pilotOf?: (own: Ws6FieldPilot) => Ws6FieldPilot, after = 4096) {
		const fixture = await mirrorScene({ twoSources: true });
		const moon = fixture.sources.lights.find((light) => light.kind === 'distant' && light.key === 'moon') as unknown as {
			direction: number[];
			irradiance: number[];
		};
		moon.direction = [0.8, 0.6, 0];
		const relightable = createCausticRelightableStore(createOpticalCapacity({ gpu: 64 << 20, cpu: 256 << 20 }));
		let serial = 0;
		const solve = async (rootsPerReplicate: number, change?: (own: Ws6FieldPilot) => Ws6FieldPilot) => {
			const epoch = fixture.epoch();
			expect((await fixture.host.run(++serial, epoch, fixture.d1Job())).status).toBe('published');
			const job = fixture.causticJob({ replicates: 8, rootsPerReplicate, cellSizeM: 0.5, maxLeaves: 4096 });
			const common = { scene: fixture.world.scene, d1: fixture.host, epoch, stopped: () => false, observers: { relightable } };
			const planned = await allocateCausticProductionPlan({ ...common, job, id: ++serial });
			if (!planned.ok) throw new Error(JSON.stringify(planned.outcome));
			const { plan } = planned;
			const own = planned.allocation.fieldPilot;
			const allocation = own && change ? { ...planned.allocation, fieldPilot: change(own) } : planned.allocation;
			const opened = await openCausticContinuation({
				...common,
				job: { ...job, ws6Allocation: allocation },
				id: ++serial,
				continuationId: `c${serial}`,
				plan,
				physicalKey: 'p',
				realizationKey: 'r',
				epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
				captureKey: 'c',
			});
			if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
			for (const [step, { ranges }] of plan.milestones.entries()) {
				const outcome = await opened.continuation.runStep({ step, ranges, finalSeal: step === plan.milestones.length - 1 });
				if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
				if (step === plan.milestones.length - 1) return { allocation, plan, report: outcome.report };
			}
			throw new Error('no steps');
		};
		try {
			const first = await solve(4096, pilotOf);
			moon.irradiance = moon.irradiance.map((value) => value * gain);
			(fixture.sources as { key: string }).key = 'moon@edit';
			return { first, second: await solve(after) };
		} finally {
			relightable.releaseAll();
		}
	}
	/** Pilots by which the moon has all the noise, and the sun nearly all the light. */
	const noisyMoon =
		(share: number) =>
		({ sources }: Ws6FieldPilot): Ws6FieldPilot => ({
			sources: sources.map((source) => ({ ...source, meanWork: 1, broad: false, rootNoise: source.sourceId === 'moon' ? allowed(BASE) * share : 0 })),
			products: sources.flatMap((a, i) => sources.map((_, j) => (i !== j ? 0 : a.sourceId === 'moon' ? 0.01 : 0.99))),
		});

	it('keeps what real pilots say, and reuses the light while its roots are enough', async () => {
		const { first, second } = await edited(1.5, noisyMoon(0.1));
		expect(second.allocation.reason).toBe('relight-reused');
		expect(second.report.lifecycle.relight).toMatchObject({ mode: 'recombined', forwardSkipped: true, gains: { sun: 1, moon: 1.5 } });
		expect(second.report.roots).toBe(0);
		expect(second.report.terminal!.fieldNoise).toBeUndefined();
		expect(second.report.terminal!.fieldNoiseUnresolved).toBe('relit-sources-reweighed');
		const [before, after] = [first, second].map(({ report }) => report.variability!.perSource);
		expect(after!.moon!.standardError ** 2 / before!.moon!.standardError ** 2).toBeCloseTo(2.25, 9);
		expect(after!.sun).toEqual(before!.sun);
	}, 60_000);

	it('says that the budget still falls short, and does not trace again for what it cannot have', async () => {
		const { first, second } = await edited(1.5, noisyMoon(0.9));
		expect(second.allocation).toMatchObject({ reason: 'relight-reused', budgetCapped: true });
		// What the first design said of its budget is said again, though nothing was allocated.
		expect(first.allocation.budgetCapped).toBe(true);
		for (const { sourceId, budgetCapped } of first.allocation.sources)
			if (budgetCapped) expect(second.allocation.sources.find((own) => own.sourceId === sourceId)!.budgetCapped).toBe(true);
		expect(second.plan.planReasons).toContain(ws6ShortfallReason('moon'));
		expect(second.report.labels).toEqual(expect.arrayContaining(['relight-reused', 'ws6-allocation-capped']));
		expect(second.report.allocation).toEqual(second.allocation);
	}, 60_000);

	it('designs anew where the pilots ask for roots that the budget has', async () => {
		const { first, second } = await edited(1.5, noisyMoon(0.9), 8192);
		expect(first.plan.sources.map(({ targetRoots }) => targetRoots)).toEqual([BASE, BASE]);
		expect(second.allocation.reason).not.toBe('relight-reused');
		expect(second.report.lifecycle.relight.mode).toBe('traced');
		expect(second.report.roots).toBeGreaterThan(0);
		expect(second.allocation.fieldPilot!.sources.map(({ sourceId }) => sourceId).sort()).toEqual(['moon', 'sun']);
		expect(ws6PilotSignal(second.allocation.fieldPilot!)).toBeGreaterThan(0);
	}, 60_000);
});
