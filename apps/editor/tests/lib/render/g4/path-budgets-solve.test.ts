/** G4 WS9 B2 · a solve with budgeted paths, from its plan to its light. */
import { describe, expect, it } from 'vitest';
import type { SolveHelp } from '$lib/render/g4/solve-help';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { createWs6ProductionPlan, verifyWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import { openWs6TerminalTargetsSteps } from '$lib/render/g4/ws6-terminal-checks';
import { drainSteps } from '$lib/render/optics/cooperative';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createTileHelpers } from '$lib/render/transport/tile-helpers';
import { lateWorker } from './late-worker';
import { mirrorScene } from './stage-6a-fixtures';

async function solve(pathBudgets: boolean, helpers?: SolveHelp, looks?: 'oneLook' | 'twoLooks') {
	const fixture = await mirrorScene({ twoSources: true, dielectric: true });
	expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
	const epoch = fixture.epoch();
	const common = {
		scene: fixture.world.scene,
		d1: fixture.host,
		epoch,
		job: fixture.causticJob({ rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets }),
		stopped: () => false,
	};
	const planned = await allocateCausticProductionPlan({ ...common, id: 2 });
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	let { plan } = planned;
	if (looks) {
		const { sources, replicateCount, partitionRefinement, terminalTargets } = plan;
		const again = createWs6ProductionPlan({
			sources,
			replicateCount,
			[looks]: true,
			...(partitionRefinement ? { partitionRefinement } : {}),
			...(terminalTargets
				? { terminalTargets: drainSteps(openWs6TerminalTargetsSteps(terminalTargets))! }
				: {}),
		});
		if (!again.ok) throw new Error(again.message);
		expect(verifyWs6ProductionPlan(again.plan).ok).toBe(true);
		expect(again.plan.planKey).not.toBe(plan.planKey);
		plan = again.plan;
	}
	const opened = await openCausticContinuation({
		...common,
		id: 3,
		observers: helpers ? { helpers } : {},
		continuationId: 'budgets',
		plan,
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
	for (const [step, { ranges }] of plan.milestones.entries()) {
		const last = step === plan.milestones.length - 1;
		const outcome = await opened.continuation.runStep({ step, ranges, finalSeal: last });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		if (last)
			return {
				plan,
				looks: step + 1,
				field: outcome.candidate.field,
				flux: outcome.report.variability!.perSource,
				labels: outcome.report.labels,
			};
	}
	throw new Error('no milestones');
}

describe('a solve with budgeted paths', () => {
	it('gives the light of the present one, and the same whoever traces', async () => {
		const present = await solve(false);
		const budgeted = await solve(true);
		expect(present.plan.sources.every((source) => source.aims === undefined)).toBe(true);
		expect(budgeted.plan.sources.map((source) => source.aims!.aimed.length)).toEqual([2, 2]);
		for (const [sourceId, { flux, standardError }] of Object.entries(present.flux)) {
			const now = budgeted.flux[sourceId]!;
			expect(flux).toBeGreaterThan(0);
			expect(Math.abs(now.flux - flux)).toBeLessThan(4 * Math.hypot(standardError, now.standardError));
		}
		const capacity = createOpticalCapacity();
		let traced = 0;
		const pool = createTileHelpers({
			capacity,
			spawn: () => lateWorker(({ kind }) => kind === 'photon-block' && traced++, () => traced % 3),
		});
		const helped = await solve(true, pool);
		pool.release();
		expect(traced).toBeGreaterThan(0);
		expect(helped).toEqual(budgeted);
		// Fewer looks on the way change nothing about the light at the end.
		const atOnce = await solve(true, undefined, 'oneLook');
		expect([budgeted.looks, atOnce.looks]).toEqual([2, 1]);
		expect(atOnce.field).toEqual(budgeted.field);
		expect(atOnce.flux).toEqual(budgeted.flux);
		const twice = await solve(true, undefined, 'twoLooks');
		expect(twice.looks).toBe(2);
		expect(twice.field).toEqual(budgeted.field);
	}, 300_000);
});
