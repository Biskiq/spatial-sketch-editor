/**
 * The light of a World while it is edited, frame by frame. `kit.ts` packs what is read here.
 *
 * `look` asks which points of each patch see a lamp and `tally` averages them; `heaven` and `open_`
 * do the same for the sky. `drive` turns both into light that patches send out at once. `exchange`
 * and `join` pass it on along the links of the solve, `gather` adds up what every display ray meets
 * and `show` writes the textures that surfaces already read.
 */
import { INTERSECT_WGSL } from '../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../gpu-view/wgsl/materials';
import { SKY_RADIANCE_WGSL } from '../gpu-view/wgsl/world';
import { NO_ROW, PROBE_NORMALS, RAY_NOTHING, RAY_SKY } from './kit';

export const LOOK_UNIFORM_WORDS = 24;
export const LAMP = { distant: 0, point: 1, rect: 2 } as const;
/** The number of points that one row of a dispatch covers. */
export const LOOK_GROUP = 64;

export const LOOK_PROGRAM = [
	/* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, count: u32,
	/** Kind of the lamp, whether it casts shadows, fall-off, range. */
	kind: u32, shadow: u32, decay: f32, range: f32,
	/** Place of the lamp, or the way to it. */
	at: vec4f,
	/** Half axes of a rectangle; or the axis of a cone and its two cosines. */
	a: vec4f, b: vec4f,
	groups: u32, spare0: u32, spare1: u32, spare2: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> world: array<vec4f>;
@group(0) @binding(3) var<storage, read> points: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> met: array<vec4f>;
`,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	/* wgsl */ `
/** What of a punctual light arrives over \`d\` metres (\`pointFalloff\`). */
fn falloff(d: f32, to: vec3f) -> f32 {
	var v = 1. / max(select(pow(d, u.decay), d * d, u.decay == 2.), 0.01);
	if (u.range > 0.) {
		let q = d / u.range;
		let left = clamp(1. - q * q * q * q, 0., 1.);
		v *= left * left;
	}
	if (u.b.x != 0.) {
		let c = -dot(to, u.a.xyz);
		v *= select(select(0., 1., c >= u.a.w), smoothstep(u.a.w, max(u.b.y, u.a.w + 1e-6), c), u.b.y > u.a.w);
	}
	return v;
}

/** Light at a point from a lamp of unit strength, and whether the point counts. */
@compute @workgroup_size(${LOOK_GROUP})
fn look(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
	let i = (group.y * u.groups + group.x) * ${LOOK_GROUP}u + local;
	if (i >= u.count) { return; }
	let p = points[2u * i];
	let n = points[2u * i + 1u];
	if (p.w < 0.) { met[i] = vec4f(0.); return; }
	var to = u.at.xyz;
	var far = FAR;
	var weight = 1.;
	if (u.kind == ${LAMP.point}u) {
		let v = u.at.xyz - p.xyz;
		far = length(v);
		to = v / far;
		weight = falloff(far, to);
	} else if (u.kind == ${LAMP.rect}u) {
		let v = u.at.xyz + (2. * p.w - 1.) * u.a.xyz + (2. * n.w - 1.) * u.b.xyz - p.xyz;
		far = length(v);
		to = v / far;
		// The cross product of the half axes is a quarter of the area.
		weight = 4. * -dot(cross(u.a.xyz, u.b.xyz), to) / (far * far);
		far -= 1e-5;
	}
	let c = dot(n.xyz, to);
	if (!(c > 0. && weight > 0.)) { met[i] = vec4f(0., 0., 0., 1.); return; }
	var light = vec3f(c * weight);
	if (u.shadow != 0u) {
		let way = passage(Start(p.xyz, vec3f(0.), NONE, 0u), to, far);
		// What lies behind glass or a rough sheet is lit by caustic light alone.
		let open = way.open && !way.dielectric && !way.roughSheet && !way.uncertain && !overflowed;
		light *= select(vec3f(0.), way.transmission, open);
	}
	met[i] = vec4f(light, 1.);
}
`,
].join('\n');

export const SOLVE_UNIFORM_WORDS = 8;
export const SOLVE_PROGRAM = /* wgsl */ `
struct Uniforms { patches: u32, samples: u32, spare: vec2u, strength: vec4f }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> from_: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> to: array<vec4f>;
@group(0) @binding(3) var<storage, read> reflect_: array<vec4f>;
@group(0) @binding(4) var<storage, read> sent: array<vec4f>;
@group(0) @binding(5) var<storage, read> offsets: array<u32>;
@group(0) @binding(6) var<storage, read> links: array<vec4u>;

@compute @workgroup_size(64)
fn tally(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	var sum = vec4f(0.);
	for (var k = 0u; k < u.samples; k++) { sum += from_[id.x * u.samples + k]; }
	to[id.x] = vec4f(sum.xyz / max(1., sum.w), 0.);
}
@compute @workgroup_size(64)
fn drive(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	to[id.x] += vec4f(reflect_[id.x].xyz * u.strength.xyz * from_[id.x].xyz, 0.);
}
/** All light of a patch: what it sends out at once and what it passes on. */
@compute @workgroup_size(64)
fn join(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	to[id.x] = vec4f(from_[id.x].xyz + sent[id.x].xyz, 0.);
}
@compute @workgroup_size(64)
fn exchange(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	var sum = vec3f(0.);
	for (var e = offsets[id.x]; e < offsets[id.x + 1u]; e++) {
		let link = links[e];
		sum += bitcast<vec3f>(link.xyz) * from_[link.w].xyz;
	}
	to[id.x] = vec4f(reflect_[id.x].xyz * sum, 0.);
}
`;

export const SKY_UNIFORM_WORDS = 8;
export const SKY_PROGRAM = [
	/* wgsl */ `
const PI = 3.141592653589793;
struct Uniforms { skyImage: u32, skyWidth: u32, skyHeight: u32, count: u32, spare: vec4u }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> world: array<vec4f>;
@group(0) @binding(2) var<storage, read> from_: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> to: array<vec4f>;
@group(0) @binding(4) var<storage, read> offsets: array<u32>;
`,
	SKY_RADIANCE_WGSL,
	/* wgsl */ `
/** The sky along every direction that display rays take. */
@compute @workgroup_size(64)
fn heaven(@builtin(global_invocation_id) id: vec3u) {
	if (id.x < u.count) { to[id.x] = vec4f(skyRadiance(from_[id.x].xyz), 0.); }
}
/** The light of the sky on each patch, by its rays that meet nothing. */
@compute @workgroup_size(16)
fn open_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	var sum = vec3f(0.);
	for (var k = offsets[id.x]; k < offsets[id.x + 1u]; k++) {
		sum += from_[2u * k + 1u].xyz * skyRadiance(from_[2u * k].xyz);
	}
	to[id.x] = vec4f(sum, 0.);
}
`,
].join('\n');

export const GATHER_PROGRAM = /* wgsl */ `
struct Uniforms { probes: u32, spare0: u32, spare1: u32, spare2: u32 }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> probes: array<vec4u>;
@group(0) @binding(2) var<storage, read> rays: array<u32>;
@group(0) @binding(3) var<storage, read> directions: array<vec4f>;
@group(0) @binding(4) var<storage, read> normals: array<vec4f>;
@group(0) @binding(5) var<storage, read> tints: array<vec4f>;
@group(0) @binding(6) var<storage, read> light: array<vec4f>;
@group(0) @binding(7) var<storage, read> sky: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> rows: array<vec4f>;

/** Radiance along a ray, and along the ray after a sheet has dimmed it. */
fn seen(p: vec4u, k: u32) -> vec3f {
	let ray = p.x + k;
	let met = (rays[ray >> 1u] >> (16u * (ray & 1u))) & 0xffffu;
	if (met == ${RAY_NOTHING}u) { return vec3f(0.); }
	if (met == ${RAY_SKY}u) { return sky[p.z + k].xyz; }
	return light[met].xyz * 0.3183098861837907;
}
@compute @workgroup_size(16)
fn gather(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.probes) { return; }
	let p = probes[2u * id.x];
	let q = probes[2u * id.x + 1u];
	var sum: array<vec3f, ${PROBE_NORMALS}>;
	for (var i = 0u; i < q.x; i++) { sum[i] = vec3f(0.); }
	for (var k = 0u; k < p.y; k++) {
		let radiance = seen(p, k);
		if (all(radiance == vec3f(0.))) { continue; }
		let d = directions[p.z + k];
		let power = radiance * d.w;
		for (var i = 0u; i < q.x; i++) { sum[i] += power * max(0., dot(normals[p.w + i].xyz, d.xyz)); }
	}
	for (var t = q.z; t < q.z + q.w; t++) {
		let tint = tints[t];
		let k = u32(tint.w);
		let d = directions[p.z + k];
		let power = seen(p, k) * tint.xyz * d.w;
		for (var i = 0u; i < q.x; i++) { sum[i] += power * max(0., dot(normals[p.w + i].xyz, d.xyz)); }
	}
	for (var i = 0u; i < q.x; i++) { rows[q.y + i] = vec4f(sum[i], 0.); }
}
`;

export const SHOW_UNIFORM_WORDS = 8;
export const SHOW_PROGRAM = /* wgsl */ `
struct Uniforms {
	/** Points of the lattice or samples of charts, and how many normals each has. */
	texels: u32, normals: u32,
	/** Texels of a row of tiles, or 0 for values that simply follow each other. */
	columns: u32, tile: u32,
	/** What turns values of the solve into the values that are written, and light into them. */
	kept: f32, encode: f32, spare0: f32, spare1: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> texels: array<vec4u>;
@group(0) @binding(2) var<storage, read> rows: array<vec4f>;
@group(0) @binding(3) var<storage, read> settled: array<vec2u>;
@group(0) @binding(4) var<storage, read_write> shown: array<vec2u>;

@compute @workgroup_size(64)
fn show(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.texels) { return; }
	let from_ = texels[2u * id.x];
	let share = bitcast<vec4f>(texels[2u * id.x + 1u]);
	for (var n = 0u; n < u.normals; n++) {
		var at = id.x * u.normals + n;
		if (u.columns > 0u) {
			let across = u.columns / u.tile;
			at = ((id.x / across) * u.tile + n / u.tile) * u.columns + (id.x % across) * u.tile + n % u.tile;
		}
		let was = settled[at];
		let last = unpack2x16float(was.y);
		var light = vec3f(0.);
		if (from_.x == ${NO_ROW}u) {
			light = vec3f(unpack2x16float(was.x), last.x) * u.kept;
		} else {
			for (var k = 0u; k < 4u; k++) {
				if (from_[k] != ${NO_ROW}u) { light += share[k] * rows[from_[k] + n].xyz; }
			}
			light *= u.encode;
		}
		light = clamp(light, vec3f(0.), vec3f(65504.));
		shown[at] = vec2u(pack2x16float(light.xy), pack2x16float(vec2f(light.z, last.y)));
	}
}
`;
