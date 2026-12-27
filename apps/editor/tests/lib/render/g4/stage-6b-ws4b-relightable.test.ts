/**
 * Stage 6b WS4b · relightable retention and source recombination unit tests.
 *
 * Covers transport-key invalidation boundaries, gain classification (scalar,
 * zero, chromaticity, residual), exact signed linear recombination against
 * independent arithmetic, retained moment statistics scaling, shared-array
 * reference identity, WS5 capacity accounting/eviction/refusal/pinning and
 * cooperative cancellation.
 */
import { packedFieldOf } from '$lib/render/g4/packed-field';
import { describe, expect, it } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import type { Epoch, SurfaceShading } from '$lib/render/optics/types';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type {
	ReconstructedCellSource,
	ReconstructedReceiverCell,
	ReconstructedReceiverField,
	ReconstructionMethod,
} from '$lib/render/g4/receiver-reconstruction';
import {
	buildRelightTransportContext,
	classifyRetainedGains,
	createCausticRelightableStore,
	recombineRetainedField,
	relightSourceDescriptors,
	relightSourceDescriptorsFromAdmitted,
	variabilityFromRetainedStatistics,
	type RelightTransportContext,
	type RetainedSourceMoment,
} from '$lib/render/g4/relightable-store';
import { admitForwardSources, type ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import { plainDataAccountedBytes } from '$lib/render/g4/receiver-coverage';
import type { CausticReconstructionReport } from '$lib/render/g4/caustic-producer';

const MiB = 1024 * 1024;

const shading = (roughness = 0): SurfaceShading => ({
	rho: [0, 0, 0],
	f0: [0.9, 0.9, 0.9],
	roughness,
	metalness: 1,
	emission: [0, 0, 0],
	labels: [],
});

function sourcesOf(
	rads: Record<string, readonly [number, number, number]>,
	options: { readonly direction?: Record<string, readonly [number, number, number]> } = {},
): DiffuseSources {
	return {
		sky: null,
		key: Object.keys(rads).join('+'),
		lights: Object.entries(rads).map(([key, irradiance]) => ({
			kind: 'distant' as const,
			key,
			direction: [...(options.direction?.[key] ?? [0.7, 0.7, 0])] as [number, number, number],
			irradiance: [...irradiance] as [number, number, number],
		})),
	};
}

const EPOCH: Epoch = { project: 'p', source: 1, assets: 1, acceptance: 1 };

function contextOf(
	sources: DiffuseSources,
	options: {
		readonly topK?: number;
		readonly shadingMap?: ReadonlyMap<string, SurfaceShading>;
		readonly geometryKey?: string;
		readonly worldKey?: string;
		readonly route?: 'd1-coupled' | 'studio-no-d1';
		readonly fog?: unknown;
		readonly rootsPerReplicate?: number;
	} = {},
): RelightTransportContext {
	return buildRelightTransportContext({
		worldKey: options.worldKey ?? `${EPOCH.project}:${EPOCH.source}:${EPOCH.assets}:${EPOCH.acceptance}`,
		geometryKey: options.geometryKey ?? 'geom-1',
		route: options.route ?? 'd1-coupled',
		shading: options.shadingMap ?? new Map([['mirror', shading(0)]]),
		fog: options.fog,
		sky: sources.sky,
		replicates: 2,
		rootsPerReplicate: options.rootsPerReplicate ?? 128,
		maxBounces: 8,
		topK: options.topK ?? 4,
		sources,
	});
}

type CellValues = Record<string, Record<string, readonly [number, number, number]>>;

function makeField(
	sourceFlux: Record<string, readonly [number, number, number]>,
	cellsValues: CellValues,
	options: {
		readonly method?: ReconstructionMethod;
		readonly covariance?: Record<string, readonly (readonly number[])[]>;
		readonly zeroDensity?: boolean;
		readonly baseGain?: number;
		readonly gainFactor?: number;
	} = {},
) {
	const sourceIds = Object.keys(sourceFlux);
	const cellIds = Object.keys(cellsValues);
	const cells: Record<string, ReconstructedReceiverCell> = {};
	const leafPatchKeys: Record<string, string> = {};
	for (const cellId of cellIds) {
		const perSource: Record<string, ReconstructedCellSource> = {};
		const combined = [0, 0, 0];
		for (const sourceId of sourceIds) {
			const values = cellsValues[cellId]![sourceId]!;
			const density = values.map((value) => value * 0.05);
			perSource[sourceId] = {
				sourceId,
				valuesBase: values,
				densityBase: density,
				roots: 64,
				gainFactor: options.gainFactor ?? 1,
				bandwidthRadiusM: 0.25,
				supportAreaM2: Math.PI * 0.25 * 0.25,
				collapsedFraction: 0,
				inheritedCountFraction: 0,
			};
			for (let c = 0; c < 3; c++) combined[c] = combined[c]! + values[c]!;
		}
		cells[cellId] = {
			cellId,
			coveredAreaM2: 1,
			combinedValues: combined,
			perSource,
		};
		leafPatchKeys[cellId] = `patch-${cellId}`;
	}
	const sources: Record<string, ReconstructedReceiverField['sources'][string]> = {};
	for (const sourceId of sourceIds) {
		const totalFluxBase = sourceFlux[sourceId]!;
		sources[sourceId] = {
			baseGain: options.baseGain ?? 1,
			roots: 64,
			gainFactor: options.gainFactor ?? 1,
			totalFluxBase,
			totalFluxReconstructed: totalFluxBase.map((value) => value * (options.gainFactor ?? 1)),
			conservationRelativeError: [0.01, 0.01, 0.01],
			bandwidthRadiusMByCell: Object.fromEntries(cellIds.map((id) => [id, 0.25])),
		};
	}
	const effectiveMethodBySource: Record<string, string> = {};
	for (const sourceId of sourceIds) effectiveMethodBySource[sourceId] = options.method ?? 'neumann-diffusion';
	const field: ReconstructedReceiverField = {
		contract: 'g4-reconstructed-receiver-field/v1',
		status: 'measured',
		method: options.method ?? 'neumann-diffusion',
		effectiveMethodBySource,
		basisKey: 'basis-test',
		dimension: 3,
		channelSignedness: [true, true, true],
		channelUnits: ['rgb', 'rgb', 'rgb'],
		cellIds,
		cells,
		sources,
		collapsedHistoryFraction: 0,
		omittedMassBound: 0.001,
		diagnostics: {
			operatorFallbackSources: [],
			maxResidual: 0.001,
			minPhysicalValue: -1,
			negativePhysicalThreshold: 0,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: 0,
		},
	};
	const statistics: RetainedSourceMoment[] = sourceIds.map((sourceId) => ({
		sourceId,
		roots: 64,
		baseGain: 1,
		integratedFluxBase: sourceFlux[sourceId]!,
		integratedCovarianceBase: options.covariance?.[sourceId] ?? [
			[0.04, 0.01, -0.01],
			[0.01, 0.09, 0.02],
			[-0.01, 0.02, 0.16],
		],
		covarianceEstimator: 'independent-replicates',
		covarianceSamplingLaw: 'iid',
	}));
	const reconstruction: CausticReconstructionReport = {
		selected: 'ws6-neumann-1',
		recipe: 'ws6-neumann-1',
		reason: 'test-reconstruction',
		operatorKey: 'test-operator',
		bandwidthKey: 'test-bandwidth',
		steps: 4,
		minimumCumulativeRoots: 64,
		laneCount: sourceIds.length * 3,
		iterations: 0,
		maxRelativeResidualInf: 0,
		massDrift: 0,
	};
	return { field, statistics, reconstruction, leafPatchKeys };
}

function approx(values: readonly number[], digits = 12) {
	return values.map((value) => Number(value.toFixed(digits)));
}

describe('Stage 6b WS4b relightable retention store', () => {
	it('keys transport-only inputs and excludes proportional radiometry', () => {
		const base = contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }));
		const scaledRadiometry = contextOf(sourcesOf({ sun: [5, 5, 5], moon: [2, 2, 2] }));
		expect(scaledRadiometry.transportKey).toBe(base.transportKey);
		expect(scaledRadiometry.fingerprint).toBe(base.fingerprint);

		const reordered = contextOf(sourcesOf({ moon: [2, 2, 2], sun: [10, 10, 10] }));
		expect(reordered.transportKey).toBe(base.transportKey);

		expect(contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }), { topK: 2 }).transportKey).not.toBe(
			base.transportKey,
		);
		expect(contextOf(sourcesOf({ sun: [10, 10, 10] })).transportKey).not.toBe(base.transportKey);
		expect(
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }), {
				shadingMap: new Map([['mirror', shading(0.2)]]),
			}).transportKey,
		).not.toBe(base.transportKey);
		expect(
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }), { geometryKey: 'geom-2' }).transportKey,
		).not.toBe(base.transportKey);
		expect(
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }), { worldKey: 'epoch-2' }).transportKey,
		).not.toBe(base.transportKey);
		expect(
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }), { route: 'studio-no-d1' }).transportKey,
		).not.toBe(base.transportKey);
		expect(
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }), { fog: [{ density: 0.1 }] }).transportKey,
		).not.toBe(base.transportKey);
		// Roots are a minimum-quality request matched at acquire, not a key change.
		expect(
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }), { rootsPerReplicate: 256 }).transportKey,
		).toBe(base.transportKey);
		expect(
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] }, { direction: { moon: [0.8, 0.6, 0] } }))
				.transportKey,
		).not.toBe(base.transportKey);
	});

	it('scales retained moments and recombination by relative gain independently of sampling baseGain', async () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [10, 10, 10] });
		const context = contextOf(sources, { topK: 1 });
		const built = makeField(
			{ sun: [2, 4, 6] },
			{ c1: { sun: [1, 2, 3] } },
			{ baseGain: 2, gainFactor: 0.5 },
		);
		const base = variabilityFromRetainedStatistics(built.statistics, {
			replicates: 2,
			rootsPerReplicate: 128,
		});
		const doubled = variabilityFromRetainedStatistics(
			built.statistics,
			{ replicates: 2, rootsPerReplicate: 128 },
			{ sun: 2 },
		);
		const hidden = variabilityFromRetainedStatistics(
			built.statistics,
			{ replicates: 2, rootsPerReplicate: 128 },
			{ sun: 0 },
		);
		expect(base?.perSource.sun?.flux).toBeCloseTo(0.2126 * 2 + 0.7152 * 4 + 0.0722 * 6, 12);
		expect(doubled?.perSource.sun?.flux).toBeCloseTo(2 * base!.perSource.sun!.flux, 12);
		expect(doubled?.perSource.sun?.standardError).toBeCloseTo(
			2 * base!.perSource.sun!.standardError,
			12,
		);
		expect(hidden?.perSource.sun).toEqual({ flux: 0, standardError: 0 });
		expect(
			variabilityFromRetainedStatistics(
				built.statistics,
				{ replicates: 2, rootsPerReplicate: 128 },
				{ sun: -1 },
			),
		).toBeNull();

		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 1,
		});
		if (!retained.ok) throw new Error(retained.reason);
		const recombined = await recombineRetainedField(retained.entry, { sun: 2 });
		if (!recombined.ok) throw new Error(recombined.reason);
		const cell = recombined.field.cells.c1!;
		expect(cell.combinedValues).toEqual([2, 4, 6]);
		expect(cell.perSource.sun!.valuesBase).toEqual(built.field.cells.c1!.perSource.sun!.valuesBase);
		expect(cell.perSource.sun!.gainFactor).toBe(1);
		expect(recombined.field.sources.sun!.gainFactor).toBe(1);
		expect(built.field.sources.sun!.totalFluxReconstructed).toEqual([1, 2, 3]);
		expect(recombined.field.sources.sun!.totalFluxReconstructed).toEqual([2, 4, 6]);
		store.releaseAll();
	});

	it('keys and invalidates point, rect, profile, cone, shadow, cloud and stored-gain transport inputs', () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const mixed = (): DiffuseSources => ({
			sky: null,
			key: 'mixed',
			lights: [
				{ kind: 'distant', key: 'sun', direction: [1, 0, 0], irradiance: [4, 4, 4] },
				{
					kind: 'point',
					key: 'lamp',
					position: [0, 1, 2],
					intensity: [10, 10, 10],
					decay: 2,
					range: 5,
					shadow: true,
					cone: { axis: [0, -1, 0], cosOuter: 0.7, cosInner: 0.9 },
					profile: {
						table: {} as never,
						peak: 1,
						digest: 'IES-A',
						integral: 2,
						axes: [
							[1, 0, 0],
							[0, 1, 0],
							[0, 0, 1],
						] as never,
					},
				},
				{
					kind: 'rect',
					key: 'panel',
					radiance: [3, 3, 3],
					shadow: true,
					emitter: { kind: 'rect', center: [0, 2, 0], u: [1, 0, 0], v: [0, 0, 1] },
				},
			],
		});
		const base = mixed();
		const context = contextOf(base, { topK: 3 });
		const built = makeField(
			{ sun: [4, 4, 4], lamp: [10, 10, 10], panel: [3, 3, 3] },
			{ c1: { sun: [1, 1, 1], lamp: [2, 2, 2], panel: [1, 1, 1] } },
		);
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun', 'lamp', 'panel'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 1,
		});
		if (!retained.ok) throw new Error(retained.reason);
		const keyChanged = (mutate: (sources: DiffuseSources) => void) => {
			const next = mixed();
			mutate(next);
			return contextOf(next, { topK: 3 }).transportKey !== context.transportKey;
		};
		const classify = (mutate: (sources: DiffuseSources) => void) => {
			const next = mixed();
			mutate(next);
			return classifyRetainedGains(retained.entry, contextOf(next, { topK: 3 }).sources);
		};
		const lamp = (s: DiffuseSources) =>
			s.lights[1] as unknown as {
				position: number[];
				intensity: number[];
				cone: { cosOuter: number };
				profile: { digest: string };
				shadow: boolean;
				decay: number;
				range: number;
				storedGain: number;
			};
		const panel = (s: DiffuseSources) =>
			s.lights[2] as unknown as {
				radiance: number[];
				shadow: boolean;
				storedGain: number;
				emitter: { center: number[] };
			};
		// Position, cone, profile, shadow, decay, range and stored gain invalidate.
		expect(keyChanged((s) => (lamp(s).position = [1, 1, 2]))).toBe(true);
		expect(keyChanged((s) => (lamp(s).cone.cosOuter = 0.65))).toBe(true);
		expect(keyChanged((s) => (lamp(s).profile.digest = 'IES-B'))).toBe(true);
		expect(keyChanged((s) => (lamp(s).shadow = false))).toBe(true);
		expect(keyChanged((s) => (lamp(s).decay = 1))).toBe(true);
		expect(keyChanged((s) => (lamp(s).range = 8))).toBe(true);
		expect(keyChanged((s) => (lamp(s).storedGain = 2))).toBe(true);
		expect(classify((s) => (lamp(s).storedGain = 2))).toEqual({
			ok: false,
			reason: 'source-transport-changed',
		});
		// Rect center, axes and shadow invalidate; radiance stays gain-only.
		expect(keyChanged((s) => (panel(s).emitter.center = [0.5, 2, 0]))).toBe(true);
		expect(keyChanged((s) => (panel(s).shadow = false))).toBe(true);
		expect(keyChanged((s) => (panel(s).storedGain = 2))).toBe(true);
		expect(classify((s) => (panel(s).radiance = [6, 6, 6]))).toEqual({
			ok: true,
			gains: { sun: 1, lamp: 1, panel: 2 },
		});
		expect(classify((s) => (lamp(s).intensity = [20, 20, 20]))).toEqual({
			ok: true,
			gains: { sun: 1, lamp: 2, panel: 1 },
		});
		expect(classify((s) => (lamp(s).intensity = [0, 0, 0]))).toEqual({
			ok: true,
			gains: { sun: 1, lamp: 0, panel: 1 },
		});
		// Cloud weather aligned with the sun changes only that distant descriptor.
		const clouded = mixed();
		(clouded as { sky: unknown }).sky = {
			field: { weather: { bodies: [{ direction: [1, 0, 0] }] } },
		};
		expect(contextOf(clouded, { topK: 3 }).transportKey).not.toBe(context.transportKey);
		expect(classifyRetainedGains(retained.entry, contextOf(clouded, { topK: 3 }).sources)).toEqual({
			ok: false,
			reason: 'source-transport-changed',
		});
		store.releaseAll();
	});

	it('classifies scalar, zero, chromaticity, source-set and residual gains fail-closed', async () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] });
		const context = contextOf(sources, { topK: 1 });
		const built = makeField(
			{ sun: [10, 10, 10], moon: [2, 2, 2] },
			{
				c1: { sun: [4, 4, 4], moon: [1, 1, 1] },
			},
		);
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun', 'moon'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 12,
		});
		expect(retained.ok).toBe(true);
		if (!retained.ok) return;
		expect(retained.entry.retainedChannels).toEqual(['sun']);
		expect(retained.entry.residualSources).toEqual(['moon']);

		// A progressive first-valid stage requesting fewer roots reuses the
		// settled retained entry (more precise estimator); a higher request
		// replays explicitly instead of returning under-sampled statistics.
		const coarser = contextOf(sources, { topK: 1, rootsPerReplicate: 64 });
		expect(coarser.transportKey).toBe(context.transportKey);
		const coarseLookup = store.acquire(coarser);
		expect(coarseLookup.hit).toBe(true);
		if (coarseLookup.hit) {
			expect(coarseLookup.entry.rootsPerReplicate).toBe(128);
			store.releaseHandle(coarseLookup.entry.id);
		}
		const finer = contextOf(sources, { topK: 1, rootsPerReplicate: 256 });
		expect(finer.transportKey).toBe(context.transportKey);
		expect(store.acquire(finer)).toEqual({
			hit: false,
			reason: 'insufficient-retained-roots',
		});

		expect(classifyRetainedGains(retained.entry, context.sources)).toMatchObject({
			ok: true,
			gains: { sun: 1, moon: 1 },
		});
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2] })).sources),
		).toEqual({ ok: true, gains: { sun: 1, moon: 1 } });
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [25, 25, 25], moon: [2, 2, 2] })).sources),
		).toEqual({ ok: true, gains: { sun: 2.5, moon: 1 } });
		// A within-tolerance residual change is normalised to exact gain 1 so
		// classification and recombination cannot disagree.
		const tinyResidual = classifyRetainedGains(
			retained.entry,
			contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2.0000005, 2] })).sources,
		);
		expect(tinyResidual).toEqual({ ok: true, gains: { sun: 1, moon: 1 } });
		if (tinyResidual.ok) {
			expect(await recombineRetainedField(retained.entry, tinyResidual.gains)).toMatchObject({ ok: true });
		}
		// Zeroing or editing a residual source beyond tolerance replays.
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [10, 10, 10], moon: [0, 0, 0] })).sources),
		).toEqual({ ok: false, reason: 'residual-source-gain-edit' });
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [10, 10, 10], moon: [5, 5, 5] })).sources),
		).toEqual({ ok: false, reason: 'residual-source-gain-edit' });
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [10, 12, 10], moon: [2, 2, 2] })).sources),
		).toEqual({ ok: false, reason: 'chromaticity-changed' });
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [10, 10, 10] })).sources),
		).toEqual({ ok: false, reason: 'source-set-changed' });
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [10, 10, 10], moon: [2, 2, 2], lamp: [1, 1, 1] })).sources),
		).toEqual({ ok: false, reason: 'source-set-changed' });
		// Signed valid radiometry is rejected; non-finite is rejected.
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [-10, 10, 10], moon: [2, 2, 2] })).sources),
		).toEqual({ ok: false, reason: 'chromaticity-changed' });
		expect(
			classifyRetainedGains(retained.entry, contextOf(sourcesOf({ sun: [Number.NaN, 10, 10], moon: [2, 2, 2] })).sources),
		).toEqual({ ok: false, reason: 'invalid-radiometry' });
		// Whether to skip the first look at a world is asked before the job is known, and holds nothing.
		const answers = (worldKey: string, rads: Parameters<typeof sourcesOf>[0]) =>
			store.answers(worldKey, contextOf(sourcesOf(rads)).sources);
		const { hits, misses } = store.stats();
		const world = context.worldKey;
		expect(answers(world, { sun: [25, 25, 25], moon: [2, 2, 2] })).toBe(true);
		expect(answers('another world', { sun: [25, 25, 25], moon: [2, 2, 2] })).toBe(false);
		expect(answers(world, { sun: [10, 12, 10], moon: [2, 2, 2] })).toBe(false);
		expect(answers(world, { sun: [10, 10, 10], moon: [5, 5, 5] })).toBe(false);
		expect(answers(world, { sun: [10, 10, 10] })).toBe(false);
		expect(store.stats()).toMatchObject({ hits, misses, entries: 1 });
		store.releaseAll();
		expect(answers(world, { sun: [10, 10, 10], moon: [2, 2, 2] })).toBe(false);
		expect(capacity.stats().leases).toBe(0);
	});

	it('recombines signed linear per-source fields exactly without copying base arrays', async () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [4, 4, 4], moon: [2, 2, 2] });
		const context = contextOf(sources, { topK: 2 });
		const flux = { sun: [8, 8, 8] as const, moon: [2, 2, 2] as const };
		const built = makeField(flux, {
			c1: { sun: [4, -1, 0.5], moon: [1, 2, -0.25] },
			c2: { sun: [0, 2, -1], moon: [0.5, 0, 1] },
		});
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun', 'moon'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 7.5,
		});
		if (!retained.ok) throw new Error(retained.reason);
		const entry = retained.entry;
		expect(entry.residualSources).toEqual([]);
		expect(entry.retained.sources.map((source) => [...source.values])).toEqual([
			[4, -1, 0.5, 0, 2, -1],
			[1, 2, -0.25, 0.5, 0, 1],
		]);

		const gains = { sun: 2, moon: 0.5 };
		const result = await recombineRetainedField(entry, gains);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		for (const cellId of built.field.cellIds) {
			const baseCell = built.field.cells[cellId]!;
			const recombinedCell = result.field.cells[cellId]!;
			const baseSun = baseCell.perSource.sun!.valuesBase;
			const baseMoon = baseCell.perSource.moon!.valuesBase;
			const expected = [0, 1, 2].map(
				(c) => baseSun[c]! * gains.sun + baseMoon[c]! * gains.moon,
			);
			expect(approx(recombinedCell.combinedValues)).toEqual(approx(expected));
			expect(recombinedCell.perSource.sun!.valuesBase).toEqual(baseSun);
			expect(recombinedCell.perSource.moon!.valuesBase).toEqual(baseMoon);
			expect(recombinedCell.perSource.moon!.densityBase).toEqual(baseCell.perSource.moon!.densityBase);
			expect(recombinedCell.perSource.moon!.gainFactor).toBe(0.5);
			expect(recombinedCell.coveredAreaM2).toBe(baseCell.coveredAreaM2);
		}
		// The base arrays are shared with the retained entry, not copied.
		const recombined = packedFieldOf(result.field);
		if (!recombined.ok) throw new Error(recombined.reason);
		recombined.packed.sources.forEach((source, k) =>
			expect(source.values).toBe(entry.retained.sources[k]!.values),
		);
		expect(result.field.sources.sun!.gainFactor).toBe(2);
		expect(result.field.sources.sun!.totalFluxReconstructed).toEqual([16, 16, 16]);
		expect(result.field.sources.moon!.gainFactor).toBe(0.5);
		expect(result.field.sources.moon!.totalFluxReconstructed).toEqual([1, 1, 1]);
		expect(result.field.sources.sun!.totalFluxBase).toBe(built.field.sources.sun!.totalFluxBase);
		expect(result.field.basisKey).toBe('basis-test');
		expect(result.field.channelSignedness).toEqual([true, true, true]);
		// Negative linear values are preserved (no clamping).
		expect(result.field.cells.c1!.combinedValues[1]).toBeCloseTo(-2 + 1, 12);
		expect(result.field.cells.c2!.combinedValues[2]).toBeCloseTo(-2 + 0.5, 12);
		expect(result.minCombinedValue).toBeLessThan(0);

		// Gain 1 reproduces the captured entries.
		const identity = await recombineRetainedField(entry, { sun: 1, moon: 1 });
		expect(identity.ok).toBe(true);
		if (identity.ok) {
			expect(identity.field.cells.c1!.perSource.sun).toEqual(built.field.cells.c1!.perSource.sun);
			expect(identity.field.cells.c1!.perSource.moon).toEqual(built.field.cells.c1!.perSource.moon);
			expect(identity.field.cells.c1!.combinedValues).toEqual(built.field.cells.c1!.combinedValues);
		}

		// Zero gain hides a source by factor 0 but retains signed base data.
		const hidden = await recombineRetainedField(entry, { sun: 0, moon: 1 });
		expect(hidden.ok).toBe(true);
		if (hidden.ok) {
			expect(hidden.field.cells.c1!.perSource.sun!.gainFactor).toBe(0);
			expect(hidden.field.cells.c1!.perSource.sun!.valuesBase).toEqual(
				built.field.cells.c1!.perSource.sun!.valuesBase,
			);
			expect(approx(hidden.field.cells.c1!.combinedValues)).toEqual([1, 2, -0.25]);
		}

		// Retained moment variability scales flux by g and variance by g².
		const baseVar = variabilityFromRetainedStatistics(entry.statistics, {
			replicates: 2,
			rootsPerReplicate: 128,
		})!;
		const scaledVar = variabilityFromRetainedStatistics(
			entry.statistics,
			{ replicates: 2, rootsPerReplicate: 128 },
			gains,
		)!;
		const luma = (v: readonly number[]) => 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
		expect(baseVar.perSource.sun!.flux).toBeCloseTo(luma(flux.sun), 12);
		expect(baseVar.perSource.moon!.flux).toBeCloseTo(luma(flux.moon), 12);
		expect(scaledVar.perSource.sun!.flux).toBeCloseTo(baseVar.perSource.sun!.flux * 2, 12);
		expect(scaledVar.perSource.sun!.standardError).toBeCloseTo(
			baseVar.perSource.sun!.standardError * 2,
			12,
		);
		expect(scaledVar.perSource.moon!.flux).toBeCloseTo(baseVar.perSource.moon!.flux * 0.5, 12);
		expect(scaledVar.perSource.moon!.standardError).toBeCloseTo(
			baseVar.perSource.moon!.standardError * 0.5,
			12,
		);
		expect(scaledVar.meanFlux).toBeCloseTo(
			scaledVar.perSource.sun!.flux + scaledVar.perSource.moon!.flux,
			12,
		);
		expect(scaledVar.meanFluxRelativeSe).toBeCloseTo(
			Math.hypot(
				scaledVar.perSource.sun!.standardError,
				scaledVar.perSource.moon!.standardError,
			) / scaledVar.meanFlux,
			12,
		);
		expect(scaledVar.singleReplicateRelativeSd).toBeCloseTo(
			scaledVar.meanFluxRelativeSe * Math.sqrt(2),
			12,
		);
		expect(scaledVar.crossDomainCovariance).toBe('joint');
		// Identical moments and design reproduce the capture report exactly.
		expect(
			variabilityFromRetainedStatistics(entry.statistics, {
				replicates: 2,
				rootsPerReplicate: 128,
			}),
		).toEqual(baseVar);

		store.releaseAll();
	});

	it('folds sources beyond top-K into one residual bucket and refuses residual gain edits', async () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [10, 10, 10], moon: [3, 3, 3], lamp: [1, 1, 1] });
		const context = contextOf(sources, { topK: 1 });
		const flux = {
			sun: [10, 10, 10] as const,
			moon: [3, 3, 3] as const,
			lamp: [1, 1, 1] as const,
		};
		const built = makeField(flux, {
			c1: { sun: [4, 4, 4], moon: [1, 2, 3], lamp: [0.5, 0.25, 0.125] },
			c2: { sun: [-1, 0, 2], moon: [2, 0, 1], lamp: [1, 1, 1] },
		});
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun', 'moon', 'lamp'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 3,
		});
		if (!retained.ok) throw new Error(retained.reason);
		const entry = retained.entry;
		expect(entry.retainedChannels).toEqual(['sun']);
		expect(entry.residualSources).toEqual(['moon', 'lamp']);
		expect(entry.residualValues).not.toBeNull();
		expect(entry.residualSources.join(',')).not.toContain('sun');

		const result = await recombineRetainedField(entry, { sun: 2, moon: 1, lamp: 1 });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const c1Base = built.field.cells.c1!;
		const expectedC1 = [0, 1, 2].map((c) => {
			const sun = c1Base.perSource.sun!.valuesBase[c]! * 2;
			const moon = c1Base.perSource.moon!.valuesBase[c]!;
			const lamp = c1Base.perSource.lamp!.valuesBase[c]!;
			return sun + moon + lamp;
		});
		expect(approx(result.field.cells.c1!.combinedValues)).toEqual(approx(expectedC1));
		expect(Object.keys(result.field.cells.c1!.perSource)).toEqual(['sun']);
		expect(Object.keys(result.field.sources)).toEqual(['sun']);
		expect(result.field.sources.sun!.totalFluxReconstructed).toEqual([20, 20, 20]);

		// Residual gain edit is rejected at classification and at recombination.
		expect(classifyRetainedGains(entry, contextOf(sourcesOf({ sun: [10, 10, 10], moon: [6, 6, 6], lamp: [1, 1, 1] })).sources)).toEqual({
			ok: false,
			reason: 'residual-source-gain-edit',
		});
		expect(await recombineRetainedField(entry, { sun: 1, moon: 2, lamp: 1 })).toEqual({
			ok: false,
			reason: 'residual-source-gain-edit',
		});
		// Residual bucket omitted when all residual channels are zero.
		const zeroResidual = makeField(
			{ sun: [1, 1, 1], moon: [0, 0, 0] },
			{ c1: { sun: [1, 1, 1], moon: [0, 0, 0] } },
		);
		const zeroContext = contextOf(sourcesOf({ sun: [1, 1, 1], moon: [1, 1, 1] }), { topK: 1 });
		const zeroRetained = store.retain({
			context: zeroContext,
			field: zeroResidual.field,
			sourcesInOrder: ['sun', 'moon'],
			statistics: zeroResidual.statistics,
			reconstruction: zeroResidual.reconstruction,
			recomputeCostMs: 1,
		});
		if (!zeroRetained.ok) throw new Error(zeroRetained.reason);
		expect(zeroRetained.entry.residualSources).toEqual(['moon']);
		expect(zeroRetained.entry.residualValues).toBeNull();
		store.releaseAll();
	});

	it('charges retained entries through WS5 capacity, pins live generations, evicts and refuses explicitly', () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [4, 4, 4], moon: [2, 2, 2] });
		const context = contextOf(sources, { topK: 4 });
		const built = makeField(
			{ sun: [4, 4, 4], moon: [2, 2, 4] },
			{
				c1: { sun: [1, 2, 3], moon: [0.5, 1, 1.5] },
				c2: { sun: [2, 2, 2], moon: [1, 0.5, 0.25] },
			},
		);
		const retain = (of = context) =>
			store.retain({
				context: of,
				field: built.field,
				sourcesInOrder: ['sun', 'moon'],
				statistics: built.statistics,
				reconstruction: built.reconstruction,
				recomputeCostMs: 25,
			});
		const first = retain();
		if (!first.ok) throw new Error(first.reason);
		const entry = first.entry;
		expect(entry.retainedBytes).toBeGreaterThan(0);
		expect(entry.retainedFieldBytes).toBeGreaterThan(0);
		expect(entry.retainedFieldBytes).toBeLessThanOrEqual(entry.retainedBytes);
		expect(capacity.stats().byClass['reproducible-cache'].cpu).toBe(entry.retainedBytes);
		expect(capacity.stats().cacheCount).toBe(1);
		expect(store.stats()).toMatchObject({ entries: 1, stores: 1, retainedBytes: entry.retainedBytes });

		const hit = store.acquire(context);
		expect(hit.hit).toBe(true);
		if (!hit.hit) return;
		expect(hit.entry.id).toBe(entry.id);
		expect(store.stats().hits).toBe(1);
		store.releaseHandle(entry.id);
		// A hit with no generation keeps the active entry as an evictable cache.
		expect(store.stats().entries).toBe(1);

		// Pin via a live generation: an eviction pressure must not evict it.
		expect(store.attachGeneration(entry.id, 'gen-1')).toBe(true);
		const pressure = capacity.admitTimeline('test-pressure', [
			{ name: 'scratch', bytes: { gpu: 0, cpu: 8 * MiB }, residencyClass: 'job-scratch' },
		]);
		expect(pressure.ok).toBe(false);
		expect(store.stats().entries).toBe(1);
		expect(store.stats().evictions).toBe(0);
		expect(capacity.stats().cacheCount).toBe(1);
		// While the generation lives, its shared arrays stay charged by retention.
		expect(capacity.stats().byClass['reproducible-cache'].cpu).toBe(entry.retainedBytes);
		// Multiple generation references keep the entry pinned until the last detaches.
		expect(store.attachGeneration(entry.id, 'gen-2')).toBe(true);
		store.detachGeneration('gen-1');
		expect(store.stats().entries).toBe(1);
		store.detachGeneration('gen-2');
		// Active cached entry stays after the last generation releases.
		expect(store.stats().entries).toBe(1);

		// Light of another transport answers nothing, and is there again when its own comes back.
		const other = (i: number) => contextOf(sources, { topK: 4, worldKey: `world-${i}` });
		store.observe(other(0).transportKey);
		expect(store.stats()).toMatchObject({ entries: 1, activeEntryId: null });
		expect(store.acquire(other(0))).toEqual({ hit: false, reason: 'transport-key-miss' });
		const back = store.acquire(context);
		if (!back.hit) throw new Error(back.reason);
		expect(back.entry.id).toBe(entry.id);
		store.releaseHandle(entry.id);

		// Better light of the same transport takes its place; of others only the last few stay.
		const again = retain();
		if (!again.ok) throw new Error(again.reason);
		expect(store.stats().entries).toBe(1);
		store.attachGeneration(again.entry.id, 'gen-stale');
		for (let i = 0; i < 5; i++) expect(retain(other(i)).ok).toBe(true);
		// The oldest still belongs to a live picture.
		expect(store.stats().entries).toBe(4);
		store.detachGeneration('gen-stale');
		expect(store.stats().entries).toBe(3);
		expect(capacity.stats().cacheCount).toBe(3);
		expect(store.acquire(context)).toEqual({ hit: false, reason: 'transport-key-miss' });
		expect([1, 2, 3, 4].map((i) => store.answers(`world-${i}`, context.sources))).toEqual([false, true, true, true]);
		store.releaseAll();
		expect(store.stats()).toMatchObject({ entries: 0, retainedBytes: 0 });
		expect(capacity.stats().leases).toBe(0);

		// Eviction under unpinned pressure drops the cache and releases its lease.
		const evictable = retain();
		if (!evictable.ok) throw new Error(evictable.reason);
		const scratch = capacity.admitTimeline('test-evict', [
			{ name: 'scratch', bytes: { gpu: 0, cpu: 8 * MiB }, residencyClass: 'job-scratch' },
		]);
		expect(scratch.ok).toBe(true);
		if (!scratch.ok) return;
		expect(scratch.evicted.length).toBe(1);
		expect(store.stats()).toMatchObject({ entries: 0, evictions: 1, retainedBytes: 0 });
		expect(capacity.stats().cacheCount).toBe(0);
		expect(store.acquire(context)).toEqual({ hit: false, reason: 'transport-key-miss' });
		scratch.lease.release();

		// Refusal when capacity cannot admit the retained entry.
		const held = capacity.require('test-held', { gpu: 0, cpu: 8 * MiB }, 'pinned-structural');
		const refused = retain();
		expect(refused).toEqual({ ok: false, reason: 'capacity-admission-refused' });
		expect(store.stats()).toMatchObject({ entries: 0, capacityRefusals: 1, retainedBytes: 0 });
		expect(capacity.stats().cacheCount).toBe(0);
		held.release();
		expect(capacity.stats().leases).toBe(0);
		store.releaseAll();
	});

	it('does not double-charge shared bytes and releases pinned entries after invalidate-all', () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [4, 4, 4] });
		const context = contextOf(sources, { topK: 1 });
		const built = makeField({ sun: [4, 4, 4] }, { c1: { sun: [1, 1, 1] } });
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 5,
		});
		if (!retained.ok) throw new Error(retained.reason);
		store.attachGeneration(retained.entry.id, 'gen-a');
		// Snapshot install style release-all: pinned entry stays charged until its
		// generation detaches, then releases with no leak.
		expect(store.releaseAll()).toBe(0);
		expect(store.stats().entries).toBe(1);
		store.detachGeneration('gen-a');
		expect(store.stats().entries).toBe(0);
		expect(capacity.stats().leases).toBe(0);
		expect(capacity.stats().cacheCount).toBe(0);

		// A producer-style pin survives release-all (snapshot install) until the
		// handoff unpins it, then releases with no residual lease.
		const handoff = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 5,
		});
		if (!handoff.ok) throw new Error(handoff.reason);
		expect(store.pinEntry('missing')).toBe(false);
		expect(store.pinEntry(handoff.entry.id)).toBe(true);
		expect(store.releaseAll()).toBe(0);
		expect(store.stats().entries).toBe(1);
		store.unpinEntry(handoff.entry.id);
		expect(store.stats().entries).toBe(0);
		expect(capacity.stats().leases).toBe(0);
		expect(capacity.stats().cacheCount).toBe(0);
	});

	it('cancels cooperative recombination mid-field and releases producer handles', async () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [4, 4, 4] });
		const context = contextOf(sources, { topK: 1 });
		const cells: CellValues = {};
		for (let i = 0; i < 24; i++) cells[`c${i}`] = { sun: [i + 1, i + 2, i + 3] };
		const built = makeField({ sun: [4, 4, 4] }, cells);
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 5,
		});
		if (!retained.ok) throw new Error(retained.reason);
		let yields = 0;
		let stop = false;
		const result = await recombineRetainedField(
			retained.entry,
			{ sun: 2 },
			{
				yieldEvery: 4,
				shouldStop: () => stop,
				yieldQuantum: async () => {
					yields += 1;
					if (yields >= 2) stop = true;
				},
			},
		);
		expect(yields).toBe(2);
		expect(result).toEqual({ ok: false, reason: 'cancelled' });
		expect(store.stats().entries).toBe(1);
		store.releaseAll();
	});

	it('handles zero base radiometry and tolerance boundary deterministically', async () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		// A retained base cannot have zero radiometry; zero current radiometry is gain 0.
		const sources = sourcesOf({ sun: [0.1, 0.2, 0.3] });
		const context = contextOf(sources, { topK: 1 });
		const built = makeField({ sun: [0.1, 0.2, 0.3] }, { c1: { sun: [0.1, 0.2, 0.3] } });
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 1,
		});
		if (!retained.ok) throw new Error(retained.reason);
		const scaled = contextOf(sourcesOf({ sun: [0.25, 0.5, 0.75] })).sources;
		expect(classifyRetainedGains(retained.entry, scaled)).toEqual({
			ok: true,
			gains: { sun: 2.5 },
		});
		// Moonlight is far below one unit, and its colour counts as much.
		const faint = (rgb: readonly [number, number, number]) => ({
			baseSources: {
				moon: { ...contextOf(sourcesOf({ moon: [0.001, 0.002, 0.003] })).sources[0]! },
			},
			residualSources: [],
			next: contextOf(sourcesOf({ moon: rgb })).sources,
		});
		const night = faint([0.0010005, 0.002, 0.003]);
		expect(classifyRetainedGains(night, night.next)).toMatchObject({
			reason: 'chromaticity-changed',
		});
		const nearly = faint([1e-7, 2e-7, 3.1e-7]);
		expect(classifyRetainedGains(nearly, nearly.next)).toMatchObject({
			reason: 'chromaticity-changed',
		});
		const sky = (rgb: readonly number[]) => ({
			...contextOf(sourcesOf({ sky: [1, 1, 1] })).sources[0]!,
			kind: 'sky' as const,
			sky: { rgb, power: [1, 2] },
		});
		const bright = [2, 3, 4, 1e-3, 1e-3, 1e-3];
		const table = { baseSources: { sky: sky(bright.map((v) => v * 1e-6)) }, residualSources: [] };
		expect(classifyRetainedGains(table, [sky(bright.map((v) => v * 1e-6))])).toMatchObject({
			ok: true,
		});
		expect(
			classifyRetainedGains(table, [sky([2, 3, 5, 1e-3, 1e-3, 1e-3].map((v) => v * 1e-6))]),
		).toMatchObject({ reason: 'chromaticity-changed' });
		// A tiny non-proportional perturbation beyond tolerance forces replay.
		const perturbed = contextOf(sourcesOf({ sun: [0.2501, 0.5, 0.75] })).sources;
		expect(classifyRetainedGains(retained.entry, perturbed)).toEqual({
			ok: false,
			reason: 'chromaticity-changed',
		});
		const hidden = await recombineRetainedField(retained.entry, { sun: 0 });
		expect(hidden.ok).toBe(true);
		if (hidden.ok) {
			expect(hidden.field.cells.c1!.combinedValues).toEqual([0, 0, 0]);
			expect(hidden.field.cells.c1!.perSource.sun!.gainFactor).toBe(0);
		}
		store.releaseAll();
	});

	it('handles zero-at-capture radiometry, rect shadow defaults and admitted-source descriptors', () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);

		// Rect light with shadow omitted defaults to shadow=true (matching admitAreaSource).
		const rectDefault = {
			sky: null,
			key: 'rect-default',
			lights: [
				{
					kind: 'rect',
					key: 'panel',
					radiance: [3, 3, 3],
					emitter: { kind: 'rect', center: [0, 2, 0], u: [1, 0, 0], v: [0, 0, 1] },
				},
			],
		} as unknown as DiffuseSources;
		const rectExplicitTrue: DiffuseSources = {
			sky: null,
			key: 'rect-true',
			lights: [
				{
					kind: 'rect',
					key: 'panel',
					radiance: [3, 3, 3],
					shadow: true,
					emitter: { kind: 'rect', center: [0, 2, 0], u: [1, 0, 0], v: [0, 0, 1] },
				},
			],
		};
		const rectExplicitFalse: DiffuseSources = {
			sky: null,
			key: 'rect-false',
			lights: [
				{
					kind: 'rect',
					key: 'panel',
					radiance: [3, 3, 3],
					shadow: false,
					emitter: { kind: 'rect', center: [0, 2, 0], u: [1, 0, 0], v: [0, 0, 1] },
				},
			],
		};
		expect(relightSourceDescriptors(rectDefault)[0]!.transportSignature).toBe(
			relightSourceDescriptors(rectExplicitTrue)[0]!.transportSignature,
		);
		expect(relightSourceDescriptors(rectDefault)[0]!.transportSignature).not.toBe(
			relightSourceDescriptors(rectExplicitFalse)[0]!.transportSignature,
		);

		// Admitted-source descriptors exclude withheld emitters and reflect duplicate-id winner order.
		const dupA: ForwardSourceCandidate = {
			kind: 'distant',
			sourceId: 'dup',
			cone: { kind: 'cone', direction: [1, 0, 0], angularRadius: 0.00465 },
			irradiance: [4, 4, 4],
			cloud: false,
		};
		const dupB: ForwardSourceCandidate = {
			kind: 'distant',
			sourceId: 'dup',
			cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: 0.00465 },
			irradiance: [4, 4, 4],
			cloud: false,
		};
		const invalidRect: ForwardSourceCandidate = {
			kind: 'rect',
			sourceId: 'broken',
			radiance: [2, 2, 2],
			emitter: { kind: 'rect', center: [0, 0, 0], u: [0, 0, 0], v: [0, 0, 0] },
		};
		const admAB = admitForwardSources([dupA, dupB, invalidRect]);
		const admBA = admitForwardSources([dupB, dupA, invalidRect]);
		expect(admAB.admitted.map((s) => s.sourceId)).toEqual(['dup']);
		expect(admBA.admitted.map((s) => s.sourceId)).toEqual(['dup']);
		const descAB = relightSourceDescriptorsFromAdmitted(admAB.admitted);
		const descBA = relightSourceDescriptorsFromAdmitted(admBA.admitted);
		expect(descAB).toHaveLength(1);
		expect(descAB[0]!.transportSignature).not.toBe(descBA[0]!.transportSignature);

		// Zero-at-capture source: unchanged zero reuses (retained→gain 0, residual→gain 1),
		// while reactivating a zero-at-capture source fails closed with zero-base-reactivated.
		const zeroCaptured = sourcesOf({
			sun: [10, 10, 10],
			darkA: [0, 0, 0],
			darkB: [0, 0, 0],
		});
		const context = contextOf(zeroCaptured, { topK: 2 });
		const built = makeField(
			{ sun: [10, 10, 10], darkA: [0, 0, 0], darkB: [0, 0, 0] },
			{ c1: { sun: [4, 4, 4], darkA: [0, 0, 0], darkB: [0, 0, 0] } },
		);
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun', 'darkA', 'darkB'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 1,
		});
		if (!retained.ok) throw new Error(retained.reason);
		expect(retained.entry.retainedChannels).toEqual(['sun', 'darkA']);
		expect(retained.entry.residualSources).toEqual(['darkB']);

		// Editing active source while zero-at-capture sources stay zero reuses cleanly.
		const editSun = contextOf(
			sourcesOf({ sun: [20, 20, 20], darkA: [0, 0, 0], darkB: [0, 0, 0] }),
			{ topK: 2 },
		).sources;
		expect(classifyRetainedGains(retained.entry, editSun)).toEqual({
			ok: true,
			gains: { sun: 2, darkA: 0, darkB: 1 },
		});

		// Reactivating either zero-at-capture source fails closed with zero-base-reactivated.
		const reactivateRetained = contextOf(
			sourcesOf({ sun: [10, 10, 10], darkA: [1, 1, 1], darkB: [0, 0, 0] }),
			{ topK: 2 },
		).sources;
		expect(classifyRetainedGains(retained.entry, reactivateRetained)).toEqual({
			ok: false,
			reason: 'zero-base-reactivated',
		});
		const reactivateResidual = contextOf(
			sourcesOf({ sun: [10, 10, 10], darkA: [0, 0, 0], darkB: [1, 1, 1] }),
			{ topK: 2 },
		).sources;
		expect(classifyRetainedGains(retained.entry, reactivateResidual)).toEqual({
			ok: false,
			reason: 'zero-base-reactivated',
		});
		store.releaseAll();
	});

	it('computes exact sharedFieldBytes via inclusion-exclusion across top-K, residual, recombination and eviction', async () => {
		const capacity = createOpticalCapacity({ gpu: 8 * MiB, cpu: 8 * MiB });
		const store = createCausticRelightableStore(capacity);
		const sources = sourcesOf({ sun: [10, 10, 10], moon: [3, 3, 3], lamp: [1, 1, 1] });
		const context = contextOf(sources, { topK: 1 });
		const built = makeField(
			{ sun: [10, 10, 10], moon: [3, 3, 3], lamp: [1, 1, 1] },
			{
				c1: { sun: [4, 4, 4], moon: [1, 2, 3], lamp: [0.5, 0.25, 0.125] },
				c2: { sun: [2, 1, 0.5], moon: [0.5, 0.5, 0.5], lamp: [0.25, 0.25, 0.25] },
			},
		);
		const retained = store.retain({
			context,
			field: built.field,
			sourcesInOrder: ['sun', 'moon', 'lamp'],
			statistics: built.statistics,
			reconstruction: built.reconstruction,
			recomputeCostMs: 5,
		});
		if (!retained.ok) throw new Error(retained.reason);
		const entry = retained.entry;

		const baseFieldBytes = plainDataAccountedBytes(built.field);
		const baseShared = store.sharedFieldBytes(entry.id, built.field);
		expect(baseShared).toBe(entry.retainedFieldBytes);
		const { retainedGraph } = entry as unknown as { readonly retainedGraph: object };
		const pair = plainDataAccountedBytes([null, null]);
		expect(baseShared).toBe(
			baseFieldBytes +
				plainDataAccountedBytes(retainedGraph) -
				(plainDataAccountedBytes([built.field, retainedGraph]) - pair),
		);
		expect(baseShared).toBeGreaterThan(0);
		expect(baseShared).toBeLessThan(baseFieldBytes);

		// Recombination at any gain shares the retained arrays and allocates only the combined
		// values, so the generation pays for exactly what the entry does not hold.
		const recombSame = await recombineRetainedField(entry, { sun: 1, moon: 1, lamp: 1 });
		const recombScaled = await recombineRetainedField(entry, { sun: 2.5, moon: 1, lamp: 1 });
		if (!recombSame.ok || !recombScaled.ok) throw new Error('recombine failed');
		const sharedSame = store.sharedFieldBytes(entry.id, recombSame.field);
		const sharedScaled = store.sharedFieldBytes(entry.id, recombScaled.field);
		expect(sharedSame).toBeGreaterThan(0);
		expect(sharedSame).toBeLessThanOrEqual(plainDataAccountedBytes(recombSame.field));
		expect(sharedScaled).toBe(sharedSame);
		for (const [field, shared] of [
			[recombSame.field, sharedSame],
			[recombScaled.field, sharedScaled],
		] as const)
			expect(shared).toBe(
				plainDataAccountedBytes(field) +
					plainDataAccountedBytes(retainedGraph) -
					(plainDataAccountedBytes([field, retainedGraph]) - pair),
			);
		expect(sharedScaled).toBeLessThanOrEqual(plainDataAccountedBytes(recombScaled.field));

		// After eviction, sharedFieldBytes returns 0 so no unowned bytes can be deducted.
		const pressure = capacity.admitTimeline('test-evict-shared', [
			{ name: 'scratch', bytes: { gpu: 0, cpu: 8 * MiB }, residencyClass: 'job-scratch' },
		]);
		expect(pressure.ok).toBe(true);
		if (pressure.ok) pressure.lease.release();
		expect(store.stats().entries).toBe(0);
		expect(store.sharedFieldBytes(entry.id, built.field)).toBe(0);
		expect(store.sharedFieldBytes(entry.id, recombScaled.field)).toBe(0);
		expect(capacity.stats().leases).toBe(0);
	});
});
