/** G4 WS10 · light that receivers gather counts in what a solve says of its accuracy. */
import { Mesh, PlaneGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { mirrorScene } from './stage-6a-fixtures';
import type { Ws6BaselineInventory } from '$lib/render/g4/ws6-baseline-inventory';
import { analyzeWs6Attribution, type Ws6TerminalReplicates } from '$lib/render/g4/ws6-attribution';

/** A frosted pane over the floor is all that throws light. */
async function solve(tag?: string) {
	const fixture = await mirrorScene({ noMirror: true });
	const pane = new Mesh(
		new PlaneGeometry(1.5, 1.5),
		createThinPaneMaterial({ colour: '#ffffff', roughness: 0.3 }).material,
	);
	pane.uuid = 'pane';
	// The floor's own axes: its z points up.
	pane.position.set(0.5, 0, 1);
	fixture.floor.add(pane);
	await fixture.world.install();
	fixture.host.installed(fixture.world.take());
	const epoch = fixture.epoch();
	const job = {
		...fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true }),
		...(tag ? { designEpochTag: tag } : {}),
	};
	expect((await fixture.host.run(1, epoch, fixture.d1Job())).status).toBe('published');
	const common = { scene: fixture.world.scene, d1: fixture.host, epoch, job, stopped: () => false };
	const planned = await allocateCausticProductionPlan({ ...common, observers: {}, id: 2 });
	if (!planned.ok) throw new Error(JSON.stringify(planned).slice(0, 1000));
	const { plan } = planned;
	let inventory: Ws6BaselineInventory | null = null;
	let replicates: Ws6TerminalReplicates | null = null;
	const opened = await openCausticContinuation({
		...common,
		observers: {
			onTerminalInventory: (value) => (inventory = value),
			onTerminalReplicates: (value) => (replicates = value),
		},
		job: { ...job, ws6Allocation: planned.allocation },
		id: 3,
		continuationId: 'gathered',
		plan,
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 1000));
	for (const [step, { ranges }] of plan.milestones.entries()) {
		const finalSeal = step === plan.milestones.length - 1;
		const outcome = await opened.continuation.runStep({ step, ranges, finalSeal });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 1000));
		if (finalSeal)
			return {
				planned,
				report: outcome.report,
				inventory: inventory as Ws6BaselineInventory | null,
				replicates: replicates as Ws6TerminalReplicates | null,
			};
	}
	throw new Error('no milestones');
}

describe('gathered light as evidence', () => {
	it('judges a frosted pane by the samples of the receivers, and never calls it dark', async () => {
		const { planned, report, inventory, replicates } = await solve();
		const [{ flux, standardError }] = Object.values(report.variability!.perSource) as [{ flux: number; standardError: number }];
		expect(flux).toBeGreaterThan(0);
		expect(standardError).toBeGreaterThan(0);
		const { casters, groups } = report.terminal!;
		expect(casters).toHaveLength(1);
		expect(casters[0]).toMatchObject({ gathered: true });
		// The goals know of this light: their error is the error of the light.
		const charts = groups.find(({ group }) => group === 'flux:chart-component')!;
		expect(charts.worstSe).toBeGreaterThan(0.2 * standardError);
		expect(charts.worstSe).toBeLessThan(5 * standardError);
		expect(charts.worstTarget).toBeGreaterThan(0.001 * flux);
		expect(charts.unsupported).toBe(0);
		// The sealed report carries every baseline family by stable physical ID.
		expect(report.baselineInventory).toEqual(inventory);
		// D5 production wiring: reconciliation covers every stable ID exactly once and
		// matches the frozen group counts; required strata and coverage are exposed.
		expect(report.reconciliation).not.toBeNull();
		expect(report.reconciliation!.objectives).toHaveLength(inventory!.rows.length);
		expect(new Set(report.reconciliation!.objectives.map((row) => row.objectiveId)).size).toBe(
			inventory!.rows.length,
		);
		const reconciledCauses = report.reconciliation!.causes.reduce(
			(total, entry) => total + entry.objectives,
			0,
		);
		expect(reconciledCauses).toBe(inventory!.rows.length);
		for (const group of groups) {
			const rows = report.reconciliation!.objectives.filter(
				(row) => `${row.kind}:${row.regionKind}` === group.group,
			);
			expect(rows.filter((row) => row.status === 'missed')).toHaveLength(group.missed);
			expect(rows.filter((row) => row.status === 'unsupported')).toHaveLength(group.unsupported);
		}
		for (const row of inventory!.rows) {
			const reconciled = report.reconciliation!.objectives.find(
				(entry) => entry.objectiveId === row.objectiveId,
			)!;
			expect(row.status).toBe(reconciled.status);
			expect(row.cause).toBe(reconciled.cause);
		}
		expect(report.strata?.contract).toBe('g4-ws6-production-strata/v2');
		expect(report.strata!.required).toBeGreaterThan(0);
		expect(report.strata!.limited.every((id) => report.strata!.strata.some((row) => row.stratumId === id))).toBe(true);
		expect(report.coverage).toMatchObject({
			contract: 'g4-ws6-coverage-report/v2',
			outcome: 'published',
			drawn: false,
			publication: null,
		});
		expect(inventory!.families.map(({ family }) => family)).toEqual([
			'flux:base-tile',
			'flux:chart-component',
			'flux:d1-patch',
			'flux:display-footprint',
			'flux:voted-interior',
			'peak:voted-interior',
		]);
		expect(inventory!.rows).toHaveLength(groups.reduce((total, group) => total + group.objectives, 0));
		expect(new Set(inventory!.rows.map((row) => row.objectiveId)).size).toBe(inventory!.rows.length);
		expect(inventory!.sources[0]!.seeds).toHaveLength(8);
		expect(
			inventory!.sources[0]!.techniques.map(({ technique, drawnPerReplicate }) => [
				technique,
				drawnPerReplicate!.length,
			]),
		).toEqual([
			['forward', 8],
			['gather', 8],
		]);
		expect(replicates!.missingSources).toEqual([]);
		const attribution = analyzeWs6Attribution(replicates!);
		expect(attribution.arms[0]!.label).toBe('production-independent');
		expect(attribution.arms[0]!.missed).toBe(
			groups.reduce((total, group) => total + group.missed, 0),
		);
		expect(replicates!.techniques.some((entry) => entry.technique === 'gather' && entry.slots.some((slot) => slot.values.some((value) => value > 0)))).toBe(true);
		expect(
			inventory!.families
				.filter(({ objectives }) => objectives > 0)
				.map(({ family, objectives }) => [family, objectives]),
		).toEqual(groups.map(({ group, objectives }) => [group, objectives]));
		// Pilots cannot find it and do not look for it twice.
		expect(planned.allocation.sources[0]!.unresolvedFlags.filter((flag) => flag.includes('caster'))).toEqual([]);
		expect(planned.allocation.pilotRootsPerReplicate).toBe(2048);
	}, 60_000);

	it('gathers with numbers of its own for every randomization', async () => {
		const [a, again, b] = [await solve('run-000'), await solve('run-000'), await solve('run-001')].map(
			({ report }) => report.gathered[0]!.flux,
		);
		expect(again).toEqual(a);
		for (let c = 0; c < 3; c++) {
			expect(b![c]).not.toBe(a![c]);
			expect(Math.abs(b![c]! / a![c]! - 1)).toBeLessThan(0.2);
		}
	}, 120_000);
});
