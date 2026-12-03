import { describe, expect, it } from 'vitest';
import {
	ARTWORK_TRIM_IDENTITY,
	ARTWORK_TRIM_MAX_ANGLE,
	artworkHeight,
	artworkTrimUv,
	readArtworkTrim,
	resizeArtworkTrim,
	straightenArtwork,
} from '@portfolio/project-model/artwork';

const image = { assetId: '00000000-0000-4000-8000-000000000001', pixelWidth: 640, pixelHeight: 320 };

describe('Artwork Trim', () => {
	it('canonicalizes exact identity and negative zero', () => {
		expect(readArtworkTrim({ ...ARTWORK_TRIM_IDENTITY, angle: -0 }, image, 1)).toEqual({});
		const read = readArtworkTrim({ center: [0.5, 0.5], size: [0.5, 0.5], angle: -0 }, image, 1);
		expect(Object.is(read.trim?.angle, 0)).toBe(true);
	});

	it.each([1, -1])('uses the oriented pixel metric and reverses straightening (%s)', (sign) => {
		const trim = straightenArtwork(image, ARTWORK_TRIM_IDENTITY, sign * ARTWORK_TRIM_MAX_ANGLE);
		expect(readArtworkTrim(trim, image, 1).error).toBeUndefined();
		expect(trim.size[0]).toBe(trim.size[1]);
		expect(artworkHeight(1, image, trim)).toBeCloseTo(0.5);
		for (const s of [0, 1]) for (const t of [0, 1]) {
			const [u, v] = artworkTrimUv(image, trim, s, t);
			expect(Math.min(u, v)).toBeGreaterThanOrEqual(-1e-12);
			expect(Math.max(u, v)).toBeLessThanOrEqual(1 + 1e-12);
		}
		expect(sign * (artworkTrimUv(image, trim, 1, 0.5)[1] - 0.5)).toBeGreaterThan(0);
		expect(straightenArtwork(image, ARTWORK_TRIM_IDENTITY, 0)).toEqual(ARTWORK_TRIM_IDENTITY);
	});

	it('clamps a rotated resize at the source or the minimum while keeping its opposite corner', () => {
		const start = { center: [0.5, 0.5], size: [0.5, 0.5], angle: 0.15 } as const;
		const anchor = artworkTrimUv(image, start, 0, 0);
		for (const delta of [[1000, 700], [-1000, -700]] as const) {
			const result = resizeArtworkTrim(image, start, [1, 1], delta);
			const actual = artworkTrimUv(image, result, 0, 0);
			expect(actual[0]).toBeCloseTo(anchor[0], 12);
			expect(actual[1]).toBeCloseTo(anchor[1], 12);
			expect(readArtworkTrim(result, image, 1).error).toBeUndefined();
		}
	});

	it('uses the portrait metric for both straighten directions and an aspect crop', () => {
		const portrait = { ...image, pixelWidth: 320, pixelHeight: 640 };
		for (const sign of [1, -1]) {
			const trim = straightenArtwork(portrait, ARTWORK_TRIM_IDENTITY, sign * ARTWORK_TRIM_MAX_ANGLE);
			expect(readArtworkTrim(trim, portrait, 1).error).toBeUndefined();
			expect(artworkHeight(1, portrait, trim)).toBeCloseTo(2);
			for (const s of [0, 1]) for (const t of [0, 1]) {
				const [u, v] = artworkTrimUv(portrait, trim, s, t);
				expect(Math.min(u, v)).toBeGreaterThanOrEqual(-1e-12);
				expect(Math.max(u, v)).toBeLessThanOrEqual(1 + 1e-12);
			}
			expect(sign * (artworkTrimUv(portrait, trim, 1, 0.5)[1] - 0.5)).toBeGreaterThan(0);
		}
		const cropped = { center: [0.5, 0.5], size: [0.5, 0.25], angle: 0 } as const;
		expect(readArtworkTrim(cropped, portrait, 1).error).toBeUndefined();
		expect(artworkHeight(1, portrait, cropped)).toBeCloseTo(1);
	});

	it('enforces small original bounds and the fitted metre range', () => {
		const small = { ...image, pixelWidth: 6, pixelHeight: 10 };
		expect(readArtworkTrim(ARTWORK_TRIM_IDENTITY, small, 1)).toEqual({});
		expect(readArtworkTrim({ ...ARTWORK_TRIM_IDENTITY, size: [0.9, 1] }, small, 1).error).toBeDefined();
		expect(readArtworkTrim({ ...ARTWORK_TRIM_IDENTITY, size: [0.025, 1] }, image, 1000).error).toBeDefined();
	});
});
