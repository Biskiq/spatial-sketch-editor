import { AIMED_SHARE } from '../../transport/broad-guide';
import { AIM_CUT, LIST_ROWS, NODE_ROWS } from '../aim-tree';

/**
 * WS8 · bounces that aim at light, as in `transport/broad-guide.ts`: some directions go to a patch
 * chosen by the light it should send here, and every direction is divided by the density of all ways
 * to get it. What the choice gets wrong costs noise and never light.
 */
export const AIM_WGSL = /* wgsl */ `
@group(0) @binding(5) var<storage, read> aims: array<vec4u>;
const CUT = ${AIM_CUT}u;
/** Of the light a cluster may send at most, what it is given at least. */
const LEAST = 0.05;

/** The tree in use, and which leaf of a patch belongs to it. */
var<private> aimTree: u32;
var<private> aimKind: u32;

struct View { eye: vec3f, up: vec3f, pane: u32 }
/** Which pane an entry is, from one; \`NONE\` when it is none to aim by. */
fn paneAt(entry: u32) -> u32 {
	if (u.paneCount == 0u) { return NONE; }
	return patches[u.panes + 4u * u.paneCount + (entry >> 2u)][entry & 3u];
}
fn paneRow(pane: u32, row: u32) -> vec3f { return bitcast<vec3f>(patches[u.panes + 4u * (pane - 1u) + row].xyz); }
/** A point as a pane shows it. Pane 0 is none. */
fn mirrored(x: vec3f, pane: u32) -> vec3f {
	if (pane == 0u) { return x; }
	let n = paneRow(pane, 1u);
	return x - 2. * dot(x - paneRow(pane, 0u), n) * n;
}
fn viewOf(x: vec3f, up: vec3f, pane: u32) -> View {
	if (pane == 0u) { return View(x, up, 0u); }
	let n = paneRow(pane, 1u);
	return View(mirrored(x, pane), up - 2. * dot(up, n) * n, pane);
}
fn nodeRow(i: u32, row: u32) -> vec4f { return patchLight[aimTree + ${NODE_ROWS}u * i + row]; }
/** The second child, or below zero for a leaf. */
fn childOf(i: u32) -> i32 { return i32(nodeRow(i, 3u).w); }

/** cos(max(0, a − b)) and its sine, from sines and cosines. */
fn lessAngle(a: vec2f, b: vec2f) -> vec2f {
	return select(vec2f(a.x * b.y - a.y * b.x, a.y * b.y + a.x * b.x), vec2f(0., 1.), a.y > b.y);
}
fn sineOf(c: f32) -> vec2f { return vec2f(sqrt(max(0., 1. - c * c)), c); }
fn sheetMirror(c: f32) -> f32 { let f = fresnelInterface(min(1., c), 1., 1.5); return 2. * f / (1. + f); }

/** Light a cluster should send to a place, as far as its size and its cone tell. */
fn weigh(i: u32, v: View) -> f32 {
	let r0 = nodeRow(i, 0u);
	let r1 = nodeRow(i, 1u);
	let r2 = nodeRow(i, 2u);
	let r3 = nodeRow(i, 3u);
	let to = r0.xyz - v.eye;
	let d2 = dot(to, to);
	let r = r0.w;
	let here = dot(to, v.up);
	let there = -dot(to, r2.xyz);
	var w: f32;
	if (r3.w < -1.) {
		if (!(here > 0. && there > 0.)) { return 0.; }
		// A square of this radius has an area of 2r².
		w = r1.w * here * there / (d2 * max(d2, 2. * r * r));
	} else {
		if (here + dot(abs(v.up), r1.xyz) <= 0.) { return 0.; }
		var ci = 1.;
		var ce = 1.;
		if (d2 > r * r) {
			let d = sqrt(d2);
			let size = vec2f(r / d, sqrt(max(0., 1. - r * r / d2)));
			ci = lessAngle(sineOf(clamp(here / d, -1., 1.)), size).y;
			ce = lessAngle(lessAngle(sineOf(clamp(there / d, -1., 1.)), sineOf(r2.w)), size).y;
		}
		if (!(ci > 0. && ce > 0.)) { return 0.; }
		let m = r3.xyz - v.eye;
		let q = dot(m, m);
		let h = dot(m, v.up);
		let o = -dot(m, nodeRow(i, 4u).xyz);
		w = LEAST * r1.w * ci * ce / max(d2, r * r);
		if (h > 0. && o > 0.) { w = max(w, r1.w * h * o / (q * max(q, r * r))); }
	}
	if (v.pane == 0u) { return w; }
	// The way from the image to the cluster leads through the pane.
	let c = paneRow(v.pane, 0u);
	let n = paneRow(v.pane, 1u);
	let toward = dot(to, n);
	let k = dot(c - v.eye, n) / toward;
	if (!(k > 0. && (k - 1.) * abs(toward) < r)) { return 0.; }
	let x = v.eye + k * to - c;
	let a = paneRow(v.pane, 2u);
	let b = paneRow(v.pane, 3u);
	if (abs(dot(x, a)) > dot(a, a) + r * length(a) || abs(dot(x, b)) > dot(b, b) + r * length(b)) { return 0.; }
	return w * sheetMirror(abs(toward) / sqrt(d2));
}
/** The same, by the parts of the cluster. */
fn weighParts(i: u32, v: View) -> f32 {
	let c = childOf(i);
	if (c < 0) { return weigh(i, v); }
	return weigh(i + 1u, v) + weigh(u32(c), v);
}

/** A cluster of a list: 20 bits of a node, 10 of its pane. */
fn listed(cluster: u32) -> u32 { return cluster & 0xfffffu; }
fn paneOf(cluster: u32) -> u32 { return cluster >> 20u; }

struct Aim {
	list: u32,
	/** Patch and pane it aims along; \`NONE\` when the lobe drew it. */
	target_: u32, pane: u32,
	share: f32, lobePdf: f32,
	travelled: f32, odds: f32,
	/** The pane that has turned it. */
	turned: u32,
	on: bool,
}
var<private> aim: Aim;

fn aimsAt(kind: u32) {
	aimKind = kind;
	aimTree = select(u.tree, u.causticTree, kind == 1u);
}
/** A list has its clusters in order, then the running sum of the light each should send. */
fn listOf(patch_: u32) -> u32 {
	let i = patch_ >> u.sharing;
	return select(${LIST_ROWS.both}u * i, u.causticLists + ${LIST_ROWS.straight}u * i, aimKind == 1u);
}
fn listLength() -> u32 { return select(2u * CUT, CUT, aimKind == 1u); }
fn clusterAt(j: u32) -> u32 { return aims[aim.list + (j >> 2u)][j & 3u]; }
fn lightTo(j: u32) -> f32 {
	let i = listLength() + j;
	return bitcast<f32>(aims[aim.list + (i >> 2u)][i & 3u]);
}

/** False when there is nothing to aim at. */
fn openAim(patch_: u32) -> bool {
	aim.on = false;
	if (u.aimed == 0u || patch_ == NONE) { return false; }
	aim.list = listOf(patch_);
	return lightTo(listLength() - 1u) > 0.;
}
/** A patch of a cluster, by its share of the power. */
fn leafBy(node: u32, u0: f32) -> u32 {
	var i = node;
	var v = u0;
	var second = childOf(i);
	while (second >= 0) {
		let share = nodeRow(i + 1u, 1u).w / nodeRow(i, 1u).w;
		if (v < share) { i += 1u; v /= share; } else { i = u32(second); v = (v - share) / (1. - share); }
		second = childOf(i);
	}
	return u32(-2 - second);
}
fn pickAim(u0: f32) {
	let v = u0 * lightTo(listLength() - 1u);
	var lo = 0u;
	var hi = listLength() - 1u;
	while (lo < hi) {
		let mid = (lo + hi) >> 1u;
		if (v < lightTo(mid)) { hi = mid; } else { lo = mid + 1u; }
	}
	var before = 0.;
	if (lo > 0u) { before = lightTo(lo - 1u); }
	let c = clusterAt(lo);
	aim.pane = paneOf(c);
	aim.target_ = leafBy(listed(c), clamp((v - before) / (lightTo(lo) - before), 0., 0.99999994));
}
/** Chance that \`pickAim\` returns this patch, seen in this pane. */
fn aimChance(patch_: u32, pane: u32) -> f32 {
	let leaf = patchLight[u.leaves + patch_][aimKind];
	if (leaf < 0. || (aimKind == 1u && pane != 0u)) { return 0.; }
	// The last cluster that starts no later has it, if any does.
	let sought = (pane << 20u) | u32(leaf);
	let first = select(CUT, 0u, pane == 0u);
	var lo = first;
	var hi = first + CUT;
	while (lo < hi) {
		let mid = (lo + hi) >> 1u;
		if (clusterAt(mid) <= sought) { lo = mid + 1u; } else { hi = mid; }
	}
	if (lo == first) { return 0.; }
	let j = lo - 1u;
	let top = listed(clusterAt(j));
	if (paneOf(clusterAt(j)) != pane || u32(leaf) >= u32(nodeRow(top, 4u).w)) { return 0.; }
	var before = 0.;
	if (j > 0u) { before = lightTo(j - 1u); }
	return (lightTo(j) - before) / lightTo(listLength() - 1u) * nodeRow(u32(leaf), 1u).w / nodeRow(top, 1u).w;
}
/** An even random point of a patch. */
fn pointOf(patch_: u32, u0: f32, u1: f32, u2: f32) -> vec3f {
	var at = u.targets + patches[u.targets + 2u * patch_ + 1u].w;
	while (bitcast<f32>(patches[at].w) < u0) { at += 3u; }
	let r = sqrt(u1);
	return (1. - r) * bitcast<vec3f>(patches[at].xyz) + r * (1. - u2) * bitcast<vec3f>(patches[at + 1u].xyz) + r * u2 * bitcast<vec3f>(patches[at + 2u].xyz);
}

/** What to multiply a throughput by that was divided by the chances of the lobe alone. */
fn aimFactor(d: vec3f, met: bool, h: Hit, x: SurfacePoint) -> f32 {
	aim.on = false;
	var patch_ = NONE;
	if (met) { patch_ = patchAt(h, x.position); }
	if (aim.target_ != NONE && (patch_ != aim.target_ || aim.turned != aim.pane)) { return 0.; }
	var aimed = 0.;
	if (patch_ != NONE) {
		let way = aim.travelled + h.t;
		let c = abs(dot(d, x.normal));
		if (c > 0.) { aimed = aimChance(patch_, aim.turned) * way * way / (bitcast<f32>(patches[u.targets + 2u * patch_].w) * c); }
	}
	let lobe = aim.lobePdf * aim.odds;
	return lobe / ((1. - aim.share) * lobe + aim.share * aimed);
}
/** Part of the bounces of a place that are aimed. */
const AIMED = ${AIMED_SHARE};
`;

/** Makes the lists from `u.first` on, for the light that `u.sample` names. */
export const AIM_LISTS_WGSL = /* wgsl */ `
@group(0) @binding(6) var<storage, read_write> lists: array<vec4u>;

/** What a cluster keeps that no ray has reached. */
const HIDDEN = 0.05;

var<private> cut: array<u32, CUT>;
var<private> loss: array<f32, CUT>;
var<private> cuts: u32;

/** How much light a cluster may hide: its light, unless it is small as seen from here. */
fn lossOf(i: u32, v: View, w: f32) -> f32 {
	if (childOf(i) < 0) { return 0.; }
	let r0 = nodeRow(i, 0u);
	return w * min(1., r0.w / max(length(r0.xyz - v.eye), 1e-6) + 1. - nodeRow(i, 2u).w);
}
/** Cut the clusters further, where most light may hide. */
fn refine(x: vec3f, up: vec3f) {
	while (cuts < CUT) {
		var best = 0u;
		for (var j = 1u; j < cuts; j++) { if (loss[j] > loss[best]) { best = j; } }
		if (cuts == 0u || !(loss[best] > 0.)) { break; }
		let i = listed(cut[best]);
		let v = viewOf(x, up, paneOf(cut[best]));
		let parts = array<u32, 2>(i + 1u, u32(childOf(i)));
		let w = array<f32, 2>(weighParts(parts[0], v), weighParts(parts[1], v));
		let n = select(0u, 1u, w[0] > 0.) + select(0u, 1u, w[1] > 0.);
		// They take its place, so that the list stays in order.
		if (n == 2u) { for (var j = cuts; j > best + 1u; j--) { cut[j] = cut[j - 1u]; loss[j] = loss[j - 1u]; } }
		if (n == 0u) { for (var j = best; j + 1u < cuts; j++) { cut[j] = cut[j + 1u]; loss[j] = loss[j + 1u]; } }
		cuts = cuts + n - 1u;
		var at = best;
		for (var k = 0u; k < 2u; k++) {
			if (!(w[k] > 0.)) { continue; }
			cut[at] = parts[k] | (v.pane << 20u);
			loss[at] = lossOf(parts[k], v, w[k]);
			at++;
		}
	}
}
fn clear(a: vec3f, b: vec3f) -> bool {
	let d = b - a;
	let l = length(d);
	if (l < 0.01) { return true; }
	let q = passage(Start(a, vec3f(0.), NONE, 0u), d / l, l - 0.005);
	return q.open && !q.dielectric && !q.uncertain;
}
/** How many of two rays from here to a cluster arrive. */
fn seenOf(patch_: u32, up: vec3f, cluster: u32) -> u32 {
	let pane = paneOf(cluster);
	var seen = 0u;
	for (var r = 0u; r < 2u; r++) {
		let k = (f32(r) + 0.5) / 2.;
		let x = pointOf(patch_, fract(k + 0.37), 0.25 + 0.25 * f32(r), fract(f32(r) * 0.618 + 0.3)) + 0.01 * up;
		let to = nodeRow(u32(patchLight[u.leaves + leafBy(listed(cluster), k)][aimKind]), 0u).xyz;
		if (pane == 0u) { if (clear(x, to)) { seen++; } continue; }
		let eye = mirrored(x, pane);
		let n = paneRow(pane, 1u);
		let turn = eye + dot(paneRow(pane, 0u) - eye, n) / dot(to - eye, n) * (to - eye);
		if (clear(x, turn) && clear(to, turn)) { seen++; }
	}
	return seen;
}
/** Put down one half of a list, with the light up to each cluster. */
fn write(patch_: u32, x: vec3f, up: vec3f, half: u32, before: f32) -> f32 {
	let at = listOf(patch_) + half * CUT / 4u;
	var sum = before;
	for (var j = 0u; j < CUT; j += 4u) {
		var row = vec4u(NONE);
		var light: vec4f;
		for (var k = 0u; k < 4u; k++) {
			if (j + k < cuts) {
				let c = cut[j + k];
				row[k] = c;
				sum += max(HIDDEN, f32(seenOf(patch_, up, c)) / 2.) * weighParts(listed(c), viewOf(x, up, paneOf(c)));
			}
			light[k] = sum;
		}
		lists[at + (j >> 2u)] = row;
		lists[at + ((listLength() + j) >> 2u)] = bitcast<vec4u>(light);
	}
	return sum;
}
fn begin(x: vec3f, up: vec3f, pane: u32) {
	let v = viewOf(x, up, pane);
	let w = weighParts(0u, v);
	if (!(w > 0.)) { return; }
	let l = max(1e-30, lossOf(0u, v, w));
	var at = cuts;
	if (cuts == CUT) {
		at = 0u;
		for (var j = 1u; j < CUT; j++) { if (loss[j] < loss[at]) { at = j; } }
		if (loss[at] >= l) { return; }
		// Panes stay in order.
		for (var j = at; j + 1u < CUT; j++) { cut[j] = cut[j + 1u]; loss[j] = loss[j + 1u]; }
		at = CUT - 1u;
	} else { cuts++; }
	cut[at] = pane << 20u;
	loss[at] = l;
}
fn listsOf(patch_: u32, kind: u32) {
	aimsAt(kind);
	let up = bitcast<vec3f>(patches[u.targets + 2u * patch_ + 1u].xyz);
	let x = bitcast<vec3f>(patches[u.targets + 2u * patch_].xyz) + 0.01 * up;
	cuts = 0u;
	begin(x, up, 0u);
	refine(x, up);
	let straight = write(patch_, x, up, 0u, 0.);
	if (kind == 1u) { return; }
	cuts = 0u;
	for (var pane = 1u; pane <= u.paneCount; pane++) { begin(x, up, pane); }
	refine(x, up);
	write(patch_, x, up, 1u, straight);
}
@compute @workgroup_size(16) fn aimLists(@builtin(global_invocation_id) g: vec3u) {
	let i = g.x + u.first;
	if (i >= u.first + u.count) { return; }
	// One in their middle stands for all that share it.
	listsOf(min(((2u * i + 1u) << u.sharing) >> 1u, u.patchCount - 1u), u.sample);
}
`;
