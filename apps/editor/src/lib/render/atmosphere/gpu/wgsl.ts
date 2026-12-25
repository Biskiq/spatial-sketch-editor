/**
 * WS9 · the E1 directional solver as compute kernels: the arithmetic of `ms-first.ts`,
 * `ms-orders.ts` and `ms-harmonics.ts`, four bands to a vector.
 *
 * Numbers that single precision would spoil (radii of millions of metres, chord exits,
 * path weights) are worked out on the CPU in double and arrive as small ratios
 * (`pack.ts`); the kernels only sum, blend and attenuate.
 */
import type { MsGrid } from '../spectral/ms-grid';

/** Words of one path step: six ratios of its row, the row, its fraction; then two rows of weights. */
export const STEP_WORDS = 16;
/** Rows of four for one chord: transmittance, near and far weights of both scatterers. */
export const CHORD_ROWS = 5;

/** Where the tables of `packGrid` begin, in words. */
export function gridLayout(grid: MsGrid) {
	const o = grid.options;
	const views = o.radiusCount * grid.viewCount;
	const M = o.degree + 1;
	const sizes = {
		/** μ, √(1 − μ²), its angle and quadrature weight for every (row, view). */
		view: views * 4,
		/** u, √(1 − u²), its angle. */
		cosine: o.cosineCount * 4,
		/** cos φ, 1 − cos φ, quadrature weight. */
		azimuth: grid.azimuthCount * 4,
		legendre: views * grid.termCount,
		fourier: grid.azimuthCount * M,
		/** g^l. */
		power: M,
		/** Fraction of the exit between view nodes, for every (row, view). */
		exit: views,
		/** First and last step of the path of every (row, view), and whether it ends on the ground. */
		path: views * 4,
	};
	const at = {} as Record<keyof typeof sizes, number>;
	let words = 0;
	for (const [name, size] of Object.entries(sizes)) {
		at[name as keyof typeof sizes] = words;
		words += size;
	}
	return { at, words };
}

export function solverProgram(grid: MsGrid, columnWidth: number): string {
	const o = grid.options;
	const { at } = gridLayout(grid);
	const M = o.degree + 1;
	return /* wgsl */ `
const J = ${o.cosineCount}u;
const K = ${grid.viewCount}u;
const Q = ${grid.azimuthCount}u;
const T = ${grid.termCount}u;
const M = ${M}u;
const CELLS = ${o.radiusCount * o.cosineCount}u;
const UP = ${grid.groupStart[1]}u;
const GROUND = ${grid.groupStart[2]}u;
const WIDTH = ${columnWidth}u;
const NONE = 0xffffffffu;

struct Part { row: u32, view: u32, views: u32, spare: u32 }
struct Medium { asymmetry: vec4f, albedo: vec4f }
@group(0) @binding(0) var<uniform> part: Part;
@group(0) @binding(1) var<uniform> medium: Medium;
@group(0) @binding(2) var<storage, read> grid: array<f32>;
@group(0) @binding(3) var<storage, read> chords: array<vec4f>;
@group(0) @binding(4) var<storage, read> corners: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> radiance: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> rayleigh: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> aerosol: array<vec4f>;
// Harmonic sums on the way in and out: [cell][view][m].
@group(0) @binding(8) var<storage, read_write> sums: array<vec4f>;
// Moments [cell][term], then ground irradiance [cosine].
@group(0) @binding(9) var<storage, read_write> moments: array<vec4f>;
// The first order reads these in place of chords and corners.
@group(0) @binding(3) var<storage, read> steps: array<vec4f>;
@group(0) @binding(4) var<storage, read> columns: array<vec4f>;

fn g4(at: u32) -> vec4f { return vec4f(grid[at], grid[at + 1u], grid[at + 2u], grid[at + 3u]); }
fn legendre(row: u32, k: u32, t: u32) -> f32 { return grid[${at.legendre}u + (row * K + k) * T + t]; }
fn fourier(q: u32, m: u32) -> f32 { return grid[${at.fourier}u + q * M + m]; }

/** Transmittance from the body: \`ratios\` is a step's row of the column table. */
fn bodyLight(ratios: vec4f, more: vec4f, u: f32) -> vec4f {
	// Below the horizon of its height the body stands in the planet's shadow.
	if (u < 0.0 && u <= ratios.x) { return vec4f(0.0); }
	let root = sqrt(u * u + ratios.y);
	// The distance to the top, without the difference of two large numbers.
	let distance = select(root - u, ratios.y / (u + root), u > 0.0);
	let x = clamp((distance - ratios.z) * ratios.w, 0.0, 1.0) * f32(WIDTH - 1u);
	let x0 = min(WIDTH - 2u, u32(x));
	let at = u32(more.x) * WIDTH + x0;
	let low = mix(columns[at], columns[at + 1u], x - f32(x0));
	let high = mix(columns[at + WIDTH], columns[at + WIDTH + 1u], x - f32(x0));
	return exp(-mix(low, high, more.y));
}

/** One radius row: 1 invocation for every (cosine, view, azimuth). */
@compute @workgroup_size(64)
fn firstOrder(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= J * K * Q) { return; }
	let q = id.x % Q;
	let k = (id.x / Q) % K;
	let j = id.x / (Q * K);
	let node = part.row * J * K * Q + id.x;
	if (part.row == 0u && k >= GROUND) {
		radiance[node] = moments[CELLS * T + J + j];
		return;
	}
	let view = g4(${at.view}u + 4u * (part.row * K + k));
	let body = g4(${at.cosine}u + 4u * j);
	let turn = g4(${at.azimuth}u + 4u * q);
	let nu = view.x * body.x + view.y * body.y * turn.x;
	// 1 − ν from angles: a forward peak feels every digit of it.
	let half = sin(0.5 * (view.z - body.z));
	let apart = 2.0 * half * half + view.y * body.y * turn.y;
	let g = medium.asymmetry.x;
	let base = (1.0 - g) * (1.0 - g) + 2.0 * g * apart;
	let pr = ${3 / (16 * Math.PI)} * (1.0 + nu * nu);
	let pa = ${1 / (4 * Math.PI)} * (1.0 - g * g) / (base * sqrt(base));
	let path = g4(${at.path}u + 4u * (part.row * K + k));
	let last = u32(path.y);
	var light = vec4f(0.0);
	for (var s = u32(path.x); s < last; s++) {
		let ratios = steps[4u * s];
		let more = steps[4u * s + 1u];
		let u = more.z * body.x + more.w * nu;
		light += bodyLight(ratios, more, u) * (pr * steps[4u * s + 2u] + pa * steps[4u * s + 3u]);
	}
	if (path.z > 0.0) {
		let more = steps[4u * last + 1u];
		let u = more.z * body.x + more.w * nu;
		if (u > 0.0) { light += bodyLight(steps[4u * last], more, u) * u * steps[4u * last + 2u]; }
	}
	radiance[node] = light;
}

/** Along the body cosine light decays exponentially at twilight, so it is blended so. */
fn blend(low: vec4f, high: vec4f, t: f32) -> vec4f {
	let lit = (low > vec4f(0.0)) & (high > vec4f(0.0));
	let safe = select(vec4f(1.0), low, lit);
	let ratio = select(vec4f(1.0), high, lit) / safe;
	return select(mix(low, high, t), low * exp2(t * log2(ratio)), lit);
}

/** Views \`part.view\` and on of one row; their exits lie in rows that are done. */
@compute @workgroup_size(64)
fn sweep(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= J * part.views * Q) { return; }
	let q = id.x % Q;
	let k = part.view + (id.x / Q) % part.views;
	let j = id.x / (Q * part.views);
	let node = ((part.row * J + j) * K + k) * Q + q;
	if (part.row == 0u && k >= GROUND) {
		radiance[node] = moments[CELLS * T + J + j];
		return;
	}
	let c = part.row * K + k;
	let corner = corners[node];
	var light = chords[5u * c + 1u] * rayleigh[node] + chords[5u * c + 3u] * aerosol[node];
	if (corner.x != NONE) {
		let tu = bitcast<f32>(corner.y);
		let tq = bitcast<f32>(corner.z);
		let tk = grid[${at.exit}u + c];
		let n0 = corner.x;
		let n1 = n0 + Q;
		let n2 = n0 + K * Q;
		let n3 = n2 + Q;
		light += chords[5u * c] * blend(
			mix(mix(radiance[n0], radiance[n0 + 1u], tq), mix(radiance[n1], radiance[n1 + 1u], tq), tk),
			mix(mix(radiance[n2], radiance[n2 + 1u], tq), mix(radiance[n3], radiance[n3 + 1u], tq), tk),
			tu,
		);
		light += chords[5u * c + 2u] * blend(
			mix(mix(rayleigh[n0], rayleigh[n0 + 1u], tq), mix(rayleigh[n1], rayleigh[n1 + 1u], tq), tk),
			mix(mix(rayleigh[n2], rayleigh[n2 + 1u], tq), mix(rayleigh[n3], rayleigh[n3 + 1u], tq), tk),
			tu,
		);
		light += chords[5u * c + 4u] * blend(
			mix(mix(aerosol[n0], aerosol[n0 + 1u], tq), mix(aerosol[n1], aerosol[n1 + 1u], tq), tk),
			mix(mix(aerosol[n2], aerosol[n2 + 1u], tq), mix(aerosol[n3], aerosol[n3 + 1u], tq), tk),
			tu,
		);
	}
	radiance[node] = light;
}

/** Radiance to sums over the azimuth: 1 invocation for every (cell, view, m). */
@compute @workgroup_size(64)
fn turnIn(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= CELLS * K * M) { return; }
	let m = id.x % M;
	let first = (id.x / M) * Q;
	var sum = vec4f(0.0);
	for (var q = 0u; q < Q; q++) {
		sum += grid[${at.azimuth}u + 4u * q + 2u] * fourier(q, m) * radiance[first + q];
	}
	sums[id.x] = sum;
}

/** Sums to moments: 1 invocation for every (cell, term). */
@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= CELLS * T) { return; }
	let t = id.x % T;
	let cell = id.x / T;
	let row = cell / J;
	// Terms run (0,0) (1,0) (1,1) (2,0) …
	let l = u32((sqrt(8.0 * f32(t) + 1.0) - 1.0) * 0.5 + 1e-3);
	let m = t - l * (l + 1u) / 2u;
	var sum = vec4f(0.0);
	for (var k = 0u; k < K; k++) {
		sum += grid[${at.view}u + 4u * (row * K + k) + 3u] * legendre(row, k, t) * sums[(cell * K + k) * M + m];
	}
	moments[id.x] = sum;
}

/** What falls on the ground, and what it sends back in the next order. */
@compute @workgroup_size(${o.cosineCount})
fn ground(@builtin(global_invocation_id) id: vec3u) {
	var sum = vec4f(0.0);
	for (var k = 0u; k < UP; k++) {
		let view = g4(${at.view}u + 4u * k);
		// The sum over the azimuth is the one for m = 0.
		sum += view.w * view.x * sums[(id.x * K + k) * M];
	}
	moments[CELLS * T + id.x] = sum;
	moments[CELLS * T + J + id.x] = medium.albedo * sum;
}

/** Moments to sums over the degree, for the aerosol: 1 invocation for every (cell, view, m). */
@compute @workgroup_size(64)
fn turnOut(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= CELLS * K * M) { return; }
	let m = id.x % M;
	let k = (id.x / M) % K;
	let cell = id.x / (M * K);
	var sum = vec4f(0.0);
	for (var l = m; l < M; l++) {
		let t = l * (l + 1u) / 2u + m;
		sum += grid[${at.power}u + l] * legendre(cell / J, k, t) * moments[cell * T + t];
	}
	sums[id.x] = sum;
}

/** The scattered fields on every node. */
@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= CELLS * K * Q) { return; }
	let q = id.x % Q;
	let k = (id.x / Q) % K;
	let cell = id.x / (Q * K);
	let row = cell / J;
	var sum = vec4f(0.0);
	for (var m = 0u; m < M; m++) { sum += fourier(q, m) * sums[(cell * K + k) * M + m]; }
	aerosol[id.x] = sum;
	let at = cell * T;
	rayleigh[id.x] = legendre(row, k, 0u) * moments[at] + 0.1 * (
		legendre(row, k, 3u) * moments[at + 3u] +
		legendre(row, k, 4u) * fourier(q, 1u) * moments[at + 4u] +
		legendre(row, k, 5u) * fourier(q, 2u) * moments[at + 5u]);
}
`;
}
