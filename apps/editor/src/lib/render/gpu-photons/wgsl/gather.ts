/**
 * WS9 · light gathered at the receiver, on the GPU: `receiver-gather.ts` and `reflected-gather.ts`
 * with the same draws. One item is one cell in one batch, and leaves every sample that brought light.
 */
import { FOLDED, PLACE } from '../../gpu-view/folding';
import { GATHERED_PLANE } from '../../g4/solve-help';
import { SPECTRAL_BUNDLE_LANES } from '../../g4/wavelength-lanes';
import { HASH_WGSL } from '../../gpu-view/wgsl/random';
import { INTERSECT_WGSL } from '../../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../../gpu-view/wgsl/materials';
import { SCATTER_WGSL } from '../../gpu-view/wgsl/scatter';
import { SPECTRUM_WGSL } from '../../gpu-view/wgsl/spectrum';
import { ROOT_BITS } from '../../g4/photon-records';
import { airWgsl } from '../../gpu-view/wgsl/air';
import { LANES_WGSL, TABLES_WGSL } from './lanes';
import { GATHER_NOTE_WORDS, NOTE_WAY_WGSL, WORDS_WGSL } from './kept-gather';
import { SHEET_WGSL } from './sheet';

import { gatherPointsWgsl } from './gather-points';
import { GATHER_ROWS } from './gather-rows';

export { GATHER_ROWS };

/** Words of what an item is asked, of its record and of one sample. */
export const GATHER_ASKED = 8;
export const GATHER_RECORD = 4;
/**
 * How many sheets a reduced gather keeps evidence for. A World takes the smallest that holds all of
 * its sheets; one with more than the largest leaves the rest unresolved.
 */
export const GATHER_SHEET_TIERS = [16, 32, 64, 128] as const;
/** Words of a record before its evidence by sheet: 13 vec4u. */
export const GATHER_REDUCED_BASE = 52;
/** Three words for each sheet; four sheets fill three vec4u. */
export const gatherReducedRecord = (tracked: number): number => GATHER_REDUCED_BASE + tracked * 3;
export const GATHER_SAMPLE = 16;
/** Words of a sample: direction, item and place there, first node, sheet ordinal, draw index, and weights. */
export const SAMPLE = { direction: 0, key: 3, node: 4, sheet: 5, draw: 6, weights: 8 } as const;
export const GATHER_UNIFORM_WORDS = 32;
export type GatherLaws = {
	/** The estimators' own constants, which decide what each sample is worth. */
	readonly photons: number;
	readonly candidates: number;
	readonly joinDraws: number;
	readonly rareShare: number;
	readonly aimedDraws: number;
	readonly aimedMargin: number;
	readonly flatSolidAngle: number;
	readonly maxSheets: number;
	readonly lattice: readonly number[];
	/** Sheets that `gatherDirectReduced` keeps evidence for, a multiple of four. */
	readonly trackedSheets: number;
	/** Its light stays on the GPU, and `gatherDirectReduced` is the only kernel. */
	readonly resident?: boolean;
};

const UNIFORMS_WGSL = /* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, basis: u32,
	rects: u32, rectCount: u32, cells: u32, groups: u32,
	first: u32, count: u32, room: u32, groupCount: u32,
	/** Area of all sheets. */
	seed: u32, area: f32, spare0: u32, spare1: u32,
	/** For light that stays here: the row of each source, how many cells, and words of evidence. */
	planes: u32, planeCells: u32, evidence: u32, spare2: u32,
	/** The grid that the rays of a sky are noted on, and how many sheets the World has. */
	noteFrom: vec4f, noteScale: vec4f, noteCells: vec4u,
}
/** Of each item \`asked\` holds its cell, samples and two seeds, the last of which is negative for light
 * that reflected once; then its source, photons and the name of the cell. */
`;

/** Leaves one sample as a row, for the thread that asked. */
const LEAVE_WGSL = /* wgsl */ `	var sum = 0.;
	for (var j = 0u; j < 8u; j++) { sum += weights[j]; }
	if (!(sum > 0.)) { return; }
	let i = atomicAdd(&landed, 1u);
	let key = item | (samples << ${ROOT_BITS}u);
	samples++;
	if (i >= u.room) { return; }
	let row = ${GATHER_SAMPLE / 4}u * i;
	const NORM = ${400 / SPECTRAL_BUNDLE_LANES}.;
	deposits[row] = vec4u(bitcast<vec3u>(direction), key);
	deposits[row + 1u] = vec4u(node, activeSheetIdx, activeDrawIdx, 0u);
	deposits[row + 2u] = bitcast<vec4u>(NORM * vec4f(weights[0], weights[1], weights[2], weights[3]));
	deposits[row + 3u] = bitcast<vec4u>(NORM * vec4f(weights[4], weights[5], weights[6], weights[7]));
`;

const CELLS_WGSL = (
	laws: GatherLaws,
) => /* wgsl */ `@compute @workgroup_size(64) fn gatherCells(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	item = u.first + g.x;
	let what = asked[2u * item];
	let of_ = asked[2u * item + 1u];
	backsBlock = true;
	let header = launch[u.cells + what.x];
	let count = (bitcast<u32>(launch[u.cells + what.x + 1u].w) - bitcast<u32>(header.w)) / ${GATHER_ROWS.triangle}u;
	if (count > 0u) {
		activeSheetIdx = NONE;
		streamState = vec4u(u.seed, of_.w, what.z, what.w);
		for (var i = 0u; i < 12u; i++) { nextWord(); }
		if (bitcast<i32>(what.w) < 0) {
			for (var k = 0u; k < what.y && !lost; k++) {
				activeDrawIdx = k;
				let u0 = next(); let u1 = next(); let u2 = next();
				gatherReflected(pointOn(header, count, u0, u1, u2), of_.x, of_.y, of_.z);
			}
		} else {
			const LATTICE = vec4f(${laws.lattice.join(', ')});
			let s0 = next(); let s1 = next(); let s2 = next(); let s3 = next();
			let shift = vec4f(s0, s1, s2, s3);
			let word = nextWord();
			let sky = launch[of_.x + 1u].w != 0.;
			let runCell = sky || cellCanReachDistant(header, count, of_.x);
			for (var k = 0u; k < what.y && !lost && runCell; k++) {
				activeDrawIdx = k;
				let spread = fract(shift + f32(k) * LATTICE);
				let p = pointOnStratified(header, count, k, what.y, spread.xy);
				heroWord = word + k * (0xffffffffu / what.y + 1u);
				if (!sky) { gatherAtPoint(p, of_.x); continue; }
				for (var i = 0u; i < u.groupCount; i++) {
					let group = numbers(u.groups + i);
					var anyFront = false;
					for (var j = 0u; j < group.y; j++) {
						let s = sheetAt(group.x + ${GATHER_ROWS.sheet}u * j);
						let sc = s.centre - p.position;
						if (dot(sc, p.normal) + abs(dot(s.u, p.normal)) + abs(dot(s.v, p.normal)) > 0.) {
							anyFront = true;
							break;
						}
					}
					if (!anyFront) { continue; }
					let firstSheet = sheetAt(group.x);
					if (!isSmooth(Glass(1.5, sheetRoughness(firstSheet.material)))) {
						gatherFromSource(p, of_.x, group, 1.);
					}
					for (var j = 0u; j < group.y; j++) {
						gatherEvenSky(p, of_.x, group.x + ${GATHER_ROWS.sheet}u * j, spread.z, spread.w);
					}
				}
			}
		}
	}
	roots[item] = vec4u(select(1u, 0u, lost), queries, samples, 0u);
}
`;

const gatherWgsl = (laws: GatherLaws) => /* wgsl */ `
/** A point that lies on nothing known: it is lifted off its surface, but may meet anything. */
const ANON = 0xfffffffeu;

var<private> streamState: vec4u;
/** The direct samples of this cell are points of a scrambled Sobol set. */
var<private> evenPoints: bool;
/** The way to a small light is the point's own, not the next draw's. */
var<private> evenWay: bool;
var<private> evenWayAt: vec2f;
fn nextWord() -> u32 {
	var s = streamState;
	let t = s.x + s.y + s.w;
	s.w += 1u;
	s.x = s.y ^ (s.y >> 9u);
	s.y = s.z + (s.z << 3u);
	s.z = ((s.z << 21u) | (s.z >> 11u)) + t;
	streamState = s;
	return t;
}
fn next() -> f32 { return unit(nextWord()); }
fn spareDraw() -> f32 { return next(); }

var<private> item: u32;
var<private> samples: u32;
var<private> queries: u32;
var<private> lost: bool;

/** Single-writer direct gather reduction state (gatherDirectReduced). */
var<private> reduceMode: bool;
/** Whether the light stays with its cell; eye paths sample the direct light of the sun themselves. */
var<private> reduceKept: bool;
var<private> reduceArea: f32;
var<private> reduceMatRow: u32;
var<private> reduceNormal: vec3f;
var<private> accSum: vec3f;
var<private> accLitMax: f32;
var<private> accLitCount: u32;
var<private> accShown: vec3f;
var<private> accUMom: vec4f;
var<private> accUBands: array<f32, 36>;
var<private> activeSheetIdx: u32;
var<private> activeDrawIdx: u32;
var<private> drawTotalSize: f32;
var<private> drawSheetSize: array<f32, ${laws.trackedSheets}>;
var<private> sheetPos: array<u32, ${laws.trackedSheets}>;
var<private> sheetTot: array<f32, ${laws.trackedSheets}>;
var<private> sheetMax: array<f32, ${laws.trackedSheets}>;

fn flushDrawEvidence() {
	if (drawTotalSize > 0.) {
		accLitCount += 1u;
		accLitMax = max(accLitMax, drawTotalSize);
		drawTotalSize = 0.;
	}
	for (var s = 0u; s < ${laws.trackedSheets}u; s++) {
		let v = drawSheetSize[s];
		if (v > 0.) {
			sheetPos[s] += 1u;
			sheetTot[s] += v;
			sheetMax[s] = max(sheetMax[s], v);
			drawSheetSize[s] = 0.;
		}
	}
}

const GATHER_BANDS = array<f32, 11>(430., 480., 487.5, 495., 502.5, 510., 570., 577.5, 585., 592.5, 600.);
fn bandOfNode(nodeIdx: u32) -> u32 {
	let nm = 380.25 + 0.5 * f32(nodeIdx);
	var b = 0u;
	while (b < 11u && nm >= GATHER_BANDS[b]) { b++; }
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
fn reduceSample(direction: vec3f) {
	const NORM = ${400 / SPECTRAL_BUNDLE_LANES}.;
	var power = 0.;
	var rgb = vec3f(0.);
	let dualRow = u.spare0;
	for (var j = 0u; j < 8u; j++) {
		let w = weights[j] * NORM;
		power += w;
		rgb += w * launch[dualRow + node + 100u * j].xyz;
	}
	if (!(power > 0.)) { return; }
	accSum += rgb;
	let size = (abs(rgb.x) + abs(rgb.y) + abs(rgb.z)) * reduceArea;
	if (size > 0.) {
		drawTotalSize += size;
		if (activeSheetIdx < ${laws.trackedSheets}u) {
			drawSheetSize[activeSheetIdx] += size;
		}
	}
	if (reduceMatRow == NONE) { return; }
	let cosIn = dot(direction, reduceNormal);
	if (!(cosIn > 1e-12)) { return; }
	let matInfo = numbers(reduceMatRow);
	let termRow = matInfo.x;
	let incRow = matInfo.y;
	let isLambert = matInfo.z != 0u;
	let exit0 = bitcast<f32>(matInfo.w);
	if (!reduceKept) {
		let angular = select(exit0 * sampleIncTable(incRow, cosIn) / PI, 1. / PI, isLambert);
		for (var j = 0u; j < 8u; j++) {
			accShown += (weights[j] * NORM * angular) * launch[termRow + node + 100u * j].xyz;
		}
		return;
	}
	let into = select(sampleIncTable(incRow, cosIn) / PI, 1., isLambert);
	accUMom.w += power;
	for (var j = 0u; j < 8u; j++) {
		let nj = node + 100u * j;
		let term = (weights[j] * NORM * into) * launch[termRow + nj].xyz;
		accUMom.x += term.x;
		accUMom.y += term.y;
		accUMom.z += term.z;
		let b3 = 3u * bandOfNode(nj);
		accUBands[b3] += term.x;
		accUBands[b3 + 1u] += term.y;
		accUBands[b3 + 2u] += term.z;
	}
}

/** The light of the sample at hand, before its weight. */
var<private> heroWord: u32;
/** What the light is worth beyond the cell itself, where it reflected on its way. */
var<private> reflecting: bool;
var<private> mirrorHit: Hit;
var<private> mirrorPoint: SurfacePoint;
/** The way from the mirror to the cell, and the side of the mirror that shows there. */
var<private> mirrorOut: vec3f;
var<private> mirrorFacing: vec3f;
var<private> mirrorCell: f32;
var<private> mirrorCos: f32;
var<private> mirrorAir: f32;
/** Whether clouds may stand before the source. */
var<private> clouded: bool;

fn leave(direction: vec3f) {
	if (reduceMode) {
		reduceSample(direction);
		return;
	}
${laws.resident ? '' : LEAVE_WGSL}
}

struct Near { hit: Hit, met: bool }
fn look(start: Start, d: vec3f) -> Near {
	queries++;
	let h = nearestHit(start, d);
	if (overflowed) { lost = true; }
${laws.resident ? '	if (noting) { noteWay(start.position, d, h.t); }' : ''}
	return Near(h, h.t < FAR);
}
/** Whether an area light stands in the way of light that travels along \`-d\` to \`a\`. */
fn lampBetween(a: vec3f, d: vec3f, most: f32) -> bool {
	for (var i = 0u; i < u.rectCount; i++) {
		let row = u.rects + 3u * i;
		let e1 = launch[row + 1u].xyz;
		let e2 = launch[row + 2u].xyz;
		let n = normalize(cross(e1, e2));
		let c = dot(n, d);
		if (!(c > 0.)) { continue; }
		let t = dot(n, launch[row].xyz - a) / c;
		if (!(t > 0.) || !(t < min(most, 1e4))) { continue; }
		let p = a + t * d - launch[row].xyz;
		if (abs(dot(p, e1)) <= dot(e1, e1) && abs(dot(p, e2)) <= dot(e2, e2)) { return true; }
	}
	return false;
}

struct Way { through: vec3f, open: bool }
/** The way from a surface to its source: only smooth sheets let light through. */
fn toSource(from_: Start, d: vec3f) -> Way {
	const SHUT = Way(vec3f(0.), false);
	var start = from_;
	var through = vec3f(1.);
	for (var i = 0u; i < ${laws.maxSheets}u; i++) {
		let n = look(start, d);
		if (lost || lampBetween(start.position, d, select(FAR, n.hit.t, n.met))) { return SHUT; }
		through *= throughFog(start.position, d, select(FAR, n.hit.t, n.met));
		if (!n.met) { return Way(through, true); }
		let info = entryInfo(n.hit.entry);
		if ((info.w & F_SHEET) == 0u || sheetRoughness(info.y) > 0.) { return SHUT; }
		let s = surfacePoint(n.hit, start, d);
		let cosine = min(1., abs(dot(d, s.normal)));
		let way = crossSheet(info.y, s.normal, d, next(), sheetReturn(info.y, cosine), sheetTransmission(info.y, cosine));
		if (way.kind != S_THROUGH) { return SHUT; }
		through *= way.weight;
		start = Start(s.position, s.normal, n.hit.entry, n.hit.slot);
	}
	return SHUT;
}

struct Sheet { centre: vec3f, occurrence: u32, u: vec3f, area: f32, v: vec3f, material: u32, normal: vec3f, faces: vec3f }
fn sheetAt(row: u32) -> Sheet {
	let a = launch[row]; let b = launch[row + 1u]; let c = launch[row + 2u];
	return Sheet(a.xyz, bitcast<u32>(a.w), b.xyz, b.w, c.xyz, bitcast<u32>(c.w), launch[row + 3u].xyz, launch[row + 4u].xyz);
}
/** Whether the ray meets the rectangle, a hair too large. */
fn crosses(s: Sheet, at: vec3f, d: vec3f, exit: f32, slack: f32) -> bool {
	let way = s.centre - at;
	let t = dot(way, s.normal) / exit;
	if (!(t > 0.)) { return false; }
	let q = t * d - way;
	return abs(dot(q, s.u)) <= dot(s.u, s.u) * slack && abs(dot(q, s.v)) <= dot(s.v, s.v) * slack;
}
fn anyCrosses(group: vec4u, at: vec3f, d: vec3f, exit: f32, slack: f32) -> bool {
	for (var i = 0u; i < group.y; i++) { if (crosses(sheetAt(group.x + ${GATHER_ROWS.sheet}u * i), at, d, exit, slack)) { return true; } }
	return false;
}
/** The sheet among \`count\` from \`first\` that is seen along \`d\`. */
struct Seen { start: Start, normal: vec3f, material: u32, sheetIdx: u32, met: bool, air: f32 }
fn seenSheet(p: Start, d: vec3f, first: u32, count: u32) -> Seen {
	var seen = Seen(p, vec3f(0.), 0u, NONE, false, 1.);
	let n = look(p, d);
	if (!n.met || lost) { return seen; }
	let info = entryInfo(n.hit.entry);
	var mine = false;
	var sheetIdx = NONE;
	for (var i = 0u; i < count; i++) {
		let sRow = first + ${GATHER_ROWS.sheet}u * i;
		if (bitcast<u32>(launch[sRow].w) == info.z) {
			mine = true;
			sheetIdx = bitcast<u32>(launch[sRow + 3u].w);
		}
	}
	if (!mine || lampBetween(p.position, d, n.hit.t)) { return seen; }
	let s = surfacePoint(n.hit, p, d);
	return Seen(Start(s.position, s.normal, n.hit.entry, n.hit.slot), s.normal, info.y, sheetIdx, true, throughFog(p.position, d, n.hit.t));
}

struct Arrival { toward: vec3f, value: vec3f, valid: bool }
fn sampleSource(row: u32) -> Arrival {
	let a = launch[row];
	let b = launch[row + 1u];
	if (b.w == 0.) {
		var u1 = next();
		var u2 = next();
		if (evenWay) { u1 = evenWayAt.x; u2 = evenWayAt.y; }
		return Arrival(select(a.xyz, coneOf(a.xyz, a.w, u1, u2), a.w > 0.), b.xyz, true);
	}
	// The halo of the sky, in proportion to its light.
	let u0 = next();
	let u1 = next();
	let u2 = next();
	let n = bitcast<vec4u>(a);
	if (!(b.x > 0.)) { return Arrival(vec3f(0.), vec3f(0.), false); }
	let wanted = u0 * b.x;
	var low = 0u;
	var high = n.x * n.y - 1u;
	while (low < high) {
		let mid = (low + high) >> 1u;
		if (launchFloat(n.w, mid) > wanted) { high = mid; } else { low = mid + 1u; }
	}
	let j = f32(low / n.x);
	let top = cos(j * PI / f32(n.y));
	let y = top + u1 * (cos((j + 1.) * PI / f32(n.y)) - top);
	let colour = launch[n.z + low].xyz;
	let d = alongSphere(y, (f32(low % n.x) + u2) * 2. * PI / f32(n.x));
	return Arrival(d, colour * (b.x / luminance(colour)), true);
}
/** The sky without its halo. */
fn evenSky(row: u32, d: vec3f) -> vec3f {
	let n = numbers(row);
	let r = launch[n.z + cellOfSky(d, n.x, n.y)];
	return r.w * r.xyz;
}
/** Full sky radiance (even + halo) for exact smooth-sheet solid-angle sampling. */
fn fullSky(row: u32, d: vec3f) -> vec3f {
	let n = numbers(row);
	return launch[n.z + cellOfSky(d, n.x, n.y)].xyz;
}

/** Light per solid angle that a broad mirror sends along \`out\`, over the light that lands. */
fn reflection(m: u32, ns: vec3f, ng: vec3f, incoming: vec3f, out: vec3f) -> vec3f {
	let wo = -incoming;
	if (dot(wo, ns) <= 0. || dot(out, ns) <= 0. || dot(wo, ng) * dot(out, ng) <= 0.) { return vec3f(0.); }
	let f = frameOf(ns);
	let local = toLocal(f, wo);
	return scatter(lobesOf(m, local, false), local, toLocal(f, out)).specular * turning(wo, out, ns, ng);
}
/** Chance that a joined photon, not a direction, supplies this path. */
fn joinedShare(density: f32, cosX: f32, cosP: f32, r2: f32) -> f32 {
	let joined = ${laws.joinDraws}. * density;
	return joined / (joined + cosX * cosP / (PI * r2));
}
/** What light from \`d\` is worth to the cell that the mirror shows to; negative drops it. */
fn worthOf(d: vec3f, exit: f32) -> vec3f {
	const DROPPED = vec3f(-1.);
	let ns = mirrorPoint.shading;
	let m = entryInfo(mirrorHit.entry).y;
	let wo = d;
	if (dot(wo, ns) <= 0. || dot(mirrorOut, ns) <= 0. || dot(wo, mirrorPoint.normal) * dot(mirrorOut, mirrorPoint.normal) <= 0.) { return DROPPED; }
	let f = reflection(m, ns, mirrorPoint.normal, -d, mirrorOut);
	let density = dot(d, mirrorFacing) / (abs(exit) * u.area);
	let share = 1. - joinedShare(density, mirrorCell, abs(mirrorCos), mirrorHit.t * mirrorHit.t);
	const RARE = ${laws.rareShare};
	if (share < RARE && next() * RARE >= share) { return DROPPED; }
	return f * (max(share, RARE) * PI * mirrorAir / abs(mirrorCos));
}

struct SmoothSheetWeights { ok: bool, tProb: f32, rProb: f32, tWeight: vec3f }
/** Exact conditioned transfer for smooth-delta thin sheets (\`roughness <= 0.045\`), matching
 * \`crossRough\` up to 128 bounces with zero Fresnel roulette noise. */
fn smoothSheetWeights(m: u32, cosTheta: f32) -> SmoothSheetWeights {
	let r = sheetRoughness(m);
	if (!isSmooth(Glass(1.5, r)) || !(cosTheta > 1e-9)) {
		return SmoothSheetWeights(false, 0., 0., vec3f(0.));
	}
	let f = fresnelSided(min(1., cosTheta), 1.5);
	if (f >= 1.) { return SmoothSheetWeights(true, 0., 1., vec3f(0.)); }
	let denom = 1. + f;
	let f2 = f * f;
	let f4 = f2 * f2;
	let f8 = f4 * f4;
	let f16 = f8 * f8;
	let f32_ = f16 * f16;
	let f64 = f32_ * f32_;
	let f128 = f64 * f64;
	let f126 = select(f128 / f2, 0., f < 1e-6);
	let tProb = max(0., (1. - f) / denom * (1. - f128));
	let rProb = max(0., f + (1. - f) * f / denom * (1. - f126));
	let filtered = (materialFlags(m) & M_FILTERED) != 0u;
	let filt = select(vec3f(1.), materialRow(m, 3u).xyz, filtered);
	return SmoothSheetWeights(true, tProb, rProb, tProb * filt);
}

fn emitFromSourceBranch(p: Start, group: vec4u, s: Arrival, n: vec3f, entry: f32, portion: f32, d: vec3f, weight: vec3f) {
	let cos_ = dot(d, p.normal);
	let exit = dot(d, n);
	if (!(cos_ > 0.) || abs(exit) < 1e-9) { return; }
	if (!anyCrosses(group, p.position, d, exit, 1. + 1e-6)) { return; }
	var worth = vec3f(1.);
	if (reflecting) {
		worth = worthOf(d, exit);
		if (worth.x < 0.) { return; }
	}
	let seen = seenSheet(p, d, group.x, group.y);
	if (!seen.met) { return; }
	let open_ = toSource(seen.start, s.toward);
	if (!open_.open) { return; }
	setOut(heroWord);
	scaleBy(weight);
	scaleBy(open_.through);
	scaleBy(s.value);
	var air = seen.air;
	if (clouded) { air *= throughCloud(seen.start.position, s.toward); }
	scaleBy(vec3f(portion * air * entry * cos_ / abs(exit)));
	if (reflecting) { scaleBy(worth); }
	activeSheetIdx = seen.sheetIdx;
	leave(select(d, -mirrorOut, reflecting));
}

fn gatherFromSource(p: Start, row: u32, group: vec4u, portion: f32) {
	let s = sampleSource(row);
	clouded = launch[row + 1u].w == 0. && numbers(row + 2u).x != 0u;
	if (!s.valid) { return; }
	let first = sheetAt(group.x);
	let n = first.normal;
	let entry = abs(dot(s.toward, n));
	if (!(entry > 1e-9)) { return; }
	let sw = smoothSheetWeights(first.material, entry);
	if (sw.ok) {
		if (sw.tProb > 0.) { emitFromSourceBranch(p, group, s, n, entry, portion, s.toward, sw.tWeight); }
		if (sw.rProb > 0.) {
			let refl = s.toward - 2. * dot(s.toward, n) * n;
			emitFromSourceBranch(p, group, s, n, entry, portion, refl, vec3f(sw.rProb));
		}
		return;
	}
	let photon = -s.toward;
	let face = select(first.faces.y, first.faces.x, dot(photon, n) < 0.) * n;
	let choice = next();
	let way = crossSheet(first.material, face, photon, choice, 0., vec3f(1.));
	if (way.kind == S_LOST) { return; }
	emitFromSourceBranch(p, group, s, n, entry, portion, -way.direction, way.weight);
}

fn gatherAtPoint(p: Start, row: u32) {
	let towards = launch[row].xyz;
	for (var g = 0u; g < u.groupCount; g++) {
		let group = numbers(u.groups + g);
		let first = sheetAt(group.x);
		let exit = dot(towards, first.normal);
		let isSmoothSheet = isSmooth(Glass(1.5, sheetRoughness(first.material)));
		let aimed = !isSmoothSheet && abs(exit) > 1e-9 && dot(towards, p.normal) > 0. && anyCrosses(group, p.position, towards, exit, ${laws.aimedMargin});
		let draws = select(1u, ${laws.aimedDraws}u, aimed);
		for (var i = 0u; i < draws; i++) { gatherFromSource(p, row, group, 1. / f32(draws)); }
	}
}

/** Solid angle of a rectangle in a plane \`z\` away, without the loss of digits of its corner angles
 * (Van Oosterom and Strackee 1983, for each half). */
fn rectangleAngle(x0: f32, x1: f32, y0: f32, y1: f32, z: f32) -> f32 {
	let a = vec3f(x0, y0, z); let b = vec3f(x1, y0, z); let c = vec3f(x1, y1, z); let d = vec3f(x0, y1, z);
	let la = length(a); let lb = length(b); let lc = length(c); let ld = length(d);
	let det = z * (x1 - x0) * (y1 - y0);
	let ac = dot(a, c);
	return 2. * (atan2(det, la * lb * lc + dot(a, b) * lc + ac * lb + dot(b, c) * la)
		+ atan2(det, la * lc * ld + ac * ld + dot(a, d) * lc + dot(c, d) * la));
}
struct Aim { direction: vec3f, solidAngle: f32 }
/** A direction even over the solid angle of a sheet, the one that \`aimAtSheet\` draws. */
fn aimAtSheet(s: Sheet, at: vec3f, a: f32, b: f32) -> Aim {
	let c = s.centre - at;
	let lu = length(s.u);
	let lv = length(s.v);
	let mid = vec3f(dot(c, s.u) / lu, dot(c, s.v) / lv, dot(c, s.normal));
	let x0 = mid.x - lu; let x1 = mid.x + lu; let y0 = mid.y - lv; let y1 = mid.y + lv;
	let z = abs(mid.z);
	if (!(z > 1e-9)) { return Aim(vec3f(0.), 0.); }
	var angle = rectangleAngle(x0, x1, y0, y1, z);
	var x = x0 + a * (x1 - x0);
	var y = y0 + b * (y1 - y0);
	if (angle > ${laws.flatSolidAngle}) {
		// The column that leaves a share \`a\` of the angle on its one side.
		let wanted = a * angle;
		var lo = x0;
		var hi = x1;
		x = z * tan(mix(atan(lo / z), atan(hi / z), a));
		for (var i = 0u; i < 12u; i++) {
			x = clamp(x, lo, hi);
			let off = rectangleAngle(x0, x, y0, y1, z) - wanted;
			if (off > 0.) { hi = x; } else { lo = x; }
			let d2 = x * x + z * z;
			let slope = z / d2 * (y1 / sqrt(d2 + y1 * y1) - y0 / sqrt(d2 + y0 * y0));
			let to = x - off / slope;
			if (abs(to - x) <= 2e-7 * abs(x)) { break; }
			x = select(z * tan(0.5 * (atan(lo / z) + atan(hi / z))), to, to >= lo && to <= hi);
		}
		// What is left to one, on either side, keeps its digits at a reveal.
		let d2 = x * x + z * z;
		let r0 = sqrt(d2 + y0 * y0);
		let r1 = sqrt(d2 + y1 * y1);
		let h = mix(y0 / r0, y1 / r1, b);
		let up = select(-1., 1., h >= 0.);
		let left0 = select(1. - up * y0 / r0, d2 / (r0 * (r0 + up * y0)), up * y0 > 0.);
		let left1 = select(1. - up * y1 / r1, d2 / (r1 * (r1 + up * y1)), up * y1 > 0.);
		let left = mix(left0, left1, b);
		y = clamp(up * (1. - left) * sqrt(d2 / max(1e-30, left * (2. - left))), y0, y1);
	} else { angle = s.area * z / pow(x * x + y * y + z * z, 1.5); }
	return Aim(normalize(x / lu * s.u + y / lv * s.v + mid.z * s.normal), angle);
}

fn emitSkyBranch(row: u32, seen: Seen, aim: Aim, cos_: f32, outDir: vec3f, weight: vec3f, full: bool) {
	let radiance = select(evenSky(row, outDir), fullSky(row, outDir), full);
	if (!(radiance.x + radiance.y + radiance.z > 0.)) { return; }
	let open_ = toSource(seen.start, outDir);
	if (!open_.open) { return; }
	setOut(heroWord);
	scaleBy(weight);
	scaleBy(open_.through);
	scaleBy(radiance);
	scaleBy(vec3f(seen.air * cos_ * aim.solidAngle));
	activeSheetIdx = seen.sheetIdx;
	leave(aim.direction);
}

/** Conservative hemisphere cull for smooth-delta sheets against upper-only (+1) or lower-only (-1) sky. */
fn sheetInSkyHemisphere(s: Sheet, at: vec3f, hemi: f32) -> bool {
	if (hemi == 0.) { return true; }
	let sc = s.centre - at;
	let uY = abs(s.u.y);
	let vY = abs(s.v.y);
	// Transmitted direction range in y: [sc.y - uY - vY, sc.y + uY + vY].
	if (hemi > 0.) {
		if (sc.y + uY + vY > 0.) { return true; }
	} else {
		if (sc.y - uY - vY < 0.) { return true; }
	}
	// Reflected direction: r = d - 2 * dot(d, n) * n => r.y = d.y - 2 * dot(d, n) * n.y.
	if (abs(s.normal.y) <= 1e-6) { return false; }
	let dn = dot(sc, s.normal);
	let rCenterY = sc.y - 2. * dn * s.normal.y;
	let rHalfY = abs(s.u.y - 2. * dot(s.u, s.normal) * s.normal.y) + abs(s.v.y - 2. * dot(s.v, s.normal) * s.normal.y);
	if (hemi > 0.) { return rCenterY + rHalfY > 0.; }
	return rCenterY - rHalfY < 0.;
}

fn gatherEvenSky(p: Start, row: u32, sheet: u32, a: f32, b: f32) {
	let s = sheetAt(sheet);
	let sc = s.centre - p.position;
	// Exact back-plane cull: if all 4 sheet corners lie behind the cell plane, skip Newton-Raphson & raytrace!
	if (dot(sc, p.normal) + abs(dot(s.u, p.normal)) + abs(dot(s.v, p.normal)) <= 0.) { return; }
	let isSmoothSheet = isSmooth(Glass(1.5, sheetRoughness(s.material)));
	if (isSmoothSheet && !sheetInSkyHemisphere(s, p.position, launch[row + 1u].y)) { return; }
	let aim = aimAtSheet(s, p.position, a, b);
	if (aim.solidAngle == 0.) { return; }
	let cos_ = dot(aim.direction, p.normal);
	if (!(cos_ > 0.)) { return; }
	let seen = seenSheet(p, aim.direction, sheet, 1u);
	if (!seen.met) { return; }
	let sw = smoothSheetWeights(seen.material, abs(dot(aim.direction, seen.normal)));
	if (sw.ok) {
		if (sw.tProb > 0.) { emitSkyBranch(row, seen, aim, cos_, aim.direction, sw.tWeight, true); }
		if (sw.rProb > 0.) {
			let refl = aim.direction - 2. * dot(aim.direction, seen.normal) * seen.normal;
			emitSkyBranch(row, seen, aim, cos_, refl, vec3f(sw.rProb), true);
		}
		return;
	}
	let choice = next();
	let way = crossSheet(seen.material, seen.normal, aim.direction, choice, 0., vec3f(1.));
	if (way.kind == S_LOST) { return; }
	emitSkyBranch(row, seen, aim, cos_, way.direction, way.weight, false);
}

/** Exact conservative test: can any point in cell AABB [cMin, cMax] with normal nCell cross sheet s along cone (d, cosR, sinR)? */
fn cellCanCrossSheetCone(cMin: vec3f, cMax: vec3f, nCell: vec3f, s: Sheet, d: vec3f, cosR: f32, sinR: f32) -> bool {
	if (dot(d, nCell) <= -sinR) { return false; }
	let exit = dot(d, s.normal);
	let absExit = abs(exit);
	if (absExit <= sinR + 1e-4) { return true; }
	let minExit = absExit - sinR;
	let maxExit = absExit + sinR;
	let c = 0.5 * (cMin + cMax);
	let h = 0.5 * (cMax - cMin);
	let way = s.centre - c;
	let signExit = select(-1., 1., exit > 0.);
	let wSigned = signExit * dot(way, s.normal);
	let wHalf = dot(abs(s.normal), h);
	let tMax = (wSigned + wHalf) / minExit;
	if (!(tMax > 0.)) { return false; }
	let tMin = max(0., (wSigned - wHalf) / maxExit);
	let tMid = 0.5 * (tMin + tMax);
	let tHalf = 0.5 * (tMax - tMin);
	let q0 = tMid * d - way;
	let chord = sqrt(max(0., 2. - 2. * cosR)) + 1e-4;
	let conePad = tMax * chord;
	let u2 = dot(s.u, s.u);
	let boundU = dot(abs(s.u), h) + tHalf * abs(dot(d, s.u)) + conePad * sqrt(u2);
	if (abs(dot(q0, s.u)) > u2 * 1.001 + boundU) { return false; }
	let v2 = dot(s.v, s.v);
	let boundV = dot(abs(s.v), h) + tHalf * abs(dot(d, s.v)) + conePad * sqrt(v2);
	if (abs(dot(q0, s.v)) > v2 * 1.001 + boundV) { return false; }
	return true;
}

/** Conservative cell-level cull for distant sources: returns false only if NO sample in the cell can ever hit any sheet. */
fn cellCanReachDistant(header: vec4f, triCount: u32, sourceRow: u32) -> bool {
	let first = bitcast<u32>(header.w);
	var cMin = vec3f(1e30);
	var cMax = vec3f(-1e30);
	for (var t = 0u; t < triCount; t++) {
		let row = first + ${GATHER_ROWS.triangle}u * t;
		let a = launch[row].xyz;
		let b = launch[row + 1u].xyz;
		let c = launch[row + 2u].xyz;
		cMin = min(cMin, min(a, min(b, c)));
		cMax = max(cMax, max(a, max(b, c)));
	}
	let src = launch[sourceRow];
	let towards = src.xyz;
	let cosR = clamp(1. - src.w / (2. * PI), -1., 1.);
	let sinR = sqrt(max(0., 1. - cosR * cosR)) + 1e-4;
	let nCell = header.xyz;
	for (var g = 0u; g < u.groupCount; g++) {
		let group = numbers(u.groups + g);
		let firstSheet = sheetAt(group.x);
		if (!isSmooth(Glass(1.5, sheetRoughness(firstSheet.material)))) { return true; }
		let dn = dot(towards, firstSheet.normal);
		let refl = towards - 2. * dn * firstSheet.normal;
		for (var j = 0u; j < group.y; j++) {
			let s = sheetAt(group.x + ${GATHER_ROWS.sheet}u * j);
			if (cellCanCrossSheetCone(cMin, cMax, nCell, s, towards, cosR, sinR)) { return true; }
			if (cellCanCrossSheetCone(cMin, cMax, nCell, s, refl, cosR, sinR)) { return true; }
		}
	}
	return false;
}

/** One sample of the light that comes by way of one sheet and one broad mirror. */
fn gatherReflected(p: Start, row: u32, lit: u32, litCount: u32) {
	if (litCount > 0u) {
		var sum = 0.;
		var kept = NONE;
		var keptTo = vec3f(0.);
		var keptR = 0.;
		var keptValue = vec3f(0.);
		var keptWeight = 0.;
		for (var i = 0u; i < ${laws.candidates}u; i++) {
			let at = lit + ${GATHER_ROWS.lit}u * oneOf(litCount, nextWord());
			let pick = next();
			let r0 = launch[at];
			let d = r0.xyz - p.position;
			let r2 = dot(d, d);
			if (!(r2 > 1e-12)) { continue; }
			let r = sqrt(r2);
			let to = d / r;
			let cosX = dot(to, p.normal);
			if (!(cosX > 0.)) { continue; }
			let r1 = launch[at + 1u];
			let r3 = launch[at + 3u];
			let f = reflection(bitcast<u32>(r1.w), launch[at + 2u].xyz, r1.xyz, r3.xyz, -to);
			let cosP = abs(dot(to, r1.xyz));
			let value = f * (joinedShare(r3.w, cosX, cosP, r2) * cosX / r2);
			let mean = 0.125 * (dot(launch[at + 4u], vec4f(1.)) + dot(launch[at + 5u], vec4f(1.)));
			let weight = mean * luminance(value);
			if (!(weight > 0.)) { continue; }
			sum += weight;
			if (pick * sum < weight) { kept = at; keptTo = to; keptR = r; keptValue = value; keptWeight = weight; }
		}
		if (kept != NONE) {
			let n = look(p, keptTo);
			if (n.met && entryInfo(n.hit.entry).z == bitcast<u32>(launch[kept].w) && abs(n.hit.t - keptR) <= 1e-4 * (1. + keptR)
				&& !lampBetween(p.position, keptTo, keptR)) {
				let nodeWord = bitcast<u32>(launch[kept + 2u].w);
				node = nodeWord & 0xffffu;
				activeSheetIdx = nodeWord >> 16u;
				lanes = 8u;
				let w0 = launch[kept + 4u];
				let w1 = launch[kept + 5u];
				for (var j = 0u; j < 4u; j++) { weights[j] = w0[j]; weights[j + 4u] = w1[j]; }
				scaleBy(keptValue * (sum / (${laws.candidates}. * keptWeight) * f32(litCount) / ${laws.photons}. * throughFog(p.position, keptTo, keptR)));
				leave(keptTo);
			}
		}
	}
	let u1 = next();
	let u2 = next();
	let to = toWorld(frameOf(p.normal), sampleCosine(u1, u2));
	mirrorCell = dot(to, p.normal);
	if (!(mirrorCell > 0.)) { return; }
	heroWord = nextWord();
	let n = look(p, to);
	if (!n.met || lost || !n.hit.receives) { return; }
	let info = entryInfo(n.hit.entry);
	if ((info.w & (F_SHEET | F_DIELECTRIC)) != 0u || materialRow(info.y, 7u).z == 0.) { return; }
	mirrorHit = n.hit;
	mirrorPoint = surfacePoint(n.hit, p, to);
	mirrorOut = -to;
	mirrorCos = dot(mirrorOut, mirrorPoint.normal);
	if (!(abs(mirrorCos) > 1e-9) || lampBetween(p.position, to, n.hit.t)) { return; }
	mirrorFacing = select(-mirrorPoint.normal, mirrorPoint.normal, mirrorCos > 0.);
	mirrorAir = throughFog(p.position, to, n.hit.t);
	reflecting = true;
	gatherAtPoint(Start(mirrorPoint.position, mirrorFacing, ANON, 0u), row);
	reflecting = false;
}

/** Whether the triangles of a cell are all of one size: each of them gets as many points as the next. */
fn triAlike(first: u32, triCount: u32) -> bool {
	let totalA = launch[first + ${GATHER_ROWS.triangle}u * (triCount - 1u)].w;
	var before = 0.;
	for (var t = 0u; t < triCount; t++) {
		let sum = launch[first + ${GATHER_ROWS.triangle}u * t].w;
		if (abs((sum - before) * f32(triCount) - totalA) > 1e-4 * totalA) { return false; }
		before = sum;
	}
	return true;
}
/** Area-preserving 2D stratified point on a cell when samples >= 16 and its triangles have equal area. */
fn pointOnStratified(header: vec4f, triCount: u32, k: u32, samples_: u32, spreadXY: vec2f) -> Start {
	let first = bitcast<u32>(header.w);
	if (samples_ >= 16u && triCount <= 4u && triAlike(first, triCount)) {
		let perTri = samples_ / triCount;
		let gx = max(2u, u32(sqrt(f32(perTri))));
		let gy = perTri / gx;
		if (gx * gy * triCount == samples_) {
			let ti = k / perTri;
			var u = (f32((k - ti * perTri) % gx) + next()) / f32(gx);
			var v = (f32((k - ti * perTri) / gx) + next()) / f32(gy);
			if (u + v > 1.) {
				u = 1. - u;
				v = 1. - v;
			}
			let w = 1. - u - v;
			let row = first + ${GATHER_ROWS.triangle}u * ti;
			let at = w * launch[row].xyz + u * launch[row + 1u].xyz + v * launch[row + 2u].xyz;
			return Start(at, header.xyz, ANON, 0u);
		}
	}
	return pointOn(header, triCount, (f32(k) + next()) / f32(samples_), spreadXY.x, spreadXY.y);
}

${laws.resident ? '' : CELLS_WGSL(laws)}
var<workgroup> wgGatherCell: array<u32, 64>;
var<workgroup> wgGatherBatch: array<u32, 64>;
var<workgroup> wgGatherU32: array<u32, 64>;
var<workgroup> wgGatherF32: array<f32, 64>;
var<workgroup> wgGatherF32b: array<f32, 64>;

/** Draws \`n\` samples of the direct light of a source that a cell sees. */
fn drawDirect(header: vec4f, count: u32, n: u32, source: u32, sky: bool) {
				const LATTICE = vec4f(${laws.lattice.join(', ')});
				let s0 = next(); let s1 = next(); let s2 = next(); let s3 = next();
				let shift = vec4f(s0, s1, s2, s3);
				let word = nextWord();
				var scramble = 0u;
				if (evenPoints) { scramble = nextWord(); }
				let runCell = sky || cellCanReachDistant(header, count, source);
				for (var k = 0u; k < n && !lost && runCell; k++) {
					var spread = fract(shift + f32(k) * LATTICE);
					var p: Start;
					if (evenPoints) {
						for (var d = 0u; d < 4u; d++) { spread[d] = unit(sobolWord(k, scramble, d)); }
						p = pointInside(header, count, spread.x, spread.y);
						// By the ordinal alone, so that more samples keep the ones drawn before.
						heroWord = word + reverseBits(k);
					} else {
						p = pointOnStratified(header, count, k, n, spread.xy);
						heroWord = word + k * (0xffffffffu / n + 1u);
					}
					if (!sky) {
						evenWay = evenPoints;
						evenWayAt = spread.zw;
						gatherAtPoint(p, source);
						evenWay = false;
						flushDrawEvidence();
						continue;
					}
					for (var i = 0u; i < u.groupCount; i++) {
						let group = numbers(u.groups + i);
						var anyFront = false;
						for (var j = 0u; j < group.y; j++) {
							let s = sheetAt(group.x + ${GATHER_ROWS.sheet}u * j);
							let sc = s.centre - p.position;
							if (dot(sc, p.normal) + abs(dot(s.u, p.normal)) + abs(dot(s.v, p.normal)) > 0.) {
								anyFront = true;
								break;
							}
						}
						if (!anyFront) { continue; }
						let firstSheet = sheetAt(group.x);
						if (!isSmooth(Glass(1.5, sheetRoughness(firstSheet.material)))) {
							gatherFromSource(p, source, group, 1.);
						}
						for (var j = 0u; j < group.y; j++) {
							gatherEvenSky(p, source, group.x + ${GATHER_ROWS.sheet}u * j, spread.z, spread.w);
						}
					}
					flushDrawEvidence();
				}
}

/** Single-writer direct gather: one thread owns one (cell, batch) with workgroup coalescing of U-bands & sheet totals. */
@compute @workgroup_size(64) fn gatherDirectReduced(
	${FOLDED},
	@builtin(local_invocation_id) lid: vec3u,
) {
	let g = vec2u(${PLACE}, 0u);
	let inBounds = g.x < u.count;
	backsBlock = true;
	reduceMode = true;
	queries = 0u;
	lost = false;
	accSum = vec3f(0.);
	accLitMax = 0.;
	accLitCount = 0u;
	accShown = vec3f(0.);
	accUMom = vec4f(0.);
	for (var k = 0u; k < 36u; k++) { accUBands[k] = 0.; }
	activeSheetIdx = NONE;
	drawTotalSize = 0.;
	for (var s = 0u; s < ${laws.trackedSheets}u; s++) {
		drawSheetSize[s] = 0.;
		sheetPos[s] = 0u;
		sheetTot[s] = 0.;
		sheetMax[s] = 0.;
	}
	var itemDirect = false;
	var cell = NONE;
	var batchStream = NONE;
	/** Of the direct samples of this item. */
	var isDirect = false;
	var usual = 0u;
	var pilot = 0u;
	var samplesTaken = 0u;
	var ofSource = 0u;
	var isSky = false;
	var triangles = 0u;
	var goalRow = 0u;
	var cellHeader = vec4f(0.);
	var savedState = vec4u(0u);

	if (inBounds) {
		item = u.first + g.x;
		let what = asked[2u * item];
		let of_ = asked[2u * item + 1u];
		cell = what.x;
		batchStream = what.z;
		let header = launch[u.cells + cell];
		let count = (bitcast<u32>(launch[u.cells + cell + 1u].w) - bitcast<u32>(header.w)) / ${GATHER_ROWS.triangle}u;
		samplesTaken = what.y;
		let cellMeta = numbers(u.spare1 + cell);
		reduceArea = bitcast<f32>(cellMeta.x);
		reduceMatRow = cellMeta.y;
		reduceNormal = header.xyz;
		let sky = launch[of_.x + 1u].w != 0.;
		reduceKept = sky || bitcast<i32>(what.w) < 0;
${laws.resident ? '		noting = numbers(u.planes + (batchStream >> 3u)).z > 0u;' : ''}

		if (count > 0u) {
			streamState = vec4u(u.seed, of_.w, what.z, what.w);
			for (var i = 0u; i < 12u; i++) { nextWord(); }
			if (bitcast<i32>(what.w) < 0) {
				for (var k = 0u; k < what.y && !lost; k++) {
					let u0 = next(); let u1 = next(); let u2 = next();
					gatherReflected(pointOn(header, count, u0, u1, u2), of_.x, of_.y, of_.z);
					flushDrawEvidence();
				}
			} else {
				isDirect = true;
				usual = what.y;
				ofSource = of_.x;
				isSky = sky;
				triangles = count;
				cellHeader = header;
				savedState = streamState;
				goalRow = cellMeta.z;
				evenPoints = goalRow != 0u;
				// Cells small enough to be a peak keep the usual count, and so does a count of a few.
				if (goalRow != 0u && usual >= 8u && reduceArea >= ${ADAPTIVE_AREA_M2}) {
					pilot = usual / 8u;
					// A stream of its own: none of these samples is light that anybody keeps.
					streamState = streamState ^ vec4u(0x9e3779b9u, 0x85ebca6bu, 0xc2b2ae35u, 0x27d4eb2fu);
					for (var i = 0u; i < 4u; i++) { nextWord(); }
					drawDirect(header, count, pilot, of_.x, sky);
				}
			}
		}

		itemDirect = !lost && bitcast<i32>(what.w) >= 0;
	}

	${ADAPT_WGSL(laws)}
	if (inBounds) {
		${laws.resident ? '' : 'roots[item] = vec4u(select(1u, 0u, lost), queries, 0u, 0u);'}
	}

	// Uniform workgroup coalescing:
	// 1) Sum U-moments & 36 spectral U-bands across all 8 batches of each cell onto lane == 0 (8x fewer tag 1..3 rows).
	// 2) Sum per-sheet evidence across 8 consecutive aligned cells per batch onto cellInWg == 0 (8x fewer tag 4 rows).
	wgGatherCell[lid.x] = select(NONE, cell, itemDirect);
	wgGatherBatch[lid.x] = select(NONE, batchStream, itemDirect);
	workgroupBarrier();

	let lane = lid.x & 7u;
	let cellBase = lid.x & ~7u;
	let cellInWg = lid.x >> 3u;
	var canCoalesceCell = itemDirect;
	if (canCoalesceCell) {
		let b0 = wgGatherBatch[cellBase];
		for (var b = 0u; b < 8u; b++) {
			if (wgGatherCell[cellBase + b] != cell || wgGatherBatch[cellBase + b] != b0 + b) {
				canCoalesceCell = false;
				break;
			}
		}
	}
	for (var c = 0u; c < 4u; c++) {
		wgGatherF32[lid.x] = select(0., accUMom[c], canCoalesceCell && accUMom.w > 0.);
		workgroupBarrier();
		if (canCoalesceCell) {
			if (lane == 0u) {
				accUMom[c] =
					wgGatherF32[cellBase] + wgGatherF32[cellBase + 1u] +
					wgGatherF32[cellBase + 2u] + wgGatherF32[cellBase + 3u] +
					wgGatherF32[cellBase + 4u] + wgGatherF32[cellBase + 5u] +
					wgGatherF32[cellBase + 6u] + wgGatherF32[cellBase + 7u];
			} else {
				accUMom[c] = 0.;
			}
		}
		workgroupBarrier();
	}
	for (var k = 0u; k < 36u; k++) {
		wgGatherF32[lid.x] = select(0., accUBands[k], canCoalesceCell);
		workgroupBarrier();
		if (canCoalesceCell) {
			if (lane == 0u) {
				accUBands[k] =
					wgGatherF32[cellBase] + wgGatherF32[cellBase + 1u] +
					wgGatherF32[cellBase + 2u] + wgGatherF32[cellBase + 3u] +
					wgGatherF32[cellBase + 4u] + wgGatherF32[cellBase + 5u] +
					wgGatherF32[cellBase + 6u] + wgGatherF32[cellBase + 7u];
			} else {
				accUBands[k] = 0.;
			}
		}
		workgroupBarrier();
	}

	// Light that stays keeps its evidence by cell, and sums that do not depend on who sat beside it.
	var canCoalesceSheet = ${laws.resident ? 'false' : 'canCoalesceCell'};
	if (canCoalesceSheet) {
		let c0 = wgGatherCell[lane];
		let b0 = wgGatherBatch[lane];
		if (c0 == NONE || (c0 & 7u) != 0u) {
			canCoalesceSheet = false;
		} else {
			for (var ci = 0u; ci < 8u; ci++) {
				let idx = ci * 8u + lane;
				if (wgGatherCell[idx] != c0 + ci || wgGatherBatch[idx] != b0) {
					canCoalesceSheet = false;
					break;
				}
			}
		}
	}
	for (var s = 0u; s < ${laws.trackedSheets}u; s++) {
		wgGatherU32[lid.x] = select(0u, sheetPos[s], canCoalesceSheet);
		wgGatherF32[lid.x] = select(0., sheetTot[s], canCoalesceSheet);
		wgGatherF32b[lid.x] = select(0., sheetMax[s], canCoalesceSheet);
		workgroupBarrier();
		if (canCoalesceSheet) {
			if (cellInWg == 0u) {
				var sp = 0u;
				var st = 0.;
				var sm = 0.;
				for (var ci = 0u; ci < 8u; ci++) {
					let idx = ci * 8u + lane;
					sp += wgGatherU32[idx];
					st += wgGatherF32[idx];
					sm = max(sm, wgGatherF32b[idx]);
				}
				sheetPos[s] = sp;
				sheetTot[s] = st;
				sheetMax[s] = sm;
			} else {
				sheetPos[s] = 0u;
				sheetTot[s] = 0.;
				sheetMax[s] = 0.;
			}
		}
		workgroupBarrier();
	}

${laws.resident ? KEEP_WGSL(laws) : ROWS_WGSL(laws)}
}
`;

/** Cells under this area keep the usual count. */
const ADAPTIVE_AREA_M2 = 0.005;
/** How much of the allowed variance of a cell its own samples may make. */
const ADAPTIVE_SHARE = 0.1;

/**
 * The eight batches of a cell agree on one count for all of them, a power of two between an eighth of
 * the usual and the usual, by what their pilot samples say of their spread. The pilot's light is then
 * dropped, and the samples are drawn from where the usual ones would be.
 */
const ADAPT_WGSL = (laws: GatherLaws) => /* wgsl */ `var adapting = isDirect && !lost && pilot > 0u;
	wgGatherCell[lid.x] = select(NONE, cell, adapting);
	wgGatherBatch[lid.x] = batchStream;
	workgroupBarrier();
	let batches = lid.x & ~7u;
	for (var b = 0u; b < 8u && adapting; b++) {
		adapting = wgGatherCell[batches + b] == cell && wgGatherBatch[batches + b] == wgGatherBatch[batches] + b;
	}
	var need = 0.;
	for (var c = 0u; c < 3u; c++) {
		wgGatherF32[lid.x] = select(0., accSum[c] / f32(max(pilot, 1u)), adapting);
		workgroupBarrier();
		if (adapting) {
			let goal = bitcast<vec4f>(numbers(goalRow));
			var mean = 0.;
			for (var b = 0u; b < 8u; b++) { mean += wgGatherF32[batches + b]; }
			mean /= 8.;
			var squares = 0.;
			for (var b = 0u; b < 8u; b++) { let off = wgGatherF32[batches + b] - mean; squares += off * off; }
			if (squares > 0.) {
				let allowed = select(goal.w * mean, max(goal[c], goal.w * mean), isSky);
				let spread = squares / 7.;
				need = max(need, select(f32(usual), spread * f32(pilot) / 8. * reduceArea / (${ADAPTIVE_SHARE} * allowed * allowed), allowed > 1e-18));
			}
		}
		workgroupBarrier();
	}
	if (isDirect && !lost) {
		accSum = vec3f(0.);
		accLitMax = 0.;
		accLitCount = 0u;
		accShown = vec3f(0.);
		accUMom = vec4f(0.);
		for (var k = 0u; k < 36u; k++) { accUBands[k] = 0.; }
		drawTotalSize = 0.;
		for (var s = 0u; s < ${laws.trackedSheets}u; s++) {
			drawSheetSize[s] = 0.;
			sheetPos[s] = 0u;
			sheetTot[s] = 0.;
			sheetMax[s] = 0.;
		}
		streamState = savedState;
		var taking = usual;
		if (adapting) {
			taking = max(1u, usual / 8u);
			while (f32(taking) < need && taking < usual) { taking = min(usual, taking * 2u); }
		}
		samplesTaken = taking;
		drawDirect(cellHeader, triangles, taking, ofSource, isSky);
		itemDirect = !lost;
		if (taking != usual) {
			// As much light as the usual count would have summed.
			let thin = f32(usual) / f32(taking);
			accSum *= thin; accShown *= thin; accUMom *= thin; accLitMax *= thin;
			for (var k = 0u; k < 36u; k++) { accUBands[k] *= thin; }
			for (var s = 0u; s < ${laws.trackedSheets}u; s++) { sheetTot[s] *= thin; sheetMax[s] *= thin; }
		}
	}`;

/** Leaves the light of an item as rows, for the thread that asked. */
const ROWS_WGSL = (laws: GatherLaws) => /* wgsl */ `	if (!inBounds || lost) { return; }
	let hasTag0 =
		accLitCount > 0u ||
		any(accSum != vec3f(0.)) ||
		any(accShown != vec3f(0.)) ||
		accUMom.w > 0.;
	var nonzeroSheets = 0u;
	for (var s = 0u; s < ${laws.trackedSheets}u; s++) {
		if (sheetPos[s] > 0u) { nonzeroSheets++; }
	}
	if (!hasTag0 && nonzeroSheets == 0u) { return; }
	let myRows = select(0u, 1u, hasTag0) + select(0u, 3u, accUMom.w > 0.) + ((nonzeroSheets + 2u) / 3u);
	var writeIdx = atomicAdd(&landed, myRows);
	samples = 0u;
	if (hasTag0) {
		let key0 = item | (samples << ${ROOT_BITS}u);
		samples++;
		if (writeIdx < u.room) {
			let r = 4u * writeIdx;
			deposits[r] = vec4u(key0, 0u, bitcast<u32>(accLitMax), accLitCount);
			deposits[r + 1u] = bitcast<vec4u>(vec4f(accShown.x, accShown.y, accShown.z, accSum.x));
			deposits[r + 2u] = bitcast<vec4u>(vec4f(accSum.y, accSum.z, accUMom.x, accUMom.y));
			deposits[r + 3u] = vec4u(bitcast<u32>(accUMom.z), bitcast<u32>(accUMom.w), select(0u, 1u, accUMom.w > 0.), 0u);
		}
		writeIdx++;
	}
	if (accUMom.w > 0.) {
		for (var bi = 0u; bi < 3u; bi++) {
			let bOff = 12u * bi;
			let bKey = item | (samples << ${ROOT_BITS}u);
			samples++;
			if (writeIdx < u.room) {
				let r = 4u * writeIdx;
				deposits[r] = vec4u(bKey, 1u + bi, 0u, 0u);
				deposits[r + 1u] = bitcast<vec4u>(vec4f(accUBands[bOff], accUBands[bOff + 1u], accUBands[bOff + 2u], accUBands[bOff + 3u]));
				deposits[r + 2u] = bitcast<vec4u>(vec4f(accUBands[bOff + 4u], accUBands[bOff + 5u], accUBands[bOff + 6u], accUBands[bOff + 7u]));
				deposits[r + 3u] = bitcast<vec4u>(vec4f(accUBands[bOff + 8u], accUBands[bOff + 9u], accUBands[bOff + 10u], accUBands[bOff + 11u]));
			}
			writeIdx++;
		}
	}
	var sBuf0 = vec4u(0u);
	var sBuf1 = vec4u(0u);
	var sBuf2 = vec4u(0u);
	var sFill = 0u;
	for (var s = 0u; s < ${laws.trackedSheets}u; s++) {
		if (sheetPos[s] == 0u) { continue; }
		let entry = vec4u(s, sheetPos[s], bitcast<u32>(sheetTot[s]), bitcast<u32>(sheetMax[s]));
		if (sFill == 0u) { sBuf0 = entry; }
		else if (sFill == 1u) { sBuf1 = entry; }
		else { sBuf2 = entry; }
		sFill++;
		if (sFill == 3u) {
			let sKey = item | (samples << ${ROOT_BITS}u);
			samples++;
			if (writeIdx < u.room) {
				let r = 4u * writeIdx;
				deposits[r] = vec4u(sKey, 4u, 3u, 0u);
				deposits[r + 1u] = sBuf0;
				deposits[r + 2u] = sBuf1;
				deposits[r + 3u] = sBuf2;
			}
			writeIdx++;
			sFill = 0u;
		}
	}
	if (sFill > 0u) {
		let sKey = item | (samples << ${ROOT_BITS}u);
		samples++;
		if (writeIdx < u.room) {
			let r = 4u * writeIdx;
			deposits[r] = vec4u(sKey, 4u, sFill, 0u);
			deposits[r + 1u] = sBuf0;
			deposits[r + 2u] = sBuf1;
			deposits[r + 3u] = sBuf2;
		}
	}`;

/** The same bindings, written by many at once. */
const keptLanes = (code: string): string =>
	code
		.replace('deposits: array<vec4u>', 'deposits: array<atomic<u32>>')
		.replace('roots: array<vec4u>', 'roots: array<atomic<u32>>')
		.replace('landed: atomic<u32>', 'landed: array<atomic<u32>>');

/** Adds the light of an item to the planes of its source, which stay on the GPU. */
const KEEP_WGSL = (laws: GatherLaws) => /* wgsl */ `	if (!inBounds) { return; }
	let source = batchStream >> 3u;
	let batch = batchStream & 7u;
	let mirrored = select(0u, 1u, bitcast<i32>(asked[2u * item].w) < 0);
	let place = numbers(u.planes + source);
	let scale = bitcast<f32>(place.y);
	let note = ((2u * source + mirrored) * 8u + batch) * u.evidence;
	if (lost) { atomicAdd(&landed[note], 1u); return; }
	atomicAdd(&landed[note + 1u], queries);
	if (accLitCount > 0u) { noteLit(note, accLitCount, bitcast<u32>(accLitMax)); }
	// What the next World needs to take this cell over: where its rays went, and its own evidence.
	let own = place.z;
	let items = own - 1u + ${GATHER_NOTE_WORDS}u * u.planeCells + (4u + 3u * u.noteCells.w) * (8u * cell + batch);
	if (own > 0u && mirrored == 0u) {
		for (var w = 0u; w < ${GATHER_NOTE_WORDS}u; w++) {
			if (passed[w] != 0u) { atomicOr(&roots[own - 1u + ${GATHER_NOTE_WORDS}u * cell + w], passed[w]); }
		}
		atomicStore(&roots[items], queries);
		atomicStore(&roots[items + 1u], accLitCount);
		atomicStore(&roots[items + 2u], bitcast<u32>(accLitMax));
		atomicStore(&roots[items + 3u], samplesTaken);
	}
	let base = place.x;
	let sums = base + mirrored * ${GATHERED_PLANE.reflected}u * u.planeCells + (batch * u.planeCells + cell) * 3u;
	for (var c = 0u; c < 3u; c++) { keepLight(sums + c, accSum[c] * scale, note); }
	if (any(accShown != vec3f(0.))) {
		let seen = base + ${GATHERED_PLANE.shown}u * u.planeCells + 3u * cell;
		for (var c = 0u; c < 3u; c++) { keepLight(seen + c, accShown[c] * scale, note); }
	}
	if (accUMom.w > 0.) {
		let row = base + ${GATHERED_PLANE.moments}u * u.planeCells + 40u * cell;
		for (var c = 0u; c < 4u; c++) { keepLight(row + c, accUMom[c] * scale, note); }
		for (var k = 0u; k < 36u; k++) { keepLight(row + 4u + k, accUBands[k] * scale, note); }
	}
	for (var s = 0u; s < ${laws.trackedSheets}u; s++) {
		if (sheetPos[s] == 0u) { continue; }
		noteSheet(note, s, sheetPos[s], bitcast<u32>(sheetMax[s]), sheetTot[s] * scale);
		if (own > 0u && mirrored == 0u) {
			let at = items + 4u + 3u * s;
			atomicStore(&roots[at], sheetPos[s]);
			atomicStore(&roots[at + 1u], bitcast<u32>(sheetMax[s]));
			atomicStore(&roots[at + 2u], bitcast<u32>(sheetTot[s]));
		}
	}`;

const KEEP_LAWS = /* wgsl */ `${WORDS_WGSL}${NOTE_WAY_WGSL}fn keepLight(at: u32, value: f32, note: u32) {
	if (value == 0.) { return; }
	// Far beyond what a source can bring: whoever reads this makes the light another way.
	if (!(abs(value) < 1125899906842624.)) { atomicAdd(&landed[note], 1u); return; }
	let words = wordsOf(value);
	let low = atomicAdd(&deposits[2u * at], words.x);
	atomicAdd(&deposits[2u * at + 1u], words.y + select(0u, 1u, low + words.x < low));
}
`;

export const gatherProgram = (laws: GatherLaws): string =>
	[
		UNIFORMS_WGSL,
		laws.resident ? keptLanes(TABLES_WGSL) : TABLES_WGSL,
		INTERSECT_WGSL,
		MATERIALS_WGSL,
		HASH_WGSL,
		SPECTRUM_WGSL,
		SCATTER_WGSL,
		LANES_WGSL,
		laws.resident ? KEEP_LAWS : '',
		SHEET_WGSL,
		airWgsl('launch', 'u.rects + 3u * u.rectCount'),
		gatherPointsWgsl(),
		gatherWgsl(laws),
	].join('\n');
