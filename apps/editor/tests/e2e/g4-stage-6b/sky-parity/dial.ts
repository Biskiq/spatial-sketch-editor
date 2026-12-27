/** The sky scheduler of the app under a dragged dial: what comes when, and what the page feels. */
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import { DEFAULT_SKY_SITE } from '$lib/render/geographic-environment';
import './canvas';
import { createGeographicSkyScheduler } from '$lib/render/geographic-sky-scheduler';

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const at = (sorted: number[], share: number) =>
	sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;

async function dialSky(seconds: number) {
	const scheduler = createGeographicSkyScheduler();
	const long: number[] = [];
	new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) long.push(entry.duration);
	}).observe({ type: 'longtask' });
	const base = geographicSkyFrom({
		site: { ...DEFAULT_SKY_SITE },
		instant: { utcSeconds: 1_750_514_400, offsetMinutes: -240 },
	});
	const haze = (depth: number): SceneGeographicSky => ({
		...base,
		atmosphere: { ...base.atmosphere, aerosolOpticalDepth: depth },
	});
	const hour = (hours: number): SceneGeographicSky => ({
		...base,
		instant: { ...base.instant, utcSeconds: base.instant.utcSeconds + Math.round(3600 * hours) },
	});
	/** Asks for the finished sky and waits until it is the qualified one. */
	const full = (sky: SceneGeographicSky) => {
		const from = performance.now();
		let first: { ms: number; transport: string } | undefined;
		return new Promise<object>((resolve) => {
			scheduler.request(sky, 'full', ({ validity }) => {
				const ms = Math.round(performance.now() - from);
				first ??= { ms, transport: validity.transport };
				if (validity.transport === 'directional') resolve({ first, qualifiedMs: ms });
			});
		});
	};
	const drag = async (skyAt: (share: number) => SceneGeographicSky) => {
		const gaps: number[] = [];
		const waits: number[] = [];
		const transports: Record<string, number> = {};
		long.length = 0;
		const from = performance.now();
		let last = await frame();
		while (performance.now() - from < 1000 * seconds) {
			const asked = performance.now();
			scheduler.request(skyAt((asked - from) / (1000 * seconds)), 'coarse', ({ validity }) => {
				waits.push(performance.now() - asked);
				transports[validity.transport] = (transports[validity.transport] ?? 0) + 1;
			});
			const now = await frame();
			gaps.push(now - last);
			last = now;
		}
		const sorted = (list: number[]) => list.sort((a, b) => a - b).map(Math.round);
		const [frames, pictures] = [sorted(gaps), sorted(waits)];
		return {
			frames: { p95: at(frames, 0.95), most: frames.at(-1) },
			longTasks: long.length,
			pictures: { count: pictures.length, p50: at(pictures, 0.5), p95: at(pictures, 0.95), transports },
			release: await full(skyAt(1)),
		};
	};
	const result = {
		shipped: await full(base),
		newRecipe: await full(haze(0.09)),
		hour: await drag((share) => hour(4 * share)),
		haze: await drag((share) => haze(0.005 * 100 ** share)),
		dense: await full(haze(2)),
		stats: scheduler.stats(),
	};
	scheduler.dispose();
	return result;
}

(window as unknown as { dialSky: typeof dialSky }).dialSky = dialSky;
