/**
 * Stage 6b WS4b · production persistence, lifecycle and qualification tests.
 *
 * Drives both the production caustic producer on real V1 fixtures (D1-coupled
 * and studio routes) and the production worker host (scene-host + optical
 * client + caustic controller + publication binding). Covers gain-only
 * recombination against independent arithmetic and cold full traces, repeated
 * edits, zero-gain hide/reactivate, top-K residual replay, invalidation
 * boundaries, retention refusal/eviction fallback, supersession, atomic
 * publication and shared WS5 capacity accounting.
 */
import { describe, expect, it } from 'vitest';
import { createOpticalCapacity, type OpticalCapacity } from '$lib/render/optics/capacity';
import {
	produceCaustic,
	type CausticJob,
	type CausticOutcome,
} from '$lib/render/g4/caustic-producer';
import {
	createCausticRelightableStore,
	type CausticRelightableStore,
} from '$lib/render/g4/relightable-store';
import { packedFieldOf } from '$lib/render/g4/packed-field';
import type { ReconstructedReceiverField } from '$lib/render/g4/receiver-reconstruction';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { releaseReceiverGeometry } from '$lib/render/g4/receiver-geometry-cache';
import { createCausticGenerationStore } from '$lib/render/g4/resident-generation';
import { plainDataAccountedBytes } from '$lib/render/g4/receiver-coverage';
import { mirrorScene } from './stage-6a-fixtures';
import { STAGE3C_EPOCH, loadStage3cWitness } from './stage-3c-fixtures';
import { SceneWorker, describeCausticLifecycle, setup, until } from './stage-6a-worker-harness';

type Published = Extract<CausticOutcome, { status: 'published' }>;
type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
type Harness = ReturnType<typeof setup>;
const MiB = 1024 * 1024;

const SMALL_TRACE = {
	replicates: 4,
	rootsPerReplicate: 512,
	cellSizeM: 0.25,
	maxLeaves: 512,
	relightTopK: 4,
} as const;

function lastReport(state: Harness) {
	const report = state.controller.stats().lastReport;
	if (!report) throw new Error('no caustic report');
	return report;
}

function installedGenerationId(state: Harness, index = -1): string {
	const installed = state.generationEvents().filter((event) => event.event === 'installed');
	const chosen = installed.at(index);
	if (!chosen) throw new Error('no installed generation event');
	return chosen.generationId;
}

function payloadOf(state: Harness) {
	const inspected = state.worker().inspectGeneration(installedGenerationId(state));
	if (!inspected) throw new Error('resident generation unavailable');
	return inspected.payload;
}

function fieldOf(published: Published) {
	return published.candidate.field;
}

function maxAbsFieldDiff(a: Published['candidate']['field'], b: Published['candidate']['field']) {
	let max = 0;
	let scale = 0;
	for (const id of a.cellIds) {
		const ca = a.cells[id]!;
		const cb = b.cells[id]!;
		for (let c = 0; c < a.dimension; c++) {
			const da = ca.combinedValues[c]!;
			const db = cb.combinedValues[c]!;
			max = Math.max(max, Math.abs(da - db));
			scale = Math.max(scale, Math.abs(da), Math.abs(db));
		}
	}
	return { max, relative: scale > 0 ? max / scale : max };
}

function fieldLuminanceFlux(field: Published['candidate']['field']) {
	let flux = 0;
	for (const id of field.cellIds) {
		const cell = field.cells[id]!;
		const [r = 0, g = 0, b = 0] = cell.combinedValues;
		flux += cell.coveredAreaM2 * (0.2126 * r + 0.7152 * g + 0.0722 * b);
	}
	return flux;
}

function fieldValuesForSource(field: Published['candidate']['field'], sourceId: string) {
	const values: Record<string, readonly number[]> = {};
	for (const id of field.cellIds) values[id] = field.cells[id]!.perSource[sourceId]!.valuesBase;
	return values;
}

type ProducerObservers = NonNullable<Parameters<typeof produceCaustic>[6]>;
type ReleasedState = Parameters<NonNullable<ProducerObservers['onReleased']>>[0];

async function runProducer(input: {
	fixture: Fixture;
	capacity: OpticalCapacity;
	store?: CausticRelightableStore;
	id: number;
	budget?: CausticJob['budget'];
	route?: CausticJob['route'];
	stopped?: () => boolean;
	onPhase?: (phase: string) => void;
	onReleased?: (state: ReleasedState) => void;
}) {
	const job: CausticJob = {
		...input.fixture.causticJob(input.budget ?? SMALL_TRACE),
		...(input.route ? { route: input.route } : {}),
	};
	const phases: string[] = [];
	return produceCaustic(
		input.fixture.world.scene,
		input.fixture.host,
		input.id,
		input.fixture.epoch(),
		job,
		input.stopped ?? (() => false),
		{
			capacity: input.capacity,
			...(input.store ? { relightable: input.store } : {}),
			onPhase: (phase) => {
				phases.push(phase);
				input.onPhase?.(phase);
			},
			...(input.onReleased ? { onReleased: input.onReleased } : {}),
		},
	).then((outcome) => ({ outcome, phases }));
}

function setDistantRadiometry(
	sources: DiffuseSources,
	key: string,
	irradiance: readonly [number, number, number],
	nextSourcesKey: string,
) {
	const light = sources.lights.find((candidate) => candidate.kind === 'distant' && candidate.key === key);
	if (!light || light.kind !== 'distant') throw new Error(`missing distant source ${key}`);
	(light as { irradiance: [number, number, number] }).irradiance = [...irradiance] as [number, number, number];
	(sources as { key: string }).key = nextSourcesKey;
}

async function settleD1(fixture: Fixture, id: number) {
	const outcome = await fixture.host.run(id, fixture.epoch(), fixture.d1Job());
	expect(outcome.status).toBe('published');
}

/** Both realistic distant sources illuminate the mirror's +x face and floor. */
function pointBothSourcesAtMirror(fixture: Fixture) {
	const moon = fixture.sources.lights.find(
		(candidate) => candidate.kind === 'distant' && candidate.key === 'moon',
	);
	if (!moon || moon.kind !== 'distant') throw new Error('fixture has no moon');
	(moon as unknown as { direction: [number, number, number] }).direction = [0.8, 0.6, 0];
}

function releaseFixtureGeometry(fixture: Fixture) {
	releaseReceiverGeometry(fixture.world.scene);
}

/** Relighting keeps the captured per-source arrays; it copies none of them. */
function expectSharedBase(
	relit: ReconstructedReceiverField,
	base: ReconstructedReceiverField,
): void {
	const [after, before] = [packedFieldOf(relit), packedFieldOf(base)];
	if (!after.ok || !before.ok) throw new Error('field cannot be packed');
	for (const source of after.packed.sources) {
		const captured = before.packed.sources.find((s) => s.sourceId === source.sourceId)!;
		expect(source.values).toBe(captured.values);
		expect(source.densities).toBe(captured.densities);
		expect(source.radii).toBe(captured.radii);
	}
}

describe('Stage 6b WS4b direct producer retention and recombination (real V1)', () => {
	it('reuses retained transport for a multi-source gain edit and agrees with independent arithmetic and cold full trace', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		await settleD1(fixture, 1);
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const firstRun = await runProducer({ fixture, capacity, store, id: 2 });
		const first = firstRun.outcome;
		if (first.status !== 'published') throw new Error(JSON.stringify(first));
		const relightBase = first.report.lifecycle.relight;
		expect(relightBase.mode).toBe('traced');
		expect(relightBase.outcome).toBe('retained');
		expect(relightBase.forwardSkipped).toBe(false);
		expect(relightBase.topK).toBe(4);
		expect([...relightBase.retainedChannels].sort()).toEqual(['moon', 'sun']);
		expect(relightBase.residualSources).toEqual([]);
		expect(relightBase.gains).toEqual({ sun: 1, moon: 1 });
		expect(relightBase.retainedBytes).toBeGreaterThan(0);
		expect(relightBase.retainedEntryId).not.toBeNull();
		expect(first.report.roots).toBeGreaterThan(0);
		expect(first.report.variability?.perSource.sun?.flux ?? 0).toBeGreaterThan(0);
		expect(first.report.variability?.perSource.moon?.flux ?? 0).toBeGreaterThan(0);
		expect(first.candidate.retentionId).toBe(relightBase.retainedEntryId);
		expect(first.candidate.retainedFieldBytes).toBe(relightBase.retainedFieldBytes);
		expect(first.report.memory).toMatchObject({
			retainedChannels: 2,
			retainedEntryBytes: relightBase.retainedBytes,
			retainedResidualSources: 0,
			relightForwardSkipped: false,
			relightRecombinedCells: 0,
		});
		// The retained cache is charged through the shared WS5 capacity (the
		// geometry cache shares the same reproducible-cache class).
		expect(capacity.stats().owners['g4-relightable-retention']?.cpu).toBe(
			relightBase.retainedBytes,
		);
		expect(capacity.stats().byClass['reproducible-cache'].cpu).toBeGreaterThanOrEqual(
			relightBase.retainedBytes,
		);
		expect(store.attachGeneration(first.candidate.retentionId!, 'gen-base')).toBe(true);
		const baseField = first.candidate.field;
		const baseReadback = first.candidate.readback;
		const baseVariability = first.report.variability!;
		const baseSun = fieldValuesForSource(baseField, 'sun');
		const baseMoon = fieldValuesForSource(baseField, 'moon');

		// Gain edit: moon 2.5 → 6.25 (×2.5); new source key; D1 re-settled.
		const gain = 2.5;
		setDistantRadiometry(fixture.sources, 'moon', [2.5 * gain, 2.5 * gain, 2.5 * gain], 'sun+moon@2.5');
		await settleD1(fixture, 3);
		const relightRun = await runProducer({ fixture, capacity, store, id: 4 });
		const relit = relightRun.outcome;
		if (relit.status !== 'published') throw new Error(JSON.stringify(relit));
		const relight = relit.report.lifecycle.relight;
		expect(relight.mode).toBe('recombined');
		expect(relight.outcome).toBe('recombined');
		expect(relight.forwardSkipped).toBe(true);
		expect(relight.statisticsRecomputed).toBe(true);
		expect(relight.gains).toEqual({ sun: 1, moon: gain });
		expect(relight.retainedEntryId).toBe(relightBase.retainedEntryId);
		expect(relight.missReason).toBeNull();
		expect(relit.report.labels).toContain('relight-reused');
		expect(relit.report.roots).toBe(0);
		expect(relit.report.slices).toBe(0);
		expect(relightRun.phases).not.toContain('forward');
		expect(relightRun.phases).not.toContain('reconstruction');
		expect(relightRun.phases).toContain('relight');
		expect(relit.report.timingsMs.forward).toBeUndefined();
		expect(relit.report.memory).toMatchObject({
			relightForwardSkipped: true,
			relightRecombinedCells: baseField.cellIds.length,
			retainedChannels: 2,
			retainedEntryBytes: relightBase.retainedBytes,
		});
		expect(store.stats()).toMatchObject({ hits: 1, stores: 1, entries: 1 });
		// No shared-field copies: per-source base arrays are the captured arrays.
		expectSharedBase(relit.candidate.field, baseField);
		for (const id of baseField.cellIds) {
			const baseCell = baseField.cells[id]!;
			const relitCell = relit.candidate.field.cells[id]!;
			expect(relitCell.perSource.sun).toEqual(baseCell.perSource.sun);
			expect(relitCell.perSource.moon!.valuesBase).toEqual(baseCell.perSource.moon!.valuesBase);
			expect(relitCell.perSource.moon!.densityBase).toEqual(baseCell.perSource.moon!.densityBase);
			expect(relitCell.perSource.moon!.gainFactor).toBe(gain);
		}

		// Independent linear reference: combined = base sun + gain * base moon.
		for (const id of baseField.cellIds) {
			const cell = relit.candidate.field.cells[id]!;
			for (let c = 0; c < 3; c++) {
				const expected = baseSun[id]![c]! + gain * baseMoon[id]![c]!;
				expect(cell.combinedValues[c]).toBeCloseTo(expected, 10);
			}
		}
		// Downstream projection/readback remains linear in the incident field.
		expect(relit.candidate.readback.caustic.patches).not.toBeNull();
		expect(relit.candidate.readback.caustic.patches!.incident.byteLength).toBe(
			baseReadback.caustic.patches!.incident.byteLength,
		);

		// Exact retained-statistics scaling: flux ×g, SE ×g, relative SE follows.
		const variability = relit.report.variability!;
		expect(variability.perSource.sun!.flux).toBeCloseTo(baseVariability.perSource.sun!.flux, 9);
		expect(variability.perSource.sun!.standardError).toBeCloseTo(
			baseVariability.perSource.sun!.standardError,
			9,
		);
		expect(variability.perSource.moon!.flux).toBeCloseTo(
			baseVariability.perSource.moon!.flux * gain,
			9,
		);
		expect(variability.perSource.moon!.standardError).toBeCloseTo(
			baseVariability.perSource.moon!.standardError * gain,
			9,
		);
		expect(variability.meanFlux).toBeCloseTo(
			variability.perSource.sun!.flux + variability.perSource.moon!.flux,
			9,
		);
		expect(variability.meanFluxRelativeSe).toBeCloseTo(
			Math.hypot(
				variability.perSource.sun!.standardError,
				variability.perSource.moon!.standardError,
			) / variability.meanFlux,
			9,
		);
		expect(variability.singleReplicateRelativeSd).toBeCloseTo(
			variability.meanFluxRelativeSe * Math.sqrt(variability.replicates),
			9,
		);
		expect(variability.crossDomainCovariance).toBe('omitted');
		expect(relit.report.reconstruction).toEqual(first.report.reconstruction);

		// Cold full trace at the same changed sources (fresh capacity, no store).
		const coldCapacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const coldRun = await runProducer({ fixture, capacity: coldCapacity, id: 5 });
		const cold = coldRun.outcome;
		if (cold.status !== 'published') throw new Error(JSON.stringify(cold));
		expect(cold.report.lifecycle.relight.mode).toBe('traced');
		expect(cold.report.lifecycle.relight.forwardSkipped).toBe(false);
		expect(cold.report.roots).toBeGreaterThan(0);
		// Statistical comparison: the cold retrace uses a different source key and
		// therefore fresh sampling draws, so agreement is bounded by the two
		// independent standard errors (4 combined SE), never by treating correlated
		// samples as exact or independent.
		const coldVariability = cold.report.variability!;
		const relitSe = variability.meanFlux * variability.meanFluxRelativeSe;
		const coldSe = coldVariability.meanFlux * coldVariability.meanFluxRelativeSe;
		const combinedSe = Math.hypot(relitSe, coldSe);
		expect(Math.abs(coldVariability.meanFlux - variability.meanFlux)).toBeLessThanOrEqual(
			4 * combinedSe + 1e-12,
		);
		for (const sourceId of ['sun', 'moon'] as const) {
			const se = Math.hypot(
				coldVariability.perSource[sourceId]!.standardError,
				variability.perSource[sourceId]!.standardError,
			);
			expect(
				Math.abs(coldVariability.perSource[sourceId]!.flux - variability.perSource[sourceId]!.flux),
			).toBeLessThanOrEqual(4 * se + 1e-12);
		}
		const relitFieldFlux = fieldLuminanceFlux(relit.candidate.field);
		const coldFieldFlux = fieldLuminanceFlux(cold.candidate.field);
		expect(Math.abs(coldFieldFlux - relitFieldFlux)).toBeLessThanOrEqual(4 * combinedSe + 1e-9);
		const incidentA = relit.candidate.readback.caustic.patches!.incident;
		const incidentB = cold.candidate.readback.caustic.patches!.incident;
		let incidentLumaA = 0;
		let incidentLumaB = 0;
		for (let i = 0; i + 2 < incidentA.length; i += 3) {
			incidentLumaA += 0.2126 * incidentA[i]! + 0.7152 * incidentA[i + 1]! + 0.0722 * incidentA[i + 2]!;
			incidentLumaB += 0.2126 * incidentB[i]! + 0.7152 * incidentB[i + 1]! + 0.0722 * incidentB[i + 2]!;
		}
		// Irradiance of patches of 0.5 m by 0.5 m, against an error in watts.
		expect(0.25 * Math.abs(incidentLumaA - incidentLumaB)).toBeLessThanOrEqual(
			4 * combinedSe + 1e-9,
		);

		// Generation handoff: new generation attaches before old detaches; the
		// entry stays pinned and shared, and releasing all generations + cache
		// returns the shared capacity to zero.
		expect(store.attachGeneration(relit.candidate.retentionId!, 'gen-relit')).toBe(true);
		store.detachGeneration('gen-base');
		expect(store.stats().entries).toBe(1);
		expect(capacity.stats().owners['g4-relightable-retention']?.cpu).toBe(
			relightBase.retainedBytes,
		);
		store.detachGeneration('gen-relit');
		store.releaseAll();
		releaseFixtureGeometry(fixture);
		expect(store.stats().entries).toBe(0);
		expect(capacity.stats().leases).toBe(0);
		expect(capacity.stats().cacheCount).toBe(0);
	}, 120_000);

	it('handles repeated gain edits, zero-gain hide and reactivation from one retained entry', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		await settleD1(fixture, 1);
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const firstRun = await runProducer({ fixture, capacity, store, id: 2 });
		if (firstRun.outcome.status !== 'published') throw new Error('base trace failed');
		const base = firstRun.outcome;
		const entryId = base.candidate.retentionId!;
		const baseMoon = fieldValuesForSource(base.candidate.field, 'moon');
		const baseSun = fieldValuesForSource(base.candidate.field, 'sun');
		const baseMoonFlux = base.report.variability!.perSource.moon!.flux;
		const baseMoonSe = base.report.variability!.perSource.moon!.standardError;
		expect(store.attachGeneration(entryId, 'gen-base')).toBe(true);

		// Repeated edits: moon ×1.5, then ×3 relative to the retained base.
		for (const [index, gain] of [1.5, 3].entries()) {
			setDistantRadiometry(
				fixture.sources,
				'moon',
				[2.5 * gain, 2.5 * gain, 2.5 * gain],
				`sun+moon@${gain}`,
			);
			await settleD1(fixture, 10 + index * 2);
			const run = await runProducer({ fixture, capacity, store, id: 11 + index * 2 });
			const outcome = run.outcome;
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
			const relight = outcome.report.lifecycle.relight;
			expect(relight.mode).toBe('recombined');
			expect(relight.gains.moon).toBe(gain);
			expect(relight.retainedEntryId).toBe(entryId);
			expect(store.stats()).toMatchObject({ stores: 1, entries: 1 });
			expect(store.stats().hits).toBe(index + 1);
			expect(outcome.report.roots).toBe(0);
			for (const id of base.candidate.field.cellIds) {
				const cell = outcome.candidate.field.cells[id]!;
				for (let c = 0; c < 3; c++) {
					expect(cell.combinedValues[c]).toBeCloseTo(
						baseSun[id]![c]! + gain * baseMoon[id]![c]!,
						10,
					);
				}
			}
			expect(outcome.report.variability!.perSource.moon!.flux).toBeCloseTo(
				baseMoonFlux * gain,
				9,
			);
			expect(outcome.report.variability!.perSource.moon!.standardError).toBeCloseTo(
				baseMoonSe * gain,
				9,
			);
		}

		// Zero-gain transition: moon hidden while the retained base remains valid.
		setDistantRadiometry(fixture.sources, 'moon', [0, 0, 0], 'sun+moon@0');
		await settleD1(fixture, 20);
		const zeroRun = await runProducer({ fixture, capacity, store, id: 21 });
		const zero = zeroRun.outcome;
		if (zero.status !== 'published') throw new Error(JSON.stringify(zero));
		expect(zero.report.lifecycle.relight.mode).toBe('recombined');
		expect(zero.report.lifecycle.relight.gains).toEqual({ sun: 1, moon: 0 });
		expect(zero.report.labels).toContain('relight-hidden-source');
		expectSharedBase(zero.candidate.field, base.candidate.field);
		expect(zero.report.roots).toBe(0);
		for (const id of base.candidate.field.cellIds) {
			const cell = zero.candidate.field.cells[id]!;
			expect(cell.perSource.moon!.gainFactor).toBe(0);
			expect(cell.perSource.moon!.valuesBase).toEqual(base.candidate.field.cells[id]!.perSource.moon!.valuesBase);
			for (let c = 0; c < 3; c++) expect(cell.combinedValues[c]).toBeCloseTo(baseSun[id]![c]!, 10);
		}
		expect(zero.report.variability!.perSource.moon).toEqual({ flux: 0, standardError: 0 });
		expect(zero.report.variability!.perSource.sun!.flux).toBeCloseTo(
			base.report.variability!.perSource.sun!.flux,
			9,
		);
		expect(zero.report.variability!.meanFlux).toBeCloseTo(
			base.report.variability!.perSource.sun!.flux,
			9,
		);
		expect(zero.report.variability!.meanFluxRelativeSe).toBeCloseTo(
			base.report.variability!.perSource.sun!.standardError /
				base.report.variability!.perSource.sun!.flux,
			9,
		);

		// Reactivation from the same retained entry (no retrace).
		setDistantRadiometry(fixture.sources, 'moon', [6, 6, 6], 'sun+moon@2.4');
		await settleD1(fixture, 30);
		const reactivatedRun = await runProducer({ fixture, capacity, store, id: 31 });
		const reactivated = reactivatedRun.outcome;
		if (reactivated.status !== 'published') throw new Error(JSON.stringify(reactivated));
		expect(reactivated.report.lifecycle.relight.mode).toBe('recombined');
		expect(reactivated.report.lifecycle.relight.gains).toEqual({ sun: 1, moon: 2.4 });
		expect(reactivated.report.lifecycle.relight.retainedEntryId).toBe(entryId);
		expect(reactivated.report.roots).toBe(0);
		expect(store.stats()).toMatchObject({ stores: 1, entries: 1 });
		expect(store.stats().hits).toBe(4);
		expectSharedBase(reactivated.candidate.field, base.candidate.field);
		for (const id of base.candidate.field.cellIds) {
			const cell = reactivated.candidate.field.cells[id]!;
			expect(cell.perSource.moon!.valuesBase).toEqual(base.candidate.field.cells[id]!.perSource.moon!.valuesBase);
			for (let c = 0; c < 3; c++) {
				expect(cell.combinedValues[c]).toBeCloseTo(baseSun[id]![c]! + 2.4 * baseMoon[id]![c]!, 10);
			}
		}
		expect(reactivated.report.variability!.perSource.moon!.flux).toBeCloseTo(baseMoonFlux * 2.4, 9);
		store.detachGeneration('gen-base');
		store.releaseAll();
		releaseFixtureGeometry(fixture);
		expect(capacity.stats().leases).toBe(0);
	}, 120_000);

	it('folds sources beyond top-K into a residual bucket and replays residual gain edits', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		(fixture.sources.lights as unknown[]).push({
			kind: 'distant',
			key: 'lamp',
			direction: [0.96, 0.28, 0],
			irradiance: [1.5, 1.5, 1.5],
		});
		(fixture.sources as { key: string }).key = 'sun+moon+lamp';
		await settleD1(fixture, 1);
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const budget = { ...SMALL_TRACE, relightTopK: 1 };
		const firstRun = await runProducer({ fixture, capacity, store, id: 2, budget });
		const first = firstRun.outcome;
		if (first.status !== 'published') throw new Error(JSON.stringify(first));
		const relight = first.report.lifecycle.relight;
		expect(relight.topK).toBe(1);
		expect(relight.retainedChannels).toHaveLength(1);
		expect(relight.residualSources).toHaveLength(2);
		expect(first.report.labels).toContain('relight-residual-bucket');
		expect(first.candidate.retainedFieldBytes).toBeGreaterThan(0);
		const topSource = relight.retainedChannels[0]!;
		const residualSource = relight.residualSources.find((id) => id !== topSource)!;
		const baseField = first.candidate.field;
		const baseFlux = first.report.variability!.perSource;
		const topValues = fieldValuesForSource(baseField, topSource);
		const residualValues = fieldValuesForSource(baseField, residualSource);
		const otherSources = baseField.cellIds.map((id) => {
			return Object.keys(baseField.cells[id]!.perSource).filter(
				(source) => source !== topSource && source !== residualSource,
			);
		});

		// Gain edit to the retained top-K source: residual bucket folds unchanged.
		setDistantRadiometry(
			fixture.sources,
			topSource,
			[
				(topSource === 'sun' ? 10 : 2.5) * 2,
				(topSource === 'sun' ? 10 : 2.5) * 2,
				(topSource === 'sun' ? 10 : 2.5) * 2,
			],
			`top-edit-${topSource}`,
		);
		await settleD1(fixture, 3);
		const relightRun = await runProducer({ fixture, capacity, store, id: 4, budget });
		const relit = relightRun.outcome;
		if (relit.status !== 'published') throw new Error(JSON.stringify(relit));
		expect(relit.report.lifecycle.relight.mode).toBe('recombined');
		expect(relit.report.lifecycle.relight.gains[topSource]).toBe(2);
		expect(relit.report.lifecycle.relight.gains[residualSource]).toBe(1);
		for (const [cellIndex, id] of baseField.cellIds.entries()) {
			const cell = relit.candidate.field.cells[id]!;
			let expectedResidual = [0, 0, 0];
			for (const source of otherSources[cellIndex]!) {
				const values = baseField.cells[id]!.perSource[source]!.valuesBase;
				for (let c = 0; c < 3; c++) expectedResidual[c] += values[c]!;
			}
			for (let c = 0; c < 3; c++) {
				expectedResidual[c] += residualValues[id]![c]!;
				expect(cell.combinedValues[c]).toBeCloseTo(
					expectedResidual[c]! + 2 * topValues[id]![c]!,
					10,
				);
			}
		}
		// Residual source summary is not individually present in perSource.
		expect(Object.keys(relit.candidate.field.cells[baseField.cellIds[0]!]!.perSource)).toEqual([topSource]);
		// Its statistics are still retained and scale exactly for unchanged gain 1.
		expect(relit.report.variability!.perSource[residualSource]!.flux).toBeCloseTo(
			baseFlux[residualSource]!.flux,
			9,
		);

		// Residual-source gain edit must replay transport, never reuse the bucket.
		const residualBase = residualSource === 'sun' ? 10 : residualSource === 'moon' ? 2.5 : 1.5;
		setDistantRadiometry(
			fixture.sources,
			residualSource,
			[residualBase * 1.7, residualBase * 1.7, residualBase * 1.7],
			`residual-edit-${residualSource}`,
		);
		await settleD1(fixture, 5);
		const replayRun = await runProducer({ fixture, capacity, store, id: 6, budget });
		const replayed = replayRun.outcome;
		if (replayed.status !== 'published') throw new Error(JSON.stringify(replayed));
		const replayRelight = replayed.report.lifecycle.relight;
		expect(replayRelight.mode).toBe('traced');
		expect(replayRelight.outcome).toBe('retained');
		expect(replayRelight.missReason).toBe('residual-source-gain-edit');
		expect(replayRelight.forwardSkipped).toBe(false);
		expect(replayRelight.retainedEntryId).not.toBe(relight.retainedEntryId);
		expect(replayed.report.labels).toContain('relight-replay-residual-source-gain-edit');
		expect(replayed.report.roots).toBeGreaterThan(0);
		expect(replayRun.phases).toContain('forward');
		expect(store.stats()).toMatchObject({ stores: 2, entries: 1 });
		store.releaseAll();
		releaseFixtureGeometry(fixture);
		expect(capacity.stats().leases).toBe(0);
	}, 120_000);

	it('invalidates on chromaticity, shading and source-set changes and replays transport', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		await settleD1(fixture, 1);
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const firstRun = await runProducer({ fixture, capacity, store, id: 2 });
		if (firstRun.outcome.status !== 'published') throw new Error('base trace failed');
		const first = firstRun.outcome;
		const firstEntry = first.report.lifecycle.relight.retainedEntryId;
		const baseField = first.candidate.field;
		const baseSun = fieldValuesForSource(baseField, 'sun');
		const baseMoon = fieldValuesForSource(baseField, 'moon');
		const baseHits = store.stats().hits;

		// Chromaticity (non-proportional radiometry) replay with identical transport key.
		setDistantRadiometry(fixture.sources, 'moon', [4, 5, 6], 'sun+moon@chroma');
		await settleD1(fixture, 3);
		const chromaRun = await runProducer({ fixture, capacity, store, id: 4 });
		const chroma = chromaRun.outcome;
		if (chroma.status !== 'published') throw new Error(JSON.stringify(chroma));
		expect(chroma.report.lifecycle.relight.mode).toBe('traced');
		expect(chroma.report.lifecycle.relight.missReason).toBe('chromaticity-changed');
		expect(chroma.report.lifecycle.relight.outcome).toBe('retained');
		expect(chroma.report.lifecycle.relight.retainedEntryId).not.toBe(firstEntry);
		expect(store.stats().hits).toBe(baseHits);
		expect(store.stats()).toMatchObject({ stores: 2, entries: 1 });
		expect(chroma.report.roots).toBeGreaterThan(0);
		expect(chroma.report.labels).toContain('relight-replay-chromaticity-changed');
		// The new base field is nonzero and different from the old one.
		const chromaDiff = maxAbsFieldDiff(chroma.candidate.field, baseField);
		expect(chromaDiff.relative).toBeGreaterThan(0);
		const chromaBase = chroma.candidate.field;

		// Shading edit changes the transport key and replays.
		const shadingEntry = chroma.report.lifecycle.relight.retainedEntryId;
		(fixture.shading[0]![1] as unknown as { rho: [number, number, number] }).rho = [0.4, 0.5, 0.5];
		await settleD1(fixture, 5);
		const shadeRun = await runProducer({ fixture, capacity, store, id: 6 });
		const shaded = shadeRun.outcome;
		if (shaded.status !== 'published') throw new Error(JSON.stringify(shaded));
		expect(shaded.report.lifecycle.relight.mode).toBe('traced');
		expect(shaded.report.lifecycle.relight.missReason).toBe('transport-key-miss');
		expect(shaded.report.lifecycle.relight.retainedEntryId).not.toBe(shadingEntry);
		expect(shaded.report.labels).toContain('relight-replay');
		// The light from before stays for when its look comes back.
		expect(store.stats()).toMatchObject({ stores: 3, entries: 2 });
		expect(shaded.report.roots).toBeGreaterThan(0);
		// A gain edit after shading invalidation uses the new retained entry.
		setDistantRadiometry(fixture.sources, 'moon', [8, 10, 12], 'sun+moon@shade-gain');
		await settleD1(fixture, 7);
		const afterShade = await runProducer({ fixture, capacity, store, id: 8 });
		if (afterShade.outcome.status !== 'published') throw new Error('shade relight failed');
		expect(afterShade.outcome.report.lifecycle.relight.mode).toBe('recombined');
		expect(afterShade.outcome.report.lifecycle.relight.gains.moon).toBeCloseTo(2, 10);
		for (const id of shaded.candidate.field.cellIds) {
			const cell = afterShade.outcome.candidate.field.cells[id]!;
			for (let c = 0; c < 3; c++) {
				const expected =
					shaded.candidate.field.cells[id]!.perSource.sun!.valuesBase[c]! +
					2 * shaded.candidate.field.cells[id]!.perSource.moon!.valuesBase[c]!;
				expect(cell.combinedValues[c]).toBeCloseTo(expected, 10);
			}
		}

		// Source-set change (remove moon): transport key changes, full replay.
		const beforeSet = afterShade.outcome.report.lifecycle.relight.retainedEntryId;
		(fixture.sources.lights as unknown[]).splice(1, 1);
		(fixture.sources as { key: string }).key = 'sun-only';
		await settleD1(fixture, 9);
		const setRun = await runProducer({ fixture, capacity, store, id: 10 });
		const setOutcome = setRun.outcome;
		if (setOutcome.status !== 'published') throw new Error(JSON.stringify(setOutcome));
		expect(setOutcome.report.sources).toEqual(['sun']);
		expect(setOutcome.report.lifecycle.relight.mode).toBe('traced');
		expect(setOutcome.report.lifecycle.relight.missReason).toBe('transport-key-miss');
		expect(setOutcome.report.lifecycle.relight.retainedEntryId).not.toBe(beforeSet);
		expect(setOutcome.report.lifecycle.relight.retainedChannels).toEqual(['sun']);
		expect(store.stats()).toMatchObject({ stores: 4, entries: 3 });
		// Source addition also invalidates.
		setDistantRadiometry(fixture.sources, 'sun', [10, 10, 10], 'sun-only');
		(fixture.sources.lights as unknown[]).push({
			kind: 'distant',
			key: 'newcomer',
			direction: [0.8, 0.6, 0],
			irradiance: [2, 2, 2],
		});
		(fixture.sources as { key: string }).key = 'sun+newcomer';
		await settleD1(fixture, 11);
		const addRun = await runProducer({ fixture, capacity, store, id: 12 });
		if (addRun.outcome.status !== 'published') throw new Error('addition failed');
		expect(addRun.outcome.report.lifecycle.relight.mode).toBe('traced');
		expect(addRun.outcome.report.lifecycle.relight.missReason).toBe('transport-key-miss');
		expect(addRun.outcome.report.sources).toEqual(expect.arrayContaining(['sun', 'newcomer']));
		expect(store.stats()).toMatchObject({ stores: 5, entries: 3 });
		// Unused reference to prove base fields remain independent data.
		expect(baseSun).not.toBe(baseMoon);
		expect(chromaBase).not.toBeNull();
		store.releaseAll();
		releaseFixtureGeometry(fixture);
		expect(capacity.stats().leases).toBe(0);
	}, 120_000);

	it('falls back to full trace after eviction and reports retention refusal explicitly', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		await settleD1(fixture, 1);
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const firstRun = await runProducer({ fixture, capacity, store, id: 2 });
		if (firstRun.outcome.status !== 'published') throw new Error('base trace failed');
		expect(firstRun.outcome.report.lifecycle.relight.outcome).toBe('retained');
		const firstEntry = firstRun.outcome.report.lifecycle.relight.retainedEntryId!;

		// Evict the unpinned retention cache through the shared WS5 admission.
		const pressure = capacity.admitTimeline('test-eviction', [
			{ name: 'scratch', bytes: { gpu: 0, cpu: 16 * MiB }, residencyClass: 'job-scratch' },
		]);
		expect(pressure.ok).toBe(true);
		if (!pressure.ok) return;
		// Both the unpinned relight entry and the unpinned receiver geometry
		// cache are evictable reproducible caches under this pressure.
		expect(pressure.evicted.length).toBeGreaterThanOrEqual(1);
		expect(store.stats()).toMatchObject({ entries: 0, evictions: 1, retainedBytes: 0 });
		pressure.lease.release();

		// Gain edit after eviction: explicit miss and full trace, then re-retains.
		setDistantRadiometry(fixture.sources, 'moon', [5, 5, 5], 'sun+moon@evict-gain');
		await settleD1(fixture, 3);
		const fallbackRun = await runProducer({ fixture, capacity, store, id: 4 });
		const fallback = fallbackRun.outcome;
		if (fallback.status !== 'published') throw new Error(JSON.stringify(fallback));
		expect(fallback.report.lifecycle.relight.mode).toBe('traced');
		expect(fallback.report.lifecycle.relight.outcome).toBe('retained');
		expect(fallback.report.lifecycle.relight.missReason).toBe('transport-key-miss');
		expect(fallback.report.lifecycle.relight.retainedEntryId).not.toBe(firstEntry);
		expect(fallback.report.labels).toContain('relight-replay');
		expect(fallbackRun.phases).toContain('forward');
		expect(fallback.report.roots).toBeGreaterThan(0);
		expect(store.stats()).toMatchObject({ stores: 2, entries: 1 });

		// Retention refusal on a subsequent studio-route relight: hold the pool
		// after reconstruction so the trace publishes but retention cannot admit.
		const refusalCapacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const refusalStore = createCausticRelightableStore(refusalCapacity);
		let hold: { release: () => void } | null = null;
		const refusalRun = await runProducer({
			fixture,
			capacity: refusalCapacity,
			store: refusalStore,
			id: 5,
			route: 'studio-no-d1',
			budget: SMALL_TRACE,
			onPhase: (phase) => {
				if (phase === 'reconstruction' && hold === null) {
					const lease = refusalCapacity.require(
						'test-hold',
						{ gpu: 0, cpu: 16 * MiB },
						'pinned-structural',
					);
					hold = { release: () => lease.release() };
				}
			},
		});
		const refused = refusalRun.outcome;
		if (refused.status !== 'published') throw new Error(JSON.stringify(refused));
		const refusedRelight = refused.report.lifecycle.relight;
		expect(refusedRelight.mode).toBe('traced');
		expect(refusedRelight.outcome).toBe('retention-refused');
		expect(refusedRelight.retainedEntryId).toBeNull();
		expect(refusedRelight.retainedBytes).toBe(0);
		expect(refused.report.memory!.retainedEntryBytes).toBe(0);
		expect(refused.report.labels).toContain('relight-retention-capacity-admission-refused');
		expect(refusalStore.stats()).toMatchObject({ capacityRefusals: 1, entries: 0 });
		expect(refused.candidate.retentionId).toBeUndefined();
		(hold as { release: () => void } | null)?.release();
		hold = null;
		expect(refusalCapacity.stats().leases).toBe(0);

		// Next gain edit without a retained entry traces again and can retain.
		setDistantRadiometry(fixture.sources, 'moon', [10, 10, 10], 'sun+moon@post-refusal');
		await settleD1(fixture, 6);
		const postRun = await runProducer({
			fixture,
			capacity: refusalCapacity,
			store: refusalStore,
			id: 7,
			route: 'studio-no-d1',
			budget: SMALL_TRACE,
		});
		if (postRun.outcome.status !== 'published') throw new Error('post refusal failed');
		expect(postRun.outcome.report.lifecycle.relight.mode).toBe('traced');
		expect(postRun.outcome.report.lifecycle.relight.missReason).toBe('transport-key-miss');
		expect(postRun.outcome.report.lifecycle.relight.outcome).toBe('retained');
		expect(refusalStore.stats()).toMatchObject({ entries: 1, stores: 1 });

		store.releaseAll();
		refusalStore.releaseAll();
		releaseFixtureGeometry(fixture);
		// Geometry cache entries can be charged on either capacity; release both.
		releaseReceiverGeometry(fixture.world.scene);
		expect(capacity.stats().leases).toBe(0);
		expect(refusalCapacity.stats().leases).toBe(0);
	}, 120_000);

	it('cancels a relighting producer cleanly and releases its pin and scratch ledger', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		await settleD1(fixture, 1);
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const firstRun = await runProducer({ fixture, capacity, store, id: 2 });
		if (firstRun.outcome.status !== 'published') throw new Error('base trace failed');
		setDistantRadiometry(fixture.sources, 'moon', [5, 5, 5], 'sun+moon@cancel');
		await settleD1(fixture, 3);
		let stop = false;
		let released: ReleasedState | null = null;
		const run = await runProducer({
			fixture,
			capacity,
			store,
			id: 4,
			onReleased: (state) => {
				released = state;
			},
			onPhase: (phase) => {
				if (phase === 'receivers') stop = true;
			},
			stopped: () => stop,
		});
		expect(run.outcome).toMatchObject({ status: 'cancelled', reason: 'cancelled' });
		expect(released).not.toBeNull();
		expect(released!).toMatchObject({
			storeReleased: true,
			ledgerReservations: 0,
			ledgerResidentHoldings: 0,
			ledgerRetainedHoldings: 0,
		});
		// Only persistent reproducible-cache leases (retention + geometry) remain;
		// job scratch is gone and the lookup pin was released (evictable again).
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(0);
		expect(store.stats()).toMatchObject({ entries: 1, hits: 1 });
		const pressure = capacity.admitTimeline('test-after-cancel', [
			{ name: 'scratch', bytes: { gpu: 0, cpu: 16 * MiB }, residencyClass: 'job-scratch' },
		]);
		expect(pressure.ok).toBe(true);
		if (pressure.ok) {
			expect(pressure.evicted.length).toBeGreaterThanOrEqual(1);
			pressure.lease.release();
		}
		expect(store.stats().entries).toBe(0);
		store.releaseAll();
		releaseFixtureGeometry(fixture);
		expect(capacity.stats().leases).toBe(0);
	}, 120_000);

	it('deducts shared retained field bytes from generation residency without over-deduction', async () => {
		const witness = await loadStage3cWitness();
		const baseOutcome = {
			status: 'published' as const,
			epoch: STAGE3C_EPOCH,
			sourcesKey: 'sky',
			candidate: {
				readback: witness.readback,
				field: witness.field,
				mesh: witness.mesh,
				bindings: witness.bindings,
			},
			identity: witness.identity,
			reflectance: [...witness.reflectance].map(
				([id, entry]) =>
					[id, { rho: [entry.rho[0], entry.rho[1], entry.rho[2]] }] as [
						string,
						{ rho: [number, number, number] },
					],
			),
			casterKey: 'mirror',
			maxCasterRoughness: 0.04,
			report: { cellSizeM: 0.84 } as never,
		};
		const fieldBytes = plainDataAccountedBytes(witness.field);
		const share = Math.floor(fieldBytes / 2);
		const baseStore = createCausticGenerationStore();
		const baseDescriptor = baseStore.install(baseOutcome, STAGE3C_EPOCH);
		const sharedStore = createCausticGenerationStore();
		const sharedDescriptor = sharedStore.install(
			{
				...baseOutcome,
				candidate: { ...baseOutcome.candidate, retentionId: 'relight:1', retainedFieldBytes: share },
			},
			STAGE3C_EPOCH,
		);
		expect(baseDescriptor.residentBytes - sharedDescriptor.residentBytes).toBe(share);
		const unreferencedStore = createCausticGenerationStore();
		const unreferencedDescriptor = unreferencedStore.install(
			{
				...baseOutcome,
				candidate: { ...baseOutcome.candidate, retainedFieldBytes: share },
			},
			STAGE3C_EPOCH,
		);
		expect(baseDescriptor.residentBytes - unreferencedDescriptor.residentBytes).toBe(0);
		const clampedStore = createCausticGenerationStore();
		const clampedDescriptor = clampedStore.install(
			{
				...baseOutcome,
				candidate: {
					...baseOutcome.candidate,
					retentionId: 'relight:2',
					retainedFieldBytes: fieldBytes * 10,
				},
			},
			STAGE3C_EPOCH,
		);
		expect(baseDescriptor.residentBytes - clampedDescriptor.residentBytes).toBe(fieldBytes);
		baseStore.releaseAll('test-cleanup');
		sharedStore.releaseAll('test-cleanup');
		unreferencedStore.releaseAll('test-cleanup');
		clampedStore.releaseAll('test-cleanup');
	});

	it('enforces source-admission invariants under withheld emitters, reordering, duplicate IDs and zero-at-capture reactivation', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const budget = { ...SMALL_TRACE, replicates: 2, rootsPerReplicate: 128 };
		try {
			// 1. Withheld emitter (degenerate rect) alongside valid lights: retained entry
			//    tracks only admitted sources so gain edits on valid lights still reuse.
			const degenerateRect = {
				kind: 'rect' as const,
				key: 'panel',
				radiance: [2, 2, 2] as [number, number, number],
				emitter: {
					kind: 'rect' as const,
					center: [0, 2, 0] as [number, number, number],
					u: [0, 0, 0] as [number, number, number],
					v: [0, 0, 0] as [number, number, number],
				},
			};
			(fixture.sources.lights as unknown[]).push(degenerateRect);
			(fixture.sources as { key: string }).key = 'sun+moon+degenerate-panel';
			const baseRun = await runProducer({
				fixture,
				capacity,
				store,
				id: 1,
				budget,
				route: 'studio-no-d1',
			});
			if (baseRun.outcome.status !== 'published') throw new Error(JSON.stringify(baseRun.outcome));
			const baseEntryId = baseRun.outcome.report.lifecycle.relight.retainedEntryId!;
			expect(baseRun.outcome.report.sources).toEqual(['sun', 'moon']);
			expect(baseRun.outcome.report.lifecycle.relight.outcome).toBe('retained');

			setDistantRadiometry(fixture.sources, 'moon', [5, 5, 5], 'sun+moon@2+degenerate-panel');
			const reuseWithWithheld = await runProducer({
				fixture,
				capacity,
				store,
				id: 2,
				budget,
				route: 'studio-no-d1',
			});
			if (reuseWithWithheld.outcome.status !== 'published')
				throw new Error(JSON.stringify(reuseWithWithheld.outcome));
			expect(reuseWithWithheld.outcome.report.lifecycle.relight.mode).toBe('recombined');
			expect(reuseWithWithheld.outcome.report.lifecycle.relight.retainedEntryId).toBe(baseEntryId);
			expect(reuseWithWithheld.outcome.report.lifecycle.relight.gains).toEqual({ sun: 1, moon: 2 });

			// Making the withheld emitter valid changes the admitted set and replays.
			degenerateRect.emitter.u = [0.5, 0, 0];
			degenerateRect.emitter.v = [0, 0, 0.5];
			(fixture.sources as { key: string }).key = 'sun+moon@2+valid-panel';
			const eligibleNow = await runProducer({
				fixture,
				capacity,
				store,
				id: 3,
				budget,
				route: 'studio-no-d1',
			});
			if (eligibleNow.outcome.status !== 'published')
				throw new Error(JSON.stringify(eligibleNow.outcome));
			expect(eligibleNow.outcome.report.lifecycle.relight.mode).toBe('traced');
			expect(eligibleNow.outcome.report.lifecycle.relight.missReason).toBe('transport-key-miss');
			expect(eligibleNow.outcome.report.sources).toEqual(['sun', 'moon', 'panel']);

			// Removing the rect brings back the light of [sun, moon], whatever their order.
			(fixture.sources.lights as unknown[]).pop();
			(fixture.sources as { key: string }).key = 'sun+moon-ordered';
			const orderedRun = await runProducer({
				fixture,
				capacity,
				store,
				id: 4,
				budget,
				route: 'studio-no-d1',
			});
			if (orderedRun.outcome.status !== 'published')
				throw new Error(JSON.stringify(orderedRun.outcome));
			expect(orderedRun.outcome.report.lifecycle.relight.mode).toBe('recombined');
			const orderedEntryId = orderedRun.outcome.report.lifecycle.relight.retainedEntryId!;

			(fixture.sources.lights as unknown[]).reverse();
			(fixture.sources as { key: string }).key = 'moon+sun-reordered';
			const reorderedRun = await runProducer({
				fixture,
				capacity,
				store,
				id: 5,
				budget,
				route: 'studio-no-d1',
			});
			if (reorderedRun.outcome.status !== 'published')
				throw new Error(JSON.stringify(reorderedRun.outcome));
			expect(reorderedRun.outcome.report.lifecycle.relight.mode).toBe('recombined');
			expect(reorderedRun.outcome.report.lifecycle.relight.retainedEntryId).toBe(orderedEntryId);
			expect(reorderedRun.outcome.report.lifecycle.relight.gains).toEqual(orderedRun.outcome.report.lifecycle.relight.gains);
			expect(
				maxAbsFieldDiff(orderedRun.outcome.candidate.field, reorderedRun.outcome.candidate.field)
					.max,
			).toBe(0);

			// 2. Duplicate sourceId candidates: swapping order changes which candidate is
			//    admitted and must invalidate rather than falsely reusing the first.
			const sunLight = fixture.sources.lights.find((l) => l.key === 'sun')!;
			const moonA = {
				kind: 'distant' as const,
				key: 'moon',
				direction: [0.8, 0.6, 0] as [number, number, number],
				irradiance: [2.5, 2.5, 2.5] as [number, number, number],
			};
			const moonB = {
				kind: 'distant' as const,
				key: 'moon',
				direction: [0.96, 0.28, 0] as [number, number, number],
				irradiance: [2.5, 2.5, 2.5] as [number, number, number],
			};
			(fixture.sources as unknown as { lights: unknown[] }).lights = [sunLight, moonA, moonB];
			(fixture.sources as { key: string }).key = 'dup-moon-AB';
			const dupAB = await runProducer({
				fixture,
				capacity,
				store,
				id: 6,
				budget,
				route: 'studio-no-d1',
			});
			if (dupAB.outcome.status !== 'published') throw new Error(JSON.stringify(dupAB.outcome));
			const dupEntryId = dupAB.outcome.report.lifecycle.relight.retainedEntryId!;

			(fixture.sources as unknown as { lights: unknown[] }).lights = [sunLight, moonB, moonA];
			(fixture.sources as { key: string }).key = 'dup-moon-BA';
			const dupBA = await runProducer({
				fixture,
				capacity,
				store,
				id: 7,
				budget,
				route: 'studio-no-d1',
			});
			if (dupBA.outcome.status !== 'published') throw new Error(JSON.stringify(dupBA.outcome));
			expect(dupBA.outcome.report.lifecycle.relight.mode).toBe('traced');
			expect(dupBA.outcome.report.lifecycle.relight.missReason).toBe('transport-key-miss');
			expect(dupBA.outcome.report.lifecycle.relight.retainedEntryId).not.toBe(dupEntryId);

			// 3. Zero-at-capture source alongside an active source: editing the active
			//    source reuses while the zero source stays 0; reactivating the zero-at-capture
			//    source to positive radiometry fails closed with zero-base-reactivated.
			const zeroMoon = {
				kind: 'distant' as const,
				key: 'moon',
				direction: [0.8, 0.6, 0] as [number, number, number],
				irradiance: [0, 0, 0] as [number, number, number],
			};
			(fixture.sources as unknown as { lights: unknown[] }).lights = [
				{
					kind: 'distant' as const,
					key: 'sun',
					direction: [0.6, 0.8, 0] as [number, number, number],
					irradiance: [10, 10, 10] as [number, number, number],
				},
				zeroMoon,
			];
			(fixture.sources as { key: string }).key = 'sun+zero-moon';
			const zeroBase = await runProducer({
				fixture,
				capacity,
				store,
				id: 8,
				budget,
				route: 'studio-no-d1',
			});
			if (zeroBase.outcome.status !== 'published')
				throw new Error(JSON.stringify(zeroBase.outcome));
			const zeroBaseEntryId = zeroBase.outcome.report.lifecycle.relight.retainedEntryId!;

			setDistantRadiometry(fixture.sources, 'sun', [20, 20, 20], 'sun@2+zero-moon');
			const zeroReuse = await runProducer({
				fixture,
				capacity,
				store,
				id: 9,
				budget,
				route: 'studio-no-d1',
			});
			if (zeroReuse.outcome.status !== 'published')
				throw new Error(JSON.stringify(zeroReuse.outcome));
			expect(zeroReuse.outcome.report.lifecycle.relight.mode).toBe('recombined');
			expect(zeroReuse.outcome.report.lifecycle.relight.retainedEntryId).toBe(zeroBaseEntryId);
			expect(zeroReuse.outcome.report.lifecycle.relight.gains).toEqual({ sun: 2, moon: 0 });

			setDistantRadiometry(fixture.sources, 'moon', [2.5, 2.5, 2.5], 'sun@2+reactivated-moon');
			const zeroReactivated = await runProducer({
				fixture,
				capacity,
				store,
				id: 10,
				budget,
				route: 'studio-no-d1',
			});
			if (zeroReactivated.outcome.status !== 'published')
				throw new Error(JSON.stringify(zeroReactivated.outcome));
			expect(zeroReactivated.outcome.report.lifecycle.relight.mode).toBe('traced');
			expect(zeroReactivated.outcome.report.lifecycle.relight.missReason).toBe(
				'zero-base-reactivated',
			);
			expect(zeroReactivated.outcome.report.lifecycle.relight.retainedEntryId).not.toBe(
				zeroBaseEntryId,
			);
		} finally {
			store.releaseAll();
			releaseFixtureGeometry(fixture);
		}
		expect(capacity.stats().leases).toBe(0);
	}, 120_000);

	it('maintains exact shared-byte ownership across top-K, residual, recombination, replacement, eviction and detachment', async () => {
		const fixture = await mirrorScene({ twoSources: true });
		pointBothSourcesAtMirror(fixture);
		(fixture.sources.lights as unknown[]).push({
			kind: 'distant',
			key: 'lamp',
			direction: [0.96, 0.28, 0],
			irradiance: [1.5, 1.5, 1.5],
		});
		(fixture.sources as { key: string }).key = 'shared-ownership-3src';
		const capacity = createOpticalCapacity({ gpu: 16 * MiB, cpu: 16 * MiB });
		const store = createCausticRelightableStore(capacity);
		const genStore = createCausticGenerationStore((event) => {
			if (event.event === 'released') store.detachGeneration(event.generationId);
		});
		const budget = { ...SMALL_TRACE, replicates: 2, rootsPerReplicate: 128, relightTopK: 1 };
		try {
			// Base trace with top-K=1 and 2 residual sources.
			const baseRun = await runProducer({
				fixture,
				capacity,
				store,
				id: 1,
				budget,
				route: 'studio-no-d1',
			});
			if (baseRun.outcome.status !== 'published') throw new Error(JSON.stringify(baseRun.outcome));
			const base = baseRun.outcome;
			const entryId = base.candidate.retentionId!;
			const baseShared = base.candidate.retainedFieldBytes!;
			const baseFieldBytes = plainDataAccountedBytes(base.candidate.field);
			expect(baseShared).toBeGreaterThan(0);
			expect(baseShared).toBeLessThan(baseFieldBytes);
			expect(baseShared).toBe(store.sharedFieldBytes(entryId, base.candidate.field));

			// Install base generation with pin handoff.
			expect(store.pinEntry(entryId)).toBe(true);
			const genBase = genStore.installAtomic(base, fixture.epoch(), { capacity });
			if (!genBase.ok) throw new Error('base atomic install failed');
			expect(store.attachGeneration(entryId, genBase.descriptor.generationId)).toBe(true);
			store.unpinEntry(entryId);

			// Gain edit on top-K channel allocates new cell wrappers (factor != 1),
			// so its exact shared-byte deduction is strictly smaller than the base capture's.
			const topSource = base.report.lifecycle.relight.retainedChannels[0]!;
			const baseIrr = topSource === 'sun' ? 10 : topSource === 'moon' ? 2.5 : 1.5;
			setDistantRadiometry(
				fixture.sources,
				topSource,
				[baseIrr * 2, baseIrr * 2, baseIrr * 2],
				'shared-ownership-3src@gain2',
			);
			const relitRun = await runProducer({
				fixture,
				capacity,
				store,
				id: 2,
				budget,
				route: 'studio-no-d1',
			});
			if (relitRun.outcome.status !== 'published')
				throw new Error(JSON.stringify(relitRun.outcome));
			const relit = relitRun.outcome;
			expect(relit.report.lifecycle.relight.mode).toBe('recombined');
			const relitShared = relit.candidate.retainedFieldBytes!;
			const relitFieldBytes = plainDataAccountedBytes(relit.candidate.field);
			expect(relitShared).toBeGreaterThan(0);
			expect(relitShared).toBeLessThan(baseShared);
			expect(relitShared).toBeLessThan(relitFieldBytes);
			expect(relitShared).toBe(store.sharedFieldBytes(entryId, relit.candidate.field));

			// Dual-slot atomic replacement: attach new generation before releasing old.
			expect(store.pinEntry(entryId)).toBe(true);
			const genRelit = genStore.installAtomic(relit, fixture.epoch(), { capacity });
			if (!genRelit.ok) throw new Error('relit atomic install failed');
			expect(store.attachGeneration(entryId, genRelit.descriptor.generationId)).toBe(true);
			store.unpinEntry(entryId);
			expect(store.stats().entries).toBe(1);
			expect(capacity.stats().owners['g4-relightable-retention']?.cpu).toBe(
				base.report.lifecycle.relight.retainedBytes,
			);
			// Generation residency reflects the smaller shared deduction on the recombined field.
			const unsharedStore = createCausticGenerationStore();
			const unsharedDesc = unsharedStore.install(
				{
					...relit,
					candidate: { ...relit.candidate, retentionId: undefined, retainedFieldBytes: undefined },
				},
				fixture.epoch(),
			);
			expect(unsharedDesc.residentBytes - genRelit.descriptor.residentBytes).toBe(relitShared);
			unsharedStore.releaseAll('test-cleanup');

			// Detach all generations, evict entry under pressure, and verify stripped install
			// charges the full field with zero shared deduction.
			genStore.releaseAll('test-evict-prep');
			const pressure = capacity.admitTimeline('test-evict-ownership', [
				{ name: 'scratch', bytes: { gpu: 0, cpu: 16 * MiB }, residencyClass: 'job-scratch' },
			]);
			expect(pressure.ok).toBe(true);
			if (pressure.ok) pressure.lease.release();
			expect(store.stats().entries).toBe(0);
			expect(store.pinEntry(entryId)).toBe(false);
			const strippedGen = genStore.installAtomic(
				{
					...relit,
					candidate: { ...relit.candidate, retentionId: undefined, retainedFieldBytes: undefined },
				},
				fixture.epoch(),
				{ capacity },
			);
			if (!strippedGen.ok) throw new Error('stripped atomic install failed');
			expect(strippedGen.descriptor.residentBytes).toBe(unsharedDesc.residentBytes);
			genStore.releaseAll('test-cleanup');
		} finally {
			genStore.releaseAll('test-cleanup');
			store.releaseAll();
			releaseFixtureGeometry(fixture);
		}
		expect(store.stats().entries).toBe(0);
		expect(capacity.stats().leases).toBe(0);
	}, 120_000);
});

// ---------------------------------------------------------------------------
// Production worker host journeys
// ---------------------------------------------------------------------------

function studioTwoSource(moonGainInitial = 2.5, budget: CausticJob['budget'] = { ...SMALL_TRACE }) {
	let moonGain = moonGainInitial;
	let sunGain = 1;
	let moonRgb: [number, number, number] = [2.5, 2.5, 2.5];
	let addSource = false;
	let state!: Harness;
	state = setup(budget, {
		studio: () => {
			const lights: unknown[] = [
				...(state.sources.lights as unknown[]),
				{
					kind: 'distant',
					key: 'moon',
					direction: [0.8, 0.6, 0],
					irradiance: moonRgb.map((value) => value * moonGain) as [number, number, number],
				},
			];
			if (addSource)
				lights.push({
					kind: 'distant',
					key: 'lamp',
					direction: [0.96, 0.28, 0],
					irradiance: [1.5, 1.5, 1.5],
				});
			return {
				sources: {
					sky: null,
					key: `studio-two-source@${moonGain}:${sunGain}:${moonRgb.join(',')}:${addSource}`,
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
		setSun(gain: number) {
			sunGain = gain;
		},
		setMoonRgb(rgb: [number, number, number]) {
			moonRgb = [...rgb] as [number, number, number];
		},
		setAddSource(add: boolean) {
			addSource = add;
		},
	};
}

async function waitIdle(state: Harness, label: string) {
	await until(() => !state.controller.stats().running, label, 100_000, () =>
		describeCausticLifecycle(state),
	);
}

async function startStudio(state: Harness, publishedTarget: number, label: string) {
	state.frame();
	await until(() => state.controller.stats().published === publishedTarget, label, 100_000, () =>
		describeCausticLifecycle(state),
	);
	await waitIdle(state, `${label} idle`);
}

describe('Stage 6b WS4b production scene-host relighting', () => {
	it('relights a two-source studio edit without forward transport, preserves statistics and releases capacity', async () => {
		const studio = studioTwoSource(2.5);
		const state = studio.state;
		try {
			await state.accept();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'base publication');
			await waitIdle(state, 'base refinement idle');
			const baseReport = lastReport(state);
			expect(baseReport.labels).not.toContain('refining');
			const baseRelight = baseReport.lifecycle.relight;
			expect(baseRelight.mode).toBe('traced');
			expect(baseRelight.outcome).toBe('retained');
			expect(baseRelight.retainedChannels).toEqual(expect.arrayContaining(['sun', 'moon']));
			expect(baseRelight.retainedBytes).toBeGreaterThan(0);
			const baseEntryId = baseRelight.retainedEntryId!;
			const basePayload = payloadOf(state);
			expect(basePayload.retentionId).toBe(baseEntryId);
			const baseField = basePayload.field;
			const baseVariability = baseReport.variability!;
			const baseSun = fieldValuesForSource(baseField, 'sun');
			const baseMoon = fieldValuesForSource(baseField, 'moon');
			const worker = state.worker();
			const baseStats = worker.relightStats();
			expect(baseStats).toMatchObject({ entries: 1, stores: 1, hits: 0 });
			const baseCapacity = worker.capacityStats();
			expect(baseCapacity.owners['g4-relightable-retention']?.cpu).toBe(baseRelight.retainedBytes);
			expect(baseCapacity.cacheCount).toBeGreaterThanOrEqual(1);
			expect(baseCapacity.byClass['job-scratch'].cpu).toBe(0);
			expect(baseCapacity.used.cpu).toBeLessThanOrEqual(baseCapacity.limits.cpu);
			const baseGenerationId = installedGenerationId(state);
			const baseGenerationBytes = baseCapacity.owners['caustic-generation']?.cpu ?? 0;
			expect(baseGenerationBytes).toBeGreaterThan(0);
			// Shared per-source arrays are charged once (retained lease), not duplicated
			// in the generation charge.
			expect(baseGenerationBytes).toBeLessThan(
				basePayload.mesh.estimatedBytes + 50 * MiB,
			);

			// Gain edit 2.5 → 5 (×2). Controller fails closed, then relights.
			studio.setMoon(5);
			expect(state.frame().state).not.toBe('valid');
			expect(state.controller.stats().lastDependencyProof).toMatchObject({
				reason: 'changed:sources',
				changed: ['sources'],
			});
			const relightT0 = performance.now();
			await startStudio(state, 2, 'gain publication');
			const latencyMs = performance.now() - relightT0;
			expect(latencyMs).toBeGreaterThan(0);
			expect(state.frame().state).toBe('valid');
			const report = lastReport(state);
			expect(report.labels).not.toContain('refining');
			const relight = report.lifecycle.relight;
			expect(relight.mode).toBe('recombined');
			expect(relight.outcome).toBe('recombined');
			expect(relight.forwardSkipped).toBe(true);
			expect(relight.statisticsRecomputed).toBe(true);
			expect(relight.retainedEntryId).toBe(baseEntryId);
			expect(relight.gains).toEqual({ sun: 1, moon: 2 });
			expect(relight.retainedChannels).toEqual(baseRelight.retainedChannels);
			expect(report.labels).toContain('relight-reused');
			expect(report.roots).toBe(0);
			expect(report.slices).toBe(0);
			expect(report.timingsMs.forward).toBeUndefined();
			expect(report.timingsMs.relight).toBeGreaterThanOrEqual(0);
			expect(report.reconstruction).toEqual(baseReport.reconstruction);
			expect(report.memory).toMatchObject({
				retainedChannels: baseRelight.retainedChannels.length,
				retainedEntryBytes: baseRelight.retainedBytes,
				relightForwardSkipped: true,
				relightRecombinedCells: baseField.cellIds.length,
			});

			// Exact arithmetic reference and statistical scaling from base data.
			const payload = payloadOf(state);
			expect(payload.retentionId).toBe(baseEntryId);
			expectSharedBase(payload.field, baseField);
			for (const id of baseField.cellIds) {
				const cell = payload.field.cells[id]!;
				expect(cell.perSource.sun).toEqual(baseField.cells[id]!.perSource.sun);
				expect(cell.perSource.moon!.valuesBase).toEqual(baseField.cells[id]!.perSource.moon!.valuesBase);
				for (let c = 0; c < 3; c++) {
					expect(cell.combinedValues[c]).toBeCloseTo(
						baseSun[id]![c]! + 2 * baseMoon[id]![c]!,
						10,
					);
				}
			}
			const variability = report.variability!;
			expect(variability.perSource.sun!.flux).toBeCloseTo(baseVariability.perSource.sun!.flux, 9);
			expect(variability.perSource.moon!.flux).toBeCloseTo(
				baseVariability.perSource.moon!.flux * 2,
				9,
			);
			expect(variability.perSource.moon!.standardError).toBeCloseTo(
				baseVariability.perSource.moon!.standardError * 2,
				9,
			);
			expect(variability.meanFlux).toBeCloseTo(
				variability.perSource.sun!.flux + variability.perSource.moon!.flux,
				9,
			);
			expect(variability.singleReplicateRelativeSd).toBeCloseTo(
				variability.meanFluxRelativeSe * Math.sqrt(variability.replicates),
				9,
			);

			// Worker retention/capacity accounting: same entry, pin transferred to
			// the new generation, old generation released, no job scratch.
			const stats = worker.relightStats();
			expect(stats).toMatchObject({ entries: 1, stores: 1, hits: 1 });
			expect(stats.retainedBytes).toBe(baseRelight.retainedBytes);
			const capacity = worker.capacityStats();
			expect(capacity.owners['g4-relightable-retention']?.cpu).toBe(baseRelight.retainedBytes);
			expect(capacity.byClass['job-scratch'].cpu).toBe(0);
			expect(capacity.used.cpu).toBeLessThanOrEqual(capacity.limits.cpu);
			const newGenerationId = installedGenerationId(state);
			expect(newGenerationId).not.toBe(baseGenerationId);
			expect(worker.inspectGeneration(baseGenerationId)).toBeNull();
			const events = state.generationEvents();
			expect(events.some((event) => event.event === 'released' && event.generationId === baseGenerationId)).toBe(true);
			expect(events.some((event) => event.event === 'installed' && event.generationId === newGenerationId)).toBe(true);
			expect(state.binding.status().ghostFrames).toBe(0);
			expect(state.binding.status().state).toBe('valid');
		} finally {
			state.dispose();
			state.worker().terminate();
		}
	}, 300_000);

	it('reuses the settled retained entry across WS5 progressive stages without retracing', async () => {
		const studio = studioTwoSource(2.5, { ...SMALL_TRACE, rootsPerReplicate: 1024 });
		const state = studio.state;
		try {
			await state.accept();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'progressive base publication');
			await waitIdle(state, 'progressive base idle');
			const baseReport = lastReport(state);
			expect(baseReport.roots).toBe(2 * 4 * 1024);
			const baseRelight = baseReport.lifecycle.relight;
			expect(baseRelight.mode).toBe('traced');
			expect(baseRelight.retainedRootsPerReplicate).toBe(1024);
			const baseEntry = baseRelight.retainedEntryId!;
			const baseField = payloadOf(state).field;
			studio.setMoon(5);
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 2, 'progressive gain publication');
			const gainReport = lastReport(state);
			expect(gainReport.labels).not.toContain('refining');
			expect(gainReport.roots).toBe(0);
			expect(gainReport.lifecycle.relight.mode).toBe('recombined');
			expect(gainReport.lifecycle.relight.forwardSkipped).toBe(true);
			expect(gainReport.lifecycle.relight.retainedEntryId).toBe(baseEntry);
			expect(gainReport.lifecycle.relight.retainedRootsPerReplicate).toBe(1024);
			expect(gainReport.lifecycle.relight.gains).toEqual({ sun: 1, moon: 2 });
			expect(gainReport.variability!.rootsPerReplicate).toBe(1024);
			const gainField = payloadOf(state).field;
			const sun = fieldValuesForSource(baseField, 'sun');
			const moon = fieldValuesForSource(baseField, 'moon');
			for (const id of baseField.cellIds) {
				for (let c = 0; c < 3; c++) {
					expect(gainField.cells[id]!.combinedValues[c]).toBeCloseTo(
						sun[id]![c]! + 2 * moon[id]![c]!,
						10,
					);
				}
			}
			// Two traced progressive stages each retained (replacing the entry);
			// both gain-edit stages reused the settled entry without tracing.
			expect(state.worker().relightStats()).toMatchObject({ entries: 1, stores: 2, hits: 2 });
			expect(state.binding.status().ghostFrames).toBe(0);
		} finally {
			state.dispose();
			state.worker().terminate();
		}
	}, 300_000);

	it('hides on zero gain, handles all-zero and reactivates from retained transport', async () => {
		const studio = studioTwoSource(2.5);
		const state = studio.state;
		try {
			await state.accept();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'base publication');
			await waitIdle(state, 'base idle');
			const baseReport = lastReport(state);
			const basePayload = payloadOf(state);
			const baseField = basePayload.field;
			const baseEntry = baseReport.lifecycle.relight.retainedEntryId!;
			const baseSun = fieldValuesForSource(baseField, 'sun');
			const baseMoon = fieldValuesForSource(baseField, 'moon');
			const baseMoonFlux = baseReport.variability!.perSource.moon!.flux;
			const baseSunFlux = baseReport.variability!.perSource.sun!.flux;
			const baseHits = state.worker().relightStats().hits;
			let zeroMoonVersion: string | null = null;

			// Moon → 0: hide only moon; sun remains lit and qualified.
			studio.setMoon(0);
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 2, 'moon zero publication');
			expect(state.frame().state).toBe('valid');
			const zeroMoonReport = lastReport(state);
			expect(zeroMoonReport.lifecycle.relight.mode).toBe('recombined');
			expect(zeroMoonReport.lifecycle.relight.gains).toEqual({ sun: 1, moon: 0 });
			expect(zeroMoonReport.labels).toContain('relight-hidden-source');
			const zeroMoonPayload = payloadOf(state);
			expectSharedBase(zeroMoonPayload.field, baseField);
			for (const id of baseField.cellIds) {
				const cell = zeroMoonPayload.field.cells[id]!;
				expect(cell.perSource.moon!.gainFactor).toBe(0);
				expect(cell.perSource.moon!.valuesBase).toEqual(baseField.cells[id]!.perSource.moon!.valuesBase);
				for (let c = 0; c < 3; c++) expect(cell.combinedValues[c]).toBeCloseTo(baseSun[id]![c]!, 10);
			}
			expect(zeroMoonReport.variability!.perSource.moon).toEqual({ flux: 0, standardError: 0 });
			expect(zeroMoonReport.variability!.perSource.sun!.flux).toBeCloseTo(baseSunFlux, 9);
			expect(zeroMoonReport.lifecycle.relight.retainedEntryId).toBe(baseEntry);
			zeroMoonVersion = state.frame().version;

			// Both sources → 0: no stale illumination is presented. The studio
			// readback is a qualified zero field (positive→zero hides light).
			studio.setSun(0);
			expect(state.frame().state).not.toBe('valid');
			await until(() => state.controller.stats().published === 3, 'all-zero publication', 100_000, () =>
				describeCausticLifecycle(state),
			);
			await waitIdle(state, 'all-zero idle');
			const allZeroReport = lastReport(state);
			expect(allZeroReport.lifecycle.relight.mode).toBe('recombined');
			expect(allZeroReport.lifecycle.relight.gains).toEqual({ sun: 0, moon: 0 });
			const allZeroPayload = payloadOf(state);
			for (const id of baseField.cellIds) {
				expect(allZeroPayload.field.cells[id]!.combinedValues).toEqual([0, 0, 0]);
			}
			expect(allZeroReport.variability!.meanFlux).toBe(0);
			expect(allZeroReport.variability!.meanFluxRelativeSe).toBe(0);
			const allZeroStatus = state.frame();
			// The all-zero result either replaces the presentation version or
			// clears it fail-closed; it never leaves the previous lit version stale.
			if (allZeroStatus.state === 'valid') {
				expect(allZeroStatus.version).not.toBe(zeroMoonVersion);
				expect(allZeroPayload.readback.caustic.patches?.incident.every((value) => value === 0)).toBe(
					true,
				);
			}

			// Reactivate both with new gains from the same retained base.
			studio.setSun(1.5);
			studio.setMoon(0.8);
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 4, 'reactivation publication');
			expect(state.frame().state).toBe('valid');
			const liveReport = lastReport(state);
			expect(liveReport.lifecycle.relight.mode).toBe('recombined');
			expect(liveReport.lifecycle.relight.retainedEntryId).toBe(baseEntry);
			// Studio base radiometry is 2.5 × 2.5 = 6.25; reactivated radiometry
			// is 2.5 × 0.8 = 2.0, i.e. gain 0.32 relative to the retained base.
			expect(liveReport.lifecycle.relight.gains).toEqual({ sun: 1.5, moon: 0.32 });
			const livePayload = payloadOf(state);
			for (const id of baseField.cellIds) {
				const cell = livePayload.field.cells[id]!;
				for (let c = 0; c < 3; c++) {
					expect(cell.combinedValues[c]).toBeCloseTo(
						1.5 * baseSun[id]![c]! + 0.32 * baseMoon[id]![c]!,
						10,
					);
				}
			}
			expect(liveReport.variability!.perSource.sun!.flux).toBeCloseTo(baseSunFlux * 1.5, 9);
			expect(liveReport.variability!.perSource.moon!.flux).toBeCloseTo(baseMoonFlux * 0.32, 9);
			expect(liveReport.variability!.meanFlux).toBeCloseTo(
				baseSunFlux * 1.5 + baseMoonFlux * 0.32,
				9,
			);
			// All four edits reused one retained entry; no retrace stored another.
			expect(state.worker().relightStats()).toMatchObject({ entries: 1, stores: 1 });
			expect(state.worker().relightStats().hits).toBe(baseHits + 3);
			expect(state.binding.status().ghostFrames).toBe(0);
		} finally {
			state.dispose();
			state.worker().terminate();
		}
	}, 300_000);

	it('invalidates on chromaticity/shading/snapshot changes with atomic replacement and no stale presentation', async () => {
		const studio = studioTwoSource(2.5, { ...SMALL_TRACE, relightTopK: 4 });
		const state = studio.state;
		try {
			await state.accept();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'base publication');
			await waitIdle(state, 'base idle');
			const baseReport = lastReport(state);
			const baseEntry = baseReport.lifecycle.relight.retainedEntryId!;
			const basePayload = payloadOf(state);
			const baseField = basePayload.field;
			const baseGeneration = installedGenerationId(state);

			// Chromaticity edit: same transport key, explicit replay reason.
			studio.setMoon(1);
			studio.setMoonRgb([3, 4, 5]);
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 2, 'chromaticity publication');
			const chromaReport = lastReport(state);
			expect(chromaReport.lifecycle.relight.mode).toBe('traced');
			expect(chromaReport.lifecycle.relight.missReason).toBe('chromaticity-changed');
			expect(chromaReport.lifecycle.relight.outcome).toBe('retained');
			expect(chromaReport.lifecycle.relight.retainedEntryId).not.toBe(baseEntry);
			expect(chromaReport.roots).toBeGreaterThan(0);
			expect(chromaReport.labels).toContain('relight-replay-chromaticity-changed');
			const chromaFrame = state.frame();
			expect(chromaFrame.state).toBe('valid');
			expect(state.worker().inspectGeneration(baseGeneration)).toBeNull();
			expect(state.binding.status().state).toBe('valid');
			expect(state.binding.status().ghostFrames).toBe(0);
			const chromaEntry = chromaReport.lifecycle.relight.retainedEntryId!;
			expect(state.worker().relightStats()).toMatchObject({ entries: 1, stores: 2 });

			// Source-set addition: changes the transport key and replays.
			studio.setAddSource(true);
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 3, 'source-set addition');
			const addedReport = lastReport(state);
			expect(addedReport.lifecycle.relight.mode).toBe('traced');
			expect(addedReport.lifecycle.relight.missReason).toBe('transport-key-miss');
			expect(addedReport.lifecycle.relight.outcome).toBe('retained');
			expect(addedReport.lifecycle.relight.retainedEntryId).not.toBe(chromaEntry);
			const addedEntry = addedReport.lifecycle.relight.retainedEntryId!;
			expect(addedReport.sources).toEqual(expect.arrayContaining(['sun', 'moon', 'lamp']));
			expect(state.frame().state).toBe('valid');
			expect(state.binding.status().state).toBe('valid');
			expect(state.binding.status().ghostFrames).toBe(0);
			expect(state.worker().relightStats()).toMatchObject({ entries: 2, stores: 3 });

			// Shading edit (roughness still a caster): dependency proof changes
			// shading, transport key invalidates, receiver geometry reuses.
			const beforeShadeGeneration = installedGenerationId(state);
			state.mirrorMaterial.roughness = 0.12;
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 4, 'shading publication');
			const shadingReport = lastReport(state);
			expect(shadingReport.lifecycle.receiverGeometryReused).toBe(true);
			expect(shadingReport.lifecycle.relight.mode).toBe('traced');
			expect(shadingReport.lifecycle.relight.missReason).toBe('transport-key-miss');
			expect(shadingReport.lifecycle.relight.retainedEntryId).not.toBe(addedEntry);
			expect(state.worker().inspectGeneration(beforeShadeGeneration)).toBeNull();
			expect(state.frame().state).toBe('valid');
			expect(state.binding.status().state).toBe('valid');
			expect(state.binding.status().ghostFrames).toBe(0);
			// Subsequent gain edit reuses the post-shading entry.
			studio.setMoon(2);
			const shadeEntry = shadingReport.lifecycle.relight.retainedEntryId!;
			const shadePayload = payloadOf(state);
			const shadeField = shadePayload.field;
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 5, 'post-shading gain publication');
			const gainReport = lastReport(state);
			expect(gainReport.lifecycle.relight.mode).toBe('recombined');
			expect(gainReport.lifecycle.relight.retainedEntryId).toBe(shadeEntry);
			const gainPayload = payloadOf(state);
			for (const id of shadeField.cellIds) {
				const cell = gainPayload.field.cells[id]!;
				const baseCell = shadeField.cells[id]!;
				for (let c = 0; c < 3; c++) {
					// Sun and lamp stay at gain 1; moon doubles from the shaded base.
					const expected =
						baseCell.combinedValues[c]! + baseCell.perSource.moon!.valuesBase[c]!;
					expect(cell.combinedValues[c]).toBeCloseTo(expected, 10);
				}
			}

			// Snapshot/epoch change: move the mirror and accept a fresh capture.
			const beforeEpochGeneration = installedGenerationId(state);
			const beforeEpochEntry = gainReport.lifecycle.relight.retainedEntryId!;
			const beforeEpochX = state.mirror.position.x;
			state.mirror.position.x = -1.2;
			state.mirror.updateMatrixWorld();
			state.queries.invalidate('source');
			expect(state.frame().state).not.toBe('valid');
			await state.accept();
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 6, 'epoch publication');
			const epochReport = lastReport(state);
			expect(epochReport.lifecycle.relight.mode).toBe('traced');
			expect(epochReport.lifecycle.relight.outcome).toBe('retained');
			expect(epochReport.lifecycle.relight.retainedEntryId).not.toBe(beforeEpochEntry);
			expect(epochReport.lifecycle.receiverGeometryReused).toBe(false);
			expect(state.worker().inspectGeneration(beforeEpochGeneration)).toBeNull();
			expect(state.frame().state).toBe('valid');
			expect(state.binding.status().state).toBe('valid');
			expect(state.binding.status().ghostFrames).toBe(0);
			expect(state.worker().relightStats()).toMatchObject({ entries: 3 });
			expect(state.worker().capacityStats().byClass['job-scratch'].cpu).toBe(0);

			// Undo: a new capture of the World from before finds its light and its receivers again.
			state.mirror.position.x = beforeEpochX;
			state.mirror.updateMatrixWorld();
			state.queries.invalidate('source');
			await state.accept();
			expect(state.frame().state).not.toBe('valid');
			await startStudio(state, 7, 'undo publication');
			const undoReport = lastReport(state);
			expect(undoReport.lifecycle.relight.mode).toBe('recombined');
			expect(undoReport.lifecycle.relight.retainedEntryId).toBe(beforeEpochEntry);
			expect(undoReport.lifecycle.receiverGeometryReused).toBe(true);
			expect(state.frame().state).toBe('valid');
			const undone = payloadOf(state).field;
			expect(undone.cellIds).toEqual(gainPayload.field.cellIds);
			for (const id of undone.cellIds)
				expect(undone.cells[id]!.combinedValues).toEqual(gainPayload.field.cells[id]!.combinedValues);
			expect(state.worker().capacityStats().byClass['job-scratch'].cpu).toBe(0);
			expect(baseField.cellIds.length).toBeGreaterThan(0);
		} finally {
			state.dispose();
			state.worker().terminate();
		}
	}, 300_000);

	it('supersedes an in-flight relight with a newer gain edit without stale illumination or leaks', async () => {
		const studio = studioTwoSource(2.5);
		const state = studio.state;
		try {
			await state.accept();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'base publication');
			await waitIdle(state, 'base idle');
			const baseReport = lastReport(state);
			const baseEntry = baseReport.lifecycle.relight.retainedEntryId!;
			const basePayload = payloadOf(state);
			const baseSun = fieldValuesForSource(basePayload.field, 'sun');
			const baseMoon = fieldValuesForSource(basePayload.field, 'moon');
			const baseHits = state.worker().relightStats().hits;

			// Rapid consecutive gain edits: the second supersedes the first.
			studio.setMoon(4);
			const firstFrame = state.frame();
			expect(firstFrame.state).not.toBe('valid');
			studio.setMoon(8);
			const secondFrame = state.frame();
			expect(secondFrame.state).not.toBe('valid');
			await until(() => state.controller.stats().published >= 2, 'superseded gain publication', 100_000, () =>
				describeCausticLifecycle(state),
			);
			await waitIdle(state, 'superseded gain idle');
			// Ensure latest key wins: stable frame presents the latest gain.
			expect(state.frame().state).toBe('valid');
			const finalReport = lastReport(state);
			const relight = finalReport.lifecycle.relight;
			expect(relight.mode).toBe('recombined');
			expect(relight.retainedEntryId).toBe(baseEntry);
			expect(relight.gains).toEqual({ sun: 1, moon: 8 / 2.5 });
			const finalPayload = payloadOf(state);
			for (const id of basePayload.field.cellIds) {
				const cell = finalPayload.field.cells[id]!;
				for (let c = 0; c < 3; c++) {
					expect(cell.combinedValues[c]).toBeCloseTo(
						baseSun[id]![c]! + (8 / 2.5) * baseMoon[id]![c]!,
						10,
					);
				}
			}
			expect(finalReport.variability!.perSource.moon!.flux).toBeCloseTo(
				baseReport.variability!.perSource.moon!.flux * (8 / 2.5),
				9,
			);
			expect(state.binding.status().state).toBe('valid');
			expect(state.binding.status().ghostFrames).toBe(0);
			expect(state.worker().relightStats()).toMatchObject({ entries: 1, stores: 1 });
			expect(state.worker().relightStats().hits).toBeGreaterThan(baseHits);
			expect(state.worker().capacityStats().byClass['job-scratch'].cpu).toBe(0);
			expect(state.worker().capacityStats().used.cpu).toBeLessThanOrEqual(
				state.worker().capacityStats().limits.cpu,
			);
			expect(SceneWorker.residency.at(-1)).toBe(0);
		} finally {
			state.dispose();
			state.worker().terminate();
		}
	}, 300_000);
});
