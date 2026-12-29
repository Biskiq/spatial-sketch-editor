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
import { produceCaustic, type CausticReport } from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import { createCausticRelightableStore } from '../../../../apps/editor/src/lib/render/g4/relightable-store';
import { createOpticalCapacity } from '../../../../apps/editor/src/lib/render/optics/capacity';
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

async function relightGainChange() {
	const fixture = await mirrorScene();
	const epoch = fixture.epoch();
	const capacity = createOpticalCapacity();
	const store = createCausticRelightableStore(capacity);
	let id = 1;
	const sourcesAt = (gain: number) => ({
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
	});
	try {
		const sources = sourcesAt(1);
		const job = { ...fixture.causticJob(BUDGET), sources };
		assert.equal((await fixture.host.run(id++, epoch, { ...fixture.d1Job(), sources })).status, 'published');
		const common = { scene: fixture.world.scene, d1: fixture.host, epoch, job, stopped: () => false };
		const planned = await allocateCausticProductionPlan({ ...common, observers: {}, id: id++ });
		if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
		const opened = await openCausticContinuation({
			...common,
			observers: { relightable: store },
			job: { ...job, ws6Allocation: planned.allocation },
			id: id++,
			continuationId: 'cp3c2-coverage-relight',
			plan: planned.plan,
			physicalKey: 'cp3c2-coverage-relight-physical',
			realizationKey: 'cp3c2-coverage-relight-realization',
			epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			captureKey: 'cp3c2-coverage-relight-capture',
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 2000));
		let sealed: Awaited<ReturnType<typeof opened.continuation.runStep>> | null = null;
		for (const [step, { ranges }] of planned.plan.milestones.entries()) {
			sealed = await opened.continuation.runStep({
				step,
				ranges,
				finalSeal: step === planned.plan.milestones.length - 1,
			});
			if (sealed.status !== 'published') throw new Error(JSON.stringify(sealed).slice(0, 2000));
		}
		if (!sealed || sealed.status !== 'published') throw new Error('no sealed outcome');
		assert.ok(sealed.report.labels.includes('relight-retained'));
		assert.ok(sealed.report.reconciliation, 'sealed relight reconciliation missing');
		assert.ok(sealed.report.strata, 'sealed relight strata missing');
		assert.ok(sealed.report.coverage, 'sealed relight coverage missing');
		assert.ok(sealed.report.baselineInventory, 'sealed relight inventory missing');
		const sealedCauses = sealed.report.reconciliation.causes;
		assert.ok(
			sealed.report.reconciliation.objectives
				.filter((row) => row.status === 'missed')
				.every((row) => row.cause === 'variance'),
			'sealed misses must have controlled-replay variance causes',
		);
		assert.ok(!sealedCauses.some((row) => row.cause === 'unproven'), 'sealed misses remained unproven');
		const doubled = sourcesAt(2);
		const doubledJob = { ...fixture.causticJob(BUDGET), sources: doubled };
		assert.equal((await fixture.host.run(id++, epoch, { ...fixture.d1Job(), sources: doubled })).status, 'published');
		const relit = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			id++,
			epoch,
			doubledJob,
			() => false,
			{ capacity, relightable: store },
		);
		if (relit.status !== 'published') throw new Error(JSON.stringify(relit).slice(0, 2000));
		assert.ok(relit.report.labels.includes('relight-reused'));
		assert.ok(relit.report.labels.includes('relight-gains-changed'));
		assert.equal(relit.report.lifecycle.relight.mode, 'recombined');
		assert.equal(relit.report.roots, 0);
		assert.ok(relit.report.reconciliation, 'relight reconciliation missing');
		assert.equal(
			relit.report.reconciliation.objectives.length,
			sealed.report.reconciliation.objectives.length,
			'relight objective count changed',
		);
		assert.ok(
			relit.report.reconciliation.objectives
				.filter((row) => row.status === 'missed')
				.every((row) => row.cause === 'variance'),
			'relight misses must have controlled-replay variance causes',
		);
		assert.ok(
			!relit.report.reconciliation.causes.some((row) => row.cause === 'unproven'),
			'relight misses remained unproven',
		);
		assert.ok(relit.report.strata, 'relight strata missing');
		assert.ok(relit.report.coverage, 'relight coverage missing');
		assert.ok(relit.report.baselineInventory, 'relight inventory missing');
		assert.ok(relit.report.baselineInventory.rows.length > 0, 'relight inventory empty');
		const summarize = (report: CausticReport) => ({
			labels: report.labels,
			roots: report.roots,
			relightMode: report.lifecycle.relight.mode,
			coverage: report.coverage,
			reconciliation: {
				contract: report.reconciliation!.contract,
				causes: report.reconciliation!.causes,
				objectives: report.reconciliation!.objectives.length,
				statuses: report.reconciliation!.objectives.reduce<Record<string, number>>((counts, row) => {
					counts[row.status] = (counts[row.status] ?? 0) + 1;
					return counts;
				}, {}),
			},
			strata: {
				required: report.strata!.required,
				observed: report.strata!.observed,
				bounded: report.strata!.bounded,
				limited: report.strata!.limited.length,
			},
			inventoryRows: report.baselineInventory!.rows.length,
		});
		return { sealed: summarize(sealed.report), relit: summarize(relit.report), recombined: true };
	} finally {
		store.releaseAll();
		fixture.dispose?.();
	}
}

const gain = await gainChange();
const atmosphere = await atmosphereRun();
const relight = await relightGainChange();
const result = {
	contract: 'g4-cp3c2-coverage-evidence/v1',
	commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
	gainChange: gain,
	atmosphere,
	relight,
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
			relight: {
				sealed: {
					labels: relight.sealed.labels.filter((label) => label.startsWith('relight-')),
					causes: relight.sealed.reconciliation.causes,
					coverageDrawn: relight.sealed.coverage.drawn,
				},
				relit: {
					labels: relight.relit.labels.filter((label) => label.startsWith('relight-')),
					mode: relight.relit.relightMode,
					roots: relight.relit.roots,
					causes: relight.relit.reconciliation.causes,
					coverageDrawn: relight.relit.coverage.drawn,
					inventoryRows: relight.relit.inventoryRows,
				},
			},
		},
		null,
		2,
	),
);
