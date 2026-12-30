/**
 * G4 · the notes and the evidence that the light of a sky leaves with each cell, and the kernel that
 * takes over cells whose rays kept clear of a change. See `kept-gather.ts`.
 */
import { FOLDED, PLACE } from '../../gpu-view/folding';
import { GATHERED_PLANE } from '../../g4/solve-help';

/** Words of a cell's note: a bit for each part of a grid over the World. */
export const GATHER_NOTE_WORDS = 16;
/** Words that a cell leaves in one batch: queries, samples with light and the most of one, the
 * samples that it took, and samples with light, the most and the total for each sheet. */
export const gatherItemWords = (sheets: number): number => 4 + 3 * sheets;
export const TAKE_OVER_UNIFORM_WORDS = 12;

/** Marks every part of the grid that a ray comes near: along its longest axis, slab after slab. */
export const NOTE_WAY_WGSL = /* wgsl */ `
/** Whether the rays of the item at hand are noted. */
var<private> noting: bool;
var<private> passed: array<u32, ${GATHER_NOTE_WORDS}>;
fn noteWay(o: vec3f, d: vec3f, t: f32) {
	const MARGIN = 2e-3;
	let cells = vec3f(u.noteCells.xyz);
	let a = (o - u.noteFrom.xyz) * u.noteScale.xyz;
	let v = d * u.noteScale.xyz;
	let inv = safeInverse(v);
	let side0 = (vec3f(-MARGIN) - a) * inv;
	let side1 = (cells + MARGIN - a) * inv;
	let near = min(side0, side1);
	let far = max(side0, side1);
	let t0 = max(0., max(near.x, max(near.y, near.z)));
	let t1 = min(t, min(far.x, min(far.y, far.z)));
	if (t0 > t1 + MARGIN) { return; }
	let long = abs(v) * max(0., t1 - t0);
	var axis = select(0u, 1u, long.y > long.x);
	if (long.z > long[axis]) { axis = 2u; }
	let p = a + v * t0;
	let q = a + v * t1;
	let lo = vec3u(clamp(floor(min(p, q) - MARGIN), vec3f(0.), cells - 1.));
	let hi = vec3u(clamp(floor(max(p, q) + MARGIN), vec3f(0.), cells - 1.));
	for (var i = lo[axis]; i <= hi[axis]; i++) {
		var from_ = lo;
		var to_ = hi;
		if (long[axis] >= 1.) {
			let s0 = clamp((f32(i) - MARGIN - a[axis]) * inv[axis], t0, t1);
			let s1 = clamp((f32(i) + 1. + MARGIN - a[axis]) * inv[axis], t0, t1);
			let e0 = a + v * s0;
			let e1 = a + v * s1;
			from_ = vec3u(clamp(floor(min(e0, e1) - MARGIN), vec3f(0.), cells - 1.));
			to_ = vec3u(clamp(floor(max(e0, e1) + MARGIN), vec3f(0.), cells - 1.));
		}
		from_[axis] = i;
		to_[axis] = i;
		for (var z = from_.z; z <= to_.z; z++) {
			for (var y = from_.y; y <= to_.y; y++) {
				for (var x = from_.x; x <= to_.x; x++) {
					let bit = x + u.noteCells.x * (y + u.noteCells.y * z);
					passed[bit >> 5u] |= 1u << (bit & 31u);
				}
			}
		}
	}
}
`;

/** A whole number as two words, and its sum into two. */
export const WORDS_WGSL = /* wgsl */ `
/**
 * A whole number as two words, the sign in the upper one. The size is split first and then negated:
 * a float has no digits for 2³² less a little, so a small number below zero would become −256.
 */
fn wordsOf(value: f32) -> vec2u {
	let size = round(abs(value));
	let high = floor(size / 4294967296.);
	let words = vec2u(u32(size - high * 4294967296.), u32(high));
	if (value >= 0.) { return words; }
	return vec2u(~words.x + 1u, ~words.y + select(0u, 1u, words.x == 0u));
}
/** Adds what an item found to the notes of its batch; \`total\` is in steps of its source. */
fn noteLit(note: u32, count: u32, most: u32) {
	atomicAdd(&landed[note + 2u], count);
	atomicMax(&landed[note + 3u], most);
}
fn noteSheet(note: u32, s: u32, count: u32, most: u32, steps: f32) {
	let at = note + 4u + 4u * s;
	atomicAdd(&landed[at], count);
	atomicMax(&landed[at + 1u], most);
	let total = wordsOf(steps);
	let low = atomicAdd(&landed[at + 2u], total.x);
	atomicAdd(&landed[at + 3u], total.y + select(0u, 1u, low + total.x < low));
}
`;

export const takeOverProgram = (): string => /* wgsl */ `
struct Uniforms {
	cells: u32, oldCells: u32, sheets: u32, taken: u32,
	planes: u32, oldPlanes: u32, evidence: u32, oldEvidence: u32,
	/** First word of the notes of the source, words of one batch there, and steps of its integers. */
	note: u32, scale: f32, noteWords: u32, spare: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
/** Of each cell its place before, and then the parts of the grid that changed. */
@group(0) @binding(1) var<storage, read> asked: array<u32>;
@group(0) @binding(2) var<storage, read> oldPlanes: array<vec2u>;
@group(0) @binding(3) var<storage, read> oldEvidence: array<u32>;
@group(0) @binding(4) var<storage, read_write> planes: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> evidence: array<u32>;
@group(0) @binding(6) var<storage, read_write> landed: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> taken: array<u32>;
${WORDS_WGSL}
@compute @workgroup_size(64) fn takeOver(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	const NOTE = ${GATHER_NOTE_WORDS}u;
	let cell = g.x;
	if (cell >= u.cells) { return; }
	let old = asked[cell];
	if (old == 0xffffffffu) { return; }
	let seen = u.oldEvidence + NOTE * old;
	for (var w = 0u; w < NOTE; w++) {
		if ((oldEvidence[seen + w] & asked[u.cells + w]) != 0u) { return; }
	}
	for (var w = 0u; w < NOTE; w++) { evidence[u.evidence + NOTE * cell + w] = oldEvidence[seen + w]; }
	let words = 4u + 3u * u.sheets;
	for (var b = 0u; b < 8u; b++) {
		for (var c = 0u; c < 3u; c++) {
			planes[u.planes + 3u * (b * u.cells + cell) + c] = oldPlanes[u.oldPlanes + 3u * (b * u.oldCells + old) + c];
		}
		let to_ = u.evidence + NOTE * u.cells + words * (8u * cell + b);
		let from_ = u.oldEvidence + NOTE * u.oldCells + words * (8u * old + b);
		for (var w = 0u; w < words; w++) { evidence[to_ + w] = oldEvidence[from_ + w]; }
		let note = u.note + b * u.noteWords;
		atomicAdd(&landed[note + 1u], oldEvidence[from_]);
		if (oldEvidence[from_ + 1u] > 0u) { noteLit(note, oldEvidence[from_ + 1u], oldEvidence[from_ + 2u]); }
		for (var s = 0u; s < u.sheets; s++) {
			let at = from_ + 4u + 3u * s;
			if (oldEvidence[at] == 0u) { continue; }
			noteSheet(note, s, oldEvidence[at], oldEvidence[at + 1u], bitcast<f32>(oldEvidence[at + 2u]) * u.scale);
		}
	}
	if (u.spare == 0u) {
		for (var k = 0u; k < 40u; k++) {
			planes[u.planes + ${GATHERED_PLANE.moments}u * u.cells + 40u * cell + k] = oldPlanes[u.oldPlanes + ${GATHERED_PLANE.moments}u * u.oldCells + 40u * old + k];
		}
	} else {
		for (var c = 0u; c < 3u; c++) {
			planes[u.planes + ${GATHERED_PLANE.shown}u * u.cells + 3u * cell + c] = oldPlanes[u.oldPlanes + ${GATHERED_PLANE.sky}u * u.oldCells + 3u * old + c];
		}
	}
	taken[u.taken + cell] = 1u;
}
`;
