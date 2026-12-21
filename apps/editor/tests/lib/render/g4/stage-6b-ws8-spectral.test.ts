/**
 * Stage 6b WS8 · production spectral-first integration checks.
 *
 * Covers: spectral-first production labels/report/signed lanes, labelled RGB
 * control, composition display projection and terminal fallback, accepted
 * Stage 4c receiver families, dispersive replay publication hook, and the
 * spectral versus RGB resource/performance measurement on the mirror fixture.
 */
import { describe, expect, it } from 'vitest';
import {
	produceCaustic,
	type CausticOutcome,
} from '$lib/render/g4/caustic-producer';
import {
	DEFAULT_SPECTRAL_PRODUCTION_CONTRACT,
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
import type { EyePathSample } from '$lib/render/g4/eye-transport';
import type { EyeDispersiveReplayInput } from '$lib/render/g4/eye-transport';
import {
	buildCausticPublication,
	buildCausticTraceRuntime,
	type CausticPublicationCandidate,
	type CausticPresentationIdentity,
} from '$lib/render/g4/publication';
import type { SurfaceShading } from '$lib/render/optics/types';
import { mirrorScene, type MirrorSceneOptions } from './stage-6a-fixtures';
import { makeFabricatedHit, makeQProviderFixture } from './stage-3b-fixtures';
import { createCausticQProvider } from '$lib/render/g4/q-receiver';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createCausticRelightableStore } from '$lib/render/g4/relightable-store';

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
		// The mirror caster (metalness 1) is outside the Stage 4a/4c diffuse
		// receiver families and must stay explicitly withheld.
		const withheld = published.report.receiverFamilies.filter((family) => !family.qualified);
		for (const family of withheld) {
			expect(family.labels).toContain('receiver-family-withheld');
			expect(published.report.labels).toContain(`receiver-family-withheld:${family.materialId}`);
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
		expect(sp.report.memory!.storeMomentBytes).toBeGreaterThan(
			rc.report.memory!.storeMomentBytes,
		);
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
			expect(descriptor.family).toBe(classifyProductionReceiverFamily(shading).family);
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
		// Only the Lambert Q response is wired into production transport today;
		// accepted Stage 4c U families stay descriptor-valid but fail closed.
		expect(report[0]).toMatchObject({ qualified: true, transport: 'lambert-q-rho' });
		expect(report[1]).toMatchObject({
			qualified: false,
			transport: 'not-wired',
			reason: 'u-receiver-response-not-wired-in-production',
		});
		expect(report[2]).toMatchObject({
			qualified: false,
			transport: 'not-wired',
			reason: 'u-receiver-response-not-wired-in-production',
		});
		expect(report[1]!.labels).toContain('receiver-family-descriptor-valid');
		expect(report[1]!.labels).toContain('receiver-family-transport-not-wired');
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
