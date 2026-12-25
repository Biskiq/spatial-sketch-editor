import type { SolidMedium } from '$lib/render/optics/types';
import { basis, projection, upsample } from '$lib/render/transport/spectrum';
import type { ValidationIssue } from '$lib/render/g4/contract';
import {
	SPECTRAL_BUNDLE_LANES,
	SpectralLanes,
	nodeWavelength,
	projectSpectralBundle,
	spectralBundleLanes,
	spectralBundlePower,
	validateSpectralBundlePayload,
	type SpectralBundlePayload,
} from '$lib/render/g4/wavelength-lanes';
import { describe, expect, it } from 'vitest';

const medium = (b: number, transmittance: [number, number, number]): SolidMedium =>
	({
		key: 'glass',
		transmittance,
		distance: 0.5,
		roughness: 0,
		refraction: b > 0 ? { kind: 'cauchy', a: 1.5, b } : { kind: 'constant', ior: 1.5 },
	}) as unknown as SolidMedium;

const payloadOf = (lanes: SpectralLanes) => lanes.payload('basis', 'relative-extensive');

/** Mean and per-channel variance of one path's projection over the wavelength draw. */
function moments(laneCount: number, act: (lanes: SpectralLanes) => void, draws = 800) {
	const mean = [0, 0, 0];
	const square = [0, 0, 0];
	for (let i = 0; i < draws; i++) {
		const lanes = new SpectralLanes(laneCount, (i + 0.5) / draws);
		act(lanes);
		projectSpectralBundle(payloadOf(lanes)).forEach((value, c) => {
			mean[c]! += value / draws;
			square[c]! += (value * value) / draws;
		});
	}
	return { mean, variance: square.map((value, c) => value - mean[c]! * mean[c]!) };
}

const issuesOf = (payload: object): string[] => {
	const issues: ValidationIssue[] = [];
	validateSpectralBundlePayload(payload as Record<string, unknown>, '$', issues);
	return issues.map((entry) => entry.code);
};

describe('coupled wavelengths on one path', () => {
	it('integrates an RGB path exactly in the mean, for one lane or eight', () => {
		const rgb: [number, number, number] = [0.9, 0.4, 0.15];
		for (const count of [1, SPECTRAL_BUNDLE_LANES]) {
			const { mean } = moments(count, (lanes) => lanes.scale(rgb));
			mean.forEach((value, c) => expect(value).toBeCloseTo(rgb[c]!, 12));
		}
	});

	it('removes nearly all wavelength noise that one lane adds', () => {
		const one = moments(1, (lanes) => lanes.scale([1, 1, 1]));
		const eight = moments(SPECTRAL_BUNDLE_LANES, (lanes) => lanes.scale([1, 1, 1]));
		for (const value of one.variance) expect(value).toBeGreaterThan(3);
		for (const value of eight.variance) expect(value).toBeLessThan(0.005);
	});

	it('keeps the mean when the path collapses to its hero, and gives the one-lane law', () => {
		const tint: [number, number, number] = [0.7, 0.5, 0.9];
		const collapsed = moments(SPECTRAL_BUNDLE_LANES, (lanes) => {
			lanes.scale(tint);
			lanes.collapse();
		});
		collapsed.mean.forEach((value, c) => expect(value).toBeCloseTo(tint[c]!, 12));
		for (const u of [0, 0.2, 0.61, 0.999]) {
			const eight = new SpectralLanes(8, u);
			const one = new SpectralLanes(1, u);
			for (const lanes of [eight, one]) lanes.scale(tint);
			eight.collapse();
			const [a, b] = [payloadOf(eight), payloadOf(one)];
			expect(a.firstNode).toBe(b.firstNode);
			expect(a.weights).toHaveLength(1);
			expect(a.weights[0]).toBeCloseTo(b.weights[0]!, 9);
		}
	});

	it('parts into eight wavelengths that together carry exactly the bundle', () => {
		const lanes = new SpectralLanes(SPECTRAL_BUNDLE_LANES, 0.37);
		lanes.scale([0.7, 0.5, 0.9]);
		const whole = projectSpectralBundle(payloadOf(lanes));
		const parts = lanes.part();
		expect(parts.map((part) => part.heroNm)).toEqual(
			spectralBundleLanes(payloadOf(lanes)).map((lane) => lane.wavelengthNm),
		);
		expect(parts.reduce((sum, part) => sum + part.mean, 0)).toBeCloseTo(lanes.mean, 14);
		const sum = [0, 0, 0];
		for (const part of parts) {
			expect(issuesOf(payloadOf(part))).toEqual([]);
			projectSpectralBundle(payloadOf(part)).forEach((value, c) => (sum[c]! += value));
		}
		sum.forEach((value, c) => expect(value).toBeCloseTo(whole[c]!, 12));
	});

	it('parts only at a solid whose index depends on wavelength', () => {
		const lanes = new SpectralLanes(8, 0.3);
		const plain = medium(0, [1, 1, 1]);
		const prism = medium(0.01, [1, 1, 1]);
		expect(lanes.partsAt(plain, [])).toBe(false);
		expect(lanes.partsAt(prism, [])).toBe(true);
		expect(lanes.partsAt(plain, [{ medium: prism }])).toBe(true);
		lanes.collapse();
		expect(lanes.partsAt(prism, [])).toBe(false);
	});

	it('absorbs each lane by its own Beer law and handles both limits', () => {
		const lanes = new SpectralLanes(8, 0.42);
		const glass = medium(0, [0.8, 0.5, 0.2]);
		lanes.absorb(glass, 0.25);
		const payload = payloadOf(lanes);
		spectralBundleLanes(payload).forEach(({ wavelengthNm, extensiveWeight }) => {
			const t = upsample([0.8, 0.5, 0.2], wavelengthNm);
			expect(extensiveWeight / 50).toBeCloseTo(Math.sqrt(t), 12);
		});
		const clear = new SpectralLanes(8, 0.42);
		clear.absorb(medium(0, [1, 1, 1]), 100);
		expect(clear.mean).toBeCloseTo(1, 14);
		clear.absorb(medium(0, [0, 0, 0]), 0.1);
		expect(clear.mean).toBe(0);
		expect(clear.spread()).toEqual([0, 0, 0]);
	});

	it('reads an RGB albedo against its spread as the exact power-weighted mean', () => {
		const lanes = new SpectralLanes(8, 0.77);
		lanes.scale([0.9, 0.1, 0.6]);
		const albedo: [number, number, number] = [0.3, 0.8, 0.5];
		const before = lanes.mean;
		const spread = lanes.spread();
		lanes.scale(albedo);
		const expected = albedo[0] * spread[0] + albedo[1] * spread[1] + albedo[2] * spread[2];
		expect(lanes.mean / before).toBeCloseTo(expected, 12);
	});

	it('keeps negative display lanes and refuses malformed payloads', () => {
		const lanes = new SpectralLanes(8, 0.2);
		const payload = payloadOf(lanes) as SpectralBundlePayload;
		expect(issuesOf(payload)).toEqual([]);
		expect(spectralBundlePower(payload)).toBeCloseTo(400, 9);
		const single = { ...payload, weights: [400], firstNode: 250 };
		expect(issuesOf(single)).toEqual([]);
		expect(projectSpectralBundle(single)[0]).toBeCloseTo(400 * projection(nodeWavelength(250))[0], 9);
		expect(projection(505)[0]).toBeLessThan(0);
		expect(basis(505)[0]).toBe(0);
		expect(issuesOf({ ...payload, weights: payload.weights.slice(1) })).toEqual([
			'incomplete-spectral-bundle',
		]);
		expect(issuesOf({ ...payload, weights: payload.weights.map(() => -1) })).toEqual([
			'invalid-extensive-weight',
		]);
		expect(issuesOf({ ...payload, laneCount: 7 })).toEqual(['invalid-lane-count']);
		expect(issuesOf({ ...payload, firstNode: 100 })).toEqual([
			'wavelength-outside-stratum-range',
		]);
	});
});
