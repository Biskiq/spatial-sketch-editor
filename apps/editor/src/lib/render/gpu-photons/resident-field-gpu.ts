/**
 * G4 CP3B · GPU-resident 64-bit signed integer field operations on the Canvas device.
 *
 * Keeps per-source leaf accumulators (`accumLeaf`), separable U-moment/band accumulators
 * (`accumU`), and per-root 64-bit spatial dependency notes (`notesOut`) resident on the
 * Canvas GPU across prefix -> final milestones, incremental geometric/material repairs
 * (`sum - old + new`), and retained exact-key Undo without routine bulk CPU readbacks.
 *
 * All GPU-side accumulation uses exact two-word signed 64-bit integer arithmetic
 * (`lo: u32`, `hi: i32` in two's complement) matching `g4/resident-pages.ts` bit-for-bit.
 */
import { FOLDED, folded, groupsOf, PLACE } from '../gpu-view/folding';
import {
	evaluateAdaptivePageSplits,
	limbsToSigned,
	packTelescopingSparseDeltas,
	type AdaptivePageDecision,
	type ResidentPageDirectory,
} from '../g4/resident-pages';
export {
	evaluateAdaptivePageSplits,
	packTelescopingSparseDeltas,
	type AdaptivePageDecision,
	type ResidentPageDirectory,
};
import { NOTE_LEAVES, NOTE_MANY_LEAVES } from './wgsl/resident-photons';
import { NOTE_LEAF_MASK } from './wgsl/scored-counts';
import type { OpticalCapacity } from '../optics/capacity';
import {
	hasRoom,
	MAP_READ,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import type { KeptLight, PackedRows } from '../g4/solve-help';

export type { PackedRows };

/** One root in this many is dirty after a small edit, or fewer. */
const FEW_DIRTY = 16;

/**
 * WGSL compute suite for GPU-resident 64-bit field maintenance:
 * 1. `addSparseLeafI64`: atomically folds signed 64-bit `(lo, hi)` sparse leaf deltas
 *    (from planar-word telescoping partitions or undecided CPU roots) into `accumLeaf`.
 * 2. `addSparseUI64`: atomically folds signed 64-bit `(lo, hi)` sparse U-moment/band
 *    deltas into `accumU`.
 * 3. `filterDirtyNotes`: compacts root indices whose 64-bit spatial dependency note
 *    intersects a conservative `old ∪ new ∪ swept` change mask `(maskLo, maskHi)`.
 * 4. `reduceDomains`: adds the leaves of every domain, per replicate, as the exact integers they are.
 *    A leaf is never rounded on its way: nothing that a leaf holds can be lost to its domain.
 */
export const RESIDENT_FIELD_OPS_WGSL = /* wgsl */ `
struct SparseUniforms {
	count: u32,
	leafCount: u32,
	stride: u32,
	extra: u32,
}

@group(0) @binding(0) var<uniform> su: SparseUniforms;
/** Packed sparse entries: 4 u32 per entry: [slotIndex, lo, hi, unused]. */
@group(0) @binding(1) var<storage, read> sparseEntries: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> targetI64: array<atomic<u32>>;

fn atomicAddI64Target(base: u32, dLo: u32, dHi: u32) {
	if (dLo == 0u && dHi == 0u) { return; }
	let oldLo = atomicAdd(&targetI64[base], dLo);
	let carry = select(0u, 1u, (oldLo + dLo) < oldLo);
	let hiDelta = dHi + carry;
	if (hiDelta != 0u) {
		atomicAdd(&targetI64[base + 1u], hiDelta);
	}
}

@compute @workgroup_size(64) fn addSparseI64(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= su.count) { return; }
	let entry = sparseEntries[g.x];
	let slot = entry.x;
	if (slot >= su.stride) { return; }
	atomicAddI64Target(slot * 2u, entry.y, entry.z);
}

struct FilterUniforms {
	rootCount: u32,
	maskLo: u32,
	maskHi: u32,
	maxDirty: u32,
	noteOffset: u32,
	leafCount: u32,
	_p1: u32,
	_p2: u32,
}

@group(0) @binding(0) var<uniform> fu: FilterUniforms;
@group(0) @binding(1) var<storage, read> notesIn: array<vec4u>;
/** Word 0 is total dirty count; words 1..maxDirty hold dirty root local indices. */
@group(0) @binding(2) var<storage, read_write> dirtyOut: array<atomic<u32>>;
/** Where every receiver of the notes is now and in which page, or NOWHERE. */
@group(0) @binding(3) var<storage, read> leafNow: array<vec2u>;

const NOWHERE = 0xffffffffu;
fn lostItsPlace(lit: vec4u) -> bool {
	if (fu.leafCount == 0u) { return false; }
	if (lit.x == ${NOTE_MANY_LEAVES}u) { return true; }
	for (var k = 0u; k < ${NOTE_LEAVES}u; k++) {
		let leaf = lit[k] & ${NOTE_LEAF_MASK}u;
		if (leaf < fu.leafCount && leafNow[leaf].x == NOWHERE) { return true; }
	}
	return false;
}

@compute @workgroup_size(64) fn filterDirtyNotes(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= fu.rootCount) { return; }
	let n = notesIn[2u * (fu.noteOffset + g.x)];
	let alwaysDirty = (n.x == 0xffffffffu) && (n.y == 0xffffffffu);
	if (
		!alwaysDirty && (n.x & fu.maskLo) == 0u && (n.y & fu.maskHi) == 0u &&
		!lostItsPlace(notesIn[2u * (fu.noteOffset + g.x) + 1u])
	) { return; }
	let pos = atomicAdd(&dirtyOut[0u], 1u);
	if (pos < fu.maxDirty) {
		atomicStore(&dirtyOut[1u + pos], g.x);
	}
}

struct ScatterNoteUniforms {
	count: u32,
	dstOffset: u32,
	srcOffset: u32,
	_p0: u32,
}

@group(0) @binding(0) var<uniform> snu: ScatterNoteUniforms;
@group(0) @binding(1) var<storage, read> srcNotes: array<vec4u>;
@group(0) @binding(2) var<storage, read> dirtyIdxIn: array<u32>;
@group(0) @binding(3) var<storage, read_write> dstNotes: array<vec4u>;

@compute @workgroup_size(64) fn scatterNotes(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= snu.count) { return; }
	let dst = snu.dstOffset + dirtyIdxIn[g.x];
	dstNotes[2u * dst] = srcNotes[2u * (snu.srcOffset + g.x)];
	dstNotes[2u * dst + 1u] = srcNotes[2u * (snu.srcOffset + g.x) + 1u];
}

struct CarryUniforms {
	rows: u32, blocks: u32, words: u32, srcRows: u32,
	srcBase: u32, srcStride: u32, dstBase: u32, dstStride: u32,
	/** Words at the end of a row that may be left as they were. */
	loose: u32, _p0: u32, _p1: u32, _p2: u32,
}

/**
 * Rows of whole numbers, moved from where a row was to where it is now. A row that is new starts from
 * nothing. One that is nowhere now has to be empty: whatever is left in it is counted as lost.
 */
@group(0) @binding(0) var<uniform> ca: CarryUniforms;
@group(0) @binding(1) var<storage, read> carryFrom: array<u32>;
@group(0) @binding(2) var<storage, read_write> carryTo: array<u32>;
@group(0) @binding(3) var<storage, read> rowNow: array<u32>;
@group(0) @binding(4) var<storage, read_write> lostRows: array<atomic<u32>>;

@compute @workgroup_size(64) fn carryRows(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= ca.srcRows) { return; }
	let now = rowNow[g.x];
	for (var b = 0u; b < ca.blocks; b++) {
		let src = ca.srcBase + b * ca.srcStride + g.x * ca.words;
		let dst = ca.dstBase + b * ca.dstStride + now * ca.words;
		var left = 0u;
		for (var k = 0u; k < ca.words; k++) {
			let word = carryFrom[src + k];
			if (k < ca.words - ca.loose) { left |= word; }
			if (now < ca.rows) { carryTo[dst + k] = word; }
		}
		if (now >= ca.rows && left != 0u) { atomicAdd(&lostRows[0u], 1u); }
	}
}

struct RenameUniforms { notes: u32, casters: u32, leaves: u32, _p0: u32 }
@group(0) @binding(0) var<uniform> re: RenameUniforms;
@group(0) @binding(1) var<storage, read_write> renamed: array<vec4u>;
@group(0) @binding(2) var<storage, read> leafNames: array<vec2u>;
@group(0) @binding(3) var<storage, read> casterNames: array<u32>;
fn casterNow(c: u32) -> u32 {
	if (c >= re.casters) { return 0xffffu; }
	return min(0xffffu, casterNames[c]);
}
@compute @workgroup_size(64) fn renameNotes(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= re.notes) { return; }
	let n = renamed[2u * g.x].w;
	renamed[2u * g.x].w = casterNow(n & 0xffffu) | (casterNow(n >> 16u) << 16u);
	var lit = renamed[2u * g.x + 1u];
	for (var k = 0u; k < ${NOTE_LEAVES}u; k++) {
		// A cell keeps the channels that were noted of it under its new name.
		let leaf = lit[k] & ${NOTE_LEAF_MASK}u;
		if (leaf < re.leaves) {
			let now = leafNames[leaf].x;
			lit[k] = select(now | (lit[k] & ~${NOTE_LEAF_MASK}u), now, now == NOWHERE);
		}
	}
	renamed[2u * g.x + 1u] = lit;
}

struct MaximaUniforms {
	notesPerReplicate: u32,
	replicates: u32,
	casterCount: u32,
	metaStride: u32,
	casterBase: u32,
	_p0: u32,
	_p1: u32,
	_p2: u32,
}

@group(0) @binding(0) var<uniform> mu: MaximaUniforms;
@group(0) @binding(1) var<storage, read> notesOf: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> metaOf: array<atomic<u32>>;

@compute @workgroup_size(64) fn clearMaxima(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= mu.replicates * mu.casterCount * 2u) { return; }
	let slot = g.x % (mu.casterCount * 2u);
	let r = g.x / (mu.casterCount * 2u);
	atomicStore(&metaOf[r * mu.metaStride + mu.casterBase + 4u * slot + 3u], 0u);
}
/** Positive floats are in the order of their bits. */
@compute @workgroup_size(64) fn recastMaxima(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= mu.notesPerReplicate) { return; }
	for (var r = 0u; r < mu.replicates; r++) {
		let n = notesOf[2u * (r * mu.notesPerReplicate + g.x)];
		if (n.z == 0u) { continue; }
		let base = r * mu.metaStride + mu.casterBase + 3u;
		let met = n.w & 0xffffu;
		let aimed = n.w >> 16u;
		if (met < mu.casterCount) { atomicMax(&metaOf[base + 4u * met], n.z); }
		if (aimed < mu.casterCount) { atomicMax(&metaOf[base + 4u * (mu.casterCount + aimed)], n.z); }
	}
}

struct ReduceUniforms {
	leafCount: u32,
	replicates: u32,
	domainCount: u32,
	_pad: u32,
}

@group(0) @binding(0) var<uniform> ru: ReduceUniforms;
@group(0) @binding(1) var<storage, read> accumLeafIn: array<u32>;
@group(0) @binding(2) var<storage, read> leafDomainIn: array<u32>;
/** Signed i64 totals in the quantum of the leaves: [replicates * domainCount * 3 * 2]. */
@group(0) @binding(3) var<storage, read_write> domainTotalsOut: array<atomic<u32>>;

@compute @workgroup_size(64) fn reduceDomains(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= ru.leafCount) { return; }
	let dom = leafDomainIn[g.x];
	if (dom >= ru.domainCount) { return; }
	for (var r = 0u; r < ru.replicates; r++) {
		let src = (r * ru.leafCount + g.x) * 6u;
		let dst = (r * ru.domainCount + dom) * 6u;
		for (var c = 0u; c < 6u; c += 2u) {
			let lo = accumLeafIn[src + c];
			let hi = accumLeafIn[src + c + 1u];
			if ((lo | hi) == 0u) { continue; }
			let old = atomicAdd(&domainTotalsOut[dst + c], lo);
			let carried = hi + select(0u, 1u, (old + lo) < old);
			if (carried != 0u) { atomicAdd(&domainTotalsOut[dst + c + 1u], carried); }
		}
	}
}

fn i64ToF32(lo: u32, hi: u32) -> f32 {
	// Of a small number below nothing the lower word is large, and would lose its last digits.
	if ((hi & 0x80000000u) == 0u) { return f32(lo) + f32(hi) * 4294967296.0; }
	let low = ~lo + 1u;
	return -(f32(low) + f32(~hi + select(0u, 1u, low == 0u)) * 4294967296.0);
}

struct CompactUUniforms {
	leafCount: u32,
	maxLit: u32,
	invUQBits: u32,
	_p1: u32,
}

@group(0) @binding(0) var<uniform> cu: CompactUUniforms;
@group(0) @binding(1) var<storage, read> accumUIn: array<u32>;
/** Word 0 is lit leaf count; words 1..maxLit hold lit leaf indices. */
@group(0) @binding(2) var<storage, read_write> litCountAndIndices: array<atomic<u32>>;
/** Compacted uWords: 44 u32 per lit leaf (8 u32 exact i64 moments + 36 f32 spectral bands). */
@group(0) @binding(3) var<storage, read_write> compactUOut: array<u32>;

@compute @workgroup_size(64) fn compactLitU(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= cu.leafCount) { return; }
	let base = g.x * 80u;
	if (accumUIn[base + 6u] == 0u && accumUIn[base + 7u] == 0u) { return; }
	let pos = atomicAdd(&litCountAndIndices[0u], 1u);
	if (pos >= cu.maxLit) { return; }
	atomicStore(&litCountAndIndices[1u + pos], g.x);
	let dst = pos * 44u;
	for (var k = 0u; k < 8u; k++) {
		compactUOut[dst + k] = accumUIn[base + k];
	}
	let invUQ = bitcast<f32>(cu.invUQBits);
	for (var b = 0u; b < 36u; b++) {
		let off = base + (4u + b) * 2u;
		let val = i64ToF32(accumUIn[off], accumUIn[off + 1u]) * invUQ;
		compactUOut[dst + 8u + b] = bitcast<u32>(val);
	}
}

struct CompactLeafUniforms {
	leafCount: u32,
	replicates: u32,
	maxLit: u32,
	_p0: u32,
}

@group(0) @binding(0) var<uniform> cl: CompactLeafUniforms;
@group(0) @binding(1) var<storage, read> leafIn: array<u32>;
/** Word 0 is lit (rep, leaf) count; words 1..maxLit hold packed (rep << 24) | leafIdx. */
@group(0) @binding(2) var<storage, read_write> litLeafHeader: array<atomic<u32>>;
/** Compacted 6 u32 per lit (rep, leaf) entry (3 channels × 2 u32 i64 limbs). */
@group(0) @binding(3) var<storage, read_write> compactLeafOut: array<u32>;

@compute @workgroup_size(64) fn compactLitLeaves(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	let total = cl.replicates * cl.leafCount;
	if (g.x >= total) { return; }
	let base = g.x * 6u;
	let anyNz =
		leafIn[base] | leafIn[base + 1u] |
		leafIn[base + 2u] | leafIn[base + 3u] |
		leafIn[base + 4u] | leafIn[base + 5u];
	if (anyNz == 0u) { return; }
	let pos = atomicAdd(&litLeafHeader[0u], 1u);
	if (pos >= cl.maxLit) { return; }
	let rep = g.x / cl.leafCount;
	let li = g.x - rep * cl.leafCount;
	atomicStore(&litLeafHeader[1u + pos], (rep << 24u) | (li & 0xffffffu));
	let dst = pos * 6u;
	for (var k = 0u; k < 6u; k++) {
		compactLeafOut[dst + k] = leafIn[base + k];
	}
}

struct RowUniforms {
	rows: u32,
	words: u32,
	_p0: u32,
	_p1: u32,
}

@group(0) @binding(0) var<uniform> rowSet: RowUniforms;
@group(0) @binding(1) var<storage, read> rowsIn: array<u32>;
@group(0) @binding(2) var<storage, read_write> rowCount: atomic<u32>;
@group(0) @binding(3) var<storage, read_write> rowIndexOut: array<u32>;
@group(0) @binding(4) var<storage, read_write> rowDataOut: array<u32>;
@group(0) @binding(3) var<storage, read> rowIndexIn: array<u32>;
@group(0) @binding(4) var<storage, read_write> rowsOut: array<u32>;

fn holds(row: u32) -> bool {
	for (var k = 0u; k < rowSet.words; k++) {
		if (rowsIn[row * rowSet.words + k] != 0u) { return true; }
	}
	return false;
}
@compute @workgroup_size(64) fn countRows(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x < rowSet.rows && holds(g.x)) { atomicAdd(&rowCount, 1u); }
}
@compute @workgroup_size(64) fn packRows(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= rowSet.rows || !holds(g.x)) { return; }
	let at = atomicAdd(&rowCount, 1u);
	if (at >= arrayLength(&rowIndexOut)) { return; }
	rowIndexOut[at] = g.x;
	for (var k = 0u; k < rowSet.words; k++) { rowDataOut[at * rowSet.words + k] = rowsIn[g.x * rowSet.words + k]; }
}
@compute @workgroup_size(64) fn unpackRows(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= rowSet.rows) { return; }
	let row = rowIndexIn[g.x];
	// Every row comes once, so nobody else adds to this one.
	for (var k = 0u; k < rowSet.words; k += 2u) {
		let at = row * rowSet.words + k;
		let more = g.x * rowSet.words + k;
		let low = rowsOut[at] + rowsIn[more];
		rowsOut[at + 1u] += rowsIn[more + 1u] + select(0u, 1u, low < rowsIn[more]);
		rowsOut[at] = low;
	}
}

/**
 * Light by pages. A cell of an earlier World is at x now, in page y; the light of a page is
 * either still that of an earlier World or was packed anew, as its flag tells.
 */
struct PageUniforms {
	rows: u32,
	words: u32,
	/** Cells of the World that the rows count by, and of the present one. */
	cellsThen: u32,
	cellsNow: u32,
	/** Flag of the pages whose rows are wanted. */
	wanted: u32,
	/** Cells of the World between the two, and where lost rows are counted. */
	cellsBetween: u32,
	lostAt: u32,
	_p0: u32,
}

@group(0) @binding(0) var<uniform> pg: PageUniforms;
@group(0) @binding(1) var<storage, read> pageRows: array<u32>;
@group(0) @binding(2) var<storage, read> pageRowIndex: array<u32>;
@group(0) @binding(3) var<storage, read_write> pagedOut: array<u32>;
@group(0) @binding(4) var<storage, read> placeNow: array<vec2u>;
@group(0) @binding(5) var<storage, read> pageFlag: array<u32>;
@group(0) @binding(6) var<storage, read> placeBetween: array<vec2u>;
@group(0) @binding(7) var<storage, read> flagBetween: array<u32>;
@group(0) @binding(8) var<storage, read_write> goneOut: array<u32>;
@group(0) @binding(1) var<storage, read_write> takenAway: array<u32>;
@group(0) @binding(5) var<storage, read_write> flagsOut: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> lostCount: array<atomic<u32>>;

fn addPagedRow(from_: u32, to: u32) {
	for (var k = 0u; k < pg.words; k += 2u) {
		let at = to * pg.words + k;
		let more = from_ * pg.words + k;
		let low = pagedOut[at] + pageRows[more];
		pagedOut[at + 1u] += pageRows[more + 1u] + select(0u, 1u, low < pageRows[more]);
		pagedOut[at] = low;
	}
}
fn addGoneRow(from_: u32, to: u32) {
	for (var k = 0u; k < pg.words; k += 2u) {
		let at = to * pg.words + k;
		let more = from_ * pg.words + k;
		let low = goneOut[at] + pageRows[more];
		goneOut[at + 1u] += pageRows[more + 1u] + select(0u, 1u, low < pageRows[more]);
		goneOut[at] = low;
	}
}

/** Rows of an earlier World in pages that still have their light from it. */
@compute @workgroup_size(64) fn unpackPages(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pg.rows) { return; }
	let row = pageRowIndex[g.x];
	let place = placeNow[row % pg.cellsThen];
	if (place.x == NOWHERE || pageFlag[place.y] != pg.wanted) { return; }
	addPagedRow(g.x, (row / pg.cellsThen) * pg.cellsNow + place.x);
}

/**
 * Adds what the old roots took away to what the new ones brought. A page where something is left of
 * the two has other light than before.
 */
@compute @workgroup_size(64) fn settleDelta(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pg.rows) { return; }
	let place = placeNow[g.x % pg.cellsThen];
	if (place.x == NOWHERE) { return; }
	let to = ((g.x / pg.cellsThen) * pg.cellsNow + place.x) * pg.words;
	var left = 0u;
	for (var k = 0u; k < pg.words; k += 2u) {
		let more = takenAway[g.x * pg.words + k];
		let low = pagedOut[to + k] + more;
		let high = pagedOut[to + k + 1u] + takenAway[g.x * pg.words + k + 1u] + select(0u, 1u, low < more);
		pagedOut[to + k] = low;
		pagedOut[to + k + 1u] = high;
		left |= low | high;
	}
	if (left != 0u) { atomicStore(&flagsOut[place.y], 1u); }
}

/** The light before an edit, for the pages that are replaced; a cell that is no more has to end empty. */
fn replaceRow(row: u32, from_: u32, cell: u32) {
	let place = placeNow[cell];
	let block = row / pg.cellsThen;
	if (place.x == NOWHERE) {
		if (pg.wanted == 1u) { addGoneRow(from_, block * pg.cellsBetween + cell); }
		return;
	}
	if (pageFlag[place.y] == pg.wanted) { addPagedRow(from_, block * pg.cellsNow + place.x); }
}
/** Of rows that count by the cells of the World before the edit. */
@compute @workgroup_size(64) fn replaceOwn(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pg.rows) { return; }
	let row = pageRowIndex[g.x];
	replaceRow(row, g.x, row % pg.cellsThen);
}
/** Of rows from a World before that one. */
@compute @workgroup_size(64) fn replaceBase(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pg.rows) { return; }
	let row = pageRowIndex[g.x];
	let between = placeBetween[row % pg.cellsThen];
	if (between.x == NOWHERE || flagBetween[between.y] != 0u) { return; }
	replaceRow(row, g.x, between.x);
}

@compute @workgroup_size(64) fn countLost(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pg.rows || placeNow[g.x % pg.cellsThen].x != NOWHERE) { return; }
	for (var k = 0u; k < pg.words; k++) {
		if (takenAway[g.x * pg.words + k] != 0u) { atomicAdd(&lostCount[pg.lostAt], 1u); return; }
	}
}
`;

export type SparseI64Delta = {
	readonly slotIndex: number;
	readonly qInt: number;
};

/** Rows of a field that hold something, bit for bit. */
export type FieldRows = {
	readonly field: GpuBuffer;
	readonly rows: number;
	readonly words: number;
};
export const packedRowBytes = (count: number, words: number) =>
	Math.max(16, 4 * count) + Math.max(16, 4 * count * words);

/** Dense fields of a source: six words for each cell of a replicate, and eighty for each cell. */
export type LightFields = {
	readonly leaf: GpuBuffer;
	readonly moment: GpuBuffer;
};
export type PageReplacement = {
	readonly light: KeptLight;
	readonly taken: LightFields;
	readonly into: LightFields;
	readonly replicates: number;
	/** `CellPlaces` from the World of `light` to the present one. */
	readonly placeRows: GpuBuffer;
	readonly cells: number;
	/** By page of the present World; those that cannot be as they were are flagged already. */
	readonly flags: GpuBuffer;
	/** Counts rows of cells that are no more and still have light. */
	readonly lost: { readonly buffer: GpuBuffer; readonly word: number };
};

export type ResidentFieldGpuOps = {
	readonly device: GpuDevice;
	/**
	 * The same kernels for one piece of work, whose `sure` hears of nothing else. Whatever is read or
	 * kept as one has one scope; a refusal there says nothing of the next.
	 */
	scope(): ResidentFieldGpuOps;
	/**
	 * Whether there was room for the small buffers of all that this scope asked so far, and the GPU took
	 * what was done with them. The row and note kernels go ahead without waiting for it, so nothing that
	 * they made counts until this has been heard.
	 */
	sure(): Promise<boolean>;
	/** How many rows of each field hold something. */
	countRows(fields: readonly FieldRows[]): Promise<number[] | null>;
	/** Put those rows, in any order, into buffers made for so many. */
	packRows(fields: readonly (FieldRows & PackedRows)[]): Promise<boolean>;
	/** Add them, 64-bit integers, to where they were. */
	unpackRows(packed: readonly (PackedRows & { readonly field: GpuBuffer })[]): Promise<boolean>;
	/** Add light that is kept to fields of the World that it is of. */
	unpackLight(light: KeptLight, into: LightFields): Promise<boolean>;
	/**
	 * After an edit: `taken` has what the old roots took away, by the cells of the World before, and
	 * `into` what the new ones brought. Joins the two, flags every page that they changed, and brings
	 * the light that was kept to all flagged pages. Nothing of the others is touched.
	 */
	replacePages(input: PageReplacement): Promise<boolean>;
	/** Brings the light of all other pages as well, for when hardly any is left of what was kept. */
	bringRest(input: PageReplacement): Promise<boolean>;
	/** Fold packed `[slot, lo, hi, 0]` i64 deltas into a GPU-resident i64 buffer. */
	addSparseI64(target: GpuBuffer, targetSlots: number, packedDeltas: Uint32Array): Promise<boolean>;
	/** Return local root indices (starting at `noteOffset`) whose 64-bit spatial notes intersect `(maskLo, maskHi)`. */
	filterDirtyNotes(
		notesBuf: GpuBuffer,
		rootCount: number,
		maskLo: number,
		maskHi: number,
		maxDirty?: number,
		noteOffset?: number,
		/** Where every receiver of the notes is now: a root that lit one that is nowhere is dirty too. */
		leafNow?: GpuBuffer | null,
		leafCount?: number,
	): Promise<{
		readonly totalDirty: number;
		readonly indices: Uint32Array;
	} | null>;
	/** Scatter updated dirty notes from `srcNotesBuf` into `dstNotesBuf[dstOffset + dirtyIndices[i]]`. */
	scatterNotes(input: {
		readonly srcNotesBuf: GpuBuffer;
		readonly dstNotesBuf: GpuBuffer;
		readonly dirtyIndices: Uint32Array;
		readonly dstOffset: number;
		readonly srcOffset?: number;
	}): Promise<boolean>;
	/** Move rows to where they are now; false when it could not. See `carryRows`. */
	carry(input: {
		readonly moves: readonly {
			readonly from: GpuBuffer;
			readonly to: GpuBuffer;
			readonly rowNow: GpuBuffer;
			readonly rows: number;
			readonly blocks: number;
			readonly words: number;
			readonly srcRows: number;
			readonly srcBase?: number;
			readonly srcStride: number;
			readonly dstBase?: number;
			readonly dstStride: number;
			readonly loose?: number;
		}[];
		/** Where to say how many rows are nowhere now and still held something. */
		readonly lost: { readonly buffer: GpuBuffer; readonly offset: number };
		readonly notes: GpuBuffer;
		readonly noteCount: number;
		readonly leafNow: GpuBuffer;
		readonly leafCount: number;
		readonly casterNow: GpuBuffer;
		readonly casterCount: number;
	}): Promise<boolean>;
	/** Find the brightest root of every caster again, from what is noted of all roots. */
	recastMaxima(input: {
		readonly notes: GpuBuffer;
		readonly meta: GpuBuffer;
		readonly notesPerReplicate: number;
		readonly replicates: number;
		readonly casterCount: number;
		readonly metaStride: number;
		readonly casterBase: number;
	}): Promise<boolean>;
	/** Light of every domain per replicate, `[replicate][domain][channel]`, over the roots of a replicate. */
	reduceDomains(input: {
		readonly accumLeaf: GpuBuffer;
		readonly leafDomain: GpuBuffer;
		readonly leafCount: number;
		readonly replicates: number;
		readonly domainCount: number;
		readonly quantum: number;
		readonly rootsPerReplicate: number;
	}): Promise<Float64Array | null>;
	/** Compact ONLY lit U leaves on GPU (8 u32 i64 moments + 36 f32 bands = 44 u32/leaf). */
	compactLitU(
		accumU: GpuBuffer,
		leafCount: number,
		invUQ?: number,
	): Promise<{
		readonly litIndices: Uint32Array;
		readonly uWords: Uint32Array;
		readonly mappedBytes: number;
	} | null>;
	/** Compact ONLY nonzero (rep, leaf) entries from `accumLeaf` on GPU and read back only lit entries. */
	compactLitLeaves(
		accumLeaf: GpuBuffer,
		replicates: number,
		leafCount: number,
	): Promise<{
		readonly keys: Uint32Array;
		readonly leafWords: Uint32Array;
		readonly mappedBytes: number;
	} | null>;
};

const PAGE_KERNELS = [
	'unpackPages',
	'settleDelta',
	'replaceOwn',
	'replaceBase',
	'countLost',
] as const;
type PageKernel = (typeof PAGE_KERNELS)[number];
/** Words of a row, of each of the two fields. */
const ROW_WORDS = { leaf: 6, moment: 80 } as const;
const FIELDS = ['leaf', 'moment'] as const;

export async function createResidentFieldGpuOps(
	device: GpuDevice,
	capacity?: OpticalCapacity,
): Promise<ResidentFieldGpuOps> {
	const module = device.createShaderModule({ code: RESIDENT_FIELD_OPS_WGSL });
	const [
		addSparsePipeline,
		filterPipeline,
		scatterPipeline,
		clearMaximaPipeline,
		recastMaximaPipeline,
		reducePipeline,
		compactUPipeline,
		compactLeafPipeline,
		carryPipeline,
		renamePipeline,
		countRowsPipeline,
		packRowsPipeline,
		unpackRowsPipeline,
		...pageKernels
	] = await Promise.all([
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'addSparseI64' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'filterDirtyNotes' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'scatterNotes' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'clearMaxima' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'recastMaxima' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'reduceDomains' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'compactLitU' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'compactLitLeaves' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'carryRows' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'renameNotes' },
		}),
		...['countRows', 'packRows', 'unpackRows', ...PAGE_KERNELS].map((entryPoint) =>
			device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
		),
	]);
	const pagePipelines = Object.fromEntries(
		PAGE_KERNELS.map((name, i) => [name, pageKernels[i]!]),
	) as Record<PageKernel, GpuPipeline>;
	const addLayout = addSparsePipeline.getBindGroupLayout(0);
	const filterLayout = filterPipeline.getBindGroupLayout(0);
	const scatterLayout = scatterPipeline.getBindGroupLayout(0);
	const reduceLayout = reducePipeline.getBindGroupLayout(0);
	const compactULayout = compactUPipeline.getBindGroupLayout(0);
	const compactLeafLayout = compactLeafPipeline.getBindGroupLayout(0);

	const open = (): ResidentFieldGpuOps => {
		let sure: Promise<boolean> = Promise.resolve(true);
		/** Makes a few small buffers without waiting to hear that there was room: `sure` tells. */
		const makeSmall = (make: () => void): void => {
			const [before, room] = [sure, hasRoom(device, make)];
			sure = Promise.all([before, room]).then(
				(all) => all.every(Boolean),
				() => false,
			);
		};

		/** Hears of every error until it is called, in the same turn: what follows a refusal is wrong too. */
		const listen = (): (() => void) => {
			device.pushErrorScope('validation');
			let open = true;
			return () => {
				if (!open) return;
				open = false;
				const [before, error] = [sure, device.popErrorScope()];
				sure = Promise.all([before, error]).then(
					([stood, found]) => stood && !found,
					() => false,
				);
			};
		};

		/** Runs one of the row kernels over every field; `[]` when nobody asked for the counts. */
		async function overRows(
			pipeline: GpuPipeline,
			runs: readonly {
				readonly rows: number;
				readonly words: number;
				readonly bound: readonly GpuBuffer[];
				readonly counted: boolean;
			}[],
			read: boolean,
		): Promise<number[] | null> {
			const bytes = 32 * runs.length + (read ? 16 * runs.length : 0);
			const lease =
				capacity?.reserve('gpu-resident-field-ops', { gpu: bytes, cpu: 0 }, 'job-scratch') ?? null;
			if (capacity && !lease) return null;
			const buffers: GpuBuffer[] = [];
			const objects: unknown[] = [];
			const heard = listen();
			try {
				let back: GpuBuffer | null = null;
				makeSmall(() => {
					for (const _ of runs)
						buffers.push(
							device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to }),
							device.createBuffer({ size: 16, usage: USAGE.storage | USAGE.from | USAGE.to }),
						);
					if (read) {
						back = device.createBuffer({
							size: 16 * runs.length,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:row-counts',
						});
						buffers.push(back);
					}
				});
				const enc = device.createCommandEncoder();
				for (const [i, { rows, words, bound, counted }] of runs.entries()) {
					const [uniform, count] = [buffers[2 * i]!, buffers[2 * i + 1]!];
					device.queue.writeBuffer(uniform, 0, Uint32Array.of(rows, words, 0, 0));
					const [from, ...to] = bound;
					const entries = [
						{ binding: 0, resource: { buffer: uniform } },
						{ binding: 1, resource: { buffer: from! } },
						...(counted ? [{ binding: 2, resource: { buffer: count } }] : []),
						...to.map((buffer, k) => ({ binding: 3 + k, resource: { buffer } })),
					];
					const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
					objects.push(group);
					const groups = Math.ceil(rows / 64);
					if (groups > 0) {
						const pass = enc.beginComputePass();
						pass.setPipeline(pipeline);
						pass.setBindGroup(0, group);
						pass.dispatchWorkgroups(...folded(groups, device));
						pass.end();
					}
					if (back) enc.copyBufferToBuffer(count, 0, back, 16 * i, 4);
				}
				device.queue.submit([enc.finish()]);
				if (!back) return [];
				const held = back as GpuBuffer;
				const mapping = held.mapAsync(MAP_READ, 0, 16 * runs.length);
				heard();
				await mapping;
				const words = new Uint32Array(held.getMappedRange(0, 16 * runs.length)).slice();
				held.unmap();
				return runs.map((_, i) => words[4 * i]!);
			} catch {
				return null;
			} finally {
				heard();
				void letGo(device, { objects, buffers, leases: [lease] });
			}
		}

		/** Runs kernels over pages, one after the other, in one submission. */
		function overPages(
			runs: readonly {
				readonly kernel: PageKernel;
				readonly rows: number;
				readonly set: readonly number[];
				readonly bound: Readonly<Record<number, GpuBuffer>>;
			}[],
		): boolean {
			const lease =
				capacity?.reserve(
					'gpu-resident-field-ops',
					{ gpu: 32 * runs.length, cpu: 0 },
					'job-scratch',
				) ?? null;
			if (capacity && !lease) return false;
			const buffers: GpuBuffer[] = [];
			const objects: unknown[] = [];
			const heard = listen();
			try {
				makeSmall(() => {
					for (const _ of runs)
						buffers.push(device.createBuffer({ size: 32, usage: USAGE.uniform | USAGE.to }));
				});
				const enc = device.createCommandEncoder();
				for (const [i, { kernel, rows, set, bound }] of runs.entries()) {
					if (rows === 0) continue;
					device.queue.writeBuffer(buffers[i]!, 0, Uint32Array.of(rows, ...set, 0));
					const group = device.createBindGroup({
						layout: pagePipelines[kernel].getBindGroupLayout(0),
						entries: [
							{ binding: 0, resource: { buffer: buffers[i]! } },
							...Object.entries(bound).map(([binding, buffer]) => ({
								binding: Number(binding),
								resource: { buffer },
							})),
						],
					});
					objects.push(group);
					const pass = enc.beginComputePass();
					pass.setPipeline(pagePipelines[kernel]);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(...groupsOf(rows, device));
					pass.end();
				}
				device.queue.submit([enc.finish()]);
				return true;
			} finally {
				heard();
				void letGo(device, { objects, buffers, leases: [lease] });
			}
		}
		/** Rows of `light` that belong to pages with this flag, added to where they are now. */
		const bringRuns = (
			{ light, taken, into, placeRows, cells, flags, lost }: PageReplacement,
			wanted: 0 | 1,
		) =>
			FIELDS.flatMap((field) => {
				const words = ROW_WORDS[field];
				const { base, replaced } = light;
				const rowsOf = (run: KeptLight['base']) =>
					field === 'leaf' ? run.leafRows : run.momentRows;
				const own = replaced?.run ?? base;
				const bound = (run: KeptLight['base']) => ({
					1: rowsOf(run).data,
					2: rowsOf(run).index,
					3: into[field],
					4: placeRows,
					5: flags,
					// Nothing is taken from what is brought last, and the kernel writes none of it.
					8: wanted ? taken[field] : lost.buffer,
				});
				const set = [words, own.cells, cells, wanted, light.cells, lost.word] as const;
				return [
					{
						kernel: 'replaceOwn' as const,
						rows: rowsOf(own).count,
						set,
						bound: bound(own),
					},
					...(replaced
						? [
								{
									kernel: 'replaceBase' as const,
									rows: rowsOf(base).count,
									set: [words, base.cells, cells, wanted, light.cells, lost.word],
									bound: {
										...bound(base),
										6: replaced.placeRows,
										7: replaced.pageFlags,
									},
								},
							]
						: []),
				];
			});

		const ops: ResidentFieldGpuOps = {
			device,
			scope: open,
			sure: () => sure,
			async unpackLight({ base, replaced, cells }, into) {
				const whole = replaced?.run ?? base;
				const added = await ops.unpackRows([
					{ ...whole.leafRows, field: into.leaf },
					{ ...whole.momentRows, field: into.moment },
				]);
				if (!added || !replaced) return added;
				return overPages(
					FIELDS.map((field) => {
						const { data, index, count } = field === 'leaf' ? base.leafRows : base.momentRows;
						return {
							kernel: 'unpackPages',
							rows: count,
							set: [ROW_WORDS[field], base.cells, cells, 0, cells, 0],
							bound: {
								1: data,
								2: index,
								3: into[field],
								4: replaced.placeRows,
								5: replaced.pageFlags,
							},
						};
					}),
				);
			},
			async replacePages(input) {
				const { light, taken, into, replicates, placeRows, cells, flags, lost } = input;
				const set = (field: (typeof FIELDS)[number]) =>
					[ROW_WORDS[field], light.cells, cells, 1, light.cells, lost.word] as const;
				const rows = { leaf: replicates * light.cells, moment: light.cells };
				return overPages([
					...FIELDS.map((field) => ({
						kernel: 'settleDelta' as const,
						rows: rows[field],
						set: set(field),
						bound: { 1: taken[field], 3: into[field], 4: placeRows, 5: flags },
					})),
					...bringRuns(input, 1),
					...FIELDS.map((field) => ({
						kernel: 'countLost' as const,
						rows: rows[field],
						set: set(field),
						bound: { 1: taken[field], 4: placeRows, 8: lost.buffer },
					})),
				]);
			},
			bringRest: async (input) => overPages(bringRuns(input, 0)),
			async addSparseI64(target, targetSlots, packedDeltas) {
				const count = Math.floor(packedDeltas.length / 4);
				if (count === 0) return true;
				const dBytes = Math.max(16, packedDeltas.byteLength);
				const lease =
					capacity?.reserve(
						'gpu-resident-field-ops',
						{ gpu: 16 + dBytes, cpu: 0 },
						'job-scratch',
					) ?? null;
				if (capacity && !lease) return false;
				const buffers: GpuBuffer[] = [];
				let group: unknown = null;
				try {
					const ok = await hasRoom(device, () => {
						buffers.push(device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to }));
						buffers.push(
							device.createBuffer({
								size: dBytes,
								usage: USAGE.storage | USAGE.to,
							}),
						);
					});
					if (!ok) return false;
					const [uBuf, dBuf] = buffers;
					device.queue.writeBuffer(uBuf!, 0, Uint32Array.of(count, 0, targetSlots, 0));
					device.queue.writeBuffer(dBuf!, 0, packedDeltas);
					group = device.createBindGroup({
						layout: addLayout,
						entries: [
							{ binding: 0, resource: { buffer: uBuf! } },
							{ binding: 1, resource: { buffer: dBuf! } },
							{ binding: 2, resource: { buffer: target } },
						],
					});
					const enc = device.createCommandEncoder();
					const pass = enc.beginComputePass();
					pass.setPipeline(addSparsePipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(...groupsOf(count, device));
					pass.end();
					device.queue.submit([enc.finish()]);
					await device.queue.onSubmittedWorkDone();
					return true;
				} finally {
					void letGo(device, { objects: [group], buffers, leases: [lease] });
				}
			},

			async filterDirtyNotes(
				notesBuf,
				rootCount,
				maskLo,
				maskHi,
				maxDirty = rootCount,
				noteOffset = 0,
				leafNow = null,
				leafCount = 0,
			) {
				if (rootCount === 0) return { totalDirty: 0, indices: new Uint32Array(0) };
				const cap = Math.max(1, maxDirty);
				const outBytes = (1 + cap) * 4;
				const lease =
					capacity?.reserve(
						'gpu-resident-field-ops',
						{ gpu: 48 + 2 * outBytes, cpu: outBytes },
						'job-scratch',
					) ?? null;
				if (capacity && !lease) return null;
				const buffers: GpuBuffer[] = [];
				let group: unknown = null;
				const heard = listen();
				try {
					makeSmall(() => {
						buffers.push(device.createBuffer({ size: 32, usage: USAGE.uniform | USAGE.to }));
						buffers.push(
							device.createBuffer({ size: outBytes, usage: USAGE.storage | USAGE.from | USAGE.to }),
						);
						buffers.push(
							device.createBuffer({
								size: outBytes,
								usage: USAGE.read | USAGE.to,
								label: 'gpu-resident-field:dirty-filter',
							}),
						);
						if (!leafNow) buffers.push(device.createBuffer({ size: 16, usage: USAGE.storage }));
					});
					const [uBuf, dirtyBuf, readBuf, nowhere] = buffers;
					device.queue.writeBuffer(
						uBuf!,
						0,
						Uint32Array.of(
							rootCount,
							maskLo >>> 0,
							maskHi >>> 0,
							cap,
							noteOffset >>> 0,
							leafNow ? leafCount : 0,
							0,
							0,
						),
					);
					group = device.createBindGroup({
						layout: filterLayout,
						entries: [
							{ binding: 0, resource: { buffer: uBuf! } },
							{ binding: 1, resource: { buffer: notesBuf } },
							{ binding: 2, resource: { buffer: dirtyBuf! } },
							{ binding: 3, resource: { buffer: leafNow ?? nowhere! } },
						],
					});
					const enc = device.createCommandEncoder();
					enc.clearBuffer(dirtyBuf!, 0, 4);
					const pass = enc.beginComputePass();
					pass.setPipeline(filterPipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(...groupsOf(rootCount, device));
					pass.end();
					// Few roots are dirty after a small edit, so what is there is asked for before the rest.
					const few = Math.min(outBytes, 4 * (1 + Math.ceil(cap / FEW_DIRTY)));
					enc.copyBufferToBuffer(dirtyBuf!, 0, readBuf!, 0, few);
					device.queue.submit([enc.finish()]);
					const bring = async (size: number) => {
						const mapping = readBuf!.mapAsync(MAP_READ, 0, size);
						heard();
						await mapping;
						const words = new Uint32Array(readBuf!.getMappedRange(0, size)).slice();
						readBuf!.unmap();
						return words;
					};
					let words = await bring(few);
					const totalDirty = words[0]!;
					const kept = Math.min(totalDirty, cap);
					const size = 4 * (1 + kept);
					if (size > few) {
						const more = device.createCommandEncoder();
						more.copyBufferToBuffer(dirtyBuf!, 0, readBuf!, 0, size);
						device.queue.submit([more.finish()]);
						words = await bring(size);
					}
					return { totalDirty, indices: words.slice(1, 1 + kept) };
				} catch {
					return null;
				} finally {
					heard();
					void letGo(device, { objects: [group], buffers, leases: [lease] });
				}
			},

			async scatterNotes({ srcNotesBuf, dstNotesBuf, dirtyIndices, dstOffset, srcOffset = 0 }) {
				const count = dirtyIndices.length;
				if (count === 0) return true;
				const idxBytes = Math.max(16, dirtyIndices.byteLength);
				const lease =
					capacity?.reserve(
						'gpu-resident-field-ops',
						{ gpu: 16 + idxBytes, cpu: 0 },
						'job-scratch',
					) ?? null;
				if (capacity && !lease) return false;
				const buffers: GpuBuffer[] = [];
				let group: unknown = null;
				const heard = listen();
				try {
					makeSmall(() => {
						buffers.push(device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to }));
						buffers.push(
							device.createBuffer({
								size: Math.max(16, dirtyIndices.byteLength),
								usage: USAGE.storage | USAGE.to,
							}),
						);
					});
					const [uBuf, idxBuf] = buffers;
					device.queue.writeBuffer(
						uBuf!,
						0,
						Uint32Array.of(count, dstOffset >>> 0, srcOffset >>> 0, 0),
					);
					device.queue.writeBuffer(idxBuf!, 0, dirtyIndices);
					group = device.createBindGroup({
						layout: scatterLayout,
						entries: [
							{ binding: 0, resource: { buffer: uBuf! } },
							{ binding: 1, resource: { buffer: srcNotesBuf } },
							{ binding: 2, resource: { buffer: idxBuf! } },
							{ binding: 3, resource: { buffer: dstNotesBuf } },
						],
					});
					const enc = device.createCommandEncoder();
					const pass = enc.beginComputePass();
					pass.setPipeline(scatterPipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(...groupsOf(count, device));
					pass.end();
					device.queue.submit([enc.finish()]);
					return true;
				} finally {
					heard();
					void letGo(device, { objects: [group], buffers, leases: [lease] });
				}
			},

			countRows: (fields) =>
				overRows(
					countRowsPipeline!,
					fields.map(({ field, rows, words }) => ({ rows, words, bound: [field], counted: true })),
					true,
				),
			async packRows(fields) {
				const done = await overRows(
					packRowsPipeline!,
					fields.map(({ field, rows, words, index, data }) => ({
						rows,
						words,
						bound: [field, index, data],
						counted: true,
					})),
					false,
				);
				return done !== null;
			},
			async unpackRows(packed) {
				const done = await overRows(
					unpackRowsPipeline!,
					packed.map(({ field, count, words, index, data }) => ({
						rows: count,
						words,
						bound: [data, index, field],
						counted: false,
					})),
					false,
				);
				return done !== null;
			},

			async carry({ moves, lost, notes, noteCount, leafNow, leafCount, casterNow, casterCount }) {
				const bytes = 48 * moves.length + 32;
				const lease =
					capacity?.reserve('gpu-resident-field-ops', { gpu: bytes, cpu: 0 }, 'job-scratch') ??
					null;
				if (capacity && !lease) return false;
				const buffers: GpuBuffer[] = [];
				const objects: unknown[] = [];
				const heard = listen();
				try {
					makeSmall(() => {
						for (const size of [...moves.map(() => 48), 16])
							buffers.push(device.createBuffer({ size, usage: USAGE.uniform | USAGE.to }));
						buffers.push(device.createBuffer({ size: 16, usage: USAGE.storage | USAGE.from }));
					});
					const lostRows = buffers.at(-1)!;
					const enc = device.createCommandEncoder();
					const run = (pipeline: GpuPipeline, bound: readonly GpuBuffer[], count: number) => {
						const group = device.createBindGroup({
							layout: pipeline.getBindGroupLayout(0),
							entries: bound.map((buffer, binding) => ({ binding, resource: { buffer } })),
						});
						objects.push(group);
						const pass = enc.beginComputePass();
						pass.setPipeline(pipeline);
						pass.setBindGroup(0, group);
						pass.dispatchWorkgroups(...groupsOf(count, device));
						pass.end();
					};
					for (const [i, m] of moves.entries()) {
						const {
							rows,
							blocks,
							words,
							srcRows,
							srcBase = 0,
							srcStride,
							dstBase = 0,
							dstStride,
							loose = 0,
						} = m;
						device.queue.writeBuffer(
							buffers[i]!,
							0,
							Uint32Array.of(
								rows,
								blocks,
								words,
								srcRows,
								srcBase,
								srcStride,
								dstBase,
								dstStride,
								loose,
								0,
								0,
								0,
							),
						);
						run(carryPipeline, [buffers[i]!, m.from, m.to, m.rowNow, lostRows], srcRows);
					}
					const rename = buffers[moves.length]!;
					device.queue.writeBuffer(rename, 0, Uint32Array.of(noteCount, casterCount, leafCount, 0));
					run(renamePipeline, [rename, notes, leafNow, casterNow], noteCount);
					enc.copyBufferToBuffer(lostRows, 0, lost.buffer, lost.offset, 4);
					device.queue.submit([enc.finish()]);
					return true;
				} finally {
					heard();
					void letGo(device, { objects, buffers, leases: [lease] });
				}
			},

			async recastMaxima({
				notes,
				meta,
				notesPerReplicate,
				replicates,
				casterCount,
				metaStride,
				casterBase,
			}) {
				if (casterCount === 0) return true;
				const lease =
					capacity?.reserve('gpu-resident-field-ops', { gpu: 32, cpu: 0 }, 'job-scratch') ?? null;
				if (capacity && !lease) return false;
				const buffers: GpuBuffer[] = [];
				const objects: unknown[] = [];
				const heard = listen();
				try {
					makeSmall(() => {
						buffers.push(device.createBuffer({ size: 32, usage: USAGE.uniform | USAGE.to }));
					});
					const uniform = buffers[0]!;
					device.queue.writeBuffer(
						uniform,
						0,
						Uint32Array.of(
							notesPerReplicate,
							replicates,
							casterCount,
							metaStride,
							casterBase,
							0,
							0,
							0,
						),
					);
					const enc = device.createCommandEncoder();
					const run = (pipeline: typeof recastMaximaPipeline, count: number, reads: boolean) => {
						const group = device.createBindGroup({
							layout: pipeline.getBindGroupLayout(0),
							entries: [
								{ binding: 0, resource: { buffer: uniform } },
								...(reads ? [{ binding: 1, resource: { buffer: notes } }] : []),
								{ binding: 2, resource: { buffer: meta } },
							],
						});
						objects.push(group);
						const pass = enc.beginComputePass();
						pass.setPipeline(pipeline);
						pass.setBindGroup(0, group);
						pass.dispatchWorkgroups(...groupsOf(count, device));
						pass.end();
					};
					run(clearMaximaPipeline, replicates * casterCount * 2, false);
					run(recastMaximaPipeline, notesPerReplicate, true);
					device.queue.submit([enc.finish()]);
					return true;
				} finally {
					heard();
					void letGo(device, { objects, buffers, leases: [lease] });
				}
			},

			async reduceDomains({
				accumLeaf,
				leafDomain,
				leafCount,
				replicates,
				domainCount,
				quantum,
				rootsPerReplicate,
			}) {
				const totalSlots = Math.max(1, replicates * domainCount * 3);
				const domBytes = totalSlots * 8;
				const lease =
					capacity?.reserve(
						'gpu-resident-field-ops',
						{ gpu: 16 + 2 * domBytes, cpu: domBytes },
						'job-scratch',
					) ?? null;
				if (capacity && !lease) return null;
				const buffers: GpuBuffer[] = [];
				let group: unknown = null;
				try {
					const ok = await hasRoom(device, () => {
						buffers.push(device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to }));
						buffers.push(
							device.createBuffer({ size: domBytes, usage: USAGE.storage | USAGE.from | USAGE.to }),
						);
						buffers.push(
							device.createBuffer({
								size: domBytes,
								usage: USAGE.read | USAGE.to,
								label: 'gpu-resident-field:domain-totals',
							}),
						);
					});
					if (!ok) return null;
					const [uBuf, domBuf, readBuf] = buffers;
					device.queue.writeBuffer(uBuf!, 0, Uint32Array.of(leafCount, replicates, domainCount, 0));
					group = device.createBindGroup({
						layout: reduceLayout,
						entries: [
							{ binding: 0, resource: { buffer: uBuf! } },
							{ binding: 1, resource: { buffer: accumLeaf } },
							{ binding: 2, resource: { buffer: leafDomain } },
							{ binding: 3, resource: { buffer: domBuf! } },
						],
					});
					const enc = device.createCommandEncoder();
					enc.clearBuffer(domBuf!, 0, domBytes);
					const pass = enc.beginComputePass();
					pass.setPipeline(reducePipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(...groupsOf(leafCount, device));
					pass.end();
					enc.copyBufferToBuffer(domBuf!, 0, readBuf!, 0, domBytes);
					device.queue.submit([enc.finish()]);
					await readBuf!.mapAsync(MAP_READ, 0, domBytes);
					const words = new Uint32Array(readBuf!.getMappedRange(0, domBytes)).slice();
					readBuf!.unmap();
					const totals = new Float64Array(replicates * domainCount * 3);
					const each = 1 / (quantum * Math.max(1, rootsPerReplicate));
					for (let i = 0; i < totals.length; i++)
						totals[i] = limbsToSigned(words[2 * i]!, words[2 * i + 1]!) * each;
					return totals;
				} finally {
					void letGo(device, { objects: [group], buffers, leases: [lease] });
				}
			},

			async compactLitU(accumU, leafCount, invUQ = 1) {
				if (leafCount === 0) {
					return { litIndices: new Uint32Array(0), uWords: new Uint32Array(0), mappedBytes: 0 };
				}
				const headerBytes = (1 + leafCount) * 4;
				const dataBytes = Math.max(16, leafCount * 44 * 4);
				const baseGpu = 32 + headerBytes + dataBytes;
				const lease =
					capacity?.reserve('gpu-resident-field-ops', { gpu: baseGpu, cpu: 0 }, 'job-scratch') ??
					null;
				if (capacity && !lease) return null;
				let readLease: ReturnType<OpticalCapacity['reserve']> = null;
				const buffers: GpuBuffer[] = [];
				let group: unknown = null;
				try {
					const rw = USAGE.storage | USAGE.from | USAGE.to;
					let uBuf!: GpuBuffer;
					let headerBuf!: GpuBuffer;
					let dataBuf!: GpuBuffer;
					let countRead!: GpuBuffer;
					let idxRead!: GpuBuffer;
					let dataRead!: GpuBuffer;
					const ok = await hasRoom(device, () => {
						uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
						headerBuf = device.createBuffer({ size: headerBytes, usage: rw });
						dataBuf = device.createBuffer({ size: dataBytes, usage: rw });
						countRead = device.createBuffer({
							size: 16,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:compact-u-count',
						});
						buffers.push(uBuf, headerBuf, dataBuf, countRead);
					});
					if (!ok) return null;
					const invUQWords = new Uint32Array(Float32Array.of(invUQ).buffer)[0]!;
					device.queue.writeBuffer(uBuf, 0, Uint32Array.of(leafCount, leafCount, invUQWords, 0));
					group = device.createBindGroup({
						layout: compactULayout,
						entries: [
							{ binding: 0, resource: { buffer: uBuf } },
							{ binding: 1, resource: { buffer: accumU } },
							{ binding: 2, resource: { buffer: headerBuf } },
							{ binding: 3, resource: { buffer: dataBuf } },
						],
					});
					const enc = device.createCommandEncoder();
					enc.clearBuffer(headerBuf, 0, 4);
					const pass = enc.beginComputePass();
					pass.setPipeline(compactUPipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(...groupsOf(leafCount, device));
					pass.end();
					enc.copyBufferToBuffer(headerBuf, 0, countRead, 0, 4);
					device.queue.submit([enc.finish()]);
					await countRead.mapAsync(MAP_READ, 0, 4);
					const litCount = Math.min(leafCount, new Uint32Array(countRead.getMappedRange(0, 4))[0]!);
					countRead.unmap();
					if (litCount === 0) {
						return { litIndices: new Uint32Array(0), uWords: new Uint32Array(0), mappedBytes: 4 };
					}
					const idxBytes = litCount * 4;
					const uBytes = litCount * 44 * 4;
					readLease =
						capacity?.reserve(
							'gpu-resident-field-ops',
							{ gpu: idxBytes + uBytes, cpu: idxBytes + uBytes },
							'job-scratch',
						) ?? null;
					if (capacity && !readLease) return null;
					const ok2 = await hasRoom(device, () => {
						idxRead = device.createBuffer({
							size: idxBytes,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:compact-u-idx',
						});
						dataRead = device.createBuffer({
							size: uBytes,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:compact-u',
						});
						buffers.push(idxRead, dataRead);
					});
					if (!ok2) return null;
					const enc2 = device.createCommandEncoder();
					enc2.copyBufferToBuffer(headerBuf, 4, idxRead, 0, idxBytes);
					enc2.copyBufferToBuffer(dataBuf, 0, dataRead, 0, uBytes);
					device.queue.submit([enc2.finish()]);
					await Promise.all([
						idxRead.mapAsync(MAP_READ, 0, idxBytes),
						dataRead.mapAsync(MAP_READ, 0, uBytes),
					]);
					const litIndices = new Uint32Array(idxRead.getMappedRange(0, idxBytes)).slice();
					const uWords = new Uint32Array(dataRead.getMappedRange(0, uBytes)).slice();
					idxRead.unmap();
					dataRead.unmap();
					return { litIndices, uWords, mappedBytes: 4 + idxBytes + uBytes };
				} finally {
					void letGo(device, {
						objects: [group],
						buffers,
						leases: [readLease, lease],
						hostGone: true,
					});
				}
			},

			async compactLitLeaves(accumLeaf, replicates, leafCount) {
				const total = replicates * leafCount;
				if (total === 0) {
					return { keys: new Uint32Array(0), leafWords: new Uint32Array(0), mappedBytes: 0 };
				}
				const headerBytes = (1 + total) * 4;
				const dataBytes = Math.max(16, total * 6 * 4);
				const baseGpu = 32 + headerBytes + dataBytes;
				const lease =
					capacity?.reserve('gpu-resident-field-ops', { gpu: baseGpu, cpu: 0 }, 'job-scratch') ??
					null;
				if (capacity && !lease) return null;
				let readLease: ReturnType<OpticalCapacity['reserve']> = null;
				const buffers: GpuBuffer[] = [];
				let group: unknown = null;
				try {
					const rw = USAGE.storage | USAGE.from | USAGE.to;
					let uBuf!: GpuBuffer;
					let headerBuf!: GpuBuffer;
					let dataBuf!: GpuBuffer;
					let countRead!: GpuBuffer;
					let keyRead!: GpuBuffer;
					let dataRead!: GpuBuffer;
					const ok = await hasRoom(device, () => {
						uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
						headerBuf = device.createBuffer({ size: headerBytes, usage: rw });
						dataBuf = device.createBuffer({ size: dataBytes, usage: rw });
						countRead = device.createBuffer({
							size: 16,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:compact-leaves-count',
						});
						buffers.push(uBuf, headerBuf, dataBuf, countRead);
					});
					if (!ok) return null;
					device.queue.writeBuffer(uBuf, 0, Uint32Array.of(leafCount, replicates, total, 0));
					group = device.createBindGroup({
						layout: compactLeafLayout,
						entries: [
							{ binding: 0, resource: { buffer: uBuf } },
							{ binding: 1, resource: { buffer: accumLeaf } },
							{ binding: 2, resource: { buffer: headerBuf } },
							{ binding: 3, resource: { buffer: dataBuf } },
						],
					});
					const enc = device.createCommandEncoder();
					enc.clearBuffer(headerBuf, 0, 4);
					const pass = enc.beginComputePass();
					pass.setPipeline(compactLeafPipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(...groupsOf(total, device));
					pass.end();
					enc.copyBufferToBuffer(headerBuf, 0, countRead, 0, 4);
					device.queue.submit([enc.finish()]);
					await countRead.mapAsync(MAP_READ, 0, 4);
					const litCount = Math.min(total, new Uint32Array(countRead.getMappedRange(0, 4))[0]!);
					countRead.unmap();
					if (litCount === 0) {
						return { keys: new Uint32Array(0), leafWords: new Uint32Array(0), mappedBytes: 4 };
					}
					const keyBytes = litCount * 4;
					const leafBytes = litCount * 6 * 4;
					readLease =
						capacity?.reserve(
							'gpu-resident-field-ops',
							{ gpu: keyBytes + leafBytes, cpu: keyBytes + leafBytes },
							'job-scratch',
						) ?? null;
					if (capacity && !readLease) return null;
					const ok2 = await hasRoom(device, () => {
						keyRead = device.createBuffer({
							size: keyBytes,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:compact-leaves-keys',
						});
						dataRead = device.createBuffer({
							size: leafBytes,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:compact-leaves',
						});
						buffers.push(keyRead, dataRead);
					});
					if (!ok2) return null;
					const enc2 = device.createCommandEncoder();
					enc2.copyBufferToBuffer(headerBuf, 4, keyRead, 0, keyBytes);
					enc2.copyBufferToBuffer(dataBuf, 0, dataRead, 0, leafBytes);
					device.queue.submit([enc2.finish()]);
					await Promise.all([
						keyRead.mapAsync(MAP_READ, 0, keyBytes),
						dataRead.mapAsync(MAP_READ, 0, leafBytes),
					]);
					const keys = new Uint32Array(keyRead.getMappedRange(0, keyBytes)).slice();
					const leafWords = new Uint32Array(dataRead.getMappedRange(0, leafBytes)).slice();
					keyRead.unmap();
					dataRead.unmap();
					return { keys, leafWords, mappedBytes: 4 + keyBytes + leafBytes };
				} finally {
					void letGo(device, {
						objects: [group],
						buffers,
						leases: [readLease, lease],
						hostGone: true,
					});
				}
			},
		};
		return ops;
	};
	return open();
}
