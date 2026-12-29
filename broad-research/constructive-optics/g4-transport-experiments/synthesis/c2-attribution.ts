// CP3C.2 attribution evidence: real production replicate covariance and
// mean-substitution arms, plus shared-support direct/reflected gather ownership.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-attribution.ts
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '../../../../apps/editor/src/lib/render/g4/ws6-caustic-continuation';
import {
	analyzeWs6Attribution,
	type Ws6TerminalReplicates,
} from '../../../../apps/editor/src/lib/render/g4/ws6-attribution';
import type { CausticReport } from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import { Mesh, PlaneGeometry } from 'three';
import { createThinPaneMaterial } from '../../../../apps/editor/src/lib/render/resources/thin-pane-material';
import { mirrorScene } from '../../../../apps/editor/tests/lib/render/g4/stage-6a-fixtures';
import { buildEastCohortScene, buildEastRig } from '../../../../apps/editor/tests/lib/render/g4/c2-fixture';
import { discoverPlanarApertures } from '../../../../apps/editor/src/lib/render/g4/planar-support';
import { gatherSheetsSteps } from '../../../../apps/editor/src/lib/render/g4/receiver-gather';
import { createGatheredLightSteps } from '../../../../apps/editor/src/lib/render/g4/gathered-light';
import { openGatherBlocks } from '../../../../apps/editor/src/lib/render/g4/gather-block';
import { drainSteps } from '../../../../apps/editor/src/lib/render/optics/cooperative';

const BUDGET = {
	replicates: 8,
	rootsPerReplicate: 4096,
	cellSizeM: 0.5,
	maxLeaves: 4096,
} as const;
const TAGS = ['cp3c2-attr-a', 'cp3c2-attr-b'] as const;

type SeedResult = {
	readonly seed: string;
	readonly designEpoch: string | null;
	readonly planKey: string | null;
	readonly roots: number;
	readonly terminal: CausticReport['terminal'];
	readonly analysis: ReturnType<typeof analyzeWs6Attribution>;
};

async function runProductionSeed(tag: string): Promise<SeedResult> {
	const fixture = await mirrorScene();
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
	try {
		const d1 = await fixture.host.run(1, epoch, fixture.d1Job());
		assert.equal(d1.status, 'published', 'D1 did not publish');
		const job = {
			...fixture.causticJob({ ...BUDGET, pathBudgets: true }),
			designEpochTag: tag,
		};
		const common = { scene: fixture.world.scene, d1: fixture.host, epoch, stopped: () => false };
		const planned = await allocateCausticProductionPlan({ ...common, job, observers: {}, id: 2 });
		if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
		const captures: Ws6TerminalReplicates[] = [];
		const opened = await openCausticContinuation({
			...common,
			job: { ...job, ws6Allocation: planned.allocation },
			observers: { onTerminalReplicates: (capture) => captures.push(capture) },
			id: 3,
			continuationId: `cp3c2-attribution-${tag}`,
			plan: planned.plan,
			physicalKey: `cp3c2-attribution-physical-${tag}`,
			realizationKey: `cp3c2-attribution-realization-${tag}`,
			epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			captureKey: `cp3c2-attribution-capture-${tag}`,
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 2000));
		let report: CausticReport | null = null;
		for (const [step, { ranges }] of planned.plan.milestones.entries()) {
			const finalSeal = step === planned.plan.milestones.length - 1;
			const outcome = await opened.continuation.runStep({ step, ranges, finalSeal });
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 3000));
			if (finalSeal) report = outcome.report;
		}
		assert.ok(report?.terminal, 'no sealed terminal report');
		assert.equal(captures.length, 1, 'expected one replicate capture');
		const capture = captures[0]!;
		const analysis = analyzeWs6Attribution(capture);
		// The independent-stream arm must reproduce the frozen production gate.
		const productionArm = analysis.arms.find((arm) => arm.label === 'production-independent')!;
		for (const group of report.terminal.groups) {
			const armGroup = productionArm.groups.find((entry) => entry.group === group.group)!;
			assert.equal(armGroup.objectives, group.objectives, `objectives ${group.group}`);
			assert.equal(armGroup.missed, group.missed, `missed ${group.group}`);
			assert.equal(armGroup.unsupported, group.unsupported, `unsupported ${group.group}`);
			assert.ok(
				Math.abs(armGroup.worstSe - group.worstSe) <= 1e-12 * Math.max(1, group.worstSe),
				`worst SE ${group.group}: ${armGroup.worstSe} vs ${group.worstSe}`,
			);
			assert.ok(
				Math.abs(armGroup.worstTarget - group.worstTarget) <= 1e-12 * Math.max(1, group.worstTarget),
				`worst target ${group.group}`,
			);
		}
		assert.equal(productionArm.missed, report.terminal.groups.reduce((total, g) => total + g.missed, 0));
		assert.equal(
			productionArm.unsupported,
			report.terminal.groups.reduce((total, g) => total + g.unsupported, 0),
		);
		return {
			seed: tag,
			designEpoch: analysis.designEpoch,
			planKey: analysis.planKey,
			roots: report.rootRanges.reduce((total, range) => total + range.count, 0),
			terminal: report.terminal,
			analysis,
		};
	} finally {
		fixture.dispose?.();
	}
}

async function gatherOwnership() {
	const fixture = await buildEastCohortScene({ blockRoughness: 0.03, paneRoughness: 0.04 });
	try {
		const rig = buildEastRig(fixture.scene, 'rgb-control');
		const shared = discoverPlanarApertures(fixture.scene, [rig.sun]);
		const sheets = drainSteps(gatherSheetsSteps(fixture.scene));
		assert.ok(sheets.apertures, 'gather did not keep shared apertures');
		const sheetPaths = [...sheets.byPath.keys()].sort();
		const opened = createGatheredLightSteps({
			ctx: { scene: fixture.scene },
			mesh: rig.v1.mesh,
			bindings: rig.v1.patchBindings,
			leafPatchKeys: rig.v1.leafPatchKeys,
			sheets,
			sources: [rig.sun],
			seed: 5,
			shadingByMaterialId: rig.shading,
			reflected: { sourceIds: new Set(['sun']), shading: rig.shading },
		});
		const setup = drainSteps(opened).setup;
		const blocks = openGatherBlocks(fixture.scene, sheets, setup);
		const cells = setup.cells.count;
		const direct = drainSteps(
			blocks.steps({ source: 0, from: 0, to: cells, samples: 8, batches: 1, batch: null, visit: 0 }),
		);
		const reflected = drainSteps(
			blocks.steps({ source: 0, from: 0, to: cells, samples: 4, batches: 1, batch: 0, visit: 0 }),
		);
		const attributeBlock = (block: typeof direct) => {
			const paths = block.sheetPaths ?? [];
			const rows: Record<string, { positiveRoots: number; absoluteTotal: number; maxAbsolute: number; prefixId: string }> = {};
			let remainingRoots = block.lit[0]!;
			let unattributed = 0;
			for (const [index, path] of paths.entries()) {
				const support = sheets.apertures!.byPath.get(path);
				assert.ok(support, `gather sheet ${path} is outside shared support`);
				assert.ok(shared.byPath.has(path), `gather sheet ${path} is outside forward support`);
				if (!support.eligibility.eligible) continue;
				const prefixId = `${rig.sun.sourceId}\0${path}\0`;
				assert.ok(shared.prefixes.has(prefixId), `missing shared source-sheet prefix for ${path}`);
				const positiveRoots = block.sheetLit![index * 3]!;
				if (!(positiveRoots > 0)) continue;
				rows[path] = {
					positiveRoots,
					absoluteTotal: block.sheetLit![index * 3 + 1]!,
					maxAbsolute: block.sheetLit![index * 3 + 2]!,
					prefixId,
				};
				remainingRoots -= positiveRoots;
			}
			if (remainingRoots > 0) unattributed = remainingRoots;
			return {
				lit: block.lit[0]!,
				maxDraw: block.lit[1]!,
				flux: Array.from(block.flux),
				sheets: rows,
				unattributedPositiveRoots: unattributed,
				zeroScoreSheets: paths.filter((path) => !(rows[path]?.positiveRoots > 0)),
			};
		};
		const directRows = attributeBlock(direct);
		const reflectedRows = attributeBlock(reflected);
		assert.equal(directRows.unattributedPositiveRoots, 0, 'direct gather has unattributed positive roots');
		assert.equal(
			reflectedRows.unattributedPositiveRoots,
			0,
			'reflected gather has unattributed positive roots',
		);
		assert.ok(directRows.lit > 0, 'direct gather found no light');
		return {
			scene: 'east-cohort',
			sheetPaths,
			sharedSupports: [...shared.byPath.keys()].sort(),
			eligibleSheets: shared.eligible.map((support) => support.path),
			directSamplesPerCell: 8,
			reflectedSamplesPerCell: 4,
			direct: directRows,
			reflected: reflectedRows,
			note: 'Every positive gather root is attributed to a shared sheet support and source-sheet prefix; zero-score sheets retained separately.',
		};
	} finally {
		fixture.dispose();
	}
}

const seeds: SeedResult[] = [];
for (const tag of TAGS) seeds.push(await runProductionSeed(tag));
const gather = await gatherOwnership();
const result = {
	contract: 'g4-cp3c2-attribution/v1',
	commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
	seeds,
	gather,
};
writeFileSync(
	new URL('./c2-attribution-result.json', import.meta.url),
	`${JSON.stringify(result, null, 2)}\n`,
);
console.log(
	JSON.stringify(
		{
			seeds: seeds.map((seed) => ({
				seed: seed.seed,
				roots: seed.roots,
				arms: seed.analysis.arms.map((arm) => ({
					label: arm.label,
					missed: arm.missed,
					unsupported: arm.unsupported,
					worst: [...arm.groups].sort((a, b) => b.worstSe / (b.worstTarget || 1) - a.worstSe / (a.worstTarget || 1))[0],
				})),
				missed: seed.analysis.missedObjectiveIds.length,
				survivors: seed.analysis.survivors.length,
			})),
			gather: {
				sheetPaths: gather.sheetPaths,
				direct: { lit: gather.direct.lit, sheets: gather.direct.sheets },
				reflected: { lit: gather.reflected.lit, sheets: gather.reflected.sheets },
			},
		},
		null,
		2,
	),
);
