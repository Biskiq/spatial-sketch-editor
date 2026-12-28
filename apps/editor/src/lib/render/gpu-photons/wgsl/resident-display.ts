/**
 * The kernels of display rays that stay on the device (`resident-display.ts`): they judge which rays
 * an edit made stale, cast them, and gather light along them. What a ray meets is told by `answer`,
 * as for rays that go back to the host.
 */
import { skyRadianceWgsl } from '../../gpu-view/wgsl/world';
import { WEIGHT_STEP } from '../../diffuse/exchange';
import { ALL_LIGHT, MET, RAY_ANSWER_WGSL } from './patch-rays';

/** Words of a point: its origin and first ray; its rays and the first of its directions. */
export const POINT_WORDS = 8;
/** Words of an undo record: ray, point, and what the ray said. */
export const LOG_WORDS = 4;
export const GATHER_WORDS = 4;
/** Words that a gather leaves after those of its normals. */
export const GATHER_COUNTS = 5;
/** Most normals that one point gathers for. */
export const GATHER_NORMALS = 64;
export const DISPLAY_UNIFORM_WORDS = 12;
/** Rows of a volume of fog. */
export const AIR_ROWS = 3;

/**
 * What the two words of a ray say. The first is a patch, by its place plus one, and the second how far
 * it is; or one of these. From \`MET.nothing\` on both are the light left of a ray into the open.
 */
export const RAY = {
	/** Not cast yet, or stale. */
	unfinished: 0,
	/**
	 * An answer of the host that the two words cannot hold: its place among those, and how far. The
	 * table has the light left, and the patch plus one, or 0 for the open.
	 */
	odd: 0x40000000,
	/** Nothing is seen along it; which name of \`types.ts\` it has, less its sign. */
	dark: 0x50000000,
	/** The host has yet to say. */
	pending: 0x60000000,
} as const;
/** In 16 bits: a patch below this, and above it a name less its sign. */
export const SHORT_NAMES = 0xfff0;

const STRUCT = /* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, spare0: u32,
	first: u32, count: u32, room: u32, airs: u32,
	air: u32, spare1: u32, sky: u32, boxes: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
`;
export const POINT = /* wgsl */ `
struct Point { origin: vec3f, first: u32, rays: u32, way: u32 }
fn pointOf(id: u32) -> Point {
	let a = points[2u * id]; let b = points[2u * id + 1u];
	return Point(bitcast<vec3f>(a.xyz), a.w, b.x, b.y);
}
`;

/**
 * Where a ray starts and leads. Those of a point share its origin and look along rows of directions
 * that points share; rays that bring their own ways have two rows each, and those that all aim at
 * the point's lamp one (`OwnRays`).
 */
type Ways = 'shared' | 'own' | 'aimed';
export const rayWays = (ways: Ways) =>
	ways === 'aimed'
		? /* wgsl */ `
fn startOf(p: Point, k: u32) -> vec3f { return ways[p.way + k].xyz; }
fn rejected(p: Point, k: u32) -> bool { return ways[p.way + k].w < 0.; }
fn wayOf(p: Point, k: u32) -> vec3f {
	let row = ways[p.way + k];
	return select(p.origin, normalize(p.origin - row.xyz), row.w == 1.);
}
fn lengthOf(p: Point, k: u32) -> f32 {
	let row = ways[p.way + k];
	return select(1e30, distance(p.origin, row.xyz), row.w == 1.);
}
`
		: ways === 'own'
			? /* wgsl */ `
fn wayOf(p: Point, k: u32) -> vec3f { return ways[p.way + 2u * k].xyz; }
fn startOf(p: Point, k: u32) -> vec3f { return ways[p.way + 2u * k + 1u].xyz; }
fn rejected(p: Point, k: u32) -> bool { return ways[p.way + 2u * k].w < 0.; }
fn lengthOf(p: Point, k: u32) -> f32 { return ways[p.way + 2u * k].w; }
`
			: /* wgsl */ `
fn wayOf(p: Point, k: u32) -> vec3f { return ways[p.way + k].xyz; }
fn startOf(p: Point, k: u32) -> vec3f { return p.origin; }
fn rejected(p: Point, k: u32) -> bool { return false; }
fn lengthOf(p: Point, k: u32) -> f32 { return 0.; }
`;
/** The name of a ray that covered material rejects, as those of `types.ts` less their sign. */
export const REJECTED_NAME = 8;

const cast = (ways: Ways) =>
	[
		STRUCT,
		/* wgsl */ `
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> patches: array<vec4u>;
@group(0) @binding(3) var<storage, read> world: array<vec4f>;
@group(0) @binding(4) var<storage, read> points: array<vec4u>;
@group(0) @binding(5) var<storage, read> ways: array<vec4f>;
@group(0) @binding(6) var<storage, read> list: array<u32>;
/** Where the light of each patch is, plus one; from \`u.room\` on what the back of each entry is. */
@group(0) @binding(7) var<storage, read> names: array<u32>;
@group(0) @binding(8) var<storage, read_write> rays: array<vec2u>;
`,
		POINT,
		rayWays(ways),
		RAY_ANSWER_WGSL,
		/* wgsl */ `
fn castOne(p: Point, k: u32) {
	if (rejected(p, k)) { rays[p.first + k] = vec2u(${RAY.dark | 8}u, 0u); return; }
	backsBlock = true;
	let length = lengthOf(p, k);
	let met = answer(startOf(p, k), select(FAR, length, length > 0.), wayOf(p, k));
	var out = met;
	if (length > 0. && met.x < ${MET.nothing}u) {
		if (met.x == ${MET.unknown}u || met.x == ${MET.rough}u) { out = vec2u(${RAY.pending}u, 0u); }
		else { out.x = ${RAY.dark}u | 3u; }
		rays[p.first + k] = out;
		return;
	}
	if (met.x < ${MET.nothing}u) {
		if (met.x == ${MET.unknown}u || met.x == ${MET.surface}u) { out = vec2u(${RAY.pending}u, 0u); }
		else if (met.x == ${MET.dimmed}u || met.x == ${MET.rough}u) { out.x = ${RAY.dark}u | 3u; }
		else if (met.x >= ${MET.back}u) { out.x = ${RAY.dark}u | names[u.room + met.x - ${MET.back}u]; }
		else { out.x = names[met.x]; }
	}
	rays[p.first + k] = out;
}
@compute @workgroup_size(64)
fn castPoints(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
	let p = pointOf(list[u.first + group.x]);
	for (var k = i; k < p.rays; k += 64u) { castOne(p, k); }
}
@compute @workgroup_size(64)
fn castListed(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	let at = ${LOG_WORDS}u * (u.first + id.x);
	let p = pointOf(list[at + 1u]);
	castOne(p, list[at] - p.first);
}
`,
	].join('\n');
/** What fog leaves of light along a way; `airRow` reads its volumes. */
export const LEFT_IN_AIR = /* wgsl */ `
fn leftInAir(from_: vec3f, d: vec3f, most: f32) -> f32 {
	var depth = 0.;
	for (var v = 0u; v < u.airs; v++) {
		let a = airRow(${AIR_ROWS}u * v);
		let half = airRow(${AIR_ROWS}u * v + 1u);
		let sine = airRow(${AIR_ROWS}u * v + 2u).x;
		let cosine = half.w;
		let q = from_ - a.xyz;
		let o = vec3f(q.x * cosine - q.z * sine, q.y, q.x * sine + q.z * cosine);
		let e = vec3f(d.x * cosine - d.z * sine, d.y, d.x * sine + d.z * cosine);
		var start = 0.;
		var end = most;
		for (var k = 0u; k < 3u; k++) {
			if (abs(e[k]) < 1e-12) {
				if (abs(o[k]) >= half[k]) { end = -1.; }
				continue;
			}
			let s = (-half[k] - o[k]) / e[k];
			let t = (half[k] - o[k]) / e[k];
			start = max(start, min(s, t));
			end = min(end, max(s, t));
		}
		if (start < end) { depth += (end - start) * a.w; }
	}
	return exp(-depth);
}
`;
export const CAST_DISPLAY = cast('shared');
export const CAST_EXCHANGE = cast('own');
export const CAST_AIMED = cast('aimed');

/** Which rays of points are stale: counts them, or takes down what they said and empties them. */
const judge = (write: boolean, ways: Ways) =>
	[
		STRUCT,
		/* wgsl */ `
@group(0) @binding(1) var<storage, read> points: array<vec4u>;
@group(0) @binding(2) var<storage, read> ways: array<vec4f>;
@group(0) @binding(3) var<storage, read> list: array<u32>;
/** Corners of what changed; after those a bit for each place, whether its patch is still there. */
@group(0) @binding(4) var<storage, read> judged: array<vec4u>;
@group(0) @binding(5) var<storage, read> odds: array<vec4u>;
@group(0) @binding(6) var<storage, read_write> rays: array<vec2u>;
@group(0) @binding(7) var<storage, read_write> tally: atomic<u32>;
${write ? '@group(0) @binding(8) var<storage, read_write> undo: array<vec4u>;' : ''}
`,
		POINT,
		rayWays(ways),
		/* wgsl */ `
const ENVELOPE = 1e4;
/** How far a ray that says this goes, or less than nothing when it is stale whatever changed. */
fn reach(ray: vec2u) -> f32 {
	if (ray.x >= ${MET.nothing}u) { return ENVELOPE; }
	if (ray.x == 0u || ray.x >= ${RAY.pending}u || ray.x == ${RAY.dark | 4}u) { return -1.; }
	var place = 0u;
	if (ray.x < ${RAY.odd}u) { place = ray.x; }
	else if (ray.x < ${RAY.dark}u) { place = odds[ray.x - ${RAY.odd}u].w; }
	if (place > 0u) {
		let bits = judged[2u * u.boxes + ((place - 1u) >> 7u)][((place - 1u) >> 5u) & 3u];
		if (((bits >> ((place - 1u) & 31u)) & 1u) == 0u) { return -1.; }
	}
	return min(ENVELOPE, bitcast<f32>(ray.y));
}
fn crosses(o: vec3f, d: vec3f, most: f32) -> bool {
	for (var b = 0u; b < u.boxes; b++) {
		let lo = bitcast<vec3f>(judged[2u * b].xyz);
		let hi = bitcast<vec3f>(judged[2u * b + 1u].xyz);
		var near = 0.;
		var far = most;
		var inside = true;
		for (var k = 0u; k < 3u; k++) {
			if (abs(d[k]) < 1e-12) {
				if (o[k] < lo[k] || o[k] > hi[k]) { inside = false; }
				continue;
			}
			let s = (lo[k] - o[k]) / d[k];
			let t = (hi[k] - o[k]) / d[k];
			near = max(near, min(s, t));
			far = min(far, max(s, t));
		}
		if (inside && near <= far) { return true; }
	}
	return false;
}
@compute @workgroup_size(64)
fn judgePoints(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
	let id = list[u.first + group.x];
	let p = pointOf(id);
	for (var k = i; k < p.rays; k += 64u) {
		let at = p.first + k;
		let ray = rays[at];
		if (ray.x == ${RAY.dark | 8}u) { continue; }
		var most = reach(ray);
		if (lengthOf(p, k) > 0.) { most = min(most, lengthOf(p, k)); }
		if (most >= 0. && !crosses(startOf(p, k), wayOf(p, k), most)) { continue; }
		let n = atomicAdd(&tally, 1u);
		${
			write
				? `if (n < u.room) {
			undo[n] = vec4u(at, id, ray.x, ray.y);
			rays[at] = vec2u(0u);
		}`
				: ''
		}
	}
}
`,
	].join('\n');
export const COUNT_STALE = judge(false, 'shared');
export const TAKE_STALE = judge(true, 'shared');
export const COUNT_STALE_EXCHANGE = judge(false, 'own');
export const TAKE_STALE_EXCHANGE = judge(true, 'own');
export const COUNT_STALE_AIMED = judge(false, 'aimed');
export const TAKE_STALE_AIMED = judge(true, 'aimed');

/** Finds the rays that the host has yet to answer. */
export const COLLECT_PENDING = [
	STRUCT,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> points: array<vec4u>;
@group(0) @binding(2) var<storage, read> list: array<u32>;
@group(0) @binding(3) var<storage, read_write> rays: array<vec2u>;
@group(0) @binding(4) var<storage, read_write> tally: atomic<u32>;
@group(0) @binding(5) var<storage, read_write> found: array<vec2u>;
`,
	POINT,
	/* wgsl */ `
fn look(at: u32, id: u32) {
	if (rays[at].x != ${RAY.pending}u) { return; }
	let n = atomicAdd(&tally, 1u);
	if (n < u.room) { found[n] = vec2u(at, id); }
}
@compute @workgroup_size(64)
fn collectPoints(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
	let id = list[u.first + group.x];
	let p = pointOf(id);
	for (var k = i; k < p.rays; k += 64u) { look(p.first + k, id); }
}
@compute @workgroup_size(64)
fn collectListed(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	let at = ${LOG_WORDS}u * (u.first + id.x);
	look(list[at], list[at + 1u]);
}
`,
].join('\n');

/** Writes answers of the host; and changes what an undo record says with what its ray says. */
export const WRITE_RAYS = [
	STRUCT,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read_write> rays: array<vec2u>;
@group(0) @binding(2) var<storage, read_write> undo: array<vec4u>;
@compute @workgroup_size(64)
fn put(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	let row = undo[u.first + id.x];
	rays[row.x] = row.zw;
}
@compute @workgroup_size(64)
fn swap(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	let row = undo[u.first + id.x];
	let ray = rays[row.x];
	rays[row.x] = row.zw;
	undo[u.first + id.x] = vec4u(row.xy, ray);
}
`,
].join('\n');

/** Says what the rays of undo records say now. */
export const PEEK_RAYS = [
	STRUCT,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> undo: array<vec4u>;
@group(0) @binding(2) var<storage, read> rays: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> out: array<vec4u>;
@compute @workgroup_size(64)
fn peek(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	let row = undo[u.first + id.x];
	out[u.room + u.first + id.x] = vec4u(row.xy, rays[row.x]);
}
`,
].join('\n');

/** Gathers for one point in each group: 64 rays at a time, then all normals over them. */
export const GATHER_DISPLAY = [
	STRUCT,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> points: array<vec4u>;
@group(0) @binding(2) var<storage, read> ways: array<vec4f>;
/** Of each: the point, its first normal and their number, where it writes, and its sky. */
@group(0) @binding(3) var<storage, read> list: array<vec4u>;
/** What each patch sends, by its place, and whether it is known; from \`u.sky\` on skies, with solid angles. */
@group(0) @binding(4) var<storage, read> light: array<vec4f>;
/** Normals; from \`u.air\` on volumes of fog. */
@group(0) @binding(5) var<storage, read> tables: array<vec4f>;
@group(0) @binding(6) var<storage, read> odds: array<vec4u>;
@group(0) @binding(7) var<storage, read> rays: array<vec2u>;
@group(0) @binding(8) var<storage, read_write> out: array<f32>;
`,
	POINT,
	/* wgsl */ `
const FAR = 1e30;
fn airRow(i: u32) -> vec4f { return tables[u.air + i]; }
var<workgroup> comes: array<vec3f, 64>;
var<workgroup> way: array<vec3f, 64>;
var<workgroup> peak: atomic<u32>;
var<workgroup> uncertain: atomic<u32>;
var<workgroup> lost: atomic<u32>;
var<workgroup> hits: atomic<u32>;
var<workgroup> unknown: atomic<u32>;

`,
	LEFT_IN_AIR,
	/* wgsl */ `
@compute @workgroup_size(64)
fn gather(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
	let asked = list[u.first + group.x];
	let p = pointOf(asked.x);
	let normal = asked.y >> 8u;
	let normals = asked.y & 255u;
	var sum = vec3f(0.);
	for (var block = 0u; block < p.rays; block += 64u) {
		let k = block + i;
		var value = vec3f(0.);
		var weighed = vec3f(0.);
		if (k < p.rays) {
			let ray = rays[p.first + k];
			let row = ways[p.way + k];
			let seen = light[u.sky + asked.w + u32(row.w)];
			weighed = row.xyz * seen.w;
			var left = vec3f(1.);
			var place = 0u;
			var open = false;
			var most = FAR;
			if (ray.x >= ${MET.nothing}u) {
				open = true;
				left = vec3f(vec3u((ray.x >> 10u) & ${ALL_LIGHT}u, ((ray.x & 0x3ffu) << 11u) | (ray.y >> 21u), ray.y & ${ALL_LIGHT}u)) / ${ALL_LIGHT}.;
			} else if (ray.x >= ${RAY.dark}u) {
				let name = ray.x & 0xfu;
				if (ray.x >= ${RAY.pending}u || name == 4u) { atomicAdd(&uncertain, 1u); }
				else if (name == 5u || name == 6u) { atomicAdd(&lost, 1u); }
			} else if (ray.x >= ${RAY.odd}u) {
				let odd = odds[ray.x - ${RAY.odd}u];
				left = bitcast<vec3f>(odd.xyz);
				place = odd.w;
				open = place == 0u;
				if (!open) { most = bitcast<f32>(ray.y); }
			} else if (ray.x > 0u) {
				place = ray.x;
				most = bitcast<f32>(ray.y);
			} else { atomicAdd(&uncertain, 1u); }
			if (open) { value = seen.xyz * left; }
			if (place > 0u) {
				let sent = light[place - 1u];
				value = sent.xyz * left;
				atomicAdd(&hits, 1u);
				if (sent.w == 0.) { atomicAdd(&unknown, 1u); }
			}
			if (u.airs > 0u && (open || place > 0u)) { value *= leftInAir(p.origin, row.xyz, most); }
			atomicMax(&peak, bitcast<u32>(max(0., max(value.x, max(value.y, value.z)))));
		}
		comes[i] = value;
		way[i] = weighed;
		workgroupBarrier();
		if (i < normals) {
			let n = tables[normal + i].xyz;
			for (var j = 0u; j < 64u; j++) { sum += max(0., dot(n, way[j])) * comes[j]; }
		}
		workgroupBarrier();
	}
	if (i < normals) {
		out[asked.z + 3u * i] = sum.x;
		out[asked.z + 3u * i + 1u] = sum.y;
		out[asked.z + 3u * i + 2u] = sum.z;
	}
	if (i == 0u) {
		let at = asked.z + 3u * normals;
		out[at] = bitcast<f32>(atomicLoad(&peak));
		out[at + 1u] = f32(atomicLoad(&uncertain));
		out[at + 2u] = f32(atomicLoad(&lost));
		out[at + 3u] = f32(atomicLoad(&hits));
		out[at + 4u] = f32(atomicLoad(&unknown));
	}
}
`,
].join('\n');

/** Says of the rays of points what they met, two to a word, and lists those that something tints. */
export const READ_RAYS = [
	STRUCT,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> points: array<vec4u>;
/** Of each: the point, and the first of its words. */
@group(0) @binding(2) var<storage, read> list: array<vec2u>;
@group(0) @binding(3) var<storage, read> rays: array<vec2u>;
@group(0) @binding(4) var<storage, read> odds: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> tally: atomic<u32>;
/** Which of the points asked for, which of its rays, and its two words. */
@group(0) @binding(6) var<storage, read_write> found: array<vec4u>;
@group(0) @binding(7) var<storage, read_write> out: array<u32>;
`,
	POINT,
	/* wgsl */ `
fn short(asked: u32, p: Point, k: u32) -> u32 {
	if (k >= p.rays) { return 0xffffu; }
	let ray = rays[p.first + k];
	let open = ray.x >= ${MET.nothing}u;
	let odd = !open && ray.x >= ${RAY.odd}u && ray.x < ${RAY.dark}u;
	if (odd || (open && !(ray.x == ${(MET.nothing | (ALL_LIGHT << 10) | (ALL_LIGHT >>> 11)) >>> 0}u && ray.y == ${((ALL_LIGHT << 21) | ALL_LIGHT) >>> 0}u))) {
		let n = atomicAdd(&tally, 1u);
		if (n < u.room) { found[n] = vec4u(asked, k, ray); }
	}
	var place = ray.x;
	if (odd) { place = odds[ray.x - ${RAY.odd}u].w; }
	if (open || (odd && place == 0u)) { return ${SHORT_NAMES}u | 1u; }
	if (odd) { return place - 1u; }
	if (ray.x >= ${RAY.pending}u || ray.x == 0u) { return ${SHORT_NAMES}u | 4u; }
	if (ray.x >= ${RAY.dark}u) { return ${SHORT_NAMES}u | (ray.x & 0xfu); }
	return ray.x - 1u;
}
@compute @workgroup_size(64)
fn readRays(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
	let asked = u.first + group.x;
	let p = pointOf(list[asked].x);
	for (var k = 2u * i; k < p.rays; k += 128u) {
		out[list[asked].y + (k >> 1u)] = short(asked, p, k) | (short(asked, p, k + 1u) << 16u);
	}
}
`,
].join('\n');

/** Rays of a chunk of exchange rays at most, and words of its head: see `TALLY_RAYS`. */
export const CHUNK_RAYS = 256;
/**
 * Light of the sky that chunks of exchange rays bring in: that of each ray which leaves the World, by
 * its weight and by what glass and fog leave of it, not yet over how many rays there are. Added in
 * pairs, always the same ones, so that a chunk says the same whatever else is asked for with it.
 */
export const SKY_RAYS = [
	STRUCT,
	/* wgsl */ `
const PI = 3.141592653589793;
@group(0) @binding(1) var<storage, read> points: array<vec4u>;
@group(0) @binding(2) var<storage, read> ways: array<vec4f>;
/** Points; from \`u.air\` on volumes of fog. */
@group(0) @binding(3) var<storage, read> list: array<u32>;
@group(0) @binding(4) var<storage, read> rays: array<vec2u>;
@group(0) @binding(5) var<storage, read> odds: array<vec4u>;
/** The frame of the sky, then its \`u.room\` texels by \`u.sky\`. */
@group(0) @binding(6) var<storage, read> field: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> light: array<vec4f>;
fn airRow(i: u32) -> vec4f {
	let at = u.air + 4u * i;
	return bitcast<vec4f>(vec4u(list[at], list[at + 1u], list[at + 2u], list[at + 3u]));
}
`,
	POINT,
	rayWays('own'),
	LEFT_IN_AIR,
	skyRadianceWgsl('field')
		.replaceAll('u.skyImage', '0u')
		.replaceAll('u.skyWidth', 'u.room')
		.replaceAll('u.skyHeight', 'u.sky'),
	/* wgsl */ `
var<workgroup> each: array<vec3f, ${CHUNK_RAYS}>;
@compute @workgroup_size(64)
fn skyOf(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
	let asked = u.first + group.x;
	let p = pointOf(list[asked]);
	for (var k = i; k < ${CHUNK_RAYS}u; k += 64u) {
		var own = vec3f(0.);
		if (k < p.rays) {
			let ray = rays[p.first + k];
			var left = vec3f(-1.);
			if (ray.x >= ${MET.nothing}u) {
				left = vec3f(vec3u((ray.x >> 10u) & ${ALL_LIGHT}u, ((ray.x & 1023u) << 11u) | (ray.y >> 21u), ray.y & ${ALL_LIGHT}u)) / ${ALL_LIGHT}.;
			} else if (ray.x >= ${RAY.odd}u && ray.x < ${RAY.dark}u) {
				let odd = odds[ray.x - ${RAY.odd}u];
				if (odd.w == 0u) { left = bitcast<vec3f>(odd.xyz); }
			}
			if (left.x >= 0.) {
				let d = wayOf(p, k);
				var weight = ways[p.way + 2u * k + 1u].w;
				if (u.airs > 0u) { weight *= leftInAir(startOf(p, k), d, 1e30); }
				own = weight * left * skyRadiance(d);
			}
		}
		each[k] = own;
	}
	workgroupBarrier();
	for (var step = ${CHUNK_RAYS / 2}u; step > 0u; step >>= 1u) {
		for (var k = i; k < step; k += 64u) { each[k] += each[k + step]; }
		workgroupBarrier();
	}
	if (i == 0u) { light[asked] = vec4f(each[0], 0.); }
}
`,
].join('\n');

export const TALLY_HEAD = 3 + CHUNK_RAYS / 32;
/** Words of what a chunk met of one patch. */
export const TALLY_WORDS = 3;

/**
 * Adds up what chunks of exchange rays met. The head of each says where its patches are among `sums`
 * and how many, how many of its rays were accepted, are uncertain and were lost, and has a bit for
 * each that leaves the World. A patch comes once, by its place, with the weight of the rays that met
 * it in whole steps, and what fog leaves of that.
 * What something tints is not added: `found` has the chunk, the ray and its two words.
 */
export const TALLY_RAYS = [
	STRUCT,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> points: array<vec4u>;
@group(0) @binding(2) var<storage, read> ways: array<vec4f>;
/** Points; from \`u.air\` on volumes of fog. */
@group(0) @binding(3) var<storage, read> list: array<u32>;
@group(0) @binding(4) var<storage, read> rays: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> used: array<atomic<u32>, 2>;
@group(0) @binding(6) var<storage, read_write> heads: array<u32>;
@group(0) @binding(7) var<storage, read_write> sums: array<u32>;
@group(0) @binding(8) var<storage, read_write> found: array<vec4u>;
fn airRow(i: u32) -> vec4f {
	let at = u.air + 4u * i;
	return bitcast<vec4f>(vec4u(list[at], list[at + 1u], list[at + 2u], list[at + 3u]));
}
`,
	POINT,
	rayWays('own'),
	LEFT_IN_AIR,
	/* wgsl */ `
const NONE_MET = 0xffffffffu;
/** The place that each ray met, its weight, and what fog leaves of it. */
var<workgroup> met: array<vec3u, ${CHUNK_RAYS}>;
var<workgroup> open: array<atomic<u32>, ${CHUNK_RAYS / 32}>;
var<workgroup> kinds: array<atomic<u32>, 4>;
var<workgroup> base: u32;

fn note(asked: u32, k: u32, ray: vec2u) {
	let n = atomicAdd(&used[1], 1u);
	if (n < u.room) { found[n] = vec4u(asked, k, ray); }
}
@compute @workgroup_size(64)
fn tallyRays(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
	let asked = u.first + group.x;
	let p = pointOf(list[asked]);
	for (var k = i; k < ${CHUNK_RAYS}u; k += 64u) {
		var one = vec3u(NONE_MET, 0u, 0u);
		if (k < p.rays) {
			let ray = rays[p.first + k];
			if (ray.x != ${RAY.dark | 8}u) { atomicAdd(&kinds[0], 1u); }
			if (ray.x >= ${MET.nothing}u) {
				atomicOr(&open[k >> 5u], 1u << (k & 31u));
				if (!(ray.x == ${(MET.nothing | (ALL_LIGHT << 10) | (ALL_LIGHT >>> 11)) >>> 0}u && ray.y == ${((ALL_LIGHT << 21) | ALL_LIGHT) >>> 0}u)) { note(asked, k, ray); }
			}
			else if (ray.x == 0u || ray.x >= ${RAY.pending}u || ray.x == ${RAY.dark | 4}u) { atomicAdd(&kinds[1], 1u); }
			else if (ray.x == ${RAY.dark | 5}u || ray.x == ${RAY.dark | 6}u) { atomicAdd(&kinds[2], 1u); }
			else if (ray.x >= ${RAY.odd}u && ray.x < ${RAY.dark}u) { note(asked, k, ray); }
			else if (ray.x < ${RAY.odd}u) {
				let weight = ways[p.way + 2u * k + 1u].w * ${1 / WEIGHT_STEP}.;
				one = vec3u(ray.x - 1u, u32(weight), u32(weight));
				if (u.airs > 0u) { one.z = u32(round(weight * leftInAir(startOf(p, k), wayOf(p, k), bitcast<f32>(ray.y)))); }
			}
		}
		met[k] = one;
	}
	workgroupBarrier();
	// A bitonic network over all of them: those that met nothing come last.
	for (var size = 2u; size <= ${CHUNK_RAYS}u; size <<= 1u) {
		for (var step = size >> 1u; step > 0u; step >>= 1u) {
			for (var t = i; t < ${CHUNK_RAYS / 2}u; t += 64u) {
				let low = (t / step) * 2u * step + (t % step);
				// The first step of a size compares from both ends, so that all sort upwards.
				let high = select(low + step, (t / step) * size + size - 1u - (t % step), step == (size >> 1u));
				let a = met[low]; let b = met[high];
				if (a.x > b.x) { met[low] = b; met[high] = a; }
			}
			workgroupBarrier();
		}
	}
	for (var k = i; k < ${CHUNK_RAYS}u; k += 64u) {
		if (met[k].x != NONE_MET && (k == 0u || met[k - 1u].x != met[k].x)) { atomicAdd(&kinds[3], 1u); }
	}
	workgroupBarrier();
	if (i == 0u) {
		let count = atomicLoad(&kinds[3]);
		base = atomicAdd(&used[0], count);
		let at = asked * ${TALLY_HEAD}u;
		heads[at] = base;
		heads[at + 1u] = count | (atomicLoad(&kinds[0]) << 9u) | (atomicLoad(&kinds[1]) << 18u);
		heads[at + 2u] = atomicLoad(&kinds[2]);
		for (var w = 0u; w < ${CHUNK_RAYS / 32}u; w++) { heads[at + 3u + w] = atomicLoad(&open[w]); }
		// One after the other: what a run begins with says how long the one before was.
		var n = 0u;
		var run = vec3u(met[0].x, 0u, 0u);
		for (var k = 0u; k <= ${CHUNK_RAYS}u; k++) {
			if (run.x == NONE_MET) { break; }
			if (k < ${CHUNK_RAYS}u && met[k].x == run.x) { run += vec3u(0u, met[k].yz); continue; }
			if (base + n < u.sky) {
				let to = ${TALLY_WORDS}u * (base + n);
				sums[to] = run.x; sums[to + 1u] = run.y; sums[to + 2u] = run.z;
			}
			n++;
			if (k < ${CHUNK_RAYS}u) { run = met[k]; }
		}
	}
}
`,
].join('\n');
