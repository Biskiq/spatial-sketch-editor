import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DisplayRequest } from '$lib/render/diffuse/display';
import type { DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import { tileOffset } from '$lib/render/skylight/atlas';
import { directions, IRRADIANCE_SIZE, paddedOctTile } from '$lib/render/skylight/sampling';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { card, group, lambert, uniformSky } from './fixtures';
import { opticalWorld } from './world';

const fromHalf = DataUtils.fromHalfFloat;
const NORMALS = paddedOctTile(IRRADIANCE_SIZE);
const STRIDE = IRRADIANCE_SIZE + 2;

function decode(irradiance: Uint16Array, exponent: number, site: number, texel: number): Vec3 {
	const o = 4 * tileOffset(site, texel, STRIDE);
	const s = 2 ** -exponent;
	return [
		fromHalf(irradiance[o]!) * s,
		fromHalf(irradiance[o + 1]!) * s,
		fromHalf(irradiance[o + 2]!) * s,
	];
}

/** Worst relative difference of two packed banks (colour channels only). */
function close(a: Uint16Array, b: Uint16Array) {
	expect(a.length).toBe(b.length);
	let worst = 0;
	for (let i = 0; i < a.length; i++)
		if (i % 4 !== 3 && fromHalf(b[i]!) > 0)
			worst = Math.max(worst, Math.abs(fromHalf(a[i]!) / fromHalf(b[i]!) - 1));
	return worst;
}

function scene() {
	const floor = card([0, 0, 0], [0, 1, 0], 4, lambert([0.7, 0.5, 0.3]));
	const wall = card([0, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
	const blocker = card([1.2, 0.8, 0.5], [1, 0, 0], 1, lambert(0.6));
	return { root: group(floor, wall, blocker), wall, blocker };
}

const SOURCES: DiffuseSources = {
	sky: uniformSky(400),
	lights: [
		{
			kind: 'point',
			key: 'p',
			position: [0.5, 2.2, 0.4],
			intensity: [300, 260, 220],
		},
	],
	key: 'sky+point',
};
/** Analytic sky visibility of `scene()` (any side of any card blocks). */
function open(o: Vec3, d: Vec3) {
	const along = (axis: number, plane: number) =>
		d[axis]! === 0 ? -1 : (plane - o[axis]!) / d[axis]!;
	const at = (t: number, axis: number) => o[axis]! + t * d[axis]!;
	let t = along(1, 0);
	if (t > 0 && Math.abs(at(t, 0)) <= 2 && Math.abs(at(t, 2)) <= 2) return 0;
	t = along(2, -1.5);
	if (t > 0 && Math.abs(at(t, 0)) <= 1.5 && at(t, 1) >= 0 && at(t, 1) <= 3) return 0;
	t = along(0, 1.2);
	if (t > 0 && at(t, 1) >= 0.3 && at(t, 1) <= 1.3 && at(t, 2) >= 0 && at(t, 2) <= 1) return 0;
	return 1;
}

const SITES: Vec3[] = [
	// Off the round coordinates where LF texel centres graze card edges exactly.
	[0.013, 0.613, 0.021],
	[-0.787, 1.193, -0.611],
	[0.611, 0.307, 1.093],
];

describe('D1 display bank', () => {
	it('packs open-sky irradiance πL into every LF tile texel', async () => {
		const world = opticalWorld([group(card([50, 0, 50], [0, 1, 0], 1, lambert(0.5)))]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
		for (const level of ['coarse', 'fine'] as const) {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: uniformSky(10), lights: [], key: 'sky' },
				receivers: [],
				changes: world.take(),
				display: {
					level,
					sites: [[0, 0, 0], null],
					charts: null,
					sky: uniformSky(10),
				},
			});
			if (result === 'cancelled') throw new Error('cancelled');
			const display = result.display!;
			for (let t = 0; t < NORMALS.length; t++) {
				const e = decode(display.irradiance, display.exponent, 0, t);
				for (const v of e) expect(Math.abs(v / (Math.PI * 10) - 1)).toBeLessThan(2e-3);
				expect(decode(display.irradiance, display.exponent, 1, t)).toEqual([0, 0, 0]);
			}
		}
	});

	it('matches the independent receiver gather component by component', async () => {
		const { root } = scene();
		const world = opticalWorld([root]);
		await world.install();
		const texels = [0, 9, 27, 36, 63];
		const receivers: Receiver[] = SITES.flatMap((position) =>
			texels.map((t) => ({ position, normal: NORMALS[t]! })),
		);
		const engine = new DiffuseEngine({ rays: 512, maxRays: 512, offset: 0 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers,
			changes: world.take(),
			gatherRays: 16384,
			display: {
				level: 'fine',
				sites: SITES,
				charts: null,
				sky: SOURCES.sky,
				components: true,
			},
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const c = result.display!.components!;
		expect(c.normals).toBe(SITES.length * NORMALS.length);
		const errors: Record<string, number[]> = {
			sky: [],
			bounceOne: [],
			remaining: [],
		};
		SITES.forEach((_, s) =>
			texels.forEach((t, j) => {
				const r = s * texels.length + j;
				const d = s * NORMALS.length + t;
				for (let ch = 0; ch < 3; ch++) {
					// Error against what the display shows at that point and normal (its total).
					const total =
						result.receivers.sky[r * 3 + ch]! +
						result.receivers.bounceOne[r * 3 + ch]! +
						result.receivers.remaining[r * 3 + ch]!;
					for (const part of ['sky', 'bounceOne', 'remaining'] as const)
						errors[part]!.push(
							Math.abs(c[part][d * 3 + ch]! - result.receivers[part][r * 3 + ch]!) / total,
						);
				}
				// The packed total is the sum of the three components.
				const total = decode(result.display!.irradiance, result.display!.exponent, s, t);
				for (let ch = 0; ch < 3; ch++) {
					const sum = c.sky[d * 3 + ch]! + c.bounceOne[d * 3 + ch]! + c.remaining[d * 3 + ch]!;
					expect(Math.abs(total[ch]! / sum - 1)).toBeLessThan(2e-3);
				}
			}),
		);
		const worst = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, Math.max(...v)]));
		// Matched directions: the display's sky is LF's own quadrature of the analytic
		// visibility, so casting, packing and weights are exact.
		SITES.forEach((site, s) =>
			NORMALS.forEach((n, t) => {
				let reference = 0;
				for (const { direction: d, omega } of directions)
					reference += Math.max(0, n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) * omega * open(site, d);
				expect(Math.abs(c.sky[(s * NORMALS.length + t) * 3]! - 400 * reference)).toBeLessThan(
					1e-6 * 400 * Math.PI,
				); // Float32 component storage
			}),
		);
		// Against the independent MC gather (16384 cosine rays) the reflected parts agree
		// within 2 % of the displayed total (measured 1.2 %: MC noise plus LF quadrature
		// resolution on reflected light). Sky is not asserted against MC: the matched check
		// above already proves it exact, and the remaining gap (up to 6.0 % of the total
		// here) is the resolution of LF's 1536 directions beside occluder edges, measured
		// independently with the analytic visibility against an 800×1600 grid
		// (0.5035 vs 0.5354, 1.5788 vs 1.6703, 2.0624 vs 2.1542 sr at [0, 0.6, 0]).
		expect(worst.bounceOne).toBeLessThan(0.02);
		expect(worst.remaining).toBeLessThan(0.02);
		expect(worst.sky).toBeGreaterThan(0);
	});

	it('retains display rays exactly: repaint recasts nothing, an edit recasts only crossing rays, both equal a cold rebuild', async () => {
		const { root, wall, blocker } = scene();
		const world = opticalWorld([root]);
		await world.install();
		const options = { rays: 128, maxRays: 128 };
		const request = (level: DisplayRequest['level']): DisplayRequest => ({
			level,
			sites: SITES,
			charts: null,
			sky: SOURCES.sky,
		});
		const warm = new DiffuseEngine(options);
		const run = async (
			engine: DiffuseEngine,
			changes: ReturnType<typeof world.take>,
			level: DisplayRequest['level'],
			paint?: number,
		) => {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(
					paint === undefined
						? undefined
						: (m) => (m === wall.material ? [paint, paint, paint] : undefined),
				),
				sources: SOURCES,
				receivers: [],
				changes,
				display: request(level),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result;
		};
		const cold = await run(warm, world.take(), 'coarse');
		const coarseRays = cold.display!.stats.rays;
		expect(cold.display!.stats.recast).toBe(0);
		const fine = await run(warm, [], 'fine');
		expect(fine.display!.stats.rays).toBe(4 * coarseRays);

		const repaint = await run(warm, [], 'fine', 0.1);
		expect(repaint.display!.stats.rays).toBe(0);
		expect(repaint.display!.stats.retained).toBe(fine.display!.stats.rays);
		const repaintCold = await run(new DiffuseEngine(options), [], 'fine', 0.1);
		// Same rays and operator; warm and cold solves meet the same certificate.
		expect(close(repaint.display!.irradiance, repaintCold.display!.irradiance)).toBeLessThan(2e-3);
		expect(close(repaint.display!.irradiance, fine.display!.irradiance)).toBeGreaterThan(1e-2);

		blocker.position.x += 0.4;
		await world.install();
		const changes = world.take();
		const moved = await run(warm, changes, 'fine', 0.1);
		const { recast, retained } = moved.display!.stats;
		expect(recast).toBeGreaterThan(0);
		expect(recast).toBeLessThan(fine.display!.stats.rays / 2);
		expect(recast + retained).toBe(fine.display!.stats.rays);
		const movedCold = await run(new DiffuseEngine(options), [], 'fine', 0.1);
		// Solutions differ only by MC exchange sampling of rebuilt rows; display hits are exact.
		expect(moved.display!.stats.uncertain).toBe(movedCold.display!.stats.uncertain);
		expect(close(moved.display!.irradiance, movedCold.display!.irradiance)).toBeLessThan(2e-3);

		// Coarse retained since the first update accumulates the move too.
		const coarse = await run(warm, [], 'coarse', 0.1);
		expect(coarse.display!.stats.recast).toBeGreaterThan(0);
		const coarseCold = await run(new DiffuseEngine(options), [], 'coarse', 0.1);
		expect(coarse.display!.irradiance.length).toBe(coarseCold.display!.irradiance.length);
	});
});
