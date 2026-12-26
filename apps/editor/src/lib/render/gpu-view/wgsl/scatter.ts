/**
 * WS8 · how surfaces scatter: the microfacet and dielectric rules of \`@portfolio/project-model\` and
 * the plain surface of \`transport/surface.ts\`. Directions are local, with z along the normal.
 */
export const SCATTER_WGSL = /* wgsl */ `
struct Frame { t: vec3f, b: vec3f, n: vec3f }
fn frameOf(n: vec3f) -> Frame {
	let s = select(-1., 1., n.z >= -1e-6);
	let a = -1. / (s + n.z);
	let b = n.x * n.y * a;
	return Frame(vec3f(1. + s * n.x * n.x * a, s * b, -s * n.x), vec3f(b, s + n.y * n.y * a, -n.y), n);
}
fn toLocal(f: Frame, v: vec3f) -> vec3f { return vec3f(dot(v, f.t), dot(v, f.b), dot(v, f.n)); }
fn toWorld(f: Frame, v: vec3f) -> vec3f { return v.x * f.t + v.y * f.b + v.z * f.n; }

/** A direction in a cone about \`axis\`, even over its solid angle. */
fn coneOf(axis: vec3f, solidAngle: f32, u1: f32, u2: f32) -> vec3f {
	let k = u1 * solidAngle / (2. * PI);
	let s = sqrt(max(0., k * (2. - k)));
	let f = frameOf(axis);
	return normalize(s * cos(2. * PI * u2) * f.t + s * sin(2. * PI * u2) * f.b + (1. - k) * axis);
}

fn alphaOf(roughness: f32) -> f32 { let r = clamp(roughness, 0.045, 1.); return r * r; }
fn ggxD(h: vec3f, a: f32) -> f32 {
	if (h.z <= 0.) { return 0.; }
	// 1 − z² of a unit vector, without the loss of digits near the normal.
	let d = dot(h.xy, h.xy) / (a * a) + h.z * h.z;
	return 1. / (PI * a * a * d * d);
}
fn ggxLambda(w: vec3f, a: f32) -> f32 {
	let z2 = w.z * w.z;
	if (z2 <= 0.) { return FAR; }
	let t = a * a * dot(w.xy, w.xy) / z2;
	// sqrt(1 + t) − 1, in a form that keeps small t.
	return 0.5 * t / (sqrt(1. + t) + 1.);
}
fn sampleVisible(w: vec3f, a: f32, u1: f32, u2: f32) -> vec3f {
	let wh = normalize(vec3f(a * w.xy, w.z));
	let v = select(wh, -wh, w.z < 0.);
	let phi = 2. * PI * u1;
	let z = (1. - u2) * (1. + v.z) - v.z;
	let s = sqrt(max(0., 1. - z * z));
	let h = vec3f(s * cos(phi), s * sin(phi), z) + v;
	return normalize(vec3f(a * h.xy, max(1e-9, h.z)));
}
fn sampleCosine(u1: f32, u2: f32) -> vec3f {
	let r = sqrt(u1);
	let phi = 2. * PI * u2;
	return vec3f(r * cos(phi), r * sin(phi), sqrt(max(0., 1. - u1)));
}
/** Reflectance from either side: \`eta\` is the index below the normal over the one above. */
fn fresnelSided(cosine: f32, eta: f32) -> f32 {
	let e = select(eta, 1. / eta, cosine < 0.);
	let c = min(1., abs(cosine));
	let sin2 = (1. - c * c) / (e * e);
	if (sin2 >= 1.) { return 1.; }
	let ct = sqrt(1. - sin2);
	let rp = (e * c - ct) / (e * c + ct);
	let rs = (c - e * ct) / (c + e * ct);
	return 0.5 * (rp * rp + rs * rs);
}

struct Glass { eta: f32, roughness: f32 }
fn isSmooth(g: Glass) -> bool { return g.roughness <= 0.045; }
fn isMatched(g: Glass) -> bool { return abs(g.eta - 1.) <= 1e-6; }
struct Refracted { wi: vec3f, etap: f32, valid: bool }
fn refracted(wo: vec3f, n: vec3f, eta: f32) -> Refracted {
	let c = dot(n, wo);
	let e = select(eta, 1. / eta, c < 0.);
	let m = select(n, -n, c < 0.);
	let ci = abs(c);
	let sin2 = max(0., 1. - ci * ci) / (e * e);
	if (sin2 >= 1.) { return Refracted(vec3f(0.), e, false); }
	return Refracted(-wo / e + (ci / e - sqrt(1. - sin2)) * m, e, true);
}
struct Response { f: f32, pdf: f32 }
fn glassResponse(g: Glass, wo: vec3f, wi: vec3f) -> Response {
	let none = Response(0., 0.);
	if (isSmooth(g) || isMatched(g) || wo.z == 0. || wi.z == 0.) { return none; }
	let reflect_ = wo.z * wi.z > 0.;
	let etap = select(select(1. / g.eta, g.eta, wo.z > 0.), 1., reflect_);
	let raw = wi * etap + wo;
	if (dot(raw, raw) == 0.) { return none; }
	var m = normalize(raw);
	if (m.z < 0.) { m = -m; }
	let im = dot(wi, m);
	let om = dot(wo, m);
	if (im * wi.z < 0. || om * wo.z < 0.) { return none; }
	let a = alphaOf(g.roughness);
	let F = fresnelSided(om, g.eta);
	let D = ggxD(m, a);
	let lo = ggxLambda(wo, a);
	let G = 1. / (1. + lo + ggxLambda(wi, a));
	let seen = D * abs(om) / ((1. + lo) * abs(wo.z));
	if (reflect_) { return Response(D * G * F / abs(4. * wi.z * wo.z), seen / (4. * abs(om)) * F); }
	let q = im + om / etap;
	let q2 = q * q;
	if (q2 == 0.) { return none; }
	return Response(D * (1. - F) * G * abs(im * om / (q2 * wi.z * wo.z)) / (etap * etap), seen * abs(im) / q2 * (1. - F));
}
struct GlassSample { wi: vec3f, weight: f32, pdf: f32, etap: f32, transmitted: bool, delta: bool, valid: bool }
/** \`weight\` is the response times the cosine over the density. */
fn sampleGlass(g: Glass, wo: vec3f, uc: f32, u1: f32, u2: f32) -> GlassSample {
	let none = GlassSample(vec3f(0.), 0., 0., 1., false, false, false);
	if (wo.z == 0.) { return none; }
	if (isMatched(g)) { return GlassSample(-wo, 1., 1., 1., true, true, true); }
	if (isSmooth(g)) {
		let R = fresnelSided(wo.z, g.eta);
		if (uc < R || R >= 1.) { return GlassSample(vec3f(-wo.xy, wo.z), 1., R, 1., false, true, true); }
		let r = refracted(wo, vec3f(0., 0., 1.), g.eta);
		if (!r.valid) { return none; }
		return GlassSample(r.wi, 1. / (r.etap * r.etap), 1. - R, r.etap, true, true, true);
	}
	let a = alphaOf(g.roughness);
	let m = sampleVisible(wo, a, u1, u2);
	let om = dot(wo, m);
	let R = fresnelSided(om, g.eta);
	var wi = 2. * om * m - wo;
	var etap = 1.;
	let reflect_ = uc < R || R >= 1.;
	if (reflect_) {
		if (wi.z * wo.z <= 0.) { return none; }
	} else {
		let r = refracted(wo, m, g.eta);
		if (!r.valid || r.wi.z * wo.z >= 0.) { return none; }
		wi = r.wi;
		etap = r.etap;
	}
	// D and the Fresnel share cancel between response and density.
	let lo = ggxLambda(wo, a);
	let seen = ggxD(m, a) * abs(om) / ((1. + lo) * abs(wo.z));
	let G = (1. + lo) / (1. + lo + ggxLambda(wi, a));
	let q = dot(wi, m) + om / etap;
	let pdf = select(seen * abs(dot(wi, m)) / (q * q) * (1. - R), seen / (4. * abs(om)) * R, reflect_);
	return GlassSample(wi, G / select(etap * etap, 1., reflect_), pdf, etap, !reflect_, false, pdf > 0.);
}

/** An opaque surface as seen from \`wo\`. */
struct Lobes {
	rho: vec3f, f0: vec3f,
	alpha: f32, metalness: f32, roughness: f32,
	/** Chance to draw from the mirror lobe. */
	specular: f32,
	closed: bool,
	/** Index that couples the lobes, or zero; then the share its interface reflects, and on average. */
	eta: f32, table: u32, average: f32,
}
fn albedoAt(table: u32, w: vec3f) -> f32 {
	let fi = log(clamp(w.z, 1e-5, 1.) * 1e5) / 11.512925464970229 * 47.;
	let fj = select(1. - atan2(abs(w.y), abs(w.x)) / (PI / 2.), 1., w.x == 0. && w.y == 0.) * 11.;
	let i = min(46u, u32(max(fi, 0.)));
	let j = min(10u, u32(max(fj, 0.)));
	let ti = fi - f32(i);
	let tj = fj - f32(j);
	let at = i * 12u + j;
	let a = mix(worldFloat(table, at), worldFloat(table, at + 1u), tj);
	let b = mix(worldFloat(table, at + 12u), worldFloat(table, at + 13u), tj);
	return mix(a, b, ti);
}
fn schlick(f0: vec3f, c: f32) -> vec3f {
	let m = 1. - clamp(c, 0., 1.);
	let m2 = m * m;
	return f0 + (1. - f0) * m2 * m2 * m;
}
fn lobesOf(m: u32, wo: vec3f, closed: bool) -> Lobes {
	let r0 = materialRow(m, 0u);
	let r1 = materialRow(m, 1u);
	let r6 = materialRow(m, 6u);
	var l = Lobes(r0.xyz, r1.xyz, alphaOf(r0.w), r1.w, r0.w, 0., closed, 0., u32(r6.x), r6.y);
	let spec = luminance(schlick(l.f0, wo.z));
	let diff = select(luminance(l.rho), 0., closed);
	l.specular = select(select(clamp(spec / (spec + diff), 0.05, 0.95), 0., spec <= 0.), 1., diff <= 0.);
	if (l.metalness < 1. && spec > 0.) { l.eta = r6.z; }
	return l;
}
/** What of the stored matte light leaves toward \`wo\` through the interface above it. */
fn closureScale(m: u32, wo: vec3f) -> f32 {
	let r6 = materialRow(m, 6u);
	if (r6.z == 0.) { return 1.; }
	return max(0., (1. - albedoAt(u32(r6.x), wo)) / max(1e-6, 1. - r6.y));
}
struct Scatter { diffuse: vec3f, specular: vec3f, pdf: f32 }
fn scatter(l: Lobes, wo: vec3f, wi: vec3f) -> Scatter {
	var s = Scatter(vec3f(0.), vec3f(0.), 0.);
	if (wo.z <= 0. || wi.z <= 0.) { return s; }
	if (!l.closed && any(l.rho > vec3f(0.))) {
		if (l.eta != 0.) {
			let left = max(1e-6, 1. - l.average);
			let coupling = (1. - albedoAt(l.table, wi)) * (1. - albedoAt(l.table, wo)) / (PI * left);
			s.diffuse = select(min(vec3f(1.), l.rho / left), l.rho / left, l.metalness > 0.) * coupling;
		} else { s.diffuse = l.rho / PI; }
	}
	let h0 = wo + wi;
	var mirror = 0.;
	if (dot(h0, h0) > 0.) {
		let h = normalize(h0);
		let c = dot(wo, h);
		let D = ggxD(h, l.alpha);
		let lo = ggxLambda(wo, l.alpha);
		if (any(l.f0 > vec3f(0.))) {
			let k = D / ((1. + lo + ggxLambda(wi, l.alpha)) * 4. * wo.z * wi.z);
			if (l.eta != 0. && l.metalness == 0.) { s.specular = vec3f(fresnelSided(abs(c), l.eta) * k); }
			else { s.specular = schlick(l.f0, c) * k; }
		}
		if (c > 0.) { mirror = D / ((1. + lo) * 4. * wo.z); }
	}
	s.pdf = l.specular * mirror + (1. - l.specular) * wi.z / PI;
	return s;
}
struct SurfaceSample { wi: vec3f, f: vec3f, pdf: f32, proposal: f32, specular: bool, valid: bool }
fn scatterToward(l: Lobes, wo: vec3f, wi: vec3f, u3: f32) -> SurfaceSample {
	let s = scatter(l, wo, wi);
	let ld = luminance(s.diffuse);
	let ls = luminance(s.specular);
	if (!(s.pdf > 0.) || !(ld + ls > 0.)) { return SurfaceSample(wi, vec3f(0.), 0., 0., false, false); }
	let ps = ls / (ld + ls);
	let mirror = ps >= 1. || (ps > 0. && u3 < ps);
	return SurfaceSample(wi, select(s.diffuse, s.specular, mirror), select(1. - ps, ps, mirror) * s.pdf, s.pdf, mirror, true);
}
fn sampleSurface(l: Lobes, wo: vec3f, u0: f32, u1: f32, u2: f32, u3: f32) -> SurfaceSample {
	var wi: vec3f;
	if (u0 < l.specular) {
		let m = sampleVisible(wo, l.alpha, u1, u2);
		wi = 2. * dot(wo, m) * m - wo;
	} else { wi = sampleCosine(u1, u2); }
	if (wo.z <= 0. || wi.z <= 0.) { return SurfaceSample(wi, vec3f(0.), 0., 0., false, false); }
	return scatterToward(l, wo, wi, u3);
}
/** Part of the bounces that go in all directions. */
fn broadShare(l: Lobes) -> f32 {
	if (l.roughness >= 0.5) { return 1.; }
	if (l.closed || !any(l.rho > vec3f(0.))) { return 0.; }
	return 1. - l.specular;
}
fn powerHeuristic(p: f32, q: f32) -> f32 {
	if (!(p > 0.)) { return 0.; }
	// Densities of a narrow lobe squared leave the range of 32 bits.
	let r = q / p;
	return 1. / (1. + r * r);
}
`;
