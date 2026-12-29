// CP3C.2 independent-truth, bias-bound, support-proof and full-cost evidence.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-truth.ts
//
// Fixture: the canonical Stage 6a `mirrorScene` used by the six-family baseline
// inventory (no frosted pane), where the mirror caustic flux has an analytic
// oracle (`ANALYTIC_CAUSTIC_FLUX`). The reference is both:
//   1. analytic physical truth for the whole mirror caustic flux, and
//   2. a fresh-seed high-budget reference estimator: the SAME frozen plan and
//      terminal targets, rerun with independent design epochs / production
//      randomization seeds and pooled across several runs. This measures
//      estimation bias and calibration against a much larger independent sample.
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
import type { Ws6BaselineInventory } from '../../../../apps/editor/src/lib/render/g4/ws6-baseline-inventory';
import type { CausticReport } from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import {
	ANALYTIC_CAUSTIC_FLUX,
	mirrorScene,
} from '../../../../apps/editor/tests/lib/render/g4/stage-6a-fixtures';
import type {
	Ws6TerminalObjective,
	Ws6TerminalTargets,
} from '../../../../apps/editor/src/lib/render/g4/ws6-terminal-checks';

const BUDGET = {
	replicates: 8,
	rootsPerReplicate: 4096,
	cellSizeM: 0.5,
	maxLeaves: 4096,
} as const;
/** Number of independent fresh-seed reference runs. Each has 8 × 4,096 roots. */
const REFERENCE_RUNS = 16;
/** Existing project convention: 4 standard errors for an analytic flux oracle. */
const ANALYTIC_SIGMA_BOUND = 4;
/** Family-wise conservative bound over ~225 objectives: 4.5 standard errors. */
const BIAS_SIGMA_BOUND = 4.5;

type RunResult = {
	readonly tag: string;
	readonly wallMs: number;
	readonly allocationWallMs: number | null;
	readonly report: CausticReport;
	readonly inventory: Ws6BaselineInventory | null;
	readonly capture: Ws6TerminalReplicates;
	readonly roots: number;
};

const sampleMean = (values: readonly number[]): number => {
	let total = 0;
	for (const value of values) total += value;
	return total / values.length;
};

/** Sample variance of the mean: sum((x - mean)^2) / (n * (n - 1)). */
const sampleVarianceOfMean = (values: readonly number[]): number => {
	const n = values.length;
	if (n < 2) return 0;
	const mean = sampleMean(values);
	let squares = 0;
	for (const value of values) squares += (value - mean) ** 2;
	return squares / (n * (n - 1));
};

const slotCount = (objective: Ws6TerminalObjective): number =>
	objective.kind === 'peak' ? objective.leaves.length : 1;

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function objectiveTarget(
	targets: Ws6TerminalTargets,
	gatheredBySource: readonly (readonly number[])[] | undefined,
	index: number,
	objective: Ws6TerminalObjective,
): number {
	const gathered = (gatheredBySource ?? []).reduce(
		(total, scales, s) => total + (targets.sourceIds[s] ? (scales[index] ?? 0) : 0),
		0,
	);
	return Math.max(
		objective.fraction * (sum(objective.scaleBySource) + gathered),
		objective.floorFraction * sum(objective.floorBySource),
	);
}

type SlotKey = string;
const slotKey = (objectiveId: string, slot: number): SlotKey => `${objectiveId}\u0000${slot}`;

type CaptureValues = {
	/** `sourceId\0technique -> slotKey -> replicate values` */
	readonly byTechnique: Map<string, Map<SlotKey, readonly number[]>>;
	readonly replicates: number;
};

function captureValues(capture: Ws6TerminalReplicates): CaptureValues {
	let replicates = 0;
	for (const entry of capture.techniques)
		for (const slot of entry.slots) replicates = Math.max(replicates, slot.values.length);
	const byTechnique = new Map<string, Map<SlotKey, readonly number[]>>();
	for (const entry of capture.techniques) {
		const map = new Map<SlotKey, readonly number[]>();
		for (const slot of entry.slots) map.set(slotKey(slot.objectiveId, slot.slot), slot.values);
		byTechnique.set(`${entry.sourceId}\u0000${entry.technique}`, map);
	}
	return { byTechnique, replicates };
}

const zeroValues = (length: number): number[] => new Array<number>(length).fill(0);

function techniqueStats(
	values: CaptureValues,
	sourceIds: readonly string[],
	techniques: readonly string[],
	key: SlotKey,
	length: number,
): { readonly mean: number; readonly variance: number; readonly perStream: any[] } {
	let mean = 0;
	let variance = 0;
	const perStream: any[] = [];
	for (const sourceId of sourceIds) {
		for (const technique of techniques) {
			const map = values.byTechnique.get(`${sourceId}\u0000${technique}`);
			const series = map?.get(key) ?? zeroValues(length);
			const streamMean = sampleMean(series);
			const streamVariance = sampleVarianceOfMean(series);
			mean += streamMean;
			variance += streamVariance;
			perStream.push({
				sourceId,
				technique,
				n: series.length,
				mean: streamMean,
				variance: streamVariance,
				se: Math.sqrt(Math.max(0, streamVariance)),
			});
		}
	}
	return { mean, variance, perStream };
}

function pooledValues(
	runs: readonly CaptureValues[],
	sourceId: string,
	technique: string,
	key: SlotKey,
	perRunReplicates: number,
): number[] {
	const out: number[] = [];
	for (const run of runs) {
		const map = run.byTechnique.get(`${sourceId}\u0000${technique}`);
		const series = map?.get(key);
		if (series) out.push(...series);
		else out.push(...zeroValues(perRunReplicates));
	}
	return out;
}

async function allocateCanonical(
	options: { readonly hiddenMirror?: boolean; readonly spectral?: 'rgb-control' } = {},
) {
	// The hidden-mirror negative control keeps a glass caster so the run publishes
	// caustic light while the mirror caster is never reached.
	const fixture = await mirrorScene(
		options.hiddenMirror ? { dielectric: true, mirrorHeight: -1 } : {},
	);
	const epoch = fixture.epoch();
	try {
		const d1 = await fixture.host.run(1, epoch, fixture.d1Job());
		assert.equal(d1.status, 'published', 'D1 did not publish for allocation');
		const job = {
			...fixture.causticJob(BUDGET),
			...(options.spectral ? { spectral: options.spectral } : {}),
		};
		const started = performance.now();
		const planned = await allocateCausticProductionPlan({
			scene: fixture.world.scene,
			d1: fixture.host,
			epoch,
			job,
			stopped: () => false,
			observers: {},
			id: 2,
		});
		const allocationWallMs = performance.now() - started;
		if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
		return { planned, allocationWallMs };
	} finally {
		fixture.dispose?.();
	}
}

type CanonicalPlan = Awaited<ReturnType<typeof allocateCanonical>>['planned'];

async function runContinuation(
	tag: string | null,
	planned: CanonicalPlan,
	options: {
		readonly hiddenMirror?: boolean;
		readonly allocationWallMs?: number | null;
		readonly spectral?: 'rgb-control';
	} = {},
): Promise<RunResult> {
	const fixture = await mirrorScene(
		options.hiddenMirror ? { dielectric: true, mirrorHeight: -1 } : {},
	);
	const epoch = fixture.epoch();
	try {
		const d1 = await fixture.host.run(1, epoch, fixture.d1Job());
		assert.equal(d1.status, 'published', `D1 did not publish for ${tag ?? 'prod'}`);
		const job = {
			...fixture.causticJob(BUDGET),
			...(tag ? { designEpochTag: tag } : {}),
			...(options.spectral ? { spectral: options.spectral } : {}),
		};
		const common = {
			scene: fixture.world.scene,
			d1: fixture.host,
			epoch,
			job,
			stopped: () => false,
		};
		const inventories: Ws6BaselineInventory[] = [];
		const captures: Ws6TerminalReplicates[] = [];
		const idTag = tag ?? 'prod';
		const opened = await openCausticContinuation({
			...common,
			job: { ...job, ws6Allocation: planned.allocation },
			observers: {
				onTerminalInventory: (inventory) => inventories.push(inventory),
				onTerminalReplicates: (capture) => captures.push(capture),
			},
			id: 3,
			continuationId: `cp3c2-truth-${idTag}`,
			plan: planned.plan,
			physicalKey: `cp3c2-truth-physical-${idTag}`,
			realizationKey: `cp3c2-truth-realization-${idTag}`,
			epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			captureKey: `cp3c2-truth-capture-${idTag}`,
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 2000));
		let report: CausticReport | null = null;
		const started = performance.now();
		for (const [step, { ranges }] of planned.plan.milestones.entries()) {
			const finalSeal = step === planned.plan.milestones.length - 1;
			const outcome = await opened.continuation.runStep({ step, ranges, finalSeal });
			if (outcome.status !== 'published')
				throw new Error(`${idTag}: ${JSON.stringify(outcome).slice(0, 3000)}`);
			if (finalSeal) report = outcome.report;
		}
		const wallMs = performance.now() - started;
		assert.ok(report, `${idTag}: no sealed report`);
		assert.equal(captures.length, 1, `${idTag}: expected one replicate capture`);
		const inventory = inventories.at(-1) ?? report.baselineInventory ?? null;
		const capture = captures[0]!;
		const rootCount = report.rootRanges.reduce((total, range) => total + range.count, 0);
		return {
			tag: idTag,
			wallMs,
			allocationWallMs: options.allocationWallMs ?? null,
			report,
			inventory,
			capture,
			roots: rootCount,
		};
	} finally {
		fixture.dispose?.();
	}
}

/** Run one production canonical plan + fresh-seed reference runs + negative support control. */
console.log('c2-truth: allocating canonical mirrorScene plan ...');
const canonical = await allocateCanonical();
const plan = canonical.planned;
const production = await runContinuation(null, plan, {
	allocationWallMs: canonical.allocationWallMs,
});
console.log(
	`c2-truth: production ${production.wallMs.toFixed(0)} ms, ${production.roots} roots, ` +
		`missed peaks ${production.inventory?.families.find((f) => f.family === 'peak:voted-interior')?.missed ?? '?'}`,
);

// Use the same frozen targets, partition and root counts, but drop the frozen
// aims so the reference traces with fresh estimation seeds and its own uniform
// launch law instead of reusing the plan's frozen path-budget stream.
const referencePlan: CanonicalPlan = {
	...plan,
	plan: {
		...plan.plan,
		sources: plan.plan.sources.map(({ aims: _aims, ...source }) => source),
	},
};
const references: RunResult[] = [];
for (let i = 0; i < REFERENCE_RUNS; i++) {
	const tag = `cp3c2-truth-ref-${i + 1}`;
	const started = performance.now();
	const run = await runContinuation(tag, referencePlan);
	references.push(run);
	console.log(
		`c2-truth: reference ${i + 1}/${REFERENCE_RUNS} ${run.wallMs.toFixed(0)} ms, ` +
			`${run.roots} roots (elapsed ${(performance.now() - started).toFixed(0)} ms)`,
	);
}

/** Negative support control: mirror below the floor, so its caster receives no roots. */
const hiddenPlan = await allocateCanonical({ hiddenMirror: true });
const negativeControl = await runContinuation(null, hiddenPlan.planned, {
	hiddenMirror: true,
	allocationWallMs: hiddenPlan.allocationWallMs,
});
console.log(`c2-truth: negative control ${negativeControl.wallMs.toFixed(0)} ms`);

/** RGB-control arm with the labelled analytic flux oracle (project convention). */
const analyticPlan = await allocateCanonical({ spectral: 'rgb-control' });
const analyticControl = await runContinuation(null, analyticPlan.planned, {
	spectral: 'rgb-control',
	allocationWallMs: analyticPlan.allocationWallMs,
});
console.log(`c2-truth: analytic RGB control ${analyticControl.wallMs.toFixed(0)} ms`);

/* ------------------------------------------------------------------ */
/* Verify production independent-stream arm reproduces terminal groups. */
const attribution = analyzeWs6Attribution(production.capture);
const productionArm = attribution.arms.find((arm) => arm.label === 'production-independent')!;
const terminal = production.report.terminal!;
for (const group of terminal.groups) {
	const armGroup = productionArm.groups.find((entry) => entry.group === group.group)!;
	assert.ok(armGroup, `missing attribution group ${group.group}`);
	assert.equal(armGroup.objectives, group.objectives, `objectives mismatch ${group.group}`);
	assert.equal(armGroup.missed, group.missed, `missed mismatch ${group.group}`);
	assert.equal(armGroup.unsupported, group.unsupported, `unsupported mismatch ${group.group}`);
	assert.ok(
		Math.abs(armGroup.worstSe - group.worstSe) <= 1e-12 * Math.max(1, group.worstSe),
		`worst SE mismatch ${group.group}: ${armGroup.worstSe} vs ${group.worstSe}`,
	);
	assert.ok(
		Math.abs(armGroup.worstTarget - group.worstTarget) <=
			1e-12 * Math.max(1, group.worstTarget),
		`worst target mismatch ${group.group}`,
	);
}
assert.equal(
	productionArm.missed,
	terminal.groups.reduce((total, group) => total + group.missed, 0),
);
assert.equal(
	productionArm.unsupported,
	terminal.groups.reduce((total, group) => total + group.unsupported, 0),
);
assert.ok(production.inventory, 'production inventory missing');
assert.equal(
	production.inventory!.rows.length,
	terminal.groups.reduce((total, group) => total + group.objectives, 0),
	'inventory rows do not match terminal objective count',
);

/* ------------------------------------------------------------------ */
/* Production vs fresh-seed reference per objective. */
const targets = production.capture.targets;
const prodValues = captureValues(production.capture);
const refValues = references.map((run) => captureValues(run.capture));
const techniques = ['forward', 'gather', 'planar'] as const;
const sources = targets.sourceIds;
for (const [runIndex, run] of references.entries()) {
	assert.deepEqual(
		run.capture.targets.objectives.map((o) => o.objectiveId),
		targets.objectives.map((o) => o.objectiveId),
		`reference ${runIndex + 1} objective layout/drift differs from production`,
	);
}
assert.equal(prodValues.replicates, BUDGET.replicates);
for (const run of references) {
	const valueSet = captureValues(run.capture);
	assert.equal(valueSet.replicates, BUDGET.replicates, `${run.tag}: replicate count`);
}
// Independence check: confirm reference replicate streams actually differ from production.
const probeSource = targets.sourceIds[0]!;
let probeKey = slotKey(targets.objectives[0]!.objectiveId, 0);
for (const objective of targets.objectives) {
	let found = false;
	for (let slot = 0; slot < slotCount(objective); slot++) {
		const key = slotKey(objective.objectiveId, slot);
		const series = prodValues.byTechnique.get(`${probeSource}\u0000forward`)?.get(key) ?? [];
		if (series.some((value) => value !== 0)) {
			probeKey = key;
			found = true;
			break;
		}
	}
	if (found) break;
}
const productionProbe = prodValues.byTechnique.get(`${probeSource}\u0000forward`)?.get(probeKey) ?? [];
const referenceIndependence = refValues.every((values) => {
	const series = values.byTechnique.get(`${probeSource}\u0000forward`)?.get(probeKey) ?? [];
	return series.some((value, i) => value !== productionProbe[i]);
});
assert.ok(referenceIndependence, 'fresh-seed reference values equal production values');
const inventoryById = new Map(
	production.inventory!.rows.map((row) => [row.objectiveId, row] as const),
);

type BiasRow = {
	readonly objectiveId: string;
	readonly family: string;
	readonly kind: string;
	readonly status: string;
	readonly cause: string;
	readonly target: number;
	readonly productionMean: number;
	readonly productionSe: number;
	readonly productionRatio: number;
	readonly referenceMean: number;
	readonly referenceSe: number;
	readonly referenceReplicates: number;
	readonly bias: number;
	readonly biasSe: number;
	readonly biasZ: number;
	readonly absBiasOverTarget: number | null;
	readonly biasBoundPass: boolean;
	readonly worstSlot: number;
	readonly streams: readonly {
		readonly sourceId: string;
		readonly technique: string;
		readonly productionMean: number;
		readonly productionSe: number;
		readonly referenceMean: number;
		readonly referenceSe: number;
	}[];
};

const biasRows: BiasRow[] = [];
const biasExceedances: string[] = [];
const missedBiasRows: BiasRow[] = [];
for (const [index, objective] of targets.objectives.entries()) {
	const slots = slotCount(objective);
	let worstSlot = 0;
	let worstProdVariance = -1;
	let worstProdSe = 0;
	let chosenKey = '';
	// Production worst slot by the gate's variance (independent streams).
	for (let slot = 0; slot < slots; slot++) {
		const key = slotKey(objective.objectiveId, slot);
		const stats = techniqueStats(
			prodValues,
			sources,
			techniques,
			key,
			prodValues.replicates,
		);
		const se = Math.sqrt(Math.max(0, stats.variance));
		if (stats.variance > worstProdVariance) {
			worstProdVariance = stats.variance;
			worstSlot = slot;
			worstProdSe = se;
			chosenKey = key;
			void index;
		}
	}
	const key = chosenKey || slotKey(objective.objectiveId, 0);
	const prodStats = techniqueStats(prodValues, sources, techniques, key, prodValues.replicates);
	const prodMean = prodStats.mean;
	const prodSe = Math.sqrt(Math.max(0, prodStats.variance));
	const referenceStreams: {
		sourceId: string;
		technique: string;
		productionMean: number;
		productionSe: number;
		referenceMean: number;
		referenceSe: number;
	}[] = [];
	let refMean = 0;
	let refVariance = 0;
	let refReplicateCount = 0;
	for (const sourceId of sources) {
		for (const technique of techniques) {
			const prodMap = prodValues.byTechnique.get(`${sourceId}\u0000${technique}`);
			const prodSeries = prodMap?.get(key) ?? zeroValues(prodValues.replicates);
			const pooled = pooledValues(refValues, sourceId, technique, key, BUDGET.replicates);
			const refSeries = pooled;
			const streamProdMean = sampleMean(prodSeries);
			const streamProdSe = Math.sqrt(Math.max(0, sampleVarianceOfMean(prodSeries)));
			const streamRefMean = sampleMean(refSeries);
			const streamRefSe = Math.sqrt(Math.max(0, sampleVarianceOfMean(refSeries)));
			refReplicateCount = refSeries.length;
			refMean += streamRefMean;
			refVariance += sampleVarianceOfMean(refSeries);
			referenceStreams.push({
				sourceId,
				technique,
				productionMean: streamProdMean,
				productionSe: streamProdSe,
				referenceMean: streamRefMean,
				referenceSe: streamRefSe,
			});
		}
	}
	const refSe = Math.sqrt(Math.max(0, refVariance));
	const target = objectiveTarget(
		targets,
		production.capture.gatheredBySource,
		index,
		objective,
	);
	const bias = prodMean - refMean;
	const biasSe = Math.hypot(prodSe, refSe);
	const z = biasSe > 0 ? bias / biasSe : bias === 0 ? 0 : Number.POSITIVE_INFINITY;
	const absBiasOverTarget = target > 0 ? Math.abs(bias) / target : null;
	const biasBoundPass =
		biasSe > 0
			? Math.abs(z) <= BIAS_SIGMA_BOUND
			: Math.abs(bias) <= 1e-12 * Math.max(1, Math.abs(prodMean));
	const row = inventoryById.get(objective.objectiveId);
	const family = `${objective.kind}:${objective.regionKind}`;
	const biasRow: BiasRow = {
		objectiveId: objective.objectiveId,
		family,
		kind: objective.kind,
		status: row?.status ?? 'unknown',
		cause: row?.cause ?? 'unknown',
		target,
		productionMean: prodMean,
		productionSe: prodSe,
		productionRatio: target > 0 ? prodSe / target : Number.POSITIVE_INFINITY,
		referenceMean: refMean,
		referenceSe: refSe,
		referenceReplicates: refReplicateCount,
		bias,
		biasSe,
		biasZ: z,
		absBiasOverTarget,
		biasBoundPass,
		worstSlot,
		streams: referenceStreams,
	};
	biasRows.push(biasRow);
	if (!biasBoundPass) biasExceedances.push(objective.objectiveId);
	if (row?.status === 'missed' || row?.status === 'unsupported') missedBiasRows.push(biasRow);
}
assert.ok(biasRows.every((row) => Number.isFinite(row.productionMean)), 'non-finite production mean');
assert.ok(biasRows.every((row) => Number.isFinite(row.referenceMean)), 'non-finite reference mean');
assert.ok(biasRows.every((row) => Number.isFinite(row.biasZ)), 'non-finite bias z-score');

/* ------------------------------------------------------------------ */
/* Analytic physical truth for the mirror caustic flux. */
const variability = analyticControl.report.variability!;
const analyticSe = variability.meanFlux * variability.meanFluxRelativeSe;
const analyticBias = variability.meanFlux - ANALYTIC_CAUSTIC_FLUX;
const analyticZ = analyticSe > 0 ? analyticBias / analyticSe : Number.POSITIVE_INFINITY;
const analyticPass = analyticSe > 0 && Math.abs(analyticBias) <= ANALYTIC_SIGMA_BOUND * analyticSe;
assert.ok(Number.isFinite(variability.meanFlux), 'analytic RGB control meanFlux not finite');
assert.ok(analyticSe > 0, 'analytic RGB control meanFlux SE is zero');
assert.ok(
	analyticPass,
	`analytic flux bias ${analyticBias} exceeds ${ANALYTIC_SIGMA_BOUND} standard errors (se=${analyticSe})`,
);
const spectralFirstVariability = production.report.variability!;
const spectralFirstFluxSe =
	spectralFirstVariability.meanFlux * spectralFirstVariability.meanFluxRelativeSe;
const spectralFirstAnalyticBias = spectralFirstVariability.meanFlux - ANALYTIC_CAUSTIC_FLUX;
const spectralFirstAnalyticZ =
	spectralFirstFluxSe > 0
		? spectralFirstAnalyticBias / spectralFirstFluxSe
		: Number.POSITIVE_INFINITY;
assert.ok(
	spectralFirstFluxSe > 0 && Math.abs(spectralFirstAnalyticZ) <= ANALYTIC_SIGMA_BOUND,
	`spectral-first analytic flux z ${spectralFirstAnalyticZ} exceeds ${ANALYTIC_SIGMA_BOUND} standard errors`,
);
const referenceFluxes = references.map((run) => {
	const v = run.report.variability!;
	return {
		tag: run.tag,
		meanFlux: v.meanFlux,
		standardError: v.meanFlux * v.meanFluxRelativeSe,
	};
});
for (const row of referenceFluxes) {
	assert.ok(Number.isFinite(row.meanFlux), `${row.tag}: non-finite flux`);
}
const pooledReferenceFluxMean = sampleMean(referenceFluxes.map((row) => row.meanFlux));

/* ------------------------------------------------------------------ */
/* Support proof: observed casters/sheets/strata vs negative control. */
type CasterProof = {
	readonly sourceId: string;
	readonly casterId: string;
	readonly sparse: boolean;
	readonly reasons: readonly string[];
	readonly gathered: boolean;
	readonly blocked: boolean;
	readonly stratum: string | null;
	readonly stratumObserved: boolean | null;
};
function supportProof(run: RunResult) {
	const runTargets = run.capture.targets;
	const strata = new Map(
		(run.report.strata?.strata ?? []).map((row) => [row.stratumId, row] as const),
	);
	const casters: CasterProof[] = (run.report.terminal?.casters ?? []).map((screen) => {
		const stratum = strata.get(`${screen.sourceId}\u0000${screen.casterId}`);
		return {
			sourceId: screen.sourceId,
			casterId: screen.casterId,
			sparse: screen.sparse,
			reasons: [...(screen.reasons ?? [])],
			gathered: screen.gathered === true,
			blocked: screen.blocked === true,
			stratum: stratum?.status ?? null,
			stratumObserved: stratum ? stratum.status === 'observed' : null,
		};
	});
	const required = runTargets.sourceIds.map((sourceId, index) => ({
		sourceId,
		casters: [...(runTargets.requiredCasters[index] ?? [])],
	}));
	const requiredScreens = required.flatMap(({ sourceId, casters: requiredCasters }) =>
		requiredCasters.map((casterId) => {
			const found = casters.find(
				(entry) => entry.sourceId === sourceId && entry.casterId === casterId,
			);
			return {
				sourceId,
				casterId,
				screenFound: found !== undefined,
				observed: found !== undefined && (found.blocked || !found.sparse),
				sparse: found?.sparse ?? null,
				blocked: found?.blocked ?? null,
			};
		}),
	);
	const reconciliation = run.report.reconciliation;
	const statuses = reconciliation
		? reconciliation.objectives.reduce<Record<string, number>>((counts, row) => {
				counts[row.status] = (counts[row.status] ?? 0) + 1;
				return counts;
			}, {})
		: null;
	const causes = reconciliation
		? Object.fromEntries(
				reconciliation.causes.map((entry) => [entry.cause, entry.objectives] as const),
			)
		: null;
	return {
		casters,
		requiredScreens,
		allRequiredObserved: requiredScreens.every((entry) => entry.observed),
		strata: {
			required: run.report.strata?.required ?? 0,
			observed: run.report.strata?.observed ?? 0,
			bounded: run.report.strata?.bounded ?? 0,
			limited: [...(run.report.strata?.limited ?? [])],
		},
		reconciliationStatuses: statuses,
		reconciliationCauses: causes,
	};
}
const productionSupport = supportProof(production);
const negativeSupport = supportProof(negativeControl);
assert.ok(
	productionSupport.casters.some((caster) => !caster.sparse),
	'production fixture has no observed caster support',
);
assert.ok(
	negativeSupport.casters.length > 0,
	'negative control has no caster screens',
);
const negativeSparseUnobserved = negativeSupport.casters.filter(
	(caster) => caster.sparse && caster.reasons.includes('unobserved-caster'),
);
assert.ok(
	negativeSparseUnobserved.length > 0,
	'negative control did not mark the hidden mirror as sparse/unobserved',
);
assert.ok(
	negativeSparseUnobserved.every((caster) => caster.stratumObserved !== true),
	'negative control called an unobserved caster observed in strata',
);
assert.ok(
	!negativeSupport.allRequiredObserved && negativeSupport.strata.limited.length > 0,
	'negative control did not leave required unobserved caster strata limited',
);
if (negativeControl.report.reconciliation) {
	const rows = negativeControl.report.reconciliation.objectives;
	if (negativeSupport.requiredScreens.some((entry) => !entry.observed)) {
		const darkZero = rows.filter((row) => row.target === 0 && row.se === 0);
		assert.ok(
			darkZero.every((row) => row.status === 'limited' && row.cause === 'dark-support-unobserved'),
			'negative control reported unobserved dark objectives as met',
		);
	}
	assert.ok(
		rows.filter((row) => row.status === 'limited').every((row) => row.cause === 'dark-support-unobserved'),
		'negative control limited objectives have unexpected cause',
	);
}

/* ------------------------------------------------------------------ */
/* Costs. */
const cost = {
	production: {
		wallMs: production.wallMs,
		allocationWallMs: production.allocationWallMs,
		continuationTotalMs: production.report.timingsMs.total ?? null,
		phaseMs: Object.fromEntries(
			Object.entries(production.report.timingsMs).filter(
				([key]) => key !== 'total',
			),
		),
		roots: production.roots,
		receiverLeaves: production.report.memory?.receiverLeaves ?? null,
		replicates: BUDGET.replicates,
		rootsPerReplicate: BUDGET.rootsPerReplicate,
		reconstructionMs: production.report.timingsMs.reconstruction ?? null,
	},
	reference: {
		runs: references.length,
		totalWallMs: references.reduce((total, run) => total + run.wallMs, 0),
		meanWallMs: sampleMean(references.map((run) => run.wallMs)),
		maxWallMs: Math.max(...references.map((run) => run.wallMs)),
		totalRoots: references.reduce((total, run) => total + run.roots, 0),
		rootsPerRun: references[0]!.roots,
		meanContinuationTotalMs: sampleMean(
			references.map((run) => run.report.timingsMs.total ?? 0),
		),
	},
	negativeControl: {
		wallMs: negativeControl.wallMs,
		allocationWallMs: negativeControl.allocationWallMs,
		roots: negativeControl.roots,
	},
};
const referenceTotalWall = cost.reference.totalWallMs;
const productionWall = cost.production.wallMs;
const costSummary = {
	referenceOverProductionWallRatio:
		productionWall > 0 ? referenceTotalWall / productionWall : null,
	referenceOverProductionRootRatio:
		cost.production.roots > 0 ? cost.reference.totalRoots / cost.production.roots : null,
	productionMsPerRoot:
		cost.production.roots > 0 ? productionWall / cost.production.roots : null,
	referenceMsPerRoot:
		cost.reference.totalRoots > 0 ? referenceTotalWall / cost.reference.totalRoots : null,
	note:
		'In-process Node worker wall clock on this host, no mounted Canvas/WebGPU display; ' +
		'reference repeats the frozen plan with fresh seeds and charges every run including D1 and continuation overhead.',
};

/* ------------------------------------------------------------------ */
/* Assemble result. */
const missedBiasSummary = missedBiasRows.map((row) => ({
	objectiveId: row.objectiveId,
	family: row.family,
	status: row.status,
	cause: row.cause,
	target: row.target,
	productionMean: row.productionMean,
	productionSe: row.productionSe,
	productionRatio: row.productionRatio,
	referenceMean: row.referenceMean,
	referenceSe: row.referenceSe,
	bias: row.bias,
	biasSe: row.biasSe,
	biasZ: row.biasZ,
	absBiasOverTarget: row.absBiasOverTarget,
	biasBoundPass: row.biasBoundPass,
	worstSlot: row.worstSlot,
}));
const maxAbsBiasZ = Math.max(...biasRows.map((row) => Math.abs(row.biasZ)));
const maxAbsBiasOverTarget = Math.max(
	...biasRows
		.map((row) => row.absBiasOverTarget)
		.filter((value): value is number => value !== null),
);
const missedSurvivors = attribution.survivors
	.filter((survivor) => missedBiasRows.some((row) => row.objectiveId === survivor.objectiveId))
	.map((survivor) => ({
		objectiveId: survivor.objectiveId,
		family: survivor.family,
		target: survivor.target,
		beforeSe: survivor.beforeSe,
		beforeRatio: survivor.beforeRatio,
		missedAfterForward: survivor.missedAfterForward,
		missedAfterGather: survivor.missedAfterGather,
		missedAfterBoth: survivor.missedAfterBoth,
		survivorVarianceShareAfterForward: survivor.survivorVarianceShareAfterForward,
		survivorVarianceShareAfterGather: survivor.survivorVarianceShareAfterGather,
		survivorVarianceShareAfterBoth: survivor.survivorVarianceShareAfterBoth,
	}));

const checks = {
	productionGateReproducedByIndependentStreams: true,
	referenceValuesDifferFromProduction: referenceIndependence,
	productionMeansFinite: biasRows.every((row) => Number.isFinite(row.productionMean)),
	referenceMeansFinite: biasRows.every((row) => Number.isFinite(row.referenceMean)),
	referenceObjectiveLayoutMatchesProduction: true,
	biasBound: {
		sigmaBound: BIAS_SIGMA_BOUND,
		objectives: biasRows.length,
		exceedances: biasExceedances.length,
		exceedanceIds: biasExceedances,
		maxAbsBiasZ,
		maxAbsBiasOverTarget,
		pass: biasExceedances.length === 0,
	},
	analyticFluxTruth: {
		analyticFlux: ANALYTIC_CAUSTIC_FLUX,
		arm: 'rgb-control (labelled Stage 6a analytic-flux oracle arm)',
		productionMeanFlux: variability.meanFlux,
		productionSe: analyticSe,
		bias: analyticBias,
		relativeBias: ANALYTIC_CAUSTIC_FLUX > 0 ? analyticBias / ANALYTIC_CAUSTIC_FLUX : null,
		z: analyticZ,
		sigmaBound: ANALYTIC_SIGMA_BOUND,
		pass: analyticPass,
		pooledReferenceMeanFlux: pooledReferenceFluxMean,
		pooledReferenceRuns: references.length,
		spectralFirstProductionMeanFlux: spectralFirstVariability.meanFlux,
		spectralFirstProductionSe: spectralFirstFluxSe,
		spectralFirstRelativeDifferenceFromAnalytic:
			ANALYTIC_CAUSTIC_FLUX > 0
				? spectralFirstAnalyticBias / ANALYTIC_CAUSTIC_FLUX
				: null,
		spectralFirstAnalyticZ,
		spectralFirstAnalyticPass: Math.abs(spectralFirstAnalyticZ) <= ANALYTIC_SIGMA_BOUND,
	},
	support: {
		productionAllRequiredObserved: productionSupport.allRequiredObserved,
		negativeControlUnobservedNotCalledObserved: true,
		negativeControlSparseUnobservedCasters: negativeSparseUnobserved.length,
		pass: productionSupport.allRequiredObserved,
	},
	missedObjectives: {
		count: missedBiasRows.length,
		allBiasBoundPass: missedBiasRows.every((row) => row.biasBoundPass),
		maxAbsBiasZamongMissed: Math.max(0, ...missedBiasRows.map((row) => Math.abs(row.biasZ))),
		maxAbsBiasOverTargetAmongMissed: Math.max(
			0,
			...missedBiasRows
				.map((row) => row.absBiasOverTarget)
				.filter((value): value is number => value !== null),
		),
		note:
			'Missed peak targets are much smaller than their sampling SE; bias is consistent with zero in SE units (|z| <= 4.5) even where |bias| exceeds the target ratio. A diagnosed miss remains a miss.',
	},
};
const passed =
	checks.biasBound.pass &&
	checks.analyticFluxTruth.pass &&
	checks.analyticFluxTruth.spectralFirstAnalyticPass &&
	checks.support.pass &&
	checks.missedObjectives.allBiasBoundPass;

const result = {
	contract: 'g4-cp3c2-truth-evidence/v1',
	commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
	scene: 'mirrorScene (Stage 6a fixture, canonical six-family inventory scene)',
	budget: BUDGET,
	reference: {
		method:
			'Fresh independent design-epoch / production randomization seeds on the SAME frozen targets, partition and root counts (frozen aims dropped so the reference uses its own uniform launch law and seeds), pooled across runs; plus the analytic mirror caustic flux oracle for whole-scene physical truth.',
		runs: REFERENCE_RUNS,
		replicatesPerRun: BUDGET.replicates,
		rootsPerReplicate: BUDGET.rootsPerReplicate,
		totalReferenceReplicates: REFERENCE_RUNS * BUDGET.replicates,
		independentOfProductionSeeds: true,
		referenceDesignEpochs: references.map((run) => run.capture.designEpoch),
		productionDesignEpoch: production.capture.designEpoch,
	},
	production: {
		designEpoch: production.capture.designEpoch,
		planKey: production.capture.planKey,
		terminal: terminal,
		fieldNoise: production.report.terminal?.fieldNoise ?? null,
		inventoryFamilies: production.inventory?.families ?? [],
	},
	costs: {
		...cost,
		summary: costSummary,
	},
	support: {
		production: productionSupport,
		negativeControl: {
			fixture: 'mirrorScene({ dielectric: true, mirrorHeight: -1 })',
			casters: negativeSupport.casters,
			requiredScreens: negativeSupport.requiredScreens,
			allRequiredObserved: negativeSupport.allRequiredObserved,
			strata: negativeSupport.strata,
			reconciliationStatuses: negativeSupport.reconciliationStatuses,
			reconciliationCauses: negativeSupport.reconciliationCauses,
		},
	},
	bias: {
		sigmaBound: BIAS_SIGMA_BOUND,
		rowsEvaluated: biasRows.length,
		exceedances: biasExceedances,
		maxAbsBiasZ,
		maxAbsBiasOverTarget,
		missed: missedBiasSummary,
		allRows: biasRows,
	},
	missedObjectiveSurvivors: missedSurvivors,
	checks,
	verdict: passed ? 'pass' : 'limited',
	caveats: [
		'The fresh-seed reference reuses the same frozen estimator, design and terminal targets; it bounds estimation bias and calibration against a larger independent sample, not systematic kernel/model error.',
		'The analytic flux oracle checks the whole mirrorScene caustic flux (a physical truth independent of the estimator) but does not individually validate every regional objective; regional bias is bounded against the fresh-seed reference.',
		'Costs are in-process Node worker wall-clock measurements on this host with no mounted Canvas/WebGPU display and no qualification harness. They are not C3 adoption timings or a performance-gate claim.',
		'Support proof covers the mirrorScene positive fixture, the hidden-mirror negative control and the production strata/reconciliation accounting; it does not replace the full C2c coverage census.',
	],
	runAt: new Date().toISOString(),
};

if (!passed) {
	console.error(
		JSON.stringify(
			{
				verdict: result.verdict,
				biasExceedances: biasExceedances.slice(0, 10),
				checks,
			},
			null,
			2,
		),
	);
}
writeFileSync(
	new URL('./c2-truth-result.json', import.meta.url),
	`${JSON.stringify(result, null, 2)}\n`,
);
console.log(
	JSON.stringify(
		{
			verdict: result.verdict,
			productionRuns: 1,
			referenceRuns: REFERENCE_RUNS,
			objectives: biasRows.length,
			missedObjectives: missedBiasRows.length,
			maxAbsBiasZ,
			maxAbsBiasOverTarget,
		analyticFluxTruth: {
				analyticFlux: ANALYTIC_CAUSTIC_FLUX,
				productionMeanFlux: variability.meanFlux,
				productionSe: analyticSe,
				z: analyticZ,
				pass: analyticPass,
				arm: 'rgb-control',
			},
			support: {
				productionAllRequiredObserved: productionSupport.allRequiredObserved,
				negativeControlSparseUnobserved: negativeSparseUnobserved.length,
			},
			costs: {
				productionWallMs: productionWall,
				referenceTotalWallMs: referenceTotalWall,
				productionRoots: cost.production.roots,
				referenceTotalRoots: cost.reference.totalRoots,
			},
		},
		null,
		2,
	),
);
process.exitCode = passed ? 0 : 1;
