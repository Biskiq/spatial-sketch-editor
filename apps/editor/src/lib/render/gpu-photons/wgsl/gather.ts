/**
 * WS9 · light gathered at the receiver, on the GPU: `receiver-gather.ts` and `reflected-gather.ts`
 * with the same draws. One item is one cell in one batch, and leaves every sample that brought light.
 */
import { SPECTRAL_BUNDLE_LANES } from '../../g4/wavelength-lanes';
import { HASH_WGSL } from '../../gpu-view/wgsl/random';
import { INTERSECT_WGSL } from '../../gpu-view/wgsl/intersect';
import { MATERIALS_WGSL } from '../../gpu-view/wgsl/materials';
import { SCATTER_WGSL } from '../../gpu-view/wgsl/scatter';
import { SPECTRUM_WGSL } from '../../gpu-view/wgsl/spectrum';
import { ROOT_BITS } from '../../g4/photon-records';
import { LANES_WGSL, TABLES_WGSL } from './lanes';
import { SHEET_WGSL } from './sheet';

/** Words of what an item is asked, of its record and of one sample. */
export const GATHER_ASKED = 8;
export const GATHER_RECORD = 4;
export const GATHER_SAMPLE = 16;
/** Words of a sample: direction, item and place there, first node, and from here its weights. */
export const SAMPLE = { direction: 0, key: 3, node: 4, weights: 8 } as const;
export const GATHER_UNIFORM_WORDS = 20;
/** Rows of a source, a sheet, a triangle of a cell and a photon that lies on a surface. */
export const GATHER_ROWS = { source: 2, sheet: 5, triangle: 3, lit: 6 } as const;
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
};

const UNIFORMS_WGSL = /* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, basis: u32,
	rects: u32, rectCount: u32, cells: u32, groups: u32,
	first: u32, count: u32, room: u32, groupCount: u32,
	/** Area of all sheets. */
	seed: u32, area: f32, spare0: u32, spare1: u32,
}
/** Of each item \`asked\` holds its cell, samples and two seeds, the last of which is negative for light
 * that reflected once; then its source, photons and the name of the cell. */
`;

const gatherWgsl = (laws: GatherLaws) => /* wgsl */ `
/** A point that lies on nothing known: it is lifted off its surface, but may meet anything. */
const ANON = 0xfffffffeu;

var<private> streamState: vec4u;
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

fn leave(direction: vec3f) {
	var sum = 0.;
	for (var j = 0u; j < 8u; j++) { sum += weights[j]; }
	if (!(sum > 0.)) { return; }
	let i = atomicAdd(&landed, 1u);
	let key = item | (samples << ${ROOT_BITS}u);
	samples++;
	if (i >= u.room) { return; }
	let row = ${GATHER_SAMPLE / 4}u * i;
	const NORM = ${400 / SPECTRAL_BUNDLE_LANES}.;
	deposits[row] = vec4u(bitcast<vec3u>(direction), key);
	deposits[row + 1u] = vec4u(node, 0u, 0u, 0u);
	deposits[row + 2u] = bitcast<vec4u>(NORM * vec4f(weights[0], weights[1], weights[2], weights[3]));
	deposits[row + 3u] = bitcast<vec4u>(NORM * vec4f(weights[4], weights[5], weights[6], weights[7]));
}

struct Near { hit: Hit, met: bool }
fn look(start: Start, d: vec3f) -> Near {
	queries++;
	let h = nearestHit(start, d);
	if (overflowed) { lost = true; }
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
struct Seen { start: Start, normal: vec3f, material: u32, met: bool }
fn seenSheet(p: Start, d: vec3f, first: u32, count: u32) -> Seen {
	var seen = Seen(p, vec3f(0.), 0u, false);
	let n = look(p, d);
	if (!n.met || lost) { return seen; }
	let info = entryInfo(n.hit.entry);
	var mine = false;
	for (var i = 0u; i < count; i++) { mine = mine || bitcast<u32>(launch[first + ${GATHER_ROWS.sheet}u * i].w) == info.z; }
	if (!mine || lampBetween(p.position, d, n.hit.t)) { return seen; }
	let s = surfacePoint(n.hit, p, d);
	return Seen(Start(s.position, s.normal, n.hit.entry, n.hit.slot), s.normal, info.y, true);
}

struct Arrival { toward: vec3f, value: vec3f, valid: bool }
fn sampleSource(row: u32) -> Arrival {
	let a = launch[row];
	let b = launch[row + 1u];
	if (b.w == 0.) {
		let u1 = next();
		let u2 = next();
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

fn gatherFromSource(p: Start, row: u32, group: vec4u, portion: f32) {
	let s = sampleSource(row);
	if (!s.valid) { return; }
	let first = sheetAt(group.x);
	let n = first.normal;
	let entry = abs(dot(s.toward, n));
	if (!(entry > 1e-9)) { return; }
	let photon = -s.toward;
	let face = select(first.faces.y, first.faces.x, dot(photon, n) < 0.) * n;
	let choice = next();
	let way = crossSheet(first.material, face, photon, choice, 0., vec3f(1.));
	if (way.kind == S_LOST) { return; }
	let d = -way.direction;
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
	scaleBy(way.weight);
	scaleBy(open_.through);
	scaleBy(s.value);
	scaleBy(vec3f(portion * entry * cos_ / abs(exit)));
	if (reflecting) { scaleBy(worth); }
	leave(select(d, -mirrorOut, reflecting));
}

fn gatherAtPoint(p: Start, row: u32) {
	let towards = launch[row].xyz;
	for (var g = 0u; g < u.groupCount; g++) {
		let group = numbers(u.groups + g);
		let exit = dot(towards, sheetAt(group.x).normal);
		let aimed = abs(exit) > 1e-9 && dot(towards, p.normal) > 0. && anyCrosses(group, p.position, towards, exit, ${laws.aimedMargin});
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

fn gatherEvenSky(p: Start, row: u32, sheet: u32, a: f32, b: f32) {
	let aim = aimAtSheet(sheetAt(sheet), p.position, a, b);
	if (aim.solidAngle == 0.) { return; }
	let cos_ = dot(aim.direction, p.normal);
	if (!(cos_ > 0.)) { return; }
	let seen = seenSheet(p, aim.direction, sheet, 1u);
	if (!seen.met) { return; }
	let choice = next();
	let way = crossSheet(seen.material, seen.normal, aim.direction, choice, 0., vec3f(1.));
	if (way.kind == S_LOST) { return; }
	let radiance = evenSky(row, way.direction);
	if (!(radiance.x + radiance.y + radiance.z > 0.)) { return; }
	let open_ = toSource(seen.start, way.direction);
	if (!open_.open) { return; }
	setOut(heroWord);
	scaleBy(way.weight);
	scaleBy(open_.through);
	scaleBy(radiance);
	scaleBy(vec3f(cos_ * aim.solidAngle));
	leave(aim.direction);
}

fn pointOn(header: vec4f, count: u32, u0: f32, u1: f32, u2: f32) -> Start {
	let first = bitcast<u32>(header.w);
	let wanted = u0 * launch[first + ${GATHER_ROWS.triangle}u * (count - 1u)].w;
	var i = 0u;
	while (i + 1u < count && wanted >= launch[first + ${GATHER_ROWS.triangle}u * i].w) { i++; }
	let row = first + ${GATHER_ROWS.triangle}u * i;
	let r = sqrt(u1);
	let at = (1. - r) * launch[row].xyz + r * (1. - u2) * launch[row + 1u].xyz + r * u2 * launch[row + 2u].xyz;
	return Start(at, header.xyz, ANON, 0u);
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
				node = bitcast<u32>(launch[kept + 2u].w);
				lanes = 8u;
				let w0 = launch[kept + 4u];
				let w1 = launch[kept + 5u];
				for (var j = 0u; j < 4u; j++) { weights[j] = w0[j]; weights[j + 4u] = w1[j]; }
				scaleBy(keptValue * (sum / (${laws.candidates}. * keptWeight) * f32(litCount) / ${laws.photons}.));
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
	mirrorAir = 1.;
	reflecting = true;
	gatherAtPoint(Start(mirrorPoint.position, mirrorFacing, ANON, 0u), row);
	reflecting = false;
}

@compute @workgroup_size(64) fn gatherCells(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= u.count) { return; }
	item = u.first + g.x;
	let what = asked[2u * item];
	let of_ = asked[2u * item + 1u];
	backsBlock = true;
	let header = launch[u.cells + what.x];
	let count = (bitcast<u32>(launch[u.cells + what.x + 1u].w) - bitcast<u32>(header.w)) / ${GATHER_ROWS.triangle}u;
	if (count > 0u) {
		streamState = vec4u(u.seed, of_.w, what.z, what.w);
		for (var i = 0u; i < 12u; i++) { nextWord(); }
		if (bitcast<i32>(what.w) < 0) {
			for (var k = 0u; k < what.y && !lost; k++) {
				let u0 = next(); let u1 = next(); let u2 = next();
				gatherReflected(pointOn(header, count, u0, u1, u2), of_.x, of_.y, of_.z);
			}
		} else {
			const LATTICE = vec4f(${laws.lattice.join(', ')});
			let s0 = next(); let s1 = next(); let s2 = next(); let s3 = next();
			let shift = vec4f(s0, s1, s2, s3);
			let word = nextWord();
			let sky = launch[of_.x + 1u].w != 0.;
			for (var k = 0u; k < what.y && !lost; k++) {
				let spread = fract(shift + f32(k) * LATTICE);
				let p = pointOn(header, count, next(), spread.x, spread.y);
				heroWord = word + k * (0xffffffffu / what.y + 1u);
				if (!sky) { gatherAtPoint(p, of_.x); continue; }
				for (var i = 0u; i < u.groupCount; i++) {
					let group = numbers(u.groups + i);
					gatherFromSource(p, of_.x, group, 1.);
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

export const gatherProgram = (laws: GatherLaws): string =>
	[
		UNIFORMS_WGSL,
		TABLES_WGSL,
		INTERSECT_WGSL,
		MATERIALS_WGSL,
		HASH_WGSL,
		SPECTRUM_WGSL,
		SCATTER_WGSL,
		LANES_WGSL,
		SHEET_WGSL,
		gatherWgsl(laws),
	].join('\n');
