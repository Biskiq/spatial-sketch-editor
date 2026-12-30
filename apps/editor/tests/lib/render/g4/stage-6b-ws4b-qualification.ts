/**
 * G4 Stage 6b WS4b · relightable retention and source recombination qualification.
 *
 * Drives the production caustic producer on real V1 mirror fixtures (studio and
 * D1-coupled routes) and the production worker host (createSceneHost + optical
 * client + caustic controller + publication binding). Produces empirical value
 * curves (source count, top-K retention, capacity admission/eviction ladder),
 * exact frozen-field arithmetic verification against independent algebra,
 * statistical compatibility against an 8-run independent cold full trace
 * (failure to reject at 95% two-sided Welch Student-t, not a proven equivalence
 * bound), and paired full-recompute vs gain-only relight latency. No test-only
 * lighting, retention or scheduling path is used.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { totalmem } from 'node:os';
import { createOpticalCapacity, type OpticalCapacity } from '$lib/render/optics/capacity';
import {
	DEFAULT_CAUSTIC_BUDGET,
	produceCaustic,
	type CausticJob,
	type CausticOutcome,
} from '$lib/render/g4/caustic-producer';
import {
	buildRelightTransportContext,
	createCausticRelightableStore,
	type CausticRelightableStore,
} from '$lib/render/g4/relightable-store';
import { worldKeyOf } from '$lib/render/g4/world-objects';
import { releaseReceiverGeometry } from '$lib/render/g4/receiver-geometry-cache';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { mirrorScene } from './stage-6a-fixtures';
import { SceneWorker, setup, until } from './stage-6a-worker-harness';

type Published = Extract<CausticOutcome, { status: 'published' }>;
type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
type Harness = ReturnType<typeof setup>;
type Field = Published['candidate']['field'];
type RelightReport = Published['report']['lifecycle']['relight'];

const MiB = 1024 * 1024;
const round = (value: number, digits = 6) => Number(value.toPrecision(digits));

// Two-sided 95% Student-t critical values by degrees of freedom; df above 30
// uses the conservative df=30 value.
const T95_BY_DF: readonly number[] = [
	0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
	2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08,
	2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

function welchStudentT(seA: number, nA: number, seB: number, nB: number) {
	const va = seA * seA;
	const vb = seB * seB;
	const termA = nA > 1 ? (va * va) / (nA - 1) : 0;
	const termB = nB > 1 ? (vb * vb) / (nB - 1) : 0;
	const rawDf = termA + termB > 0 ? ((va + vb) * (va + vb)) / (termA + termB) : 30;
	const dfFloor = Math.max(1, Math.min(30, Math.floor(rawDf)));
	return { df: round(rawDf, 3), tCritical95: T95_BY_DF[dfFloor]! };
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`WS4b qualification failed: ${message}`);
}

function pointBothSourcesAtMirror(fixture: Fixture) {
	const moon = fixture.sources.lights.find(
		(candidate) => candidate.kind === 'distant' && candidate.key === 'moon',
	);
	assert(moon && moon.kind === 'distant', 'fixture has moon');
	(moon as unknown as { direction: [number, number, number] }).direction = [0.8, 0.6, 0];
}

function addExtraDistantSources(fixture: Fixture, count: number) {
	if (count <= 2) return;
	const lights = fixture.sources.lights as unknown[];
	const baseAngle = Math.atan2(0.6, 0.8);
	for (let index = 0; index < count - 2; index++) {
		const angle = baseAngle + Math.sin(index * 1.7) * 0.22;
		const irradiance = 1.8 - index * 0.09;
		lights.push({
			kind: 'distant',
			key: `extra-${String(index + 1).padStart(2, '0')}`,
			direction: [Math.cos(angle), Math.sin(angle), 0],
			irradiance: [irradiance, irradiance, irradiance],
		});
	}
}

async function sourceFixture(count: number, key: string): Promise<Fixture> {
	const fixture = await mirrorScene({ twoSources: true });
	pointBothSourcesAtMirror(fixture);
	const lights = fixture.sources.lights as unknown[];
	if (count === 1) {
		const moonIndex = lights.findIndex(
			(light) => (light as { key?: string }).key === 'moon',
		);
		assert(moonIndex >= 0, 'moon exists');
		lights.splice(moonIndex, 1);
	} else {
		addExtraDistantSources(fixture, count);
	}
	(fixture.sources as { key: string }).key = key;
	return fixture;
}

function scaleSource(fixture: Fixture, id: string, factor: number, tag: string) {
	const light = fixture.sources.lights.find((candidate) => candidate.key === id);
	assert(light, `source ${id} exists`);
	if (light.kind === 'distant') {
		(light as unknown as { irradiance: number[] }).irradiance = light.irradiance.map(
			(value) => value * factor,
		);
	} else if (light.kind === 'point') {
		(light as unknown as { intensity: number[] }).intensity = light.intensity.map(
			(value) => value * factor,
		);
	} else {
		(light as unknown as { radiance: number[] }).radiance = light.radiance.map(
			(value) => value * factor,
		);
	}
	(fixture.sources as { key: string }).key = `${fixture.sources.key}@${tag}@${factor}`;
}

function setDistantRgb(
	fixture: Fixture,
	id: string,
	rgb: readonly [number, number, number],
	tag: string,
) {
	const light = fixture.sources.lights.find(
		(candidate) => candidate.kind === 'distant' && candidate.key === id,
	);
	assert(light && light.kind === 'distant', `distant source ${id} exists`);
	(light as unknown as { irradiance: [number, number, number] }).irradiance = [
		rgb[0],
		rgb[1],
		rgb[2],
	];
	(fixture.sources as { key: string }).key = `${fixture.sources.key}@${tag}`;
}

function releaseFixture(fixture: Fixture, store?: CausticRelightableStore) {
	store?.releaseAll();
	releaseReceiverGeometry(fixture.world.scene);
}

async function runProducer(input: {
	fixture: Fixture;
	capacity: OpticalCapacity;
	store?: CausticRelightableStore;
	id: number;
	budget: CausticJob['budget'];
	route?: CausticJob['route'];
	onPhase?: (phase: string) => void;
}) {
	const job: CausticJob = {
		...input.fixture.causticJob(input.budget),
		...(input.route ? { route: input.route } : {}),
	};
	const phases: string[] = [];
	const started = performance.now();
	const outcome = await produceCaustic(
		input.fixture.world.scene,
		input.fixture.host,
		input.id,
		input.fixture.epoch(),
		job,
		() => false,
		{
			capacity: input.capacity,
			...(input.store ? { relightable: input.store } : {}),
			onPhase: (phase) => {
				phases.push(phase);
				input.onPhase?.(phase);
			},
		},
	);
	return { outcome, phases, wallMs: performance.now() - started };
}

function maxCombinedFieldError(base: Field, relit: Field, relight: RelightReport) {
	const gains = relight.gains;
	let maxAbs = 0;
	let scale = 0;
	for (const cellId of base.cellIds) {
		const baseCell = base.cells[cellId]!;
		const relitCell = relit.cells[cellId]!;
		for (let c = 0; c < base.dimension; c++) {
			let expected = 0;
			for (const sourceId of relight.retainedChannels) {
				const values = baseCell.perSource[sourceId]!.valuesBase;
				expected += (gains[sourceId] ?? 1) * (values[c] ?? 0);
			}
			for (const sourceId of relight.residualSources) {
				const values = baseCell.perSource[sourceId]!.valuesBase;
				expected += values[c] ?? 0;
			}
			const actual = relitCell.combinedValues[c] ?? 0;
			maxAbs = Math.max(maxAbs, Math.abs(actual - expected));
			scale = Math.max(scale, Math.abs(expected), Math.abs(actual));
		}
	}
	return { maxAbs, maxRelative: scale > 0 ? maxAbs / scale : maxAbs };
}

function fieldLuminanceFlux(field: Field) {
	let sum = 0;
	for (const cellId of field.cellIds) {
		const cell = field.cells[cellId]!;
		const [r = 0, g = 0, b = 0] = cell.combinedValues;
		sum += cell.coveredAreaM2 * (0.2126 * r + 0.7152 * g + 0.0722 * b);
	}
	return sum;
}

function patchesLuminanceSum(readback: Published['candidate']['readback']) {
	const incident = readback.caustic.patches?.incident ?? [];
	let sum = 0;
	for (let i = 0; i + 2 < incident.length; i += 3) {
		sum += 0.2126 * incident[i]! + 0.7152 * incident[i + 1]! + 0.0722 * incident[i + 2]!;
	}
	return sum;
}

function reportSummary(outcome: Published) {
	const relight = outcome.report.lifecycle.relight;
	return {
		mode: relight.mode,
		outcome: relight.outcome,
		forwardSkipped: relight.forwardSkipped,
		missReason: relight.missReason,
		topK: relight.topK,
		retainedChannels: relight.retainedChannels,
		residualSources: relight.residualSources,
		retainedRootsPerReplicate: relight.retainedRootsPerReplicate,
		retainedBytes: relight.retainedBytes,
		retainedFieldBytes: relight.retainedFieldBytes,
		retainedMomentBytes: relight.retainedMomentBytes,
		recomputeCostMs: round(relight.recomputeCostMs, 4),
		rootsForwarded: outcome.report.roots,
		phasesMs: {
			total: round(outcome.report.timingsMs.total ?? 0, 4),
			forward: round(outcome.report.timingsMs.forward ?? 0, 4),
			reconstruction: round(outcome.report.timingsMs.reconstruction ?? 0, 4),
			relight: round(outcome.report.timingsMs.relight ?? 0, 4),
			readback: round(
				outcome.report.timingsMs['studio-readback'] ?? outcome.report.timingsMs['coupled-d1'] ?? 0,
				4,
			),
		},
		memory: outcome.report.memory
			? {
					retainedChannels: outcome.report.memory.retainedChannels,
					retainedEntryBytes: outcome.report.memory.retainedEntryBytes,
					retainedFieldSharedBytes: outcome.report.memory.retainedFieldSharedBytes,
					retainedResidualSources: outcome.report.memory.retainedResidualSources,
					relightForwardSkipped: outcome.report.memory.relightForwardSkipped,
					relightRecombinedCells: outcome.report.memory.relightRecombinedCells,
					fieldBytes: outcome.report.memory.fieldBytes,
				}
			: null,
		labels: outcome.report.labels,
	};
}

function baseBudget(topK = 4): CausticJob['budget'] {
	return {
		replicates: 2,
		rootsPerReplicate: 128,
		cellSizeM: 0.25,
		maxLeaves: 512,
		relightTopK: topK,
	};
}

async function sourceCountCurve() {
	const rows = [];
	for (const count of [1, 2, 4, 8, 16]) {
		const fixture = await sourceFixture(count, `ws4b-source-count-${count}`);
		const capacity = createOpticalCapacity({ gpu: 32 * MiB, cpu: 32 * MiB });
		const store = createCausticRelightableStore(capacity);
		try {
			const trace = await runProducer({
				fixture,
				capacity,
				store,
				id: 1,
				budget: baseBudget(),
				route: 'studio-no-d1',
			});
			assert(trace.outcome.status === 'published', `source count ${count} base published`);
			const base = trace.outcome;
			const baseRelight = base.report.lifecycle.relight;
			assert(baseRelight.outcome === 'retained', `source count ${count} retained`);
			assert(base.report.variability, `source count ${count} variability`);

			const target = baseRelight.retainedChannels[0]!;
			const factor = 2;
			scaleSource(fixture, target, factor, 'sweep');
			const gain = await runProducer({
				fixture,
				capacity,
				store,
				id: 2,
				budget: baseBudget(),
				route: 'studio-no-d1',
			});
			assert(gain.outcome.status === 'published', `source count ${count} gain published`);
			const relit = gain.outcome;
			const relight = relit.report.lifecycle.relight;
			assert(relight.mode === 'recombined', `source count ${count} recombined`);
			assert(relight.forwardSkipped, `source count ${count} forward skipped`);
			assert(relit.report.roots === 0, `source count ${count} zero forwarded roots`);
			assert(!gain.phases.includes('forward'), `source count ${count} no forward phase`);
			assert(relit.report.variability, `source count ${count} relit variability`);
			const arithmetic = maxCombinedFieldError(base.candidate.field, relit.candidate.field, relight);
			assert(arithmetic.maxRelative < 1e-12, `source count ${count} arithmetic parity`);
			const stats = store.stats();
			const capacityStats = capacity.stats();
			const entry = capacityStats.owners['g4-relightable-retention']?.cpu ?? 0;
			rows.push({
				sources: count,
				retainedChannels: relight.retainedChannels.length,
				residualSources: relight.residualSources.length,
				baseTraceMs: round(trace.wallMs, 4),
				baseForwardMs: round(base.report.timingsMs.forward ?? 0, 4),
				baseReconstructionMs: round(base.report.timingsMs.reconstruction ?? 0, 4),
				gainRelightMs: round(gain.wallMs, 4),
				gainRelightPhaseMs: round(relit.report.timingsMs.relight ?? 0, 4),
				gainReadbackMs: round(relit.report.timingsMs['studio-readback'] ?? 0, 4),
				avoidedForwardMs: round(base.report.timingsMs.forward ?? 0, 4),
				retainedBytes: relight.retainedBytes,
				retainedFieldSharedBytes: relight.retainedFieldBytes,
				retainedMomentBytes: relight.retainedMomentBytes,
				capacityOwnerBytes: entry,
				capacityReproducibleBytes: capacityStats.byClass['reproducible-cache'].cpu,
				capacityPeakCpuBytes: relit.report.memory?.capacityPeakCpuBytes ?? null,
				rootsForwardedOnGain: relit.report.roots,
				forwardSkippedOnGain: relight.forwardSkipped,
				arithmeticMaxRelativeError: arithmetic.maxRelative,
				hits: stats.hits,
				stores: stats.stores,
				entries: stats.entries,
				labels: relit.report.labels,
			});
		} finally {
			fixture && releaseFixture(fixture, store);
		}
	}
	return rows;
}

async function topKCurve() {
	const rows = [];
	for (const topK of [1, 2, 4, 8]) {
		const fixture = await sourceFixture(8, `ws4b-topk-${topK}`);
		const capacity = createOpticalCapacity({ gpu: 32 * MiB, cpu: 32 * MiB });
		const store = createCausticRelightableStore(capacity);
		try {
			const trace = await runProducer({
				fixture,
				capacity,
				store,
				id: 1,
				budget: baseBudget(topK),
				route: 'studio-no-d1',
			});
			assert(trace.outcome.status === 'published', `topK ${topK} base published`);
			const base = trace.outcome;
			const baseRelight = base.report.lifecycle.relight;
			assert(baseRelight.outcome === 'retained', `topK ${topK} retained`);
			assert(baseRelight.retainedChannels.length === topK, `topK ${topK} channel count`);
			const target = baseRelight.retainedChannels[0]!;
			scaleSource(fixture, target, 1.5, 'topk-gain');
			const gain = await runProducer({
				fixture,
				capacity,
				store,
				id: 2,
				budget: baseBudget(topK),
				route: 'studio-no-d1',
			});
			assert(gain.outcome.status === 'published', `topK ${topK} gain published`);
			const relit = gain.outcome;
			const relight = relit.report.lifecycle.relight;
			assert(relight.mode === 'recombined', `topK ${topK} recombined`);
			const arithmetic = maxCombinedFieldError(base.candidate.field, relit.candidate.field, relight);
			let residualRow: Record<string, unknown> | null = null;
			if (baseRelight.residualSources.length > 0) {
				const residualSource = baseRelight.residualSources[0]!;
				scaleSource(fixture, residualSource, 2, 'residual-gain');
				const replay = await runProducer({
					fixture,
					capacity,
					store,
					id: 3,
					budget: baseBudget(topK),
					route: 'studio-no-d1',
				});
				assert(replay.outcome.status === 'published', `topK ${topK} residual replay published`);
				const replayReport = replay.outcome.report.lifecycle.relight;
				assert(replayReport.mode === 'traced', `topK ${topK} residual replays`);
				assert(
					replayReport.missReason === 'residual-source-gain-edit',
					`topK ${topK} residual miss reason`,
				);
				residualRow = {
					source: residualSource,
					mode: replayReport.mode,
					outcome: replayReport.outcome,
					missReason: replayReport.missReason,
					forwardSkipped: replayReport.forwardSkipped,
					rootsForwarded: replay.outcome.report.roots,
					replayMs: round(replay.wallMs, 4),
					labels: replay.outcome.report.labels,
				};
			}
			rows.push({
				topK,
				sources: 8,
				retainedChannels: baseRelight.retainedChannels.length,
				residualSources: baseRelight.residualSources.length,
				retainedBytes: baseRelight.retainedBytes,
				retainedFieldSharedBytes: baseRelight.retainedFieldBytes,
				retainedMomentBytes: baseRelight.retainedMomentBytes,
				baseTraceMs: round(trace.wallMs, 4),
				gainRelightMs: round(gain.wallMs, 4),
				forwardSkipped: relight.forwardSkipped,
				rootsForwarded: relit.report.roots,
				arithmeticMaxRelativeError: arithmetic.maxRelative,
				residualGainReplay: residualRow,
				storeStats: store.stats(),
			});
		} finally {
			fixture && releaseFixture(fixture, store);
		}
	}
	return rows;
}

async function capacityLadder() {
	// Use a real production trace and field to measure the retained entry, then
	// run a retention-store capacity ladder over the production retain/acquire/
	// eviction code with simulated pressure (C33: not a physical ceiling claim).
	const fixture = await sourceFixture(2, 'ws4b-ladder-base');
	const baseCapacity = createOpticalCapacity({ gpu: 32 * MiB, cpu: 32 * MiB });
	const baseStore = createCausticRelightableStore(baseCapacity);
	let base: Published;
	let baseTraceMs: number;
	let geometryBytes = 0;
	try {
		const trace = await runProducer({
			fixture,
			capacity: baseCapacity,
			store: baseStore,
			id: 1,
			budget: baseBudget(),
			route: 'studio-no-d1',
		});
		assert(trace.outcome.status === 'published', 'ladder production base published');
		base = trace.outcome;
		baseTraceMs = trace.wallMs;
		assert(base.report.lifecycle.relight.outcome === 'retained', 'ladder production base retained');
		geometryBytes = baseCapacity.stats().owners['g4-receiver-geometry-cache']?.cpu ?? 0;
	} finally {
		releaseFixture(fixture, baseStore);
	}
	const productionReportedEntryBytes = base.report.lifecycle.relight.retainedBytes;
	const topSource = base.report.lifecycle.relight.retainedChannels[0]!;
	const appliedBudget = { ...DEFAULT_CAUSTIC_BUDGET, ...baseBudget() };
	const baseContext = buildRelightTransportContext({
		worldKey: worldKeyOf(fixture.world.scene),
		geometryKey: base.report.lifecycle.receiverGeometryKey ?? 'ws4b-ladder-geometry',
		route: 'studio-no-d1',
		shading: new Map(fixture.shading),
		fog: fixture.sources.fog,
		sky: fixture.sources.sky,
		replicates: appliedBudget.replicates,
		rootsPerReplicate: appliedBudget.rootsPerReplicate,
		maxBounces: appliedBudget.maxBounces,
		topK: appliedBudget.relightTopK,
		sources: fixture.sources,
	});
	const statistics = base.report.sources.map((sourceId) => {
		const summary = base.candidate.field.sources[sourceId]!;
		return {
			sourceId,
			roots: summary.roots,
			baseGain: summary.baseGain,
			integratedFluxBase: [
				summary.totalFluxBase[0] ?? 0,
				summary.totalFluxBase[1] ?? 0,
				summary.totalFluxBase[2] ?? 0,
			] as [number, number, number],
			integratedCovarianceBase: null,
			covarianceEstimator: null,
			covarianceSamplingLaw: null,
		};
	});
	const retainOn = (target: CausticRelightableStore) =>
		target.retain({
			context: baseContext,
			field: base.candidate.field,
			sourcesInOrder: base.report.sources,
			statistics,
			reconstruction: base.report.reconstruction!,
			recomputeCostMs: 25,
		});
	const pilotCapacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
	const pilotStore = createCausticRelightableStore(pilotCapacity);
	const pilotRetained = retainOn(pilotStore);
	assert(pilotRetained.ok, 'ladder store pilot retained');
	const entryBytes = pilotRetained.entry.retainedBytes;
	pilotStore.releaseAll();

	scaleSource(fixture, topSource, 1.5, 'ladder-gain');
	const gainContext = buildRelightTransportContext({
		worldKey: worldKeyOf(fixture.world.scene),
		geometryKey: base.report.lifecycle.receiverGeometryKey ?? 'ws4b-ladder-geometry',
		route: 'studio-no-d1',
		shading: new Map(fixture.shading),
		fog: fixture.sources.fog,
		sky: fixture.sources.sky,
		replicates: appliedBudget.replicates,
		rootsPerReplicate: appliedBudget.rootsPerReplicate,
		maxBounces: appliedBudget.maxBounces,
		topK: appliedBudget.relightTopK,
		sources: fixture.sources,
	});
	assert(gainContext.transportKey === baseContext.transportKey, 'ladder gain keeps transport key');

	const rows = [];
	for (const fraction of [0.75, 0.95, 1.0, 1.02, 1.5]) {
		const capacityBytes = Math.max(1, Math.ceil(fraction * entryBytes));
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: capacityBytes });
		const store = createCausticRelightableStore(capacity);
		const retained = retainOn(store);
		const admitted = retained.ok;
		if (fraction >= 1) assert(admitted, `ladder ${fraction} must admit retention`);
		else assert(!admitted, `ladder ${fraction} must refuse retention`);
		let hit: Record<string, unknown> | null = null;
		let eviction: Record<string, unknown> | null = null;
		let missReason: string | null = null;
		let ownerBytesAfterAdmission = 0;
		if (admitted) {
			assert(retained.entry.retainedBytes === entryBytes, `ladder ${fraction} entry bytes`);
			ownerBytesAfterAdmission = capacity.stats().owners['g4-relightable-retention']?.cpu ?? 0;
			const lookup = store.acquire(gainContext);
			assert(lookup.hit, `ladder ${fraction} acquire hit`);
			if (lookup.hit) {
				store.releaseHandle(lookup.entry.id);
				hit = {
					entryId: lookup.entry.id,
					gains: lookup.gains,
					ownerBytesAfterAdmission,
				};
			}
			const pressure = capacity.admitTimeline('ws4b-ladder-pressure', [
				{
					name: 'pressure',
					bytes: { gpu: 0, cpu: entryBytes },
					residencyClass: 'job-scratch',
				},
			]);
			assert(pressure.ok, `ladder ${fraction} pressure admission`);
			if (pressure.ok) {
				eviction = {
					pressureEvictedCount: pressure.evicted.length,
					pressureEvicted: pressure.evicted.map((item) => String(item)),
					entriesAfterPressure: store.stats().entries,
				};
				assert(store.stats().entries === 0, `ladder ${fraction} pressure evicts retention`);
				const afterEviction = store.acquire(gainContext);
				assert(!afterEviction.hit, `ladder ${fraction} post-eviction miss`);
				if (!afterEviction.hit) missReason = afterEviction.reason;
				(pressure as { evicted: readonly unknown[]; lease: { release: () => void } }).lease.release();
			}
		} else {
			const afterRefusal = store.acquire(gainContext);
			assert(!afterRefusal.hit, `ladder ${fraction} refused acquire miss`);
			if (!afterRefusal.hit) missReason = afterRefusal.reason;
		}
		rows.push({
			fractionOfEntryCapacity: fraction,
			entryBytes,
			capacityCpuBytes: capacityBytes,
			baseRetentionOutcome: admitted ? 'retained' : 'retention-refused',
			baseMissReason: admitted ? null : 'capacity-admission-refused',
			baseRetainedBytes: admitted && retained.ok ? retained.entry.retainedBytes : 0,
			baseCapacityRefusals: store.stats().capacityRefusals,
			gainMode: admitted ? 'recombined' : 'traced',
			gainOutcome: admitted ? 'recombined' : 'retained',
			gainMissReason: admitted ? null : 'transport-key-miss',
			gainForwardSkipped: admitted,
			gainRootsForwarded: admitted ? 0 : null,
			capacityOwnerBytes: ownerBytesAfterAdmission,
			hit,
			evictionAndFallback:
				eviction === null
					? null
					: {
							...eviction,
							postEvictionMissReason: missReason,
						},
		});
	}

	// Production-path refusal and fallback (real producer, simulated pinned hold).
	const refusalFixture = await sourceFixture(2, 'ws4b-ladder-production-refusal');
	const refusalCapacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
	const refusalStore = createCausticRelightableStore(refusalCapacity);
	const holdRef: { value: { release: () => void } | null } = { value: null };
	let productionRefusal: Record<string, unknown>;
	try {
		const refused = await runProducer({
			fixture: refusalFixture,
			capacity: refusalCapacity,
			store: refusalStore,
			id: 1,
			budget: baseBudget(),
			route: 'studio-no-d1',
			onPhase: (phase) => {
				if (phase === 'reconstruction' && holdRef.value === null) {
					const lease = refusalCapacity.require(
						'ws4b-ladder-hold',
						{ gpu: 0, cpu: 16 * MiB },
						'pinned-structural',
					);
					holdRef.value = { release: () => lease.release() };
				}
			},
		});
		assert(refused.outcome.status === 'published', 'ladder production refusal published');
		const refusedRelight = refused.outcome.report.lifecycle.relight;
		assert(refusedRelight.outcome === 'retention-refused', 'ladder production refusal outcome');
		assert(refusedRelight.mode === 'traced', 'ladder production refusal traced');
		assert(refusedRelight.retainedEntryId === null, 'ladder production refusal no entry');
		holdRef.value?.release();
		holdRef.value = null;
		const refusedSource = refused.outcome.report.sources[0]!;
		scaleSource(refusalFixture, refusedSource, 1.5, 'ladder-post-refusal');
		const recovered = await runProducer({
			fixture: refusalFixture,
			capacity: refusalCapacity,
			store: refusalStore,
			id: 2,
			budget: baseBudget(),
			route: 'studio-no-d1',
		});
		assert(recovered.outcome.status === 'published', 'ladder post-refusal published');
		const recoveredRelight = recovered.outcome.report.lifecycle.relight;
		assert(recoveredRelight.mode === 'traced', 'ladder post-refusal replays');
		assert(recoveredRelight.missReason === 'transport-key-miss', 'ladder post-refusal miss');
		assert(recoveredRelight.outcome === 'retained', 'ladder post-refusal retains');
		productionRefusal = {
			baseOutcome: refusedRelight.outcome,
			baseMode: refusedRelight.mode,
			baseLabels: refused.outcome.report.labels,
			baseTraceMs: round(refused.wallMs, 4),
			capacityRefusals: refusalStore.stats().capacityRefusals,
			postReleaseMode: recoveredRelight.mode,
			postReleaseMissReason: recoveredRelight.missReason,
			postReleaseOutcome: recoveredRelight.outcome,
			postReleaseRootsForwarded: recovered.outcome.report.roots,
			postReleaseTraceMs: round(recovered.wallMs, 4),
		};
	} finally {
		holdRef.value?.release();
		releaseFixture(refusalFixture, refusalStore);
	}
	return {
		pilot: {
			entryBytes,
			productionReportedEntryBytes,
			fieldSharedBytes: base.report.lifecycle.relight.retainedFieldBytes,
			geometryBytes,
			baseTraceMs: round(baseTraceMs!, 4),
			topSource,
		},
		rows,
		productionRefusal,
		note: 'Retention-store capacity ladder over production retain/acquire/eviction with a real production field and simulated pressure (C33); not a physical ceiling calibration.',
	};
}

function studioTwoSource(budget: CausticJob['budget']) {
	let moonGain = 2.5;
	let sunGain = 1;
	let moonRgb: [number, number, number] = [2.5, 2.5, 2.5];
	let state!: Harness;
	state = setup(budget, {
		studio: () => {
			const lights: unknown[] = [
				...(state.sources.lights as unknown[]),
				{
					kind: 'distant',
					key: 'moon',
					direction: [0.8, 0.6, 0],
					irradiance: moonRgb.map((value) => value * moonGain),
				},
			];
			return {
				sources: {
					sky: null,
					key: `ws4b-studio@${moonGain}:${sunGain}:${moonRgb.join(',')}`,
					lights: lights.map((light) => {
						const candidate = light as { kind: string; key: string; irradiance: number[] };
						if (candidate.key === 'sun' && candidate.kind === 'distant')
							return { ...candidate, irradiance: [10 * sunGain, 10 * sunGain, 10 * sunGain] };
						return candidate;
					}),
				} as unknown as DiffuseSources,
				reflectance: state.reflectance,
			};
		},
	});
	return {
		state,
		setMoon(gain: number) {
			moonGain = gain;
		},
	};
}

function lastReport(state: Harness) {
	const report = state.controller.stats().lastReport;
	assert(report, 'caustic report present');
	return report;
}

async function progressiveJourney() {
	const studio = studioTwoSource({
		replicates: 4,
		rootsPerReplicate: 1024,
		cellSizeM: 0.25,
		maxLeaves: 512,
		relightTopK: 4,
	});
	const state = studio.state;
	try {
		await state.accept();
		state.frame();
		await until(
			() => state.controller.stats().published === 1,
			'progressive base publication',
		);
		await until(() => !state.controller.stats().running, 'progressive base idle');
		const baseReport = lastReport(state);
		assert(baseReport.labels.includes('refining') === false, 'progressive base settled label');
		const baseRelight = baseReport.lifecycle.relight;
		assert(baseRelight.outcome === 'retained', 'progressive base retained');
		assert(baseRelight.retainedRootsPerReplicate === 1024, 'progressive base retained roots');
		assert(baseReport.roots === 2 * 4 * 1024, 'progressive base traced all stages');
		const baseEntry = baseRelight.retainedEntryId;
		assert(baseEntry !== null, 'progressive base entry');
		studio.setMoon(5);
		assert(state.frame().state !== 'valid', 'progressive gain hides stale presentation');
		await until(
			() => state.controller.stats().published === 2,
			'progressive gain publication',
		);
		await until(() => !state.controller.stats().running, 'progressive gain idle');
		const gainReport = lastReport(state);
		const gainRelight = gainReport.lifecycle.relight;
		assert(state.frame().state === 'valid', 'progressive gain presents');
		assert(gainReport.labels.includes('refining') === false, 'progressive gain settled label');
		assert(gainReport.roots === 0, 'progressive gain zero forwarded roots');
		assert(gainRelight.mode === 'recombined', 'progressive gain recombined');
		assert(gainRelight.forwardSkipped, 'progressive gain forward skipped');
		assert(gainRelight.retainedEntryId === baseEntry, 'progressive gain same entry');
		assert(gainReport.variability?.rootsPerReplicate === 1024, 'progressive gain reports retained roots');
		assert(gainRelight.gains.moon === 2 && gainRelight.gains.sun === 1, 'progressive gains');
		const stats = state.worker().relightStats();
		assert(stats.entries === 1 && stats.stores === 2 && stats.hits === 2, 'progressive store stats');
		return {
			budget: { replicates: 4, rootsPerReplicate: 1024, cellSizeM: 0.25 },
			stages: [128, 1024],
			base: {
				rootsForwarded: baseReport.roots,
				retainedEntryId: baseRelight.retainedEntryId,
				retainedRootsPerReplicate: baseRelight.retainedRootsPerReplicate,
				stores: 2,
			},
			gain: {
				mode: gainRelight.mode,
				outcome: gainRelight.outcome,
				forwardSkipped: gainRelight.forwardSkipped,
				rootsForwarded: gainReport.roots,
				retainedEntryId: gainRelight.retainedEntryId,
				retainedRootsPerReplicate: gainRelight.retainedRootsPerReplicate,
				variabilityRootsPerReplicate: gainReport.variability?.rootsPerReplicate ?? null,
				gains: gainRelight.gains,
				labels: gainReport.labels,
			},
			workerRelightStats: stats,
			note: 'A progressive stage requesting fewer roots than the settled entry reuses it (roots are a minimum-quality request); both gain-edit stages hit the same retained entry without retracing.',
		};
	} finally {
		state.dispose();
		state.worker().terminate();
	}
}

async function latencyCompare() {
	const studio = studioTwoSource({
		replicates: 4,
		rootsPerReplicate: 512,
		cellSizeM: 0.25,
		maxLeaves: 512,
		relightTopK: 4,
	});
	const state = studio.state;
	const rows = [];
	try {
		await state.accept();
		const baseStarted = performance.now();
		state.frame();
		await until(() => state.controller.stats().published === 1, 'latency base publication');
		await until(() => !state.controller.stats().running, 'latency base idle');
		const baseMs = performance.now() - baseStarted;
		const baseReport = lastReport(state);
		assert(baseReport.lifecycle.relight.outcome === 'retained', 'latency base retained');
		let expectedPublished = 1;
		const moonGains = [1.6, 2.2, 1.25];
		const roughnesses = [0.04, 0.08, 0.12];
		for (let pair = 0; pair < moonGains.length; pair++) {
			// Full recomputation comparator: shading edit invalidates transport.
			(state.mirrorMaterial as unknown as { roughness: number }).roughness = roughnesses[pair]!;
			const fullStarted = performance.now();
			state.frame();
			expectedPublished += 1;
			await until(
				() => state.controller.stats().published === expectedPublished,
				`latency full ${pair} publication`,
			);
			await until(() => !state.controller.stats().running, `latency full ${pair} idle`);
			const fullMs = performance.now() - fullStarted;
			const fullStatus = state.frame();
			assert(fullStatus.state === 'valid', `latency full ${pair} presents`);
			const fullReport = lastReport(state);
			const fullRelight = fullReport.lifecycle.relight;
			assert(fullRelight.mode === 'traced', `latency full ${pair} traced`);
			assert(fullRelight.missReason === 'transport-key-miss', `latency full ${pair} miss`);
			const fullEntry = fullRelight.retainedEntryId;
			assert(fullEntry !== null, `latency full ${pair} retained`);

			// Gain-only edit: recombined from the retained transport.
			const beforeHits = state.worker().relightStats().hits;
			studio.setMoon(moonGains[pair]!);
			const gainStarted = performance.now();
			state.frame();
			expectedPublished += 1;
			await until(
				() => state.controller.stats().published === expectedPublished,
				`latency gain ${pair} publication`,
			);
			await until(() => !state.controller.stats().running, `latency gain ${pair} idle`);
			const gainMs = performance.now() - gainStarted;
			const gainStatus = state.frame();
			assert(gainStatus.state === 'valid', `latency gain ${pair} presents`);
			const gainReport = lastReport(state);
			const gainRelight = gainReport.lifecycle.relight;
			assert(gainRelight.mode === 'recombined', `latency gain ${pair} recombined`);
			assert(gainRelight.forwardSkipped, `latency gain ${pair} forward skipped`);
			assert(gainReport.roots === 0, `latency gain ${pair} zero roots`);
			assert(gainRelight.retainedEntryId === fullEntry, `latency gain ${pair} entry reuse`);
			const hits = state.worker().relightStats().hits;
			assert(hits === beforeHits + 1, `latency gain ${pair} one retained lookup hit`);
			assert(state.binding.status().ghostFrames === 0, `latency gain ${pair} no ghost frame`);
			const fullRoots = fullReport.roots;
			rows.push({
				pair,
				fullRecompute: {
					edit: `shading-roughness@${roughnesses[pair]}`,
					mode: fullRelight.mode,
					missReason: fullRelight.missReason,
					forwardSkipped: fullRelight.forwardSkipped,
					wallMs: round(fullMs, 4),
					reportTotalMs: round(fullReport.timingsMs.total ?? 0, 4),
					forwardMs: round(fullReport.timingsMs.forward ?? 0, 4),
					reconstructionMs: round(fullReport.timingsMs.reconstruction ?? 0, 4),
					rootsForwarded: fullRoots,
					retainedBytes: fullRelight.retainedBytes,
				},
				gainRelight: {
					edit: `moon-gain@${moonGains[pair]}`,
					mode: gainRelight.mode,
					outcome: gainRelight.outcome,
					missReason: gainRelight.missReason,
					forwardSkipped: gainRelight.forwardSkipped,
					wallMs: round(gainMs, 4),
					reportTotalMs: round(gainReport.timingsMs.total ?? 0, 4),
					relightPhaseMs: round(gainReport.timingsMs.relight ?? 0, 4),
					readbackMs: round(gainReport.timingsMs['studio-readback'] ?? 0, 4),
					rootsForwarded: gainReport.roots,
					retainedEntryId: gainRelight.retainedEntryId,
					retainedBytes: gainRelight.retainedBytes,
					gains: gainRelight.gains,
				},
				speedupWall: round(fullMs / Math.max(gainMs, 1e-9), 4),
			});
		}
		const stats = state.worker().relightStats();
		assert(stats.entries === 1, 'latency one retained entry');
		assert(stats.stores === 4, 'latency four traced stores (base + three shading)');
		assert(stats.hits === moonGains.length, 'latency three retained hits');
		const capacity = state.worker().capacityStats();
		return {
			budget: { replicates: 4, rootsPerReplicate: 512, cellSizeM: 0.25 },
			baseMs: round(baseMs, 4),
			baseReportMs: round(baseReport.timingsMs.total ?? 0, 4),
			rows,
			workerRelightStats: stats,
			capacityReproducibleBytes: capacity.byClass['reproducible-cache'].cpu,
			capacityOwnerBytes: capacity.owners['g4-relightable-retention']?.cpu ?? 0,
			ghostFrames: state.binding.status().ghostFrames,
			note: 'In-process production worker host (same production scene-host/client/controller/binding/producer); wall time includes cooperative slices and presentation, not browser worker IPC or GPU upload.',
		};
	} finally {
		state.dispose();
		state.worker().terminate();
	}
}

async function equivalence() {
	// Eight independent replicates satisfy the §5.5 minimum for both the retained
	// production trace and the cold reference; total roots match 4 × 512.
	const budget: CausticJob['budget'] = {
		replicates: 8,
		rootsPerReplicate: 256,
		cellSizeM: 0.25,
		maxLeaves: 512,
		relightTopK: 4,
	};
	const fixture = await sourceFixture(2, 'ws4b-equiv-base');
	const capacity = createOpticalCapacity({ gpu: 32 * MiB, cpu: 32 * MiB });
	const store = createCausticRelightableStore(capacity);
	try {
		const baseTrace = await runProducer({
			fixture,
			capacity,
			store,
			id: 1,
			budget,
			route: 'studio-no-d1',
		});
		assert(baseTrace.outcome.status === 'published', 'equivalence base published');
		const base = baseTrace.outcome;
		const baseRelight = base.report.lifecycle.relight;
		assert(baseRelight.mode === 'traced' && baseRelight.outcome === 'retained', 'equivalence base retained');
		assert(base.report.variability, 'equivalence base variability');
		const baseVariability = base.report.variability;

		// Exact arithmetic reference: moon × 2 by direct radiometry edit.
		scaleSource(fixture, 'moon', 2, 'equiv-gain');
		const gainTrace = await runProducer({
			fixture,
			capacity,
			store,
			id: 2,
			budget,
			route: 'studio-no-d1',
		});
		assert(gainTrace.outcome.status === 'published', 'equivalence gain published');
		const relit = gainTrace.outcome;
		const relight = relit.report.lifecycle.relight;
		assert(relight.mode === 'recombined', 'equivalence gain recombined');
		assert(relight.gains.moon === 2 && relight.gains.sun === 1, 'equivalence gains');
		assert(relit.report.variability, 'equivalence relit variability');
		const relitVariability = relit.report.variability;
		const arithmetic = maxCombinedFieldError(base.candidate.field, relit.candidate.field, relight);
		let variabilityMaxRelativeError = 0;
		for (const sourceId of ['sun', 'moon']) {
			const gain = sourceId === 'moon' ? 2 : 1;
			const baseSource = baseVariability.perSource[sourceId]!;
			const relitSource = relitVariability.perSource[sourceId]!;
			for (const [expected, actual] of [
				[baseSource.flux * gain, relitSource.flux],
				[baseSource.standardError * gain, relitSource.standardError],
			]) {
				const relative =
					Math.abs(actual - expected) / Math.max(Math.abs(expected), 1e-12);
				variabilityMaxRelativeError = Math.max(variabilityMaxRelativeError, relative);
			}
		}
		const expectedMean =
			baseVariability.perSource.sun!.flux +
			2 * baseVariability.perSource.moon!.flux;
		const expectedSe = Math.hypot(
			baseVariability.perSource.sun!.standardError,
			2 * baseVariability.perSource.moon!.standardError,
		);
		variabilityMaxRelativeError = Math.max(
			variabilityMaxRelativeError,
			Math.abs(relitVariability.meanFlux - expectedMean) / Math.max(expectedMean, 1e-12),
			Math.abs(
				(relitVariability.meanFluxRelativeSe * relitVariability.meanFlux -
					expectedSe) /
					Math.max(expectedSe, 1e-12),
			),
		);

		// Independent cold full traces with fresh seeds (8 randomisations) for a
		// two-sided 95% Welch Student-t comparison against the recombined result.
		const coldRunCount = 8;
		const coldRuns: {
			readonly meanFlux: number;
			readonly meanWallMs: number;
			readonly roots: number;
			readonly fieldFlux: number;
			readonly incident: number;
			readonly perSource: Readonly<Record<string, { readonly flux: number; readonly standardError: number }>>;
		}[] = [];
		for (let run = 0; run < coldRunCount; run++) {
			const coldFixture = await sourceFixture(2, `ws4b-equiv-cold-${run}`);
			setDistantRgb(coldFixture, 'moon', [5, 5, 5], `cold-${run}`);
			const coldCapacity = createOpticalCapacity({ gpu: 32 * MiB, cpu: 32 * MiB });
			try {
				const coldTrace = await runProducer({
					fixture: coldFixture,
					capacity: coldCapacity,
					id: 10 + run,
					budget,
					route: 'studio-no-d1',
				});
				assert(coldTrace.outcome.status === 'published', `equivalence cold ${run} published`);
				const cold = coldTrace.outcome;
				assert(cold.report.variability, `equivalence cold ${run} variability`);
				const variability = cold.report.variability;
				coldRuns.push({
					meanFlux: variability.meanFlux,
					meanWallMs: coldTrace.wallMs,
					roots: cold.report.roots,
					fieldFlux: fieldLuminanceFlux(cold.candidate.field),
					incident: patchesLuminanceSum(cold.candidate.readback),
					perSource: Object.fromEntries(
						Object.entries(variability.perSource).map(([id, value]) => [id, { ...value }]),
					),
				});
			} finally {
				releaseFixture(coldFixture);
			}
		}
		const mean = (values: readonly number[]) =>
			values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
		const sampleSd = (values: readonly number[], center: number) =>
			Math.sqrt(
				values.reduce((sum, value) => sum + (value - center) ** 2, 0) /
					Math.max(values.length - 1, 1),
			);
		const relitSe = relitVariability.meanFlux * relitVariability.meanFluxRelativeSe;
		const retainedReplicates = relitVariability.replicates;
		const coldMeanFlux = mean(coldRuns.map((row) => row.meanFlux));
		const coldMeanFluxSd = sampleSd(
			coldRuns.map((row) => row.meanFlux),
			coldMeanFlux,
		);
		const coldMeanFluxSe = coldMeanFluxSd / Math.sqrt(coldRunCount);
		const combinedSe = Math.hypot(relitSe, coldMeanFluxSe);
		const meanFluxDifference = Math.abs(coldMeanFlux - relitVariability.meanFlux);
		const meanFluxT = meanFluxDifference / Math.max(combinedSe, 1e-12);
		const fluxT = welchStudentT(relitSe, retainedReplicates, coldMeanFluxSe, coldRunCount);
		const meanFluxWithin95 = meanFluxT <= fluxT.tCritical95;
		assert(
			meanFluxWithin95,
			`equivalence mean flux within 95% Student-t (t=${round(meanFluxT, 4)} critical=${fluxT.tCritical95})`,
		);
		const perSource = (['sun', 'moon'] as const).map((sourceId) => {
			const a = relitVariability.perSource[sourceId]!;
			const coldSeries = coldRuns.map((row) => row.perSource[sourceId]!.flux);
			const coldMean = mean(coldSeries);
			const coldSeMean = sampleSd(coldSeries, coldMean) / Math.sqrt(coldRunCount);
			const se = Math.hypot(a.standardError, coldSeMean);
			const diff = Math.abs(a.flux - coldMean);
			const tStatistic = diff / Math.max(se, 1e-12);
			const tTest = welchStudentT(
				a.standardError,
				retainedReplicates,
				coldSeMean,
				coldRunCount,
			);
			const within95 = tStatistic <= tTest.tCritical95;
			assert(
				within95,
				`equivalence per-source ${sourceId} within 95% Student-t (t=${round(tStatistic, 4)} critical=${tTest.tCritical95})`,
			);
			return {
				sourceId,
				relitFlux: round(a.flux, 6),
				coldMeanFlux: round(coldMean, 6),
				coldMeanStandardError: round(coldSeMean, 6),
				relitStandardError: round(a.standardError, 6),
				difference: round(diff, 6),
				tStatistic: round(tStatistic, 4),
				df: tTest.df,
				tCritical95: tTest.tCritical95,
				within95Ci: within95,
			};
		});
		const relitFieldFlux = fieldLuminanceFlux(relit.candidate.field);
		const coldFieldFlux = mean(coldRuns.map((row) => row.fieldFlux));
		const fieldFluxDifference = Math.abs(coldFieldFlux - relitFieldFlux);
		const fieldFluxWithin95 = fieldFluxDifference <= fluxT.tCritical95 * combinedSe + 1e-9;
		assert(fieldFluxWithin95, 'equivalence field luminance flux within 95% Student-t half-width');
		const relitIncident = patchesLuminanceSum(relit.candidate.readback);
		const coldIncident = mean(coldRuns.map((row) => row.incident));
		const incidentDifference = Math.abs(coldIncident - relitIncident);
		// Patch-projected incident luminance is a correlated linear functional of
		// the same samples; retained moments give domain-integral intervals, not
		// independent per-patch intervals. Compare its relative difference against
		// the same relative 95% t half-width as the integrated flux.
		const combinedRelativeSe =
			combinedSe / Math.max((relitVariability.meanFlux + coldMeanFlux) / 2, 1e-12);
		const incidentRelativeDifference =
			incidentDifference / Math.max((relitIncident + coldIncident) / 2, 1e-12);
		const incidentRelativeT =
			incidentRelativeDifference / Math.max(combinedRelativeSe, 1e-12);
		const incidentWithin95 = incidentRelativeT <= fluxT.tCritical95;
		assert(incidentWithin95, 'equivalence incident patch luminance within relative 95% Student-t');

		assert(
			arithmetic.maxRelative < 1e-12,
			'equivalence arithmetic field parity within 1e-12',
		);
		assert(
			variabilityMaxRelativeError < 1e-12,
			'equivalence statistics recomputation exact within 1e-12',
		);
		return {
			budget,
			baseRetention: reportSummary(base),
			gainRelight: reportSummary(relit),
			exactArithmetic: {
				maxAbsError: arithmetic.maxAbs,
				maxRelativeError: arithmetic.maxRelative,
				variabilityMaxRelativeError,
			},
			statisticsRecomputed: relight.statisticsRecomputed,
			coldRetrace: {
				runs: coldRunCount,
				rootsForwardedPerRun: coldRuns[0]!.roots,
				meanWallMs: round(mean(coldRuns.map((row) => row.meanWallMs)), 4),
				meanFlux: round(coldMeanFlux, 6),
				meanFluxSampleSd: round(coldMeanFluxSd, 6),
				meanFluxStandardError: round(coldMeanFluxSe, 6),
				meanFluxRelativeSe: round(coldMeanFluxSe / Math.max(coldMeanFlux, 1e-12), 6),
				perSourceMeans: Object.fromEntries(
					(['sun', 'moon'] as const).map((id) => [
						id,
						round(mean(coldRuns.map((row) => row.perSource[id]!.flux)), 6),
					]),
				),
			},
			relit: {
				meanFlux: round(relitVariability.meanFlux, 6),
				meanFluxRelativeSe: round(relitVariability.meanFluxRelativeSe, 6),
				standardError: round(relitSe, 6),
			},
			combinedSe: round(combinedSe, 6),
			studentT: {
				method:
					'Statistical compatibility check (two-sided 95% Welch Student-t; retained trace SE from n=8 replicates, cold reference SE from n=8 independent end-to-end randomisations). Failure to reject indicates compatibility within sampling SE, not a proven equivalence bound (e.g. TOST).',
				claimType: 'statistical-compatibility-not-equivalence-bound',
				df: fluxT.df,
				tCritical95: fluxT.tCritical95,
				meanFluxDifference: round(meanFluxDifference, 6),
				meanFluxTStatistic: round(meanFluxT, 4),
				meanFluxWithin95Ci: meanFluxWithin95,
			},
			perSource,
			fieldLuminanceFlux: {
				relit: round(relitFieldFlux, 6),
				cold: round(coldFieldFlux, 6),
				difference: round(fieldFluxDifference, 6),
				within95Ci: fieldFluxWithin95,
			},
			incidentPatchLuminance: {
				relit: round(relitIncident, 6),
				cold: round(coldIncident, 6),
				difference: round(incidentDifference, 6),
				relativeDifference: round(incidentRelativeDifference, 6),
				relativeTStatistic: round(incidentRelativeT, 4),
				within95Ci: incidentWithin95,
			},
			statisticalMethod:
				'Exact frozen-field arithmetic is verified separately (max abs/rel error 0 against independent linear recombination and moment scaling). For the independent cold-trace comparison, eight cold full traces use fresh source-key seeds; mean flux and per-source flux are checked for statistical compatibility with a two-sided 95% Welch Student-t interval using the retained-trace SE (8 replicates) and the cold-ensemble mean SE (8 independent runs). Passing this check demonstrates statistical compatibility within sampling noise, not a proven equivalence bound (such as TOST). Per-cell differences are not treated as independent or exact. Patch-projected incident luminance is a correlated functional of the same samples; it is compared with the relative 95% t half-width of the integrated flux and is not an independent per-patch interval.',
		};
	} finally {
		releaseFixture(fixture, store);
	}
}

async function coupledJourney() {
	const fixture = await sourceFixture(2, 'ws4b-coupled-base');
	const capacity = createOpticalCapacity({ gpu: 32 * MiB, cpu: 32 * MiB });
	const store = createCausticRelightableStore(capacity);
	try {
		const settle = async (id: number) => {
			const outcome = await fixture.host.run(id, fixture.epoch(), fixture.d1Job());
			assert(outcome.status === 'published', 'coupled D1 settled');
		};
		await settle(1);
		const baseTrace = await runProducer({
			fixture,
			capacity,
			store,
			id: 2,
			budget: baseBudget(),
			route: 'd1-coupled',
		});
		assert(baseTrace.outcome.status === 'published', 'coupled base published');
		const base = baseTrace.outcome;
		assert(base.report.route === 'd1-coupled', 'coupled route');
		assert(base.report.lifecycle.relight.outcome === 'retained', 'coupled base retained');
		const target = base.report.lifecycle.relight.retainedChannels[0]!;
		scaleSource(fixture, target, 1.5, 'coupled-gain');
		await settle(3);
		const gainTrace = await runProducer({
			fixture,
			capacity,
			store,
			id: 4,
			budget: baseBudget(),
			route: 'd1-coupled',
		});
		assert(gainTrace.outcome.status === 'published', 'coupled gain published');
		const relit = gainTrace.outcome;
		const relight = relit.report.lifecycle.relight;
		assert(relight.mode === 'recombined', 'coupled gain recombined');
		assert(relight.forwardSkipped && relit.report.roots === 0, 'coupled gain zero trace');
		assert(!gainTrace.phases.includes('forward'), 'coupled gain no forward phase');
		const arithmetic = maxCombinedFieldError(base.candidate.field, relit.candidate.field, relight);
		assert(arithmetic.maxRelative < 1e-12, 'coupled gain arithmetic parity');
		return {
			base: reportSummary(base),
			gain: reportSummary(relit),
			baseMs: round(baseTrace.wallMs, 4),
			gainMs: round(gainTrace.wallMs, 4),
			arithmeticMaxRelativeError: arithmetic.maxRelative,
			d1Certificate: relit.candidate.readback.provenance.d1Certificate,
			causticStatus: relit.candidate.readback.causticStatus,
			storeStats: store.stats(),
		};
	} finally {
		releaseFixture(fixture, store);
	}
}

async function fallbackScenarios() {
	const fixture = await sourceFixture(2, 'ws4b-fallback-base');
	const capacity = createOpticalCapacity({ gpu: 32 * MiB, cpu: 32 * MiB });
	const store = createCausticRelightableStore(capacity);
	const rows: Record<string, unknown>[] = [];
	try {
		const baseTrace = await runProducer({
			fixture,
			capacity,
			store,
			id: 1,
			budget: baseBudget(),
			route: 'studio-no-d1',
		});
		assert(baseTrace.outcome.status === 'published', 'fallback base published');
		assert(baseTrace.outcome.report.lifecycle.relight.outcome === 'retained', 'fallback base retained');

		setDistantRgb(fixture, 'moon', [3, 4, 5], 'chroma');
		const chroma = await runProducer({
			fixture,
			capacity,
			store,
			id: 2,
			budget: baseBudget(),
			route: 'studio-no-d1',
		});
		assert(chroma.outcome.status === 'published', 'fallback chroma published');
		const chromaRelight = chroma.outcome.report.lifecycle.relight;
		assert(chromaRelight.mode === 'traced', 'fallback chroma traced');
		assert(chromaRelight.missReason === 'chromaticity-changed', 'fallback chroma reason');
		rows.push({
			scenario: 'chromaticity-change',
			...reportSummary(chroma.outcome),
			wallMs: round(chroma.wallMs, 4),
		});

		(fixture.sources.lights as unknown[]).push({
			kind: 'distant',
			key: 'lamp',
			direction: [0.96, 0.28, 0],
			irradiance: [1.5, 1.5, 1.5],
		});
		(fixture.sources as { key: string }).key = `${fixture.sources.key}@lamp`;
		const added = await runProducer({
			fixture,
			capacity,
			store,
			id: 3,
			budget: baseBudget(),
			route: 'studio-no-d1',
		});
		assert(added.outcome.status === 'published', 'fallback source-set published');
		const addedRelight = added.outcome.report.lifecycle.relight;
		assert(addedRelight.mode === 'traced', 'fallback source-set traced');
		assert(addedRelight.missReason === 'transport-key-miss', 'fallback source-set reason');
		assert(added.outcome.report.sources.includes('lamp'), 'fallback source-set includes lamp');
		rows.push({
			scenario: 'source-set-addition',
			...reportSummary(added.outcome),
			wallMs: round(added.wallMs, 4),
		});

		(fixture.shading[0]![1] as unknown as { roughness: number }).roughness = 0.07;
		const shading = await runProducer({
			fixture,
			capacity,
			store,
			id: 4,
			budget: baseBudget(),
			route: 'studio-no-d1',
		});
		assert(shading.outcome.status === 'published', 'fallback shading published');
		const shadingRelight = shading.outcome.report.lifecycle.relight;
		assert(shadingRelight.mode === 'traced', 'fallback shading traced');
		assert(shadingRelight.missReason === 'transport-key-miss', 'fallback shading reason');
		assert(shading.outcome.report.lifecycle.receiverGeometryReused, 'fallback shading reuses geometry');
		rows.push({
			scenario: 'shading-change',
			...reportSummary(shading.outcome),
			receiverGeometryReused: shading.outcome.report.lifecycle.receiverGeometryReused,
			wallMs: round(shading.wallMs, 4),
		});
		return { rows, storeStats: store.stats() };
	} finally {
		releaseFixture(fixture, store);
	}
}

function median(values: readonly number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0
		? (sorted[middle - 1]! + sorted[middle]!) / 2
		: sorted[middle]!;
}

export async function runStage6bWs4bQualification(outDir?: string) {
	const started = performance.now();
	const equivalenceResult = await equivalence();
	const coupledResult = await coupledJourney();
	const sourceCurve = await sourceCountCurve();
	const topKResult = await topKCurve();
	const ladderResult = await capacityLadder();
	const progressiveResult = await progressiveJourney();
	const latencyResult = await latencyCompare();
	const fallbackResult = await fallbackScenarios();

	const fullMedianMs = median(latencyResult.rows.map((row) => row.fullRecompute.wallMs));
	const gainMedianMs = median(latencyResult.rows.map((row) => row.gainRelight.wallMs));
	const report = {
		stage: '6b',
		workstream: 'WS4b',
		date: '2026-12-21',
		route:
			'production producer on real V1 mirror fixtures (studio-no-d1 and d1-coupled) and production worker host (createSceneHost, optical client, caustic controller, publication binding)',
		evidenceClass: {
			measured: 'All rows are runtime measurements from this in-process Node run.',
			analytical: 'Arithmetic recombination and gain-scaled moment equations are exact identities.',
			provisional:
				'Capacity thresholds use the modeled ledger bytes and synthetic pressure; no physical M2 hardware-ceiling calibration is claimed.',
			unexecuted:
				'Booted-browser WebGPU publication, physical footprint/vmmap, GC pauses and paired quiet-session latency are not measured here (WS5/WS7).',
		},
		environment: {
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			totalMemoryBytes: totalmem(),
		},
		contract: {
			retentionForm:
				'top-K per-source unprojected linear valuesBase entries referenced from the captured field plus one folded residual sum bucket; per-source domain-integral flux and full covariance moment summaries; frozen reconstruction report',
			transportKeyVersion: 'g4-relightable-transport/v2',
			transportKey:
				'epoch, receiver geometry key, route, shading digest, fog digest, sky weather digest, replicates, max bounces, top-K, sorted admitted source kind/signature descriptors from admitForwardSources (radiometry excluded)',
			rootsRule:
				'rootsPerReplicate is a minimum-quality request: a retained entry with roots >= request is reused; a higher request misses with insufficient-retained-roots',
			defaultTopK: 4,
			chromaRelativeTolerance: 1e-6,
			owner: 'g4-relightable-retention',
			residencyClass: 'reproducible-cache',
			zeroRadiometryRule:
				'gain 0 hides a retained channel captured at positive radiometry and positive reactivation reuses it; a source captured at zero radiometry stays gain 0 while zero and replays with zero-base-reactivated if activated to positive radiometry',
			residualRule: 'a residual-bucket source has no retained channel and any gain edit (including zero) replays transport',
		},
		summary: {
			equivalenceExactMaxRelativeError: equivalenceResult.exactArithmetic.maxRelativeError,
			equivalenceVariabilityMaxRelativeError:
				equivalenceResult.exactArithmetic.variabilityMaxRelativeError,
			equivalenceMeanFluxT: equivalenceResult.studentT.meanFluxTStatistic,
			equivalenceMeanFluxTCritical95: equivalenceResult.studentT.tCritical95,
			equivalenceMeanFluxWithin95Ci: equivalenceResult.studentT.meanFluxWithin95Ci,
			equivalenceFieldFluxWithin95Ci: equivalenceResult.fieldLuminanceFlux.within95Ci,
			equivalenceIncidentFluxWithin95Ci: equivalenceResult.incidentPatchLuminance.within95Ci,
			sourceCountRows: sourceCurve.length,
			sourceCountRetainedBytesRange: [
				Math.min(...sourceCurve.map((row) => row.retainedBytes)),
				Math.max(...sourceCurve.map((row) => row.retainedBytes)),
			],
			sourceCountGainLatencyRangeMs: [
				Math.min(...sourceCurve.map((row) => row.gainRelightMs)),
				Math.max(...sourceCurve.map((row) => row.gainRelightMs)),
			],
			topKRows: topKResult.length,
			topKRetainedBytesByK: Object.fromEntries(
				topKResult.map((row) => [String(row.topK), row.retainedBytes]),
			),
			capacityLadderOutcomes: ladderResult.rows.map((row) => ({
				fraction: row.fractionOfEntryCapacity,
				retentionOutcome: row.baseRetentionOutcome,
				gainMode: row.gainMode,
				gainMissReason: row.gainMissReason,
				evicted: row.evictionAndFallback !== null,
				postEvictionMissReason:
					(row.evictionAndFallback as { postEvictionMissReason?: string } | null)
						?.postEvictionMissReason ?? null,
			})),
			capacityLadderProductionRefusal: ladderResult.productionRefusal,
			latencyPairs: latencyResult.rows.length,
			fullRecomputeMedianMs: round(fullMedianMs, 4),
			gainRelightMedianMs: round(gainMedianMs, 4),
			medianSpeedup: round(fullMedianMs / Math.max(gainMedianMs, 1e-9), 4),
			workerRetainedEntriesAfterEdits: latencyResult.workerRelightStats.entries,
			workerRetainedHits: latencyResult.workerRelightStats.hits,
			ghostFrames: latencyResult.ghostFrames,
			progressiveGainMode: progressiveResult.gain.mode,
			progressiveGainZeroTraces: progressiveResult.gain.rootsForwarded === 0,
			progressiveGainRetainedHits: progressiveResult.workerRelightStats.hits,
			coupledGainMode: coupledResult.gain.mode,
			coupledGainForwardSkipped: coupledResult.gain.forwardSkipped,
			fallbackScenarios: fallbackResult.rows.map((row) => ({
				scenario: row.scenario,
				mode: row.mode,
				missReason: row.missReason,
				forwardSkipped: row.forwardSkipped,
			})),
		},
		journeys: {
			equivalence: equivalenceResult,
			coupledJourney: coupledResult,
			sourceCountCurve: sourceCurve,
			topKCurve: topKResult,
			capacityLadder: ladderResult,
			progressiveJourney: progressiveResult,
			latencyCompare: latencyResult,
			fallbackScenarios: fallbackResult,
		},
		runtimeMs: round(performance.now() - started, 4),
	};
	if (outDir) {
		mkdirSync(outDir, { recursive: true });
		writeFileSync(join(outDir, 'ws4b-qualification.json'), `${JSON.stringify(report, null, 2)}\n`);
	}
	return report;
}
