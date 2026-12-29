// CP3C.2 D5 coverage, atmosphere-withholding, gain-change and unseen-stratum evidence.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-coverage.ts
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { Mesh, PlaneGeometry } from 'three';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '../../../../apps/editor/src/lib/render/g4/ws6-caustic-continuation';
import type { CausticReport } from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import { createThinPaneMaterial } from '../../../../apps/editor/src/lib/render/resources/thin-pane-material';
import { mirrorScene } from '../../../../apps/editor/tests/lib/render/g4/stage-6a-fixtures';

const BUDGET = {
	replicates: 8,
	rootsPerReplicate: 4096,
	cellSizeM: 0.5,
	maxLeaves: 4096,
	pathBudgets: true,
} as const;

async function gainChange() {
	const fixture = await mirrorScene();
	const epoch = fixture.epoch();
	let id = 1;
	try {
		const allocateAt = async (gain: number) => {
			const sources = {
				...fixture.sources,
				key: `sun:gain=${gain}`,
				lights: fixture.sources.lights.map((light) =>
					light.kind === 'distant'
						? {
								...light,
								irradiance: light.irradiance.map((value) => value * gain) as [
									number,
									number,
									number,
								],
							}
						: light,
				),
			};
			const job = { ...fixture.causticJob(BUDGET), sources };
			const settled = await fixture.host.run(id++, epoch, { ...fixture.d1Job(), sources });
			assert.equal(settled.status, 'published', 'D1 did not settle');
			const planned = await allocateCausticProductionPlan({
				scene: fixture.world.scene,
				d1: fixture.host,
				epoch,
				job,
				stopped: () => false,
				observers: {},
				id: id++,
			});
			if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
			assert.ok(planned.labels.includes('ws6-pilot-independent'), 'pilot independence not proved');
			return {
				gain,
				planKey: planned.plan.planKey,
				labels: planned.labels,
				pilotReplicates: planned.allocation.pilotReplicates,
				pilotRootsPerReplicate: planned.allocation.pilotRootsPerReplicate,
				allocatedRoots: planned.allocation.sources.map((source) => ({
					sourceId: source.sourceId,
					allocatedRoots: source.allocatedRoots,
					actualRootsPerReplicate: source.actualRootsPerReplicate,
				})),
				unresolvedFlags: planned.allocation.unresolvedFlags,
			};
		};
		const base = await allocateAt(1);
		const dimmed = await allocateAt(0.5);
		assert.notEqual(base.planKey, dimmed.planKey, 'gain change reused the production plan key');
		return { base, dimmed, rePiloted: true };
	} finally {
		fixture.dispose?.();
	}
}

async function atmosphereRun() {
	const fixture = await mirrorScene({ noMirror: true });
	const pane = new Mesh(
		new PlaneGeometry(1.5, 1.5),
		createThinPaneMaterial({ colour: '#ffffff', roughness: 0.3 }).material,
	);
	pane.uuid = 'pane';
	pane.position.set(0.5, 0, 1);
	fixture.floor.add(pane);
	await fixture.world.install();
	fixture.host.installed(fixture.world.take());
	const epoch = fixture.epoch();
	try {
		const fog = [
			{
				id: 'fog',
				center: [0, 1, 0],
				halfSize: [5, 2, 5],
				yaw: 0,
				density: 0.2,
				albedo: [0.5, 0.5, 0.5],
				g: 0,
			},
		] as unknown as NonNullable<typeof fixture.sources.fog>;
		const sources = { ...fixture.sources, fog, key: 'sun+fog' };
		const job = { ...fixture.causticJob(BUDGET), sources };
		const d1 = await fixture.host.run(1, epoch, { ...fixture.d1Job(), sources });
		assert.equal(d1.status, 'published', 'D1 did not publish with fog');
		const common = { scene: fixture.world.scene, d1: fixture.host, epoch, job, stopped: () => false };
		const planned = await allocateCausticProductionPlan({ ...common, observers: {}, id: 2 });
		if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
		const opened = await openCausticContinuation({
			...common,
			observers: {},
			job: { ...job, ws6Allocation: planned.allocation },
			id: 3,
			continuationId: 'cp3c2-coverage',
			plan: planned.plan,
			physicalKey: 'cp3c2-coverage-physical',
			realizationKey: 'cp3c2-coverage-realization',
			epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			captureKey: 'cp3c2-coverage-capture',
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 2000));
		let report: CausticReport | null = null;
		let readbackQualified = true;
		for (const [step, { ranges }] of planned.plan.milestones.entries()) {
			const finalSeal = step === planned.plan.milestones.length - 1;
			const outcome = await opened.continuation.runStep({ step, ranges, finalSeal });
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 2000));
			if (finalSeal) {
				report = outcome.report;
				readbackQualified = outcome.candidate.readback.qualified;
			}
		}
		assert.ok(report, 'no sealed report');
		assert.equal(readbackQualified, false, 'fog must keep the D1 readback unqualified');
		assert.ok(report.labels.includes('sky-field-origin-independent'), 'atmosphere label missing');
		const fogGap = report.coverage?.gaps.find((gap) => gap.id === 'atmosphere-fog');
		assert.ok(fogGap, 'atmosphere-fog gap missing');
		assert.equal(fogGap.disposition, 'withheld', 'atmosphere must stay withheld');
		assert.equal(fogGap.drawnResult, 'withheld', 'fog run must not claim a drawn focused result');
		assert.equal(report.coverage?.drawn, false, 'coverage must report no drawn focused light');
		assert.ok(report.reconciliation, 'D5 reconciliation missing from report');
		const objectives = report.reconciliation!.objectives;
		const groups = report.terminal!.groups;
		const totalObjectives = groups.reduce((total, group) => total + group.objectives, 0);
		assert.equal(objectives.length, totalObjectives, 'reconciliation objective count mismatch');
		assert.equal(new Set(objectives.map((row) => row.objectiveId)).size, totalObjectives);
		for (const group of groups) {
			const rows = objectives.filter((row) => `${row.kind}:${row.regionKind}` === group.group);
			assert.equal(
				rows.filter((row) => row.status === 'missed').length,
				group.missed,
				`missed mismatch ${group.group}`,
			);
			assert.equal(
				rows.filter((row) => row.status === 'unsupported').length,
				group.unsupported,
				`unsupported mismatch ${group.group}`,
			);
		}
		assert.ok(report.strata, 'production strata missing from report');
		assert.equal(report.strata!.contract, 'g4-ws6-production-strata/v1');
		assert.ok(report.strata!.required > 0, 'no required strata accounted');
		assert.equal(
			report.strata!.limited.length,
			report.strata!.strata.filter((row) => row.status === 'limited').length,
			'limited list does not match stratum rows',
		);
		return {
			readbackQualified,
			labels: report.labels,
			coverage: report.coverage,
			terminal: report.terminal,
			reconciliation: {
				contract: report.reconciliation!.contract,
				causes: report.reconciliation!.causes,
				objectives: report.reconciliation!.objectives.length,
				statuses: report.reconciliation!.objectives.reduce<Record<string, number>>((counts, row) => {
					counts[row.status] = (counts[row.status] ?? 0) + 1;
					return counts;
				}, {}),
			},
			strata: report.strata,
		};
	} finally {
		fixture.dispose?.();
	}
}

const gain = await gainChange();
const atmosphere = await atmosphereRun();
const result = {
	contract: 'g4-cp3c2-coverage-evidence/v1',
	commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
	gainChange: gain,
	atmosphere,
};
writeFileSync(
	new URL('./c2-coverage-result.json', import.meta.url),
	`${JSON.stringify(result, null, 2)}\n`,
);
console.log(
	JSON.stringify(
		{
			gainChange: {
				basePlanKey: gain.base.planKey,
				dimmedPlanKey: gain.dimmed.planKey,
				labels: gain.dimmed.labels.filter((label) => label.includes('pilot') || label.includes('allocation')),
				pilotReplicates: gain.dimmed.pilotReplicates,
			},
			atmosphere: {
				readbackQualified: atmosphere.readbackQualified,
				labels: atmosphere.labels.filter(
					(label) => label.includes('sky-field') || label.includes('d1-'),
				),
				coverage: atmosphere.coverage,
				reconciliation: atmosphere.reconciliation,
				strata: {
					required: atmosphere.strata.required,
					observed: atmosphere.strata.observed,
					bounded: atmosphere.strata.bounded,
					limited: atmosphere.strata.limited,
				},
			},
		},
		null,
		2,
	),
);
