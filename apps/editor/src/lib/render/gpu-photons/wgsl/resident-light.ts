/** G4 · kernels over the light of a solve, which stays on the GPU as exact 64-bit integers. */
import { FOLDED, PLACE } from '../../gpu-view/folding';
import { CELL } from '../../gpu-view/receiver-pack';

/** Values of a cell that its response takes: three moments, its power, and twelve bands of three. */
export const MOMENT_LANES = 40;
/**
 * What a solved page holds of a cell: irradiance, the part that eye paths sample, the moments, and the
 * mean radiance that the sampled part has the cell show.
 */
export const PAGE = {
	field: 0,
	seen: 3,
	moments: 6,
	shown: 6 + MOMENT_LANES,
	stride: 9 + MOMENT_LANES,
} as const;
/** Numbers of an entry of `Listed`, and of what is known of the power of a part. */
export const LISTED = 4;
export const POWER_WORDS = 3;
/** Least power of a cell, as a share of the brightest, for its response to be shown. */
export const DARK_POWER = 1e-9;

const DF = /* wgsl */ `
// A one that the compiler does not know keeps it from simplifying the error terms away.
fn twoSum(a: f32, b: f32, one: f32) -> vec2f {
	let s = fma(a, one, b);
	let bb = fma(s, one, -a);
	let aa = fma(s, one, -bb);
	return vec2f(s, fma(a, one, -aa) + fma(b, one, -bb));
}
fn quickTwoSum(a: f32, b: f32, one: f32) -> vec2f {
	let s = fma(a, one, b);
	return vec2f(s, fma(b, one, -(fma(s, one, -a))));
}
fn dfAdd(a: vec2f, b: vec2f, one: f32) -> vec2f {
	let s = twoSum(a.x, b.x, one);
	let t = twoSum(a.y, b.y, one);
	let c = quickTwoSum(s.x, fma(s.y, one, t.x), one);
	return quickTwoSum(c.x, fma(c.y, one, t.y), one);
}
fn dfMul(a: vec2f, b: vec2f, one: f32) -> vec2f {
	let p = a.x * b.x;
	return quickTwoSum(p, fma(a.x, b.x, -p) + fma(a.x, b.y, a.y * b.x), one);
}
fn dfOfWord(x: u32, one: f32) -> vec2f {
	return quickTwoSum(f32(x >> 16u) * 65536., f32(x & 0xffffu), one);
}
/** The signed 64-bit integer of two words. */
fn dfOf(lo_: u32, hi_: u32, one: f32) -> vec2f {
	var lo = lo_;
	var hi = hi_;
	let negative = (hi & 0x80000000u) != 0u;
	if (negative) {
		lo = ~lo + 1u;
		hi = ~hi + select(0u, 1u, lo == 0u);
	}
	let sum = dfAdd(4294967296. * dfOfWord(hi, one), dfOfWord(lo, one), one);
	return select(sum, -sum, negative);
}
`;

export const RESIDENT_LIGHT_WGSL = /* wgsl */ `
${DF}

struct Raise {
	cells: u32,
	lanes: u32,
	/** Where the light begins, in words, and how far apart replicates, cells and lanes are, in values. */
	at: u32,
	replicates: u32,
	perReplicate: u32,
	perCell: u32,
	/** First lane that it is added to. */
	into: u32,
	/** 1: divide by the area of the cell. */
	overArea: u32,
	oneBits: u32,
	_p0: u32, _p1: u32, _p2: u32,
	/** What a replicate counts for: two at a time, each a pair. */
	weights: array<vec4f, 4>,
}
@group(0) @binding(0) var<uniform> ra: Raise;
@group(0) @binding(1) var<storage, read> light: array<u32>;
/** Area of each cell and one over it. */
@group(0) @binding(2) var<storage, read> areas: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> lanes: array<vec2f>;

/** Adds light to lanes of densities, weighing each replicate. */
@compute @workgroup_size(64) fn raise(${FOLDED}) {
	let idx = ${PLACE};
	if (idx >= ra.cells * ra.lanes) { return; }
	let one = bitcast<f32>(ra.oneBits);
	let lane = idx / ra.cells;
	let cell = idx - lane * ra.cells;
	var sum = vec2f(0.);
	for (var r = 0u; r < ra.replicates; r++) {
		let k = ra.at + 2u * (r * ra.perReplicate + cell * ra.perCell + lane);
		if ((light[k] | light[k + 1u]) == 0u) { continue; }
		let pair = ra.weights[r >> 1u];
		let weight = select(pair.xy, pair.zw, (r & 1u) == 1u);
		sum = dfAdd(sum, dfMul(dfOf(light[k], light[k + 1u], one), weight, one), one);
	}
	if (ra.overArea == 1u) { sum = dfMul(sum, areas[cell].zw, one); }
	let o = (ra.into + lane) * ra.cells + cell;
	lanes[o] = dfAdd(lanes[o], sum, one);
}

struct Tally {
	slots: u32,
	replicates: u32,
	at: u32,
	perReplicate: u32,
	/** 1: times the area of the cell. */
	timesArea: u32,
	oneBits: u32,
	/** 1: beside what is there already. */
	more: u32,
	_p0: u32,
	/** What a value of each channel is worth, a pair each. */
	weights: array<vec4f, 2>,
}
@group(0) @binding(0) var<uniform> ta: Tally;
/** Of each slot its first cell in the list after them, how many, its channel, its objective and a weight. */
@group(0) @binding(3) var<storage, read> slots: array<u32>;
@group(0) @binding(4) var<storage, read_write> tallies: array<vec2f>;

/** What the cells of a slot hold together, of every replicate. */
@compute @workgroup_size(64) fn tally(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= ta.slots * ta.replicates) { return; }
	let one = bitcast<f32>(ta.oneBits);
	let slot = g.x / ta.replicates;
	let r = g.x - slot * ta.replicates;
	let first = slots[6u * slot];
	let count = slots[6u * slot + 1u];
	let channel = slots[6u * slot + 2u];
	var sum = vec2f(0.);
	for (var i = 0u; i < count; i++) {
		let cell = slots[first + i];
		let k = ta.at + 2u * ((r * ta.perReplicate + cell) * 3u + channel);
		if ((light[k] | light[k + 1u]) == 0u) { continue; }
		var value = dfOf(light[k], light[k + 1u], one);
		if (ta.timesArea == 1u) { value = dfMul(value, areas[cell].xy, one); }
		sum = dfAdd(sum, value, one);
	}
	let pair = ta.weights[channel >> 1u];
	sum = dfMul(sum, select(pair.xy, pair.zw, (channel & 1u) == 1u), one);
	if (ta.more == 1u) { sum = dfAdd(tallies[g.x], sum, one); }
	tallies[g.x] = sum;
}

struct Spread {
	slots: u32,
	replicates: u32,
	/** Where the slots and the objectives of this source begin. */
	slotsAt: u32,
	scalesAt: u32,
	/** 1: the size of its means counts too. */
	scaled: u32,
	oneBits: u32,
	/** One over the replicates, and over them times one fewer. */
	each: f32,
	pairs: f32,
}
@group(0) @binding(0) var<uniform> sp: Spread;
@group(0) @binding(1) var<storage, read> tallied: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> variances: array<f32>;
@group(0) @binding(5) var<storage, read_write> scales: array<atomic<u32>>;

/** Adds the variance of the mean of each slot, and finds the largest mean of each objective. */
@compute @workgroup_size(64) fn spread(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= sp.slots) { return; }
	let one = bitcast<f32>(sp.oneBits);
	let row = 6u * g.x;
	let weight = vec2f(bitcast<f32>(slots[row + 4u]), bitcast<f32>(slots[row + 5u]));
	var mean = vec2f(0.);
	for (var r = 0u; r < sp.replicates; r++) {
		mean = dfAdd(mean, tallied[g.x * sp.replicates + r], one);
	}
	mean *= sp.each;
	var squares = 0.;
	for (var r = 0u; r < sp.replicates; r++) {
		let off = dfAdd(tallied[g.x * sp.replicates + r], -mean, one);
		let own = (off.x + off.y) * weight.x;
		squares += own * own;
	}
	variances[sp.slotsAt + g.x] += squares * sp.pairs;
	let objective = slots[row + 3u];
	if (sp.scaled == 1u && objective != 0xffffffffu) {
		let size = dfMul(mean, weight, one);
		atomicMax(&scales[sp.scalesAt + objective], bitcast<u32>(abs(size.x + size.y)));
	}
}

struct Digest {
	cells: u32,
	lanes: u32,
	/** Where the light begins, in words, and how far apart replicates and cells are, in values. */
	at: u32,
	replicates: u32,
	perReplicate: u32,
	perCell: u32,
	/** Which light this is, and where the digests of its parts begin. */
	kind: u32,
	into: u32,
}
@group(0) @binding(0) var<uniform> di: Digest;
/** Of each cell its part, and its place in that. */
@group(0) @binding(4) var<storage, read> inPart: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> digests: array<atomic<u32>>;

/** Mixes four words so that no two inputs have one outcome (pcg4d, twice over). */
fn stir(v_: vec4u) -> vec4u {
	var v = v_;
	for (var k = 0u; k < 2u; k++) {
		v = v * 1664525u + 1013904223u;
		v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
		v ^= v >> vec4u(16u);
		v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
	}
	return v;
}
/** Adds the light of each cell to the digest of its part, whatever the order. Word 4 is an exact nonzero flag. */
@compute @workgroup_size(64) fn digest(${FOLDED}) {
	let cell = ${PLACE};
	if (cell >= di.cells) { return; }
	let own = inPart[cell];
	var sum = vec4u(0u);
	var nonzero = false;
	for (var r = 0u; r < di.replicates; r++) {
		for (var lane = 0u; lane < di.lanes; lane++) {
			let k = di.at + 2u * (r * di.perReplicate + cell * di.perCell + lane);
			let value = vec2u(light[k], light[k + 1u]);
			if ((value.x | value.y) == 0u) { continue; }
			nonzero = true;
			sum += stir(vec4u(value, own.y, (di.kind << 16u) + r * di.lanes + lane));
		}
	}
	let o = di.into + 5u * own.x;
	for (var w = 0u; w < 4u; w++) { if (sum[w] != 0u) { atomicAdd(&digests[o + w], sum[w]); } }
	if (nonzero) { atomicOr(&digests[o + 4u], 1u); }
}

struct Pick { cells: u32, lanes: u32, picked: u32, _p0: u32 }
@group(0) @binding(0) var<uniform> pk: Pick;
@group(0) @binding(1) var<storage, read> allLanes: array<vec2f>;
@group(0) @binding(4) var<storage, read> pickedCells: array<u32>;
@group(0) @binding(3) var<storage, read_write> someLanes: array<vec2f>;
/** Lanes of some cells alone. */
@compute @workgroup_size(64) fn pick(${FOLDED}) {
	let idx = ${PLACE};
	if (idx >= pk.picked * pk.lanes) { return; }
	let lane = idx / pk.picked;
	someLanes[idx] = allLanes[lane * pk.cells + pickedCells[idx - lane * pk.picked]];
}

struct Page {
	/** How many cells are listed, and the stride of the lanes that they come from. */
	cells: u32,
	lanes: u32,
	/** First value of the page that the lanes fill, and which of its lanes holds the power or NONE. */
	into: u32,
	power: u32,
	dark: f32,
	stride: u32,
	_p1: u32, _p2: u32,
}
@group(0) @binding(0) var<uniform> pg: Page;
@group(0) @binding(1) var<storage, read> solved: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> peak: atomic<u32>;
@group(0) @binding(3) var<storage, read_write> page: array<f32>;
/** Where a cell is among the lanes, its row of the page, its part. */
@group(0) @binding(4) var<storage, read> listed: array<vec4u>;
/** Of each part the most power of a cell, the most of one that counts as dark, and the least of any other, inverted. */
@group(0) @binding(5) var<storage, read_write> powers: array<atomic<u32>>;

fn powerOf(cell: u32) -> f32 {
	let at = solved[pg.power * pg.stride + cell];
	return at.x + at.y;
}
@compute @workgroup_size(64) fn findPeak(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pg.cells) { return; }
	let own = listed[g.x];
	let power = bitcast<u32>(max(0., powerOf(own.x)));
	atomicMax(&peak, power);
	atomicMax(&powers[${POWER_WORDS}u * own.z], power);
}
/**
 * Rounds solved lanes into a page; a response is kept where its cell has power. The lane of the power
 * is among these, or already in the page.
 */
@compute @workgroup_size(64) fn fillPage(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pg.cells) { return; }
	let own = listed[g.x];
	let row = own.y * ${PAGE.stride}u;
	var lit = true;
	if (pg.power == 0xfffffffeu) {
		lit = page[row + ${PAGE.moments + 3}u] > 0.;
	} else if (pg.power != 0xffffffffu) {
		let power = max(0., powerOf(own.x));
		lit = power > pg.dark * bitcast<f32>(atomicLoad(&peak));
		if (lit) { atomicMax(&powers[${POWER_WORDS}u * own.z + 2u], ~bitcast<u32>(power)); }
		else { atomicMax(&powers[${POWER_WORDS}u * own.z + 1u], bitcast<u32>(power)); }
	}
	for (var l = 0u; l < pg.lanes; l++) {
		let value = solved[l * pg.stride + own.x];
		page[row + pg.into + l] = select(0., value.x + value.y, lit);
	}
}

/** A page is two runs of rows, the first of which may be that of an earlier World. */
@group(0) @binding(1) var<storage, read> pageIn: array<f32>;
@group(0) @binding(7) var<storage, read> pageBefore: array<f32>;
/** Of each cell its row in the first run, with the highest bit set in the second; all bits for a dark one. */
@group(0) @binding(6) var<storage, read> places: array<u32>;
fn valueAt(place: u32, lane: u32) -> f32 {
	if (place == 0xffffffffu) { return 0.; }
	if ((place & 0x80000000u) != 0u) { return pageIn[(place & 0x7fffffffu) * ${PAGE.stride}u + lane]; }
	return pageBefore[place * ${PAGE.stride}u + lane];
}

struct Carry { rows: u32, _p0: u32, _p1: u32, _p2: u32 }
@group(0) @binding(0) var<uniform> ca: Carry;
/** Takes over values of an earlier World: by row where they were, and which groups of lanes. */
@compute @workgroup_size(64) fn carry(${FOLDED}) {
	let id = ${PLACE};
	if (id >= ca.rows) { return; }
	let own = listed[id];
	for (var l = 0u; l < ${PAGE.stride}u; l++) {
		let group = select(select(1u, 2u, l >= ${PAGE.moments}u), 4u, l >= ${PAGE.shown}u);
		if ((own.z & group) != 0u) { page[own.x * ${PAGE.stride}u + l] = valueAt(own.y, l); }
	}
}

struct Squares { cells: u32, lanes: u32, oneBits: u32, parts: u32 }
@group(0) @binding(0) var<uniform> sq: Squares;
@group(0) @binding(1) var<storage, read> squared: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> squareSums: array<vec2f>;
/** Where the cells of each part begin, and after the last one end; then of each where it is among the lanes and in all. */
@group(0) @binding(4) var<storage, read> partCells: array<u32>;

/** Area times square over all lanes, of the cells of each part. */
@compute @workgroup_size(64) fn squares(${FOLDED}) {
	let part = ${PLACE};
	if (part >= sq.parts) { return; }
	let one = bitcast<f32>(sq.oneBits);
	var sum = vec2f(0.);
	for (var k = partCells[part]; k < partCells[part + 1u]; k++) {
		let own = sq.parts + 1u + 2u * k;
		let area = areas[partCells[own + 1u]].xy;
		for (var l = 0u; l < sq.lanes; l++) {
			let v = squared[l * sq.cells + partCells[own]];
			sum = dfAdd(sum, dfMul(area, dfMul(v, v, one), one), one);
		}
	}
	squareSums[part] = sum;
}

@group(0) @binding(4) var<storage, read> shown: array<f32>;
/** The same of values as \`blend\` leaves them: three a cell. */
@compute @workgroup_size(64) fn squaresOfAll(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= sq.lanes) { return; }
	let one = bitcast<f32>(sq.oneBits);
	var sum = vec2f(0.);
	for (var i = 0u; i < sq.cells; i++) {
		let v = vec2f(shown[3u * i + g.x], 0.);
		sum = dfAdd(sum, dfMul(areas[i].xy, dfMul(v, v, one), one), one);
	}
	squareSums[g.x] = sum;
}

struct Blend { cells: u32, gain: f32, lane: u32, _p0: u32 }
@group(0) @binding(0) var<uniform> bl: Blend;
@group(0) @binding(2) var<storage, read_write> irradiance: array<f32>;

/** Adds three values a cell of one source, from \`lane\` on, to those of all. */
@compute @workgroup_size(64) fn blend(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= bl.cells) { return; }
	let place = places[g.x];
	if (place == 0xffffffffu) { return; }
	for (var c = 0u; c < 3u; c++) { irradiance[3u * g.x + c] += bl.gain * valueAt(place, bl.lane + c); }
}

struct Show { cells: u32, gain: f32, first: u32, cellsAt: u32, bandsAt: u32, _p0: u32, _p1: u32, _p2: u32 }
@group(0) @binding(0) var<uniform> sh: Show;
/** Of each cell of the view its row, 1 when it is matte, and then what it reflects over pi. */
@group(0) @binding(2) var<storage, read> viewCells: array<vec4u>;
@group(0) @binding(3) var<storage, read> matteRho: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> patchLight: array<vec4f>;
/** One over the chance of each band, four at a time. */
@group(0) @binding(5) var<storage, read> bandWorth: array<f32>;

/** Adds one source to the cells of a view, in the layout that eye paths read. */
@compute @workgroup_size(64) fn show(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= sh.cells) { return; }
	let row = viewCells[g.x].x;
	let o = sh.cellsAt + g.x;
	// Where no light is spread into wavelengths, the bands have no room, and something else lies there.
	let banded = viewCells[g.x].z >= ${CELL.bands}u;
	var held = patchLight[o];
	if (sh.first == 1u) { held = vec4f(0., 0., 0., f32(viewCells[g.x].z)); }
	if (row != 0xffffffffu) {
		let at = places[row];
		let m = ${PAGE.moments}u;
		if (viewCells[g.x].y == 1u) {
			// An uncoupled matte surface shows the irradiance itself.
			let seen = vec3f(valueAt(at, 3u), valueAt(at, 4u), valueAt(at, 5u));
			let whole = vec3f(valueAt(at, 0u), valueAt(at, 1u), valueAt(at, 2u));
			held += vec4f(sh.gain * matteRho[g.x].xyz * (whole - seen), 0.);
		} else {
			held += vec4f(sh.gain * vec3f(valueAt(at, m), valueAt(at, m + 1u), valueAt(at, m + 2u)), 0.);
		}
		for (var q = 0u; banded && q < 9u; q++) {
			var add = vec4f(0.);
			for (var k = 0u; k < 4u; k++) {
				add[k] = sh.gain * bandWorth[(4u * q + k) / 3u] * valueAt(at, m + 4u + 4u * q + k);
			}
			let b = sh.bandsAt + 9u * g.x + q;
			if (sh.first == 1u) { patchLight[b] = add; } else { patchLight[b] += add; }
		}
	} else if (banded && sh.first == 1u) {
		for (var q = 0u; q < 9u; q++) { patchLight[sh.bandsAt + 9u * g.x + q] = vec4f(0.); }
	}
	patchLight[o] = held;
}
`;
