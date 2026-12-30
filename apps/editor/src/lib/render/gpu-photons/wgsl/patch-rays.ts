/**
 * WS9 · what straight rays between surfaces meet: the rays that D1 exchanges light along, those a
 * point looks along, and those towards a lamp. The rules are those of `diffuse/exchange.ts`.
 */
import { FOLDED, PLACE } from '../../gpu-view/folding';
import { INTERSECT_WGSL } from '../../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../../gpu-view/wgsl/materials';
import { PATCH_AT_WGSL } from '../../gpu-view/wgsl/patch-at';

export const RAY_UNIFORM_WORDS = 12;
/** Words asked of a ray: its start and length, then its direction. */
export const RAY_ASKED = 8;
export const RAY_RECORD = 2;
/**
 * What the first word of a ray says when it is not the number of the patch that it met; the second is
 * then its length. Of a ray that met nothing both words are the light that its sheets let through:
 * the top bit, then 21 bits for each colour in equal steps. That is as fine as a float just below one
 * and ever coarser towards nothing, so light under `FAINTEST` in any colour is left to the CPU.
 */
export const MET = {
	nothing: 0x80000000,
	/** The CPU has to say. */
	unknown: 0x7fffffff,
	/** A surface, by way of sheets that dimmed it. */
	dimmed: 0x7ffffffe,
	/** A rough sheet. */
	rough: 0x7ffffffd,
	/** A surface with no patch there, such as one of metal. */
	surface: 0x7ffffffc,
	/** From here the back of a surface that receives light on its front only, and which entry it is. */
	back: 0x40000000,
} as const;
/** The number that stands for all of the light. */
export const ALL_LIGHT = 2 ** 21 - 1;
/**
 * The least that a colour may have left to be told in these steps. Half a step is 7.6e-6 of it, under
 * the 1e-5 that conservation allows. Less than that, down to nothing, the CPU works out in full: seven
 * sheets that pass a tenth each leave a ten-millionth, which is light and not darkness.
 */
export const FAINTEST = 1 / 32;
/** Sheets that one ray may cross here. */
const SHEETS_MOST = 16;

/** What `answer` needs: `u` with the places of the tables, `geometry`, `patches` and `world`. */
export const RAY_ANSWER_WGSL = [
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	PATCH_AT_WGSL,
	/* wgsl */ `
/** Along none of the ways in which edges tend to run, metres. */
const SHAKE = vec3f(2.3e-5, -1.7e-5, 3.1e-5);

fn leftOf(through: vec3f) -> vec2u {
	if (!all(through >= vec3f(${FAINTEST}))) { return vec2u(${MET.unknown}u, 0u); }
	let c = vec3u(round(clamp(through, vec3f(0.), vec3f(1.)) * ${ALL_LIGHT}.));
	return vec2u(${MET.nothing}u | (c.x << 10u) | (c.y >> 11u), (c.y << 21u) | c.z);
}
fn answer(start: vec3f, most: f32, d: vec3f) -> vec2u {
	const UNKNOWN = vec2u(${MET.unknown}u, 0u);
	var from_ = Start(start, vec3f(0.), NONE, 0u);
	var through = vec3f(1.);
	for (var i = 0u; i < ${SHEETS_MOST}u; i++) {
		let h = nearestHit(from_, d);
		if (overflowed) { return UNKNOWN; }
		var distance = h.t;
		var s: SurfacePoint;
		if (h.t < FAR) {
			s = surfacePoint(h, from_, d);
			if (i > 0u) { distance = dot(s.position - start, d); }
		}
		if (!(distance < most)) { return leftOf(through); }
		let info = entryInfo(h.entry);
		if ((info.w & (F_DIELECTRIC | F_UNSUPPORTED)) != 0u) { return UNKNOWN; }
		if ((info.w & F_SHEET) != 0u) {
			if (sheetRoughness(info.y) > 0.) { return vec2u(${MET.rough}u, bitcast<u32>(distance)); }
			through *= sheetTransmission(info.y, min(1., abs(dot(d, s.normal))));
			from_ = Start(s.position, s.normal, h.entry, h.slot);
			continue;
		}
		if (any(through != vec3f(1.))) { return vec2u(${MET.dimmed}u, bitcast<u32>(distance)); }
		if (!h.receives) {
			// A ray may have slipped through where two triangles meet. Right beside it, it would not.
			from_.position += SHAKE;
			let beside = nearestHit(from_, d);
			let same = !overflowed && beside.t < FAR && !beside.receives && beside.entry == h.entry;
			return vec2u(select(${MET.surface}u, ${MET.back}u + h.entry, same), bitcast<u32>(distance));
		}
		let patch_ = patchAt(h, s.position);
		return vec2u(select(patch_, ${MET.surface}u, patch_ == NONE), bitcast<u32>(distance));
	}
	return UNKNOWN;
}
`,
].join('\n');

export const PATCH_RAYS_PROGRAM = [
	/* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, spare0: u32,
	spare1: vec4u,
	first: u32, count: u32, room: u32, spare2: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> patches: array<vec4u>;
@group(0) @binding(3) var<storage, read> world: array<vec4f>;
@group(0) @binding(4) var<storage, read> asked: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> met: array<vec2u>;
`,
	RAY_ANSWER_WGSL,
	/* wgsl */ `
@compute @workgroup_size(64)
fn castRays(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.count) { return; }
	let i = u.first + id.x;
	let a = asked[2u * i];
	let b = asked[2u * i + 1u];
	backsBlock = true;
	met[i] = answer(bitcast<vec3f>(a.xyz), bitcast<f32>(a.w), bitcast<vec3f>(b.xyz));
}
`,
].join('\n');
