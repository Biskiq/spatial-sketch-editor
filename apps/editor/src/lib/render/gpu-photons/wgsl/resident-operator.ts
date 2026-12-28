/**
 * G4 C1e · the D1 operator from rays that stay on the device: directed weights in whole steps, pairs
 * that either side saw, and the symmetric scaling that lets every patch give just what it saw
 * (`diffuse/balance.ts`). Sums of steps are integers and pairs are sorted by their patches, so
 * neither depends on which ray came first.
 */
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
fn emitRuns(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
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
fn pairKeys(@builtin(global_invocation_id) id: vec3u) {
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
fn countDigits(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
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
fn moveDigits(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) i: u32) {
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
fn scanUp(@builtin(workgroup_id) group: vec3u) {
	var sum = 0u;
	let first = ${BLOCK}u * group.x;
	for (var k = first; k < min(u.count, first + ${BLOCK}u); k++) { sum += levels[u.from_ + k]; }
	levels[u.to + group.x] = sum;
}
@compute @workgroup_size(1)
fn scanDown(@builtin(workgroup_id) group: vec3u) {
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
fn markLinks(@builtin(global_invocation_id) id: vec3u) {
	// One more than there are, so that it says how many links there are.
	if (id.x > u.count) { return; }
	marks[id.x] = 0u;
	if (id.x < u.count) { marks[id.x] = u32(begins(id.x)); }
}
@compute @workgroup_size(64)
fn listLinks(@builtin(global_invocation_id) id: vec3u) {
	if (id.x > u.count) { return; }
	if (id.x == u.count) { starts[marks[id.x]] = u.count; }
	else if (begins(id.x)) { starts[marks[id.x]] = id.x; }
}
`,
].join('\n');

/** Area that a link exchanges: what its row saw, and the mean of what both sides did. */
export const SUM_LINKS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> pairs: array<vec2u>;
@group(0) @binding(2) var<storage, read> runs: array<vec4u>;
@group(0) @binding(3) var<storage, read> starts: array<u32>;
/** Area of a patch that one step of weight stands for. */
@group(0) @binding(4) var<storage, read> steps: array<f32>;
@group(0) @binding(5) var<storage, read_write> links: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> own: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> mean: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> rows: array<atomic<u32>>;
struct Wide { low: vec3u, high: vec3u }
fn add(a: ptr<function, Wide>, b: vec3u) {
	let low = (*a).low + b;
	(*a).high += vec3u(low < b);
	(*a).low = low;
}
fn area(a: Wide, by: f32) -> vec3f { return (vec3f(a.high) * 4294967296. + vec3f(a.low)) * by; }
@compute @workgroup_size(64)
fn sumLinks(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	let first = starts[id.x];
	let key = pairs[first].x;
	let link = vec2u(key >> u.bits, key & ((1u << u.bits) - 1u));
	var seen = Wide();
	var heard = Wide();
	for (var e = first; e < starts[id.x + 1u]; e++) {
		let of_ = pairs[e].y;
		let weight = runs[of_ >> 1u].yzw;
		if ((of_ & 1u) == 0u) { add(&seen, weight); } else { add(&heard, weight); }
	}
	let a = area(seen, steps[link.x]);
	let b = area(heard, steps[link.y]);
	links[id.x] = link;
	own[id.x] = vec4f(a, 0.);
	mean[id.x] = vec4f(.5 * (a + b), 0.);
	atomicAdd(&rows[link.x], 1u);
}
`,
].join('\n');

/** What each row saw in all, which it is to give. */
export const SUM_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> own: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> budget: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> scale: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> logs: array<array<vec4f, 2>>;
@compute @workgroup_size(64)
fn sumRows(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	var sum = vec4f(0.);
	for (var e = rows[id.x]; e < rows[id.x + 1u]; e++) { sum += own[e]; }
	budget[id.x] = sum;
	scale[id.x] = select(vec4f(0.), vec4f(1.), sum > vec4f(0.));
	logs[id.x] = array<vec4f, 2>(vec4f(0.), vec4f(0.));
}
`,
].join('\n');

/**
 * One step towards \`s_i Σ_j M_ij s_j = a_i\` in the logarithms of \`s\`, where it is almost linear
 * with all its rates between 0 and 2. Half the step before goes along (heavy ball), tuned for rates
 * from \`SLOWEST\` up: that is some six times fewer steps than sweeps.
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
fn balanceRows(@builtin(global_invocation_id) id: vec3u) {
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
fn countParts(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	for (var c = 0u; c < 3u; c++) {
		if (budget[id.x][c] > 0.) { atomicAdd(&sizes[3u * labels[id.x][c] + c], 1u); }
	}
}
@compute @workgroup_size(64)
fn countOff(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	let there = isOff(id.x);
	for (var c = 0u; c < 3u; c++) {
		if (there[c] && !isFew(id.x, c)) { atomicAdd(&stats[0], 1u); }
	}
	// The last look is what \`markOff\` goes by.
	if (u.spare0 == 0u) { past[id.x] = logs[id.x][0]; }
}
@compute @workgroup_size(64)
fn markOff(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.patches) { return; }
	let there = isOff(id.x);
	for (var c = 0u; c < 3u; c++) {
		if (budget[id.x][c] > 0. && (there[c] || isFew(id.x, c))) { atomicOr(&bad[labels[id.x][c]], 1u << c); }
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
fn loudRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	let still = u32(off[i].w);
	let there = over(off[i], ${budget}) | over(logs[i][0] - past[i], ${rest});
	for (var c = 0u; c < 3u; c++) {
		if ((still & (1u << c)) == 0u && budget[i][c] > 0. && there[c]) { atomicOr(&loud[labels[i][c]], 1u << c); }
	}
}
@compute @workgroup_size(64)
fn stillRows(@builtin(global_invocation_id) id: vec3u) {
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
 * Which parts are, link for link and budget for budget, those of the assembly before: \`words\` has
 * for each patch the row that it was then, or none, then where the rows of then begin and their
 * links; \`old\` has the means of those links, then of each row its budget, its scales and what of it
 * was frozen. \`changed\` has a bit for each colour of a part that is not so, and after them a count.
 */
export const SAME_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> mean: array<vec4f>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> labels: array<vec4u>;
@group(0) @binding(6) var<storage, read> words: array<u32>;
@group(0) @binding(7) var<storage, read> old: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> changed: array<atomic<u32>>;
fn same(i: u32) -> u32 {
	let k = words[i];
	if (k == 0xffffffffu) { return 0u; }
	let begin = words[u.patches + k];
	let count = rows[i + 1u] - rows[i];
	if (words[u.patches + k + 1u] - begin != count || any(old[u.room + k] != budget[i])) { return 0u; }
	for (var e = 0u; e < count; e++) {
		let j = links[rows[i] + e].y;
		let then = begin + e;
		if (words[j] != words[u.patches + u.count + 1u + 2u * then + 1u] || any(old[then] != mean[rows[i] + e])) { return 0u; }
		// A neighbour that has lost its budget, or gained one, has left this part or joined it, though
		// this row reads as before.
		if (any((old[u.room + words[j]] > vec4f(0.)) != (budget[j] > vec4f(0.)))) { return 0u; }
	}
	return u32(old[u.room + 2u * u.count + k].w);
}
@compute @workgroup_size(64)
fn sameRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	let still = same(i);
	for (var c = 0u; c < 3u; c++) {
		if (budget[i][c] > 0. && (still & (1u << c)) == 0u) { atomicOr(&changed[labels[i][c]], 1u << c); }
	}
}
`,
].join('\n');

/** Gives the rows of parts that are unchanged the scales they had, and freezes them. */
export const START_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> labels: array<vec4u>;
@group(0) @binding(2) var<storage, read> words: array<u32>;
@group(0) @binding(3) var<storage, read> old: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> changed: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> scale: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> next: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> off: array<vec4f>;
@group(0) @binding(8) var<storage, read> budget: array<vec4f>;
@compute @workgroup_size(64)
fn startRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	let k = words[i];
	if (k == 0xffffffffu) { return; }
	var still = 0u;
	var held = scale[i];
	let kept = old[u.room + u.count + k];
	for (var c = 0u; c < 3u; c++) {
		// A row that has no budget now is in no part, whatever it was in.
		if (old[u.room + k][c] > 0. && budget[i][c] > 0. && (atomicLoad(&changed[labels[i][c]]) & (1u << c)) == 0u) {
			still |= 1u << c;
			held[c] = kept[c];
		}
	}
	if (still == 0u) { return; }
	for (var c = 0u; c < 3u; c++) { if (!(old[u.room + k][c] > 0.)) { held[c] = 0.; } }
	scale[i] = held;
	next[i] = held;
	off[i] = vec4f(0., 0., 0., f32(still));
	atomicAdd(&changed[4u * u.patches], 1u);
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
fn beginLabels(@builtin(global_invocation_id) id: vec3u) {
	if (id.x < u.patches) { next[id.x] = vec4u(id.x); }
}
@compute @workgroup_size(64)
fn labelRows(@builtin(global_invocation_id) id: vec3u) {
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

/** The links and budgets of parts that did not settle, for the host to balance. */
export const TAKE_OFF = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> mean: array<vec4f>;
@group(0) @binding(4) var<storage, read> budget: array<vec4f>;
@group(0) @binding(5) var<storage, read> labels: array<vec4u>;
@group(0) @binding(6) var<storage, read> bad: array<u32>;
@group(0) @binding(7) var<storage, read_write> used: array<atomic<u32>, 2>;
/** A link, its row, its patch with the colour above it, and its area; or a budget with no patch. */
@group(0) @binding(8) var<storage, read_write> found: array<vec4u>;
fn put(row: vec4u) {
	let n = atomicAdd(&used[0], 1u);
	if (n < u.room) { found[n] = row; }
}
@compute @workgroup_size(64)
fn takeOff(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	for (var c = 0u; c < 3u; c++) {
		if ((bad[labels[i][c]] & (1u << c)) == 0u || !(budget[i][c] > 0.)) { continue; }
		put(vec4u(0xffffffffu, i, c << 24u, bitcast<u32>(budget[i][c])));
		for (var e = rows[i]; e < rows[i + 1u]; e++) {
			let j = links[e].y;
			if (mean[e][c] > 0. && budget[j][c] > 0.) { put(vec4u(e, i, j | (c << 24u), bitcast<u32>(mean[e][c]))); }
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
fn giveLinks(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.count) { return; }
	// The same order for both directions of a link, so that both round alike.
	let link = links[id.x];
	gives[id.x] = mean[id.x] * (scale[min(link.x, link.y)] * scale[max(link.x, link.y)]);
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
fn putLinks(@builtin(workgroup_id) id: vec3u) {
	for (var k = 256u * id.x; k < min(u.count, 256u * id.x + 256u); k++) { gives[4u * put[k].x + put[k].y] = bitcast<f32>(put[k].z); }
}
`,
].join('\n');
/** Writes host-refined FP64 scales into the retained snapshot and freezes their settled channels. */
export const PUT_SCALES = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> put: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> scale: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> off: array<vec4f>;
@compute @workgroup_size(64)
fn putScales(@builtin(global_invocation_id) id: vec3u) {
	let k = id.x;
	if (k >= u.count) { return; }
	let head = put[2u * k];
	let vals = put[2u * k + 1u];
	let row = head.x;
	let mask = head.y;
	var s = scale[row];
	for (var c = 0u; c < 3u; c++) {
		if ((mask & (1u << c)) != 0u) { s[c] = bitcast<f32>(vals[c]); }
	}
	scale[row] = s;
	let bits = u32(off[row].w) | mask;
	off[row].w = f32(bits);
}
`,
].join('\n');
export const GUARD_ROWS = [
	UNIFORM,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> rows: array<u32>;
@group(0) @binding(2) var<storage, read> links: array<vec2u>;
@group(0) @binding(3) var<storage, read> budget: array<vec4f>;
@group(0) @binding(4) var<storage, read> own: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> gives: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> hold: array<vec4f>;
/** What a row gives, by how much that is not what it saw link by link, and what it saw. */
@group(0) @binding(7) var<storage, read_write> given: array<array<vec4f, 3>>;
@compute @workgroup_size(64)
fn holdRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	var sum = vec4f(0.);
	for (var e = rows[i]; e < rows[i + 1u]; e++) { sum += gives[e]; }
	hold[i] = select(vec4f(1.), min(vec4f(1.), budget[i] / sum), sum > vec4f(0.));
}
@compute @workgroup_size(64)
fn guardRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	var row = array<vec4f, 3>(vec4f(0.), vec4f(0.), vec4f(0.));
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let area = gives[e] * min(hold[i], hold[links[e].y]);
		gives[e] = area;
		row[0] += area;
		row[1] += abs(area - own[e]);
		row[2] += own[e];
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
struct Sums { s: vec3f, all: vec3f, links: u32 }
fn farSums(i: u32, from_: u32) -> Sums {
	var out = Sums(vec3f(0.), vec3f(0.), rows[i + 1u] - rows[i]);
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let area = select(gives[e].xyz, gives[e].xxx, u.spare1 == 1u);
		out.s += area * far[from_ + pairs[e].y].xyz;
	}
	return out;
}
fn sumsOf(i: u32, from_: u32) -> Sums {
	var out = Sums(vec3f(0.), vec3f(0.), rows[i + 1u] - rows[i]);
	for (var e = rows[i]; e < rows[i + 1u]; e++) {
		let area = select(gives[e].xyz, gives[e].xxx, u.spare1 == 1u);
		let x = v[from_ + pairs[e].y].xyz;
		out.s += area * x;
		out.all += area * abs(x);
	}
	return out;
}
/**
 * What rounding and device balance discrepancy may take from or add to a sum of so many terms, as
 * a share of them all: FP32 rounding to either neighbour (2^-23 per operation) plus the certified
 * balance perturbation bound (u.room) relative to the exact FP64 balanced operator.
 */
fn slack(links: u32) -> f32 { return (f32(links) + 16.) * 1.2e-7 + bitcast<f32>(u.room); }
/** The bits of floats from zero up are in their order; those of what is no number come last. */
fn greatest(at: u32, x: vec3f) {
	let bits = bitcast<vec3u>(x) & vec3u(0x7fffffffu);
	atomicMax(&stats[at], max(bits.x, max(bits.y, bits.z)));
}
@compute @workgroup_size(64) fn weighRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	let term = v[i].xyz * sumsOf(i, u.from_).s;
	v[u.to + i] = vec4f(term, 0.);
	v[2u * u.patches + i] += vec4f(term, 0.);
}
@compute @workgroup_size(64) fn limitRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	let w = v[2u * u.patches + i].xyz;
	let sums = sumsOf(i, 2u * u.patches);
	greatest(4u, v[i].xyz * sums.s / w * (1. + slack(sums.links)));
	greatest(5u, w);
}
@compute @workgroup_size(64) fn stepRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	v[u.to + i] = vec4f(v[u.patches + i].xyz + v[i].xyz * sumsOf(i, u.from_).s, 0.);
}
@compute @workgroup_size(64) fn peakRows(@builtin(global_invocation_id) id: vec3u) {
	if (id.x < u.patches) { greatest(2u, v[u.from_ + id.x].xyz); }
}
@compute @workgroup_size(64) fn lookRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	let b = v[u.patches + i].xyz;
	let x = v[u.from_ + i].xyz;
	let sums = sumsOf(i, u.from_);
	let r = abs(b - x + v[i].xyz * sums.s);
	let most = (r + slack(sums.links) * (abs(b) + abs(x) + v[i].xyz * sums.all)) * 1.000001;
	far[i] = vec4f(most, 0.);
	greatest(0u, most / v[2u * u.patches + i].xyz);
	greatest(1u, r);
	let dim = ${LOCAL_FLOOR} * bitcast<f32>(atomicLoad(&stats[2]));
	if (any(most > bitcast<f32>(u.spare2) * max(abs(x), vec3f(dim)))) { atomicAdd(&stats[3], 1u); }
}
// A bound patch by patch. The error is at most any z with z >= r + K z, where r is the most that the
// residual may be. The weight times the global bound is such a z, and each step from it is another,
// no greater: what is far from all residual and dim gets a bound of its own.
@compute @workgroup_size(64) fn boundStart(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	far[u.to + i] = vec4f(v[2u * u.patches + i].xyz * bitcast<f32>(u.spare0), 0.);
}
@compute @workgroup_size(64) fn boundRows(@builtin(global_invocation_id) id: vec3u) {
	let i = id.x;
	if (i >= u.patches) { return; }
	let sums = farSums(i, u.from_);
	far[u.to + i] = vec4f((far[i].xyz + v[i].xyz * sums.s) * (1. + slack(sums.links)), 0.);
}
@compute @workgroup_size(64) fn boundLook(@builtin(global_invocation_id) id: vec3u) {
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
