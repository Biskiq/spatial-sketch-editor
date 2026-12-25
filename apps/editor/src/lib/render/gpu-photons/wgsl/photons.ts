/**
 * WS9 · whole light paths on the GPU: `forward-transport.ts` and its handlers, with the same draws.
 *
 * A path that these kernels cannot settle says so and is traced again by the CPU, all of it. What
 * it left behind until then does not count.
 */
import { HASH_WGSL } from '../../gpu-view/wgsl/random';
import { INTERSECT_WGSL } from '../../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../../gpu-view/wgsl/materials';
import { SCATTER_WGSL } from '../../gpu-view/wgsl/scatter';
import { SPECTRUM_WGSL } from '../../gpu-view/wgsl/spectrum';
import {
	DEPOSIT_WORDS,
	NO_CASTER,
	ROOT_BITS,
	ROOT_STATE,
	ROOT_WORDS,
} from '../../g4/photon-records';
import { WAVELENGTH_NODES } from '../../g4/wavelength-lanes';
import { LAUNCH_WGSL, SOURCE_KIND } from './launch';

/** Labels that a path may earn besides those of the surfaces it meets, from the highest bit down. */
export const WALK_LABELS = [
	'shadow-disabled-refraction-suppressed',
	'sheet-constant-fallback',
	'caster-refused-occurrence',
] as const;
/** Bits left for the labels of surfaces: a float keeps them exactly. */
export const SURFACE_LABELS = 24;
/** What a source says of an occurrence. */
export const OCCURRENCE = { caster: 1, gathered: 2 } as const;
/** Bits of a source's second word. */
export const SOURCE_FLAG = { shadow: 1, gathers: 2, reflects: 4 } as const;
/** Bounces from which a path may be ended early, as `makeTransport` has it. */
export const ROULETTE_START = 4;

const STRIDE = WAVELENGTH_NODES / 8;

export const BINDINGS_WGSL = /* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, basis: u32,
	rects: u32, rectCount: u32, bounces: u32, nodes: u32,
	first: u32, count: u32, room: u32, spare: u32,
	/** The grid that path notes speak of: its lowest corner, cells in a metre, cells. */
	noteFrom: vec4f, noteScale: vec4f, noteCells: vec4u,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> world: array<vec4f>;
@group(0) @binding(3) var<storage, read> launch: array<vec4f>;
/** Of each root: the two halves of its random numbers, its aim and its source. */
@group(0) @binding(4) var<storage, read> asked: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> roots: array<vec4u>;
@group(0) @binding(6) var<storage, read_write> deposits: array<vec4u>;
@group(0) @binding(7) var<storage, read_write> landed: atomic<u32>;
`;

const WALK_WGSL = /* wgsl */ `
const G_OFF = 0u; const G_CLEAR = 1u; const G_GATHERED = 2u; const G_REFLECTED = 3u;

/** What each wavelength sets aside where they part. */
struct Place {
	from_: Start, direction: vec3f, top: u32, last: u32, launched: bool, seenSpecular: bool,
	step: u32, lane: u32, depth: u32, share: f32,
}
var<private> at: Place;
var<private> parted: Place;
var<private> partedHit: Hit;
var<private> partedPoint: SurfacePoint;
/** Weights of the wavelengths where they parted, and which of them are still to come. */
var<private> partedWeights: array<f32, 8>;
var<private> waiting: u32;

var<private> weights: array<f32, 8>;
var<private> lanes: u32;
var<private> node: u32;
var<private> hero: u32;

/** Solids the path is inside of: occurrence and material. */
var<private> inside: array<vec2u, 8>;
var<private> partedInside: array<vec2u, 8>;

var<private> gathering: u32;
var<private> occurrences: u32;
var<private> sourceFlags: u32;
var<private> branch: bool;
var<private> fold: bool;
var<private> undecided: bool;
var<private> root: u32;

var<private> launchPower: f32;
var<private> diffuse: f32;
var<private> absorbed: f32;
var<private> escaped: f32;
var<private> intercepted: f32;
var<private> omitted: f32;
var<private> residual: f32;
var<private> state: u32;
var<private> caster: u32;
var<private> queries: u32;
var<private> pathNodes: u32;
var<private> coincident: u32;
var<private> kills: u32;
var<private> depositCount: u32;
var<private> labels: u32;
var<private> note: vec2u;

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
fn drawAt(slot: u32) -> f32 { return unit(wordOf(8u + 8u * at.step + slot, at.lane)); }

fn occurrenceOf(entry: u32) -> u32 { return entryInfo(entry).z; }
fn occurrenceFlags(o: u32) -> u32 { return bitcast<vec4u>(launch[occurrences + (o >> 2u)])[o & 3u]; }
fn insideAt(o: u32) -> i32 {
	for (var i = i32(at.top) - 1; i >= 0; i--) { if (inside[i].x == o) { return i; } }
	return -1;
}
fn indexOf(m: u32) -> f32 {
	let r = materialRow(m, 5u);
	let um = (380.25 + 0.5 * f32(hero)) / 1000.;
	return r.x + r.y / (um * um);
}

/** A new event of the history. */
fn grow() {
	pathNodes++;
	branch = false;
	at.launched = false;
}
/** The path ends here; a wavelength that ends where it set out still has an event of its own. */
fn finish() -> bool {
	if (branch) { grow(); }
	return false;
}
fn giveUp() -> bool { undecided = true; return false; }
fn cutOff() -> bool {
	omitted += power();
	state |= ${ROOT_STATE.truncated}u;
	return finish();
}
fn goOn(h: Hit, s: SurfacePoint, d: vec3f) {
	at.from_ = Start(s.position, s.normal, h.entry, h.slot);
	at.direction = d;
	at.last = occurrenceOf(h.entry);
}

/** Marks every cell of the coarse grid that a segment comes near. */
fn mark(o: vec3f, d: vec3f, t: f32) {
	const MARGIN = 2e-3;
	let cells = vec3f(u.noteCells.xyz);
	let a = (o - u.noteFrom.xyz) * u.noteScale.xyz;
	let v = d * u.noteScale.xyz;
	let inv = safeInverse(v);
	let whole0 = min((vec3f(-MARGIN) - a) * inv, (cells + MARGIN - a) * inv);
	let whole1 = max((vec3f(-MARGIN) - a) * inv, (cells + MARGIN - a) * inv);
	let t0 = max(0., max(whole0.x, max(whole0.y, whole0.z)));
	let t1 = min(t, min(whole1.x, min(whole1.y, whole1.z)));
	if (t0 > t1 + MARGIN) { return; }
	let p = a + v * t0;
	let q = a + v * t1;
	let lo = vec3u(clamp(floor(min(p, q) - MARGIN), vec3f(0.), cells - 1.));
	let hi = vec3u(clamp(floor(max(p, q) + MARGIN), vec3f(0.), cells - 1.));
	for (var z = lo.z; z <= hi.z; z++) {
		for (var y = lo.y; y <= hi.y; y++) {
			for (var x = lo.x; x <= hi.x; x++) {
				let c = vec3f(f32(x), f32(y), f32(z));
				let n0 = (c - MARGIN - a) * inv;
				let n1 = (c + 1. + MARGIN - a) * inv;
				let near = min(n0, n1);
				let far = max(n0, n1);
				if (max(near.x, max(near.y, near.z)) > min(far.x, min(far.y, far.z))) { continue; }
				let bit = x + u.noteCells.x * (y + u.noteCells.y * z);
				if (bit < 32u) { note.x |= 1u << bit; } else { note.y |= 1u << (bit - 32u); }
			}
		}
	}
}

fn meetEmitter(o: vec3f, d: vec3f, most: f32) -> bool {
	for (var i = 0u; i < u.rectCount; i++) {
		let row = u.rects + 3u * i;
		let a = launch[row + 1u].xyz;
		let b = launch[row + 2u].xyz;
		let n = normalize(cross(a, b));
		let c = -dot(n, d);
		if (!(c > 0.)) { continue; }
		let t = dot(n, launch[row].xyz - o) / -c;
		if (!(t > 0.) || !(t < most)) { continue; }
		let p = o + t * d - launch[row].xyz;
		if (abs(dot(p, a)) <= dot(a, a) && abs(dot(p, b)) <= dot(b, b)) { return true; }
	}
	return false;
}

/** The way light turns at a shading normal, as light travels (Veach 1997); zero leaks. */
fn turning(wo: vec3f, wi: vec3f, ns: vec3f, ng: vec3f) -> f32 {
	let a = abs(dot(ns, wo));
	let b = abs(dot(ng, wo));
	let c = abs(dot(ng, wi));
	if (!(a > 1e-12) || !(b > 1e-12) || !(c > 1e-12)) { return 0.; }
	return a / b * c;
}

/** Ends few of the paths that still carry much, and most that carry little. */
fn survives() -> bool {
	if (at.depth + 1u < ${ROULETTE_START}u) { return true; }
	let now = power();
	let q = clamp(now / max(1e-12, launchPower * at.share), 0.05, 0.95);
	if (drawAt(5u) >= q) {
		kills++;
		residual += now;
		return finish();
	}
	scaleBy(vec3f(1. / q));
	residual += now - power();
	return true;
}

fn deposit(h: Hit, s: SurfacePoint, toward: vec3f) {
	let i = atomicAdd(&landed, 1u);
	depositCount++;
	if (i >= u.room) { return; }
	let row = ${DEPOSIT_WORDS / 4}u * i;
	deposits[row] = vec4u(bitcast<vec3u>(s.position), root | ((depositCount - 1u) << ${ROOT_BITS}u));
	deposits[row + 1u] = vec4u(bitcast<vec3u>(toward), h.entry | select(0u, 1u << 31u, h.front));
	deposits[row + 2u] = vec4u(bitcast<vec3u>(s.shading), node | (lanes << 16u));
	deposits[row + 3u] = vec4u(h.slot, bitcast<vec2u>(h.bary), 0u);
	let norm = 400. / f32(lanes);
	var w: array<f32, 8>;
	for (var j = 0u; j < lanes; j++) { w[j] = norm * weights[j]; }
	deposits[row + 4u] = bitcast<vec4u>(vec4f(w[0], w[1], w[2], w[3]));
	deposits[row + 5u] = bitcast<vec4u>(vec4f(w[4], w[5], w[6], w[7]));
}

/** Shares of the light that an opaque surface scatters broadly and mirrors, at these wavelengths. */
fn albedosOf(m: u32, wo: vec3f, spread: vec3f) -> vec2f {
	let l = lobesOf(m, wo, false);
	if (!any(l.f0 > vec3f(0.))) { return vec2f(max(0., dot(l.rho, spread)), 0.); }
	var matte = l.rho;
	var through = 1.;
	var mirror = 0.;
	if (l.eta != 0.) {
		let e = albedoAt(l.table, wo);
		let left = max(1e-6, 1. - l.average);
		matte = select(min(vec3f(1.), matte / left), matte / left, l.metalness > 0.);
		through = 1. - e;
		mirror = max(0., e);
	}
	if (l.metalness > 0.) {
		let r7 = materialRow(m, 7u);
		let rise = albedoAt(u32(r7.y), wo);
		mirror = max(0., dot(l.f0 * (albedoAt(u32(r7.x), wo) - rise) + rise, spread));
	}
	return vec2f(max(0., dot(matte, spread)) * through, mirror);
}

fn meetOpaque(h: Hit, s: SurfacePoint) -> bool {
	let arrived = power();
	if (!h.receives) {
		absorbed += arrived;
		return finish();
	}
	let m = entryInfo(h.entry).y;
	labels |= u32(materialRow(m, 7u).w);
	let wo = -at.direction;
	let f = frameOf(s.shading);
	let local = toLocal(f, wo);
	var albedo = vec2f(0.);
	if (local.z > 0.) { albedo = albedosOf(m, local, spreadOf()); }
	let total = albedo.x + albedo.y;
	if (!(total <= 1. + 1e-5)) { return giveUp(); }
	let crossed = gathering == G_GATHERED;
	let deposits_ = at.seenSpecular && !crossed && gathering != G_REFLECTED;
	gathering = G_OFF;
	let side = select(-s.normal, s.normal, h.front);
	if (deposits_) {
		if (!(dot(side, wo) > 0.)) { return giveUp(); }
		deposit(h, s, wo);
	}
	diffuse += arrived * albedo.x;
	absorbed += arrived * max(0., 1. - total);
	let mirrored = arrived * albedo.y;
	let l = lobesOf(m, local, false);
	if (any(l.f0 > vec3f(0.)) && local.z > 0.) {
		let sample = sampleSurface(l, local, drawAt(0u), drawAt(1u), drawAt(2u), drawAt(3u));
		if (sample.valid && sample.specular) {
			let wi = toWorld(f, sample.wi);
			let turn = turning(wo, wi, s.shading, s.normal);
			let ng = select(-s.normal, s.normal, dot(wo, s.normal) > 0.);
			if (dot(wi, ng) > 0. && turn > 0.) {
				let weight = sample.f * turn / sample.pdf;
				scaleBy(weight);
				let next = power();
				if (next > 0.) {
					residual += mirrored - next;
					goOn(h, s, wi);
					if (crossed && (sourceFlags & ${SOURCE_FLAG.reflects}u) != 0u && materialRow(m, 7u).z != 0.) { gathering = G_REFLECTED; }
					grow();
					at.seenSpecular = true;
					return survives();
				}
			}
		}
	}
	residual += mirrored;
	return finish();
}

struct SheetWay { direction: vec3f, weight: vec3f, kind: u32 }
const S_LOST = 0u; const S_BACK = 1u; const S_THROUGH = 2u;
fn spareDraw(count: ptr<function, u32>) -> f32 {
	let k = *count;
	*count += 1u;
	return unit(wordOf(8u + 8u * at.step + 7u, select(1000000u + at.lane * 1024u + k, k, at.lane == 0u)));
}
/** A rough sheet is two rough interfaces with light going to and fro between them. */
fn crossRough(m: u32, ng: vec3f, d: vec3f, choice: f32, filter_: vec3f) -> SheetWay {
	let lost = SheetWay(d, vec3f(0.), S_LOST);
	let entry = dot(d, ng) >= 0.;
	var n = select(ng, -ng, entry);
	var f = frameOf(n);
	var wo = toLocal(f, -d);
	if (!(wo.z > 0.)) { return lost; }
	var g = Glass(1.5, sheetRoughness(m));
	var within = false;
	var weight = 1.;
	var uc = choice;
	var count = 0u;
	for (var i = 0u; i < 128u; i++) {
		let u1 = spareDraw(&count);
		let u2 = spareDraw(&count);
		let sample = sampleGlass(g, wo, uc, u1, u2);
		if (!sample.valid || !(sample.pdf > 0.)) { return lost; }
		weight *= sample.weight * sample.etap * sample.etap;
		if (!(weight > 0.)) { return lost; }
		let out = normalize(toWorld(f, sample.wi));
		if (!sample.transmitted) {
			if (!within) { return SheetWay(out, vec3f(weight), S_BACK); }
			n = -n;
			f = frameOf(n);
		} else if (!within) {
			within = true;
			g.eta = 1. / 1.5;
		} else if ((dot(out, ng) >= 0.) != entry) {
			return SheetWay(out, vec3f(weight), S_BACK);
		} else { return SheetWay(out, weight * filter_, S_THROUGH); }
		wo = toLocal(f, -out);
		if (!(wo.z > 0.)) { return lost; }
		uc = spareDraw(&count);
	}
	return lost;
}
fn meetSheet(h: Hit, s: SurfacePoint) -> bool {
	let m = entryInfo(h.entry).y;
	let d = at.direction;
	let before = power();
	let along = dot(d, s.normal);
	let cosine = min(1., abs(along));
	let filtered = (materialFlags(m) & M_FILTERED) != 0u;
	var back = 0.;
	if (filtered) {
		let F = fresnelInterface(cosine, 1., 1.5);
		back = 2. * F / (1. + F);
	}
	let through = sheetTransmission(m, cosine);
	let passed = max(0., dot(through, spreadOf()));
	if (!(back + passed <= 1. + 1e-5)) { return giveUp(); }
	let kept = max(0., 1. - back - passed);
	let choice = drawAt(4u);
	let rough = sheetRoughness(m) > 0.;
	var way = SheetWay(d, vec3f(0.), S_LOST);
	if (rough) {
		way = crossRough(m, s.normal, d, choice, select(vec3f(1.), materialRow(m, 3u).xyz, filtered));
	} else {
		let total = back + luminance(through);
		let chance = back / total;
		if (total > 0. && choice < chance) { way = SheetWay(normalize(d - 2. * along * s.normal), vec3f(total), S_BACK); }
		else if (total > 0. && chance < 1.) { way = SheetWay(d, through / (1. - chance), S_THROUGH); }
	}
	if (way.kind == S_LOST) {
		absorbed += before * kept;
		residual += before * (back + passed);
		return finish();
	}
	if (rough && way.kind == S_THROUGH && (sourceFlags & ${SOURCE_FLAG.shadow}u) == 0u) {
		absorbed += before;
		labels |= 1u << 31u;
		return finish();
	}
	if (gathering != G_OFF && (rough || way.kind == S_BACK)) {
		let gathers = rough && gathering == G_CLEAR && (occurrenceFlags(occurrenceOf(h.entry)) & ${OCCURRENCE.gathered}u) != 0u;
		gathering = select(G_OFF, G_GATHERED, gathers);
	} else if (gathering != G_CLEAR) { gathering = G_OFF; }
	if (!filtered) { labels |= 1u << 30u; }
	scaleBy(way.weight);
	absorbed += before * kept;
	residual += before * (back + passed) - power();
	goOn(h, s, way.direction);
	grow();
	if (rough || way.kind == S_BACK) { at.seenSpecular = true; }
	return survives();
}

fn meetGlass(h: Hit, s: SurfacePoint) -> bool {
	gathering = G_OFF;
	let m = entryInfo(h.entry).y;
	let o = occurrenceOf(h.entry);
	if ((sourceFlags & ${SOURCE_FLAG.shadow}u) == 0u) {
		absorbed += power();
		labels |= 1u << 31u;
		return finish();
	}
	var parts = (materialFlags(m) & M_DISPERSIVE) != 0u;
	for (var i = 0u; i < at.top; i++) { parts = parts || (materialFlags(inside[i].y) & M_DISPERSIVE) != 0u; }
	if (parts && lanes > 1u) {
		if (at.top == 0u) {
			at.share /= 8.;
			parted = at;
			partedHit = h;
			partedPoint = s;
			partedInside = inside;
			partedWeights = weights;
			waiting = 1u;
			takeUp(0u);
		} else {
			let before = power();
			weights[0] = weights[(hero - node) / ${STRIDE}u];
			node = hero;
			lanes = 1u;
			residual += before - power();
		}
	}
	let before = power();
	let held = insideAt(o);
	if (!h.front && held < 0) { return giveUp(); }
	let inner = indexOf(m);
	var outer = 1.;
	if (h.front) { if (at.top > 0u) { outer = indexOf(inside[at.top - 1u].y); } }
	else {
		// What is left around it once it is left behind.
		let below = i32(at.top) - select(1, 2, held == i32(at.top) - 1);
		if (below >= 0) { outer = indexOf(inside[below].y); }
	}
	let g = Glass(select(outer / inner, inner / outer, h.front), materialRow(m, 4u).w);
	let wo = -at.direction;
	if (dot(wo, s.shading) <= 0.) { absorbed += before; return finish(); }
	let f = frameOf(s.shading);
	let sample = sampleGlass(g, toLocal(f, wo), drawAt(4u), drawAt(1u), drawAt(2u));
	if (!sample.valid || !(sample.pdf > 0.)) { absorbed += before; return finish(); }
	let wi = normalize(toWorld(f, sample.wi));
	let turn = turning(wo, wi, s.shading, s.normal);
	if ((dot(wi, s.normal) * dot(wo, s.normal) < 0.) != sample.transmitted || turn == 0.) {
		absorbed += before;
		return finish();
	}
	// Light carried forward does not thin out where it slows down.
	let kept = sample.weight * sample.etap * sample.etap;
	if (kept > 1. + 1e-5) { return giveUp(); }
	if (sample.transmitted && h.front) {
		if (at.top >= 8u) { return giveUp(); }
		inside[at.top] = vec2u(o, m);
		at.top += 1u;
	} else if (sample.transmitted) {
		for (var i = u32(held); i + 1u < at.top; i++) { inside[i] = inside[i + 1u]; }
		at.top -= 1u;
	}
	scaleBy(vec3f(kept * turn / abs(sample.wi.z)));
	absorbed += max(0., before - power());
	goOn(h, s, wi);
	fold = !sample.transmitted && insideAt(o) >= 0;
	// Light that stays inside goes on within one event, unless that event is the launch.
	if (!fold || at.launched) { grow(); }
	at.seenSpecular = true;
	return survives();
}

fn meet(h: Hit, s: SurfacePoint) -> bool {
	let flags = entryInfo(h.entry).w;
	if ((flags & F_UNSUPPORTED) != 0u) { return giveUp(); }
	if ((flags & F_SHEET) != 0u) { return meetSheet(h, s); }
	if ((flags & F_DIELECTRIC) != 0u) { return meetGlass(h, s); }
	return meetOpaque(h, s);
}

/** Goes on with one wavelength alone from where they parted. */
fn takeUp(j: u32) {
	at = parted;
	inside = partedInside;
	weights[0] = partedWeights[j] / 8.;
	node = (node % ${STRIDE}u) + ${STRIDE}u * j;
	hero = node;
	lanes = 1u;
	gathering = G_OFF;
	branch = true;
}
/** The next wavelength; when there is no room for all, one of them carries the light of the rest. */
fn nextBranch() -> bool {
	if (waiting == 0u || waiting > 7u) { return false; }
	var j = waiting;
	waiting++;
	if (j == 7u || pathNodes + 2u * (u.bounces - parted.step + 1u) <= u.nodes) { takeUp(j); return true; }
	var total = 0.;
	for (var k = j; k < 8u; k++) { total += partedWeights[k]; }
	at = parted;
	var pick = drawAt(6u) * total;
	let left = 8u - j;
	for (var k = j; k < 8u; k++) {
		pick -= partedWeights[k];
		if (pick < 0.) { j = k; break; }
	}
	waiting = 8u;
	takeUp(j);
	if (partedWeights[j] > 0.) { weights[0] *= total / partedWeights[j]; }
	at.share *= f32(left);
	return true;
}

fn step() -> bool {
	fold = false;
	if (at.step >= u.bounces || pathNodes >= u.nodes) { return cutOff(); }
	let h = nearestHit(at.from_, at.direction);
	queries++;
	if (overflowed) { return giveUp(); }
	let met = h.t < FAR;
	let origin = at.from_.position;
	mark(origin, at.direction, select(1e6, h.t, met));
	if (met && caster == ${NO_CASTER}u && (occurrenceFlags(occurrenceOf(h.entry)) & ${OCCURRENCE.caster}u) != 0u) {
		caster = occurrenceOf(h.entry);
	}
	if (at.top == 0u && meetEmitter(origin, at.direction, h.t)) {
		intercepted += power();
		return finish();
	}
	if (at.top > 0u) {
		if (!met) { return giveUp(); }
		let before = power();
		let m = inside[at.top - 1u].y;
		let way = h.t / materialRow(m, 5u).z;
		for (var j = 0u; j < lanes; j++) {
			let t = shareAt(materialRow(m, 4u).xyz, j);
			weights[j] *= select(select(pow(max(t, 1e-30), way), 0., t <= 0.), 1., t >= 1.);
		}
		absorbed += max(0., before - power());
	}
	if (!met) {
		escaped += power();
		if (at.step == 0u) { state |= ${ROOT_STATE.missed}u; }
		return finish();
	}
	if (queries == 1u && source.kind == ${SOURCE_KIND.point}u) {
		var falloff = 1. / max(select(pow(h.t, source.decay), h.t * h.t, source.decay == 2.), 0.01);
		if (source.range > 0.) {
			let q = h.t / source.range;
			let left = clamp(1. - q * q * q * q, 0., 1.);
			falloff *= left * left;
		}
		let before = power();
		scaleBy(vec3f(h.t * h.t * falloff));
		residual += before - power();
	}
	let s = surfacePoint(h, at.from_, at.direction);
	let info = entryInfo(h.entry);
	if ((info.w & F_DIELECTRIC) != 0u && info.z == at.last && h.front == (insideAt(info.z) >= 0)
		&& h.t <= 64. * positionError(s.position)) {
		coincident++;
		at.from_ = Start(s.position, s.normal, h.entry, h.slot);
		grow();
		return true;
	}
	return meet(h, s);
}

@compute @workgroup_size(64) fn tracePhotons(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= u.count) { return; }
	root = u.first + g.x;
	let ask = asked[root];
	drawA = ask.x;
	drawB = ask.y;
	backsBlock = true;
	let flags = numbers(ask.w);
	sourceFlags = flags.y;
	occurrences = numbers(ask.w + 1u).x;
	caster = ${NO_CASTER}u;
	at = Place(Start(vec3f(0.), vec3f(0.), NONE, 0u), vec3f(0.), 0u, NONE, true, false, 0u, 0u, 0u, 1.);
	pathNodes = 1u;
	// In whole numbers: a rounded one could land beside its wavelength.
	let word = wordOf(4u, 0u);
	hero = (((word >> 16u) * ${WAVELENGTH_NODES}u) + (((word & 0xffffu) * ${WAVELENGTH_NODES}u) >> 16u)) >> 16u;
	node = hero % ${STRIDE}u;
	lanes = 8u;
	for (var j = 0u; j < 8u; j++) { weights[j] = 1.; }
	gathering = select(G_OFF, G_CLEAR, (sourceFlags & ${SOURCE_FLAG.gathers}u) != 0u);
	let start = launchPath(ask.w, ask.z);
	at.from_.position = start.origin;
	at.direction = start.direction;
	scaleBy(start.score);
	launchPower = power();
	if (launchPower > 0.) {
		var goes = step();
		loop {
			if (undecided) { break; }
			if (!goes) {
				if (!nextBranch()) { break; }
				fold = false;
				goes = meet(partedHit, partedPoint);
				continue;
			}
			at.depth++;
			if (fold && at.lane < 64u) { at.lane++; } else { at.step++; at.lane = 0u; }
			goes = step();
		}
	} else { state |= ${ROOT_STATE.missed}u; }
	state |= select(${ROOT_STATE.settled}u, ${ROOT_STATE.undecided}u, undecided);
	let row = ${ROOT_WORDS / 4}u * root;
	roots[row] = bitcast<vec4u>(vec4f(launchPower, diffuse, absorbed, escaped));
	roots[row + 1u] = vec4u(bitcast<vec3u>(vec3f(intercepted, omitted, residual)), state);
	roots[row + 2u] = vec4u(caster, queries, coincident | (kills << 8u) | (depositCount << 16u), labels);
	roots[row + 3u] = vec4u(note, 0u, 0u);
}
`;

export const PHOTON_PROGRAM = [
	BINDINGS_WGSL,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	HASH_WGSL,
	SPECTRUM_WGSL,
	SCATTER_WGSL,
	LAUNCH_WGSL,
	WALK_WGSL,
].join('\n');
