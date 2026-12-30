/**
 * G4 · GPU-resident 64-bit signed integer photon accumulation kernel.
 *
 * Traces the exact same forward walks as `wgsl/photons.ts` (`forward-transport.ts`),
 * resolves `(entry, front, position) -> sortedLeafIdx` directly on the GPU via
 * `receiver-places.ts`, and commits settled roots into GPU-resident signed 64-bit
 * integer buffers (`accumLeaf`, `accumU`, `metaOut`) with zero routine per-batch
 * deposit readbacks. Any root that cannot be settled (`undecided`, `leafIdx == NONE`,
 * or `> MAX_PENDING_DEPS` deposits) leaves zero partial state in the accumulators
 * and appends its root index to `undecidedList` for exact CPU fallback.
 */
import { FOLDED, PLACE } from '../../gpu-view/folding';
import { HASH_WGSL } from '../../gpu-view/wgsl/random';
import { INTERSECT_WGSL } from '../../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../../gpu-view/wgsl/materials';
import { SCATTER_WGSL } from '../../gpu-view/wgsl/scatter';
import { SPECTRUM_WGSL } from '../../gpu-view/wgsl/spectrum';
import { FLAT_WITHIN_M } from '../../g4/curved-charts';
import { NO_CASTER, ROOT_STATE, ROULETTE_POWER } from '../../g4/photon-records';
import { RESIDENT_EVENT_LIMIT } from '../../g4/resident-pages';
import { CHART_ROWS, NON_SEPARABLE_U } from '../receiver-places';
import { airWgsl } from '../../gpu-view/wgsl/air';
import { profileWgsl } from '../../gpu-view/wgsl/profile';
import { LAUNCH_WGSL, SOURCE_KIND } from './launch';
import { LANES_WGSL, STRIDE } from './lanes';
import { NOTE_LEAF_BITS, SCORED_COUNTS_WGSL } from './scored-counts';
import { FOGGED_WGSL, OCCURRENCE, ROULETTE_START, SOURCE_FLAG } from './photons';
import { SHEET_WGSL } from './sheet';

export const RESIDENT_UNIFORM_WORDS = 48;
export const MAX_PENDING_DEPS = 32;
/** Fixed header words in `metaOut` before per-caster stats and `undecidedList`. */
export const META_LEDGER_WORDS = 16; // 8 × 64-bit i64 fixed-point energy fields
export const META_COUNT_WORDS = 10; // queries, coincident, kills, deposits, truncated, labels(legacy), undecided, missed, overflows, lost rows
/** How many roots of a replicate were left to the CPU. */
export const META_UNDECIDED_OFFSET = META_LEDGER_WORDS + 6;
/** Rows that a repair found no place for though they held light. Any means that it missed something. */
export const META_LOST_OFFSET = META_LEDGER_WORDS + 9;
export const META_LABEL_COUNTS_BASE = META_LEDGER_WORDS + META_COUNT_WORDS; // 26
export const META_LABEL_COUNT_WORDS = 32; // 32 signed atomic label-bit counters (exact under sum - old + new)
export const META_CASTER_BASE = META_LABEL_COUNTS_BASE + META_LABEL_COUNT_WORDS; // 58
/** Words per caster in `byCaster` and `byAim`: `[positiveRoots, absTotalLo, absTotalHi, maxAbsF32Bits]`. */
export const META_CASTER_STRIDE = 4;
/**
 * Words of what is kept of every root: which cells of the World its paths crossed, its score, and the
 * casters it met and was aimed at, sixteen bits each; then the receivers that it lit. The brightest root
 * of a caster is found in them again once some were taken away, and a receiver that an edit divides
 * otherwise names the roots that have to find their place in it anew.
 */
export const ROOT_NOTE_WORDS = 8;
/** Receivers that a note names; a root that lit more has `NOTE_MANY_LEAVES` in place of the first. */
export const NOTE_LEAVES = 4;
export const NOTE_NO_LEAF = 0xffffffff;
export const NOTE_MANY_LEAVES = 0xfffffffe;

const RESIDENT_BINDINGS_WGSL = /* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, basis: u32,
	rects: u32, rectCount: u32, bounces: u32, nodes: u32,
	first: u32, count: u32, replicateIdx: u32, leafCount: u32,
	entryIndexRow: u32, leafMapRow: u32, leafMetaRow: u32, dualRow: u32,
	invQuantum: f32, invUQuantum: f32, invLedgerQuantum: f32, signDir: f32,
	noteFrom: vec4f,
	noteScale: vec4f,
	noteCells: vec4u,
	casterCount: u32, maxUndecided: u32, writeNotes: u32, metaStride: u32,
	noteOffset: u32, noteStride: u32,
	/** Where the roots of this part begin in \`asked\`. */
	askedFrom: u32,
	/** Where what is kept of its roots begins; only pilots keep any. */
	slotFrom: u32,
	/** Where the goals' table, list and counts lie behind the meta; no goals, nothing is counted. */
	scoredAt: u32, scoredList: u32, scoredCounts: u32, scoredGoals: u32,
	/** Zero where the roots that notes name are counted from them afterwards. */
	scoredAll: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> world: array<vec4f>;
@group(0) @binding(3) var<storage, read> launch: array<vec4f>;
@group(0) @binding(4) var<storage, read> asked: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> accumLeaf: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> accumU: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> metaOut: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> notesOut: array<vec4u>;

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

const RESIDENT_WALK_WGSL = /* wgsl */ `
const G_OFF = 0u; const G_CLEAR = 1u; const G_GATHERED = 2u; const G_REFLECTED = 3u;
const MAX_DEPS = ${MAX_PENDING_DEPS}u;
const RES_BANDS = array<f32, 11>(430., 480., 487.5, 495., 502.5, 510., 570., 577.5, 585., 592.5, 600.);

struct Place {
	from_: Start, direction: vec3f, top: u32, last: u32, launched: bool, seenSpecular: bool,
	step: u32, lane: u32, depth: u32, share: f32,
	pwStage: u32, pwSheet: u32, pwSolid: u32,
}
struct PendingDep {
	leafIdx: u32,
	node: u32,
	lanes: u32,
	charted: u32,
	/** Where on its chart it landed. */
	chart: vec2f,
	toward: vec3f,
	w0: vec4f,
	w1: vec4f,
}

var<private> at: Place;
var<private> parted: Place;
var<private> partedHit: Hit;
var<private> partedPoint: SurfacePoint;
var<private> partedWeights: array<f32, 8>;
var<private> waiting: u32;
var<private> inside: array<vec2u, 8>;
var<private> partedInside: array<vec2u, 8>;
var<private> pending: array<PendingDep, MAX_DEPS>;
var<private> pendingCount: u32;

var<private> gathering: u32;
var<private> occurrences: u32;
var<private> ownedWordCount: u32;
var<private> ownedWordsRow: u32;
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
/** Where on its chart the last receiver was found that \`resolveLeaf\` found. */
var<private> placed: vec2f;
var<private> aimedCaster: u32;
/** General roots have none, and the boxes begin at one. */
var<private> aimedBox: u32;
var<private> overflowed64: bool;

fn drawAt(slot: u32) -> f32 { return unit(wordOf(8u + 8u * at.step + slot, at.lane)); }
var<private> spares: u32;
fn spareDraw() -> f32 {
	let k = spares;
	spares++;
	return unit(wordOf(8u + 8u * at.step + 7u, select(1000000u + at.lane * 1024u + k, k, at.lane == 0u)));
}

fn occurrenceOf(entry: u32) -> u32 { return entryInfo(entry).z; }
fn occurrenceFlags(o: u32) -> u32 { return bitcast<vec4u>(launch[occurrences + (o >> 2u)])[o & 3u]; }
fn hasOwnedSheet(sheetOcc: u32) -> bool {
	for (var i = 0u; i < ownedWordCount; i++) {
		let pairWord = i * 2u;
		let s = bitcast<vec4u>(launch[ownedWordsRow + (pairWord >> 2u)])[pairWord & 3u];
		if (s == sheetOcc) { return true; }
	}
	return false;
}
fn hasOwnedPair(sheetOcc: u32, solidOcc: u32) -> bool {
	for (var i = 0u; i < ownedWordCount; i++) {
		let pairWord = i * 2u;
		let row = bitcast<vec4u>(launch[ownedWordsRow + (pairWord >> 2u)]);
		let off = pairWord & 3u;
		if (row[off] == sheetOcc && row[off + 1u] == solidOcc) { return true; }
	}
	return false;
}
fn insideAt(o: u32) -> i32 {
	for (var i = i32(at.top) - 1; i >= 0; i--) { if (inside[i].x == o) { return i; } }
	return -1;
}
fn indexOf(m: u32) -> f32 {
	let r = materialRow(m, 5u);
	let um = (380.25 + 0.5 * f32(hero)) / 1000.;
	return r.x + r.y / (um * um);
}

fn grow() { pathNodes++; branch = false; at.launched = false; }
fn finish() -> bool { if (branch) { grow(); } return false; }
fn giveUp() -> bool { undecided = true; return false; }
fn cutOff() -> bool { omitted += power(); state |= ${ROOT_STATE.truncated}u; return finish(); }
fn goOn(h: Hit, s: SurfacePoint, d: vec3f) {
	at.from_ = Start(s.position, s.normal, h.entry, h.slot);
	at.direction = d;
	at.last = occurrenceOf(h.entry);
}

/** Rounding has random words of its own: launch and every step draw from dimensions far below. */
const ROUNDING = 0x40000000u;
/** The number that rounds value \`k\` of an event, from the event's word. */
fn dither(word: u32, k: u32) -> f32 { return unit(hashed(word ^ (0x9e3779b9u * (k + 1u)))); }
/**
 * A value in quanta as two limbs, rounded up as often as its remainder says. The remainder of a float
 * is exact, so nothing is added before it is cut: \`floor(x + d)\` rounds the sum first, and is a
 * quarter too high at 2^22.
 */
fn toSigned64(val: f32, invQ: f32, randU: f32) -> vec2u {
	let scaled = val * invQ;
	if (!(abs(scaled) <= ${RESIDENT_EVENT_LIMIT}.)) {
		overflowed64 = true;
		return vec2u(0u, 0u);
	}
	let whole = floor(scaled);
	let up = select(0u, 1u, randU < scaled - whole);
	// A float has 24 bits, so both halves of its size are exact; those of a negative need not be.
	let size = abs(whole);
	let high = floor(size / 4294967296.);
	var q = vec2u(u32(size - high * 4294967296.), u32(high));
	if (whole < 0.) { q = vec2u(~q.x + 1u, ~q.y + select(0u, 1u, q.x == 0u)); }
	let lo = q.x + up;
	return vec2u(lo, q.y + select(0u, 1u, lo < q.x));
}
/** The limbs, or their negative where the root is taken away. */
fn signed64(limbs: vec2u) -> vec2u {
	if (u.signDir >= 0.) { return limbs; }
	let lo = ~limbs.x + 1u;
	return vec2u(lo, ~limbs.y + select(0u, 1u, lo == 0u));
}
fn addI64Leaf(idx: u32, val: f32, invQ: f32, randU: f32) {
	let limbs = signed64(toSigned64(val, invQ, randU));
	if (limbs.x == 0u && limbs.y == 0u) { return; }
	let oldLo = atomicAdd(&accumLeaf[idx], limbs.x);
	let carry = select(0u, 1u, oldLo + limbs.x < oldLo);
	atomicAdd(&accumLeaf[idx + 1u], limbs.y + carry);
}
fn addI64U(idx: u32, val: f32, invQ: f32, randU: f32) {
	let limbs = signed64(toSigned64(val, invQ, randU));
	if (limbs.x == 0u && limbs.y == 0u) { return; }
	let oldLo = atomicAdd(&accumU[idx], limbs.x);
	let carry = select(0u, 1u, oldLo + limbs.x < oldLo);
	atomicAdd(&accumU[idx + 1u], limbs.y + carry);
}
fn addI64Meta(idx: u32, val: f32, invQ: f32) {
	let limbs = signed64(toSigned64(val, invQ, 0.5));
	if (limbs.x == 0u && limbs.y == 0u) { return; }
	let oldLo = atomicAdd(&metaOut[idx], limbs.x);
	let carry = select(0u, 1u, oldLo + limbs.x < oldLo);
	atomicAdd(&metaOut[idx + 1u], limbs.y + carry);
}
fn addSignedU32Meta(idx: u32, val: u32) {
	if (val == 0u) { return; }
	let delta = select(0u - val, val, u.signDir >= 0.);
	atomicAdd(&metaOut[idx], delta);
}
fn addCasterStat(baseIdx: u32, rootScore: f32, invQ: f32) {
	addSignedU32Meta(baseIdx, 1u);
	addI64Meta(baseIdx + 1u, rootScore, invQ);
	// A root that is taken away may have been the brightest: recastMaxima finds who is now.
	if (u.signDir >= 0.) { atomicMax(&metaOut[baseIdx + 3u], bitcast<u32>(rootScore)); }
}

/** 2D point-triangle distance squared (zero inside triangle), matching gpu-view/wgsl/caustic.ts. */
fn away2(p: vec2f, a: vec2f, b: vec2f) -> f32 {
	let d = b - a;
	let dd = dot(d, d);
	if (!(dd > 0.)) { let r = p - a; return dot(r, r); }
	let r = p - a - d * clamp(dot(p - a, d) / dd, 0., 1.);
	return dot(r, r);
}
fn turn2(a: vec2f, b: vec2f) -> f32 { return a.x * b.y - a.y * b.x; }
fn awayFlat(at_: vec2f, a: vec2f, b: vec2f, c: vec2f) -> f32 {
	let s = vec3f(turn2(b - a, at_ - a), turn2(c - b, at_ - b), turn2(a - c, at_ - c));
	if (all(s >= vec3f(0.)) || all(s <= vec3f(0.))) { return 0.; }
	return min(away2(at_, a, b), min(away2(at_, b, c), away2(at_, c, a)));
}
fn leafInPlace(placeRow: u32, x: vec3f) -> u32 {
	let r0 = launch[placeRow];
	let r1 = launch[placeRow + 1u];
	let r2 = numbers(placeRow + 2u);
	if (r2.x == NONE) { return NONE; }
	let at_ = vec2f(dot(x, r0.xyz) + r0.w, dot(x, r1.xyz) + r1.w);
	if (r2.z != NONE) {
		let i = u32(clamp(at_.x, 0., f32(r2.y) - 0.5));
		let j = u32(clamp(at_.y, 0., f32(r2.z) - 0.5));
		let slot = r2.x + j * r2.y + i;
		return numbers(u.leafMapRow + (slot >> 2u))[slot & 3u];
	}
	let grid = launch[r2.x];
	let b = vec2u(clamp((at_ - grid.xy) * grid.zw, vec2f(0.), vec2f(f32(r2.y), f32(r2.w)) - 0.5));
	let k = b.y * r2.y + b.x;
	let pair = numbers(r2.x + 1u + (k >> 1u));
	let bucket = select(pair.xy, pair.zw, (k & 1u) == 1u);
	if (bucket.x == 0u) { return bucket.y; }
	var least = 1e-6;
	var leaf = NONE;
	for (var t = 0u; t < bucket.x; t++) {
		let ab = launch[bucket.y + 2u * t];
		let c = numbers(bucket.y + 2u * t + 1u);
		let c2 = bitcast<vec2f>(c.xy);
		let d = awayFlat(at_, ab.xy, ab.zw, c2);
		if (d == 0.) { return c.z; }
		if (d < least) { least = d; leaf = c.z; }
	}
	return leaf;
}
const AMBIGUOUS = 0xfffffffeu;

/** The point of a triangle nearest to another (\`curved-charts.ts\`). */
fn nearestOn(a: vec3f, b: vec3f, c: vec3f, x: vec3f) -> vec3f {
	let ab = b - a; let ac = c - a; let ap = x - a;
	let bb = dot(ab, ab); let bc = dot(ab, ac); let cc = dot(ac, ac);
	let pb = dot(ap, ab); let pc = dot(ap, ac);
	let whole = bb * cc - bc * bc;
	let s = vec2f(cc * pb - bc * pc, bb * pc - bc * pb) / whole;
	if (all(s >= vec2f(0.)) && s.x + s.y <= 1.) { return a + s.x * ab + s.y * ac; }
	let e = clamp((pc - pb + bb - bc) / (bb - 2. * bc + cc), 0., 1.);
	let q0 = a + clamp(pb / bb, 0., 1.) * ab;
	let q1 = a + clamp(pc / cc, 0., 1.) * ac;
	let q2 = a + (1. - e) * ab + e * ac;
	let d = vec3f(dot(q0 - x, q0 - x), dot(q1 - x, q1 - x), dot(q2 - x, q2 - x));
	if (d.x <= d.y && d.x <= d.z) { return q0; }
	return select(q2, q1, d.y <= d.z);
}
/** The leaf of a hit on a curved surface: that of the patch whose own face is nearest. */
fn leafOnCurved(firstChart: u32, chartCount: u32, x: vec3f) -> u32 {
	var least = FAR;
	var place = NONE;
	var chart = NONE;
	var at_ = x;
	for (var ci = 0u; ci < chartCount; ci++) {
		let cRow = firstChart + ${CHART_ROWS}u * ci;
		let cMeta = numbers(cRow + 4u);
		let bulge = launch[cMeta.x + 1u].z;
		if (bulge == 0.) { continue; }
		let reach = bulge + ${FLAT_WITHIN_M};
		let r2 = launch[cRow + 2u];
		if (abs(dot(x, r2.xyz) + r2.w) > 2. * reach) { continue; }
		for (var t = 0u; t < cMeta.y; t++) {
			let row = cMeta.x + 2u * cMeta.y + 3u * t;
			let a = launch[row].xyz; let b = launch[row + 1u].xyz; let c = launch[row + 2u].xyz;
			let q = nearestOn(a, b, c, x);
			let d = dot(q - x, q - x);
			if (d < reach * reach && d < least) {
				least = d;
				place = cMeta.z;
				chart = cRow;
				let way = (a + b + c) / 3. - q;
				at_ = q + way * min(1., 1e-6 / max(1e-12, length(way)));
			}
		}
	}
	if (place == NONE) { return NONE; }
	let r0 = launch[chart];
	let r1 = launch[chart + 1u];
	placed = vec2f(dot(at_, r0.xyz) + r0.w, dot(at_, r1.xyz) + r1.w);
	return leafInPlace(place, at_);
}

/** Resolve (entry, front, position) -> canonical sortedLeafIdx, NONE when cleanly excluded, or AMBIGUOUS when near a chart boundary. */
fn resolveLeaf(entry: u32, front: bool, x: vec3f) -> u32 {
	let side = select(1u, 0u, front);
	let slot = 2u * entry + side;
	let idxRow = numbers(u.entryIndexRow + (slot >> 1u));
	let firstChart = select(idxRow.x, idxRow.z, (slot & 1u) == 1u);
	let chartCount = select(idxRow.y, idxRow.w, (slot & 1u) == 1u);
	if (chartCount == 0u) { return NONE; }
	var nearChart = false;
	var curved = false;
	// Pass 1: exact inside (near = 0), underDielectric charts are sorted first!
	for (var passIdx = 0u; passIdx < 2u; passIdx++) {
		let near = select(0., 1e-6, passIdx == 1u);
		for (var ci = 0u; ci < chartCount; ci++) {
			let cRow = firstChart + ${CHART_ROWS}u * ci;
			let r0 = launch[cRow];
			let r1 = launch[cRow + 1u];
			let r2 = launch[cRow + 2u];
			if (launch[numbers(cRow + 4u).x + 1u].z > 0.) { curved = true; continue; }
			if (abs(dot(x, r2.xyz) + r2.w) > 0.0005) { continue; }
			let box = launch[cRow + 3u];
			let at_ = vec2f(dot(x, r0.xyz) + r0.w, dot(x, r1.xyz) + r1.w);
			if (any(at_ < box.xy - 0.001) || any(at_ > box.zw + 0.001)) { continue; }
			nearChart = true;
			let cMeta = numbers(cRow + 4u);
			let triRow = cMeta.x;
			let triCount = cMeta.y;
			var hit = false;
			for (var t = 0u; t < triCount; t++) {
				let ab = launch[triRow + 2u * t];
				let c = launch[triRow + 2u * t + 1u];
				if (awayFlat(at_, ab.xy, ab.zw, c.xy) <= near) { hit = true; break; }
			}
			if (hit) {
				let leaf = leafInPlace(cMeta.z, x);
				if (leaf != NONE) { placed = at_; return leaf; }
			}
		}
	}
	if (curved) {
		let leaf = leafOnCurved(firstChart, chartCount, x);
		if (leaf != NONE) { return leaf; }
	}
	return select(NONE, AMBIGUOUS, nearChart);
}

fn bandOfNode(nodeIdx: u32) -> u32 {
	let nm = 380.25 + 0.5 * f32(nodeIdx);
	var b = 0u;
	while (b < 11u && nm >= RES_BANDS[b]) { b++; }
	return b;
}
fn sampleIncTable(tableRow: u32, cosTheta: f32) -> f32 {
	let t = clamp(cosTheta, 0., 1.) * 63.;
	let i0 = min(62u, u32(t));
	let f = t - f32(i0);
	let a = launch[tableRow + (i0 >> 2u)][i0 & 3u];
	let i1 = i0 + 1u;
	let b = launch[tableRow + (i1 >> 2u)][i1 & 3u];
	return a + f * (b - a);
}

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

/** How far off the nearest area light is, or less than nothing. */
fn meetEmitter(o: vec3f, d: vec3f, most: f32) -> f32 {
	var nearest = -1.;
	for (var i = 0u; i < u.rectCount; i++) {
		let row = u.rects + 3u * i;
		let e1 = launch[row + 1u].xyz;
		let e2 = launch[row + 2u].xyz;
		let n = normalize(cross(e1, e2));
		let c = dot(n, d);
		if (!(c < 0.)) { continue; }
		let t = dot(n, launch[row].xyz - o) / c;
		if (!(t > 0.) || !(t < min(most, 1e4))) { continue; }
		let p = o + t * d - launch[row].xyz;
		if (abs(dot(p, e1)) <= dot(e1, e1) && abs(dot(p, e2)) <= dot(e2, e2)) {
			if (nearest < 0. || t < nearest) { nearest = t; }
		}
	}
	return nearest;
}

fn survives() -> bool {
	if (at.depth + 1u < ${ROULETTE_START}u) { return true; }
	let now = power();
	let q = clamp(now / max(1e-12, ${ROULETTE_POWER} * launchPower * at.share), 0.05, 0.95);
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
	// Resolve receiver leaf directly on GPU; cleanly excluded hits return NONE, ambiguous boundary hits mark undecided.
	let leafIdx = resolveLeaf(h.entry, h.front, s.position);
	if (leafIdx == NONE) { return; }
	if (leafIdx == AMBIGUOUS || pendingCount >= MAX_DEPS) {
		undecided = true;
		return;
	}
	let norm = 400. / f32(lanes);
	var w: array<f32, 8>;
	for (var j = 0u; j < 8u; j++) { w[j] = select(0., norm * weights[j], j < lanes); }
	let lMeta1 = numbers(u.leafMetaRow + 2u * leafIdx + 1u);
	pending[pendingCount] = PendingDep(
		leafIdx,
		node,
		lanes,
		lMeta1.y,
		placed,
		toward,
		vec4f(w[0], w[1], w[2], w[3]),
		vec4f(w[4], w[5], w[6], w[7]),
	);
	pendingCount++;
	depositCount++;
}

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
	if (!h.receives) { absorbed += arrived; return finish(); }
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
	let ownedByPlanar = at.pwStage == 2u || at.pwStage == 3u || at.pwStage == 5u;
	let deposits_ = at.seenSpecular && !crossed && gathering != G_REFLECTED && !ownedByPlanar;
	gathering = G_OFF;
	at.pwStage = 4u;
	let side = select(-s.normal, s.normal, h.front);
	if (deposits_) {
		if (!(dot(side, wo) > 0.)) { return giveUp(); }
		deposit(h, s, wo);
		if (undecided) { return false; }
	}
	diffuse += arrived * albedo.x;
	absorbed += arrived * max(0., 1. - total);
	let mirrored = arrived * albedo.y;
	let l = lobesOf(m, local, true);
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

fn meetSheet(h: Hit, s: SurfacePoint) -> bool {
	let m = entryInfo(h.entry).y;
	let d = at.direction;
	let before = power();
	let cosine = min(1., abs(dot(d, s.normal)));
	let filtered = (materialFlags(m) & M_FILTERED) != 0u;
	let back = sheetReturn(m, cosine);
	let through = sheetTransmission(m, cosine);
	let passed = max(0., dot(through, spreadOf()));
	if (!(back + passed <= 1. + 1e-5)) { return giveUp(); }
	let kept = max(0., 1. - back - passed);
	let rough = sheetRoughness(m) > 0.;
	spares = 0u;
	let way = crossSheet(m, s.normal, d, drawAt(4u), back, through);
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
	if (at.pwStage == 0u) {
		let sheetOcc = occurrenceOf(h.entry);
		if (way.kind == S_THROUGH && sheetRoughness(m) <= 0.045 && hasOwnedSheet(sheetOcc)) {
			at.pwStage = 1u;
			at.pwSheet = sheetOcc;
		} else {
			at.pwStage = 4u;
		}
	} else {
		at.pwStage = 4u;
	}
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
	if (at.pwStage == 0u) {
		if (h.front && hasOwnedPair(NONE, o)) {
			if (sample.transmitted) { at.pwStage = 2u; at.pwSolid = o; }
			else if (isSmooth(g)) { at.pwStage = 3u; at.pwSolid = o; }
			else { at.pwStage = 4u; }
		} else { at.pwStage = 4u; }
	} else if (at.pwStage == 1u) {
		if (h.front && hasOwnedPair(at.pwSheet, o)) {
			if (sample.transmitted) { at.pwStage = 2u; at.pwSolid = o; }
			else if (isSmooth(g)) { at.pwStage = 3u; at.pwSolid = o; }
			else { at.pwStage = 4u; }
		} else { at.pwStage = 4u; }
	} else if (at.pwStage == 2u) {
		if (sample.transmitted && !h.front && at.pwSolid == o) { at.pwStage = 3u; }
		else if (!sample.transmitted && isSmooth(g) && at.pwSolid == o && insideAt(o) >= 0) { at.pwStage = 5u; }
		else { at.pwStage = 4u; }
	} else if (at.pwStage == 5u) {
		if (sample.transmitted && !h.front && at.pwSolid == o) { at.pwStage = 3u; }
		else { at.pwStage = 4u; }
	} else {
		at.pwStage = 4u;
	}
	fold = !sample.transmitted && insideAt(o) >= 0;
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
	if (at.top == 0u) {
		let lamp = meetEmitter(origin, at.direction, h.t);
		crossFog(origin, at.direction, select(h.t, lamp, lamp >= 0.));
		if (lamp >= 0.) {
			intercepted += power();
			return finish();
		}
	} else {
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
	if (at.step == 0u && at.lane == 0u && (sourceFlags & ${SOURCE_FLAG.cloud}u) != 0u) {
		crossCloud(origin + h.t * at.direction, -at.direction);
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

/** Walks one root to its end. What it lit waits in \`pending\`, unless it is \`undecided\`. */
fn walkRoot(own: u32) {
	root = own;
	let ask = asked[u.askedFrom + root];
	drawA = ask.x;
	drawB = ask.y;
	backsBlock = true;
	let flags = numbers(ask.w);
	sourceFlags = flags.y;
	let row1 = numbers(ask.w + 1u);
	occurrences = row1.x;
	ownedWordCount = row1.y;
	ownedWordsRow = row1.z;
	let aimedCastersRow = row1.w;
	aimedBox = ask.z;
	aimedCaster = select(
		${NO_CASTER}u,
		numbers(aimedCastersRow + ((ask.z - 1u) >> 2u))[(ask.z - 1u) & 3u],
		ask.z > 0u && aimedCastersRow > 0u,
	);
	caster = ${NO_CASTER}u;
	pendingCount = 0u;
	undecided = false;
	overflowed64 = false;
	waiting = 0u;
	queries = 0u;
	coincident = 0u;
	kills = 0u;
	depositCount = 0u;
	labels = 0u;
	state = 0u;
	note = vec2u(0u, 0u);
	launchPower = 0.;
	diffuse = 0.;
	absorbed = 0.;
	escaped = 0.;
	intercepted = 0.;
	omitted = 0.;
	residual = 0.;

	let initPwStage = select(4u, 0u, ownedWordCount > 0u && (sourceFlags & ${SOURCE_FLAG.shadow}u) != 0u);
	at = Place(Start(vec3f(0.), vec3f(0.), NONE, 0u), vec3f(0.), 0u, NONE, true, false, 0u, 0u, 0u, 1., initPwStage, NONE, NONE);
	pathNodes = 1u;
	setOut(wordOf(4u, 0u));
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
}

/** The light of a deposit as the display has it. */
fn shownOf(dep: PendingDep) -> vec3f {
	var rgb = vec3f(0.);
	for (var j = 0u; j < dep.lanes; j++) {
		let w = select(dep.w1[j & 3u], dep.w0[j & 3u], j < 4u);
		rgb += w * launch[u.dualRow + dep.node + ${STRIDE}u * j].xyz;
	}
	return rgb;
}

@compute @workgroup_size(64) fn tracePhotonsResident(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	walkRoot(u.first + g.x);

	// Check if any deposit lands on a non-separable U-receiver leaf before committing anything!
	if (!undecided) {
		for (var di = 0u; di < pendingCount; di++) {
			let lMeta1 = numbers(u.leafMetaRow + 2u * pending[di].leafIdx + 1u);
			if (lMeta1.x == ${NON_SEPARABLE_U}u) {
				undecided = true;
				break;
			}
		}
	}

	let mBase = u.replicateIdx * u.metaStride;
	if (undecided) {
		// It left nothing, so there is nothing to take away.
		if (u.signDir < 0.) { return; }
		if (u.noteStride > 0u) {
			notesOut[2u * (u.noteOffset + root)] = vec4u(0xffffffffu, 0xffffffffu, 0u, 0xffffffffu);
			notesOut[2u * (u.noteOffset + root) + 1u] = vec4u(${NOTE_NO_LEAF}u);
		}
		let idx = atomicAdd(&metaOut[mBase + ${META_LEDGER_WORDS + 6}u], 1u);
		if (idx < u.maxUndecided) {
			atomicStore(&metaOut[mBase + ${META_CASTER_BASE}u + ${2 * META_CASTER_STRIDE}u * u.casterCount + idx], (u.writeNotes << 16u) | (root & 0xffffu));
		}
		return;
	}

	// All light of the root together is within the bound, so no cell can be filled beyond 64 bits.
	var most = 0.;
	for (var di = 0u; di < pendingCount; di++) {
		let dep = pending[di];
		for (var j = 0u; j < dep.lanes; j++) {
			let to = abs(launch[u.dualRow + dep.node + ${STRIDE}u * j].xyz);
			let w = select(dep.w1[j & 3u], dep.w0[j & 3u], j < 4u);
			most += abs(w) * max(1., max(to.x, max(to.y, to.z)));
		}
	}
	if (!(most * u.invQuantum <= ${RESIDENT_EVENT_LIMIT}.)) { overflowed64 = true; }

	// Settled root: commit all buffered deposits atomically into resident signed 64-bit integer buffers!
	let sign = u.signDir;
	var sensorPower = 0.;
	var rootScore = 0.;
	var distinct = 0u;
	let repBase = u.replicateIdx * u.leafCount * 3u * 2u;
	for (var di = 0u; di < pendingCount; di++) {
		let dep = pending[di];
		let word = wordOf(ROUNDING, di);
		var depWeights: array<f32, 8>;
		depWeights[0] = dep.w0.x; depWeights[1] = dep.w0.y; depWeights[2] = dep.w0.z; depWeights[3] = dep.w0.w;
		depWeights[4] = dep.w1.x; depWeights[5] = dep.w1.y; depWeights[6] = dep.w1.z; depWeights[7] = dep.w1.w;
		var rgb = vec3f(0.);
		var depPower = 0.;
		for (var j = 0u; j < dep.lanes; j++) {
			let wj = depWeights[j];
			depPower += wj;
			let nj = dep.node + ${STRIDE}u * j;
			rgb += wj * launch[u.dualRow + nj].xyz;
		}
		sensorPower += depPower;
		var k = 0u;
		while (k < distinct && litLeaf[k] != dep.leafIdx) { k++; }
		if (k == distinct) {
			litLeaf[k] = dep.leafIdx;
			litMask[k] = 0u;
			distinct++;
		}
		litMask[k] |= select(0u, 1u, rgb.x != 0.) | select(0u, 2u, rgb.y != 0.) | select(0u, 4u, rgb.z != 0.);
		if (dep.charted != 0u) {
			rootScore += abs(rgb.x) + abs(rgb.y) + abs(rgb.z);
		}
		let leafBase = repBase + dep.leafIdx * 6u;
		// Rounded before the sign: a path that is taken away leaves nothing behind.
		addI64Leaf(leafBase, rgb.x, u.invQuantum, dither(word, 0u));
		addI64Leaf(leafBase + 2u, rgb.y, u.invQuantum, dither(word, 1u));
		addI64Leaf(leafBase + 4u, rgb.z, u.invQuantum, dither(word, 2u));

		// Separable U-moments + 12 spectral bands for glossy receivers (exact signed 64-bit i64!)
		let lMeta0 = launch[u.leafMetaRow + 2u * dep.leafIdx];
		let lMeta1 = numbers(u.leafMetaRow + 2u * dep.leafIdx + 1u);
		let matRow = lMeta1.x;
		if (matRow != NONE && depPower > 0.) {
			let cosIn = dot(dep.toward, lMeta0.xyz);
			if (cosIn > 1e-12) {
				let matInfo = numbers(matRow);
				let termRow = matInfo.x;
				let incRow = matInfo.y;
				let isLambert = matInfo.z != 0u;
				let into = select(sampleIncTable(incRow, cosIn) / PI, 1., isLambert);
				let uBase = dep.leafIdx * 80u; // 40 × 2 u32 (64-bit i64 per scalar)
				var uMom = vec3f(0.);
				for (var j = 0u; j < dep.lanes; j++) {
					let nj = dep.node + ${STRIDE}u * j;
					let term = (depWeights[j] * into) * launch[termRow + nj].xyz;
					uMom += term;
					let b3 = 3u * bandOfNode(nj);
					let k = 7u + 3u * j;
					addI64U(uBase + (4u + b3) * 2u, term.x, u.invUQuantum, dither(word, k));
					addI64U(uBase + (5u + b3) * 2u, term.y, u.invUQuantum, dither(word, k + 1u));
					addI64U(uBase + (6u + b3) * 2u, term.z, u.invUQuantum, dither(word, k + 2u));
				}
				addI64U(uBase, uMom.x, u.invUQuantum, dither(word, 3u));
				addI64U(uBase + 2u, uMom.y, u.invUQuantum, dither(word, 4u));
				addI64U(uBase + 4u, uMom.z, u.invUQuantum, dither(word, 5u));
				addI64U(uBase + 6u, depPower, u.invQuantum, dither(word, 6u));
			}
		}
	}

	// Energy ledger + counts (exact fixed-point i64 + signed u32 atomics, exact under sum - old + new)
	addI64Meta(mBase + 0u, launchPower, u.invLedgerQuantum);
	addI64Meta(mBase + 2u, diffuse, u.invLedgerQuantum);
	addI64Meta(mBase + 4u, absorbed, u.invLedgerQuantum);
	addI64Meta(mBase + 6u, escaped, u.invLedgerQuantum);
	addI64Meta(mBase + 8u, intercepted, u.invLedgerQuantum);
	addI64Meta(mBase + 10u, omitted, u.invLedgerQuantum);
	addI64Meta(mBase + 12u, residual, u.invLedgerQuantum);
	addI64Meta(mBase + 14u, sensorPower, u.invLedgerQuantum);
	addSignedU32Meta(mBase + ${META_LEDGER_WORDS}u, queries);
	addSignedU32Meta(mBase + ${META_LEDGER_WORDS + 1}u, coincident);
	addSignedU32Meta(mBase + ${META_LEDGER_WORDS + 2}u, kills);
	addSignedU32Meta(mBase + ${META_LEDGER_WORDS + 3}u, depositCount);
	if ((state & ${ROOT_STATE.truncated}u) != 0u) { addSignedU32Meta(mBase + ${META_LEDGER_WORDS + 4}u, 1u); }
	var lbits = labels;
	while (lbits != 0u) {
		let bit = countTrailingZeros(lbits);
		addSignedU32Meta(mBase + ${META_LABEL_COUNTS_BASE}u + bit, 1u);
		lbits &= lbits - 1u;
	}
	if ((state & ${ROOT_STATE.missed}u) != 0u) { addSignedU32Meta(mBase + ${META_LEDGER_WORDS + 7}u, 1u); }
	if (u.noteStride > 0u && u.signDir > 0.) {
		let met = select(0xffffu, caster, caster < u.casterCount);
		let aimed = select(0xffffu, aimedCaster, aimedCaster < u.casterCount);
		var lit = vec4u(${NOTE_NO_LEAF}u);
		if (distinct <= ${NOTE_LEAVES}u) {
			for (var k = 0u; k < distinct; k++) { lit[k] = litLeaf[k] | (litMask[k] << ${NOTE_LEAF_BITS}u); }
		} else {
			lit.x = ${NOTE_MANY_LEAVES}u;
		}
		notesOut[2u * (u.noteOffset + root)] = vec4u(note, bitcast<u32>(rootScore), met | (aimed << 16u));
		notesOut[2u * (u.noteOffset + root) + 1u] = lit;
	}
	// A root that notes can name is counted from them, where not every root is counted here.
	if (u.scoredGoals > 0u && u.signDir > 0. && (u.scoredAll != 0u || distinct > ${NOTE_LEAVES}u)) {
		countScoredRoot(distinct);
	}
	if (rootScore > 0.) {
		if (caster != ${NO_CASTER}u && caster < u.casterCount) {
			addCasterStat(mBase + ${META_CASTER_BASE}u + ${META_CASTER_STRIDE}u * caster, rootScore, u.invLedgerQuantum);
		}
		if (aimedCaster != ${NO_CASTER}u && aimedCaster < u.casterCount) {
			addCasterStat(
				mBase + ${META_CASTER_BASE}u + ${META_CASTER_STRIDE}u * u.casterCount + ${META_CASTER_STRIDE}u * aimedCaster,
				rootScore,
				u.invLedgerQuantum,
			);
		}
	}
	if (overflowed64) {
		atomicAdd(&metaOut[mBase + ${META_LEDGER_WORDS + 8}u], 1u);
	}
}
`;

export const RESIDENT_PHOTON_PROGRAM = [
	RESIDENT_BINDINGS_WGSL,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	HASH_WGSL,
	SPECTRUM_WGSL,
	SCATTER_WGSL,
	LANES_WGSL,
	SHEET_WGSL,
	profileWgsl('launch'),
	LAUNCH_WGSL,
	airWgsl('launch', 'u.rects + 3u * u.rectCount'),
	RESIDENT_WALK_WGSL,
	SCORED_COUNTS_WGSL,
	FOGGED_WGSL,
].join('\n');
