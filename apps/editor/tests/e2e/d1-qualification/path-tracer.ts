/**
 * Independent multibounce reference: an analytic path tracer over axis-aligned
 * Lambertian boxes. It shares nothing with D1 or V1 (own intersection, own sampler,
 * no patches): irradiance at a point is the cosine-weighted estimate of
 * L_in = Σ_k (Π ρ) · direct, with next-event estimation to point lights at every
 * vertex, escaping rays reading the sky, and Russian roulette after depth 3.
 * Contributions are tallied by reflection count so depth 0 (direct + unreflected
 * sky), depth 1 and depth ≥ 2 can be compared with D1's separated components.
 */
export type V = [number, number, number];
export type Box = { min: V; max: V; albedo: V };
export type Lamp = { position: V; intensity: V };
export type Sky = ((d: V) => V) | null;

const EPS = 1e-6;
const OFFSET = 1e-5;

function rng(seed: number) {
	let s = (seed * 2654435761) >>> 0 || 1;
	return () => {
		s ^= s << 13;
		s >>>= 0;
		s ^= s >>> 17;
		s ^= s << 5;
		s >>>= 0;
		return s / 4294967296;
	};
}

type Hit = { t: number; box: number; normal: V };

function intersect(boxes: readonly Box[], o: V, d: V, tMax: number): Hit | null {
	let best: Hit | null = null;
	let limit = tMax;
	for (let b = 0; b < boxes.length; b++) {
		const { min, max } = boxes[b]!;
		let t0 = -Infinity;
		let t1 = Infinity;
		let axis = -1;
		let sign = 0;
		for (let k = 0; k < 3; k++) {
			if (Math.abs(d[k]!) < 1e-15) {
				if (o[k]! < min[k]! || o[k]! > max[k]!) {
					t0 = Infinity;
					break;
				}
				continue;
			}
			const inv = 1 / d[k]!;
			let near = (min[k]! - o[k]!) * inv;
			let far = (max[k]! - o[k]!) * inv;
			let s = -1;
			if (near > far) {
				[near, far] = [far, near];
				s = 1;
			}
			if (near > t0) {
				t0 = near;
				axis = k;
				sign = s;
			}
			t1 = Math.min(t1, far);
		}
		if (t0 > t1 || t0 < EPS || t0 >= limit || axis < 0) continue;
		const normal: V = [0, 0, 0];
		normal[axis] = sign;
		best = { t: t0, box: b, normal };
		limit = t0;
	}
	return best;
}

function frame(n: V): [V, V] {
	const a: V = Math.abs(n[0]) > 0.5 ? [0, 1, 0] : [1, 0, 0];
	const t: V = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]];
	const l = Math.hypot(...t);
	const u: V = [t[0] / l, t[1] / l, t[2] / l];
	return [u, [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]]];
}

function cosine(n: V, random: () => number): V {
	const [u, v] = frame(n);
	const r = Math.sqrt(random());
	const phi = 2 * Math.PI * random();
	const a = r * Math.cos(phi);
	const b = r * Math.sin(phi);
	const c = Math.sqrt(Math.max(0, 1 - r * r));
	return [a * u[0] + b * v[0] + c * n[0], a * u[1] + b * v[1] + c * n[1], a * u[2] + b * v[2] + c * n[2]];
}

function direct(boxes: readonly Box[], lamps: readonly Lamp[], p: V, n: V): V {
	const e: V = [0, 0, 0];
	for (const lamp of lamps) {
		const d: V = [lamp.position[0] - p[0], lamp.position[1] - p[1], lamp.position[2] - p[2]];
		const dist = Math.hypot(...d);
		const dir: V = [d[0] / dist, d[1] / dist, d[2] / dist];
		const c = dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2];
		if (c <= 0) continue;
		if (intersect(boxes, p, dir, dist - EPS)) continue;
		const scale = c / Math.max(dist * dist, 0.01);
		for (let k = 0; k < 3; k++) e[k] += lamp.intensity[k]! * scale;
	}
	return e;
}

/** Irradiance at (p, n) split by reflection count: [depth 0, depth 1, depth ≥ 2]. */
export function traceIrradiance(boxes: readonly Box[], lamps: readonly Lamp[], sky: Sky, p: V, n: V, paths: number, seed: number) {
	const random = rng(seed);
	const origin: V = [p[0] + n[0] * OFFSET, p[1] + n[1] * OFFSET, p[2] + n[2] * OFFSET];
	const depths: [V, V, V] = [direct(boxes, lamps, origin, n), [0, 0, 0], [0, 0, 0]];
	const sum: [V, V, V] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
	for (let i = 0; i < paths; i++) {
		let o = origin;
		let normal = n;
		const throughput: V = [1, 1, 1];
		for (let depth = 0; ; depth++) {
			const d = cosine(normal, random);
			const hit = intersect(boxes, o, d, Infinity);
			const bin = Math.min(depth, 2);
			if (!hit) {
				if (sky) {
					const l = sky(d);
					for (let k = 0; k < 3; k++) sum[bin]![k] += Math.PI * throughput[k]! * l[k]!;
				}
				break;
			}
			const q: V = [o[0] + d[0] * hit.t, o[1] + d[1] * hit.t, o[2] + d[2] * hit.t];
			const albedo = boxes[hit.box]!.albedo;
			for (let k = 0; k < 3; k++) throughput[k] *= albedo[k]!;
			o = [q[0] + hit.normal[0] * OFFSET, q[1] + hit.normal[1] * OFFSET, q[2] + hit.normal[2] * OFFSET];
			normal = hit.normal;
			// Radiance of the hit is ρ/π · E; the estimator of E at the receiver is π · L.
			const e = direct(boxes, lamps, o, normal);
			const deeper = Math.min(depth + 1, 2);
			for (let k = 0; k < 3; k++) sum[deeper]![k] += throughput[k]! * e[k]!;
			if (depth >= 3) {
				const survive = Math.min(0.95, Math.max(...throughput));
				if (random() >= survive) break;
				for (let k = 0; k < 3; k++) throughput[k] /= survive;
			}
			if (Math.max(...throughput) === 0) break;
		}
	}
	for (let b = 0; b < 3; b++) for (let k = 0; k < 3; k++) depths[b]![k] += sum[b]![k]! / paths;
	return depths;
}

/**
 * Bidirectional estimator for remote receivers (lamps only, no sky). Every sample
 * traces an eye subpath x1..xS from the receiver and, per lamp, a light subpath
 * y1..yT, then connects every (x_s, y_t), s ≥ 1, t ≥ 0. A path of L reflections is
 * produced by its L connection edges (x_s, v_{s+1}); each strategy is weighted by
 * 1 / (number of its path's edges that are admissible connections), where an edge is
 * admissible when it is at least `r0` long or ends at the lamp. The weights partition
 * unity over the strategies of every path, so the estimator stays unbiased while
 * short (singular) connections are left to the eye subpath.
 */
export function bidirectionalIrradiance(boxes: readonly Box[], lamps: readonly Lamp[], p: V, n: V, samples: number, seed: number, r0 = 0.25) {
	const random = rng(seed);
	const origin: V = [p[0] + n[0] * OFFSET, p[1] + n[1] * OFFSET, p[2] + n[2] * OFFSET];
	const bins: [V, V, V] = [direct(boxes, lamps, origin, n), [0, 0, 0], [0, 0, 0]];
	type Vertex = { at: V; normal: V; albedo: V; weight: V; edge: number };
	const walk = (start: V, normal: V, d0: V | null, weight: V, cap: number) => {
		const vertices: Vertex[] = [];
		let o = start;
		let nrm = normal;
		let d = d0;
		const w: V = [...weight];
		for (let depth = 0; depth < cap; depth++) {
			const dir = d ?? cosine(nrm, random);
			d = null;
			const hit = intersect(boxes, o, dir, Infinity);
			if (!hit) break;
			const at: V = [o[0] + dir[0] * hit.t + hit.normal[0] * OFFSET, o[1] + dir[1] * hit.t + hit.normal[1] * OFFSET, o[2] + dir[2] * hit.t + hit.normal[2] * OFFSET];
			const albedo = boxes[hit.box]!.albedo;
			vertices.push({ at, normal: hit.normal, albedo, weight: [...w], edge: hit.t });
			for (let k = 0; k < 3; k++) w[k] *= albedo[k]!;
			if (depth >= 2) {
				const survive = Math.min(0.95, Math.max(...w.map((v, k) => v / Math.max(weight[k]!, 1e-30))));
				if (random() >= survive) break;
				for (let k = 0; k < 3; k++) w[k] /= survive;
			}
			o = at;
			nrm = hit.normal;
		}
		return vertices;
	};
	const visible = (a: V, b: V) => {
		const d: V = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
		const l = Math.hypot(...d);
		return !intersect(boxes, a, [d[0] / l, d[1] / l, d[2] / l], l - 2 * OFFSET);
	};
	for (let i = 0; i < samples; i++) {
		// Eye vertex weight = Π ρ of the vertices before it (x1 has weight 1).
		const eye = walk(origin, n, null, [1, 1, 1], 64);
		for (const lamp of lamps) {
			const u = 2 * random() - 1;
			const phi = 2 * Math.PI * random();
			const s = Math.sqrt(1 - u * u);
			const emitted: V = [s * Math.cos(phi), s * Math.sin(phi), u];
			const flux: V = [4 * Math.PI * lamp.intensity[0], 4 * Math.PI * lamp.intensity[1], 4 * Math.PI * lamp.intensity[2]];
			const light = walk(lamp.position, [0, 1, 0], emitted, flux, 64);
			for (let si = 0; si < eye.length; si++) {
				const x = eye[si]!;
				// Eye throughput to E(x0): Π_{k ≤ s} ρ(x_k).
				const through: V = [x.weight[0] * x.albedo[0], x.weight[1] * x.albedo[1], x.weight[2] * x.albedo[2]];
				for (let t = 0; t <= light.length; t++) {
					const reflections = si + 1 + t;
					let contribution: V;
					let connection: number;
					if (t === 0) {
						connection = Infinity;
						contribution = direct(boxes, [lamp], x.at, x.normal);
					} else {
						const y = light[t - 1]!;
						const d: V = [y.at[0] - x.at[0], y.at[1] - x.at[1], y.at[2] - x.at[2]];
						const d2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
						connection = Math.sqrt(d2);
						if (connection < r0) continue;
						const cx = (d[0] * x.normal[0] + d[1] * x.normal[1] + d[2] * x.normal[2]) / connection;
						const cy = -(d[0] * y.normal[0] + d[1] * y.normal[1] + d[2] * y.normal[2]) / connection;
						if (cx <= 0 || cy <= 0 || !visible(x.at, y.at)) continue;
						const g = (cx * cy) / d2;
						contribution = [0, 1, 2].map((k) => (y.weight[k]! * y.albedo[k]! * g) / Math.PI) as V;
					}
					// Admissible edges of this path: eye edges x_k→x_{k+1} (k ≥ 1), the
					// connection, light edges y_{k+1}→y_k, and the lamp edge (always).
					let admissible = 1 + (t > 0 && connection >= r0 ? 1 : 0);
					for (let k = 1; k <= si; k++) if (eye[k]!.edge >= r0) admissible++;
					for (let k = 1; k < t; k++) if (light[k]!.edge >= r0) admissible++;
					if (t === 0) admissible = 1 + [...Array(si).keys()].filter((k) => eye[k + 1]!.edge >= r0).length;
					const bin = Math.min(reflections, 2);
					for (let k = 0; k < 3; k++) bins[bin]![k] += (through[k]! * contribution[k]!) / admissible / samples;
				}
			}
		}
	}
	return bins;
}
