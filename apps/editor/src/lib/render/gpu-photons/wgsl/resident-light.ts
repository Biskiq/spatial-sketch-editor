/** G4 · kernels over the light of a solve, which stays on the GPU as exact 64-bit integers. */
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
@compute @workgroup_size(64) fn raise(
	@builtin(global_invocation_id) g: vec3u,
	@builtin(num_workgroups) nw: vec3u,
) {
	let idx = g.y * nw.x * 64u + g.x;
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
@compute @workgroup_size(64) fn tally(@builtin(global_invocation_id) g: vec3u) {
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
@compute @workgroup_size(64) fn spread(@builtin(global_invocation_id) g: vec3u) {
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

struct Page {
	cells: u32,
	lanes: u32,
	/** First value of the page that the lanes fill, and which of its lanes holds the power or NONE. */
	into: u32,
	power: u32,
	dark: f32,
	_p0: u32, _p1: u32, _p2: u32,
}
@group(0) @binding(0) var<uniform> pg: Page;
@group(0) @binding(1) var<storage, read> solved: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> peak: atomic<u32>;
@group(0) @binding(3) var<storage, read_write> page: array<f32>;

fn powerOf(cell: u32) -> f32 {
	let at = solved[pg.power * pg.cells + cell];
	return at.x + at.y;
}
@compute @workgroup_size(64) fn findPeak(@builtin(global_invocation_id) g: vec3u) {
	if (g.x < pg.cells) { atomicMax(&peak, bitcast<u32>(max(0., powerOf(g.x)))); }
}
/**
 * Rounds solved lanes into a page; a response is kept where its cell has power. The lane of the power
 * is among these, or already in the page.
 */
@compute @workgroup_size(64) fn fillPage(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= pg.cells) { return; }
	var lit = true;
	if (pg.power == 0xfffffffeu) {
		lit = page[g.x * ${PAGE.stride}u + ${PAGE.moments + 3}u] > 0.;
	} else if (pg.power != 0xffffffffu) {
		lit = powerOf(g.x) > pg.dark * bitcast<f32>(atomicLoad(&peak));
	}
	for (var l = 0u; l < pg.lanes; l++) {
		let value = solved[l * pg.cells + g.x];
		page[g.x * ${PAGE.stride}u + pg.into + l] = select(0., value.x + value.y, lit);
	}
}

struct Squares { cells: u32, lanes: u32, oneBits: u32, _p0: u32 }
@group(0) @binding(0) var<uniform> sq: Squares;
@group(0) @binding(1) var<storage, read> squared: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> squareSums: array<vec2f>;

/** Area times square of each lane, over all cells. */
@compute @workgroup_size(64) fn squares(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= sq.lanes) { return; }
	let one = bitcast<f32>(sq.oneBits);
	var sum = vec2f(0.);
	for (var i = 0u; i < sq.cells; i++) {
		let v = squared[g.x * sq.cells + i];
		sum = dfAdd(sum, dfMul(areas[i].xy, dfMul(v, v, one), one), one);
	}
	squareSums[g.x] = sum;
}

@group(0) @binding(4) var<storage, read> shown: array<f32>;
/** The same of values as \`blend\` leaves them: three a cell. */
@compute @workgroup_size(64) fn squaresOfAll(@builtin(global_invocation_id) g: vec3u) {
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
@group(0) @binding(1) var<storage, read> pageIn: array<f32>;
@group(0) @binding(2) var<storage, read_write> irradiance: array<f32>;

/** Adds three values a cell of one source, from \`lane\` on, to those of all. */
@compute @workgroup_size(64) fn blend(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= bl.cells) { return; }
	for (var c = 0u; c < 3u; c++) {
		irradiance[3u * g.x + c] += bl.gain * pageIn[g.x * ${PAGE.stride}u + bl.lane + c];
	}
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
@compute @workgroup_size(64) fn show(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= sh.cells) { return; }
	let row = viewCells[g.x].x;
	let o = sh.cellsAt + g.x;
	// Where no light is spread into wavelengths, the bands have no room, and something else lies there.
	let banded = viewCells[g.x].z >= ${CELL.bands}u;
	var held = patchLight[o];
	if (sh.first == 1u) { held = vec4f(0., 0., 0., f32(viewCells[g.x].z)); }
	if (row != 0xffffffffu) {
		let at = row * ${PAGE.stride}u;
		let m = at + ${PAGE.moments}u;
		if (viewCells[g.x].y == 1u) {
			// An uncoupled matte surface shows the irradiance itself.
			let seen = vec3f(pageIn[at + 3u], pageIn[at + 4u], pageIn[at + 5u]);
			let whole = vec3f(pageIn[at], pageIn[at + 1u], pageIn[at + 2u]);
			held += vec4f(sh.gain * matteRho[g.x].xyz * (whole - seen), 0.);
		} else {
			held += vec4f(sh.gain * vec3f(pageIn[m], pageIn[m + 1u], pageIn[m + 2u]), 0.);
		}
		for (var q = 0u; banded && q < 9u; q++) {
			var add = vec4f(0.);
			for (var k = 0u; k < 4u; k++) {
				add[k] = sh.gain * bandWorth[(4u * q + k) / 3u] * pageIn[m + 4u + 4u * q + k];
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
