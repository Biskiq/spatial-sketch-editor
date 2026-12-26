/**
 * WS8 · what a ray meets, on the GPU. The rules are V1's (`optics/query.ts`): which side of a
 * surface counts, which of two coincident surfaces wins, and what lets light through.
 */
export const INTERSECT_WGSL = /* wgsl */ `
const PI = 3.141592653589793;
const FAR = 1e30;
const LEAF = 0x80000000u;
const NONE = 0xffffffffu;
const F_BOTH = 4u; const F_SHEET = 8u; const F_DIELECTRIC = 16u; const F_UNSUPPORTED = 32u;
const F_SPHERE = 64u; const F_CYLINDER = 128u;

struct Hit {
	t: f32,
	entry: u32,
	/** Triangle slot, or the smooth part of an exact surface. */
	slot: u32,
	front: bool,
	receives: bool,
	bary: vec2f,
}
/** Where a ray starts: a surface point and what it lies on. */
struct Start { position: vec3f, normal: vec3f, entry: u32, slot: u32 }

fn geoF(i: u32) -> vec4f { return bitcast<vec4f>(geometry[i]); }
fn entryAt(e: u32) -> u32 { return u.entries + 9u * e; }
fn entryInfo(e: u32) -> vec4u { return geometry[entryAt(e) + 6u]; }

/** Rounding of a position, with room to spare. */
fn positionError(p: vec3f) -> f32 {
	let a = abs(p);
	return 4e-7 * max(1., max(a.x, max(a.y, a.z)));
}
fn lifted(s: Start, d: vec3f) -> vec3f {
	if (s.entry == NONE) { return s.position; }
	let off = 2. * positionError(s.position);
	return s.position + s.normal * select(off, -off, dot(s.normal, d) < 0.);
}
fn coincidence(t: f32) -> f32 { return 4e-6 * max(1., t); }

fn safeInverse(d: vec3f) -> vec3f {
	return 1. / select(d, vec3f(1e-30), abs(d) < vec3f(1e-30));
}
fn boxEntry(lo: vec3f, hi: vec3f, o: vec3f, inv: vec3f, most: f32) -> f32 {
	let a = (lo - o) * inv;
	let b = (hi - o) * inv;
	let n = min(a, b);
	let f = max(a, b);
	let near = max(max(n.x, n.y), max(n.z, 0.));
	let far = min(min(f.x, f.y), min(f.z, most)) * 1.0000004;
	return select(FAR, near, near <= far);
}

struct Shear { k: vec3u, s: vec3f }
fn shearOf(d: vec3f) -> Shear {
	let a = abs(d);
	var kz = 2u;
	if (a.x >= a.y && a.x >= a.z) { kz = 0u; } else if (a.y >= a.z) { kz = 1u; }
	var kx = (kz + 1u) % 3u;
	var ky = (kz + 2u) % 3u;
	if (d[kz] < 0.) { let swap = kx; kx = ky; ky = swap; }
	return Shear(vec3u(kx, ky, kz), vec3f(d[kx] / d[kz], d[ky] / d[kz], 1. / d[kz]));
}
struct TriangleHit { t: f32, b: vec2f, det: f32 }
/** Woop, Benthin and Wald 2013: two triangles that share an edge leave no gap. */
fn meetTriangle(slot: u32, o: vec3f, sh: Shear) -> TriangleHit {
	let at = u.triangles + 3u * slot;
	let a = geoF(at).xyz - o;
	let b = geoF(at + 1u).xyz - o;
	let c = geoF(at + 2u).xyz - o;
	let k = sh.k;
	let az = a[k.z]; let bz = b[k.z]; let cz = c[k.z];
	let pa = vec2f(a[k.x], a[k.y]) - sh.s.xy * az;
	let pb = vec2f(b[k.x], b[k.y]) - sh.s.xy * bz;
	let pc = vec2f(c[k.x], c[k.y]) - sh.s.xy * cz;
	let e = vec3f(pc.x * pb.y - pc.y * pb.x, pa.x * pc.y - pa.y * pc.x, pb.x * pa.y - pb.y * pa.x);
	if (any(e < vec3f(0.)) && any(e > vec3f(0.))) { return TriangleHit(-1., vec2f(0.), 0.); }
	let det = e.x + e.y + e.z;
	if (det == 0.) { return TriangleHit(-1., vec2f(0.), 0.); }
	let t = sh.s.z * (e.x * az + e.y * bz + e.z * cz) / det;
	return TriangleHit(t, e.yz / det, det);
}

/** Both ways through an exact solid; the parts are 0 side, 1 top, 2 bottom. */
struct Span { near: f32, far: f32, nearPart: u32, farPart: u32 }
fn meetSolid(e: u32, flags: u32, o: vec3f, d: vec3f) -> Span {
	let at = entryAt(e);
	let c = geoF(at + 3u);
	let v = c.xyz - o;
	let r = c.w;
	let miss = Span(FAR, -FAR, 0u, 0u);
	if ((flags & F_SPHERE) != 0u) {
		let along = dot(v, d);
		let off = v - along * d;
		let away = length(off);
		let h2 = (r - away) * (r + away);
		if (!(h2 > 0.)) { return miss; }
		let h = sqrt(h2);
		if (!(h > 2e-6 * max(1., abs(along)))) { return miss; }
		return Span(along - h, along + h, 0u, 0u);
	}
	let ax = geoF(at + 4u);
	let height = dot(v, ax.xyz);
	let climb = dot(d, ax.xyz);
	var s = Span(-FAR, FAR, select(1u, 2u, climb > 0.), select(2u, 1u, climb > 0.));
	if (abs(climb) > 1e-7) {
		let reach = ax.w / abs(climb);
		s.near = height / climb - reach;
		s.far = height / climb + reach;
	} else if (!(abs(height) < ax.w)) { return miss; }
	let across3 = d - climb * ax.xyz;
	let out3 = v - height * ax.xyz;
	let across = dot(across3, across3);
	if (across > 1e-12) {
		let along = dot(out3, across3) / across;
		let away = length(out3 - along * across3);
		let q = (r - away) * (r + away) / across;
		if (!(q > 0.)) { return miss; }
		let chord = sqrt(q);
		if (along - chord > s.near) { s.near = along - chord; s.nearPart = 0u; }
		if (along + chord < s.far) { s.far = along + chord; s.farPart = 0u; }
	} else if (!(dot(out3, out3) < r * r)) { return miss; }
	if (!(s.far - s.near > 4e-6 * max(1., max(abs(s.near), abs(s.far))))) { return miss; }
	return s;
}

/** Face of the source mesh in a triangle slot; the tree has slots in an order of its own. */
fn sourceFace(slot: u32) -> u32 { return geometry[u.triangles + 3u * slot].w; }
/** V1's order among surfaces in one place: opaque first, then by occurrence, group and face. */
fn goesFirst(e: u32, slot: u32, than: Hit) -> bool {
	let a = entryInfo(e);
	let b = entryInfo(than.entry);
	let solidA = (a.w & (F_SHEET | F_DIELECTRIC)) == 0u;
	let solidB = (b.w & (F_SHEET | F_DIELECTRIC)) == 0u;
	if (solidA != solidB) { return solidA; }
	if (a.z != b.z) { return a.z < b.z; }
	if (e != than.entry) { return e < than.entry; }
	if ((a.w & (F_SPHERE | F_CYLINDER)) != 0u) { return slot < than.slot; }
	return sourceFace(slot) < sourceFace(than.slot);
}
fn receivesOn(flags: u32, front: bool) -> bool {
	let side = flags & 3u;
	return select(side != 0u, side != 1u, front);
}

var<private> stack: array<u32, 40>;
/** Rays that needed a deeper stack than there is: their answer is not to be used. */
var<private> overflowed: bool;

/** Daylight is gathered as photons travel: the back of a one-sided surface stops it as well. */
var<private> backsBlock: bool;

/** The nearest surface along a ray. \`t\` is \`FAR\` when there is none. */
fn nearestHit(start: Start, d: vec3f) -> Hit {
	let origin = lifted(start, d);
	let worldInverse = safeInverse(d);
	var best = Hit(FAR, NONE, 0u, false, false, vec2f(0.));
	var o = origin;
	var inv = worldInverse;
	var sh: Shear;
	var info = vec4u(0u);
	var entry = NONE;
	var scale = 1.;
	var depth = 0u;
	var base = 0u;
	var ref_ = 0u;
	loop {
		let most = (best.t + coincidence(best.t)) * scale;
		if ((ref_ & LEAF) == 0u) {
			let at = 4u * ref_;
			let a0 = geometry[at]; let a1 = geometry[at + 1u];
			let b0 = geometry[at + 2u]; let b1 = geometry[at + 3u];
			let ta = boxEntry(bitcast<vec3f>(a0.xyz), bitcast<vec3f>(a1.xyz), o, inv, most);
			let tb = boxEntry(bitcast<vec3f>(b0.xyz), bitcast<vec3f>(b1.xyz), o, inv, most);
			if (ta < FAR || tb < FAR) {
				if (ta < FAR && tb < FAR) {
					if (depth >= 40u) { overflowed = true; return best; }
					let first = ta <= tb;
					stack[depth] = select(a0.w, b0.w, first);
					depth += 1u;
					ref_ = select(b0.w, a0.w, first);
				} else { ref_ = select(b0.w, a0.w, ta < FAR); }
				continue;
			}
		} else if (entry == NONE) {
			let e = ref_ & 0x7fffffffu;
			info = entryInfo(e);
			if (backsBlock && (info.w & (F_DIELECTRIC | F_UNSUPPORTED)) == (F_DIELECTRIC | F_UNSUPPORTED)) {
				// A refused solid is not there for photons either.
			} else if ((info.w & (F_SPHERE | F_CYLINDER)) != 0u) {
				let s = meetSolid(e, info.w, origin, d);
				for (var root = 0u; root < 2u; root++) {
					let front = root == 0u;
					let t = select(s.far, s.near, front);
					let receives = receivesOn(info.w, front);
					// A convex solid is met again only from the inside, and only at its far side.
					if (e == start.entry && (front || dot(d, start.normal) > 0.)) { continue; }
					if (!(t >= 0. && t < FAR) || (!receives && !backsBlock && (info.w & F_BOTH) == 0u)) { continue; }
					let part = select(s.farPart, s.nearPart, front);
					let same = abs(t - best.t) <= coincidence(t);
					if (select(t < best.t, goesFirst(e, part, best), same && best.entry != NONE)) {
						best = Hit(t, e, part, front, receives, vec2f(0.));
					}
				}
			} else {
				let at = entryAt(e);
				let r0 = geoF(at); let r1 = geoF(at + 1u); let r2 = geoF(at + 2u);
				let local = vec3f(dot(r0.xyz, d), dot(r1.xyz, d), dot(r2.xyz, d));
				scale = length(local);
				o = vec3f(dot(r0.xyz, origin) + r0.w, dot(r1.xyz, origin) + r1.w, dot(r2.xyz, origin) + r2.w);
				let ld = local / scale;
				inv = safeInverse(ld);
				sh = shearOf(ld);
				entry = e;
				base = depth;
				ref_ = info.x;
				continue;
			}
		} else {
			let first = ref_ & 0xffffffu;
			let count = (ref_ >> 24u) & 0x7fu;
			for (var slot = first; slot < first + count; slot++) {
				if (entry == start.entry && slot == start.slot) { continue; }
				let m = meetTriangle(slot, o, sh);
				if (!(m.t >= 0.) || m.det == 0.) { continue; }
				let t = m.t / scale;
				let front = m.det > 0.;
				let receives = receivesOn(info.w, front);
				if (!receives && !backsBlock && (info.w & F_BOTH) == 0u) { continue; }
				let same = best.entry != NONE && abs(t - best.t) <= coincidence(t);
				if (select(t < best.t, goesFirst(entry, slot, best), same)) {
					best = Hit(t, entry, slot, front, receives, m.b);
				}
			}
		}
		if (entry != NONE && depth == base) {
			entry = NONE;
			o = origin;
			inv = worldInverse;
			scale = 1.;
		}
		if (depth == 0u) { break; }
		depth -= 1u;
		ref_ = stack[depth];
	}
	return best;
}

struct SurfacePoint { position: vec3f, normal: vec3f, shading: vec3f }
/** The point a ray has met, on the surface itself rather than along the ray. */
fn surfacePoint(h: Hit, start: Start, d: vec3f) -> SurfacePoint {
	let info = entryInfo(h.entry);
	let at = entryAt(h.entry);
	var p: SurfacePoint;
	if ((info.w & (F_SPHERE | F_CYLINDER)) != 0u) {
		let c = geoF(at + 3u);
		let along = lifted(start, d) + h.t * d;
		var from_ = c.xyz;
		if ((info.w & F_CYLINDER) != 0u) {
			let ax = geoF(at + 4u);
			let height = dot(along - c.xyz, ax.xyz);
			if (h.slot != 0u) {
				let sign_ = select(-1., 1., h.slot == 1u);
				p.position = along + (sign_ * ax.w - height) * ax.xyz;
				p.normal = sign_ * ax.xyz;
				p.shading = select(-p.normal, p.normal, h.front);
				return p;
			}
			from_ = c.xyz + height * ax.xyz;
		}
		p.normal = normalize(along - from_);
		p.position = from_ + c.w * p.normal;
		p.shading = select(-p.normal, p.normal, h.front);
		return p;
	}
	let v = u.triangles + 3u * h.slot;
	let a = geoF(v).xyz; let b = geoF(v + 1u).xyz; let c = geoF(v + 2u).xyz;
	let local = a + h.bary.x * (b - a) + h.bary.y * (c - a);
	let w0 = geoF(at + 3u); let w1 = geoF(at + 4u); let w2 = geoF(at + 5u);
	p.position = vec3f(dot(w0.xyz, local) + w0.w, dot(w1.xyz, local) + w1.w, dot(w2.xyz, local) + w2.w);
	// Normals go by the transpose of the way back.
	let r0 = geoF(at).xyz; let r1 = geoF(at + 1u).xyz; let r2 = geoF(at + 2u).xyz;
	let n = cross(b - a, c - a);
	p.normal = normalize(n.x * r0 + n.y * r1 + n.z * r2);
	p.shading = p.normal;
	let smooth_ = geometry[at + 7u].y;
	if (smooth_ != NONE) {
		let s = u.normals + 3u * (smooth_ + h.slot - geometry[at + 7u].x);
		let m = geoF(s).xyz * (1. - h.bary.x - h.bary.y) + geoF(s + 1u).xyz * h.bary.x + geoF(s + 2u).xyz * h.bary.y;
		let shading = m.x * r0 + m.y * r1 + m.z * r2;
		if (dot(shading, shading) > 0.) { p.shading = normalize(shading); }
		if (dot(p.shading, p.normal) < 0.) { p.shading = -p.shading; }
	}
	if (!h.front) { p.shading = -p.shading; }
	return p;
}

/** What light meets on a straight way: how much passes the sheets, and what else it finds. */
struct Passage { open: bool, dielectric: bool, roughSheet: bool, uncertain: bool, transmission: vec3f }
fn passage(start: Start, d: vec3f, most: f32) -> Passage {
	let origin = lifted(start, d);
	let worldInverse = safeInverse(d);
	var out = Passage(true, false, false, false, vec3f(1.));
	var o = origin;
	var inv = worldInverse;
	var sh: Shear;
	var info = vec4u(0u);
	var entry = NONE;
	var scale = 1.;
	var depth = 0u;
	var base = 0u;
	var ref_ = 0u;
	var lastSheet = NONE;
	loop {
		if ((ref_ & LEAF) == 0u) {
			let at = 4u * ref_;
			let a0 = geometry[at]; let a1 = geometry[at + 1u];
			let b0 = geometry[at + 2u]; let b1 = geometry[at + 3u];
			let ta = boxEntry(bitcast<vec3f>(a0.xyz), bitcast<vec3f>(a1.xyz), o, inv, most * scale);
			let tb = boxEntry(bitcast<vec3f>(b0.xyz), bitcast<vec3f>(b1.xyz), o, inv, most * scale);
			if (ta < FAR || tb < FAR) {
				if (ta < FAR && tb < FAR) {
					if (depth >= 40u) { overflowed = true; return out; }
					let first = ta <= tb;
					stack[depth] = select(a0.w, b0.w, first);
					depth += 1u;
					ref_ = select(b0.w, a0.w, first);
				} else { ref_ = select(b0.w, a0.w, ta < FAR); }
				continue;
			}
		} else if (entry == NONE) {
			let e = ref_ & 0x7fffffffu;
			info = entryInfo(e);
			if ((info.w & (F_SPHERE | F_CYLINDER)) != 0u) {
				let s = meetSolid(e, info.w, origin, d);
				let own = e == start.entry;
				let near = !own && s.near >= 0. && s.near < most;
				let far = !(own && dot(d, start.normal) > 0.) && s.far >= 0. && s.far < most;
				if (near || far) {
					if ((info.w & F_UNSUPPORTED) != 0u) { out.uncertain = true; }
					else if ((info.w & F_DIELECTRIC) != 0u) { out.dielectric = true; }
					else { out.open = false; return out; }
				}
			} else {
				let at = entryAt(e);
				let r0 = geoF(at); let r1 = geoF(at + 1u); let r2 = geoF(at + 2u);
				let local = vec3f(dot(r0.xyz, d), dot(r1.xyz, d), dot(r2.xyz, d));
				scale = length(local);
				o = vec3f(dot(r0.xyz, origin) + r0.w, dot(r1.xyz, origin) + r1.w, dot(r2.xyz, origin) + r2.w);
				let ld = local / scale;
				inv = safeInverse(ld);
				sh = shearOf(ld);
				entry = e;
				base = depth;
				ref_ = info.x;
				continue;
			}
		} else {
			let first = ref_ & 0xffffffu;
			let count = (ref_ >> 24u) & 0x7fu;
			for (var slot = first; slot < first + count; slot++) {
				if (entry == start.entry && slot == start.slot) { continue; }
				let m = meetTriangle(slot, o, sh);
				if (!(m.t >= 0.) || m.det == 0. || !(m.t < most * scale)) { continue; }
				if ((info.w & F_UNSUPPORTED) != 0u) { out.uncertain = true; }
				else if ((info.w & F_DIELECTRIC) != 0u) { out.dielectric = true; }
				else if ((info.w & F_SHEET) != 0u) {
					// The seam of a sheet's triangles is one crossing.
					if (lastSheet == entry) { continue; }
					lastSheet = entry;
					let v = u.triangles + 3u * slot;
					let a = geoF(v).xyz;
					let at = entryAt(entry);
					let n = cross(geoF(v + 1u).xyz - a, geoF(v + 2u).xyz - a);
					let world = normalize(n.x * geoF(at).xyz + n.y * geoF(at + 1u).xyz + n.z * geoF(at + 2u).xyz);
					out.transmission *= sheetTransmission(info.y, min(1., abs(dot(world, d))));
					if (sheetRoughness(info.y) > 0.) { out.roughSheet = true; }
				} else { out.open = false; return out; }
			}
		}
		if (entry != NONE && depth == base) {
			entry = NONE;
			o = origin;
			inv = worldInverse;
			scale = 1.;
		}
		if (depth == 0u) { break; }
		depth -= 1u;
		ref_ = stack[depth];
	}
	return out;
}
`;
