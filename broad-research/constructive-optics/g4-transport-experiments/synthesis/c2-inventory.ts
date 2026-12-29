// CP3C.2 six-family baseline inventory, regenerated end to end from production.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-inventory.ts
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '../../../../apps/editor/src/lib/render/g4/ws6-caustic-continuation';
import type { Ws6BaselineInventory } from '../../../../apps/editor/src/lib/render/g4/ws6-baseline-inventory';
import type { CausticReport } from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import { mirrorScene } from '../../../../apps/editor/tests/lib/render/g4/stage-6a-fixtures';

const BUDGET = {
	replicates: 8,
	rootsPerReplicate: 4096,
	cellSizeM: 0.5,
	maxLeaves: 4096,
} as const;

const fixture = await mirrorScene();
const epoch = fixture.epoch();
try {
	const d1 = await fixture.host.run(1, epoch, fixture.d1Job());
	assert.equal(d1.status, 'published', 'D1 did not publish');
	const job = fixture.causticJob(BUDGET);
	const common = { scene: fixture.world.scene, d1: fixture.host, epoch, stopped: () => false };
	const planned = await allocateCausticProductionPlan({ ...common, job, observers: {}, id: 2 });
	if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
	assert.ok(planned.plan.terminalTargets, 'allocation plan has no terminal targets');
	const inventorySeen: Ws6BaselineInventory[] = [];
	const opened = await openCausticContinuation({
		...common,
		job: { ...job, ws6Allocation: planned.allocation },
		observers: {
			onTerminalInventory: (inventory) => inventorySeen.push(inventory),
		},
		id: 3,
		continuationId: 'cp3c2-inventory',
		plan: planned.plan,
		physicalKey: 'cp3c2-inventory-physical',
		realizationKey: 'cp3c2-inventory-realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'cp3c2-inventory-capture',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 2000));
	let report: CausticReport | null = null;
	for (const [step, { ranges }] of planned.plan.milestones.entries()) {
		const finalSeal = step === planned.plan.milestones.length - 1;
		const outcome = await opened.continuation.runStep({ step, ranges, finalSeal });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 3000));
		if (finalSeal) report = outcome.report;
	}
	assert.ok(report, 'no sealed report');
	const inventory = inventorySeen.at(-1) ?? report.baselineInventory ?? null;
	assert.ok(inventory, 'production report did not include a baseline inventory');
	assert.equal(inventorySeen.length, 1, 'expected one terminal inventory observer call');
	assert.equal(inventory.contract, 'g4-ws6-baseline-inventory/v1');
	const families = inventory.families.map((family) => family.family);
	assert.deepEqual(families, [
		'flux:base-tile',
		'flux:chart-component',
		'flux:d1-patch',
		'flux:display-footprint',
		'flux:voted-interior',
		'peak:voted-interior',
	]);
	assert.equal(inventory.rows.length, new Set(inventory.rows.map((row) => row.objectiveId)).size);
	assert.equal(
		inventory.rows.length,
		report.terminal!.groups.reduce((total, group) => total + group.objectives, 0),
		'inventory rows do not match terminal objective count',
	);
	for (const group of report.terminal!.groups) {
		const family = inventory.families.find((entry) => entry.family === group.group);
		assert.ok(family, `missing family ${group.group}`);
		assert.equal(family.objectives, group.objectives, `objective count mismatch ${group.group}`);
		assert.equal(family.missed, group.missed, `missed count mismatch ${group.group}`);
		assert.equal(family.unsupported, group.unsupported, `unsupported count mismatch ${group.group}`);
	}
	const roots = report.rootRanges.reduce((total, range) => total + range.count, 0);
	for (const source of inventory.sources) {
		assert.equal(source.scoredRoots, roots, `scored roots mismatch for ${source.sourceId}`);
		assert.equal(source.seeds.length, BUDGET.replicates, `seed count mismatch for ${source.sourceId}`);
	}
	for (const row of inventory.rows) {
		assert.equal(row.scoredRoots, roots, `row roots mismatch ${row.objectiveId}`);
		assert.equal(row.seeds.length, BUDGET.replicates, `row seeds mismatch ${row.objectiveId}`);
		assert.equal(row.sources.length, 3, `technique rows mismatch ${row.objectiveId}`);
		const varianceShare = row.sources.reduce((total, share) => total + share.varianceShare, 0);
		if (row.sources.some((share) => share.se > 0))
			assert.ok(Math.abs(varianceShare - 1) < 1e-12, `variance share mismatch ${row.objectiveId}: ${varianceShare}`);
		const targetShare = row.sources
			.filter((share) => share.technique === 'forward')
			.reduce((total, share) => total + share.targetShare, 0);
		assert.ok(Math.abs(targetShare - 1) < 1e-12, `target share mismatch ${row.objectiveId}`);
	}
	const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
	const result = {
		contract: 'g4-cp3c2-baseline-inventory-evidence/v1',
		commit,
		scene: 'mirrorScene',
		budget: BUDGET,
		planKey: inventory.planKey,
		designEpoch: inventory.designEpoch,
		terminal: report.terminal,
		fieldNoise: inventory.fieldNoise,
		inventory,
	};
	writeFileSync(
		new URL('./c2-baseline-inventory.json', import.meta.url),
		`${JSON.stringify(result, null, 2)}\n`,
	);
	console.log(
		JSON.stringify(
			{
				families: inventory.families.map((family) => ({
					family: family.family,
					objectives: family.objectives,
					missed: family.missed,
					unsupported: family.unsupported,
					dominantTechniques: family.dominantTechniques,
				})),
				rows: inventory.rows.length,
				roots,
				fieldNoise: inventory.fieldNoise,
			},
			null,
			2,
		),
	);
} finally {
	fixture.dispose?.();
}
