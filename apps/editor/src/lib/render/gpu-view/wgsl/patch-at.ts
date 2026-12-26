/** WS8 · which patch of the diffuse solve lies where a ray has met a surface (`closure-pack.ts`). */
export const PATCH_AT_WGSL = /* wgsl */ `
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
