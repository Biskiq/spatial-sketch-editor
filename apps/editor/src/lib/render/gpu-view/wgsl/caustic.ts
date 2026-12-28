/** Patches that one path of a patch may land on; the CPU traces what lands on more. */
export const PATCH_LINKS = 6;

/**
 * WS8 · the caustic light of one view sample on the GPU: `g4/eye-transport.ts` with the same draws in
 * the same order. It follows the ordinary path of the sample and takes over its state. A path the
 * CPU refuses is marked and never used.
 */
export const CAUSTIC_WGSL = /* wgsl */ `
const M_MATTE = 4u; const M_COUPLED = 8u;
const EYE_DEPTH = 256u;

struct Caustic {
	/** Light of plain matte receivers, and of those under an interface. */
	q: vec3f, refused: bool,
	c: vec3f, coarse: bool,
	/** What there was of each before the bounce. */
	qBefore: vec3f, cBefore: vec3f,
}
var<private> e: Caustic;

/** What a path from a patch writes down (\`wgsl/patches.ts\`): 1 its own light, 2 the patches it lands on. */
var<private> keeps: u32;
var<private> keptCell: u32;
const LINKS = ${PATCH_LINKS}u;
var<private> links: array<vec4f, LINKS>;
var<private> linkCount: u32;
fn keepLink(patch_: u32, weight: vec3f) {
	if (linkCount < LINKS) { links[linkCount] = vec4f(weight, f32(patch_)); }
	linkCount++;
}

/** \`light\` is projected already, but not multiplied by the path. */
fn score(coupled: bool, light: vec3f) {
	if (coupled) { e.c += light; } else { e.q += light; }
}

fn away2(p: vec2f, a: vec2f, b: vec2f) -> f32 {
	let d = b - a;
	let r = p - a - d * clamp(dot(p - a, d) / dot(d, d), 0., 1.);
	return dot(r, r);
}
fn turn(a: vec2f, b: vec2f) -> f32 { return a.x * b.y - a.y * b.x; }
/** The cell of a hit, given its patch, or \`NONE\`. */
fn cellAt(patch_: u32, h: Hit, x: vec3f) -> u32 {
	// What lies under a solid comes first: the patch beside it is met a little way past its edge.
	var place = placeUnder(h, x, 0.);
	if (place == NONE) { place = patch_; }
	if (place == NONE) { place = placeUnder(h, x, 1e-6); }
	if (place == NONE) { return NONE; }
	return cellOf(place, x);
}
/** Square of the way from a point to a flat triangle; zero inside it. */
fn awayFlat(at: vec2f, a: vec2f, b: vec2f, c: vec2f) -> f32 {
	let s = vec3f(turn(b - a, at - a), turn(c - b, at - b), turn(a - c, at - c));
	if (all(s >= vec3f(0.)) || all(s <= vec3f(0.))) { return 0.; }
	return min(away2(at, a, b), min(away2(at, b, c), away2(at, c, a)));
}
/** The place under a solid whose outline has this point, or as near as \`near\`, a square, says. */
fn placeUnder(h: Hit, x: vec3f, near: f32) -> u32 {
	for (var i = 0u; i < u.underCount; i++) {
		let row = patches[u.under + i];
		if (row.x != h.entry || row.y != select(1u, 0u, h.front)) { continue; }
		let outline = u.under + u.underCount + row.w;
		let r0 = bitcast<vec4f>(patches[outline]);
		let r1 = bitcast<vec4f>(patches[outline + 1u]);
		let r2 = bitcast<vec4f>(patches[outline + 2u]);
		// Another face of the same thing can lie across the outline.
		if (abs(dot(x, r2.xyz) + r2.w) > 0.0001) { continue; }
		let box = bitcast<vec4f>(patches[outline + 3u]);
		let at = vec2f(dot(x, r0.xyz) + r0.w, dot(x, r1.xyz) + r1.w);
		if (any(at < box.xy - 0.001) || any(at > box.zw + 0.001)) { continue; }
		let count = patches[outline + 4u].x;
		for (var t = 0u; t < count; t++) {
			let ab = bitcast<vec4f>(patches[outline + 5u + 2u * t]);
			let c = bitcast<vec4f>(patches[outline + 6u + 2u * t]);
			if (awayFlat(at, ab.xy, ab.zw, c.xy) <= near) { return row.z; }
		}
	}
	return NONE;
}
fn cellOf(place: u32, x: vec3f) -> u32 {
	let r0 = patches[u.places + 3u * place];
	let r1 = patches[u.places + 3u * place + 1u];
	let r2 = patches[u.places + 3u * place + 2u];
	if (r2.x == NONE) { return NONE; }
	let at = vec2f(dot(x, bitcast<vec3f>(r0.xyz)) + bitcast<f32>(r0.w), dot(x, bitcast<vec3f>(r1.xyz)) + bitcast<f32>(r1.w));
	if (r2.z != NONE) {
		let i = u32(clamp(at.x, 0., f32(r2.y) - 0.5));
		let j = u32(clamp(at.y, 0., f32(r2.z) - 0.5));
		return r2.x + j * r2.y + i;
	}
	let grid = bitcast<vec4f>(patches[u.places + r2.x]);
	let b = vec2u(clamp((at - grid.xy) * grid.zw, vec2f(0.), vec2f(f32(r2.y), f32(r2.w)) - 0.5));
	let k = b.y * r2.y + b.x;
	let pair = patches[u.places + r2.x + 1u + (k >> 1u)];
	let bucket = select(pair.xy, pair.zw, (k & 1u) == 1u);
	if (bucket.x == 0u) { return bucket.y; }
	var least = 1e-6;
	var cell = NONE;
	for (var t = 0u; t < bucket.x; t++) {
		let ab = bitcast<vec4f>(patches[u.places + bucket.y + 2u * t]);
		let c = patches[u.places + bucket.y + 2u * t + 1u];
		let c2 = bitcast<vec2f>(c.xy);
		let d = awayFlat(at, ab.xy, ab.zw, c2);
		if (d == 0.) { return c.z; }
		if (d < least) { least = d; cell = c.z; }
	}
	return cell;
}

const BANDS = array<f32, 11>(430., 480., 487.5, 495., 502.5, 510., 570., 577.5, 585., 592.5, 600.);
fn bandLight(row: u32) -> vec3f {
	var band = 0u;
	while (band < 11u && p.band >= BANDS[band]) { band++; }
	let i = 3u * band;
	let at = u.bands + 9u * row;
	return vec3f(
		patchLight[at + (i >> 2u)][i & 3u],
		patchLight[at + ((i + 1u) >> 2u)][(i + 1u) & 3u],
		patchLight[at + ((i + 2u) >> 2u)][(i + 2u) & 3u]);
}

struct SheetPass { direction: vec3f, weight: f32, transmitted: bool, valid: bool }
/** A rough pane: two rough interfaces, and all that goes to and fro between them. */
fn scatterRoughSheet(roughness: f32, n: vec3f, ray: vec3f, first: f32) -> SheetPass {
	let none = SheetPass(vec3f(0.), 0., false, false);
	let entry = dot(ray, n) >= 0.;
	var normal = select(n, -n, entry);
	if (dot(ray, n) == 0.) { normal = n; }
	var frame = frameOf(normal);
	var wo = toLocal(frame, -ray);
	if (!(wo.z > 0.)) { return none; }
	var eta = 1.5;
	var inside = false;
	var weight = 1.;
	var uc = first;
	for (var i = 0u; i < 128u; i++) {
		let a = next(); let b = next();
		let s = sampleGlass(Glass(eta, roughness), wo, uc, a, b);
		if (!s.valid) { return none; }
		weight *= s.weight * select(1., s.etap * s.etap, s.transmitted);
		if (!(weight > 0.)) { return none; }
		let d = normalize(toWorld(frame, s.wi));
		if (!s.transmitted) {
			if (!inside) { return SheetPass(d, weight, false, true); }
			normal = -normal;
			frame = frameOf(normal);
		} else {
			if (inside) { return SheetPass(d, weight, (dot(d, n) >= 0.) == entry, true); }
			inside = true;
			eta = 1. / 1.5;
		}
		wo = toLocal(frame, -d);
		if (!(wo.z > 0.)) { return none; }
		uc = next();
	}
	return none;
}
fn sheetFilter(m: u32) -> vec3f {
	return select(vec3f(1.), materialRow(m, 3u).xyz, (materialFlags(m) & M_FILTERED) != 0u);
}

fn crosses(sheet: u32, x: vec3f, n: vec3f, d: vec3f, exit: f32, slack: f32) -> bool {
	let c = sources[sheet].xyz - x;
	let t = dot(c, n) / exit;
	if (!(t > 0.)) { return false; }
	let q = t * d - c;
	let a = sources[sheet + 1u].xyz;
	let b = sources[sheet + 2u].xyz;
	return abs(dot(q, a)) <= dot(a, a) * slack && abs(dot(q, b)) <= dot(b, b) * slack;
}
/** Whether a lamp's face stands between a point and what lies \`far\` along \`d\`. */
fn lampBetween(x: vec3f, d: vec3f, far: f32) -> bool {
	let reach = min(far, 1e4);
	return meetLight(x + reach * d, -d, reach, x).distance < FAR;
}
/** What smooth panes let through on the way to the source; zero when anything else is there. */
fn wayToSource(from_: Start, d: vec3f) -> vec3f {
	var start = from_;
	var through = vec3f(1.);
	for (var i = 0u; i < 32u; i++) {
		let h = nearestHit(start, d);
		if (lampBetween(start.position, d, h.t)) { return vec3f(0.); }
		through *= throughFog(start.position, d, h.t);
		if (h.t >= FAR) { return through; }
		let info = entryInfo(h.entry);
		if ((info.w & F_SHEET) == 0u || sheetRoughness(info.y) > 0.) { return vec3f(0.); }
		let x = surfacePoint(h, start, d);
		let c = min(1., abs(dot(d, x.normal)));
		var r = 0.;
		if ((materialFlags(info.y) & M_FILTERED) != 0u) { let f = fresnelInterface(c, 1., 1.5); r = 2. * f / (1. + f); }
		let t = sheetTransmission(info.y, c);
		let total = r + luminance(t);
		if (!(total > 0.)) { return vec3f(0.); }
		if (next() < r / total) { return vec3f(0.); }
		if (!(1. - r / total > 0.)) { return vec3f(0.); }
		through *= t / (1. - r / total);
		start = Start(x.position, x.normal, h.entry, h.slot);
	}
	return vec3f(0.);
}
/** Daylight that comes to a matte point through frosted panes, and leaves it towards the eye. */
fn gathered(v: Vertex, m: u32) -> vec3f {
	let hero = next();
	let one = p.band != 0.;
	let lanes = select(8u, 1u, one);
	let node0 = select(min(799u, u32(hero * 800.)) % 100u, min(799u, u32((p.band - 380.) * 2.)), one);
	let r0 = materialRow(m, 0u);
	let r6 = materialRow(m, 6u);
	let metal = materialRow(m, 1u).w > 0.;
	let left = max(1e-6, 1. - r6.y);
	let coupled = r6.z != 0.;
	let exit_ = select(1., 1. - albedoAt(u32(r6.x), v.wo), coupled);
	var sum = vec3f(0.);
	backsBlock = true;
	for (var s = 0u; s < u.sunCount; s++) {
		let axis = sources[u.suns + 2u * s];
		let light = sources[u.suns + 2u * s + 1u].xyz;
		for (var g = 0u; g < u.groupCount; g++) {
			let g0 = sources[u.groups + 2u * g];
			let g1 = sources[u.groups + 2u * g + 1u];
			let n = g0.xyz;
			let firstSheet = u.suns + u32(g0.w);
			let count = u32(g1.x);
			let pane = entryInfo(u32(g1.y)).y;
			var draws = 1u;
			let straight = dot(axis.xyz, n);
			if (abs(straight) > 1e-9 && dot(axis.xyz, v.side) > 0.) {
				for (var i = 0u; i < count; i++) {
					if (crosses(firstSheet + 3u * i, v.x.position, n, axis.xyz, straight, 1.2)) { draws = 8u; break; }
				}
			}
			for (var k = 0u; k < draws; k++) {
				let a = next(); let b = next();
				var d = axis.xyz;
				if (axis.w > 0.) { d = coneOf(axis.xyz, axis.w, a, b); }
				let entry = abs(dot(d, n));
				if (!(entry > 1e-9)) { continue; }
				let s1 = scatterRoughSheet(sheetRoughness(pane), n, -d, next());
				if (!s1.valid) { continue; }
				let way = -s1.direction;
				let cosine = dot(way, v.side);
				let leaves = dot(way, n);
				if (!(cosine > 0.) || abs(leaves) < 1e-9) { continue; }
				var found = false;
				for (var i = 0u; i < count && !found; i++) { found = crosses(firstSheet + 3u * i, v.x.position, n, way, leaves, 1.000001); }
				if (!found) { continue; }
				let h = nearestHit(v.start, way);
				if (h.t >= FAR) { continue; }
				found = false;
				let place = f32(entryInfo(h.entry).z);
				for (var i = 0u; i < count && !found; i++) { found = sources[firstSheet + 3u * i].w == place; }
				if (!found || lampBetween(v.x.position, way, h.t)) { continue; }
				let x = surfacePoint(h, v.start, way);
				let through = wayToSource(Start(x.position, x.normal, h.entry, h.slot), d);
				if (!any(through > vec3f(0.))) { continue; }
				let wi = toLocal(v.frame, way);
				if (!(wi.z > 0.)) { continue; }
				let tint_ = select(vec3f(1.), sheetFilter(pane), s1.transmitted);
				let scale = s1.weight * entry * cosine / abs(leaves) / f32(draws * lanes);
				var air = throughFog(v.x.position, way, h.t);
				if (sources[u.suns + 2u * s + 1u].w != 0.) { air *= throughCloud(x.position, d); }
				let angular = select(1., 1. - albedoAt(u32(r6.x), wi), coupled) * scale * air / PI;
				for (var j = 0u; j < lanes; j++) {
					let node = node0 + 100u * j;
					let l = 380. + (f32(node) + 0.5) * 0.5;
					let weight = max(0., upsample(tint_, l)) * max(0., upsample(through, l)) * max(0., upsample(light, l));
					var rho = upsample(r0.xyz, l);
					if (coupled) { rho = select(min(1., rho / left), rho / left, metal) / left; }
					sum += angular * weight * rho * sources[u.nodes + node].xyz;
				}
			}
		}
	}
	backsBlock = false;
	return sum * exit_;
}

fn eyeSurface(v: Vertex) -> bool {
	if (!v.hit.receives) { return false; }
	if (v.wo.z <= 0.) { e.refused = true; return false; }
	let m = entryInfo(v.hit.entry).y;
	let flags = materialFlags(m);
	let coupled = (flags & M_COUPLED) != 0u;
	let matte = (flags & (M_MATTE | M_COUPLED)) != 0u;
	var solved = false;
	let patch_ = patchAt(v.hit, v.x.position);
	if (matte) {
		if (p.bounced && patch_ != NONE && patchLight[patch_].w != 0.) {
			let scale = closureScale(m, v.wo);
			if (keeps == 2u) { keepLink(patch_, untint(p.beta * tint(vec3f(scale), p.band), p.band)); }
			else { score(coupled, untint(p.beta * tint(patchLight[u.solved + patch_].xyz * scale, p.band), p.band)); }
			solved = true;
			if (!any(materialRow(m, 1u).xyz > vec3f(0.))) { return false; }
		} else {
			let cell = cellAt(patch_, v.hit, v.x.position);
			if (cell == NONE) { e.refused = true; return false; }
			keptCell = cell;
			let row = patchLight[u.cells + cell];
			if (row.w == 0.) { e.refused = true; return false; }
			var light = row.xyz;
			if (p.band == 0.) { light *= p.beta; }
			else if (u.spectrum != 0u) {
				if (row.w >= 2.) { light = p.beta * bandLight(u32(row.w) - 2u); } else { light = vec3f(0.); }
			} else {
				light = untint(p.beta * tint(light, p.band), p.band);
				e.coarse = true;
			}
			if (coupled) { light *= 1. - albedoAt(u32(materialRow(m, 6u).x), v.wo); }
			score(coupled, light);
			if (keeps == 1u) { return false; }
			if (u.sunCount > 0u) { score(coupled, p.beta * gathered(v, m)); }
		}
	}
	let l = lobesOf(m, v.wo, solved);
	var share = AIMED * broadShare(l);
	if (share > 0. && !openAim(patch_)) { share = 0.; }
	let s = bounceOf(l, v, share);
	if (!s.valid) { return false; }
	let wi = normalize(toWorld(v.frame, s.wi));
	if (dot(wi, v.side) <= 0.) { e.refused = share == 0. || aim.target_ == NONE; return false; }
	p.beta *= tint(s.f, p.band) * s.wi.z / s.pdf;
	let breadth = select(1., l.alpha, s.specular);
	if (!p.bounced && breadth >= BOUNCE_BREADTH) {
		p.bounced = true;
		if (p.band == 0.) {
			markBounce(v, s.specular, breadth);
			e.qBefore = e.q;
			e.cBefore = e.c;
		}
	}
	continueFrom(v, wi, false, 0.);
	return true;
}
fn eyeSheet(v: Vertex) -> bool {
	let m = entryInfo(v.hit.entry).y;
	let roughness = sheetRoughness(m);
	if (!(roughness > 0.)) { return sheetVertex(v); }
	let s = scatterRoughSheet(roughness, v.x.normal, p.direction, next());
	if (!s.valid) { return false; }
	p.beta *= s.weight;
	if (s.transmitted) { p.beta *= tint(sheetFilter(m), p.band); }
	continueFrom(v, s.direction, false, 0.);
	return true;
}

const MOST_SHEETS = 4u;
/** Settle an aim at once: by what lies straight behind the sheets a ray has met. */
fn settleBehind(first: Hit) -> bool {
	var h = first;
	var from_ = p.from_;
	var x = surfacePoint(h, from_, p.direction);
	var met = true;
	for (var i = 0u; (entryInfo(h.entry).w & F_SHEET) != 0u; i++) {
		aim.travelled += h.t;
		from_ = Start(x.position, x.normal, h.entry, h.slot);
		met = i < MOST_SHEETS;
		if (met) { h = nearestHit(from_, p.direction); met = h.t < FAR; }
		if (!met) { break; }
		x = surfacePoint(h, from_, p.direction);
	}
	let factor = aimFactor(p.direction, met, h, x);
	p.beta *= factor;
	p.etaScale /= factor;
	return factor > 0.;
}

fn eyeStep(depth: u32) -> bool {
	var hit = p.first;
	if (depth > 0u) { hit = nearestHit(p.from_, p.direction); }
	let top = topMedium();
	if (hit.t >= FAR) { e.refused = top != NONE; return false; }
	if (p.hasBounce && p.inverseReach == 0.) { p.inverseReach = 1. / max(1e-6, p.breadth * hit.t); }
	if (aim.on && !settleBehind(hit)) { return false; }
	let kind = entryInfo(hit.entry).w;
	if ((kind & F_UNSUPPORTED) != 0u) { e.refused = true; return false; }
	if (top != NONE) {
		p.beta *= beer(top, hit.t);
		if (!any(p.beta > vec3f(0.))) { return false; }
	} else { p.beta *= throughFog(p.from_.position, p.direction, hit.t); }
	let v = vertexOf(hit);
	var goes: bool;
	if ((kind & F_SHEET) != 0u) { goes = eyeSheet(v); }
	else if ((kind & F_DIELECTRIC) != 0u) {
		goes = glassVertex(v);
		if (p.leaked || !p.qualified) { e.refused = true; }
	} else { goes = eyeSurface(v); }
	if (!goes || !any(p.beta > vec3f(0.))) { return false; }
	return goesOn(depth) && depth + 1u < EYE_DEPTH;
}

/** Start over from the eye, once the ordinary path of the same sample is done. */
fn beginEye(x: u32, y: u32, sample: u32) {
	aimsAt(1u);
	let direction = p.away;
	p.draws = drawsOf(u.eyeSeed, x, y, sample);
	restart(direction, rotationOf(u.eyeSeed, y * u.width + x), sample);
	// Glass is met without lamps, which are no part of this light.
	p.seenDiffuse = true;
	e = Caustic(vec3f(0.), false, vec3f(0.), false, vec3f(0.), vec3f(0.));
}
/** All of its light, once it is over. A refused path has none. */
fn endEye() {
	if (e.refused || !p.qualified) {
		e.refused = true;
		e.q = vec3f(0.);
		e.c = vec3f(0.);
	}
}
`;
