/** WS9 · what the kernels that carry light read and write, and the wavelengths they carry. */
import { WAVELENGTH_NODES } from '../../g4/wavelength-lanes';

/** Nodes from one wavelength of a path to the next. */
export const STRIDE = WAVELENGTH_NODES / 8;

export const TABLES_WGSL = /* wgsl */ `
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> world: array<vec4f>;
@group(0) @binding(3) var<storage, read> launch: array<vec4f>;
@group(0) @binding(4) var<storage, read> asked: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> roots: array<vec4u>;
@group(0) @binding(6) var<storage, read_write> deposits: array<vec4u>;
@group(0) @binding(7) var<storage, read_write> landed: atomic<u32>;

fn numbers(row: u32) -> vec4u { return bitcast<vec4u>(launch[row]); }
fn launchFloat(row: u32, i: u32) -> f32 { return launch[row + (i >> 2u)][i & 3u]; }
fn alongSphere(z: f32, phi: f32) -> vec3f {
	let s = sqrt(max(0., 1. - z * z));
	return vec3f(s * cos(phi), z, s * sin(phi));
}
fn cellOfSky(d: vec3f, columns: u32, rows: u32) -> u32 {
	let theta = atan2(length(d.xz), d.y);
	var phi = atan2(d.z, d.x);
	if (phi < 0.) { phi += 2. * PI; }
	let j = min(rows - 1u, u32(theta / PI * f32(rows)));
	return j * columns + min(columns - 1u, u32(phi / (2. * PI) * f32(columns)));
}
`;

export const LANES_WGSL = /* wgsl */ `
var<private> weights: array<f32, 8>;
var<private> lanes: u32;
var<private> node: u32;
var<private> hero: u32;

/** \`n\` times a word taken as a number below one, rounded down: a float could land beside it. */
fn oneOf(n: u32, word: u32) -> u32 { return (((word >> 16u) * n) + (((word & 0xffffu) * n) >> 16u)) >> 16u; }
/** Every wavelength at full weight, from the only draw that names them. */
fn setOut(word: u32) {
	hero = oneOf(${WAVELENGTH_NODES}u, word);
	node = hero % ${STRIDE}u;
	lanes = 8u;
	for (var j = 0u; j < 8u; j++) { weights[j] = 1.; }
}
fn basisOf(i: u32) -> vec3f { return launch[u.basis + i].xyz; }
fn shareAt(c: vec3f, j: u32) -> f32 { return dot(c, basisOf(node + ${STRIDE}u * j)); }
/** Expected power of the path as it is now. */
fn power() -> f32 {
	var sum = 0.;
	for (var j = 0u; j < lanes; j++) { sum += weights[j]; }
	return 400. * sum / f32(lanes);
}
fn scaleBy(c: vec3f) {
	let grey = c.x == c.y && c.y == c.z;
	for (var j = 0u; j < lanes; j++) { weights[j] *= max(0., select(shareAt(c, j), c.x, grey)); }
}
fn spreadOf() -> vec3f {
	var sum = vec3f(0.);
	var total = 0.;
	for (var j = 0u; j < lanes; j++) {
		total += weights[j];
		sum += weights[j] * basisOf(node + ${STRIDE}u * j);
	}
	return select(vec3f(0.), sum / total, total > 0.);
}
`;
