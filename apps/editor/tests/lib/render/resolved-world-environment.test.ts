// @vitest-environment jsdom
/**
 * The resolved World environment retains its product while a geographic edit
 * evaluates, so the ground, plate, background and view gain stay on one product
 * and one exposure; an exposure-only edit never asks the producer for more.
 */
import { describe, expect, it } from 'vitest';
import { geographicSkyFrom, skyFromPreset } from '@portfolio/project-model/units';
import {
	getGeographicProducerStats,
	resolveGeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import { sunShadowKey, type WorldEnvironmentFrame } from '$lib/render/world-environment';
import { skylightAdmit } from '$lib/render/skylight/publication.svelte';
import { harness } from './__fixtures__/resolved-environment-root.svelte';

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const at = (hour: number) =>
	geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds: Math.floor(Date.UTC(2025, 2, 20, hour, 20, 0) / 1000), offsetMinutes: -240 },
	});

describe('resolved World environment', { timeout: 30_000 }, () => {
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

	it('keeps the previous product until the spatial skylight presents the next', async () => {
		const h = harness(at(16), { gated: true });
		await h.deliver();
		// The first product shows at once: there is no previous one to keep.
		const first = h.resolved.look;
		expect(first?.kind).toBe('geographic');

		h.setSky(at(22));
		await h.deliver();
		// Delivered but not yet integrated by LF5: the World stays on the old product.
		expect(h.resolved.look).toBe(first);
		expect(h.resolved.pending).toBe(true);

		h.present(resolveGeographicOpticalProduct(at(22) as never, 'full').opticalKey);
		expect(h.resolved.look).not.toBe(first);
		expect(h.resolved.pending).toBe(false);
		h.destroy();
	});

	it('never admits a superseded accepted product while LF5 still presents the previous', async () => {
		const h = harness(at(16), { gated: true });
		await h.deliver();
		const a = h.resolved.look;
		h.setSky(at(18));
		await h.deliver(); // B delivered, not presented
		h.setSky(at(20)); // C requested: B is superseded, not a preview
		expect(h.resolved.look).toBe(a);
		expect(h.resolved.pending).toBe(true);
		h.present(resolveGeographicOpticalProduct(at(18) as never, 'full').opticalKey);
		expect(h.resolved.look).toBe(a); // even a presented B is not C's Sky
		await h.deliver();
		expect(h.resolved.look).toBe(a);
		h.present(resolveGeographicOpticalProduct(at(20) as never, 'full').opticalKey);
		const c = h.resolved.look;
		expect(c?.kind === 'geographic' && c.opticalKey).toBe(
			resolveGeographicOpticalProduct(at(20) as never, 'full').opticalKey,
		);
		expect(h.resolved.pending).toBe(false);
		h.destroy();
	});

	it('shows a live preview product at once and gates the accepted edit again', async () => {
		const h = harness(at(16), { gated: true });
		await h.deliver();
		const a = h.resolved.look;
		h.setSky(at(19), { preview: true });
		await h.deliver();
		const preview = h.resolved.look;
		expect(preview).not.toBe(a); // responsive: no LF5 wait while scrubbing
		expect(h.resolved.pending).toBe(false);
		h.setSky(at(21)); // accepted: waits for LF5 again
		await h.deliver();
		expect(h.resolved.look).toBe(preview);
		expect(h.resolved.pending).toBe(true);
		h.present(resolveGeographicOpticalProduct(at(21) as never, 'full').opticalKey);
		expect(h.resolved.pending).toBe(false);
		h.destroy();
	});

	it('names the product on screen as a draft only while the Sky is dragged', async () => {
		const shown = (hour: number) => resolveGeographicOpticalProduct(at(hour) as never, 'full').opticalKey;
		const h = harness(at(16), { gated: true });
		await h.deliver();
		expect(h.resolved.draft).toBeNull();
		h.setSky(at(17), { preview: true });
		// Until the first draft is worked out, light keeps to the Sky on screen.
		expect(h.resolved.draft?.opticalKey).toBe(shown(16));
		await h.deliver();
		expect(h.resolved.draft?.opticalKey).toBe(shown(17));
		h.setSky(at(17));
		expect(h.resolved.draft).toBeNull();
		h.destroy();
	});

	it('moves the shadow of the Sun with the Sun on screen, not with the one asked for', async () => {
		const bounds = { min: [-4, 0, -4], max: [4, 4, 4] } as const;
		const frame = { bounds, shadowBounds: bounds, groundY: 0, flatGround: true } as unknown as WorldEnvironmentFrame;
		const h = harness(at(16), { gated: true });
		await h.deliver();
		const key = () => sunShadowKey(h.resolved.look, frame);
		const noon = key();
		h.setSky(at(19));
		await h.deliver();
		expect(key()).toBe(noon);
		h.present(resolveGeographicOpticalProduct(at(19) as never, 'full').opticalKey);
		expect(key()).not.toBe(noon);
		h.destroy();
	});

	it('admits only the accepted Sky\'s product, once presented', () => {
		const product = resolveGeographicOpticalProduct(at(16) as never, 'full');
		const presented = new Set<string>();
		const admit = (sky: Parameters<typeof skylightAdmit>[0] extends () => infer S ? S : never) =>
			skylightAdmit(() => sky, (p) => presented.has(p.opticalKey))(product);
		expect(admit(null)).toBe(true);
		expect(admit(skyFromPreset('daylight', 0))).toBe(true);
		expect(admit(at(16))).toBe(false);
		expect(admit(at(18))).toBe(false);
		presented.add(product.opticalKey);
		expect(admit(at(16))).toBe(true);
		expect(admit(at(18))).toBe(false);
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
