/**
 * The geographic background must be a new texture identity after an edit.
 *
 * Three caches its equirect-to-cube conversion by texture identity; reusing the
 * same DataTexture kept the first instant's sky across a time change. The
 * browser witness saw the stale background, and this pins the product-side
 * contract that the update installs a fresh texture.
 */
import { describe, expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import { createGeographicSkyBackground } from '$lib/render/sky-background';
import { resolveGeographicEnvironment } from '$lib/render/geographic-environment';

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 } as const;

function lookAt(utcSeconds: number) {
	const source = geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds, offsetMinutes: 0 },
		atmosphere: { haze: 0.15 },
	});
	return resolveGeographicEnvironment(source, { mode: 'held', baselineEV: 0 });
}

describe('geographic sky background identity', () => {
	it('installs a fresh equirectangular texture when the instant changes', () => {
		const background = createGeographicSkyBackground(lookAt(1742472000));
		const first = background.texture;
		expect(first.image.width).toBe(256);
		expect(first.image.height).toBe(128);
		const firstData = first.image.data as Uint16Array;

		const next = background.update(lookAt(1742472000 + 12 * 3600));
		expect(next).not.toBe(first);
		expect(background.texture).toBe(next);
		expect(next.image.data).not.toBe(firstData);
		// The daylight and night fields differ at the same mid-sky texel.
		const mid = (64 * 256 + 128) * 4;
		expect(Array.from((next.image.data as Uint16Array).slice(mid, mid + 3))).not.toEqual(
			Array.from(firstData.slice(mid, mid + 3)),
		);
	});

});
