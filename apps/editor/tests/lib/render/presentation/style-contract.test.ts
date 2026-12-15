/**
 * X1 · the expressive presentation contract: bounded recipes, continuous tone,
 * palette response, tagged artistic bounce, honest projection and explicit
 * reach. Nothing here reads or writes a physical producer.
 */
import { describe, expect, it } from 'vitest';
import { worldSignature } from '$lib/render/presentation/style/session.svelte';
import { PerspectiveCamera, Vector3 } from 'three';
import {
	STYLE_PRESETS,
	STYLE_SEED_MAX,
	normalizeStyleRecipe,
	sameStyleRecipe,
	styleIdentity,
	type StyleRecipe,
} from '$lib/render/presentation/style/recipe';
import { tonalLevel, shapeTone, sceneLuminance } from '$lib/render/presentation/style/tonal';
import { stylePigment } from '$lib/render/presentation/style/palette';
import {
	artisticEmphasis,
	physicalContributions,
	type QualifiedContributions,
} from '$lib/render/presentation/style/bounce';
import { projectStylePoint, type StyleCamera } from '$lib/render/presentation/style/projection';
import { styleAdmitsMarks } from '$lib/render/presentation/style/reach';
import { hash32 } from '$lib/render/presentation/style/hash';

const CAMERA: StyleCamera = {
	eye: [-6, 3.2, 5.5],
	target: [0, 1.2, 0],
	up: [0, 1, 0],
	fovDegrees: 46,
	width: 1440,
	height: 900,
};

describe('X1 · style recipe', () => {
	it('is a bounded, closed vocabulary with absence meaning physical', () => {
		expect(styleIdentity(null)).toBe('physical');
		const recipe = normalizeStyleRecipe({
			kind: 'painterly',
			seed: -20,
			markMeters: 99,
			edge: 4,
			tone: Number.NaN,
			palette: 'warm-cool',
		});
		expect(recipe.seed).toBe(0);
		expect(recipe.markMeters).toBe(2);
		expect(recipe.edge).toBe(1);
		expect(recipe.tone).toBe(STYLE_PRESETS.painterly.tone);
		expect(recipe.bounce).toBeUndefined();
		expect(normalizeStyleRecipe({ ...recipe, seed: 9_999_999_999 }).seed).toBe(STYLE_SEED_MAX);
	});

	it('identifies the two named treatments distinctly and stably', () => {
		expect(styleIdentity(STYLE_PRESETS.illustrated)).not.toBe(styleIdentity(STYLE_PRESETS.painterly));
		expect(styleIdentity(STYLE_PRESETS.illustrated)).toBe(styleIdentity({ ...STYLE_PRESETS.illustrated }));
		expect(sameStyleRecipe(STYLE_PRESETS.painterly, { ...STYLE_PRESETS.painterly })).toBe(true);
		expect(sameStyleRecipe(STYLE_PRESETS.painterly, STYLE_PRESETS.illustrated)).toBe(false);
		expect(sameStyleRecipe(null, null)).toBe(true);
		expect(sameStyleRecipe(null, STYLE_PRESETS.illustrated)).toBe(false);
	});

	it('hashes deterministically and nested seeds stay independent per branch', () => {
		expect(hash32(1, 2, 3)).toBe(hash32(1, 2, 3));
		expect(hash32(1, 2, 3)).not.toBe(hash32(1, 2, 4));
		expect(hash32(0)).not.toBe(hash32(1));
	});
});

describe('X1 · continuous tonal response', () => {
	it('is continuous, monotone and exact identity at amount zero', () => {
		let previous = tonalLevel(0);
		for (let step = 1; step <= 4096; step += 1) {
			const value = tonalLevel(step / 4096);
			expect(value).toBeGreaterThanOrEqual(previous - 1e-12);
			// A finite transition width bounds one luminance step: no snap.
			expect(value - previous).toBeLessThan(0.02);
			previous = value;
		}
		const rgb = [0.42, 0.26, 0.12] as const;
		expect(shapeTone(rgb, 0)).toEqual([0.42, 0.26, 0.12]);
	});

	it('preserves chromaticity and refuses black and non-finite input', () => {
		const rgb = [0.4, 0.2, 0.1] as const;
		const shaped = shapeTone(rgb, 0.8, { bands: 3, width: 0.4 });
		expect(shaped.every(Number.isFinite)).toBe(true);
		expect(shaped[0] / shaped[1]).toBeCloseTo(rgb[0] / rgb[1], 6);
		expect(shaped[0] / shaped[2]).toBeCloseTo(rgb[0] / rgb[2], 6);
		expect(shapeTone([0, 0, 0], 1)).toEqual([0, 0, 0]);
		expect(shapeTone([Number.NaN, 0.2, 0.1], 1).every(Number.isFinite)).toBe(false);
		const mean = sceneLuminance(shaped);
		expect(mean).toBeGreaterThan(0);
	});
});

describe('X1 · palette response', () => {
	it('keeps a literal pigment on the material colour and separates warm from cool', () => {
		const base = [0.35, 0.3, 0.25] as const;
		const literal = stylePigment(base, 0.2, 0.6, 'literal');
		expect(literal[0] / literal[1]).toBeCloseTo(base[0] / base[1], 6);
		const warm = stylePigment(base, 1, 0.6, 'warm-cool');
		const cool = stylePigment(base, -1, 0.6, 'warm-cool');
		expect(warm[0] / warm[2]).toBeGreaterThan(cool[0] / cool[2]);
		for (const value of [...warm, ...cool, ...stylePigment(base, 0.4, 0.6, 'limited')])
			expect(Number.isFinite(value) && value >= 0).toBe(true);
	});

	it('is continuous across the temperature coordinate', () => {
		const base = [0.4, 0.34, 0.28] as const;
		let previous = stylePigment(base, -1, 0.5, 'limited');
		for (let step = 1; step <= 256; step += 1) {
			const next = stylePigment(base, -1 + (2 * step) / 256, 0.5, 'limited');
			expect(Math.hypot(next[0] - previous[0], next[1] - previous[1], next[2] - previous[2])).toBeLessThan(0.02);
			previous = next;
		}
	});
});

describe('X1 · artistic bounce emphasis', () => {
	const sample: QualifiedContributions = {
		direct: [0.5, 0.4, 0.3],
		firstDiffuse: [0.12, 0.1, 0.08],
		higherDiffuse: [0.05, 0.04, 0.03],
		named: { specular: [0.02, 0.02, 0.02] },
	};

	it('is exactly the physical grouping at gain one and keeps every term once', () => {
		const physical = physicalContributions(sample)!;
		const artistic = artisticEmphasis(sample, { kind: 'artistic', firstDiffuse: 1, higherDiffuse: 1 })!;
		expect(artistic.kind).toBe('artistic');
		expect(artistic.rgb[0]).toBeCloseTo(physical[0], 12);
		expect(artistic.rgb[1]).toBeCloseTo(physical[1], 12);
		expect(artistic.rgb[2]).toBeCloseTo(physical[2], 12);
		expect(artistic.terms).toEqual(['direct', 'first-diffuse×1.000', 'higher-diffuse×1.000', 'specular']);
	});

	it('applies gains only to the qualified diffuse terms, clamped and nonnegative', () => {
		const zero = artisticEmphasis(sample, { kind: 'artistic', firstDiffuse: 0, higherDiffuse: 0 })!;
		expect(zero.rgb[0]).toBeCloseTo(sample.direct[0] + sample.named.specular![0], 12);
		const boosted = artisticEmphasis(sample, { kind: 'artistic', firstDiffuse: 2, higherDiffuse: 99 })!;
		expect(boosted.gains).toEqual({ firstDiffuse: 2, higherDiffuse: 2 });
		expect(boosted.rgb[0]).toBeCloseTo(
			sample.direct[0] + 2 * sample.firstDiffuse[0] + 2 * sample.higherDiffuse[0] + sample.named.specular![0],
			12,
		);
	});

	it('refuses duplicate optical terms and unqualified samples', () => {
		expect(
			artisticEmphasis(
				{ ...sample, named: { direct: [1, 1, 1] } },
				{ kind: 'artistic', firstDiffuse: 1, higherDiffuse: 1 },
			),
		).toBeNull();
		expect(
			artisticEmphasis(
				{ ...sample, higherDiffuse: [Number.NaN, 0, 0] },
				{ kind: 'artistic', firstDiffuse: 1, higherDiffuse: 1 },
			),
		).toBeNull();
		expect(physicalContributions({ ...sample, firstDiffuse: [-1, 0, 0] })).toBeNull();
	});
});

describe('X1 · projection', () => {
	it('matches a real perspective camera in pixels', () => {
		const camera = new PerspectiveCamera(CAMERA.fovDegrees, CAMERA.width / CAMERA.height, 0.05, 200);
		camera.position.set(...CAMERA.eye);
		camera.up.set(...CAMERA.up);
		camera.lookAt(new Vector3(...CAMERA.target));
		camera.updateMatrixWorld();
		camera.updateProjectionMatrix();
		for (const point of [[0, 1.2, 0], [1.5, 0.2, -0.6], [-2, 2.4, 1.1]] as const) {
			const expected = new Vector3(...point).project(camera);
			const projection = projectStylePoint(CAMERA, point)!;
			expect(projection.x).toBeCloseTo((expected.x * 0.5 + 0.5) * CAMERA.width, 6);
			expect(projection.y).toBeCloseTo((1 - (expected.y * 0.5 + 0.5)) * CAMERA.height, 6);
		}
		expect(projectStylePoint(CAMERA, CAMERA.eye)).toBeNull();
	});
});

describe('X1 · explicit reach', () => {
	it('excludes the calibrated Artwork image plane from abstraction and marks', () => {
		expect(styleAdmitsMarks('artwork-image-plane')).toBe(false);
		expect(styleAdmitsMarks('artwork-frame')).toBe(true);
		expect(styleAdmitsMarks('layout-surface')).toBe(true);
		expect(styleAdmitsMarks('import-island')).toBe(true);
		expect(styleAdmitsMarks('model-body')).toBe(true);
	});

	it('a recipe is presentation only: identity never mentions an optical term', () => {
		const id = styleIdentity(STYLE_PRESETS.illustrated);
		expect(id).toMatch(/^illustrated-v1@/);
		expect(id).not.toMatch(/iv|irradiance|bounce|flux/i);
	});

	it('scopes a transient style to one accepted World', () => {
		const room = { roomId: 'a' } as never;
		const geometry = { rooms: [room], walls: [] } as never;
		const first = worldSignature(geometry, null);
		const second = worldSignature({ rooms: [{ roomId: 'b' }], walls: [] } as never, null);
		expect(first).not.toBe(second);
		expect(worldSignature(geometry, null)).toBe(first);
	});
});
