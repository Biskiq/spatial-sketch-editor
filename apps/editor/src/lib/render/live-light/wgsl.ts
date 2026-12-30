/**
 * The light of a World while it is edited, frame by frame. `kit.ts` packs what is read here.
 *
 * `look` asks which points of each patch see a lamp and `tally` averages them; `heaven` and `open_`
 * do the same for the sky. `drive` turns both into light that patches send out at once. `exchange`
 * and `join` pass it on along the links of the solve, `gather` adds up what every display ray meets
 * and `show` writes the textures that surfaces already read.
 *
 * `veil` finds what of an area lamp's light surfaces hide from what is seen: the World draws such a
 * lamp without shadows, and this goes with it in a bank of its own.
 *
 * When objects moved, `turnView` and `turnCasts` ask again what those rays meet that pass where one
 * stood or stands now, or start on it. `shift` and `shiftOpen` add what this changes to the links.
 */
import { INTERSECT_WGSL } from '../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../gpu-view/wgsl/materials';
import { PATCH_AT_WGSL } from '../gpu-view/wgsl/patch-at';
import { SKY_RADIANCE_WGSL } from '../gpu-view/wgsl/world';
import { BLOCK_RAYS, NO_ROW, PROBE_NORMALS, RAY_NOTHING, RAY_SKY } from './kit';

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

/** Objects that may have moved at the same time. */
export const MOST_MOVES = 8;
/** Samples of an area lamp that one point takes, at most. */
export const VEIL_SAMPLES = 64;
/** Letters of a lamp's name that its samples are named by, at most. */
export const VEIL_LETTERS = 128;
export const VEIL_UNIFORM_WORDS = 24 + VEIL_LETTERS;
/** Of each object that moved: its number, then three rows of its way and of how it was turned. */
const VEIL_MOVE_ROWS = 7;
export const VEIL_MOVE_WORDS = 4 + 4 * VEIL_MOVE_ROWS * MOST_MOVES;
export const VEIL_PROGRAM = [
	/* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, count: u32,
	groups: u32, samples: u32, seed: u32, letters: u32,
	/** The middle of the lamp, its half axes, and the light it sends out. */
	at: vec4f, a: vec4f, b: vec4f, light: vec4f,
	name: array<vec4u, ${VEIL_LETTERS / 4}>,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> world: array<vec4f>;
@group(0) @binding(3) var<storage, read> spots: array<vec4u>;
@group(0) @binding(4) var<storage, read> facing: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> rows: array<vec4f>;
struct Moves { count: vec4u, by: array<vec4f, ${VEIL_MOVE_ROWS * MOST_MOVES}> }
@group(0) @binding(6) var<uniform> moves: Moves;
`,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	/* wgsl */ `
/** Which way a sample lies, and how much of the lamp's light it stands for; what of it is hidden. */
var<workgroup> ways: array<vec4f, ${VEIL_SAMPLES}>;
var<workgroup> hidden: array<vec4f, ${VEIL_SAMPLES}>;

/** The very numbers of \`diffuse/random.ts\`. */
fn mix_(a: u32, b: u32) -> u32 {
	var h = a ^ (b * 0x9e3779b1u);
	h = (h ^ (h >> 16u)) * 0x85ebca6bu;
	h = (h ^ (h >> 13u)) * 0xc2b2ae35u;
	return h ^ (h >> 16u);
}
fn streamOf(point: u32) -> u32 {
	var h = point;
	for (var i = 0u; i < u.letters; i++) { h = (h ^ u.name[i >> 2u][i & 3u]) * 0x01000193u; }
	return mix_(h, u.seed);
}
fn sampleOf(base: u32, index: u32) -> vec2f {
	var third = 0.;
	var f = 1. / 3.;
	for (var i = index + 1u; i > 0u; i /= 3u) { third += f * f32(i % 3u); f /= 3.; }
	let half_ = f32(reverseBits(index + 1u)) / 4294967296.;
	return fract(vec2f(half_ + f32(mix_(base, 1u)) / 4294967296., third + f32(mix_(base, 2u)) / 4294967296.));
}
/** The move of an occurrence, or how many there are. */
fn moveOf(owner: u32) -> u32 {
	for (var m = 0u; m < moves.count.x; m++) { if (bitcast<u32>(moves.by[${VEIL_MOVE_ROWS}u * m].x) == owner) { return m; } }
	return moves.count.x;
}

@compute @workgroup_size(${VEIL_SAMPLES})
fn veil(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) k: u32) {
	let i = group.y * u.groups + group.x;
	if (i >= u.count) { return; }
	let p = spots[2u * i];
	let q = spots[2u * i + 1u];
	let m = moveOf(p.w);
	let moved = m < moves.count.x;
	var at = bitcast<vec3f>(p.xyz);
	if (moved) {
		let v = vec4f(at, 1.);
		at = vec3f(dot(moves.by[${VEIL_MOVE_ROWS}u * m + 1u], v), dot(moves.by[${VEIL_MOVE_ROWS}u * m + 2u], v), dot(moves.by[${VEIL_MOVE_ROWS}u * m + 3u], v));
	}
	ways[k] = vec4f(0.);
	hidden[k] = vec4f(0.);
	if (k < u.samples) {
		let r = sampleOf(streamOf(q.x), k);
		let v = u.at.xyz + (2. * r.x - 1.) * u.a.xyz + (2. * r.y - 1.) * u.b.xyz - at;
		let far = length(v);
		let d = v / far;
		// The cross product of the half axes is a quarter of the area.
		let share = 4. * -dot(cross(u.a.xyz, u.b.xyz), d) / (far * far);
		if (far > 0. && share > 0.) {
			let way = passage(Start(at, vec3f(0.), NONE, 0u), d, max(0., far - 1e-5));
			var left = vec3f(0.);
			// What cannot be told is shown as it is drawn.
			if (way.uncertain || overflowed) { left = vec3f(1.); }
			else if (way.open && !way.dielectric && !way.roughSheet) { left = way.transmission; }
			ways[k] = vec4f(d, share);
			hidden[k] = vec4f(left - 1., 1.);
		}
	}
	workgroupBarrier();
	for (var n = k; n < q.z; n += ${VEIL_SAMPLES}u) {
		var normal = facing[q.y + n].xyz;
		if (moved) {
			normal = vec3f(dot(moves.by[${VEIL_MOVE_ROWS}u * m + 4u].xyz, normal), dot(moves.by[${VEIL_MOVE_ROWS}u * m + 5u].xyz, normal), dot(moves.by[${VEIL_MOVE_ROWS}u * m + 6u].xyz, normal));
		}
		var sum = vec4f(0.);
		for (var s = 0u; s < u.samples; s++) {
			sum += vec4f(hidden[s].xyz * (ways[s].w * max(0., dot(normal, ways[s].xyz))), hidden[s].w);
		}
		rows[q.w + n] += vec4f(u.light.xyz * sum.xyz / max(1., sum.w), 0.);
	}
}
`,
].join('\n');

/**
 * Four words each: a box where it stood and one where it stands, with its number; then three rows
 * each of its way, of the way back, and of how it was turned.
 */
export const MOVE_ROWS = 13;
export const MOVE_WORDS = 4 * MOVE_ROWS;
export const TURN_UNIFORM_WORDS = 8 + MOST_MOVES * MOVE_WORDS;
/** A ray that no move concerns. */
const SAME = '0xffffffffu';

/** Light that is left along a ray, as \`packLeft\` packs it. */
const LEFT_WGSL = /* wgsl */ `
fn leftOf(bits: u32) -> vec3f {
	return vec3f(f32(bits & 2047u) / 2047., f32((bits >> 11u) & 2047u) / 2047., f32(bits >> 22u) / 1023.);
}
/** What a turned ray lets through: five bits for the root of each share. */
fn turnedLeft(bits: u32) -> vec3f {
	let v = vec3f(f32((bits >> 16u) & 31u), f32((bits >> 21u) & 31u), f32((bits >> 26u) & 31u)) / 31.;
	return v * v;
}
`;

const turnProgram = (bindings: string, main: string) =>
	[
		/* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, count: u32,
	groups: u32, moves: u32, spare0: u32, spare1: u32,
	moved: array<vec4f, ${(MOST_MOVES * MOVE_WORDS) / 4}>,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> patches: array<vec4u>;
@group(0) @binding(3) var<storage, read> world: array<vec4f>;
${bindings}`,
		INTERSECT_WGSL,
		MATERIALS_WGSL,
		PATCH_AT_WGSL,
		/* wgsl */ `
/** The move of an occurrence, or \`NONE\`. */
fn moveOf(owner: u32) -> u32 {
	for (var m = 0u; m < u.moves; m++) { if (bitcast<u32>(u.moved[${MOVE_ROWS}u * m].w) == owner) { return m; } }
	return NONE;
}
/** A place or a way by three rows of a move, from row \`at\` on; as it is without one. */
fn by(m: u32, at: u32, v: vec4f) -> vec3f {
	if (m == NONE) { return v.xyz; }
	let k = ${MOVE_ROWS}u * m + at;
	return vec3f(dot(u.moved[k], v), dot(u.moved[k + 1u], v), dot(u.moved[k + 2u], v));
}
fn placed(m: u32, p: vec3f) -> vec3f { return by(m, 4u, vec4f(p, 1.)); }
fn solvedAt(m: u32, p: vec3f) -> vec3f { return by(m, 7u, vec4f(p, 1.)); }
fn turnedWay(m: u32, d: vec3f) -> vec3f { return by(m, 10u, vec4f(d, 0.)); }
/** Whether a ray passes where an object stood or stands. */
fn concerns(o: vec3f, d: vec3f) -> bool {
	let inv = safeInverse(d);
	for (var m = 0u; m < u.moves; m++) {
		let k = ${MOVE_ROWS}u * m;
		if (boxEntry(u.moved[k].xyz, u.moved[k + 1u].xyz, o, inv, FAR) < FAR) { return true; }
		if (boxEntry(u.moved[k + 2u].xyz, u.moved[k + 3u].xyz, o, inv, FAR) < FAR) { return true; }
	}
	return false;
}
fn turned(code: u32, left: vec3f) -> u32 {
	let v = vec3u(round(sqrt(clamp(left, vec3f(0.), vec3f(1.))) * 31.));
	return 0x80000000u | code | (v.x << 16u) | (v.y << 21u) | (v.z << 26u);
}
/** What a straight ray meets, by the rules of \`diffuse/exchange.ts\`. */
fn meets(start: vec3f, d: vec3f) -> u32 {
	const NOTHING = 0x80000000u | ${RAY_NOTHING}u;
	backsBlock = true;
	var from_ = Start(start, vec3f(0.), NONE, 0u);
	var left = vec3f(1.);
	var glass = false;
	var sheets = false;
	var inside = start;
	for (var i = 0u; i < 24u; i++) {
		let h = nearestHit(from_, d);
		if (overflowed) { return NOTHING; }
		// The sky through a solid is caustic light.
		if (!(h.t < FAR)) { return select(turned(${RAY_SKY}u, left), NOTHING, glass); }
		let s = surfacePoint(h, from_, d);
		let info = entryInfo(h.entry);
		if ((info.w & F_UNSUPPORTED) != 0u) { return NOTHING; }
		if ((info.w & F_DIELECTRIC) != 0u) {
			glass = true;
			left *= 1. - fresnelInterface(dot(d, s.normal), 1., materialRow(info.y, 5u).x);
			if (h.front) { inside = s.position; }
			else { left *= pow(materialRow(info.y, 4u).xyz, vec3f(distance(inside, s.position) / materialRow(info.y, 5u).z)); }
			from_ = Start(s.position, s.normal, h.entry, h.slot);
			continue;
		}
		if ((info.w & F_SHEET) != 0u) {
			if (sheetRoughness(info.y) > 0.) { return NOTHING; }
			sheets = true;
			left *= sheetTransmission(info.y, min(1., abs(dot(d, s.normal))));
			from_ = Start(s.position, s.normal, h.entry, h.slot);
			continue;
		}
		if (sheets || !h.receives) { return NOTHING; }
		// Patches are named where they were solved.
		let patch_ = patchAt(h, solvedAt(moveOf(info.z), s.position));
		return select(turned(patch_, left), NOTHING, patch_ == NONE);
	}
	return NOTHING;
}
`,
		main,
	].join('\n');

export const TURN_VIEW_PROGRAM = turnProgram(
	/* wgsl */ `
@group(0) @binding(4) var<storage, read> blocks: array<vec4u>;
@group(0) @binding(5) var<storage, read> directions: array<vec4f>;
@group(0) @binding(6) var<storage, read> rays: array<u32>;
@group(0) @binding(7) var<storage, read_write> met: array<u32>;
`,
	/* wgsl */ `
/** What display rays meet now, all of them: those that no move concerns keep what they met. */
@compute @workgroup_size(${BLOCK_RAYS})
fn turnView(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) k: u32) {
	let b = group.y * u.groups + group.x;
	if (b >= u.count) { return; }
	let p = blocks[2u * b];
	let q = blocks[2u * b + 1u];
	if (k >= q.y) { return; }
	let ray = q.x + k;
	let m = moveOf(p.w);
	let d = turnedWay(m, directions[q.z + k].xyz);
	let o = placed(m, bitcast<vec3f>(p.xyz));
	if (m == NONE && !concerns(o, d)) {
		met[ray] = (rays[ray >> 1u] >> (16u * (ray & 1u))) & 0xffffu;
		return;
	}
	met[ray] = meets(o, d);
}
`,
);

export const TURN_CASTS_PROGRAM = turnProgram(
	/* wgsl */ `
@group(0) @binding(4) var<storage, read> casts: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> met: array<u32>;
`,
	/* wgsl */ `
/** What the rays between patches meet now, or that no move concerns them. */
@compute @workgroup_size(64)
fn turnCasts(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
	let i = (group.y * u.groups + group.x) * 64u + local;
	if (i >= u.count) { return; }
	let a = casts[2u * i];
	let way = bitcast<vec3f>(casts[2u * i + 1u].xyz);
	met[i] = ${SAME};
	if (all(way == vec3f(0.))) { return; }
	let m = moveOf(a.w >> 16u);
	let d = turnedWay(m, normalize(way));
	let o = placed(m, bitcast<vec3f>(a.xyz));
	if (m == NONE && !concerns(o, d)) { return; }
	met[i] = meets(o, d);
}
`,
);

export const SOLVE_UNIFORM_WORDS = 8;
export const SOLVE_PROGRAM = /* wgsl */ `
struct Uniforms { patches: u32, samples: u32, spare: vec2u, strength: vec4f }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> from_: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> to: array<vec4f>;
/** Of each patch: what it reflects of a source, and what it passes on of all other light. */
@group(0) @binding(3) var<storage, read> reflect_: array<vec4f>;
@group(0) @binding(4) var<storage, read> sent: array<vec4f>;
@group(0) @binding(5) var<storage, read> offsets: array<u32>;
@group(0) @binding(6) var<storage, read> links: array<vec4u>;
@group(0) @binding(7) var<storage, read> met: array<u32>;
${LEFT_WGSL}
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
	to[id.x] += vec4f(reflect_[2u * id.x].xyz * u.strength.xyz * from_[id.x].xyz, 0.);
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
	to[id.x] = vec4f(reflect_[2u * id.x + 1u].xyz * sum, 0.);
}
/** What the links lack since objects moved: the rays that changed, as they are less as they were. */
@compute @workgroup_size(16)
fn shift(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	var sum = vec3f(0.);
	for (var k = offsets[id.x]; k < offsets[id.x + 1u]; k++) {
		let now = met[k];
		if (now == ${SAME}) { continue; }
		let was = links[2u * k].w & 0xffffu;
		let ray = links[2u * k + 1u];
		var change = vec3f(0.);
		if ((now & 0xffffu) < ${RAY_SKY}u) { change += turnedLeft(now) * from_[now & 0xffffu].xyz; }
		if (was < ${RAY_SKY}u) { change -= leftOf(ray.w) * from_[was].xyz; }
		sum += length(bitcast<vec3f>(ray.xyz)) * change;
	}
	to[id.x] = vec4f(max(vec3f(0.), to[id.x].xyz + reflect_[2u * id.x + 1u].xyz * sum), 0.);
}
`;

/** Behind the first eight: the number of an object that moved, and three rows of how it was turned. */
export const TURN_ROWS = 4;
export const SKY_UNIFORM_WORDS = 8 + 4 * TURN_ROWS * MOST_MOVES;
export const SKY_PROGRAM = [
	/* wgsl */ `
const PI = 3.141592653589793;
struct Uniforms {
	skyImage: u32, skyWidth: u32, skyHeight: u32, count: u32,
	moves: u32, spare0: u32, spare1: u32, spare2: u32,
	turns: array<vec4f, ${TURN_ROWS * MOST_MOVES}>,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> world: array<vec4f>;
@group(0) @binding(2) var<storage, read> from_: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> to: array<vec4f>;
@group(0) @binding(4) var<storage, read> offsets: array<u32>;
@group(0) @binding(5) var<storage, read> met: array<u32>;
`,
	LEFT_WGSL,
	SKY_RADIANCE_WGSL,
	/* wgsl */ `
fn turnedBy(m: u32, d: vec3f) -> vec3f {
	let k = ${TURN_ROWS}u * m;
	return vec3f(dot(u.turns[k + 1u].xyz, d), dot(u.turns[k + 2u].xyz, d), dot(u.turns[k + 3u].xyz, d));
}
/** The sky along every direction that display rays take, and once more for each object that moved. */
@compute @workgroup_size(64)
fn heaven(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count * (1u + u.moves)) { return; }
	var d = from_[id.x % u.count].xyz;
	if (id.x >= u.count) { d = turnedBy(id.x / u.count - 1u, d); }
	to[id.x] = vec4f(skyRadiance(d), 0.);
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
/** What of the sky objects that moved have opened or hidden. */
@compute @workgroup_size(16)
fn shiftOpen(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	var sum = vec3f(0.);
	for (var k = offsets[id.x]; k < offsets[id.x + 1u]; k++) {
		let now = met[k];
		if (now == ${SAME}) { continue; }
		let was = bitcast<u32>(from_[2u * k].w) & 0xffffu;
		let opens = (now & 0xffffu) == ${RAY_SKY}u;
		if (!opens && was != ${RAY_SKY}u) { continue; }
		let way = from_[2u * k + 1u].xyz;
		let d = normalize(way);
		var change = vec3f(0.);
		if (was == ${RAY_SKY}u) { change -= leftOf(bitcast<u32>(from_[2u * k + 1u].w)) * skyRadiance(d); }
		if (opens) {
			var toward = d;
			let owner = bitcast<u32>(from_[2u * k].w) >> 16u;
			for (var m = 0u; m < u.moves; m++) {
				if (bitcast<u32>(u.turns[${TURN_ROWS}u * m].x) == owner) { toward = turnedBy(m, d); }
			}
			change += turnedLeft(now) * skyRadiance(toward);
		}
		sum += PI * length(way) * change;
	}
	to[id.x] = vec4f(max(vec3f(0.), to[id.x].xyz + sum), 0.);
}
`,
].join('\n');

export const GATHER_PROGRAM = /* wgsl */ `
${LEFT_WGSL}
struct Uniforms {
	probes: u32,
	/** Whether rays have a word each, as the turned ones do, or share one. */
	turned: u32,
	/** Directions, of which the sky has one list more for each object that moved; and those objects. */
	directions: u32, moves: u32,
	owners: array<vec4u, ${MOST_MOVES / 4}>,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> probes: array<vec4u>;
@group(0) @binding(2) var<storage, read> rays: array<u32>;
@group(0) @binding(3) var<storage, read> directions: array<vec4f>;
@group(0) @binding(4) var<storage, read> normals: array<vec4f>;
@group(0) @binding(5) var<storage, read> tints: array<vec4f>;
@group(0) @binding(6) var<storage, read> light: array<vec4f>;
@group(0) @binding(7) var<storage, read> sky: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> rows: array<vec4f>;

fn wordOf(ray: u32) -> u32 {
	if (u.turned != 0u) { return rays[ray]; }
	return (rays[ray >> 1u] >> (16u * (ray & 1u))) & 0xffffu;
}
/** Radiance along a ray. */
fn seen(p: vec4u, sky_: u32, k: u32, word: u32) -> vec3f {
	let met = word & 0xffffu;
	if (met == ${RAY_NOTHING}u) { return vec3f(0.); }
	if (met == ${RAY_SKY}u) { return sky[sky_ + p.z + k].xyz; }
	return light[met].xyz * 0.3183098861837907;
}
@compute @workgroup_size(16)
fn gather(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.probes) { return; }
	let p = probes[2u * id.x];
	var q = probes[2u * id.x + 1u];
	var sky_ = 0u;
	for (var m = 0u; m < u.moves; m++) {
		if (u.owners[m / 4u][m % 4u] == (q.x >> 16u)) { sky_ = u.directions * (m + 1u); }
	}
	q.x &= 0xffffu;
	var sum: array<vec3f, ${PROBE_NORMALS}>;
	for (var i = 0u; i < q.x; i++) { sum[i] = vec3f(0.); }
	for (var k = 0u; k < p.y; k++) {
		let word = wordOf(p.x + k);
		var radiance = seen(p, sky_, k, word);
		if ((word >> 31u) != 0u) { radiance *= turnedLeft(word); }
		if (all(radiance == vec3f(0.))) { continue; }
		let d = directions[p.z + k];
		let power = radiance * d.w;
		for (var i = 0u; i < q.x; i++) { sum[i] += power * max(0., dot(normals[p.w + i].xyz, d.xyz)); }
	}
	for (var t = q.z; t < q.z + q.w; t++) {
		let tint = tints[t];
		let k = u32(tint.w);
		let word = wordOf(p.x + k);
		if ((word >> 31u) != 0u) { continue; }
		let d = directions[p.z + k];
		let power = seen(p, sky_, k, word) * tint.xyz * d.w;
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
	kept: f32, encode: f32,
	/** The least value that may be written. */
	least: f32, spare: f32,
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
		light = clamp(light, vec3f(u.least), vec3f(65504.));
		shown[at] = vec2u(pack2x16float(light.xy), pack2x16float(vec2f(light.z, last.y)));
	}
}
`;
