/**
 * Stage 6b WS8 · production spectral-first integration checks.
 *
 * Covers: spectral-first production labels/report/signed lanes, labelled RGB
 * control, composition display projection and terminal fallback, accepted
 * Stage 4c receiver families, dispersive replay publication hook, and the
 * spectral versus RGB resource/performance measurement on the mirror fixture.
 */
import { momentEntryBytes } from '$lib/render/g4/forward-executor';
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, PerspectiveCamera, type Object3D } from 'three';
import { createTraceHost } from '$lib/render/transport/host';
import {
	produceCaustic,
	type CausticOutcome,
} from '$lib/render/g4/caustic-producer';
import {
	DEFAULT_SPECTRAL_BASIS,
	DEFAULT_SPECTRAL_PRODUCTION_CONTRACT,
	DEFAULT_SPECTRAL_SAMPLING,
	createSpectralReplayIdentity,
} from '$lib/render/g4/spectral-contract';
import {
	classifyProductionReceiverFamily,
	productionReceiverDescriptor,
	reportProductionReceiverFamilies,
} from '$lib/render/g4/receiver-families';
import {
	composeCausticSample,
	type CausticLinearChannels,
} from '$lib/render/g4/composition-policy';
import {
	traceEyePathSample,
	type EyePathSample,
	type EyeTransportContext,
} from '$lib/render/g4/eye-transport';
import type { EyeDispersiveReplayInput } from '$lib/render/g4/eye-transport';
import {
	evaluateUReceiverTable,
	findUReceiverTableLeaf,
	type UReceiverTableLeaf,
} from '$lib/render/g4/u-receiver-table';
import { basis, projection, upsample } from '$lib/render/transport/spectrum';
import {
	cauchyRefractiveIndex,
	compositeGaussLegendre,
	independentSpectralReference,
} from '$lib/render/g4/spectral-references';
import {
	buildCommonNodeWitness,
	createUniformEyeQuadrature,
	validateDispersiveEyeReplayInput,
} from '$lib/render/g4/spectral-eye-suffix';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import type { OpticalSolidDescriptor } from '$lib/render/resources/material-descriptor';
import { solidMedium } from '$lib/render/optical/solid-medium';
import { opticalWorld } from '../diffuse/world';
import {
	chordChannelWeight,
	chordSpectralWeight,
	classify,
	completeSpectralChords,
	emptyRow,
	type CastWork,
} from '$lib/render/diffuse/exchange';
import { buildOperator } from '$lib/render/diffuse/operator';
import { compressGather } from '$lib/render/diffuse/gather';
import { polygonCentroid } from '$lib/render/g4/chart-geometry';
import { queryOpticalScene } from '$lib/render/optics/query';
import { tangentFrame } from '$lib/render/emitters/sampling';
import { neg, toLocal } from '$lib/render/transport/context';
import type { Vec3 } from '$lib/render/atmosphere/types';
import {
	CAUSTIC_TRACE_REFERENCE_CONTRACT,
	buildCausticPublication,
	buildCausticTraceRuntime,
	type CausticPublicationCandidate,
	type CausticPresentationIdentity,
} from '$lib/render/g4/publication';
import { createCausticGenerationStore } from '$lib/render/g4/resident-generation';
import type { SurfaceShading } from '$lib/render/optics/types';
import { mirrorScene, type MirrorSceneOptions } from './stage-6a-fixtures';
import {
	CHARLIE_SHADING,
	COUPLED_SHADING,
	makeFabricatedHit,
	makeQProviderFixture,
} from './stage-3b-fixtures';
import { createCausticQProvider } from '$lib/render/g4/q-receiver';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createCausticRelightableStore } from '$lib/render/g4/relightable-store';
import { createCausticController } from '$lib/render/g4/caustic-controller';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';

type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
type Published = Extract<CausticOutcome, { status: 'published' }>;

const SMALL = { replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 } as const;

async function settled(options: MirrorSceneOptions = {}): Promise<Fixture> {
	const fixture = await mirrorScene(options);
	const outcome = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
	expect(outcome.status).toBe('published');
	return fixture;
}

async function produce(
	fixture: Fixture,
	spectral: 'spectral-first' | 'rgb-control',
): Promise<{ outcome: CausticOutcome; elapsedMs: number }> {
	const started = performance.now();
	const outcome = await produceCaustic(
		fixture.world.scene,
		fixture.host,
		2,
		fixture.epoch(),
		{ ...fixture.causticJob(SMALL), spectral },
		() => false,
		{},
	);
	return { outcome, elapsedMs: performance.now() - started };
}

function requirePublished(outcome: CausticOutcome): Published {
	if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
	return outcome;
}

function channels(overrides: Partial<CausticLinearChannels> = {}): CausticLinearChannels {
	return {
		ordinary: [0.5, 0.25, 0.125],
		retainedQ: [0, 0, 0],
		explicitU: [0, 0, 0],
		combined: [0.5, 0.25, 0.125],
		...overrides,
	};
}

function eyeSample(
	overrides: Partial<EyePathSample> & {
		readonly retainedQ?: readonly [number, number, number];
		readonly explicitU?: readonly [number, number, number];
	} = {},
): EyePathSample {
	const retainedQ = (overrides.retainedQ ?? [0.2, 0.4, 0.6]) as [number, number, number];
	const explicitU = (overrides.explicitU ?? [0.05, 0.1, 0.15]) as [number, number, number];
	const total = [
		retainedQ[0] + explicitU[0],
		retainedQ[1] + explicitU[1],
		retainedQ[2] + explicitU[2],
	] as [number, number, number];
	return {
		ok: true,
		mode: 'gated-hybrid',
		radiance: total,
		contributions: [],
		bounce: null,
		ownership: {
			retainedQ,
			explicitU,
			total,
			bySource: {},
			byOrder: [],
		},
		omissions: [],
		termination: {
			reason: 'light',
			order: 1,
			label: 'eye-hit-light',
			terminalApproximation: false,
			omittedMassBound: 0,
		},
		labels: [],
		fallback: { explicitU: true, g3Only: false, terminal: false, labels: [] },
		pathWord: 'SQ',
		pathWordEyeToLight: 'LS',
		qualified: true,
		stats: {
			vertices: 2,
			queries: 1,
			triangles: 1,
			scoredQ: 1,
			scoredU: 0,
			qQueries: 1,
			uQueries: 0,
			roulette: 0,
			spectral: 0,
			coincident: 0,
			stackMismatch: 0,
			stackOverflow: 0,
			shadingLeak: 0,
			depthCaps: 0,
			workCaps: 0,
		},
		...overrides,
	};
}

const LAMBERT: SurfaceShading = {
	rho: [0.5, 0.5, 0.5],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

describe('WS8 production spectral-first pipeline', () => {
	it('publishes spectral-first lanes with contract report, signed storage and receiver families', async () => {
		const fixture = await settled();
		const { outcome } = await produce(fixture, 'spectral-first');
		const published = requirePublished(outcome);
		expect(published.spectralFirst).toBe(true);
		expect(published.report.spectral).toMatchObject({
			mode: 'spectral-first',
			basisId: DEFAULT_SPECTRAL_PRODUCTION_CONTRACT.basisId,
			dimension: 3,
			measureTag: 'radiometric-extensive',
			responsePolicy: 'spectral-first-display-projection',
		});
		expect(published.report.spectral.samplingKey).not.toBeNull();
		expect(published.report.labels).toEqual(
			expect.arrayContaining([
				'spectral-first',
				'linear-spectral-first',
				'display-projection-e2',
				'receiver-family:lambert-uncoupled',
				'receiver-family-query:spectral-lambert',
			]),
		);
		expect(published.candidate.field.channelSignedness).toEqual([true, true, true]);
		expect(published.candidate.field.channelUnits).toHaveLength(3);
		expect(published.candidate.field.channelUnits).toEqual(['W', 'W', 'W']);
		expect(published.report.receiverFamilies.length).toBeGreaterThan(0);
		const qualified = published.report.receiverFamilies.filter((family) => family.qualified);
		expect(qualified.length).toBeGreaterThan(0);
		for (const family of qualified) {
			expect(['lambert-uncoupled', 'coupled-dielectric-diffuse', 'charlie-sheen-layered']).toContain(
				family.family,
			);
		}
		// The mirror caster (metalness 1) has no diffuse response to serve, so nothing is withheld.
		const mirrors = published.report.receiverFamilies.filter((family) => !family.qualified);
		expect(mirrors.length).toBeGreaterThan(0);
		for (const family of mirrors) {
			expect(family).toMatchObject({ transport: 'no-diffuse', family: null });
			expect(published.report.labels).not.toContain(
				`receiver-family-withheld:${family.materialId}`,
			);
		}
	});

	it('retains RGB strictly as a labelled comparison control', async () => {
		const fixture = await settled();
		const { outcome } = await produce(fixture, 'rgb-control');
		const published = requirePublished(outcome);
		expect(published.spectralFirst).toBe(false);
		expect(published.report.spectral).toMatchObject({
			mode: 'rgb-control',
			responsePolicy: 'rgb-comparison-control',
		});
		expect(published.report.labels).toEqual(
			expect.arrayContaining(['rgb-control', 'linear-rgb-comparison-control']),
		);
		expect(published.report.labels).not.toContain('linear-spectral-first');
		expect(published.candidate.field.channelSignedness).toEqual([false, false, false]);
	});

	it('measures spectral versus RGB transport time and retained/transient memory', async () => {
		const spectralFixture = await settled();
		const rgbFixture = await settled();
		const spectral = await produce(spectralFixture, 'spectral-first');
		const rgb = await produce(rgbFixture, 'rgb-control');
		const sp = requirePublished(spectral.outcome);
		const rc = requirePublished(rgb.outcome);
		expect(sp.report.memory).not.toBeNull();
		expect(rc.report.memory).not.toBeNull();
		const measurement = {
			spectral: {
				elapsedMs: spectral.elapsedMs,
				timingsMs: sp.report.timingsMs,
				memory: sp.report.memory,
				fieldBytes: sp.candidate.field.dimension,
			},
			rgb: {
				elapsedMs: rgb.elapsedMs,
				timingsMs: rc.report.timingsMs,
				memory: rc.report.memory,
				fieldBytes: rc.candidate.field.dimension,
			},
		};
		console.log('WS8_SPECTRAL_MEASUREMENT ' + JSON.stringify(measurement));
		// Both layouts keep three lanes with their full covariance for each lit entry.
		for (const { report } of [sp, rc]) {
			expect(report.memory!.storeMomentBytes).toBeGreaterThan(0);
			expect(report.memory!.storeMomentBytes % momentEntryBytes(3)).toBe(0);
		}
		expect(sp.report.memory!.ledgerPeakLiveCpuBytes).toBeGreaterThan(0);
		expect(rc.report.memory!.ledgerPeakLiveCpuBytes).toBeGreaterThan(0);
		expect(Number.isFinite(spectral.elapsedMs)).toBe(true);
		expect(Number.isFinite(rgb.elapsedMs)).toBe(true);
	});
});

describe('WS8 signed spectral Q response', () => {
	it('preserves signed negative lanes through the Q provider under spectral-first gating', () => {
		const fixture = makeQProviderFixture({
			fieldValues: { 'cell-a': [-0.5, 0.2, 0.1], 'cell-b': [0.3, -0.2, 0.05] },
			bounce: [-0.05, 0.02, 0.01],
		});
		const signed = {
			...fixture.field,
			channelSignedness: [true, true, true],
			channelUnits: ['W', 'W', 'W'],
		};
		const base = {
			readback: fixture.readback,
			field: signed,
			mesh: fixture.fixture.mesh,
			bindings: [fixture.fixture.binding],
			reflectance: fixture.reflectance,
			expected: fixture.expected,
		} as const;
		const hit = makeFabricatedHit([0.5, 0, 0.5], '/floor');
		const controlled = createCausticQProvider({ ...base, allowSignedResponse: true }).query(hit);
		expect(controlled.ok).toBe(true);
		if (controlled.ok) {
			expect(controlled.bounceExitance).toEqual([-0.05, 0.02, 0.01]);
			expect(controlled.localExitance[0]).toBeLessThan(0);
			expect(controlled.labels).toContain('linear-spectral-first');
			expect(controlled.labels).toContain('signed-negative-lobe-preserved');
		}
		// Legacy RGB gating still rejects signed lanes fail-closed.
		const legacy = createCausticQProvider(base).query(hit);
		expect(legacy.ok).toBe(false);
		if (!legacy.ok)
			expect(['invalid-caustic-bounce', 'q-field-cell-missing']).toContain(legacy.reason);
	});
});

describe('WS8 spectral gain reuse, replay and invalidation', () => {
	it('reuses a retained spectral field for a gain edit and invalidates it when spectral mode changes', async () => {
		const fixture = await settled();
		const capacity = createOpticalCapacity({ gpu: 16 * 1024 * 1024, cpu: 16 * 1024 * 1024 });
		const store = createCausticRelightableStore(capacity);
		const budget = { ...SMALL, maxLeaves: 512, relightTopK: 4 };
		const runWith = async (
			id: number,
			spectral: 'spectral-first' | 'rgb-control',
		) => {
			const outcome = await produceCaustic(
				fixture.world.scene,
				fixture.host,
				id,
				fixture.epoch(),
				{ ...fixture.causticJob(budget), spectral },
				() => false,
				{ capacity, relightable: store },
			);
			return requirePublished(outcome);
		};
		const first = await runWith(2, 'spectral-first');
		expect(first.report.lifecycle.relight.mode).toBe('traced');
		expect(first.report.lifecycle.relight.outcome).toBe('retained');
		expect(first.report.lifecycle.relight.forwardSkipped).toBe(false);
		const light = fixture.sources.lights.find((candidate) => candidate.kind === 'distant');
		if (!light || light.kind !== 'distant') throw new Error('missing distant source');
		(light as unknown as { irradiance: [number, number, number] }).irradiance = [
			light.irradiance[0] * 2,
			light.irradiance[1] * 2,
			light.irradiance[2] * 2,
		];
		(fixture.sources as unknown as { key: string }).key = 'edited-gain';
		const resettled = await fixture.host.run(3, fixture.epoch(), fixture.d1Job());
		expect(resettled.status).toBe('published');
		const second = await runWith(4, 'spectral-first');
		expect(second.report.lifecycle.relight.mode).toBe('recombined');
		expect(second.report.lifecycle.relight.forwardSkipped).toBe(true);
		expect(second.report.lifecycle.relight.statisticsRecomputed).toBe(true);
		expect(second.report.labels).toContain('relight-reused');
		expect(second.spectralFirst).toBe(true);
		const control = await runWith(5, 'rgb-control');
		expect(control.report.lifecycle.relight.mode).toBe('traced');
		expect(control.report.lifecycle.relight.forwardSkipped).toBe(false);
		expect(control.report.labels).not.toContain('relight-reused');
		expect(control.report.labels).toContain('relight-replay');
		expect(control.spectralFirst).toBe(false);
	});
});

describe('WS8 composition and terminal fallback', () => {
	it('keeps signed linear channels and exposes labelled display projection', () => {
		const result = composeCausticSample({
			ordinary: [0.5, 0.25, 0.125],
			eye: eyeSample({ retainedQ: [-0.2, 0.4, 0.6] }),
			d1: 'available',
			spectralFirst: true,
		});
		expect(result.channels.retainedQ).toEqual([-0.2, 0.4, 0.6]);
		expect(result.coverage.labels).toEqual(
			expect.arrayContaining(['linear-spectral-first', 'signed-negative-lobe-preserved']),
		);
		expect(result.display?.kind).toBe('display-projection-e2');
		expect(result.display?.linearChannelsSigned).toBe(true);
	});

	it('matches neutral parity for nonnegative channels and projects once at display', () => {
		const result = composeCausticSample({
			ordinary: [0.5, 0.25, 0.125],
			eye: eyeSample({ retainedQ: [0.2, 0.4, 0.6], explicitU: [0.05, 0.1, 0.15] }),
			d1: 'available',
			spectralFirst: true,
		});
		expect(result.channels.combined).toEqual([0.75, 0.75, 0.875]);
		expect(result.display?.displayRgb).toEqual(result.channels.combined);
		expect(result.additive.ok).toBe(true);
		expect(result.additive.maxError).toBe(0);
	});

	it('composes an explicitly labelled unqualified terminal fallback only under spectral-first', () => {
		const terminal = eyeSample({
			qualified: true,
			fallback: { explicitU: true, g3Only: false, terminal: true, labels: ['terminal-approximation'] },
			termination: {
				reason: 'depth-cap',
				order: 6,
				label: 'eye-depth-cap',
				terminalApproximation: true,
				omittedMassBound: 0.01,
			},
		});
		const accepted = composeCausticSample({
			ordinary: [0.5, 0.25, 0.125],
			eye: terminal,
			d1: 'available',
			spectralFirst: true,
		});
		expect(accepted.coverage.labels).toEqual(
			expect.arrayContaining(['terminal-fallback', 'terminal-approximation-composed']),
		);
		expect(accepted.qualified).toBe(false);
		expect(accepted.causticQualified).toBe(false);
		expect(accepted.channels.retainedQ).toEqual([0.2, 0.4, 0.6]);
		expect(accepted.channels.explicitU).toEqual([0.05, 0.1, 0.15]);
		expect(accepted.channels.combined).toEqual([0.75, 0.75, 0.875]);
		expect(accepted.additive.ok).toBe(true);

		const legacy = composeCausticSample({
			ordinary: [0.5, 0.25, 0.125],
			eye: terminal,
			d1: 'available',
		});
		expect(legacy.fallback).toBe('ordinary-only');
		expect(legacy.channels.combined).toEqual([0.5, 0.25, 0.125]);
		expect(legacy.coverage.labels).toContain('refused-path');
		expect(legacy.coverage.labels).not.toContain('terminal-approximation-composed');
	});
});

describe('WS8 accepted Stage 4c receiver families', () => {
	it('classifies and validates the three accepted production families', () => {
		const coupled: SurfaceShading = { ...LAMBERT, f0: [0.04, 0.04, 0.04], clearcoat: 0.5 };
		const charlie: SurfaceShading = { ...LAMBERT, sheen: [0.1, 0.1, 0.1], sheenRoughness: 0.5 };
		expect(classifyProductionReceiverFamily(LAMBERT)).toMatchObject({
			family: 'lambert-uncoupled',
			class: 'Q',
			query: 'spectral-lambert',
		});
		expect(classifyProductionReceiverFamily(coupled)).toMatchObject({
			family: 'coupled-dielectric-diffuse',
			class: 'U',
			query: 'coupled-dielectric-diffuse',
		});
		expect(classifyProductionReceiverFamily(charlie)).toMatchObject({
			family: 'charlie-sheen-layered',
			class: 'U',
			query: 'charlie-sheen-layered',
		});
		for (const shading of [LAMBERT, coupled, charlie]) {
			const descriptor = productionReceiverDescriptor({ id: 'material-1', shading });
			expect(descriptor.family).toBe(classifyProductionReceiverFamily(shading)!.family);
		}
		const report = reportProductionReceiverFamilies([
			['floor', LAMBERT],
			['coat', coupled],
			['cloth', charlie],
		]);
		expect(report.map((entry) => entry.family)).toEqual([
			'lambert-uncoupled',
			'coupled-dielectric-diffuse',
			'charlie-sheen-layered',
		]);
		expect(report.every((entry) => entry.descriptorValid)).toBe(true);
		// Lambert Q stays on its radiative-transfer path; accepted Stage 4c U
		// families are wired through the explicit-U transport: moments when the response
		// factors into arrival and exit, single deposits when it does not.
		expect(report[0]).toMatchObject({ qualified: true, transport: 'lambert-q-rho' });
		expect(report[1]).toMatchObject({
			qualified: true,
			transport: 'exact-u-moments',
			reason: null,
		});
		expect(report[2]).toMatchObject({
			qualified: true,
			transport: 'exact-u-events',
			reason: null,
		});
		expect(report[1]!.labels).toContain('receiver-family-descriptor-valid');
		expect(report[1]!.labels).toContain('receiver-family-transport:exact-u-moments');
		// A pure metal has no diffuse response; a value outside the model is withheld.
		const [metallic, invalid] = reportProductionReceiverFamilies([
			['metal', { ...coupled, metalness: 1, rho: [0, 0, 0] }],
			['invalid', { ...coupled, metalness: 1.5 }],
		]);
		expect(metallic).toMatchObject({
			qualified: false,
			transport: 'no-diffuse',
			reason: 'no-diffuse-response',
		});
		expect(invalid).toMatchObject({ qualified: false, transport: 'not-wired' });
		expect(invalid!.reason).toContain('metalness');
		expect(invalid!.labels).toContain('receiver-family-withheld');
	});
});


type UProductionCase = {
	readonly name: string;
	readonly family: 'coupled-dielectric-diffuse' | 'charlie-sheen-layered';
	readonly transport: 'exact-u-moments' | 'exact-u-events';
	readonly shading: SurfaceShading;
};

const U_PRODUCTION_CASES: readonly UProductionCase[] = [
	{
		name: 'coupled-dielectric-diffuse',
		family: 'coupled-dielectric-diffuse',
		transport: 'exact-u-moments',
		shading: { ...COUPLED_SHADING, rho: [0.55, 0.42, 0.3] } as SurfaceShading,
	},
	{
		name: 'charlie-sheen-layered',
		family: 'charlie-sheen-layered',
		transport: 'exact-u-events',
		shading: { ...CHARLIE_SHADING, rho: [0.35, 0.3, 0.25] } as SurfaceShading,
	},
];

async function produceUProduction(
	fixture: Fixture,
	shading: SurfaceShading,
	spectral: 'spectral-first' | 'rgb-control',
): Promise<{
	readonly published: Published;
	readonly floorId: string;
	readonly store: NonNullable<Published['candidate']['uStore']>;
	readonly runtime: ReturnType<typeof buildCausticTraceRuntime>;
	readonly publication: Extract<ReturnType<typeof buildCausticPublication>, { ok: true }>['publication'];
}> {
	const job = fixture.causticJob(SMALL);
	const floorId = fixture.shading[0]![0];
	const shaded = job.shading.map(([id, surface]) =>
		id === floorId ? ([id, shading] as [string, SurfaceShading]) : ([id, surface] as [string, SurfaceShading]),
	);
	const outcome = await produceCaustic(
		fixture.world.scene,
		fixture.host,
		3,
		fixture.epoch(),
		{ ...job, shading: shaded, spectral },
		() => false,
		{},
	);
	const published = requirePublished(outcome);
	const store = published.candidate.uStore;
	if (!store) throw new Error(`production U store missing: ${JSON.stringify(published.report.labels)}`);
	const reflectance = new Map<string, { readonly rho: [number, number, number] }>();
	for (const [id, entry] of published.reflectance) {
		reflectance.set(id, { rho: [entry.rho[0], entry.rho[1], entry.rho[2]] });
	}
	const identity: CausticPresentationIdentity = {
		surface: 'stage',
		viewKey: `ws8-prod-u-${spectral}`,
		width: 64,
		height: 48,
		sceneRevision: 'ws8-prod-u-revision',
		dependencies: {
			lensPresent: true,
			roughness: published.maxCasterRoughness,
			sizeM: published.report.cellSizeM ?? 0.25,
			spectrumKey: published.sourcesKey,
			...(published.casterKey ? { casterKey: published.casterKey } : {}),
		},
		expected: published.identity,
		reflectance,
		...(published.candidate.uExpectedIdentity
			? { uExpectedIdentity: published.candidate.uExpectedIdentity }
			: {}),
		...(published.spectralFirst === true ? { spectralFirst: true } : {}),
	};
	const built = buildCausticPublication(
		{
			readback: published.candidate.readback,
			field: published.candidate.field,
			mesh: published.candidate.mesh,
			bindings: published.candidate.bindings,
			uStore: store,
			...(published.spectralFirst === true ? { spectralFirst: true } : {}),
		},
		identity,
	);
	if (!built.ok) throw new Error(`publication withheld: ${built.reason}`);
	const runtime = buildCausticTraceRuntime(structuredClone(built.publication.trace));
	if (!runtime.uStore || !runtime.uPointResolver)
		throw new Error('production trace runtime has no wired U resolver');
	return { published, floorId, store, runtime, publication: built.publication };
}

function productionUProbe(
	fixture: Fixture,
	published: Published,
	store: NonNullable<Published['candidate']['uStore']>,
	runtime: ReturnType<typeof buildCausticTraceRuntime>,
): {
	readonly leaf: UReceiverTableLeaf;
	readonly origin: [number, number, number];
	readonly direction: [number, number, number];
	readonly hit: Extract<Awaited<ReturnType<typeof queryOpticalScene>>, { status: 'hit' }>['hit'];
	readonly woL: Vec3;
} {
	const mesh = published.candidate.mesh;
	const resolvePoint = runtime.uPointResolver!.resolve;
	for (const leafId of store.table!.leafIds) {
		const leaf = findUReceiverTableLeaf(store.table!, leafId)!;
		const cell = mesh.cells.find((candidate) => candidate.cellId === leafId);
		if (!leaf.lit || cell?.chart.kind !== 's1-chart') continue;
		const { chartId } = cell.chart;
		const binding = published.candidate.bindings.find(
			(candidate) => candidate.chartId === chartId && candidate.path === cell.occurrencePath,
		);
		if (!binding) continue;
		const centroid = polygonCentroid(cell.polygon);
		const frame = binding.frame;
		const world: [number, number, number] = [
			frame.origin[0] + frame.uAxis[0] * centroid[0] + frame.vAxis[0] * centroid[1],
			frame.origin[1] + frame.uAxis[1] * centroid[0] + frame.vAxis[1] * centroid[1],
			frame.origin[2] + frame.uAxis[2] * centroid[0] + frame.vAxis[2] * centroid[1],
		];
		const origin: [number, number, number] = [world[0], world[1] + 1.5, world[2]];
		const direction: [number, number, number] = [0, -1, 0];
		const queried = queryOpticalScene(fixture.world.scene, {
			kind: 'nearest',
			ray: { origin, direction, mip: 0 },
		});
		if (queried.status !== 'hit') continue;
		const hit = queried.hit;
		const point = resolvePoint(hit);
		if (!point || point.leafId !== leafId || point.side !== leaf.side) continue;
		const ns: Vec3 = [hit.shading.normal[0], hit.shading.normal[1], hit.shading.normal[2]];
		const [tx, bx] = tangentFrame(ns);
		const woL = toLocal(neg(direction), tx, bx, ns);
		if (!(woL[2] > 0)) continue;
		return { leaf, origin, direction, hit, woL };
	}
	throw new Error('no positive production U leaf reachable by an optical eye ray');
}

function constantEyeSampler(value = 0.99) {
	return {
		next() {
			return value;
		},
		get dimension() {
			return 0;
		},
	};
}

describe('WS8 production explicit-U receiver responses', () => {
	for (const receiverCase of U_PRODUCTION_CASES) {
		it(`transports ${receiverCase.name} spectral-first light through eye transport and publication`, async () => {
			const fixture = await settled();
			const { published, floorId, store, runtime, publication } = await produceUProduction(
				fixture,
				receiverCase.shading,
				'spectral-first',
			);
			expect(published.report.labels).toContain('u-store-built');
			expect(published.report.labels).toContain(
				`u-receiver-transport:${receiverCase.transport}`,
			);
			expect(published.report.labels).toEqual(
				expect.arrayContaining([
					`receiver-family:${receiverCase.family}`,
					`receiver-family-transport:${receiverCase.transport}`,
				]),
			);
			const family = published.report.receiverFamilies.find(
				(candidate) => candidate.materialId === floorId,
			);
			expect(family).toMatchObject({
				family: receiverCase.family,
				class: 'U',
				qualified: true,
				descriptorValid: true,
				transport: receiverCase.transport,
				reason: null,
			});
			expect(published.candidate.uExpectedIdentity).toEqual(store.identity);
			expect(published.report.memory!.uStoreBytes).toBeGreaterThan(0);
			expect(published.report.memory!.uStoreEvents).toBeGreaterThan(0);
			expect(published.report.memory!.uStoreWithheldReason).toBeNull();
			expect(published.report.variability).not.toBeNull();
			expect(Number.isFinite(published.report.variability!.meanFluxRelativeSe)).toBe(true);
			expect(store.identity.snapshotKey).toBe(published.identity.snapshotKey);
			expect(store.identity.partitionGeneration).toBe(published.identity.partitionGeneration);
			expect(publication.labels).toEqual(
				expect.arrayContaining(['u-store-bound', 'linear-spectral-first']),
			);
			expect(runtime.uStore!.identity).toEqual(store.identity);
			const probe = productionUProbe(fixture, published, store, runtime);
			const ctx: EyeTransportContext = {
				scene: fixture.world.scene,
				shading: new Map<string, SurfaceShading>(fixture.shading).set(floorId, receiverCase.shading),
				fog: [],
				medium: null,
			};
			const sample = traceEyePathSample({
				ctx,
				origin: probe.origin,
				direction: probe.direction,
				sampler: constantEyeSampler(0.99),
				pixelOwner: `ws8-prod-${receiverCase.name}`,
				qProvider: runtime.provider,
				uStore: runtime.uStore!,
				uPointResolver: runtime.uPointResolver!.resolve,
				uExpectedIdentity: runtime.uStore!.identity,
			});
			expect(sample.ok).toBe(true);
			expect(sample.qualified).toBe(true);
			const contribution = sample.contributions.find(
				(candidate) => candidate.tag.owner === 'explicit-U' && candidate.tag.term === 'U',
			);
			expect(contribution).toBeDefined();
			if (!contribution) throw new Error('missing explicit-U contribution');
			expect(contribution.tag.authority).toBe('g4-explicit-u');
			expect(contribution.tag.responseClass).toBe('U');
			expect(contribution.tag.side).toBe(probe.leaf.side);
			expect(contribution.tag.eventIds.length).toBeGreaterThan(0);
			// `u-receiver-table.test.ts` holds the table to the exact events; here the eye must
			// carry that answer through the published copy unchanged.
			const { rgb, incidentPower } = evaluateUReceiverTable(
				store.table!,
				probe.leaf.index,
				store.table!.sourceIds.indexOf(contribution.tag.sourceId!),
				probe.woL,
			);
			expect(incidentPower).toBeGreaterThan(0);
			for (let channel = 0; channel < 3; channel += 1) {
				expect(contribution.tag.response[channel]).toBeCloseTo(rgb[channel]!, 12);
				expect(contribution.tag.rgb[channel]).toBeCloseTo(rgb[channel]!, 12);
			}
			expect(sample.ownership.explicitU).toEqual(contribution.tag.rgb);
			expect(sample.ownership.retainedQ).toEqual([0, 0, 0]);
		});
	}

	it('withholds RGB-control U events when the independent incident-power moment is absent', async () => {
		const fixture = await settled();
		const receiverCase = U_PRODUCTION_CASES[0]!;
		const job = fixture.causticJob(SMALL);
		const floorId = fixture.shading[0]![0];
		const shaded = job.shading.map(([id, surface]) =>
			id === floorId
				? ([id, receiverCase.shading] as [string, SurfaceShading])
				: ([id, surface] as [string, SurfaceShading]),
		);
		const outcome = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			3,
			fixture.epoch(),
			{ ...job, shading: shaded, spectral: 'rgb-control' },
			() => false,
			{},
		);
		const published = requirePublished(outcome);
		expect(published.spectralFirst).toBe(false);
		expect(published.candidate.uStore).toBeUndefined();
		expect(published.report.memory!.uStoreBytes).toBe(0);
		expect(published.report.memory!.uStoreWithheldReason).toBe(
			'u-store-independent-power-unavailable',
		);
		expect(published.report.labels).toContain('u-store-withheld');
		expect(published.report.labels).toContain(
			'u-store-withheld:u-store-independent-power-unavailable',
		);
	});

	it('consumes the published production U store through the trace host G4 channel', async () => {
		const fixture = await settled();
		const receiverCase = U_PRODUCTION_CASES[0]!;
		const { published, floorId, store, runtime, publication } = await produceUProduction(
			fixture,
			receiverCase.shading,
			'spectral-first',
		);
		const probe = productionUProbe(fixture, published, store, runtime);
		const worldPoint: [number, number, number] = [
			probe.origin[0],
			probe.origin[1] - 1.5,
			probe.origin[2],
		];
		const camera = new PerspectiveCamera(45, 1, 0.01, 10);
		camera.position.set(worldPoint[0], worldPoint[1] + 0.35, worldPoint[2]);
		camera.lookAt(worldPoint[0], worldPoint[1], worldPoint[2]);
		camera.updateMatrixWorld(true);
		camera.updateProjectionMatrix();
		const job = fixture.causticJob(SMALL);
		const shaded = job.shading.map(([id, surface]) =>
			id === floorId
				? ([id, receiverCase.shading] as [string, SurfaceShading])
				: ([id, surface] as [string, SurfaceShading]),
		);
		const reflectanceJson = JSON.stringify(
			shaded.map(([id, surface]) => [id, { rho: [...surface.rho] }]),
		);
		const host = createTraceHost(fixture.world.scene, () => ({
			closure: { patches: shaded.length, radiance: () => [0, 0, 0] },
			reflectance: reflectanceJson,
		}));
		const outcome = await host.run(
			7,
			fixture.epoch(),
			{
				view: {
					key: 'ws8-prod-u-host',
					width: 9,
					height: 9,
					inverseProjection: camera.projectionMatrixInverse.elements.slice(),
					world: camera.matrixWorld.elements.slice(),
				},
				sources: fixture.sources,
				shading: shaded,
				passes: [1],
				caustic: structuredClone(publication.trace),
			},
			() => {},
		);
		expect(outcome.status).toBe('pass');
		if (outcome.status !== 'pass' || !outcome.pass.g4) return;
		expect(outcome.pass.g4.ownedPixels).toBeGreaterThan(0);
		expect(outcome.pass.g4.refusedPixels).toBe(0);
		expect(outcome.pass.g4.coverage.refusedPath).toBe(false);
		expect(outcome.pass.g4.labels).not.toContain('refused-path');
		expect(outcome.pass.g4.labels).not.toContain('missing-response:u-response-unavailable');
		expect(outcome.pass.g4.labels).toEqual(
			expect.arrayContaining(['exact-u-moments', 'linear-spectral-first']),
		);
		const explicitU = outcome.pass.g4.channels.explicitU;
		let magnitude = 0;
		for (let i = 0; i < explicitU.length; i += 3) {
			magnitude +=
				Math.abs(explicitU[i]!) + Math.abs(explicitU[i + 1]!) + Math.abs(explicitU[i + 2]!);
		}
		expect(magnitude).toBeGreaterThan(0);
	});

	it('rejects stale U identity and relights U with the field it belongs to', async () => {
		const fixture = await settled();
		const receiverCase = U_PRODUCTION_CASES[0]!;
		const { published, floorId, store } = await produceUProduction(
			fixture,
			receiverCase.shading,
			'spectral-first',
		);
		const reflectance = new Map(
			published.reflectance.map(([id, entry]) => [id, { rho: [...entry.rho] as [number, number, number] }]),
		);
		const identity: CausticPresentationIdentity = {
			surface: 'stage',
			viewKey: 'ws8-prod-u-stale',
			width: 64,
			height: 48,
			sceneRevision: 'ws8-prod-u-revision',
			dependencies: {
				lensPresent: true,
				roughness: published.maxCasterRoughness,
				sizeM: published.report.cellSizeM ?? 0.25,
				spectrumKey: published.sourcesKey,
				...(published.casterKey ? { casterKey: published.casterKey } : {}),
			},
			expected: published.identity,
			reflectance,
			uExpectedIdentity: {
				...store.identity,
				materialGeneration: 'stale-material-generation',
			},
			spectralFirst: true,
		};
		const stale = buildCausticPublication(
			{
				readback: published.candidate.readback,
				field: published.candidate.field,
				mesh: published.candidate.mesh,
				bindings: published.candidate.bindings,
				uStore: store,
				spectralFirst: true,
			},
			identity,
		);
		expect(stale.ok).toBe(false);
		if (!stale.ok) {
			expect(stale.reason).toBe('u-store-identity-mismatch');
			expect(stale.labels).toContain('stale-u-identity');
		}
		// A gain edit scales the same incident light, for U exactly as for Q.
		const capacity = createOpticalCapacity({ gpu: 16 * 1024 * 1024, cpu: 16 * 1024 * 1024 });
		const relightStore = createCausticRelightableStore(capacity);
		const job = fixture.causticJob({ ...SMALL, maxLeaves: 512, relightTopK: 4 });
		const shaded = job.shading.map(([id, surface]) =>
			id === floorId
				? ([id, receiverCase.shading] as [string, SurfaceShading])
				: ([id, surface] as [string, SurfaceShading]),
		);
		const first = requirePublished(
			await produceCaustic(
				fixture.world.scene,
				fixture.host,
				4,
				fixture.epoch(),
				{ ...job, shading: shaded, spectral: 'spectral-first' },
				() => false,
				{ capacity, relightable: relightStore },
			),
		);
		expect(first.report.lifecycle.relight.outcome).toBe('retained');
		const light = fixture.sources.lights.find((candidate) => candidate.kind === 'distant');
		if (!light || light.kind !== 'distant') throw new Error('missing distant source');
		(light as unknown as { irradiance: [number, number, number] }).irradiance = [
			light.irradiance[0] * 2,
			light.irradiance[1] * 2,
			light.irradiance[2] * 2,
		];
		(fixture.sources as unknown as { key: string }).key = 'ws8-u-edited-gain';
		expect((await fixture.host.run(5, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const again = requirePublished(
			await produceCaustic(
				fixture.world.scene,
				fixture.host,
				6,
				fixture.epoch(),
				{ ...job, shading: shaded, spectral: 'spectral-first' },
				() => false,
				{ capacity, relightable: relightStore },
			),
		);
		expect(again.report.lifecycle.relight.mode).toBe('recombined');
		expect(again.report.lifecycle.relight.forwardSkipped).toBe(true);
		expect(again.report.labels).toEqual(expect.arrayContaining(['relight-reused', 'u-store-relit']));
		const firstStore = first.candidate.uStore!;
		const againStore = again.candidate.uStore!;
		expect(again.report.memory!.uStoreBytes).toBe(first.report.memory!.uStoreBytes);
		expect(againStore.identity.fieldGeneration).not.toBe(firstStore.identity.fieldGeneration);
		expect(again.candidate.uExpectedIdentity).toEqual(againStore.identity);
		const source = firstStore.table!.sourceIds.findIndex((id) => id.includes(light.key));
		expect(source).toBeGreaterThanOrEqual(0);
		const sum = (candidate: typeof firstStore) =>
			candidate.table!.leafIds.reduce(
				(total, _, leaf) =>
					total + evaluateUReceiverTable(candidate.table!, leaf, source, [0, 0, 1]).rgb[1],
				0,
			);
		expect(sum(firstStore)).toBeGreaterThan(0);
		expect(sum(againStore) / sum(firstStore)).toBeCloseTo(2, 12);
	});

	it('drops only U light when memory runs out, and leaves nothing behind when stopped', async () => {
		const fixture = await settled();
		const floorId = fixture.shading[0]![0];
		const job = fixture.causticJob(SMALL);
		const shaded = job.shading.map(([id, surface]) =>
			id === floorId
				? ([id, U_PRODUCTION_CASES[0]!.shading] as [string, SurfaceShading])
				: ([id, surface] as [string, SurfaceShading]),
		);
		const limit = 64 * 2 ** 20;
		let id = 10;
		/** One update with `free` bytes left over by the rest of the editor. */
		const run = async (free: number, stopIn?: string) => {
			const capacity = createOpticalCapacity({ gpu: 16 * 2 ** 20, cpu: limit });
			const rest = capacity.reserve('rest-of-the-editor', { gpu: 0, cpu: limit - free });
			if (!rest) throw new Error('the rest of the editor does not fit');
			let stop = false;
			const outcome = await produceCaustic(
				fixture.world.scene,
				fixture.host,
				id++,
				fixture.epoch(),
				{ ...job, shading: shaded, spectral: 'spectral-first' },
				() => stop,
				{ capacity, onPhase: (phase) => void (stop ||= phase === stopIn) },
			);
			const { peak, used, owners } = capacity.stats();
			// How the cells were cut is kept for the next World as long as nobody needs the room.
			const yielding = owners['g4-receiver-cuts']?.cpu ?? 0;
			return {
				outcome,
				peak: peak.cpu - yielding - (limit - free),
				used: used.cpu - (limit - free),
			};
		};
		const roomy = await run(limit / 4);
		const full = requirePublished(roomy.outcome);
		expect(full.candidate.uStore).not.toBeNull();

		const tight = await run(roomy.peak - 1);
		const without = requirePublished(tight.outcome);
		expect(without.candidate.uStore ?? null).toBeNull();
		expect(without.report.labels).toContain('u-store-withheld:u-store-capacity');
		expect(without.report.memory).toMatchObject({
			uStoreBytes: 0,
			uStoreWithheldReason: 'u-store-capacity',
		});
		// The refused bytes were never held, and Q light does not depend on them.
		expect(tight.peak).toBeLessThan(roomy.peak);
		expect(without.candidate.field.cellIds.length).toBeGreaterThan(0);
		expect(without.candidate.field.cells).toEqual(full.candidate.field.cells);

		for (const phase of ['forward', 'reconstruction']) {
			const stopped = await run(limit / 4, phase);
			expect(stopped.outcome.status).toBe('cancelled');
			expect(stopped.used).toBe(0);
		}
	}, 60_000);

	it('resolves a worker-resident U store and expected identity through the generation store', async () => {
		const fixture = await settled();
		const receiverCase = U_PRODUCTION_CASES[0]!;
		const { published, floorId, store, runtime, publication } = await produceUProduction(
			fixture,
			receiverCase.shading,
			'spectral-first',
		);
		expect(publication.trace.uExpectedIdentity).toEqual(store.identity);
		const generationStore = createCausticGenerationStore();
		try {
			const descriptor = generationStore.install(published, fixture.epoch());
			expect(descriptor.uExpectedIdentity).toEqual(store.identity);
			expect(descriptor.residentBytes).toBeGreaterThan(published.report.memory!.uStoreBytes);
			const reflectance = new Map(
				published.reflectance.map(([id, entry]) => [
					id,
					{ rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as [number, number, number] },
				]),
			);
			const identity: CausticPresentationIdentity = {
				surface: 'stage',
				viewKey: 'ws8-resident-u',
				width: 64,
				height: 48,
				sceneRevision: 'ws8-resident-u-revision',
				dependencies: {
					lensPresent: true,
					roughness: published.maxCasterRoughness,
					sizeM: published.report.cellSizeM ?? 0.25,
					spectrumKey: published.sourcesKey,
					...(published.casterKey ? { casterKey: published.casterKey } : {}),
				},
				expected: published.identity,
				reflectance,
				spectralFirst: true,
			};
			const resident = buildCausticPublication({ generation: descriptor }, identity);
			expect(resident.ok).toBe(true);
			if (!resident.ok) return;
			expect(resident.publication.trace.contract).toBe(CAUSTIC_TRACE_REFERENCE_CONTRACT);
			expect(resident.publication.labels).toEqual(
				expect.arrayContaining(['u-store-bound', 'linear-spectral-first']),
			);
			const reference = resident.publication.trace;
			if (reference.contract !== CAUSTIC_TRACE_REFERENCE_CONTRACT) return;
			expect(reference.uExpectedIdentity).toEqual(store.identity);
			const resolved = generationStore.resolve(reference, fixture.epoch());
			expect(resolved.ok).toBe(true);
			if (!resolved.ok) return;
			expect(resolved.runtime.uStore).not.toBeNull();
			const probe = productionUProbe(fixture, published, store, runtime);
			const ctx: EyeTransportContext = {
				scene: fixture.world.scene,
				shading: new Map<string, SurfaceShading>(fixture.shading).set(
					floorId,
					receiverCase.shading,
				),
				fog: [],
				medium: null,
			};
			const sample = traceEyePathSample({
				ctx,
				origin: probe.origin,
				direction: probe.direction,
				sampler: constantEyeSampler(0.99),
				pixelOwner: 'ws8-resident-u',
				qProvider: resolved.runtime.provider,
				uStore: resolved.runtime.uStore!,
				uPointResolver: resolved.runtime.uPointResolver!.resolve,
				uExpectedIdentity: reference.uExpectedIdentity!,
			});
			expect(sample.ok).toBe(true);
			const contribution = sample.contributions.find(
				(candidate) => candidate.tag.owner === 'explicit-U',
			);
			expect(contribution).toBeDefined();
			if (contribution) {
				const { rgb } = evaluateUReceiverTable(
					store.table!,
					probe.leaf.index,
					store.table!.sourceIds.indexOf(contribution.tag.sourceId!),
					probe.woL,
				);
				for (let channel = 0; channel < 3; channel += 1)
					expect(contribution.tag.response[channel]).toBeCloseTo(rgb[channel]!, 12);
			}
		} finally {
			generationStore.dispose();
		}
	});
});

const CAUCHY_RECIPE: OpticalSolidDescriptor = {
	transmittance: [0.9, 0.8, 0.7],
	distance: 1,
	refraction: { kind: 'cauchy', a: 1.49, b: 0.008 },
	roughness: 0,
};

/** Independent unpolarized Fresnel reflectance. */
function ws8Fresnel(cosI: number, n1: number, n2: number): number {
	const sinT2 = (n1 / n2) ** 2 * (1 - cosI * cosI);
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
	const rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
	return (rs * rs + rp * rp) / 2;
}

/** Independent normal-incidence Cauchy slab transmittance at one wavelength. */
function cauchySlabTransmission(wavelengthNm: number, thicknessM = 0.4): number {
	const n = cauchyRefractiveIndex(wavelengthNm, { A: 1.49, B: 8000 });
	const fresnel = ws8Fresnel(1, 1, n);
	const filter = upsample(CAUCHY_RECIPE.transmittance, wavelengthNm);
	return (1 - fresnel) ** 2 * filter ** (thicknessM / CAUCHY_RECIPE.distance);
}

describe('WS8 wavelength-dependent chord and D1 transport', () => {
	it('matches an independent Cauchy/Fresnel/Beer reference at monochromatic and dual-lane wavelengths', async () => {
		const glass = createOpticalSolidMaterial(CAUCHY_RECIPE);
		(glass as { uuid: string }).uuid = 'ws8-cauchy-glass';
		const slab = new Mesh(new BoxGeometry(0.4, 2, 2), glass);
		slab.uuid = 'ws8-cauchy-slab';
		const world = opticalWorld([slab]);
		await world.install();
		const query = {
			kind: 'incident' as const,
			ray: {
				origin: [-2, 0.73, 0.41] as [number, number, number],
				direction: [1, 0, 0] as [number, number, number],
				mip: 0 as const,
				blockBackfaces: true,
			},
			dielectrics: 'chord' as const,
		};
		const rgb = queryOpticalScene(world.scene, query);
		if (rgb.status !== 'incident') throw new Error('expected RGB chord incident');
		expect(rgb.dielectric?.spectral).toBeUndefined();
		for (const wavelengthNm of [430, 550, 680]) {
			const mono = queryOpticalScene(world.scene, {
				...query,
				spectral: { kind: 'monochromatic', wavelengthNm },
			});
			if (mono.status !== 'incident') throw new Error('expected monochromatic chord incident');
			const expected = cauchySlabTransmission(wavelengthNm);
			expect(mono.transmission[0]).toBeCloseTo(expected, 7);
			expect(mono.transmission[1]).toBeCloseTo(expected, 7);
			expect(mono.transmission[2]).toBeCloseTo(expected, 7);
			expect(mono.dielectric?.spectral).toMatchObject({
				kind: 'monochromatic',
				wavelengthNm,
			});
			if (mono.dielectric?.spectral?.kind === 'monochromatic') {
				expect(mono.dielectric.spectral.transmission).toBeCloseTo(expected, 7);
			}
		}
		const dual = queryOpticalScene(world.scene, {
			...query,
			spectral: { kind: 'dual-lane' },
		});
		if (dual.status !== 'incident') throw new Error('expected dual-lane chord incident');
		const info = dual.dielectric?.spectral;
		if (!info || info.kind !== 'dual-lane') throw new Error('expected dual-lane spectral info');
		expect(info.quadrature).toBe('composite-gauss-legendre-8x5');
		expect(info.nodeCount).toBe(40);
		expect(info.nodeWavelengthsNm).toHaveLength(40);
		for (let i = 0; i < info.nodeCount; i++) {
			const wavelengthNm = info.nodeWavelengthsNm[i]!;
			expect(info.nodeTransmissions[i]!).toBeCloseTo(cauchySlabTransmission(wavelengthNm), 6);
		}
		// Independent composite Gauss–Legendre diagonal dual-lane reference.
		for (let k = 0; k < 3; k++) {
			const numerator = compositeGaussLegendre(
				(wavelengthNm) =>
					basis(wavelengthNm)[k]! * projection(wavelengthNm)[k]! * cauchySlabTransmission(wavelengthNm),
				{ maxPanelNm: 0.25 },
			);
			const norm = compositeGaussLegendre(
				(wavelengthNm) => basis(wavelengthNm)[k]! * projection(wavelengthNm)[k]!,
				{ maxPanelNm: 0.25 },
			);
			const expectedLane = numerator / norm;
			expect(Math.abs(info.laneWeights[k]! / expectedLane - 1)).toBeLessThan(1e-5);
			expect(info.laneWeights[k]!).toBeGreaterThan(0);
		}
		const power = independentSpectralReference(cauchySlabTransmission, { maxPanelNm: 0.25 });
		expect(info.scalarTransmission).toBeCloseTo(power.radiometricPower / 400, 5);
		// Normal dispersion orders transmission: shorter wavelength has higher
		// refractive index and Fresnel loss (and more blue absorption).
		expect(cauchySlabTransmission(430)).toBeLessThan(cauchySlabTransmission(680));
		expect(info.nodeTransmissions[0]!).toBeLessThan(info.nodeTransmissions[info.nodeCount - 1]!);
	});

	it('evaluates coloured glass, a tinted sheet and haze at every node from one trace', async () => {
		const recipe = (refraction: OpticalSolidDescriptor['refraction']) => {
			const glass = createOpticalSolidMaterial({ ...CAUCHY_RECIPE, refraction });
			const slab = new Mesh(new BoxGeometry(0.4, 2, 2), glass);
			slab.rotation.z = 0.3;
			return opticalWorld([slab]);
		};
		const query = {
			kind: 'incident' as const,
			ray: { origin: [-2, 0.13, 0.11] as Vec3, direction: [1, 0, 0] as Vec3, mip: 0 as const, far: 6 },
			dielectrics: 'chord' as const,
			extinction: [0.02, 0.05, 0.09] as Vec3,
		};
		const world = recipe({ kind: 'constant', ior: 1.52 });
		await world.install();
		const dual = queryOpticalScene(world.scene, { ...query, spectral: { kind: 'dual-lane' } });
		if (dual.status !== 'incident') throw new Error(`expected a chord: ${JSON.stringify(dual)}`);
		const info = dual.dielectric?.spectral;
		if (info?.kind !== 'dual-lane') throw new Error('expected dual-lane spectral info');
		info.nodeWavelengthsNm.forEach((wavelengthNm, i) => {
			const mono = queryOpticalScene(world.scene, {
				...query,
				spectral: { kind: 'monochromatic', wavelengthNm },
			});
			if (mono.status !== 'incident') throw new Error('expected a monochromatic chord');
			expect(info.nodeTransmissions[i]! / mono.transmission[0]!).toBeCloseTo(1, 12);
		});
	});

	it('adds spectral weights only to chords that end on a patch, without recasting', async () => {
		const glass = createOpticalSolidMaterial(CAUCHY_RECIPE);
		const world = opticalWorld([new Mesh(new BoxGeometry(0.4, 2, 2), glass)]);
		await world.install();
		const row = emptyRow('ws8-complete');
		row.cast = row.stored = 3;
		row.target = Int32Array.from([0, -1, 0]);
		row.chord = Uint8Array.from([1, 1, 0]);
		row.origin = Float32Array.from([-2, 0.13, 0.11, -2, 0.13, 0.11, -2, 0.13, 0.11]);
		row.direction = Float32Array.from([1, 0, 0, 1, 0, 0, 1, 0, 0]);
		row.transmission = Float32Array.from([0.8, 0.7, 0.6, 0, 0, 0, 0, 0, 0]);
		const work = { rays: 0, triangles: 0, uncertain: 0 } as CastWork;
		for (const _ of completeSpectralChords(world.scene, [row], work)) void _;
		expect([...row.spectralChord]).toEqual([1, 0, 0]);
		expect(work).toMatchObject({ rays: 0, spectralChords: 1 });
		for (let c = 0; c < 3; c++) expect(row.chordSpectral[c]).not.toBe(row.transmission[c]);
		for (const _ of completeSpectralChords(world.scene, [row], work)) void _;
		expect(work.spectralChords).toBe(1);
	});

	it('retains dual-lane chord weights and builds spectral operator and gather weights', async () => {
		const glass = createOpticalSolidMaterial(CAUCHY_RECIPE);
		(glass as { uuid: string }).uuid = 'ws8-d1-cauchy-glass';
		const slab = new Mesh(new BoxGeometry(0.4, 2, 2), glass);
		slab.uuid = 'ws8-d1-cauchy-slab';
		const world = opticalWorld([slab]);
		await world.install();
		const result = queryOpticalScene(world.scene, {
			kind: 'incident',
			ray: {
				origin: [-2, 0.73, 0.41],
				direction: [1, 0, 0],
				mip: 0,
				blockBackfaces: true,
			},
			dielectrics: 'chord',
			spectral: { kind: 'dual-lane' },
		});
		if (result.status !== 'incident') throw new Error('expected dual-lane chord incident');
		const classified = classify(
			{
				patches: [],
				occurrences: new Map(),
				index: new Map(),
				contacts: new Map(),
				h: 0.5,
			} as unknown as Parameters<typeof classify>[0],
			result,
		);
		expect(classified.chord).toBe(true);
		expect(classified.target).toBeLessThan(0);
		const spectral = result.dielectric?.spectral;
		if (!spectral || spectral.kind !== 'dual-lane') throw new Error('expected dual-lane spectral info');
		const row = emptyRow('ws8-row');
		row.cast = 1;
		row.stored = 1;
		row.accepted = 1;
		row.target = Int32Array.from([0]);
		row.distance = Float32Array.from([2.4]);
		row.origin = Float32Array.from([-2, 0.73, 0.41]);
		row.direction = Float32Array.from([1, 0, 0]);
		row.transmission = Float32Array.from(result.transmission);
		row.chord = Uint8Array.from([1]);
		row.chordSpectral = Float32Array.from(spectral.laneWeights);
		row.spectralChord = Uint8Array.from([1]);
		row.weight = Float32Array.from([1]);
		const set = { patches: [{ area: 1, key: 'p' }], occurrences: new Map(), index: new Map(), contacts: new Map(), h: 0.5 } as unknown as Parameters<typeof buildOperator>[0];
		const rgbOperator = buildOperator(set, [row], 1, 'clamp');
		const spectralOperator = buildOperator(set, [row], 2, 'clamp', undefined, 'spectral');
		expect(rgbOperator.valueRgb).toBeDefined();
		expect(spectralOperator.valueRgb).toBeDefined();
		for (let c = 0; c < 3; c++) {
			expect(chordSpectralWeight(row, 0, c as 0 | 1 | 2)).toBeCloseTo(spectral.laneWeights[c]!, 6);
			expect(chordChannelWeight(row, 0, c as 0 | 1 | 2)).toBeCloseTo(result.transmission[c]!, 6);
			expect(spectralOperator.valueRgb![c]!).toBeCloseTo(spectral.laneWeights[c]!, 6);
			expect(rgbOperator.valueRgb![c]!).toBeCloseTo(result.transmission[c]!, 6);
			expect(spectralOperator.rowSumRgb![c]!).toBeGreaterThan(0);
		}
		const rgbGather = compressGather([row]);
		const spectralGather = compressGather([row], undefined, 'spectral');
		for (let c = 0; c < 3; c++) {
			expect(spectralGather.weightRgb![c]!).toBeCloseTo(spectral.laneWeights[c]!, 6);
			expect(rgbGather.weightRgb![c]!).toBeCloseTo(result.transmission[c]!, 6);
		}
	});
});

describe('WS8 dispersive admission, replay identity and medium invalidation', () => {
	it('admits a qualified Cauchy caster, validates explicit replay, and replays/invalidates on gain and medium edits', async () => {
		const fixture = await settled({ dielectric: true, dielectricRecipe: CAUCHY_RECIPE });
		const quadrature = createUniformEyeQuadrature(32, 'ws8-production-replay');
		const witness = buildCommonNodeWitness(
			quadrature,
			() => 1,
			(wavelengthNm) => upsample([0.8, 0.85, 0.9], wavelengthNm),
		);
		const replay = {
			quadrature,
			incoming: witness.incoming,
			suffix: witness.suffix,
		};
		expect(validateDispersiveEyeReplayInput(replay)).toEqual([]);
		const capacity = createOpticalCapacity({ gpu: 16 * 1024 * 1024, cpu: 16 * 1024 * 1024 });
		const store = createCausticRelightableStore(capacity);
		const budget = { ...SMALL, maxLeaves: 512, relightTopK: 4 };
		const run = async (id: number, replayInput = replay) =>
			produceCaustic(
				fixture.world.scene,
				fixture.host,
				id,
				fixture.epoch(),
				{ ...fixture.causticJob(budget), spectral: 'spectral-first', dispersiveReplay: replayInput },
				() => false,
				{ capacity, relightable: store },
			);
		const first = requirePublished(await run(2));
		const admission = first.report.casterAdmission.find((entry) => entry.kind === 'dielectric');
		expect(admission).toMatchObject({ admitted: true, kind: 'dielectric' });
		expect(first.report.labels).toEqual(
			expect.arrayContaining(['dielectric-caster-active', 'dispersive-replay-admitted']),
		);
		expect(first.report.labels).not.toContain('dispersive-caster-ws1-admission-unavailable');
		expect(first.report.labels).not.toContain('dispersive-replay-invalid');
		expect(first.report.dispersiveReplay).toMatchObject({
			required: true,
			admitted: true,
			reason: null,
			quadratureId: quadrature.quadratureId,
			replayManifestKey: quadrature.replayManifestKey,
			nodeCount: 32,
		});
		expect(first.report.dispersiveReplay.identityKey).toBeTruthy();
		expect(first.report.dispersiveReplay.dielectricKey).toBeTruthy();
		expect(first.report.dispersiveReplay.casterKey).toBeTruthy();
		expect(first.candidate.dispersiveReplay).toEqual(replay);
		const expectedIdentity = createSpectralReplayIdentity({
			basis: DEFAULT_SPECTRAL_BASIS,
			sampling: DEFAULT_SPECTRAL_SAMPLING,
			quadratureId: quadrature.quadratureId,
			replayManifestKey: quadrature.replayManifestKey,
			nodeCount: quadrature.nodes.length,
			materialGeneration: `${first.report.dispersiveReplay.dielectricKey}|${first.report.dispersiveReplay.casterKey}`,
			geometryKey: first.report.lifecycle.receiverGeometryKey ?? undefined,
		});
		expect(first.report.dispersiveReplay.identityKey).toBe(expectedIdentity.key);
		const reflectance = new Map(
			first.reflectance.map(([id, entry]) => [id, { rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as [number, number, number] }]),
		);
		const built = buildCausticPublication(
			{
				readback: first.candidate.readback,
				field: first.candidate.field,
				mesh: first.candidate.mesh,
				bindings: first.candidate.bindings,
				dispersiveReplay: replay,
				spectralFirst: true,
			},
			{
				surface: 'stage',
				viewKey: 'ws8-dispersive',
				width: 64,
				height: 48,
				sceneRevision: 'ws8-dispersive-rev',
				dependencies: {
					lensPresent: true,
					roughness: first.maxCasterRoughness,
					sizeM: first.report.cellSizeM ?? 0.25,
					spectrumKey: first.sourcesKey,
					...(first.casterKey ? { casterKey: first.casterKey } : {}),
				},
				expected: first.identity,
				reflectance,
				spectralFirst: true,
			},
		);
		expect(built.ok).toBe(true);
		if (built.ok) {
			expect(built.publication.trace.dispersiveReplay).toEqual(replay);
			const runtime = buildCausticTraceRuntime(structuredClone(built.publication.trace));
			expect(runtime.dispersiveReplay).toEqual(replay);
		}
		// Controller: the admitted replay reaches the job and publication candidate,
		// and a replay change invalidates the retained product with a new digest.
		const jobReplays: (EyeDispersiveReplayInput | undefined)[] = [];
		let providerReplay: EyeDispersiveReplayInput | null = replay;
		const controller = createCausticController({
			client: {
				epoch: () => fixture.epoch(),
				dependencyKey: () => 'dep-ws8-replay',
				caustic: async (job) => {
					jobReplays.push(job.dispersiveReplay);
					return first;
				},
			},
			settled: () =>
				({
					serial: 1,
					sources: {
						sky: fixture.sources.sky,
						lights: [...fixture.sources.lights],
						key: first.sourcesKey,
						skyIrradiance: [0, 0, 0],
						fog: undefined,
					},
					reflectance: [] as unknown as D1Settled['reflectance'],
					labels: [],
				}) satisfies D1Settled,
			roots: () => [fixture.mirror, fixture.glassBlock] as Object3D[],
			invalidate: () => {},
			budget: { ...budget, rootsPerReplicate: 64 },
			dispersiveReplay: () => providerReplay,
		});
		try {
			controller.read();
			await new Promise((resolve) => setTimeout(resolve, 0));
			const request1 = controller.read();
			expect(request1?.candidate.dispersiveReplay).toEqual(replay);
			expect(jobReplays.at(-1)).toEqual(replay);
			const digest1 = controller.stats().lastGeneration?.replayDigest;
			expect(controller.stats().lastGeneration?.hasDispersiveReplay).toBe(true);
			expect(digest1).toBeTruthy();
			const starts1 = controller.stats().starts;
			const replay2 = {
				...replay,
				quadrature: {
					...quadrature,
					quadratureId: 'ws8-production-replay-v2',
					replayManifestKey: 'replay-ws8-production-replay-v2',
				},
			} as EyeDispersiveReplayInput;
			providerReplay = replay2;
			controller.read();
			await new Promise((resolve) => setTimeout(resolve, 0));
			const request2 = controller.read();
			expect(controller.stats().starts).toBe(starts1 + 1);
			expect(jobReplays.at(-1)).toEqual(replay2);
			expect(request2?.candidate.dispersiveReplay).toEqual(replay2);
			const digest2 = controller.stats().lastGeneration?.replayDigest;
			expect(digest2).toBeTruthy();
			expect(digest2).not.toBe(digest1);
			providerReplay = null;
			controller.read();
			await new Promise((resolve) => setTimeout(resolve, 0));
			const request3 = controller.read();
			expect(controller.stats().starts).toBe(starts1 + 2);
			expect(jobReplays.at(-1)).toBeUndefined();
			expect(request3?.candidate.dispersiveReplay).toBeUndefined();
			expect(controller.stats().lastGeneration?.hasDispersiveReplay).toBe(false);
			expect(controller.stats().lastGeneration?.replayDigest).toBeNull();
		} finally {
			controller.dispose();
		}
		// Gain edit: same dielectric/caster/replay identity reuses retained transport.
		const light = fixture.sources.lights.find((candidate) => candidate.kind === 'distant');
		if (!light || light.kind !== 'distant') throw new Error('missing distant source');
		(light as unknown as { irradiance: [number, number, number] }).irradiance = [
			light.irradiance[0] * 2,
			light.irradiance[1] * 2,
			light.irradiance[2] * 2,
		];
		(fixture.sources as unknown as { key: string }).key = 'edited-gain-cauchy';
		expect((await fixture.host.run(3, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const second = requirePublished(await run(4));
		expect(second.report.lifecycle.relight.mode).toBe('recombined');
		expect(second.report.lifecycle.relight.forwardSkipped).toBe(true);
		expect(second.report.labels).toContain('relight-reused');
		expect(second.report.dispersiveReplay.identityKey).toBe(first.report.dispersiveReplay.identityKey);
		// Medium edit: dielectric and caster keys change, retained transport replays.
		const glassBlock = fixture.glassBlock;
		if (!glassBlock) throw new Error('missing dielectric block');
		const changedRecipe: OpticalSolidDescriptor = {
			...CAUCHY_RECIPE,
			refraction: { kind: 'cauchy', a: 1.56, b: 0.012 },
		};
		(glassBlock.material as { userData: Record<string, unknown> }).userData.biskiqOpticalSolid =
			solidMedium(changedRecipe);
		await fixture.world.install();
		fixture.host.installed(fixture.world.take());
		expect((await fixture.host.run(5, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const third = requirePublished(await run(6));
		expect(third.report.lifecycle.relight.mode).toBe('traced');
		expect(third.report.lifecycle.relight.forwardSkipped).toBe(false);
		expect(third.report.labels).toContain('relight-replay');
		expect(third.report.dispersiveReplay.identityKey).not.toBe(first.report.dispersiveReplay.identityKey);
		expect(third.report.dispersiveReplay.dielectricKey).not.toBe(first.report.dispersiveReplay.dielectricKey);
		expect(third.report.dispersiveReplay.casterKey).not.toBe(first.report.dispersiveReplay.casterKey);
		// Explicit invalid replay fails closed without publishing.
		const invalid = await run(7, {
			...replay,
			incoming: { ...witness.incoming, nodes: witness.incoming.nodes.slice(0, 4) },
		} as unknown as EyeDispersiveReplayInput);
		expect(invalid.status).toBe('withheld');
		if (invalid.status === 'withheld') {
			expect(invalid.reason).toBe('dispersive-replay-invalid');
			expect(invalid.report.labels).toContain('dispersive-replay-invalid');
		}
	}, 180000);
});

describe('WS8 dispersive replay over receivers that kept their spectrum', () => {
	it('samples the wavelength from the quadrature and reads every light from the receiver', async () => {
		const fixture = await mirrorScene({
			dielectric: true,
			dielectricRecipe: CAUCHY_RECIPE,
			twoSources: true,
		});
		// Both sources light the floor through the glass from one side, so their caustics overlap.
		(fixture.sources.lights[1] as unknown as { direction: Vec3 }).direction = [0.6, 0.8, 0];
		expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const { floorId, runtime } = await produceUProduction(fixture, COUPLED_SHADING, 'spectral-first');
		expect(runtime.uStore!.table!.spectrum).toBeTruthy();
		const ctx: EyeTransportContext = {
			scene: fixture.world.scene,
			shading: new Map<string, SurfaceShading>(fixture.shading).set(floorId, COUPLED_SHADING),
			fog: [],
			medium: null,
		};
		// Two unequal nodes, so a missing or repeated density correction cannot cancel.
		const nodes = [
			{ nodeKey: 'a', wavelengthNm: 440, integrationWeightNm: 120, selectionProbability: 0.7 },
			{ nodeKey: 'b', wavelengthNm: 640, integrationWeightNm: 280, selectionProbability: 0.3 },
		];
		const domain = { minNm: 380, maxNm: 780 };
		const replay = {
			quadrature: {
				kind: 'dispersive-eye-suffix-quadrature',
				quadratureId: 'unequal',
				replayManifestKey: 'replay-unequal',
				domain,
				nodes,
			},
			incoming: {
				kind: 'common-node-spectral-field',
				domain,
				nodes: nodes.map(({ nodeKey, wavelengthNm }) => ({ nodeKey, wavelengthNm, measure: 1 })),
			},
			suffix: {
				kind: 'common-node-suffix-response',
				domain,
				nodes: nodes.map(({ nodeKey, wavelengthNm }) => ({ nodeKey, wavelengthNm, response: 1 })),
			},
		} as unknown as EyeDispersiveReplayInput;
		expect(validateDispersiveEyeReplayInput(replay)).toEqual([]);
		const node = nodes[1]!;
		const density = node.integrationWeightNm / node.selectionProbability / 400;
		let severalLights = 0;
		for (let i = 0; i < 24; i += 1)
			for (let j = 0; j < 8; j += 1) {
				const eye = {
					ctx,
					origin: [1.4 + i * 0.03, 1.5, -0.2 + j * 0.05] as Vec3,
					direction: [-0.6, -0.8, 0] as Vec3,
					sampler: constantEyeSampler(0.99),
					pixelOwner: `ws8-replay-${i}-${j}`,
					rouletteDepth: 1_000,
					qProvider: runtime.provider,
					uStore: runtime.uStore!,
					uPointResolver: runtime.uPointResolver!.resolve,
					uExpectedIdentity: runtime.uStore!.identity,
				};
				// The same wavelength without a payload: `rotation` places the uniform sample on it.
				const uniform = traceEyePathSample({ ...eye, rotation: (node.wavelengthNm - 380) / 400 });
				const replayed = traceEyePathSample({ ...eye, dispersiveReplay: replay });
				if (!uniform.labels.includes('dispersive-eye-suffix-banded')) continue;
				expect(uniform.qualified).toBe(true);
				expect(replayed.qualified).toBe(true);
				expect(replayed.labels).toContain('dispersive-eye-suffix-replayed');
				expect(replayed.labels).not.toContain('dispersive-eye-suffix-replay-reuse');
				expect(replayed.contributions).toHaveLength(uniform.contributions.length);
				const lit = uniform.contributions.filter((entry) => entry.tag.rgb.some((v) => v !== 0));
				if (lit.length > 1) severalLights += 1;
				for (let c = 0; c < 3; c += 1)
					expect(replayed.radiance[c]).toBeCloseTo(uniform.radiance[c]! * density, 10);
			}
		expect(severalLights).toBeGreaterThan(0);
	});
});

describe('WS8 dispersive replay publication hook', () => {
	it('carries the replay input through publication and trace runtime unchanged', () => {
		const fixture = makeQProviderFixture();
		const replay = {
			quadrature: { kind: 'test-quadrature' },
			incoming: { kind: 'test-incoming' },
			suffix: { kind: 'test-suffix' },
		} as unknown as EyeDispersiveReplayInput;
		const candidate: CausticPublicationCandidate = {
			readback: fixture.readback,
			field: fixture.field,
			mesh: fixture.fixture.mesh,
			bindings: [fixture.fixture.binding],
			uStore: null,
			dispersiveReplay: replay,
		};
		const reflectance = new Map<
			string,
			{ readonly rho: [number, number, number]; readonly labels?: readonly string[] }
		>();
		for (const [id, entry] of fixture.reflectance) {
			reflectance.set(id, {
				rho: [entry.rho[0], entry.rho[1], entry.rho[2]],
				...(entry.labels ? { labels: [...entry.labels] } : {}),
			});
		}
		const identity: CausticPresentationIdentity = {
			surface: 'stage',
			viewKey: 'view-1',
			width: 64,
			height: 48,
			sceneRevision: 'cabinet-v1',
			dependencies: {
				lensPresent: true,
				roughness: 0.04,
				sizeM: 0.6,
				spectrumKey: 'spectral-dual-rec709',
			},
			expected: fixture.expected,
			reflectance,
		};
		const out = buildCausticPublication(candidate, identity);
		expect(out.ok).toBe(true);
		if (!out.ok) throw new Error(out.reason);
		expect(out.publication.trace.dispersiveReplay).toEqual(replay);
		const runtime = buildCausticTraceRuntime(structuredClone(out.publication.trace));
		expect(runtime.dispersiveReplay).toEqual(replay);
		const changed = buildCausticPublication(
			{
				...candidate,
				dispersiveReplay: {
					...replay,
					suffix: { kind: 'changed' },
				} as unknown as EyeDispersiveReplayInput,
			},
			identity,
		);
		expect(changed.ok).toBe(true);
		if (changed.ok) expect(changed.publication.version).not.toBe(out.publication.version);
	});
});
