// Paired correction on the authored Exhibition. Compare two independent estimates
// of filter minus raw, so noise in the raw reference cancels within a pair.
import { it } from 'vitest';
import { buildReal } from 'lab-fixture';
import { PerspectiveCamera, Vector3 } from 'three';
import { createLightSet } from '$lib/render/transport/lights';
import { newStats, tracePathSample } from '$lib/render/transport/path';
import { sampler } from '$lib/render/transport/random';
import { createBounceFilter } from 'lab-filter';
const W = 100,
	H = 63,
	N = W * H;
const Y = (v: any, i = 0) => v[i] * 0.2126 + v[i + 1] * 0.7152 + v[i + 2] * 0.0722;
it('paired layer ablations', async () => {
	const fx = await buildReal();
	await fx.host.run(1, fx.epoch(), fx.d1Job(), () => false);
	const ctx = {
		scene: fx.scene,
		shading: new Map(fx.shading),
		closure: fx.host.closure(fx.epoch(), fx.sources.key)?.closure,
		fog: [],
		medium: null,
		lights: createLightSet(fx.sources),
		stats: newStats(),
	};
	if (!ctx.closure) throw Error('Missing closure');
	const cam = new PerspectiveCamera(58, W / H, 0.05, 100);
	const origin = [3, 1.6, 5.35];
	cam.position.set(...origin);
	cam.lookAt(3, 0.85, 2.4);
	cam.updateMatrixWorld(true);
	function take(seed: number, n: number) {
		const t = performance.now(),
			raw = new Float64Array(N),
			names: string[] = [];
		const bf = createBounceFilter(W, H, 3);
		let failed = 0;
		for (let p = 0; p < N; p++)
			for (let s = 0; s < n; s++) {
				const r = sampler(seed, p, s);
				const direction = new Vector3(
					(((p % W) + r.next()) / W) * 2 - 1,
					1 - ((Math.floor(p / W) + r.next()) / H) * 2,
					0.5,
				)
					.unproject(cam)
					.sub(cam.position)
					.normalize()
					.toArray();
				const e = tracePathSample(
					ctx,
					{ origin, direction, stack: [], stratum: s, rotation: 0 },
					r,
				);
				if (!e.qualified) {
					failed++;
					continue;
				}
				raw[p] += Y(e.radiance) / n;
				if (!e.bounce) continue;
				const b = e.bounce;
				const v = Array(9).fill(0);
				const offset = b.surface.endsWith('|diffuse') ? 0 : 3;
				for (let k = 0; k < 3; k++) {
					v[offset + k] = e.bouncedLight[k];
					v[6 + k] = e.bouncedLight[k];
				}
				names[p] = b.surface;
				bf.add(p, b, v);
			}
		console.log('draw', seed, n, failed, Math.round(performance.now() - t));
		return {
			raw,
			names,
			filter(px = 2, m = 0.05, r = 0.1) {
				Object.assign(globalThis, { labPx: px, labM: m, labReach: r });
				let g = bf.correctionSteps(),
					u = g.next();
				while (!u.done) u = g.next();
				return [0, 3, 6].map((k) => raw.map((_, p) => Y(u.value, p * 9 + k) / n));
			},
		};
	}
	const pilot = take(303, 16),
		mask = pilot.filter(2, 0, 0.2)[2].map((v, i) => v + pilot.raw[i]);
	const med = mask.slice().sort()[N >> 1];
	const blocks: number[][] = [];
	for (let y = 0; y + 5 <= H; y += 5)
		for (let x = 0; x + 5 <= W; x += 5) {
			const b = Array.from({ length: 25 }, (_, i) => (y + Math.floor(i / 5)) * W + x + (i % 5));
			if (b.every((p) => mask[p] < 10 * med)) blocks.push(b);
		}
	console.log('mask', med, mask.filter((v) => v < med * 10).length, blocks.length);
	const sum = (b: number[], a: any) => b.reduce((t, p) => t + a[p] / 25, 0);
	const len = Number(process.env.SPP ?? 64),
		K = Number(process.env.PAIRS ?? 5);
	for (let j = 0; j < K; j++) {
		const a = take(404 + j * 1111, len),
			b = take(505 + j * 1111, len);
		const M = blocks.reduce((t, g) => t + sum(g, a.raw) * sum(g, b.raw), 0);
		for (const w of [
			[2, 0.05, 0.1],
			[1, 0.02, 0.03],
			[0, 0, 0.03],
			[0, 0.005, 0.01],
			[2, 0, 0],
			[0, 0, 0.1],
		]) {
			const aa = a.filter(...w),
				bb = b.filter(...w);
			const z = blocks
				.map((g) => {
					const i = g[0];
					return {
						x: i % W,
						y: Math.floor(i / W),
						id: a.names[g[12]],
						v: aa.map((v, k) => (sum(g, v) * sum(g, bb[k])) / M),
						base: sum(g, a.raw),
						delta: sum(g, aa[2]),
					};
				})
				.sort((a, b) => b.v[2] - a.v[2]);
			const bias = aa.map((_, k) => z.reduce((s, o) => s + o.v[k], 0));
			let noise = 0,
				den = 0;
			for (let p = 0; p < N; p++)
				if (mask[p] < 10 * med) {
					const u = a.raw[p] + aa[2][p],
						v = b.raw[p] + bb[2][p];
					noise += (u - v) ** 2 / 2;
					den += u * v;
				}
			const signed =
				blocks.reduce((s, g) => s + sum(g, aa[2]) + sum(g, bb[2]), 0) /
				blocks.reduce((s, g) => s + sum(g, a.raw) + sum(g, b.raw), 0);
			console.log(
				'result',
				JSON.stringify({
					j,
					w,
					bias,
					signed,
					noise: Math.sqrt(noise / den),
					...(w[0] === 2 && w[1] ? { top: z.slice(0, 5) } : {}),
				}),
			);
		}
	}
});
