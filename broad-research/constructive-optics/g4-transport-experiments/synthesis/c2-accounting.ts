// CP3C.2 · what the terminal goals of a sealed production say, objective by objective, and what an
// independent replay proves about those that were missed.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-accounting.ts
//
// The scene is the mirror room of the producer tests with a rough pane, so that forward and gather
// both light it. The replay is another solve of the same scene: a design epoch and streams of its
// own, 4 times the roots and 128 times the gathered samples. Takes about four minutes. Gain edits, fog and refusals are held by tests, not here:
// `cp3c2-coverage-accounting.test.ts` and `cp3c2-cause-diagnostics.test.ts`.
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Mesh, PlaneGeometry } from 'three';
import { mirrorScene } from '../../../../apps/editor/tests/lib/render/g4/stage-6a-fixtures';
import type { CausticReport } from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import { analyzeWs6Attribution, type Ws6TerminalReplicates } from '../../../../apps/editor/src/lib/render/g4/ws6-attribution';
import type { Ws6BaselineInventory } from '../../../../apps/editor/src/lib/render/g4/ws6-baseline-inventory';
import { diagnoseWs6Misses, ws6ReplayAdmission, ws6ReplayRefusal } from '../../../../apps/editor/src/lib/render/g4/ws6-cause-diagnostics';
import { allocateCausticProductionPlan, openCausticContinuation } from '../../../../apps/editor/src/lib/render/g4/ws6-caustic-continuation';
import { createThinPaneMaterial } from '../../../../apps/editor/src/lib/render/resources/thin-pane-material';

const ROOTS = Number(process.env.ROOTS ?? 4096);
const MORE = 4;
/**
 * The missed goals are up to 4.9 times over, so 24 times the samples would just reach them. The light
 * through the rough pane has a heavy tail: at 32 times, two replays differ twofold in their spread.
 */
const MORE_GATHERED = 128;

async function solve(tag: string, rootsPerReplicate: number, gatherScale = 1) {
	const fixture = await mirrorScene();
	const pane = new Mesh(new PlaneGeometry(1.5, 1.5), createThinPaneMaterial({ colour: '#ffffff', roughness: 0.3 }).material);
	pane.uuid = 'pane';
	// The floor's own axes: its z points up.
	pane.position.set(0.5, 0, 1);
	fixture.floor.add(pane);
	await fixture.world.install();
	fixture.host.installed(fixture.world.take());
	const epoch = fixture.epoch();
	try {
		const from = performance.now();
		assert.equal((await fixture.host.run(1, epoch, fixture.d1Job())).status, 'published');
		const job = {
			...fixture.causticJob({ replicates: 8, rootsPerReplicate, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true, gatherScale }),
			designEpochTag: tag,
		};
		const common = { scene: fixture.world.scene, d1: fixture.host, epoch, stopped: () => false };
		const planned = await allocateCausticProductionPlan({ ...common, job, observers: {}, id: 2 });
		if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
		const captures: Ws6TerminalReplicates[] = [];
		const inventories: Ws6BaselineInventory[] = [];
		const opened = await openCausticContinuation({
			...common,
			job: { ...job, ws6Allocation: planned.allocation },
			observers: {
				onTerminalReplicates: (capture) => captures.push(capture),
				onTerminalInventory: (inventory) => inventories.push(inventory),
			},
			id: 3,
			continuationId: tag,
			plan: planned.plan,
			physicalKey: `${tag}-physical`,
			realizationKey: `${tag}-realization`,
			epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			captureKey: `${tag}-capture`,
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 2000));
		let report: CausticReport | null = null;
		for (const [step, { ranges }] of planned.plan.milestones.entries()) {
			const outcome = await opened.continuation.runStep({ step, ranges, finalSeal: step === planned.plan.milestones.length - 1 });
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 2000));
			report = outcome.report;
		}
		assert.equal(captures.length, 1);
		assert.equal(inventories.length, 1);
		return { report: report!, capture: captures[0]!, inventory: inventories[0]!, ms: performance.now() - from };
	} finally {
		fixture.dispose?.();
	}
}

const production = await solve('c2-accounting-production', ROOTS);
const replay = await solve(`c2-accounting-replay${process.env.REPLAY ?? ''}`, ROOTS * MORE, MORE_GATHERED);
const { inventory, report } = production;

/* The table says of each objective what the gate says of its family. */
for (const group of report.terminal!.groups) {
	const own = inventory.rows.filter((row) => row.family === group.group);
	assert.equal(own.length, group.objectives);
	assert.equal(own.filter((row) => row.status === 'missed').length, group.missed);
}
/* Nobody's count of roots stands in for an objective's own. */
for (const row of inventory.rows)
	for (const share of row.sources)
		if (share.scoredRoots !== null && share.scoredRoots > 0) assert.ok(share.se > 0 || share.scoringReplicates === 8);

const refusal = ws6ReplayRefusal(production.capture, replay.capture);
const found = diagnoseWs6Misses(production.capture, { replay: replay.capture });
const missed = inventory.rows.filter((row) => row.status === 'missed');
const admission = ws6ReplayAdmission(production.capture, replay.capture);
const causes = { variance: 0, bias: 0, unproven: 0 };
for (const row of missed) {
	const own = found.get(row.objectiveId);
	causes[own?.bias !== undefined ? 'bias' : own?.variance !== undefined ? 'variance' : 'unproven']++;
}
/** Replicates of one stream on a missed goal, and how many of eight carry their squares: few mean a heavy tail. */
const replicatesOf = (capture: Ws6TerminalReplicates, id: string) =>
	capture.techniques.map(({ sourceId, technique, roots, slots }) => {
		const values = slots.filter((slot) => slot.objectiveId === id).flatMap((slot) => slot.values);
		const mean = values.reduce((sum, value) => sum + value / values.length, 0);
		const squares = values.map((value) => (value - mean) ** 2);
		const all = squares.reduce((sum, value) => sum + value, 0);
		return { sourceId, technique, roots: roots?.[0] ?? null, values, spreadCarriedBy: all ? all ** 2 / squares.reduce((sum, value) => sum + value ** 2, 0) : 0 };
	});
const count = <T>(list: readonly T[], of: (item: T) => string) =>
	list.reduce<Record<string, number>>((sum, item) => ({ ...sum, [of(item)]: (sum[of(item)] ?? 0) + 1 }), {});
const analysis = analyzeWs6Attribution(production.capture);
const result = {
	contract: 'c2-accounting/v1',
	production: {
		rootsPerReplicate: ROOTS,
		ms: production.ms,
		designEpoch: inventory.designEpoch,
		families: inventory.families,
		dominant: count(missed, (row) => row.dominantTechnique),
		scoredRootsCounted: count(inventory.rows.flatMap((row) => row.sources), (share) => `${share.technique}:${share.scoredRoots === null ? 'nobody' : 'counted'}`),
		causesWithoutReplay: count(missed, (row) => row.cause),
		accuracy: report.accuracy,
	},
	/** Means put in the place of a technique's own streams: what is left of the spread, never a cause. */
	arms: analysis.arms.map(({ label, missed, unsupported }) => ({ label, missed, unsupported })),
	replay: { more: MORE, moreGathered: MORE_GATHERED, ms: replay.ms, designEpoch: replay.inventory.designEpoch, refusal, missedThere: replay.inventory.rows.filter((row) => row.status === 'missed').length, causes, missed: missed.map(({ objectiveId, target, se, dominantTechnique }) => ({ objectiveId, target, se, dominantTechnique, refusal: admission.get(objectiveId) ?? null, diagnosis: found.get(objectiveId) ?? null, production: replicatesOf(production.capture, objectiveId), replay: replicatesOf(replay.capture, objectiveId), seThere: replay.inventory.rows.find((row) => row.objectiveId === objectiveId)?.se ?? null })) },
};
writeFileSync(process.env.OUT ?? new URL('./c2-accounting.json', import.meta.url), `${JSON.stringify(result, null, '\t')}\n`);
console.log(JSON.stringify(result, null, 1));
