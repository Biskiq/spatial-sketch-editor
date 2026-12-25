/** WS8 · lamps, sun and sky (\`transport/lights.ts\`), and the stored light of the patches. */
import { coneSolidAngle } from '../../emitters/sampling';
import { DISTANT_ANGULAR_RADIUS } from '../../transport/lights';

export const WORLD_WGSL = /* wgsl */ `
const L_SKY = 0u; const L_DISTANT = 1u; const L_POINT = 2u; const L_RECT = 3u;
/** Solid angle of the sun's disc. */
const DISC = ${coneSolidAngle(DISTANT_ANGULAR_RADIUS).toExponential(9)};

fn worldFloat(row: u32, i: u32) -> f32 { return world[row + (i >> 2u)][i & 3u]; }
fn lightRow(l: u32, row: u32) -> vec4f { return world[u.lights + 5u * l + row]; }
fn lightKind(l: u32) -> u32 { return u32(lightRow(l, 0u).x); }

fn skyTexel(x: u32, y: u32) -> vec3f { return world[u.skyImage + 3u + y * u.skyWidth + x].xyz; }
fn skyRadiance(d: vec3f) -> vec3f {
	let e = vec3f(dot(d, world[u.skyImage].xyz), dot(d, world[u.skyImage + 1u].xyz), dot(d, world[u.skyImage + 2u].xyz));
	var azimuth = atan2(e.x, e.z);
	if (azimuth < 0.) { azimuth += 2. * PI; }
	// The angle from the horizon, by the arc whose sine or cosine is the smaller.
	let elevation = atan2(e.y, length(e.xz)) / (PI / 2.);
	let h = f32(u.skyHeight);
	let s = azimuth / (2. * PI) * f32(u.skyWidth) - 0.5;
	var v = (sign(elevation) * sqrt(abs(elevation)) + 1.) / 2. * h - 0.5;
	v = select(min(h / 2. - 1., v), max(h / 2., v), elevation >= 0.);
	v = clamp(v, 0., h - 1.);
	let x0 = floor(s);
	let y0 = floor(v);
	let xa = u32((i32(x0) + i32(u.skyWidth)) % i32(u.skyWidth));
	let xb = (xa + 1u) % u.skyWidth;
	let ya = u32(y0);
	let yb = min(u.skyHeight - 1u, ya + 1u);
	return mix(
		mix(skyTexel(xa, ya), skyTexel(xb, ya), s - x0),
		mix(skyTexel(xa, yb), skyTexel(xb, yb), s - x0), v - y0);
}
fn skyCell(i: u32) -> vec2f { let r = world[u.skyTable + (i >> 1u)]; return select(r.xy, r.zw, (i & 1u) == 1u); }
fn skyPdf(share: f32, density: f32) -> f32 { return share * density + (1. - share) / (4. * PI); }
fn skyPdfOf(l: u32, d: vec3f) -> f32 {
	let theta = atan2(length(d.xz), d.y);
	var phi = atan2(d.z, d.x);
	if (phi < 0.) { phi += 2. * PI; }
	let j = min(31u, u32(theta / PI * 32.));
	let i = min(63u, u32(phi / (2. * PI) * 64.));
	return skyPdf(lightRow(l, 0u).z, skyCell(j * 64u + i).y);
}

struct LightSample {
	direction: vec3f, distance: f32,
	value: vec3f, pdf: f32,
	/** Set for a point: it has no density, only the chance it was chosen with. */
	selection: f32,
	delta: bool, shadow: bool, sky: bool, valid: bool,
}
fn pointFalloff(l: u32, d: f32, to: vec3f) -> f32 {
	let r1 = lightRow(l, 1u);
	let range = lightRow(l, 2u).w;
	var v = 1. / max(select(pow(d, r1.w), d * d, r1.w == 2.), 0.01);
	if (range > 0.) {
		let q = d / range;
		let left = clamp(1. - q * q * q * q, 0., 1.);
		v *= left * left;
	}
	let r4 = lightRow(l, 4u);
	if (r4.y != 0.) {
		let r3 = lightRow(l, 3u);
		let c = -dot(to, r3.xyz);
		v *= select(select(0., 1., c >= r3.w), smoothstep(r3.w, max(r4.x, r3.w + 1e-6), c), r4.x > r3.w);
	}
	return v;
}
/** What a near light would send here, unblocked and face on. */
fn nearWeight(l: u32, x: vec3f) -> f32 {
	let v = lightRow(l, 1u).xyz - x;
	let d2 = dot(v, v);
	if (lightKind(l) == L_RECT) {
		let area = 4. * length(lightRow(l, 3u).xyz) * length(lightRow(l, 4u).xyz);
		return luminance(lightRow(l, 2u).xyz) * area / (d2 + area);
	}
	if (!(d2 > 0.)) { return 0.; }
	let d = sqrt(d2);
	return luminance(lightRow(l, 2u).xyz) * pointFalloff(l, d, v / d);
}
fn nearTotal(x: vec3f) -> f32 {
	var sum = 0.;
	for (var l = u.far; l < u.far + u.near; l++) { sum += nearWeight(l, x); }
	return sum;
}
fn nearChance(l: u32, x: vec3f) -> f32 {
	let total = nearTotal(x);
	return select(1. / f32(u.near), nearWeight(l, x) / total, total > 0.);
}
fn noLight() -> LightSample { return LightSample(vec3f(0.), 0., vec3f(0.), 0., 0., false, false, false, false); }
fn coneOf(axis: vec3f, solidAngle: f32, u1: f32, u2: f32) -> vec3f {
	let k = u1 * solidAngle / (2. * PI);
	let s = sqrt(max(0., k * (2. - k)));
	let f = frameOf(axis);
	return normalize(s * cos(2. * PI * u2) * f.t + s * sin(2. * PI * u2) * f.b + (1. - k) * axis);
}
fn sampleFar(x: vec3f, u0: f32, u1: f32, u2: f32) -> LightSample {
	var before = 0.;
	var l = 0u;
	var p = 0.;
	var within = 0.99999994;
	for (var i = 0u; i < u.far; i++) {
		let q = lightRow(i, 0u).y;
		if (!(q > 0.)) { continue; }
		l = i;
		p = q;
		if (u0 < before + q) { within = min(0.99999994, (u0 - before) / q); break; }
		before += q;
	}
	if (!(p > 0.)) { return noLight(); }
	if (lightKind(l) == L_DISTANT) {
		let d = coneOf(lightRow(l, 1u).xyz, DISC, u1, u2);
		return LightSample(d, FAR, lightRow(l, 2u).xyz, p / DISC, p, false, true, false, true);
	}
	let share = lightRow(l, 0u).z;
	var d: vec3f;
	var pdf: f32;
	if (u1 >= share) {
		let z = 1. - 2. * u2;
		let s = sqrt(max(0., 1. - z * z));
		d = vec3f(s * cos(2. * PI * within), z, s * sin(2. * PI * within));
		pdf = skyPdfOf(l, d);
	} else {
		let v = u1 / share;
		var lo = 0u;
		var hi = 2047u;
		while (lo < hi) {
			let mid = (lo + hi) >> 1u;
			if (skyCell(mid).x <= v) { lo = mid + 1u; } else { hi = mid; }
		}
		let j = f32(lo / 64u);
		let c0 = cos(j * PI / 32.);
		let c1 = cos((j + 1.) * PI / 32.);
		let z = c0 + u2 * (c1 - c0);
		let s = sqrt(max(0., 1. - z * z));
		let phi = (f32(lo % 64u) + within) * 2. * PI / 64.;
		d = vec3f(s * cos(phi), z, s * sin(phi));
		pdf = skyPdf(share, skyCell(lo).y);
	}
	return LightSample(d, FAR, skyRadiance(d), pdf * p, p, false, true, true, true);
}
fn sampleNear(x: vec3f, u0: f32, u1: f32, u2: f32) -> LightSample {
	let total = nearTotal(x);
	var before = 0.;
	var l = u.far;
	var p = 0.;
	for (var i = u.far; i < u.far + u.near; i++) {
		let q = select(1. / f32(u.near), nearWeight(i, x) / total, total > 0.);
		if (!(q > 0.)) { continue; }
		l = i;
		p = q;
		if (u0 < before + q) { break; }
		before += q;
	}
	if (!(p > 0.)) { return noLight(); }
	let casts = lightRow(l, 0u).z != 0.;
	if (lightKind(l) == L_POINT) {
		let v = lightRow(l, 1u).xyz - x;
		let d = length(v);
		if (!(d > 0.)) { return noLight(); }
		return LightSample(v / d, d, lightRow(l, 2u).xyz * pointFalloff(l, d, v / d), p, p, true, casts, false, true);
	}
	let a = lightRow(l, 3u).xyz;
	let b = lightRow(l, 4u).xyz;
	let v = lightRow(l, 1u).xyz + (2. * u1 - 1.) * a + (2. * u2 - 1.) * b - x;
	let d = length(v);
	let c = -dot(normalize(cross(a, b)), v / d);
	if (!(d > 0.) || !(c > 0.)) { return noLight(); }
	return LightSample(v / d, d, lightRow(l, 2u).xyz, p * d * d / (4. * length(a) * length(b) * c), p, false, casts, false, true);
}
struct Escape { sky: vec3f, skyPdf: f32, disc: vec3f, discPdf: f32 }
fn escape(d: vec3f) -> Escape {
	var e = Escape(vec3f(0.), 0., vec3f(0.), 0.);
	for (var l = 0u; l < u.far; l++) {
		if (lightKind(l) == L_SKY) {
			e.sky += skyRadiance(d);
			e.skyPdf += skyPdfOf(l, d) * lightRow(l, 0u).y;
		} else {
			// 1 − cos by the chord, which keeps the digits of so small a disc.
			let chord = d - lightRow(l, 1u).xyz;
			if (dot(chord, chord) <= DISC / PI) {
				e.disc += lightRow(l, 2u).xyz;
				e.discPdf += lightRow(l, 0u).y / DISC;
			}
		}
	}
	return e;
}
struct RectHit { distance: f32, value: vec3f, pdf: f32 }
fn meetLight(o: vec3f, d: vec3f, far: f32, from_: vec3f) -> RectHit {
	var best = RectHit(FAR, vec3f(0.), 0.);
	for (var l = u.far; l < u.far + u.near; l++) {
		if (lightKind(l) != L_RECT) { continue; }
		let a = lightRow(l, 3u).xyz;
		let b = lightRow(l, 4u).xyz;
		let n = normalize(cross(a, b));
		let c = -dot(n, d);
		if (!(c > 0.)) { continue; }
		let t = dot(n, lightRow(l, 1u).xyz - o) / -c;
		if (!(t > 0.) || !(t < far) || t >= best.distance) { continue; }
		let p = o + t * d - lightRow(l, 1u).xyz;
		if (abs(dot(p, a)) > dot(a, a) || abs(dot(p, b)) > dot(b, b)) { continue; }
		let way = o + t * d - from_;
		best = RectHit(t, lightRow(l, 2u).xyz, dot(way, way) / (4. * length(a) * length(b) * c) * nearChance(l, from_));
	}
	return best;
}

/** Square of the way from a point to a triangle. */
fn awayFrom(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> f32 {
	let n = cross(b - a, c - a);
	let pa = p - a; let pb = p - b; let pc = p - c;
	let inside = dot(cross(b - a, pa), n) >= 0. && dot(cross(c - b, pb), n) >= 0. && dot(cross(a - c, pc), n) >= 0.;
	if (inside) { let h = dot(pa, n); return h * h / dot(n, n); }
	let ea = pa - (b - a) * clamp(dot(pa, b - a) / dot(b - a, b - a), 0., 1.);
	let eb = pb - (c - b) * clamp(dot(pb, c - b) / dot(c - b, c - b), 0., 1.);
	let ec = pc - (a - c) * clamp(dot(pc, a - c) / dot(a - c, a - c), 0., 1.);
	return min(dot(ea, ea), min(dot(eb, eb), dot(ec, ec)));
}
/** The patch of the stored light that a ray has met, or \`NONE\`. */
fn patchAt(h: Hit, x: vec3f) -> u32 {
	if (!h.receives) { return NONE; }
	let row = geometry[entryAt(h.entry) + 7u];
	let exact = (entryInfo(h.entry).w & (F_SPHERE | F_CYLINDER)) != 0u;
	let i = 2u * (row.z + select(h.slot - row.x, h.slot, exact)) + select(1u, 0u, h.front);
	var ref_ = patches[i >> 2u][i & 3u];
	if (ref_ == NONE) { return NONE; }
	if ((ref_ >> 30u) == 1u) {
		let at = ref_ & 0x3fffffffu;
		let r0 = patches[at]; let r1 = patches[at + 1u]; let r2 = patches[at + 2u];
		let d = x - bitcast<vec3f>(r0.xyz);
		let ix = clamp(i32(floor(dot(d, bitcast<vec3f>(r1.xyz)))), 0, i32(r1.w) - 1);
		let iy = clamp(i32(floor(dot(d, bitcast<vec3f>(r2.xyz)))), 0, i32(r2.w) - 1);
		var least = 0x7fffffff;
		for (var c = 0u; c < r0.w; c++) {
			let cell = patches[at + 3u + c];
			let e = abs(i32(cell.x) - ix) + abs(i32(cell.y) - iy);
			if (e < least) { least = e; ref_ = cell.z; if (e == 0) { break; } }
		}
		if (ref_ == NONE) { return NONE; }
	}
	if ((ref_ >> 30u) == 2u) {
		let at = ref_ & 0x3fffffffu;
		ref_ = NONE;
		// Farther than this from every part, the point lies on what the cut has buried.
		var least = 1e-6;
		for (var t = 0u; t < patches[at].x; t++) {
			let a = patches[at + 1u + 3u * t];
			let e = awayFrom(x, bitcast<vec3f>(a.xyz), bitcast<vec3f>(patches[at + 2u + 3u * t].xyz), bitcast<vec3f>(patches[at + 3u + 3u * t].xyz));
			if (e < least) { least = e; ref_ = a.w; }
		}
	}
	return ref_;
}
`;
