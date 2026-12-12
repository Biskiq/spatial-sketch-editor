import { describe, expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import { WORLD_ATMOSPHERE_QUALITY } from '$lib/render/atmosphere';
import {
	onGeographicProductInstalled,
	resolveGeographicOpticalProduct,
	type GeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import { createGeographicSkyScheduler } from '$lib/render/geographic-sky-scheduler';

const { width: COARSE_SKY_WIDTH, height: COARSE_SKY_HEIGHT } = WORLD_ATMOSPHERE_QUALITY.coarse.field;
const { width: FULL_SKY_WIDTH, height: FULL_SKY_HEIGHT } = WORLD_ATMOSPHERE_QUALITY.full.field;

const TORONTO = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const BASE_UTC = Math.floor(Date.UTC(2025, 5, 21, 12, 0, 0) / 1000);

function skyAt(offsetSeconds: number) {
	return geographicSkyFrom({
		site: TORONTO,
		instant: { utcSeconds: BASE_UTC + offsetSeconds, offsetMinutes: -240 },
	});
}

describe('LF4 bounded asynchronous geographic sky scheduler', { timeout: 30_000 }, () => {
	it('coalesces rapid scrub bursts to latest-only with bounded concurrency = 1', async () => {
		let active = 0;
		let peakActive = 0;
		const resolvers: Array<() => void> = [];
		const delivered: GeographicOpticalProduct[] = [];

		const scheduler = createGeographicSkyScheduler({
			evaluate: (sky, quality) =>
				new Promise((resolve) => {
					active += 1;
					if (active > peakActive) peakActive = active;
					resolvers.push(() => {
						active -= 1;
						resolve(resolveGeographicOpticalProduct(sky, quality));
					});
				}),
		});

		// Fire 12 rapid scrub instants while the first is in flight.
		for (let i = 1; i <= 12; i += 1) {
			scheduler.request(skyAt(i * 600), 'coarse', (product) => delivered.push(product));
		}

		// Only 1 evaluation is in flight; 10 intermediate requests were coalesced.
		expect(peakActive).toBe(1);
		expect(resolvers).toHaveLength(1);
		expect(scheduler.stats().coalesced).toBe(10);

		// Finish the first (now stale) evaluation while still scrubbing: it is
		// newer than anything shown, so it is delivered as progress (E1 dial
		// witness: strict latest-only showed nothing during a continuous drag).
		resolvers.shift()!();
		await Promise.resolve();
		await Promise.resolve();
		expect(delivered).toHaveLength(1);
		expect(delivered[0]!.source.instant.utcSeconds).toBe(BASE_UTC + 600);
		expect(scheduler.stats().cancelled).toBe(0);

		// Now the latest-only (12th) scrub instant is in flight.
		expect(resolvers).toHaveLength(1);
		expect(peakActive).toBe(1);
		resolvers.shift()!();
		await Promise.resolve();
		await Promise.resolve();

		expect(delivered).toHaveLength(2);
		const latest = delivered[1]!;
		expect(latest.source.instant.utcSeconds).toBe(BASE_UTC + 12 * 600);
		expect(latest.quality).toBe('coarse');
		expect(latest.field.width).toBe(COARSE_SKY_WIDTH);
		expect(latest.field.height).toBe(COARSE_SKY_HEIGHT);
		delivered.splice(0, 1);

		// Release triggers full accepted evaluation.
		scheduler.request(skyAt(12 * 600), 'full', (product) => delivered.push(product));
		expect(resolvers).toHaveLength(1);
		resolvers.shift()!();
		await Promise.resolve();
		await Promise.resolve();

		expect(delivered).toHaveLength(2);
		expect(delivered[1]!.quality).toBe('full');
		expect(delivered[1]!.field.width).toBe(FULL_SKY_WIDTH);
		expect(delivered[1]!.field.height).toBe(FULL_SKY_HEIGHT);
		expect(scheduler.stats().coarseCompleted).toBe(2);
		expect(scheduler.stats().fullCompleted).toBe(1);
		scheduler.dispose();
	});

	it('drops a stale coarse result once the dial is released to an accepted instant', async () => {
		const resolvers: Array<() => void> = [];
		const delivered: GeographicOpticalProduct[] = [];
		const scheduler = createGeographicSkyScheduler({
			evaluate: (sky, quality) =>
				new Promise((resolve) => {
					resolvers.push(() => resolve(resolveGeographicOpticalProduct(sky, quality)));
				}),
		});
		// Instants no other case evaluates, so neither is served from the cache.
		scheduler.request(skyAt(7 * 3600 + 17), 'coarse', (product) => delivered.push(product));
		scheduler.request(skyAt(7 * 3600 + 34), 'full', (product) => delivered.push(product));
		resolvers.shift()!();
		await Promise.resolve();
		await Promise.resolve();
		expect(delivered).toHaveLength(0);
		resolvers.shift()!();
		await Promise.resolve();
		await Promise.resolve();
		expect(delivered.map((p) => [p.quality, p.source.instant.utcSeconds])).toEqual([['full', BASE_UTC + 7 * 3600 + 34]]);
		scheduler.dispose();
	});

	it('never installs a late in-flight result after cancel or Escape rollback', async () => {
		let finishInFlight: (() => void) | null = null;
		const delivered: GeographicOpticalProduct[] = [];

		const scheduler = createGeographicSkyScheduler({
			evaluate: (sky, quality) =>
				new Promise((resolve) => {
					finishInFlight = () => resolve(resolveGeographicOpticalProduct(sky, quality));
				}),
		});

		scheduler.request(skyAt(3600 * 5), 'coarse', (product) => delivered.push(product));
		expect(finishInFlight).not.toBeNull();

		// User presses Escape before the in-flight evaluation finishes.
		scheduler.cancel();
		finishInFlight!();
		await Promise.resolve();
		await Promise.resolve();

		expect(delivered).toHaveLength(0);
		expect(scheduler.stats().cancelled).toBeGreaterThanOrEqual(1);
		scheduler.dispose();
	});

	it('coarse scrub evaluation is substantially faster than full evaluation', () => {
		const coarseStart = performance.now();
		const coarse = resolveGeographicOpticalProduct(skyAt(7777), 'coarse');
		const coarseMs = performance.now() - coarseStart;

		const fullStart = performance.now();
		const full = resolveGeographicOpticalProduct(skyAt(7777), 'full');
		const fullMs = performance.now() - fullStart;

		expect(coarse.field.width).toBe(COARSE_SKY_WIDTH);
		expect(full.field.width).toBe(FULL_SKY_WIDTH);
		// Coarse has (48*24*8) = 9,216 ray steps vs full (128*64*16) = 131,072 (~14.2x fewer).
		expect(coarseMs).toBeLessThan(fullMs);
	});

	it('notifies reflection coordination only on non-cancelled full product installs', async () => {
		const installed: GeographicOpticalProduct[] = [];
		const unsubscribe = onGeographicProductInstalled((product) => installed.push(product));
		const resolvers: Array<() => void> = [];
		const scheduler = createGeographicSkyScheduler({
			evaluate: (sky, quality) =>
				new Promise((resolve) => {
					resolvers.push(() => resolve(resolveGeographicOpticalProduct(sky, quality)));
				}),
		});

		try {
			// Coarse scrub completion must not notify reflection coordination.
			scheduler.request(skyAt(9100), 'coarse', () => {});
			resolvers.shift()!();
			await Promise.resolve();
			await Promise.resolve();
			expect(installed).toHaveLength(0);

			// Cancelled full build must not notify reflection coordination.
			scheduler.request(skyAt(9200), 'full', () => {});
			scheduler.cancel();
			resolvers.shift()!();
			await Promise.resolve();
			await Promise.resolve();
			expect(installed).toHaveLength(0);

			// Accepted full build notifies reflection coordination exactly once.
			scheduler.request(skyAt(9300), 'full', () => {});
			resolvers.shift()!();
			await Promise.resolve();
			await Promise.resolve();
			expect(installed).toHaveLength(1);
			expect(installed[0]!.quality).toBe('full');
			expect(installed[0]!.source.instant.utcSeconds).toBe(BASE_UTC + 9300);
		} finally {
			unsubscribe();
			scheduler.dispose();
		}
	});
});
