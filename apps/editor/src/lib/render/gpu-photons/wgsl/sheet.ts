/**
 * WS9 · how light carried forward crosses a sheet (`forward-scattering.ts`). The program that uses
 * it has a `spareDraw`: a rough sheet needs an unknown number of them.
 */
export const SHEET_WGSL = /* wgsl */ `
/** The way light turns at a shading normal, as light travels (Veach 1997); zero leaks. */
fn turning(wo: vec3f, wi: vec3f, ns: vec3f, ng: vec3f) -> f32 {
	let a = abs(dot(ns, wo));
	let b = abs(dot(ng, wo));
	let c = abs(dot(ng, wi));
	if (!(a > 1e-12) || !(b > 1e-12) || !(c > 1e-12)) { return 0.; }
	return a / b * c;
}

struct SheetWay { direction: vec3f, weight: vec3f, kind: u32 }
const S_LOST = 0u; const S_BACK = 1u; const S_THROUGH = 2u;
/** A rough sheet is two rough interfaces with light going to and fro between them. */
fn crossRough(m: u32, ng: vec3f, d: vec3f, choice: f32, filter_: vec3f) -> SheetWay {
	let lost = SheetWay(d, vec3f(0.), S_LOST);
	let entry = dot(d, ng) >= 0.;
	var n = select(ng, -ng, entry);
	var f = frameOf(n);
	var wo = toLocal(f, -d);
	if (!(wo.z > 0.)) { return lost; }
	var g = Glass(1.5, sheetRoughness(m));
	var within = false;
	var weight = 1.;
	var uc = choice;
	for (var i = 0u; i < 128u; i++) {
		let u1 = spareDraw();
		let u2 = spareDraw();
		let sample = sampleGlass(g, wo, uc, u1, u2);
		if (!sample.valid || !(sample.pdf > 0.)) { return lost; }
		weight *= sample.weight * sample.etap * sample.etap;
		if (!(weight > 0.)) { return lost; }
		let out = normalize(toWorld(f, sample.wi));
		if (!sample.transmitted) {
			if (!within) { return SheetWay(out, vec3f(weight), S_BACK); }
			n = -n;
			f = frameOf(n);
		} else if (!within) {
			within = true;
			g.eta = 1. / 1.5;
		} else if ((dot(out, ng) >= 0.) != entry) {
			return SheetWay(out, vec3f(weight), S_BACK);
		} else { return SheetWay(out, weight * filter_, S_THROUGH); }
		wo = toLocal(f, -out);
		if (!(wo.z > 0.)) { return lost; }
		uc = spareDraw();
	}
	return lost;
}
/** Crosses a sheet, or is turned back by it. A clear one turns 'back' and lets 'through' that much. */
fn crossSheet(m: u32, ng: vec3f, d: vec3f, choice: f32, back: f32, through: vec3f) -> SheetWay {
	let filtered = (materialFlags(m) & M_FILTERED) != 0u;
	if (sheetRoughness(m) > 0.) {
		return crossRough(m, ng, d, choice, select(vec3f(1.), materialRow(m, 3u).xyz, filtered));
	}
	let total = back + luminance(through);
	let chance = back / total;
	if (total > 0. && choice < chance) { return SheetWay(normalize(d - 2. * dot(d, ng) * ng), vec3f(total), S_BACK); }
	if (total > 0. && chance < 1.) { return SheetWay(d, through / (1. - chance), S_THROUGH); }
	return SheetWay(d, vec3f(0.), S_LOST);
}
/** What a clear sheet turns back. */
fn sheetReturn(m: u32, cosine: f32) -> f32 {
	if ((materialFlags(m) & M_FILTERED) == 0u) { return 0.; }
	let F = fresnelInterface(cosine, 1., 1.5);
	return 2. * F / (1. + F);
}
`;
