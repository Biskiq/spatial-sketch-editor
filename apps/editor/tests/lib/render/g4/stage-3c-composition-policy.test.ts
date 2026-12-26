/**
 * G4 Stage 3c · exclusive composition policy, F7 coverage labels and
 * fractional pixel filtering boundaries.
 */
import { describe, expect, it } from 'vitest';
import {
	ADDITIVE_TOLERANCE,
	COMPOSITION_FOG_POLICY,
	OWNERSHIP_PROBES,
	checkAdditiveChannels,
	composeCausticSample,
	filterFractionalComposition,
	resolvePixelOwnership,
	tileReplacesRasterSuffix,
	type CausticLinearChannels,
	type CompositionFilterSample,
} from '$lib/render/g4/composition-policy';
import { traceEyePathSample, type EyePathSample } from '$lib/render/g4/eye-transport';

const ORIGIN = [0, 1, 0] as const;
const DIRECTION = [0, -1, 0] as const;

function eyeSample(overrides: Partial<EyePathSample> = {}): EyePathSample {
	const retainedQ = (overrides.ownership?.retainedQ ?? [0.2, 0.4, 0.6]) as [
		number,
		number,
		number,
	];
	const explicitU = (overrides.ownership?.explicitU ?? [0.05, 0.1, 0.15]) as [
		number,
		number,
		number,
	];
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

function requireQualifiedFalse(result: ReturnType<typeof composeCausticSample>) {
	expect(result.qualified).toBe(false);
	expect(result.coverage.qualified).toBe(false);
	expect(result.causticQualified).toBe(false);
}

function channels(overrides: Partial<CausticLinearChannels> = {}): CausticLinearChannels {
	return {
		ordinary: [0.5, 0.25, 0.125],
		retainedQ: [0.2, 0.4, 0.6],
		explicitU: [0.05, 0.1, 0.15],
		combined: [0.75, 0.75, 0.875],
		...overrides,
	};
}

describe('Stage 3c composition channels', () => {
	it('keeps ordinary, retainedQ, explicitU and combined additive to 1e-12', () => {
		const result = composeCausticSample({
			ordinary: [0.5, 0.25, 0.125],
			eye: eyeSample(),
			d1: 'available',
		});
		expect(result.fallback).toBe('none');
		expect(result.qualified).toBe(true);
		expect(result.channels.ordinary).toEqual([0.5, 0.25, 0.125]);
		expect(result.channels.retainedQ).toEqual([0.2, 0.4, 0.6]);
		expect(result.channels.explicitU).toEqual([0.05, 0.1, 0.15]);
		expect(result.channels.combined).toEqual([0.75, 0.75, 0.875]);
		expect(result.additive.ok).toBe(true);
		expect(result.additive.maxError).toBeLessThanOrEqual(ADDITIVE_TOLERANCE);
		const check = checkAdditiveChannels(result.channels);
		expect(check.ok).toBe(true);
		expect(check.maxError).toBe(0);
	});

	it('rejects a combined channel that is not additive within tolerance', () => {
		const good = channels();
		expect(checkAdditiveChannels(good).ok).toBe(true);
		const within = channels({ combined: [0.75 + 5e-13, 0.75, 0.875] });
		expect(checkAdditiveChannels(within).ok).toBe(true);
		const outside = channels({ combined: [0.75 + 2e-12, 0.75, 0.875] });
		const check = checkAdditiveChannels(outside);
		expect(check.ok).toBe(false);
		expect(check.maxError).toBeCloseTo(2e-12, 15);
		expect(checkAdditiveChannels(channels({ ordinary: [Number.NaN, 0, 0] })).ok).toBe(false);
	});

	it('applies fog once inside path integrators and never at composition', () => {
		expect(COMPOSITION_FOG_POLICY).toMatchObject({
			appliedBy: 'path-integrator',
			atComposition: 'identity',
			perTermFactor: 1,
		});
		const tau = 0.4;
		const base = [0.8, 0.4, 0.2] as const;
		const foggedOrdinary = base.map((v) => v * tau) as [
			number,
			number,
			number,
		];
		const eye = eyeSample({
			ownership: {
				retainedQ: [0, 0, 0],
				explicitU: [0, 0, 0],
				total: [0, 0, 0],
				bySource: {},
				byOrder: [],
			},
		});
		const composed = composeCausticSample({ ordinary: foggedOrdinary, eye, d1: 'available' });
		expect(composed.channels.combined).toEqual(foggedOrdinary);
		// A second attenuation would darken the pixel by tau again.
		expect(composed.channels.combined[0]).not.toBeCloseTo(foggedOrdinary[0] * tau, 12);
	});

	it('replaces the raster diffuse suffix for exactly one owner per pixel', () => {
		expect(tileReplacesRasterSuffix(1)).toBe(true);
		expect(tileReplacesRasterSuffix(0.51)).toBe(true);
		expect(tileReplacesRasterSuffix(0.5)).toBe(false);
		expect(tileReplacesRasterSuffix(0)).toBe(false);
	});
});

describe('Stage 3c F7 coverage and fallbacks', () => {
	it('labels no-G4 with the established g3-only fallback and zero caustic terms', () => {
		const realG3Only = traceEyePathSample({
			ctx: {} as never,
			origin: ORIGIN,
			direction: DIRECTION,
			pixelOwner: 'unit',
		});
		const result = composeCausticSample({
			ordinary: [0.4, 0.3, 0.2],
			eye: realG3Only,
			d1: 'available',
		});
		expect(realG3Only.mode).toBe('g3-only-fallback');
		expect(result.fallback).toBe('g3-only-fallback');
		expect(result.coverage.g3OnlyFallback).toBe(true);
		expect(result.coverage.noG4).toBe(true);
		expect(result.coverage.labels).toEqual(
			expect.arrayContaining(['g3-only-fallback', 'no-g4']),
		);
		expect(result.channels.retainedQ).toEqual([0, 0, 0]);
		expect(result.channels.explicitU).toEqual([0, 0, 0]);
		expect(result.channels.combined).toEqual([0.4, 0.3, 0.2]);
		expect(result.additive.ok).toBe(true);
	});

	it('labels no-d1 and closure-miss and falls back to ordinary radiance unqualified', () => {
		const result = composeCausticSample({
			ordinary: [0.3, 0.2, 0.1],
			eye: eyeSample(),
			d1: 'missing',
			closureMiss: true,
		});
		expect(result.fallback).toBe('ordinary-only');
		expect(result.coverage.noD1).toBe(true);
		expect(result.coverage.closureMiss).toBe(true);
		expect(result.coverage.qualified).toBe(false);
		expect(result.qualified).toBe(false);
		expect(result.channels.retainedQ).toEqual([0, 0, 0]);
		expect(result.coverage.labels).toEqual(
			expect.arrayContaining(['no-d1', 'closure-miss']),
		);
		expect(result.additive.ok).toBe(true);
	});

	it('composes the explicit studio/no-d1 Q field under no-d1 labels, unqualified', () => {
		const result = composeCausticSample({
			ordinary: [0.3, 0.2, 0.1],
			eye: eyeSample({
				labels: ['local-q-exact', 'studio-no-d1', 'explicit-diffuse-route'],
			}),
			d1: 'missing',
			closureMiss: true,
		});
		expect(result.fallback).toBe('none');
		expect(result.coverage.noD1).toBe(true);
		expect(result.coverage.closureMiss).toBe(true);
		expect(result.coverage.qualified).toBe(false);
		expect(result.qualified).toBe(false);
		expect(result.causticQualified).toBe(true);
		expect(result.channels.retainedQ).toEqual([0.2, 0.4, 0.6]);
		expect(result.coverage.labels).toEqual(
			expect.arrayContaining([
				'no-d1',
				'closure-miss',
				'qualified-false',
				'studio-no-d1',
				'explicit-diffuse-route',
			]),
		);
		expect(result.additive.ok).toBe(true);
	});

	it('labels refused paths and withholds their caustic terms', () => {
		const refused = composeCausticSample({
			ordinary: [0.2, 0.2, 0.2],
			eye: eyeSample({ qualified: false, labels: ['depth-cap'] }),
			d1: 'available',
		});
		expect(refused.fallback).toBe('ordinary-only');
		expect(refused.coverage.refusedPath).toBe(true);
		expect(refused.coverage.labels).toContain('refused-path');
		expect(refused.coverage.qualified).toBe(false);
		expect(refused.channels.combined).toEqual([0.2, 0.2, 0.2]);
		expect(refused.additive.ok).toBe(true);
		const providerRefused = composeCausticSample({
			ordinary: [0.2, 0.2, 0.2],
			eye: null,
			refusedPath: true,
			d1: 'available',
		});
		expect(providerRefused.coverage.refusedPath).toBe(true);
		expect(providerRefused.coverage.g3OnlyFallback).toBe(false);
		expect(providerRefused.coverage.noG4).toBe(false);
		expect(providerRefused.coverage.labels).toContain('refused-path');
	});

	it('keeps provisional Q diagnostic channels additive but always qualified false', () => {
		const provisional = eyeSample({
			qualified: false,
			labels: ['caustic-provisional-diagnostic', 'provisional-q-diagnostic'],
		});
		const refused = composeCausticSample({
			ordinary: [0.1, 0.1, 0.1],
			eye: provisional,
			d1: 'available',
		});
		expect(refused.fallback).toBe('ordinary-only');
		expect(refused.coverage.provisionalQDiagnostic).toBe(true);
		expect(refused.coverage.qualified).toBe(false);
		const accepted = composeCausticSample({
			ordinary: [0.1, 0.1, 0.1],
			eye: provisional,
			d1: 'available',
			diagnosticOptIn: true,
		});
		expect(accepted.fallback).toBe('none');
		expect(accepted.diagnostic).toBe(true);
		expect(accepted.qualified).toBe(false);
		expect(accepted.causticQualified).toBe(false);
		expect(accepted.coverage.provisionalQDiagnostic).toBe(true);
		expect(accepted.coverage.qualified).toBe(false);
		expect(accepted.coverage.labels).toEqual(
			expect.arrayContaining([
				'caustic-provisional-diagnostic',
				'provisional-q-diagnostic',
				'qualified-false',
			]),
		);
		expect(accepted.channels.retainedQ).toEqual([0.2, 0.4, 0.6]);
		expect(accepted.additive.ok).toBe(true);
	});

	it('labels dispersive RGB-boundary suffixes and never qualifies them', () => {
		const eye = eyeSample({
			qualified: false,
			labels: ['spectral-eye-suffix-rgb-boundary', 'dispersive-eye-suffix-replay-required'],
		});
		const result = composeCausticSample({
			ordinary: [0.25, 0.25, 0.25],
			eye,
			d1: 'available',
			diagnosticOptIn: true,
		});
		expect(result.fallback).toBe('none');
		expect(result.qualified).toBe(false);
		expect(result.coverage.dispersiveRgbBoundary).toBe(true);
		expect(result.coverage.qualified).toBe(false);
		expect(result.coverage.labels).toEqual(
			expect.arrayContaining([
				'spectral-eye-suffix-rgb-boundary',
				'dispersive-eye-suffix-replay-required',
				'qualified-false',
			]),
		);
		expect(result.additive.ok).toBe(true);
	});

	it('refuses dispersive + provisional without diagnostic opt-in', () => {
		const eye = eyeSample({
			qualified: false,
			labels: [
				'caustic-provisional-diagnostic',
				'provisional-q-diagnostic',
				'spectral-eye-suffix-rgb-boundary',
				'dispersive-eye-suffix-replay-required',
			],
		});
		const result = composeCausticSample({
			ordinary: [0.25, 0.25, 0.25],
			eye,
			d1: 'available',
		});
		expect(result.fallback).toBe('ordinary-only');
		expect(result.coverage.refusedPath).toBe(true);
		expect(result.coverage.provisionalQDiagnostic).toBe(true);
		expect(result.coverage.dispersiveRgbBoundary).toBe(true);
		expect(result.coverage.labels).toEqual(expect.arrayContaining(['refused-path']));
		requireQualifiedFalse(result);
		expect(result.channels.retainedQ).toEqual([0, 0, 0]);
		expect(result.channels.explicitU).toEqual([0, 0, 0]);
		expect(result.channels.combined).toEqual([0.25, 0.25, 0.25]);
		expect(result.qualified).toBe(false);
		expect(result.additive.ok).toBe(true);
	});

	it('refuses dispersive samples that also have a fatal shading leak', () => {
		const eye = eyeSample({
			qualified: false,
			labels: ['spectral-eye-suffix-rgb-boundary', 'dispersive-eye-suffix-replay-required'],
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
				shadingLeak: 1,
				depthCaps: 0,
				workCaps: 0,
			},
		});
		const result = composeCausticSample({
			ordinary: [0.25, 0.25, 0.25],
			eye,
			d1: 'available',
			diagnosticOptIn: true,
		});
		expect(result.fallback).toBe('ordinary-only');
		expect(result.coverage.refusedPath).toBe(true);
		expect(result.coverage.dispersiveRgbBoundary).toBe(true);
		expect(result.coverage.labels).toEqual(expect.arrayContaining(['refused-path']));
		requireQualifiedFalse(result);
		expect(result.channels.retainedQ).toEqual([0, 0, 0]);
		expect(result.channels.explicitU).toEqual([0, 0, 0]);
		expect(result.channels.combined).toEqual([0.25, 0.25, 0.25]);
		expect(result.qualified).toBe(false);
		expect(result.additive.ok).toBe(true);
	});

	it('refuses opted-in provisional samples that hit a terminal depth cap', () => {
		const eye = eyeSample({
			qualified: false,
			labels: ['caustic-provisional-diagnostic', 'provisional-q-diagnostic', 'terminal-depth-cap'],
			termination: {
				reason: 'depth-cap',
				order: 2,
				label: 'terminal-depth-cap',
				terminalApproximation: true,
				omittedMassBound: 0.5,
			},
			fallback: { explicitU: true, g3Only: false, terminal: true, labels: ['terminal-depth-cap'] },
		});
		const result = composeCausticSample({
			ordinary: [0.1, 0.1, 0.1],
			eye,
			d1: 'available',
			diagnosticOptIn: true,
		});
		expect(result.fallback).toBe('ordinary-only');
		expect(result.coverage.refusedPath).toBe(true);
		expect(result.coverage.provisionalQDiagnostic).toBe(true);
		expect(result.coverage.labels).toEqual(expect.arrayContaining(['refused-path']));
		requireQualifiedFalse(result);
		expect(result.channels.retainedQ).toEqual([0, 0, 0]);
		expect(result.channels.explicitU).toEqual([0, 0, 0]);
		expect(result.channels.combined).toEqual([0.1, 0.1, 0.1]);
		expect(result.qualified).toBe(false);
		expect(result.additive.ok).toBe(true);
	});
});

describe('Stage 3c ownership filters and fractional boundaries', () => {
	it('matches native 2x2 any-owner and capped 5/5 interior-only ownership', () => {
		expect(OWNERSHIP_PROBES['native-2x2']).toHaveLength(4);
		expect(OWNERSHIP_PROBES['capped-5x5']).toHaveLength(5);
		const native = resolvePixelOwnership('native-2x2', ['owned', 'raster', 'raster', 'raster']);
		expect(native).toEqual({ owned: true, unresolved: false, deferredPartial: false, labels: [] });
		const cappedPartial = resolvePixelOwnership('capped-5x5', [
			'owned',
			'owned',
			'owned',
			'owned',
			'raster',
		]);
		expect(cappedPartial.owned).toBe(false);
		expect(cappedPartial.deferredPartial).toBe(true);
		expect(cappedPartial.labels).toEqual(['mixed-resolution-conservative-ownership']);
		const cappedAll = resolvePixelOwnership('capped-5x5', [
			'owned',
			'owned',
			'owned',
			'owned',
			'owned',
		]);
		expect(cappedAll.owned).toBe(true);
		const unresolved = resolvePixelOwnership('native-2x2', ['owned', 'unresolved']);
		expect(unresolved.owned).toBe(false);
		expect(unresolved.unresolved).toBe(true);
	});

	it('respects jittered diffuse edges without caustic bleed or renormalization', () => {
		const owned: CompositionFilterSample = {
			weight: 0.5,
			alpha: 1,
			surfaceId: 'metal',
			channels: channels(),
		};
		const diffuseEdge: CompositionFilterSample = {
			weight: 0.5,
			alpha: 0,
			surfaceId: 'diffuse',
			channels: channels({
				ordinary: [0.9, 0.9, 0.9],
				retainedQ: [1, 1, 1],
				explicitU: [0, 0, 0],
				combined: [1.9, 1.9, 1.9],
			}),
		};
		const result = filterFractionalComposition([owned, diffuseEdge]);
		expect(result.alpha).toBeCloseTo(0.5, 15);
		expect(result.channels.ordinary).toEqual([0.25, 0.125, 0.0625]);
		expect(result.channels.retainedQ).toEqual([0.1, 0.2, 0.3]);
		expect(result.channels.explicitU).toEqual([0.025, 0.05, 0.075]);
		expect(result.channels.combined).toEqual([0.375, 0.375, 0.4375]);
		expect(result.excluded.zeroCoverage).toBe(1);
		expect(result.additive.ok).toBe(true);
	});

	it('respects foreground slat occlusion and sharp mixed-metal surface boundaries', () => {
		const background: CompositionFilterSample = {
			weight: 0.25,
			alpha: 1,
			surfaceId: 'receiver',
			channels: channels(),
		};
		const slat: CompositionFilterSample = {
			weight: 0.25,
			alpha: 1,
			surfaceId: 'slat',
			foregroundOccluder: true,
			channels: channels({
				ordinary: [0, 0, 0],
				retainedQ: [0, 0, 0],
				explicitU: [0, 0, 0],
				combined: [0, 0, 0],
			}),
		};
		const metal: CompositionFilterSample = {
			weight: 0.5,
			alpha: 1,
			surfaceId: 'metal',
			channels: channels({
				ordinary: [0.2, 0.2, 0.2],
				retainedQ: [0, 0, 0],
				explicitU: [0, 0, 0],
				combined: [0.2, 0.2, 0.2],
			}),
		};
		const slatControl = filterFractionalComposition([background, slat], {
			centerSurfaceId: 'receiver',
			excludeForegroundOccluders: true,
		});
		expect(slatControl.alpha).toBeCloseTo(0.25, 15);
		expect(slatControl.excluded.foregroundOccluder).toBe(1);
		expect(slatControl.labels).toContain('foreground-occluder-excluded');
		expect(slatControl.channels.combined).toEqual([0.1875, 0.1875, 0.21875]);
		const metalControl = filterFractionalComposition([background, metal], {
			centerSurfaceId: 'metal',
			excludeForegroundOccluders: true,
		});
		expect(metalControl.alpha).toBeCloseTo(0.5, 15);
		expect(metalControl.excluded.surfaceBoundary).toBe(1);
		expect(metalControl.labels).toContain('surface-boundary-excluded');
		expect(metalControl.channels.retainedQ).toEqual([0, 0, 0]);
		expect(metalControl.channels.combined).toEqual([0.1, 0.1, 0.1]);
		expect(metalControl.additive.ok).toBe(true);
	});

	it('keeps a mirrored sun additive through filtering, and still reports a mismatched sample', () => {
		const ordinary = [25046923.624555707, 1.1e7, 3.3e6] as const;
		const retainedQ = [0.1, 0.7, 0.3] as const;
		const sun = channels({
			ordinary: [...ordinary],
			retainedQ: [...retainedQ],
			explicitU: [0, 0, 0],
			combined: [0, 1, 2].map((c) => ordinary[c]! + retainedQ[c]!) as [number, number, number],
		});
		const weighted = (value: CausticLinearChannels) =>
			Array.from({ length: 5 }, () => ({
				weight: 0.2,
				alpha: 1,
				foregroundOccluder: false,
				channels: value,
			}));
		const exact = filterFractionalComposition(weighted(sun));
		expect(exact.additive).toEqual({ ok: true, maxError: 0 });
		const wrong = filterFractionalComposition(
			weighted({ ...sun, combined: [sun.combined[0] + 1, sun.combined[1], sun.combined[2]] }),
		);
		expect(wrong.additive.ok).toBe(false);
		expect(wrong.labels).toContain('composition-additive-mismatch');
	});
});
