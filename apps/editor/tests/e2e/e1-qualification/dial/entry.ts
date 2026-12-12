/**
 * E1 time-dial and asynchronous-preparation witness. Drives the production
 * scheduler exactly as the Stage does (its own evaluation worker and the
 * directional preparation pool) and measures, on the main thread:
 * - frame intervals and long tasks while a dial drag requests a coarse instant
 *   every frame, before and after the directional table exists;
 * - latency of delivered coarse products and release → full settle;
 * - time from the first (preview) product to the directional upgrade;
 * - abandonment when the recipe changes during preparation;
 * - dense haze (AOD 2) through the browser pool: block progress over time, a
 *   cancellation (cleared Sky) mid-job and its release latency, then a full
 *   preparation to the directional upgrade;
 * - worker counts, the main-realm product cache and the JS heap after idle and
 *   after dispose.
 * `window.__e1Dial.run()` returns the record; `dial.mjs` drives it.
 */
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import {
	geographicProductResidency,
	type GeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import { createGeographicSkyScheduler } from '$lib/render/geographic-sky-scheduler';

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const DUSK = 1742515134; // Toronto, 2025-03-20, Sun −6°
const NATURAL = geographicSkyFrom({ site: SITE, instant: { utcSeconds: DUSK, offsetMinutes: -240 } });
const skyAt = (utcSeconds: number, aod?: number): SceneGeographicSky => ({
	...NATURAL,
	instant: { ...NATURAL.instant, utcSeconds },
	atmosphere: aod === undefined ? NATURAL.atmosphere : { ...NATURAL.atmosphere, aerosolOpticalDepth: aod },
});

const quantile = (xs: number[], q: number) =>
	xs.length === 0 ? null : [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]!;
const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
const heap = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;

type Delivery = { at: number; product: GeographicOpticalProduct };

async function run() {
	const longTasks: { start: number; duration: number }[] = [];
	const observer = new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
	});
	try {
		observer.observe({ type: 'longtask', buffered: false });
	} catch {
		/* not supported */
	}
	const scheduler = createGeographicSkyScheduler();
	const deliveries: Delivery[] = [];
	const requestedAt = new Map<string, number>();
	const keyOf = (sky: SceneGeographicSky, quality: string) =>
		`${quality}|${sky.instant.utcSeconds}|${sky.atmosphere.aerosolOpticalDepth}`;
	const onResult = (product: GeographicOpticalProduct) => deliveries.push({ at: performance.now(), product });
	function request(sky: SceneGeographicSky, quality: 'coarse' | 'full') {
		requestedAt.set(keyOf(sky, quality), performance.now());
		scheduler.request(sky, quality, onResult);
	}
	const latencyOf = (d: Delivery) => {
		const t = requestedAt.get(keyOf(d.product.source, d.product.quality));
		return t === undefined ? null : d.at - t;
	};
	async function until(predicate: () => boolean, timeoutMs: number): Promise<number | null> {
		const start = performance.now();
		while (!predicate()) {
			if (performance.now() - start > timeoutMs) return null;
			await new Promise((done) => setTimeout(done, 20));
		}
		return performance.now() - start;
	}

	/** A dial drag: one coarse request per frame for `ms`, then release to full. */
	async function drag(label: string, from: number, ms: number) {
		const first = deliveries.length;
		const tasksBefore = longTasks.length;
		const intervals: number[] = [];
		let last = await frame();
		const start = last;
		let t = from;
		while (last - start < ms) {
			t += 45;
			request(skyAt(t), 'coarse');
			const now = await frame();
			intervals.push(now - last);
			last = now;
		}
		const releasedAt = performance.now();
		const release = skyAt(t);
		request(release, 'full');
		const settle = await until(
			() => deliveries.slice(first).some((d) => d.product.quality === 'full' && d.product.source.instant.utcSeconds === t),
			60_000,
		);
		const during = deliveries.slice(first).filter((d) => d.at < releasedAt && d.product.quality === 'coarse');
		const latencies = during.map(latencyOf).filter((v): v is number => v !== null);
		const finalProduct = deliveries.at(-1)?.product;
		return {
			label,
			frames: intervals.length,
			frameP95Ms: quantile(intervals, 0.95),
			frameMaxMs: Math.max(...intervals),
			longTasks: longTasks.slice(tasksBefore).map((x) => Math.round(x.duration)),
			coarseDelivered: during.length,
			coarseLatencyP50Ms: quantile(latencies, 0.5),
			coarseLatencyP95Ms: quantile(latencies, 0.95),
			coarseTransports: [...new Set(during.map((d) => d.product.validity.transport))],
			settleMs: settle,
			settledTransport: finalProduct?.validity.transport ?? null,
			endInstant: t,
		};
	}

	/** Preparation progress, sampled every 250 ms until `done`. */
	async function progressUntil(done: () => boolean, timeoutMs: number) {
		const start = performance.now();
		/** [ms, blocks solved, blocks in all, steps solved]. */
		const samples: [number, number, number, number][] = [];
		while (!done() && performance.now() - start < timeoutMs) {
			const p = scheduler.stats().preparation!;
			samples.push([Math.round(performance.now() - start), p.blocksDone, p.blocksTotal, p.stepsSolved]);
			await new Promise((r) => setTimeout(r, 250));
		}
		return { ms: done() ? performance.now() - start : null, samples };
	}

	async function densePreparation() {
		const sky = skyAt(DUSK + 600, 2);
		const before = scheduler.stats().preparation!;
		// Cancelled mid-block, once the workers have solved some steps (the Sky is cleared).
		request(sky, 'full');
		const firstSteps = await progressUntil(() => scheduler.stats().preparation!.stepsSolved >= 12, 120_000);
		const cancelledAt = performance.now();
		scheduler.cancel();
		const released = await until(() => scheduler.stats().preparation!.liveWorkers === 0, 10_000);
		const afterCancel = scheduler.stats().preparation!;
		await new Promise((r) => setTimeout(r, 300));
		// Requested again: prepared to the directional upgrade.
		const t0 = performance.now();
		request(sky, 'full');
		const full = await progressUntil(
			() =>
				deliveries.some(
					(d) =>
						d.at > t0 &&
						d.product.source.atmosphere.aerosolOpticalDepth === 2 &&
						d.product.validity.transport === 'directional',
				),
			300_000,
		);
		const after = scheduler.stats().preparation!;
		return {
			aerosolOpticalDepth: 2,
			firstSteps,
			cancellation: {
				releaseMs: released,
				abandoned: afterCancel.abandoned - before.abandoned,
				liveWorkersAfter: afterCancel.liveWorkers,
				noUpgradeAfterCancel: !deliveries.some(
					(d) =>
						d.at > cancelledAt &&
						d.at < t0 &&
						d.product.source.atmosphere.aerosolOpticalDepth === 2,
				),
			},
			qualifyMs: full.ms,
			preparationMs: after.lastDurationMs,
			progress: full.samples,
		};
	}

	const heapStart = heap();
	const t0 = performance.now();
	request(skyAt(DUSK), 'full');
	const firstMs = await until(() => deliveries.length > 0, 60_000);
	const firstTransport = deliveries[0]?.product.validity.transport ?? null;
	// Drag while the directional table is being prepared.
	const preparing = await drag('during-preparation', DUSK, 3_000);
	const upgradeMs = await until(
		() => deliveries.some((d) => d.product.validity.transport === 'directional'),
		180_000,
	);
	const upgradedAfterMs = upgradeMs === null ? null : performance.now() - t0;
	const statsAfterUpgrade = scheduler.stats();
	// Drag with the directional table resident.
	const directional = await drag('directional', preparing.endInstant, 3_000);
	// Recipe changes during preparation: the first is abandoned for the latest.
	// The second recipe is requested while the first one's job is running and must abandon it.
	const before = scheduler.stats().preparation!;
	request(skyAt(DUSK, 0.2), 'full');
	const firstRunning =
		(await until(() => scheduler.stats().preparation!.started === before.started + 1, 60_000)) !== null &&
		scheduler.stats().preparation!.liveWorkers > 0;
	request(skyAt(DUSK, 0.4), 'full');
	const abandoned = scheduler.stats().preparation!.abandoned - before.abandoned;
	const recipeUpgradeMs = await until(
		() =>
			deliveries.some(
				(d) => d.product.source.atmosphere.aerosolOpticalDepth === 0.4 && d.product.validity.transport === 'directional',
			),
		180_000,
	);
	const dense = await densePreparation();
	const idleMs = await until(() => scheduler.stats().preparation?.liveWorkers === 0, 30_000);
	const idle = { stats: scheduler.stats(), residency: geographicProductResidency(), heap: heap(), idleMs };
	scheduler.dispose();
	await new Promise((done) => setTimeout(done, 200));
	observer.disconnect();
	return {
		userAgent: navigator.userAgent,
		hardwareConcurrency: navigator.hardwareConcurrency,
		heapStart,
		firstMs,
		firstTransport,
		upgradedAfterMs,
		statsAfterUpgrade,
		drags: [preparing, directional],
		recipeChange: { upgradeMs: recipeUpgradeMs, firstRunning, abandoned },
		dense,
		idle,
		disposed: scheduler.stats(),
	};
}

(window as unknown as { __e1Dial: { run: typeof run } }).__e1Dial = { run };
document.getElementById('log')!.textContent = 'ready';
