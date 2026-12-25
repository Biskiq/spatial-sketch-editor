/**
 * WS9 · what straight rays between surfaces meet: the rays that D1 exchanges light along, those a
 * point looks along, and those towards a lamp. The rules are those of `diffuse/exchange.ts`.
 */
import { INTERSECT_WGSL } from '../../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../../gpu-view/wgsl/materials';
import { PATCH_AT_WGSL } from '../../gpu-view/wgsl/patch-at';

export const RAY_UNIFORM_WORDS = 12;
/** Words asked of a ray: its start and length, then its direction. */
export const RAY_ASKED = 8;
export const RAY_RECORD = 4;
/** What a ray's first word says, when it is not the number of the patch that it met. */
export const MET = {
	/** The CPU has to say. */
	unknown: 0xffffffff,
	/** Nothing; the light that its sheets let through follows. */
	nothing: 0xfffffffe,
	/** A surface, by way of sheets that dimmed it. */
	dimmed: 0xfffffffd,
	/** A rough sheet. */
	rough: 0xfffffffc,
	/** A surface with no patch there, such as one of metal. */
	surface: 0xfffffffb,
	/** The back of a surface that receives light on its front only; the number of its entry follows. */
	back: 0xfffffffa,
} as const;
/** Sheets that one ray may cross here. */
const SHEETS_MOST = 16;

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
@group(0) @binding(5) var<storage, read_write> met: array<vec4u>;
`,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	PATCH_AT_WGSL,
	/* wgsl */ `
/** Along none of the ways in which edges tend to run, metres. */
const SHAKE = vec3f(2.3e-5, -1.7e-5, 3.1e-5);

fn answer(start: vec3f, most: f32, d: vec3f) -> vec4u {
	const UNKNOWN = vec4u(${MET.unknown}u, 0u, 0u, 0u);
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
		if (!(distance < most)) { return vec4u(${MET.nothing}u, bitcast<vec3u>(through)); }
		let info = entryInfo(h.entry);
		if ((info.w & (F_DIELECTRIC | F_UNSUPPORTED)) != 0u) { return UNKNOWN; }
		if ((info.w & F_SHEET) != 0u) {
			if (sheetRoughness(info.y) > 0.) { return vec4u(${MET.rough}u, bitcast<u32>(distance), 0u, 0u); }
			through *= sheetTransmission(info.y, min(1., abs(dot(d, s.normal))));
			from_ = Start(s.position, s.normal, h.entry, h.slot);
			continue;
		}
		if (any(through != vec3f(1.))) { return vec4u(${MET.dimmed}u, bitcast<u32>(distance), 0u, 0u); }
		if (!h.receives) {
			// A ray may have slipped through where two triangles meet. Right beside it, it would not.
			from_.position += SHAKE;
			let beside = nearestHit(from_, d);
			let same = !overflowed && beside.t < FAR && !beside.receives && beside.entry == h.entry;
			return vec4u(select(${MET.surface}u, ${MET.back}u, same), bitcast<u32>(distance), h.entry, 0u);
		}
		let patch_ = patchAt(h, s.position);
		return vec4u(select(patch_, ${MET.surface}u, patch_ == NONE), bitcast<u32>(distance), 0u, 0u);
	}
	return UNKNOWN;
}

@compute @workgroup_size(64)
fn castRays(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	let i = u.first + id.x;
	let a = asked[2u * i];
	let b = asked[2u * i + 1u];
	backsBlock = true;
	met[i] = answer(bitcast<vec3f>(a.xyz), bitcast<f32>(a.w), bitcast<vec3f>(b.xyz));
}
`,
].join('\n');
