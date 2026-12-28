/**
 * G4 C1e · the D1 operator from rays that stay on the device: directed weights in whole steps, pairs
 * that either side saw, and the symmetric scaling that lets every patch give just what it saw
 * (`diffuse/balance.ts`). Sums of steps are integers and pairs are sorted by their patches, so
 * neither depends on which ray came first.
 */
import { FOLDED, FOLDED_GROUP, GROUP_PLACE, PLACE } from '../../gpu-view/folding';
import { WEIGHT_STEP } from '../../diffuse/exchange';
import { LOCAL_FLOOR } from '../../diffuse/solve';
import { CHUNK_RAYS, LEFT_IN_AIR, POINT, RAY, rayWays } from './resident-display';

/** Elements that one workgroup scans, counts or moves. */
export const BLOCK = 256;
const DIGITS = 16;
export const OPERATOR_UNIFORMS = [
	'count',
	'patches',
	'shift',
	'bits',
	'room',
	'airs',
	'air',
	'from',
	'to',
	'spare0',
	'spare1',
	'spare2',
] as const;

/** What operations round: a shading language may go to either neighbour, so by up to 2^-23 each. */
export const ULP = 1.2e-7;
/** Colours of a part that are frozen, as bits, and those that are as they were in the assembly before. */
const KEPT = 8;

/** Whole steps of three colours, which may be more than a word holds: ten higher bits of each in one. */
const COUNTS = /* wgsl */ `
struct Wide { low: vec3u, high: vec3u }
fn add(a: ptr<function, Wide>, b: Wide) {
	let low = (*a).low + b.low;
	(*a).high += b.high + vec3u(low < b.low);
	(*a).low = low;
}
fn packed(a: Wide) -> vec4u { return vec4u(a.low, a.high.x | (a.high.y << 10u) | (a.high.z << 20u)); }
fn wide(a: vec4u) -> Wide { return Wide(a.xyz, vec3u(a.w & 1023u, (a.w >> 10u) & 1023u, a.w >> 20u)); }
/** Off by four roundings at most, that of \`by\` with them. */
fn area(a: Wide, by: f32) -> vec3f { return (vec3f(a.high) * 4294967296. + vec3f(a.low)) * by; }
`;

/**
 * Numbers in two halves of 32 bits, three at a time. \`one\` is a one that the compiler does not know,
 * which keeps it from simplifying the error terms away. \`FINE\` bounds what an operation is off.
 */
export const FINE = 1e-13;
export const PAIRS = /* wgsl */ `
struct Fine { h: vec3f, l: vec3f }
fn quick(a: vec3f, b: vec3f, one: vec3f) -> Fine {
	let s = fma(a, one, b);
	return Fine(s, fma(b, one, -(fma(s, one, -a))));
}
fn twoSum(a: vec3f, b: vec3f, one: vec3f) -> Fine {
	let s = fma(a, one, b);
	let bb = fma(s, one, -a);
	let aa = fma(s, one, -bb);
	return Fine(s, fma(a, one, -aa) + fma(b, one, -bb));
}
fn plus(a: Fine, b: Fine, one: vec3f) -> Fine {
	let s = twoSum(a.h, b.h, one);
	let t = twoSum(a.l, b.l, one);
	let c = quick(s.h, fma(s.l, one, t.h), one);
	return quick(c.h, fma(c.l, one, t.l), one);
}
fn times(a: Fine, b: Fine, one: vec3f) -> Fine {
	let p = a.h * b.h;
	return quick(p, fma(a.h, b.h, -p) + fma(a.h, b.l, a.l * b.h), one);
}
`;
/** What so many whole steps are in all, in two halves. */
const FINE_AREA = /* wgsl */ `
fn fineArea(a: Wide, h: f32, l: f32, one: vec3f) -> Fine {
	let high = vec3f((a.high << vec3u(8u)) | (a.low >> vec3u(24u))) * 16777216.;
	return times(quick(high, vec3f(a.low & vec3u(0xffffffu)), one), Fine(vec3f(h), vec3f(l)), one);
}
`;

/**
 * The lower halves of three numbers in the fourth place of the upper ones, which nobody else uses:
 * nine bits each, as shares of 2^-24 of the upper, so to `TUCKED` of the number. Bit 29 set and the
 * two over it not make it an ordinary number whatever the others are.
 */
const TUCKED = 1.2e-10;
const TUCK = /* wgsl */ `
fn tucked(a: Fine) -> vec4f {
	let share = select(vec3f(0.), a.l / a.h, a.h > vec3f(0.)) * 4294967296.;
	let q = vec3u(vec3i(clamp(round(share), vec3f(-256.), vec3f(255.))) + vec3i(256));
	return vec4f(a.h, bitcast<f32>(0x20000000u | q.x | (q.y << 9u) | (q.z << 18u)));
}
fn untucked(a: vec4f) -> Fine {
	let q = bitcast<u32>(a.w);
	let share = vec3f(vec3i(vec3u(q & 511u, (q >> 9u) & 511u, (q >> 18u) & 511u)) - vec3i(256));
	return Fine(a.xyz, a.xyz * (share * 2.3283064365386963e-10));
}
`;

const UNIFORM = /* wgsl */ `
struct Uniforms {
	count: u32, patches: u32, shift: u32, bits: u32,
	room: u32, airs: u32, air: u32, from_: u32,
	to: u32, spare0: u32, spare1: u32, spare2: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
`;

/** Directed weights of chunks: `(from patch, to patch)` as one key, then the weight per colour. */
export const EMIT_RUNS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> points: array<vec4u>;
@group(0) @binding(2) var<storage, read> ways: array<vec4f>;
/** A point and its patch for each chunk; from \`u.air\` on volumes of fog. */
@group(0) @binding(3) var<storage, read> list: array<u32>;
@group(0) @binding(4) var<storage, read> rays: array<vec2u>;
@group(0) @binding(5) var<storage, read> odds: array<vec4u>;
/** The patch at each place. */
@group(0) @binding(6) var<storage, read> patchAt: array<u32>;
@group(0) @binding(7) var<storage, read_write> used: array<atomic<u32>, 2>;
@group(0) @binding(8) var<storage, read_write> runs: array<vec4u>;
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
var<workgroup> met: array<vec4u, ${CHUNK_RAYS}>;
@compute @workgroup_size(64)
fn emitRuns(${FOLDED_GROUP}, @builtin(local_invocation_index) i: u32) {
	let group = vec2u(${GROUP_PLACE}, 0u);
	if (group.x >= u.count) { return; }
	let asked = u.from_ + group.x;
	let p = pointOf(list[2u * asked]);
	for (var k = i; k < ${CHUNK_RAYS}u; k += 64u) {
		var one = vec4u(NONE_MET, 0u, 0u, 0u);
		if (k < p.rays) {
			let ray = rays[p.first + k];
			var place = 0u;
			var left = vec3f(1.);
			if (ray.x >= ${RAY.odd}u && ray.x < ${RAY.dark}u) {
				let odd = odds[ray.x - ${RAY.odd}u];
				// Its weight may be for the host to say.
				place = select(odd.w, 0u, u.spare0 == 1u);
				left = bitcast<vec3f>(odd.xyz);
			} else if (ray.x < ${RAY.odd}u) { place = ray.x; }
			if (place > 0u) {
				var weight = ways[p.way + 2u * k + 1u].w * ${1 / WEIGHT_STEP}.;
				if (u.airs > 0u) { weight = round(weight * leftInAir(startOf(p, k), wayOf(p, k), bitcast<f32>(ray.y))); }
				let steps = vec3u(floor(weight * left + .5));
				let patch_ = patchAt[place - 1u];
				if (patch_ == NONE_MET) { atomicOr(&used[1], 1u); }
				else if (any(steps > vec3u(0u))) { one = vec4u(patch_, steps); }
			}
		}
		met[k] = one;
	}
	workgroupBarrier();
	for (var size = 2u; size <= ${CHUNK_RAYS}u; size <<= 1u) {
		for (var step = size >> 1u; step > 0u; step >>= 1u) {
			for (var t = i; t < ${CHUNK_RAYS / 2}u; t += 64u) {
				let low = (t / step) * 2u * step + (t % step);
				let high = select(low + step, (t / step) * size + size - 1u - (t % step), step == (size >> 1u));
				let a = met[low]; let b = met[high];
				if (a.x > b.x) { met[low] = b; met[high] = a; }
			}
			workgroupBarrier();
		}
	}
	if (i != 0u) { return; }
	var n = 0u;
	for (var k = 0u; k < ${CHUNK_RAYS}u; k++) {
		if (met[k].x == NONE_MET) { break; }
		if (n > 0u && met[n - 1u].x == met[k].x) { met[n - 1u] += vec4u(0u, met[k].yzw); }
		else { met[n] = met[k]; n++; }
	}
	let base = atomicAdd(&used[0], n);
	let row = list[2u * asked + 1u] << u.bits;
	for (var k = 0u; k < n; k++) {
		if (base + k < u.room) { runs[base + k] = vec4u(row | met[k].x, met[k].yzw); }
	}
}
`,
].join('\n');

/** Every run as what its patch saw, and as what the other patch hears of it. */
export const PAIR_KEYS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> runs: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> pairs: array<vec2u>;
@compute @workgroup_size(64)
fn pairKeys(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.count) { return; }
	let key = runs[id.x].x;
	let mask = (1u << u.bits) - 1u;
	pairs[2u * id.x] = vec2u(key, 2u * id.x);
	pairs[2u * id.x + 1u] = vec2u(((key & mask) << u.bits) | (key >> u.bits), 2u * id.x + 1u);
}
`,
].join('\n');

/** One digit of a stable sort: how often each comes in a block, and where its pairs go. */
export const COUNT_DIGITS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> pairs: array<vec2u>;
@group(0) @binding(2) var<storage, read_write> counts: array<u32>;
var<workgroup> each: array<atomic<u32>, ${DIGITS}>;
@compute @workgroup_size(64)
fn countDigits(${FOLDED_GROUP}, @builtin(local_invocation_index) i: u32) {
	let group = vec2u(${GROUP_PLACE}, 0u);
	if (group.x * ${BLOCK}u >= u.count) { return; }
	for (var k = i; k < ${BLOCK}u; k += 64u) {
		let at = ${BLOCK}u * group.x + k;
		if (at < u.count) { atomicAdd(&each[(pairs[at].x >> u.shift) & ${DIGITS - 1}u], 1u); }
	}
	workgroupBarrier();
	let blocks = (u.count + ${BLOCK - 1}u) / ${BLOCK}u;
	if (i < ${DIGITS}u) { counts[i * blocks + group.x] = atomicLoad(&each[i]); }
}
`,
].join('\n');
export const MOVE_DIGITS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> pairs: array<vec2u>;
@group(0) @binding(2) var<storage, read> counts: array<u32>;
@group(0) @binding(3) var<storage, read_write> moved: array<vec2u>;
var<workgroup> digits: array<u32, ${BLOCK}>;
@compute @workgroup_size(64)
fn moveDigits(${FOLDED_GROUP}, @builtin(local_invocation_index) i: u32) {
	let group = vec2u(${GROUP_PLACE}, 0u);
	if (group.x * ${BLOCK}u >= u.count) { return; }
	for (var k = i; k < ${BLOCK}u; k += 64u) {
		let at = ${BLOCK}u * group.x + k;
		var digit = ${DIGITS}u;
		if (at < u.count) { digit = (pairs[at].x >> u.shift) & ${DIGITS - 1}u; }
		digits[k] = digit;
	}
	workgroupBarrier();
	let blocks = (u.count + ${BLOCK - 1}u) / ${BLOCK}u;
	for (var k = i; k < ${BLOCK}u; k += 64u) {
		let digit = digits[k];
		if (digit == ${DIGITS}u) { continue; }
		var before = 0u;
		for (var j = 0u; j < k; j++) { before += u32(digits[j] == digit); }
		moved[counts[digit * blocks + group.x] + before] = pairs[${BLOCK}u * group.x + k];
	}
}
`,
].join('\n');

/** Sums before each element, by levels of blocks that lie one after the other in one buffer. */
export const SCAN = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read_write> levels: array<u32>;
@compute @workgroup_size(1)
fn scanUp(${FOLDED_GROUP}) {
	let group = vec2u(${GROUP_PLACE}, 0u);
	if (group.x * ${BLOCK}u >= u.count) { return; }
	var sum = 0u;
	let first = ${BLOCK}u * group.x;
	for (var k = first; k < min(u.count, first + ${BLOCK}u); k++) { sum += levels[u.from_ + k]; }
	levels[u.to + group.x] = sum;
}
@compute @workgroup_size(1)
fn scanDown(${FOLDED_GROUP}) {
	let group = vec2u(${GROUP_PLACE}, 0u);
	if (group.x * ${BLOCK}u >= u.count) { return; }
	var sum = 0u;
	// The highest level has no other above it.
	if (u.to != 0u) { sum = levels[u.to + group.x]; }
	let first = ${BLOCK}u * group.x;
	for (var k = first; k < min(u.count, first + ${BLOCK}u); k++) {
		let own = levels[u.from_ + k];
		levels[u.from_ + k] = sum;
		sum += own;
	}
}
`,
].join('\n');

/** Marks where a new pair begins, then lists where each does. */
export const FIND_LINKS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> pairs: array<vec2u>;
@group(0) @binding(2) var<storage, read_write> marks: array<u32>;
@group(0) @binding(3) var<storage, read_write> starts: array<u32>;
fn begins(e: u32) -> bool { return e == 0u || pairs[e - 1u].x != pairs[e].x; }
@compute @workgroup_size(64)
fn markLinks(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	// One more than there are, so that it says how many links there are.
	if (id.x > u.count) { return; }
	marks[id.x] = 0u;
	if (id.x < u.count) { marks[id.x] = u32(begins(id.x)); }
}
@compute @workgroup_size(64)
fn listLinks(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x > u.count) { return; }
	if (id.x == u.count) { starts[marks[id.x]] = u.count; }
	else if (begins(id.x)) { starts[marks[id.x]] = id.x; }
}
`,
].join('\n');

/** Steps that the row of a link saw through it, and the mean of the areas that both sides saw. */
export const SUM_LINKS = [
	UNIFORM,
	COUNTS,
	PAIRS,
	FINE_AREA,
	TUCK,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> pairs: array<vec2u>;
@group(0) @binding(2) var<storage, read> runs: array<vec4u>;
@group(0) @binding(3) var<storage, read> starts: array<u32>;
/** Area of a patch that one step of weight stands for; after all of them, their lower halves. */
@group(0) @binding(4) var<storage, read> steps: array<f32>;
@group(0) @binding(5) var<storage, read_write> links: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> counts: array<vec4u>;
/** With their lower halves. */
@group(0) @binding(7) var<storage, read_write> mean: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> rows: array<atomic<u32>>;
@compute @workgroup_size(64)
fn sumLinks(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.count) { return; }
	let first = starts[id.x];
	let key = pairs[first].x;
	let link = vec2u(key >> u.bits, key & ((1u << u.bits) - 1u));
	var seen = Wide();
	var heard = Wide();
	for (var e = first; e < starts[id.x + 1u]; e++) {
		let of_ = pairs[e].y;
		let weight = Wide(runs[of_ >> 1u].yzw, vec3u(0u));
		if ((of_ & 1u) == 0u) { add(&seen, weight); } else { add(&heard, weight); }
	}
	links[id.x] = link;
	counts[id.x] = packed(seen);
	let one = vec3f(bitcast<f32>(u.spare2));
	let own = fineArea(seen, steps[link.x], steps[u.patches + link.x], one);
	let other = fineArea(heard, steps[link.y], steps[u.patches + link.y], one);
	// In one order, so that both directions of a link come out alike.
	var sum: Fine;
	if (link.x < link.y) { sum = plus(own, other, one); } else { sum = plus(other, own, one); }
	mean[id.x] = tucked(Fine(.5 * sum.h, .5 * sum.l));
	atomicAdd(&rows[link.x], 1u);
}
`,
].join('\n');

/** What each row saw in all, which it is to give: of whole steps, so rounded once however many. */
export const SUM_ROWS = [
	UNIFORM,
	COUNTS,
	PAIRS,
	FINE_AREA,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> counts: array<vec4u>;
@group(0) @binding(3) var<storage, read> steps: array<f32>;
/** After all rows, their lower halves. */
@group(0) @binding(4) var<storage, read_write> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> scale: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> logs: array<array<vec4f, 2>>;
@compute @workgroup_size(64)
fn sumRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.patches) { return; }
	var sum = Wide();
	for (var e = rows[id.x]; e < rows[id.x + 1u]; e++) { add(&sum, wide(counts[e])); }
	let all = fineArea(sum, steps[id.x], steps[u.patches + id.x], vec3f(bitcast<f32>(u.spare2)));
	let saw = vec4f(all.h, 0.);
	budget[id.x] = saw;
	budget[u.patches + id.x] = vec4f(all.l, 0.);
	scale[id.x] = select(vec4f(0.), vec4f(1.), saw > vec4f(0.));
	logs[id.x] = array<vec4f, 2>(vec4f(0.), vec4f(0.));
}
`,
].join('\n');

/**
 * One step towards `s_i Σ_j M_ij s_j = a_i` in the logarithms of `s`, where it is almost linear
 * with all its rates between 0 and 2. Half the step before goes along (heavy ball), tuned for rates
 * from `SLOWEST` up: that is some six times fewer steps than sweeps.
 */
const SLOWEST = 0.05;
const [FAST_ROOT, SLOW_ROOT] = [Math.sqrt(2), Math.sqrt(SLOWEST)];
const STEP = 4 / (FAST_ROOT + SLOW_ROOT) ** 2;
const ALONG = ((FAST_ROOT - SLOW_ROOT) / (FAST_ROOT + SLOW_ROOT)) ** 2;
export const BALANCE_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> mean: array<vec4f>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> scale: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> next: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> logs: array<array<vec4f, 2>>;
/** How far each row is from its budget, as a share of it. */
@group(0) @binding(8) var<storage, read_write> off: array<vec4f>;
@compute @workgroup_size(64)
fn balanceRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	// Colours whose part has settled stay as they are; where all have, no link is read.
	let still = u32(off[i].w);
	let frozen = vec4<bool>((still & 1u) != 0u, (still & 2u) != 0u, (still & 4u) != 0u, false);
	if (still != 0u && all(frozen.xyz | !(budget[i].xyz > vec3f(0.)))) { return; }
	var sum = vec4f(0.);
	for (var e = rows[i]; e < rows[i + 1u]; e++) { sum += mean[e] * scale[links[e].y]; }
	let s = scale[i];
	let given = s * sum;
	// A row without budget gives nothing, and one that only such rows face has nobody to give to.
	let counts = (budget[i] > vec4f(0.)) & (sum > vec4f(0.));
	let ratio = select(vec4f(1.), budget[i] / given, counts);
	off[i] = vec4f(select(abs(ratio - 1.).xyz, vec3f(0.), frozen.xyz), off[i].w);
	let at = logs[i][0];
	let to = at + ${STEP} * log2(ratio) + ${ALONG} * (at - logs[i][1]);
	logs[i][1] = select(at, logs[i][1], frozen);
	logs[i][0] = select(to, at, frozen);
	next[i] = select(select(vec4f(0.), exp2(to), budget[i] > vec4f(0.)), s, frozen);
}
`,
].join('\n');

/**
 * Which rows are still off. A row whose budget is met may yet be on its way where parts of the
 * exchange hang together by little, so its scale must have come to rest since the last look too.
 * Parts of few rows are the host's from the start.
 */
export const FIND_OFF = (budget: number, rest: number, few: number) =>
	[
		UNIFORM,
		/* wgsl */ `
@group(0) @binding(1) var<storage, read> off: array<vec4f>;
@group(0) @binding(2) var<storage, read> logs: array<array<vec4f, 2>>;
@group(0) @binding(3) var<storage, read> labels: array<vec4u>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
/** The scales at the last look. */
@group(0) @binding(5) var<storage, read_write> past: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> stats: array<atomic<u32>, 2>;
/** Rows of each part, by its name and colour. */
@group(0) @binding(7) var<storage, read_write> sizes: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> bad: array<atomic<u32>>;
/** By their bits, which are in the order of the numbers and put what is no number last. */
fn over(v: vec4f, most: f32) -> vec4<bool> {
	return (bitcast<vec4u>(v) & vec4u(0x7fffffffu)) >= vec4u(bitcast<u32>(most));
}
fn isOff(i: u32) -> vec4<bool> {
	let still = u32(off[i].w);
	let moving = !vec4<bool>((still & 1u) != 0u, (still & 2u) != 0u, (still & 4u) != 0u, false);
	return (over(off[i], ${budget}) | over(logs[i][0] - past[i], ${rest})) & (budget[i] > vec4f(0.)) & moving;
}
fn isFew(i: u32, c: u32) -> bool { return atomicLoad(&sizes[3u * labels[i][c] + c]) < ${few}u; }
@compute @workgroup_size(64)
fn countParts(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.patches) { return; }
	for (var c = 0u; c < 3u; c++) {
		if (budget[id.x][c] > 0.) { atomicAdd(&sizes[3u * labels[id.x][c] + c], 1u); }
	}
}
@compute @workgroup_size(64)
fn countOff(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.patches) { return; }
	let there = isOff(id.x);
	for (var c = 0u; c < 3u; c++) {
		if (there[c] && !isFew(id.x, c)) { atomicAdd(&stats[0], 1u); }
	}
	// The last look is what \`markOff\` goes by.
	if (u.spare0 == 0u) { past[id.x] = logs[id.x][0]; }
}
/** All that is open where \`spare1\` says so: then nothing can be proved here. */
@compute @workgroup_size(64)
fn markOff(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.patches) { return; }
	for (var c = 0u; c < 3u; c++) {
		let kept = (u32(off[id.x].w) & (${KEPT}u << c)) != 0u;
		if (budget[id.x][c] > 0. && !kept && (u.spare1 == 1u || isFew(id.x, c))) { atomicOr(&bad[labels[id.x][c]], 1u << c); }
	}
}
`,
	].join('\n');

/**
 * Freezes each part whose rows have all settled at this look. So the scales of a part are those
 * that it would come to with no other part beside it, which lets the next assembly keep them.
 */
export const FREEZE_PARTS = (budget: number, rest: number) =>
	[
		UNIFORM,
		/* wgsl */ `
/** How far rows are off; in the fourth place the colours that are frozen. */
@group(0) @binding(1) var<storage, read_write> off: array<vec4f>;
@group(0) @binding(2) var<storage, read> logs: array<array<vec4f, 2>>;
@group(0) @binding(3) var<storage, read> labels: array<vec4u>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> past: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> loud: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read> judged: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> other: array<vec4f>;
fn over(v: vec4f, most: f32) -> vec4<bool> {
	return (bitcast<vec4u>(v) & vec4u(0x7fffffffu)) >= vec4u(bitcast<u32>(most));
}
@compute @workgroup_size(64)
fn loudRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let still = u32(off[i].w);
	let there = over(off[i], ${budget}) | over(logs[i][0] - past[i], ${rest});
	for (var c = 0u; c < 3u; c++) {
		if ((still & (1u << c)) == 0u && budget[i][c] > 0. && there[c]) { atomicOr(&loud[labels[i][c]], 1u << c); }
	}
}
@compute @workgroup_size(64)
fn stillRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	var still = u32(off[i].w);
	var held = other[i];
	for (var c = 0u; c < 3u; c++) {
		if ((still & (1u << c)) != 0u) { continue; }
		if (budget[i][c] > 0. && (atomicLoad(&loud[labels[i][c]]) & (1u << c)) == 0u) {
			still |= 1u << c;
			held[c] = judged[i][c];
		}
	}
	// A frozen row is read no more, so both of the vectors that take turns hold what it gives.
	if (still != 0u) {
		for (var c = 0u; c < 3u; c++) { if (!(budget[i][c] > 0.)) { held[c] = 0.; } }
		other[i] = held;
		off[i] = vec4f(off[i].xyz, f32(still));
	}
}
`,
	].join('\n');

/**
 * Which parts are, step for step, those of the assembly before: `words` has for each patch the row
 * that it was then, or none, then where the rows of then begin and their links; `old` has the steps
 * of those links, then what each row saw. `changed` has a bit for each colour of a part that is not
 * so. After those come two counts: rows with a part that is, and rows with one that is not.
 */
export const SAME_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> counts: array<vec4u>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> labels: array<vec4u>;
@group(0) @binding(6) var<storage, read> words: array<u32>;
@group(0) @binding(7) var<storage, read> old: array<vec4u>;
@group(0) @binding(8) var<storage, read_write> changed: array<atomic<u32>>;
fn same(i: u32) -> bool {
	let k = words[i];
	if (k == 0xffffffffu) { return false; }
	let begin = words[u.patches + k];
	let count = rows[i + 1u] - rows[i];
	if (words[u.patches + k + 1u] - begin != count) { return false; }
	for (var e = 0u; e < count; e++) {
		let j = links[rows[i] + e].y;
		let then = begin + e;
		if (words[j] != words[u.patches + u.count + 1u + 2u * then + 1u] || any(old[then] != counts[rows[i] + e])) { return false; }
		// A neighbour that has lost its budget, or gained one, has left this part or joined it, though
		// this row reads as before.
		if (any((bitcast<vec4f>(old[u.room + words[j]]) > vec4f(0.)) != (budget[j] > vec4f(0.)))) { return false; }
	}
	return true;
}
@compute @workgroup_size(64)
fn sameRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches || same(i)) { return; }
	for (var c = 0u; c < 3u; c++) {
		if (budget[i][c] > 0.) { atomicOr(&changed[labels[i][c]], 1u << c); }
	}
}
`,
].join('\n');

/** Freezes the rows of parts that are unchanged: what their links gave is what they will give. */
export const START_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> labels: array<vec4u>;
@group(0) @binding(2) var<storage, read> budget: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> changed: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> off: array<vec4f>;
@compute @workgroup_size(64)
fn startRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	var still = 0u;
	var open = false;
	for (var c = 0u; c < 3u; c++) {
		if (!(budget[i][c] > 0.)) { continue; }
		if ((atomicLoad(&changed[labels[i][c]]) & (1u << c)) == 0u) { still |= ${1 + KEPT}u << c; } else { open = true; }
	}
	off[i] = vec4f(0., 0., 0., f32(still));
	if (still != 0u) { atomicAdd(&changed[4u * u.patches], 1u); }
	if (open) { atomicAdd(&changed[4u * u.patches + 1u], 1u); }
}
`,
].join('\n');

/** Gives the links of parts that are unchanged what they gave, and their rows the bound they had. */
export const KEEP_LINKS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> words: array<u32>;
@group(0) @binding(3) var<storage, read> gave: array<vec4f>;
@group(0) @binding(4) var<storage, read> had: array<vec4f>;
@group(0) @binding(5) var<storage, read> off: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> gives: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> hold: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> room: array<vec4f>;
@compute @workgroup_size(64)
fn keepLinks(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let bits = u32(off[i].w) / ${KEPT}u;
	if (bits == 0u) { return; }
	let kept = vec4<bool>((bits & 1u) != 0u, (bits & 2u) != 0u, (bits & 4u) != 0u, false);
	let k = words[i];
	let begin = words[u.patches + k];
	for (var e = 0u; e < rows[i + 1u] - rows[i]; e++) {
		gives[rows[i] + e] = select(gives[rows[i] + e], gave[begin + e], kept);
	}
	hold[i] = select(hold[i], vec4f(1.), kept);
	room[i] = select(room[i], had[k], kept);
}
`,
].join('\n');

/** Names each part of the exchange, per colour, by the first of its rows. */
export const LABEL_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> mean: array<vec4f>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> labels: array<vec4u>;
@group(0) @binding(6) var<storage, read_write> next: array<vec4u>;
@group(0) @binding(7) var<storage, read_write> stats: array<atomic<u32>, 2>;
@compute @workgroup_size(64)
fn beginLabels(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x < u.patches) { next[id.x] = vec4u(id.x); }
}
@compute @workgroup_size(64)
fn labelRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	var least = labels[i];
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let j = links[e].y;
		let joined = (mean[e] > vec4f(0.)) & (budget[i] > vec4f(0.)) & (budget[j] > vec4f(0.));
		least = min(least, select(least, labels[j], joined));
	}
	for (var c = 0u; c < 3u; c++) { least[c] = min(least[c], labels[least[c]][c]); }
	if (any(least != labels[i])) { atomicAdd(&stats[0], 1u); }
	next[i] = least;
}
`,
].join('\n');

/** The steps of every link of the parts that the host balances. */
export const TAKE_OFF = [
	UNIFORM,
	COUNTS,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> counts: array<vec4u>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> labels: array<vec4u>;
@group(0) @binding(6) var<storage, read> bad: array<u32>;
@group(0) @binding(7) var<storage, read_write> used: array<atomic<u32>, 2>;
/** A link and its row; its patch, with the colour from bit 16 and the higher steps from bit 18; the lower steps. */
@group(0) @binding(8) var<storage, read_write> found: array<vec4u>;
@compute @workgroup_size(64)
fn takeOff(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	for (var c = 0u; c < 3u; c++) {
		if ((bad[labels[i][c]] & (1u << c)) == 0u || !(budget[i][c] > 0.)) { continue; }
		let n = atomicAdd(&used[0], rows[i + 1u] - rows[i]);
		for (var e = rows[i]; e < rows[i + 1u]; e++) {
			let at = n + e - rows[i];
			let saw = wide(counts[e]);
			if (at < u.room) { found[at] = vec4u(e, i, links[e].y | (c << 16u) | (saw.high[c] << 18u), saw.low[c]); }
		}
	}
}
`,
].join('\n');

/** Scales the links, puts in those that the host balanced, and holds each row to its budget. */
export const GIVE_LINKS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> links: array<vec2u>;
@group(0) @binding(2) var<storage, read> mean: array<vec4f>;
@group(0) @binding(3) var<storage, read> scale: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> gives: array<vec4f>;
@compute @workgroup_size(64)
fn giveLinks(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.count) { return; }
	// The same order for both directions of a link, so that both round alike.
	let link = links[id.x];
	gives[id.x] = vec4f((mean[id.x] * (scale[min(link.x, link.y)] * scale[max(link.x, link.y)])).xyz, 0.);
}
`,
].join('\n');
export const PUT_LINKS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> put: array<vec4u>;
/** Number by number: the colours of a link come from different groups, which may not write one vector. */
@group(0) @binding(2) var<storage, read_write> gives: array<f32>;
@compute @workgroup_size(1)
fn putLinks(${FOLDED_GROUP}) {
	let id = vec2u(${GROUP_PLACE}, 0u);
	for (var k = 256u * id.x; k < min(u.count, 256u * id.x + 256u); k++) { gives[4u * put[k].x + put[k].y] = bitcast<f32>(put[k].z); }
}
`,
].join('\n');
/**
 * How far the scales of each part are from those that balance it in full, made small and then proved.
 *
 * Let `G_ij = s_i M_ij s_j` give `r_i = Σ_j G_ij` where `a_i` was asked. The balanced scales are
 * `s_i e^{z_i}` for the one `z` with `Σ_j G_ij e^{z_i + z_j} = a_i`. With `P = G / r`,
 * `e_i = a_i / r_i − 1` and `g(x) = e^x − 1 − x` that is `z + P z = e − R`, where
 * `|R_i| ≤ Σ_j P_ij g(|z_i| + |z_j|)`. How little a step still moves the scales says nothing of `z`:
 * where rows fall into two sides that see almost only each other, one sign of `z` on one side and the
 * other on the other leaves almost nothing over.
 *
 * `misfit` has `e` in two halves of 32 bits, so what is left of it is no rounding. `mendRows` solves
 * `z + P z = e` by Chebyshev steps, for rates of `I + P` from `SLOWEST_MEND` to 2, and `mended` puts
 * that into the scales. Neither has to be right: `misfit` judges what they made.
 *
 * Then `z` is bounded by what the links are. One step of the walk `P` says `z = e − P z`, two say
 * `z = e − P e + P² z`, and half of each is
 *
 *     z = e − ½ P e + ½ (P² − P) z,   ½ Σ_k |P²_ik − P_ik| = 1 − Σ_k min(P_ik, P²_ik).
 *
 * The last sum is what a row has in triangles, which two sides that see only each other lack; parts
 * that hang together by little have as many as each half alone. Any `t` with
 * `t ≥ h + ½ P h + (½ (P² + P) − min(P, P²)) t` and `h ≥ |e| + |R|` has `|z| ≤ t`: the box
 * `|z| ≤ t` goes into itself, so it holds a solution, and with such triangles there is only one.
 * A part without such a `t`, or with one over `MOST_OFF`, is for the host. `PAD` covers that `P` is
 * taken from links in 32 bits and by the budget, not by `r`, and the rounding of the bound itself.
 */
export const MOST_OFF = 1e-5;
/** `g(2 · MOST_OFF)`, rounded up. */
const CURVE = 2.01e-10;
const PAD = 1e-3;
/** How much more than `h` is asked for, as a share and at least: so that a bound is come to soon. */
const SPARE_ROOM = 1.25;
const LEAST_ROOM = 2e-8;
/** What to multiply a sum of so many terms by to have no less than it is; two less that, for no more. */
const PADDED = /* wgsl */ `
fn padded(links: u32) -> f32 { return 1. + ${PAD} + 2. * f32(links) * ${ULP}; }
`;
/** The rows and colours that are to be proved, and their scales, which get a lower half. */
export const OPEN_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> budget: array<vec4f>;
@group(0) @binding(2) var<storage, read> labels: array<vec4u>;
@group(0) @binding(3) var<storage, read> off: array<vec4f>;
@group(0) @binding(4) var<storage, read> bad: array<u32>;
@group(0) @binding(5) var<storage, read> scale: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> work: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> fine: array<vec4f>;
@compute @workgroup_size(64)
fn openRows(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.patches) { return; }
	var judged = 0u;
	for (var c = 0u; c < 3u; c++) {
		let kept = (u32(off[i].w) & (${KEPT}u << c)) != 0u;
		if (budget[i][c] > 0. && !kept && (bad[labels[i][c]] & (1u << c)) == 0u) { judged |= 1u << c; }
	}
	work[i] = vec4f(0., 0., 0., f32(judged));
	fine[i] = scale[i];
	fine[u.patches + i] = vec4f(0.);
}
`,
].join('\n');
export const SLOWEST_MEND = 0.02;
export const MEND_ROWS = [
	UNIFORM,
	PAIRS,
	TUCK,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> mean: array<vec4f>;
/** After all rows, their lower halves; the same of the scales. */
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> gives: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> fine: array<vec4f>;
/**
 * One after the other: what is left over, or h, with the colours that are judged; the last step, or
 * what is asked; one step of the walk; and two that take turns, corrections or bounds, the latter
 * each with the colours for which the one that it was made of holds.
 */
@group(0) @binding(7) var<storage, read_write> work: array<vec4f>;
fn scaleOf(i: u32) -> Fine { return Fine(fine[i].xyz, fine[u.patches + i].xyz); }
@compute @workgroup_size(64)
fn misfit(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.patches) { return; }
	let judged = u32(work[i].w);
	let one = vec3f(bitcast<f32>(u.spare2));
	var out = vec3f(0.);
	if (judged != 0u) {
		var sum = Fine(vec3f(0.), vec3f(0.));
		for (var e = rows[i]; e < rows[i + 1u]; e++) {
			sum = plus(sum, times(untucked(mean[e]), scaleOf(links[e].y), one), one);
		}
		let gone = times(scaleOf(i), sum, one);
		let left = plus(Fine(budget[i].xyz, budget[u.patches + i].xyz), Fine(-gone.h, -gone.l), one);
		let known = f32(rows[i + 1u] - rows[i] + 10u) * ${FINE} + ${TUCKED} + ${CURVE};
		for (var c = 0u; c < 3u; c++) {
			if ((judged & (1u << c)) == 0u) { continue; }
			let e = left.h[c] / gone.h[c];
			// What is far off, or no number, is not worth a correction, and has no bound.
			let near = abs(e) < 1e-2;
			if (u.spare0 == 1u) { out[c] = select(1., 1.01 * abs(e) + known, near); } else { out[c] = select(0., e, near); }
		}
	}
	work[i] = vec4f(out, f32(judged));
	work[u.patches + i] = vec4f(0.);
	work[u.to + i] = vec4f(0.);
}
@compute @workgroup_size(64)
fn mendRows(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.patches || work[i].w == 0.) { return; }
	var sum = vec3f(0.);
	for (var e = rows[i]; e < rows[i + 1u]; e++) { sum += gives[e].xyz * work[u.from_ + links[e].y].xyz; }
	let z = work[u.from_ + i].xyz;
	let left = work[i].xyz - z - select(vec3f(0.), sum / budget[i].xyz, budget[i].xyz > vec3f(0.));
	let step = bitcast<f32>(u.spare0) * work[u.patches + i].xyz + bitcast<f32>(u.spare1) * left;
	work[u.patches + i] = vec4f(step, 0.);
	work[u.to + i] = vec4f(z + step, 0.);
}
@compute @workgroup_size(64)
fn mended(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.patches || work[i].w == 0.) { return; }
	let one = vec3f(bitcast<f32>(u.spare2));
	let z = work[u.from_ + i].xyz;
	let s = plus(scaleOf(i), Fine(fine[i].xyz * (z + .5 * z * z), vec3f(0.)), one);
	for (var c = 0u; c < 3u; c++) {
		if ((u32(work[i].w) & (1u << c)) != 0u) {
			fine[i][c] = s.h[c];
			fine[u.patches + i][c] = s.l[c];
		}
	}
}
`,
].join('\n');
/** The links by scales in two halves. */
export const GIVE_FINE = [
	UNIFORM,
	PAIRS,
	TUCK,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> links: array<vec2u>;
@group(0) @binding(2) var<storage, read> mean: array<vec4f>;
@group(0) @binding(3) var<storage, read> fine: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> gives: array<vec4f>;
fn scaleOf(i: u32) -> Fine { return Fine(fine[i].xyz, fine[u.patches + i].xyz); }
@compute @workgroup_size(64)
fn giveFine(${FOLDED}) {
	let e = ${PLACE};
	if (e >= u.count) { return; }
	let one = vec3f(bitcast<f32>(u.spare2));
	// The same order for both directions of a link, so that both round alike.
	let link = links[e];
	let both = times(scaleOf(min(link.x, link.y)), scaleOf(max(link.x, link.y)), one);
	gives[e] = vec4f(times(untucked(mean[e]), both, one).h, 0.);
}
`,
].join('\n');
/** Whether this device keeps the lower halves: sums and products whose rounding the host knows in full. */
export const TRY_FINE = [
	UNIFORM,
	PAIRS,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> asked: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> told: array<vec4f>;
@compute @workgroup_size(64)
fn tryFine(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.count) { return; }
	let one = vec3f(bitcast<f32>(u.spare2));
	let a = Fine(asked[2u * i].xyz, vec3f(0.));
	let b = Fine(asked[2u * i + 1u].xyz, vec3f(0.));
	let sum = plus(a, b, one);
	let product = times(a, b, one);
	told[4u * i] = vec4f(sum.h, 0.);
	told[4u * i + 1u] = vec4f(sum.l, 0.);
	told[4u * i + 2u] = vec4f(product.h, 0.);
	told[4u * i + 3u] = vec4f(product.l, 0.);
}
`,
].join('\n');
/** What one step and two steps of the walk have in common, link by link, and no more than that. */
export const COMMON_LINKS = [
	UNIFORM,
	PADDED,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> gives: array<vec4f>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> work: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> overlap: array<vec4f>;
@compute @workgroup_size(64)
fn commonLinks(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x >= u.count) { return; }
	let i = links[id.x].x;
	let k = links[id.x].y;
	overlap[id.x] = vec4f(0.);
	if (work[i].w == 0.) { return; }
	var two = vec3f(0.);
	var a = rows[i];
	var b = rows[k];
	// Links of a row ascend by their patch. Both directions give the same, so what comes to \`k\` from
	// \`j\` is what \`k\` gives to \`j\`.
	while (a < rows[i + 1u] && b < rows[k + 1u]) {
		let j = links[a].y;
		let l = links[b].y;
		if (j == l) { two += select(vec3f(0.), gives[a].xyz * (gives[b].xyz / budget[j].xyz), budget[j].xyz > vec3f(0.)); }
		if (j <= l) { a++; }
		if (l <= j) { b++; }
	}
	let one = min(gives[id.x].xyz, two);
	overlap[id.x] = vec4f(select(vec3f(0.), one / budget[i].xyz, budget[i].xyz > vec3f(0.)) * (2. - padded(rows[i + 1u] - rows[i])), 0.);
}
`,
].join('\n');
export const BOUND_SCALES = [
	UNIFORM,
	PADDED,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> gives: array<vec4f>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> overlap: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> work: array<vec4f>;
/** Rows that may yet come to a bound. */
@group(0) @binding(7) var<storage, read_write> stats: array<atomic<u32>, 2>;
fn walked(i: u32, from_: u32) -> vec3f {
	var sum = vec3f(0.);
	for (var e = rows[i]; e < rows[i + 1u]; e++) { sum += gives[e].xyz * work[from_ + links[e].y].xyz; }
	return select(vec3f(0.), sum / budget[i].xyz, budget[i].xyz > vec3f(0.)) * padded(rows[i + 1u] - rows[i]);
}
@compute @workgroup_size(64)
fn askBound(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let asked = select(vec3f(0.), work[i].xyz + .5 * walked(i, 0u), work[i].xyz > vec3f(0.));
	work[u.patches + i] = vec4f(asked, 0.);
	work[3u * u.patches + i] = vec4f(asked, 0.);
}
@compute @workgroup_size(64)
fn walkOnce(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches || work[i].w == 0.) { return; }
	work[2u * u.patches + i] = vec4f(walked(i, u.from_), 0.);
}
@compute @workgroup_size(64)
fn walkTwice(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches || work[i].w == 0.) { return; }
	var more = vec3f(0.);
	var less = vec3f(0.);
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let k = links[e].y;
		let t = work[u.from_ + k].xyz;
		more += gives[e].xyz * (work[2u * u.patches + k].xyz + t);
		less += overlap[e].xyz * t;
	}
	let pad = padded(rows[i + 1u] - rows[i]);
	let sum = select(vec3f(0.), .5 * more / budget[i].xyz, budget[i].xyz > vec3f(0.)) * pad - less * (2. - pad);
	let asked = work[u.patches + i].xyz;
	let t = work[u.from_ + i].xyz;
	let judged = u32(work[i].w);
	var holds = 0u;
	var next = vec3f(0.);
	var open = false;
	for (var c = 0u; c < 3u; c++) {
		if ((judged & (1u << c)) == 0u) { continue; }
		// Steps come from below, so what is over the most stays over it.
		let fits = t[c] <= ${MOST_OFF};
		if (fits && sum[c] + asked[c] * (1. + ${PAD}) <= t[c]) { holds |= 1u << c; } else if (fits) { open = true; }
		next[c] = select(1., min(1., sum[c] + ${SPARE_ROOM} * asked[c] + ${LEAST_ROOM}), sum[c] < 1.);
	}
	work[u.to + i] = vec4f(next, f32(holds));
	if (open) { atomicAdd(&stats[0], 1u); }
}
`,
].join('\n');
/**
 * Closes each part whose rows all have a bound: what it gives and how far that may be off are settled,
 * whatever the others still need, so a part comes to the same with any other beside it. Those that are
 * never closed are for the host.
 */
export const CLOSE_PARTS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> labels: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> work: array<vec4f>;
/** Colours of a part with a row that has no bound, or that is for the host. */
@group(0) @binding(3) var<storage, read_write> parts: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> room: array<vec4f>;
/** Rows that may yet come to a bound, and rows that are still open. */
@group(0) @binding(5) var<storage, read_write> stats: array<atomic<u32>, 2>;
@compute @workgroup_size(64)
fn unbound(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.patches) { return; }
	let fails = u32(work[i].w) & ~u32(work[u.to + i].w);
	for (var c = 0u; c < 3u; c++) {
		if ((fails & (1u << c)) != 0u) { atomicOr(&parts[labels[i][c]], 1u << c); }
	}
}
@compute @workgroup_size(64)
fn closeRows(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.patches) { return; }
	var judged = u32(work[i].w);
	for (var c = 0u; c < 3u; c++) {
		if ((judged & (1u << c)) == 0u || (atomicLoad(&parts[labels[i][c]]) & (1u << c)) != 0u) { continue; }
		judged &= ~(1u << c);
		room[i][c] = work[u.from_ + i][c];
	}
	work[i].w = f32(judged);
	if (judged != 0u) { atomicAdd(&stats[1], 1u); }
}
@compute @workgroup_size(64)
fn leaveRows(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.patches) { return; }
	let judged = u32(work[i].w);
	for (var c = 0u; c < 3u; c++) {
		if ((judged & (1u << c)) != 0u) { atomicOr(&parts[labels[i][c]], 1u << c); }
	}
}
`,
].join('\n');

/** What holds a row that the device balanced to its budget. What the host sent is held already. */
export const HOLD_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> gives: array<vec4f>;
@group(0) @binding(3) var<storage, read> budget: array<vec4f>;
@group(0) @binding(4) var<storage, read> labels: array<vec4u>;
@group(0) @binding(5) var<storage, read> bad: array<u32>;
@group(0) @binding(6) var<storage, read_write> hold: array<vec4f>;
/** How far the logarithm of what a link gives may be from the balance in full, by the sum of both its rows. */
@group(0) @binding(7) var<storage, read_write> room: array<vec4f>;
@compute @workgroup_size(64)
fn holdRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	var sum = vec4f(0.);
	for (var e = rows[i]; e < rows[i + 1u]; e++) { sum += gives[e]; }
	var held = select(vec4f(1.), min(vec4f(1.), budget[i] / sum), sum > vec4f(0.));
	var most = room[i];
	for (var c = 0u; c < 3u; c++) {
		// Whatever else is here is written over.
		if ((bad[labels[i][c]] & (1u << c)) != 0u) { held[c] = 1.; most[c] = 0.; }
	}
	hold[i] = held;
	// What holding takes, and half the roundings of a link and of its hold: the other row has the rest.
	room[i] = most * 1.001 + 1.01 * (vec4f(1.) - held) + 2.5 * ${ULP};
}
`,
].join('\n');
export const GUARD_ROWS = [
	UNIFORM,
	COUNTS,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> counts: array<vec4u>;
@group(0) @binding(4) var<storage, read> steps: array<f32>;
@group(0) @binding(5) var<storage, read> hold: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> gives: array<vec4f>;
/** What a row gives, by how much that is not what it saw link by link, and what it saw. */
@group(0) @binding(7) var<storage, read_write> given: array<array<vec4f, 3>>;
@compute @workgroup_size(64)
fn guardRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	var row = array<vec4f, 3>(vec4f(0.), vec4f(0.), vec4f(0.));
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let own = vec4f(area(wide(counts[e]), steps[i]), 0.);
		let gone = gives[e] * min(hold[i], hold[links[e].y]);
		gives[e] = gone;
		row[0] += gone;
		row[1] += abs(gone - own);
		row[2] += own;
	}
	given[i] = row;
}
`,
].join('\n');

/**
 * The solve of `(I − K) x = b` with K = t · gives, where t is what a patch passes on over its area.
 * Vectors lie one after the other in `v`: t, b, the weight w, and two that take turns. Those of the
 * bound by patch are in `far`, which a solve has only while it runs: the most that the residual may
 * be, and two that take turns.
 */
export const SOLVE_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> pairs: array<vec2u>;
@group(0) @binding(3) var<storage, read> gives: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> v: array<vec4f>;
/** Greatest of: residual over weight, residual, x; rows that are not settled; q; w; bound; rows over theirs. */
@group(0) @binding(5) var<storage, read_write> stats: array<atomic<u32>, 8>;
@group(0) @binding(6) var<storage, read_write> far: array<vec4f>;
/** How far the logarithm of what a link gives may be from the balance in full, by the sum of both its rows. */
@group(0) @binding(7) var<storage, read> room: array<vec4f>;
/** A sum, that of the sizes of its terms, and the most that links which are off may add to it. */
struct Sums { s: vec3f, all: vec3f, off: vec3f, links: u32 }
fn roomOf(i: u32) -> vec3f { return select(room[i].xyz, vec3f(max(room[i].x, max(room[i].y, room[i].z))), u.spare1 == 1u); }
fn farSums(i: u32, from_: u32) -> Sums {
	var out = Sums(vec3f(0.), vec3f(0.), vec3f(0.), rows[i + 1u] - rows[i]);
	let own = roomOf(i);
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let j = pairs[e].y;
		let term = select(gives[e].xyz, gives[e].xxx, u.spare1 == 1u) * far[from_ + j].xyz;
		out.s += term;
		out.off += term * (own + roomOf(j));
	}
	return out;
}
fn sumsOf(i: u32, from_: u32) -> Sums {
	var out = Sums(vec3f(0.), vec3f(0.), vec3f(0.), rows[i + 1u] - rows[i]);
	let own = roomOf(i);
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let j = pairs[e].y;
		let term = select(gives[e].xyz, gives[e].xxx, u.spare1 == 1u) * v[from_ + j].xyz;
		out.s += term;
		out.all += abs(term);
		out.off += abs(term) * (own + roomOf(j));
	}
	return out;
}
/** What rounding may take from or add to a sum of so many terms, as a share of them all. */
fn slack(links: u32) -> f32 { return (f32(links) + 16.) * ${ULP}; }
/** The bits of floats from zero up are in their order; those of what is no number come last. */
fn greatest(at: u32, x: vec3f) {
	let bits = bitcast<vec3u>(x) & vec3u(0x7fffffffu);
	atomicMax(&stats[at], max(bits.x, max(bits.y, bits.z)));
}
@compute @workgroup_size(64) fn weighRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let term = v[i].xyz * sumsOf(i, u.from_).s;
	v[u.to + i] = vec4f(term, 0.);
	v[2u * u.patches + i] += vec4f(term, 0.);
}
@compute @workgroup_size(64) fn limitRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let w = v[2u * u.patches + i].xyz;
	let sums = sumsOf(i, 2u * u.patches);
	greatest(4u, v[i].xyz * (sums.s + 1.01 * sums.off) / w * (1. + slack(sums.links)));
	greatest(5u, w);
}
@compute @workgroup_size(64) fn stepRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	v[u.to + i] = vec4f(v[u.patches + i].xyz + v[i].xyz * sumsOf(i, u.from_).s, 0.);
}
@compute @workgroup_size(64) fn peakRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	if (id.x < u.patches) { greatest(2u, v[u.from_ + id.x].xyz); }
}
@compute @workgroup_size(64) fn lookRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let b = v[u.patches + i].xyz;
	let x = v[u.from_ + i].xyz;
	let sums = sumsOf(i, u.from_);
	let r = abs(b - x + v[i].xyz * sums.s);
	let most = (r + slack(sums.links) * (abs(b) + abs(x) + v[i].xyz * sums.all) + 1.01 * v[i].xyz * sums.off) * 1.000001;
	far[i] = vec4f(most, 0.);
	greatest(0u, most / v[2u * u.patches + i].xyz);
	greatest(1u, r);
	let dim = ${LOCAL_FLOOR} * bitcast<f32>(atomicLoad(&stats[2]));
	if (any(most > bitcast<f32>(u.spare2) * max(abs(x), vec3f(dim)))) { atomicAdd(&stats[3], 1u); }
}
// A bound patch by patch. The error is at most any z with z >= r + K z, where r is the most that the
// residual may be. The weight times the global bound is such a z, and each step from it is another,
// no greater: what is far from all residual and dim gets a bound of its own.
@compute @workgroup_size(64) fn boundStart(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	far[u.to + i] = vec4f(v[2u * u.patches + i].xyz * bitcast<f32>(u.spare0), 0.);
}
@compute @workgroup_size(64) fn boundRows(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let sums = farSums(i, u.from_);
	far[u.to + i] = vec4f((far[i].xyz + v[i].xyz * (sums.s + 1.01 * sums.off)) * (1. + slack(sums.links)), 0.);
}
@compute @workgroup_size(64) fn boundLook(${FOLDED}) {
	let id = vec2u(${PLACE}, 0u);
	let i = id.x;
	if (i >= u.patches) { return; }
	let z = far[u.from_ + i].xyz;
	greatest(6u, z);
	let x = v[u.to + i].xyz;
	let dim = ${LOCAL_FLOOR} * bitcast<f32>(atomicLoad(&stats[2]));
	if (any(z > bitcast<f32>(u.spare2) * max(abs(x), vec3f(dim)))) { atomicAdd(&stats[7], 1u); }
}
`,
].join('');
