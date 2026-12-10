// @vitest-environment jsdom
/**
 * The resolved World environment retains its product while a geographic edit
 * evaluates, so the ground, plate, background and view gain stay on one product
 * and one exposure; an exposure-only edit never asks the producer for more.
 */
import { describe, expect, it } from 'vitest';
import { geographicSkyFrom, skyFromPreset } from '@portfolio/project-model/units';
import { getGeographicProducerStats } from '$lib/render/geographic-environment';
import { harness } from './__fixtures__/resolved-environment-root.svelte';

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const at = (hour: number) =>
	geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds: Math.floor(Date.UTC(2025, 2, 20, hour, 20, 0) / 1000), offsetMinutes: -240 },
		atmosphere: { haze: 0.15 },
	});

describe('resolved World environment', () => {
	it('keeps the previous product, whole, while the next one evaluates', async () => {
		const noon = at(16);
		const evening = at(22);
		const h = harness(noon);
		expect(h.resolved.look).toBeNull();
		expect(h.resolved.pending).toBe(true);
		await h.deliver();
		const first = h.resolved.look;
		expect(first?.kind).toBe('geographic');
		expect(h.resolved.pending).toBe(false);

		h.setSky(evening);
		// Pending: the same look object, so gain, ground, plate and background agree.
		expect(h.resolved.pending).toBe(true);
		expect(h.resolved.look).toBe(first);

		await h.deliver();
		expect(h.resolved.pending).toBe(false);
		const second = h.resolved.look;
		expect(second).not.toBe(first);
		if (second?.kind === 'geographic' && first?.kind === 'geographic') {
			expect(second.opticalKey).not.toBe(first.opticalKey);
		}
		h.destroy();
	});

	it('re-attaches exposure to the held product without optical work', async () => {
		const h = harness(at(16));
		await h.deliver();
		const before = getGeographicProducerStats();
		const metered = h.resolved.look;
		h.setHold({ mode: 'held', baselineEV: -4 });
		const held = h.resolved.look;
		expect(h.pending).toHaveLength(0);
		expect(getGeographicProducerStats().fullBuilds).toBe(before.fullBuilds);
		expect(held?.kind === 'geographic' && metered?.kind === 'geographic').toBe(true);
		if (held?.kind === 'geographic' && metered?.kind === 'geographic') {
			expect(held.opticalKey).toBe(metered.opticalKey);
			expect(held.ground).toBe(metered.ground);
			expect(held.gain).toBe(2 ** -4);
		}
		h.destroy();
	});

	it('resolves a stylized sky synchronously and clears the geographic product', async () => {
		const h = harness(at(16));
		await h.deliver();
		h.setSky(skyFromPreset('golden-hour', 0));
		expect(h.resolved.look?.kind).toBe('stylized');
		expect(h.resolved.pending).toBe(false);
		h.setSky(null);
		expect(h.resolved.look).toBeNull();
		h.destroy();
	});
});
