// CP3C.2 · light through the east cohort, worked out without any of the estimators.
//
// The scene is written down here as four shapes, with its own intersections, Fresnel, refraction,
// Beer and Airy sums. Every ray is followed through every branch until almost nothing is left of
// it, so no event is drawn at random before the first opaque surface. Launch point, direction and
// wavelength come from a randomly shifted lattice; separate shifts say how far off the sums are.
// Shared with the renderer are only definitions: the RGB basis and its dual, the plaster's BRDF,
// and the outlines of the receiver cells that are scored.
import { basis, projection } from '../../../../apps/editor/src/lib/render/transport/spectrum';
import { EAST_SUN_TOWARD } from '../../../../apps/editor/tests/lib/render/g4/c2-fixture';
import { evaluateSurfaceSplit, lobes } from '../../../../apps/editor/src/lib/render/transport/surface';
import type { SurfaceShading } from '../../../../apps/editor/src/lib/render/optics/types';

type V = readonly [number, number, number];
type M = [number, number, number];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): M => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const unit = (a: V): M => {
	const l = Math.hypot(...a);
	return [a[0] / l, a[1] / l, a[2] / l];
};
const frame = (n: V): [M, M] => {
	const t = unit(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n));
	return [t, cross(n, t)];
};

type Box = { readonly c: V; readonly h: V; readonly axes: readonly [V, V, V] };
const PANE = { x: 14, y: [0.85, 2.65], z: [3.2, 5.8] } as const;
const PANE_INDEX = 1.5;
const TURN = 0.18;
const BLOCK: Box = {
	c: [11.4, 1, 4.4],
	h: [0.25, 0.4, 0.21],
	axes: [
		[Math.cos(TURN), 0, -Math.sin(TURN)],
		[0, 1, 0],
		[Math.sin(TURN), 0, Math.cos(TURN)],
	],
};
const PLINTH: Box = { c: [11.4, 0.3, 4.4], h: [0.45, 0.3, 0.45], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };
const FLOOR = { x: [0, 14], z: [0, 9] } as const;
const GLASS = { transmittance: [0.96, 0.72, 0.36], distance: 0.8, a: 1.49, b: 0.008 } as const;

/** #a9d6ea in linear light. */
const PANE_COLOUR = [0xa9, 0xd6, 0xea].map((v) => {
	const s = v / 255;
	return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});

/** Where a ray enters and leaves a box. */
function slab(box: Box, o: V, d: V): { t0: number; n0: M; t1: number; n1: M } | null {
	let [t0, t1] = [-Infinity, Infinity];
	let n0: M = [0, 0, 0];
	let n1: M = [0, 0, 0];
	const p: V = [o[0] - box.c[0], o[1] - box.c[1], o[2] - box.c[2]];
	for (let k = 0; k < 3; k++) {
		const a = box.axes[k]!;
		const [e, f] = [dot(a, p), dot(a, d)];
		if (Math.abs(f) < 1e-14) {
			if (Math.abs(e) > box.h[k]!) return null;
			continue;
		}
		const s = f > 0 ? 1 : -1;
		const near = (-s * box.h[k]! - e) / f;
		const far = (s * box.h[k]! - e) / f;
		if (near > t0) {
			t0 = near;
			n0 = [-s * a[0], -s * a[1], -s * a[2]];
		}
		if (far < t1) {
			t1 = far;
			n1 = [s * a[0], s * a[1], s * a[2]];
		}
	}
	return t0 < t1 ? { t0, n0, t1, n1 } : null;
}

/** Share of unpolarized light that a boundary mirrors, `eta` its index beyond over before. */
function mirrored(cos: number, eta: number): number {
	const sin2 = (1 - cos * cos) / (eta * eta);
	if (sin2 >= 1) return 1;
	const ct = Math.sqrt(1 - sin2);
	const s = (cos - eta * ct) / (cos + eta * ct);
	const p = (eta * cos - ct) / (eta * cos + ct);
	return (s * s + p * p) / 2;
}

/** How light got to an opaque surface. */
export const WAYS = [
	'sheet',
	'word',
	'caustic',
	'sheet-reflected',
	'reflected',
	'sheet-mirror',
] as const;
export type Way = (typeof WAYS)[number];
export type Arrival = {
	readonly surface: 'floor' | 'plinth';
	readonly at: V;
	readonly normal: V;
	readonly way: number;
	readonly nm: number;
	readonly power: number;
};

/** What happened so far: 0 nothing, 1 the pane let it through, 2 anything else. */
type Ray = {
	o: M;
	d: M;
	w: number;
	inside: boolean;
	from: 'pane' | 'block' | 'floor' | 'plinth' | null;
	/** Planar words: 0 start, 1 pane, 2 in the block, 3 done, 5 in it after one reflection, 4 none. */
	word: number;
	/** 0 nothing yet, 1 straight through the pane, 2 a solid, 3 pane then opaque, 4 opaque, 5 off the pane. */
	way: number;
	depth: number;
	/** Opaque surfaces met. */
	bounces: number;
};

const EPS = 1e-9;
const LEAST = 1e-7;
const DEEPEST = 200;

export type Tracer = {
	/** Follows one ray of unit power; returns the power it stopped following. */
	(o: V, d: V, nm: number, random: () => number, tell: (arrival: Arrival) => void): number;
};

export function createTracer(plaster: SurfaceShading, reflections: number): Tracer {
	const stack: Ray[] = [];
	return (o0, d0, nm, random, tell) => {
		let dropped = 0;
		const eta = GLASS.a + GLASS.b / (nm / 1000) ** 2;
		const [br, bg, bb] = basis(nm);
		const through = GLASS.transmittance[0] * br + GLASS.transmittance[1] * bg + GLASS.transmittance[2] * bb;
		const sigma = -Math.log(through) / GLASS.distance;
		const tint = PANE_COLOUR[0]! * br + PANE_COLOUR[1]! * bg + PANE_COLOUR[2]! * bb;
		stack.push({ o: [...o0], d: [...d0], w: 1, inside: false, from: null, word: 0, way: 0, depth: 0, bounces: 0 });
		while (stack.length) {
			const ray = stack.pop()!;
			const { o, d } = ray;
			if (ray.w < LEAST || ray.depth > DEEPEST) {
				dropped += ray.w;
				continue;
			}
			const go = (t: number): M => [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];
			let t = Infinity;
			let hit: Ray['from'] = null;
			let n: M = [0, 0, 0];
			const block = slab(BLOCK, o, d);
			if (ray.inside) {
				if (!block) {
					dropped += ray.w;
					continue;
				}
				t = Math.max(0, block.t1);
				n = block.n1;
				hit = 'block';
				// It stands on the plinth: nothing lies between the glass and the plaster.
				if (n[1] < -0.5) {
					hit = 'plinth';
					n = [0, 1, 0];
				}
			} else {
				if (block && ray.from !== 'block' && block.t0 > EPS) {
					t = block.t0;
					n = block.n0;
					hit = 'block';
				}
				const plinth = slab(PLINTH, o, d);
				if (plinth && ray.from !== 'plinth' && plinth.t0 > EPS && plinth.t0 < t) {
					t = plinth.t0;
					n = plinth.n0;
					hit = 'plinth';
				}
				if (d[1] < 0 && ray.from !== 'floor') {
					const s = -o[1] / d[1];
					const p = go(s);
					if (s > EPS && s < t && p[0] >= FLOOR.x[0] && p[0] <= FLOOR.x[1] && p[2] >= FLOOR.z[0] && p[2] <= FLOOR.z[1]) {
						t = s;
						n = [0, 1, 0];
						hit = 'floor';
					}
				}
				if (ray.from !== 'pane' && d[0] !== 0) {
					const s = (PANE.x - o[0]) / d[0];
					const p = go(s);
					if (s > EPS && s < t && p[1] >= PANE.y[0] && p[1] <= PANE.y[1] && p[2] >= PANE.z[0] && p[2] <= PANE.z[1]) {
						t = s;
						n = [d[0] > 0 ? -1 : 1, 0, 0];
						hit = 'pane';
					}
				}
			}
			if (!hit) continue;
			const at = go(t);
			const depth = ray.depth + 1;
			const cos = Math.min(1, Math.abs(dot(d, n)));
			const back = (): M => {
				const k = 2 * dot(d, n);
				return unit([d[0] - k * n[0], d[1] - k * n[1], d[2] - k * n[2]]);
			};
			let w = ray.w;
			if (ray.inside) w *= Math.exp(-sigma * t);
			if (hit === 'pane') {
				const f = mirrored(cos, PANE_INDEX);
				const after = ray.bounces ? 4 : 2;
				stack.push({ ...ray, o: at, d: [...d], w: (w * tint * (1 - f)) / (1 + f), from: hit, word: ray.word === 0 ? 1 : 4, way: ray.way === 0 ? 1 : after, depth });
				stack.push({ ...ray, o: at, d: back(), w: (w * 2 * f) / (1 + f), from: hit, word: 4, way: ray.way === 0 ? 5 : after, depth });
				continue;
			}
			if (hit === 'block') {
				const e = ray.inside ? 1 / eta : eta;
				const f = mirrored(cos, e);
				const way = ray.bounces ? 4 : 2;
				const [bent, turned] = ray.inside
					? [ray.word === 2 || ray.word === 5 ? 3 : 4, ray.word === 2 ? 5 : 4]
					: ray.word < 2
						? [2, 3]
						: [4, 4];
				if (f < 1) {
					const ct = Math.sqrt(Math.max(0, 1 - (1 - cos * cos) / (e * e)));
					const m: V = dot(d, n) < 0 ? n : [-n[0], -n[1], -n[2]];
					const k = cos / e - ct;
					stack.push({ o: at, d: unit([d[0] / e + k * m[0], d[1] / e + k * m[1], d[2] / e + k * m[2]]), w: w * (1 - f), inside: !ray.inside, from: hit, word: bent, way, depth, bounces: ray.bounces });
				}
				stack.push({ o: at, d: back(), w: w * f, inside: ray.inside, from: hit, word: turned, way, depth, bounces: ray.bounces });
				continue;
			}
			// Plaster. Sunlight that comes straight to it is not a caustic, but may become one.
			const owned = ray.word === 2 || ray.word === 3 || ray.word === 5;
			if (ray.way > 0)
				tell({ surface: hit, at, normal: n, way: ray.way === 2 ? (owned ? 1 : 2) : ray.way === 1 ? 0 : ray.way, nm, power: w });
			if (ray.bounces >= reflections) continue;
			const [tx, bx] = frame(n);
			const wo: V = [-dot(d, tx), -dot(d, bx), -dot(d, n)];
			const brdf = lobes(plaster, wo, true);
			// Little light meets the plinth, and all that leaves it sees receivers at a slant.
			const children = ray.bounces ? 1 : hit === 'plinth' ? 48 : 4;
			const [s1, s2] = [random(), random()];
			for (let k = 0; k < children; k++) {
				const r = Math.sqrt((k + s1) / children);
				const phi = 2 * Math.PI * (s2 + k * 0.6180339887498949);
				const wi: V = [r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(Math.max(0, 1 - r * r))];
				const { specular } = evaluateSurfaceSplit(brdf, wo, wi);
				stack.push({
					o: at,
					d: unit([0, 1, 2].map((c) => wi[0] * tx[c]! + wi[1] * bx[c]! + wi[2] * n[c]!) as M),
					w: (w * specular[1] * Math.PI) / children,
					inside: ray.inside,
					from: hit,
					word: 4,
					way: ray.way === 1 || ray.way === 5 ? 3 : 4,
					depth,
					bounces: ray.bounces + 1,
				});
			}
		}
		return dropped;
	};
}

/** Whether a point of the plinth's top has the block on it. */
export const underBlock = (p: V): boolean => {
	const q: V = [p[0] - BLOCK.c[0], 0, p[2] - BLOCK.c[2]];
	return Math.abs(dot(q, BLOCK.axes[0])) <= BLOCK.h[0] && Math.abs(dot(q, BLOCK.axes[2])) <= BLOCK.h[2];
};

/** A clear sky: brighter towards the horizon, with a halo where the sun stands. */
export const SKY = (() => {
	const [columns, rows] = [72, 36];
	const rgb: number[] = [];
	for (let j = 0; j < rows; j++)
		for (let i = 0; i < columns; i++) {
			const theta = ((j + 0.5) * Math.PI) / rows;
			const phi = ((i + 0.5) * 2 * Math.PI) / columns;
			const d = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
			const cos = d[0]! * EAST_SUN_TOWARD[0] + d[1]! * EAST_SUN_TOWARD[1] + d[2]! * EAST_SUN_TOWARD[2];
			const level = 1 + 1.5 * (1 - d[1]!) + 12 * Math.exp((cos - 1) / 0.01);
			rgb.push(...(j < rows / 2 ? [0.7 * level, 0.9 * level, 1.3 * level] : [0, 0, 0]));
		}
	return { columns, rows, rgb };
})();

/** Two axes across the light, and the box around `corners` in them. */
export function crossSection(d: V, corners: readonly V[]) {
	const [u, v] = frame(d);
	let [u0, u1, v0, v1, back] = [Infinity, -Infinity, Infinity, -Infinity, Infinity];
	for (const c of corners) {
		const [a, b] = [dot(c, u), dot(c, v)];
		u0 = Math.min(u0, a);
		u1 = Math.max(u1, a);
		v0 = Math.min(v0, b);
		v1 = Math.max(v1, b);
		back = Math.min(back, dot(c, d));
	}
	return {
		area: (u1 - u0) * (v1 - v0),
		point(a: number, b: number): M {
			const [x, y, z] = [u0 + a * (u1 - u0), v0 + b * (v1 - v0), back - 1];
			return [0, 1, 2].map((k) => x * u[k]! + y * v[k]! + z * d[k]!) as M;
		},
	};
}

const paneCorners: V[] = [PANE.y[0], PANE.y[1]].flatMap((y) => [PANE.z[0], PANE.z[1]].map((z): V => [PANE.x, y, z]));
const boxCorners = (box: Box): V[] =>
	[-1, 1].flatMap((i) =>
		[-1, 1].flatMap((j) =>
			[-1, 1].map((k): V => [0, 1, 2].map((c) => box.c[c]! + i * box.h[0] * box.axes[0][c]! + j * box.h[1] * box.axes[1][c]! + k * box.h[2] * box.axes[2][c]!) as M),
		),
	);
/** What light must meet first to become a caustic without help from plaster, and all there is. */
export const CASTERS: readonly V[] = [...paneCorners, ...boxCorners(BLOCK)];
export const EVERYTHING: readonly V[] = [
	...CASTERS,
	...boxCorners(PLINTH),
	...FLOOR.x.flatMap((x) => FLOOR.z.map((z): V => [x, 0, z])),
];

/** Fractional steps of the additive lattice in `n` dimensions. */
function lattice(n: number): number[] {
	let g = 1.5;
	for (let k = 0; k < 60; k++) g = (1 + g) ** (1 / (n + 1));
	return Array.from({ length: n }, (_, k) => g ** -(k + 1) % 1);
}

export type Beam = {
	/** The way light travels, and its radiance over the density of that way. */
	(a: number, b: number): { readonly d: V; readonly value: V };
};

/** Every arrival of `shifts × count` rays, as linear RGB power over the count of its shift. */
export function trace(input: {
	readonly beam: Beam;
	readonly corners: readonly V[];
	readonly plaster: SurfaceShading;
	readonly reflections: number;
	readonly shifts: number;
	readonly count: number;
	readonly seed: number;
	readonly tell: (shift: number, arrival: Arrival, rgb: V) => void;
}): { readonly dropped: number } {
	const tracer = createTracer(input.plaster, input.reflections);
	const step = lattice(5);
	let state = input.seed >>> 0;
	const random = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let x = Math.imul(state ^ (state >>> 15), 1 | state);
		x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
		return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
	};
	let dropped = 0;
	for (let s = 0; s < input.shifts; s++) {
		const shift = step.map(() => random());
		for (let k = 0; k < input.count; k++) {
			const u = step.map((g, i) => (shift[i]! + k * g) % 1) as [number, number, number, number, number];
			const { d, value } = input.beam(u[2], u[3]);
			const section = crossSection(d, input.corners);
			const nm = 380 + 400 * u[4];
			const [r, g, b] = basis(nm);
			const spectral = (value[0] * r + value[1] * g + value[2] * b) * section.area * 400;
			const dual = projection(nm);
			dropped +=
				(tracer(section.point(u[0], u[1]), d, nm, random, (arrival) => {
					const power = (arrival.power * spectral) / input.count;
					input.tell(s, arrival, [power * dual[0], power * dual[1], power * dual[2]]);
				}) *
					spectral) /
				input.count /
				400 /
				input.shifts;
		}
	}
	return { dropped };
}

const SUN_IRRADIANCE: V = [120, 105, 85];
const SUN_RADIUS = 0.00465;
/** The light of the east cohort: its sun, and the sky above. */
export const beams: Record<'sun' | 'sky', () => Beam> = {
	sun: () => {
		const n = EAST_SUN_TOWARD;
		const l = Math.hypot(n[0], n[2]);
		const t: V = [n[2] / l, 0, -n[0] / l];
		const b: V = [n[1] * t[2], n[2] * t[0] - n[0] * t[2], -n[1] * t[0]];
		// E is what a surface that faces the sun receives of a disc of even radiance.
		const solid = 2 * Math.PI * (1 - Math.cos(SUN_RADIUS));
		const scale = solid / (Math.PI * Math.sin(SUN_RADIUS) ** 2);
		const value = SUN_IRRADIANCE.map((e) => e * scale) as unknown as V;
		return (u, v) => {
			const cos = 1 - u * (1 - Math.cos(SUN_RADIUS));
			const sin = Math.sqrt(1 - cos * cos);
			const [x, y] = [sin * Math.cos(2 * Math.PI * v), sin * Math.sin(2 * Math.PI * v)];
			return { d: [0, 1, 2].map((k) => -(cos * n[k]! + x * t[k]! + y * b[k]!)) as unknown as V, value };
		};
	},
	sky: () => {
		// Half the rays where the sky is bright, half everywhere above alike, row by row.
		const { columns, rows, rgb } = SKY;
		const upper = rows / 2;
		const band = (j: number) => Math.cos((j * Math.PI) / rows) - Math.cos(((j + 1) * Math.PI) / rows);
		const cell = 2 * Math.PI / columns;
		const lum = (j: number, i: number) => {
			const at = 3 * (j * columns + i);
			return 0.2126 * rgb[at]! + 0.7152 * rgb[at + 1]! + 0.0722 * rgb[at + 2]!;
		};
		const mass: number[][] = Array.from({ length: upper }, (_, j) =>
			Array.from({ length: columns }, (_, i) => lum(j, i) * band(j) * cell),
		);
		const all = mass.flat().reduce((a, b) => a + b, 0);
		for (const [j, row] of mass.entries())
			for (const i of row.keys()) row[i] = 0.5 * (row[i]! / all) + (0.5 * band(j) * cell) / (2 * Math.PI);
		const rowMass = mass.map((row) => row.reduce((a, b) => a + b, 0));
		const pick = (weights: readonly number[], total: number, u: number) => {
			let left = u * total;
			for (const [i, w] of weights.entries()) {
				if (left < w || i === weights.length - 1) return { i, rest: Math.min(1, left / w) };
				left -= w;
			}
			throw new Error('unreachable');
		};
		return (u, v) => {
			const row = pick(rowMass, 1, u);
			const col = pick(mass[row.i]!, rowMass[row.i]!, v);
			const top = Math.cos((row.i * Math.PI) / rows);
			const cos = top - row.rest * band(row.i);
			const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
			const phi = (col.i + col.rest) * cell;
			const invPdf = (band(row.i) * cell) / mass[row.i]![col.i]!;
			const at = 3 * (row.i * columns + col.i);
			return {
				d: [-sin * Math.cos(phi), -cos, -sin * Math.sin(phi)],
				value: [rgb[at]! * invPdf, rgb[at + 1]! * invPdf, rgb[at + 2]! * invPdf],
			};
		};
	},
};
