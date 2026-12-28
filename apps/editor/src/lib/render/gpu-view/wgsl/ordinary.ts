import { SPLIT_LOST_BREADTH } from '../../transport/context';

/**
 * WS8 · the ordinary light of one view sample on the GPU: `transport/path.ts` and its vertices, with
 * the same draws in the same order. What the CPU calls unqualified is marked and never used.
 */
export const ORDINARY_WGSL = /* wgsl */ `
const MAX_DEPTH = 48u; const ROULETTE_DEPTH = 3u; const MAX_STACK = 8u;
const BOUNCE_BREADTH = 0.1;

struct Path {
	out_: vec3f, band: f32,
	beta: vec3f, etaScale: f32,
	direction: vec3f, bsdfPdf: f32,
	neeOrigin: vec3f, rotation: f32,
	from_: Start,
	draws: Draws,
	media: array<u32, 8>, depthOfMedia: u32,
	nee: bool, continues: bool, seenDiffuse: bool, causticPrefix: bool,
	qualified: bool,
	/** Occurrence scattered at last. */
	last: u32,
	sample: u32,
	bounced: bool, hasBounce: bool,
	before: vec3f, breadth: f32,
	bouncePosition: vec3f, inverseReach: f32,
	bounceNormal: vec3f, bounceSurface: u32,
	bounceWeight: vec3f, bounceMirror: bool,
	first: Hit,
	/** Where the sample looks. */
	away: vec3f,
	/** Its shading normal faced away from it in glass. */
	leaked: bool,
	/** The wavelength that glass bends by: \`band\`, or that of a path that keeps its three colours. */
	bend: f32,
}
var<private> p: Path;

fn next() -> f32 {
	var d = p.draws;
	let v = draw(&d);
	p.draws = d;
	return v;
}
fn mediumIndex(entry: u32) -> f32 {
	if (entry == NONE) { return 1.; }
	let r = materialRow(entryInfo(entry).y, 5u);
	let l = select(p.bend / 1000., 0.5893, p.bend == 0.);
	return r.x + r.y / (l * l);
}
fn beer(entry: u32, way: f32) -> vec3f {
	let m = entryInfo(entry).y;
	let t = tint(materialRow(m, 4u).xyz, p.band);
	return select(exp(log(max(t, vec3f(1e-30))) * way / materialRow(m, 5u).z), vec3f(0.), t <= vec3f(0.));
}
fn topMedium() -> u32 { if (p.depthOfMedia == 0u) { return NONE; } return p.media[p.depthOfMedia - 1u]; }

struct Vertex { x: SurfacePoint, hit: Hit, side: vec3f, frame: Frame, wo: vec3f, start: Start }

/** What of a light passes on its way: nothing, or \`w\` tells how much of the mirror part alone. */
struct Seen { all: vec3f, mirror: vec3f }
fn seenFrom(v: Vertex, s: LightSample) -> Seen {
	if (!s.shadow) { return Seen(vec3f(1.), vec3f(0.)); }
	let q = passage(v.start, s.direction, s.distance);
	if (!q.open || q.dielectric || q.uncertain) {
		if (q.uncertain && q.open && !q.dielectric) { p.qualified = false; }
		return Seen(vec3f(0.), vec3f(0.));
	}
	// Light through a rough sheet reaches a matte lobe as stored caustic light, not here.
	var air = throughFog(v.x.position, s.direction, s.distance);
	if (s.cloud) { air *= throughCloud(v.x.position, s.direction); }
	let passes = air * q.transmission;
	if (q.roughSheet) { return Seen(vec3f(0.), passes); }
	return Seen(passes, passes);
}

fn glassLight(v: Vertex, g: Glass, s: LightSample, reflected: bool) {
	if (!s.valid || dot(s.direction, v.side) <= 0.) { return; }
	let l = toLocal(v.frame, s.direction);
	if (select(l.z >= 0., l.z <= 0., reflected)) { return; }
	let r = glassResponse(g, v.wo, l);
	if (!(r.f > 0.)) { return; }
	let q = seenFrom(v, s);
	let t = max(q.all, q.mirror);
	let w = select(powerHeuristic(s.pdf, r.pdf), 1., s.delta);
	p.out_ += untint(p.beta * r.f * tint(s.value, p.band) * tint(t, p.band) * abs(l.z) * w / select(s.pdf, s.selection, s.delta), p.band);
}
/** Returns what it adds. */
fn surfaceLight(v: Vertex, l: Lobes, s: LightSample, own: f32) -> vec3f {
	if (!s.valid || dot(s.direction, v.side) <= 0.) { return vec3f(0.); }
	let wi = toLocal(v.frame, s.direction);
	if (wi.z <= 0.) { return vec3f(0.); }
	let r = scatter(l, v.wo, wi);
	let ld = luminance(r.diffuse);
	let ls = luminance(r.specular);
	if (!(r.pdf > 0.) || !(ld + ls > 0.)) { return vec3f(0.); }
	var wd = 0.;
	var ws = 0.;
	if (ld > 0.) { wd = select(powerHeuristic(s.pdf, own * ld / (ld + ls) * r.pdf), 1., s.delta); }
	if (ls > 0. && !p.seenDiffuse) { ws = select(powerHeuristic(s.pdf, own * ls / (ld + ls) * r.pdf), 1., s.delta); }
	let matte = tint(r.diffuse * wd, p.band);
	let mirror = tint(r.specular * ws, p.band);
	if (!any(matte + mirror > vec3f(0.))) { return vec3f(0.); }
	let q = seenFrom(v, s);
	let passes = select(tint(q.all, p.band), vec3f(1.), !s.shadow);
	let passesMirror = select(tint(q.mirror, p.band), vec3f(1.), !s.shadow);
	let added = untint(p.beta * (matte * passes + mirror * passesMirror) * tint(s.value, p.band) * wi.z / select(s.pdf, s.selection, s.delta), p.band);
	p.out_ += added;
	return added;
}

fn continueFrom(v: Vertex, d: vec3f, nee: bool, pdf: f32) {
	p.direction = d;
	p.from_ = v.start;
	p.neeOrigin = v.x.position;
	p.nee = nee;
	p.bsdfPdf = select(0., pdf, nee);
	p.continues = true;
	p.last = entryInfo(v.hit.entry).z;
}

/** Divide by the full density of the last bounce, now that it is known what the ray meets. */
fn settleAim(met: bool, h: Hit) -> bool {
	var x: SurfacePoint;
	if (met) { x = surfacePoint(h, p.from_, p.direction); }
	let factor = aimFactor(p.direction, met, h, x);
	if (!(factor > 0.)) { return false; }
	p.beta *= factor;
	// Aiming must not decide how long a path lives.
	p.etaScale /= factor;
	return true;
}
/** One bounce of an opaque surface, aimed or not. */
fn bounceOf(l: Lobes, v: Vertex, share: f32) -> SurfaceSample {
	if (share == 0.) { let a = next(); let b = next(); let c = next(); let d = next(); return sampleSurface(l, v.wo, a, b, c, d); }
	aim.target_ = NONE;
	aim.pane = 0u;
	aim.share = share;
	aim.travelled = 0.;
	aim.odds = 1.;
	aim.turned = 0u;
	var s: SurfaceSample;
	if (next() < share) {
		pickAim(next());
		let a = next(); let b = next(); let c = next();
		let to = mirrored(pointOf(aim.target_, a, b, c), aim.pane);
		s = scatterToward(l, v.wo, toLocal(v.frame, normalize(to - v.x.position)), next());
	} else { let a = next(); let b = next(); let c = next(); let d = next(); s = sampleSurface(l, v.wo, a, b, c, d); }
	aim.on = s.valid;
	aim.lobePdf = s.proposal;
	return s;
}

fn markBounce(v: Vertex, mirror: bool, breadth: f32) {
	p.hasBounce = true;
	p.bouncePosition = v.x.position;
	p.bounceNormal = v.x.shading;
	p.bounceSurface = v.hit.entry;
	p.bounceMirror = mirror;
	p.bounceWeight = p.beta;
	p.breadth = breadth;
	p.inverseReach = 0.;
}

fn sheetVertex(v: Vertex) -> bool {
	let m = entryInfo(v.hit.entry).y;
	let c = min(1., abs(dot(p.direction, v.x.normal)));
	var r = 0.;
	if ((materialFlags(m) & M_FILTERED) != 0u) { let f = fresnelInterface(c, 1., 1.5); r = 2. * f / (1. + f); }
	let t = tint(sheetTransmission(m, c), p.band);
	let total = r + luminance(t);
	let turn = select(1., r / total, total > 0.);
	let pane = geometry[entryAt(v.hit.entry) + 8u].x;
	var turns: bool;
	if (aim.on) {
		// An aimed ray has no choice; the others count how likely theirs was.
		if (aim.target_ == NONE) { turns = next() < turn; } else { turns = aim.turned == 0u && pane != NONE && pane == aim.pane; }
		aim.travelled += v.hit.t;
		aim.odds *= select(1. - turn, turn, turns);
	} else { turns = next() < turn; }
	if (turns) {
		if (!(turn > 0.)) { return false; }
		if (aim.on) {
			// Only the first pane that turns a ray, and only a flat one, shows images to aim at.
			if (aim.turned == 0u && pane != NONE) { aim.turned = pane; }
			else if (!settleAim(false, v.hit)) { return false; }
		}
		p.beta *= r / turn;
		p.causticPrefix = p.seenDiffuse;
		continueFrom(v, p.direction - 2. * dot(p.direction, v.x.normal) * v.x.normal, false, 0.);
		return true;
	}
	if (!(1. - turn > 0.)) { return false; }
	p.beta *= t / (1. - turn);
	if (sheetRoughness(m) > 0. && p.seenDiffuse) { p.causticPrefix = true; }
	p.from_ = v.start;
	p.last = entryInfo(v.hit.entry).z;
	return true;
}

fn glassVertex(vertex: Vertex) -> bool {
	var v = vertex;
	let info = entryInfo(v.hit.entry);
	var at = NONE;
	for (var i = 0u; i < p.depthOfMedia; i++) { if (entryInfo(p.media[i]).z == info.z) { at = i; } }
	// An edge two faces share is one crossing.
	if (info.z == p.last && v.hit.front == (at != NONE) && v.hit.t <= 20. * positionError(v.x.position)) {
		p.from_ = v.start;
		return true;
	}
	let entering = v.hit.front;
	if (!entering && at == NONE) { p.qualified = false; return false; }
	var outside = topMedium();
	if (!entering) {
		// The medium on top once this one is gone.
		if (at == p.depthOfMedia - 1u) {
			if (p.depthOfMedia >= 2u) { outside = p.media[p.depthOfMedia - 2u]; } else { outside = NONE; }
		}
	}
	if (p.band == 0.) {
		var splits = (materialFlags(info.y) & M_DISPERSIVE) != 0u;
		if (outside != NONE) { splits = splits || (materialFlags(entryInfo(outside).y) & M_DISPERSIVE) != 0u; }
		if (splits) {
			let band = sampleWavelength(p.rotation, p.sample);
			p.bend = band;
			if (!p.hasBounce || p.breadth < ${SPLIT_LOST_BREADTH}) {
				p.beta = vec3f(upsample(p.beta, band));
				p.band = band;
			}
		}
	}
	let inner = mediumIndex(v.hit.entry);
	let outer = mediumIndex(outside);
	let g = Glass(select(outer / inner, inner / outer, entering), materialRow(info.y, 4u).w);
	if (v.wo.z <= 0.) { p.leaked = true; return false; }
	let rough = !isSmooth(g) && !isMatched(g);
	let mediaLeft = select(p.depthOfMedia - 1u, p.depthOfMedia, entering);
	let lit = !p.seenDiffuse && rough && mediaLeft == 0u;
	if (lit) {
		v.side = v.x.normal;
		if (u.far > 0u) { let a = next(); let b = next(); let c = next(); glassLight(v, g, sampleFar(v.x.position, a, b, c), entering); }
		if (u.near > 0u) { let a = next(); let b = next(); let c = next(); glassLight(v, g, sampleNear(v.x.position, a, b, c), entering); }
	}
	let a = next(); let b = next(); let c = next();
	let s = sampleGlass(g, v.wo, a, b, c);
	if (!s.valid) { return false; }
	let wi = normalize(toWorld(v.frame, s.wi));
	if ((dot(wi, v.x.normal) * dot(-p.direction, v.x.normal) < 0.) != s.transmitted) { p.leaked = true; return false; }
	p.beta *= s.weight;
	if (s.transmitted) {
		p.etaScale *= s.etap * s.etap;
		if (entering) {
			if (p.depthOfMedia >= MAX_STACK) { p.qualified = false; return false; }
			p.media[p.depthOfMedia] = v.hit.entry;
			p.depthOfMedia += 1u;
		} else {
			for (var i = at; i + 1u < p.depthOfMedia; i++) { p.media[i] = p.media[i + 1u]; }
			p.depthOfMedia -= 1u;
		}
	}
	p.causticPrefix = p.seenDiffuse;
	continueFrom(v, wi, lit && (s.transmitted != entering), s.pdf);
	return true;
}

fn surfaceVertex(v: Vertex) -> bool {
	if (!v.hit.receives) { return false; }
	let m = entryInfo(v.hit.entry).y;
	let r0 = materialRow(m, 0u);
	let glow = materialRow(m, 2u).xyz;
	if (any(glow > vec3f(0.)) && !p.causticPrefix) { p.out_ += untint(p.beta * tint(glow, p.band), p.band); }
	if (v.wo.z <= 0.) { return false; }
	var closed = false;
	let patch_ = patchAt(v.hit, v.x.position);
	if (p.continues && any(r0.xyz > vec3f(0.)) && u.closure != 0u) {
		if (patch_ != NONE && patchLight[patch_].w != 0.) {
			p.out_ += untint(p.beta * tint(patchLight[patch_].xyz, p.band) * closureScale(m, v.wo), p.band);
			closed = true;
			if (!any(materialRow(m, 1u).xyz > vec3f(0.))) { return false; }
		}
	}
	let l = lobesOf(m, v.wo, closed);
	var share = AIMED * broadShare(l);
	if (share > 0. && !openAim(patch_)) { share = 0.; }
	// Only the lobe's own rays find lamps and sky, so next-event competes with that many.
	let own = 1. - share;
	var sky = vec3f(0.);
	if (u.far > 0u) {
		let a = next(); let b = next(); let c = next();
		let s = sampleFar(v.x.position, a, b, c);
		let added = surfaceLight(v, l, s, own);
		if (s.sky) { sky = added; }
	}
	if (u.near > 0u) { let a = next(); let b = next(); let c = next(); surfaceLight(v, l, sampleNear(v.x.position, a, b, c), own); }
	let s = bounceOf(l, v, share);
	if (!s.valid) { return false; }
	let wi = normalize(toWorld(v.frame, s.wi));
	if (dot(wi, v.side) <= 0.) { return false; }
	p.beta *= tint(s.f, p.band) * s.wi.z / s.pdf;
	let breadth = select(1., l.alpha, s.specular);
	if (!p.bounced && breadth >= BOUNCE_BREADTH) {
		p.bounced = true;
		if (p.band == 0.) {
			markBounce(v, s.specular, breadth);
			p.before = p.out_ - sky;
		}
	}
	let caustic = s.specular && p.seenDiffuse;
	if (s.specular) { p.causticPrefix = p.seenDiffuse; } else { p.seenDiffuse = true; p.causticPrefix = false; }
	continueFrom(v, wi, p.depthOfMedia == 0u && !caustic, own * s.pdf);
	return true;
}

fn vertexOf(h: Hit) -> Vertex {
	var v: Vertex;
	v.hit = h;
	v.x = surfacePoint(h, p.from_, p.direction);
	v.start = Start(v.x.position, v.x.normal, h.entry, h.slot);
	v.side = select(-v.x.normal, v.x.normal, dot(p.direction, v.x.normal) < 0.);
	v.frame = frameOf(v.x.shading);
	v.wo = toLocal(v.frame, -p.direction);
	return v;
}

/** A long path that carries little ends by chance. */
fn goesOn(depth: u32) -> bool {
	if (depth + 1u < ROULETTE_DEPTH) { return true; }
	let q = min(0.95, max(p.beta.x, max(p.beta.y, p.beta.z)) * p.etaScale);
	if (next() >= q) { return false; }
	p.beta /= q;
	return true;
}

/** The air of one way: what its fog scatters towards the eye is added, and what it takes is taken. */
fn crossAir(far: f32, lit: f32) {
	if (airWords().x == 0u) { return; }
	let fog = fogOnWay(p.from_.position, p.direction, far);
	p.out_ += untint(p.beta * lit * tint(fog.light, p.band), p.band);
	p.beta *= fog.through;
}

/** One way and what is at its end. False when the path is over. */
fn step(depth: u32) -> bool {
	let hit = nearestHit(p.from_, p.direction);
	if (depth == 0u) { p.first = hit; }
	let met = hit.t < FAR;
	if (p.hasBounce && met && p.inverseReach == 0.) { p.inverseReach = 1. / max(1e-6, p.breadth * hit.t); }
	let top = topMedium();
	var r: RectHit;
	r.distance = FAR;
	if (top == NONE) { r = meetLight(lifted(p.from_, p.direction), p.direction, hit.t, p.neeOrigin); }
	let lamp = r.distance < FAR;
	// A ray that passes a sheet may still meet the patch it was aimed at behind it.
	if (aim.on && (lamp || !met || (entryInfo(hit.entry).w & F_SHEET) == 0u)) {
		if (!settleAim(met && !lamp, hit)) { return false; }
	}
	if (top == NONE) {
		if (lamp) {
			if (!p.causticPrefix) {
				crossAir(r.distance, 1.);
				let w = select(1., powerHeuristic(p.bsdfPdf, r.pdf), p.nee);
				p.out_ += untint(p.beta * tint(r.value, p.band) * w, p.band);
			}
			return false;
		}
		// Fog on the way to a sheet is a light of its own, which only the lobe's rays gather.
		var lit = 1.;
		if (aim.on) { lit = select(0., 1. / (1. - aim.share), aim.target_ == NONE); }
		crossAir(hit.t, lit);
	} else {
		if (!met) { p.qualified = false; return false; }
		p.beta *= beer(top, hit.t);
	}
	if (!met) {
		if (!p.causticPrefix) {
			let e = escape(p.from_.position, p.direction);
			let ws = select(1., powerHeuristic(p.bsdfPdf, e.skyPdf), p.nee);
			let wd = select(1., powerHeuristic(p.bsdfPdf, e.discPdf), p.nee);
			p.out_ += untint(p.beta * (tint(e.sky, p.band) * ws + tint(e.disc, p.band) * wd), p.band);
		}
		return false;
	}
	let kind = entryInfo(hit.entry).w;
	if ((kind & F_UNSUPPORTED) != 0u) { p.qualified = false; return false; }
	let v = vertexOf(hit);
	var goes: bool;
	if ((kind & F_SHEET) != 0u) { goes = sheetVertex(v); }
	else if ((kind & F_DIELECTRIC) != 0u) { goes = glassVertex(v); }
	else { goes = surfaceVertex(v); }
	if (!goes || !any(p.beta > vec3f(0.))) { return false; }
	return goesOn(depth) && depth + 1u < MAX_DEPTH;
}

fn beginPath(x: u32, y: u32, sample: u32) {
	p.draws = drawsOf(u.seed, x, y, sample);
	let a = next();
	let b = next();
	let ndc = vec2f((f32(x) + a) / f32(u.width) * 2. - 1., 1. - (f32(y) + b) / f32(u.height) * 2.);
	aimsAt(0u);
	p.away = normalize(u.forward.xyz + ndc.x * u.right.xyz + ndc.y * u.up.xyz);
	restart(p.away, rotationOf(u.seed, y * u.width + x), sample);
}
fn restart(direction: vec3f, rotation: f32, sample: u32) {
	aim.on = false;
	p.direction = direction;
	p.rotation = rotation;
	p.from_ = Start(u.eye.xyz, vec3f(0.), NONE, 0u);
	p.neeOrigin = u.eye.xyz;
	p.out_ = vec3f(0.);
	p.band = 0.;
	p.bend = 0.;
	p.beta = vec3f(1.);
	p.etaScale = 1.;
	p.bsdfPdf = 0.;
	p.depthOfMedia = u.eyeMedia;
	for (var i = 0u; i < 8u; i++) { p.media[i] = u.eyeStack[i >> 2u][i & 3u]; }
	p.nee = false;
	p.continues = false;
	p.seenDiffuse = false;
	p.causticPrefix = false;
	p.qualified = true;
	p.last = NONE;
	p.sample = sample;
	p.bounced = false;
	p.hasBounce = false;
	p.before = vec3f(0.);
	p.breadth = 0.;
	p.inverseReach = 0.;
	p.leaked = false;
}
`;
