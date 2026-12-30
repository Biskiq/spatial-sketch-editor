/** The draws of a gather: one stream to an item, taken in order. A host shader gives `unit`. */
export const GATHER_STREAM_WGSL = /* wgsl */ `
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
`;

/**
 * Where the direct gather puts its samples on a cell, as `gatherCell` of `receiver-gather.ts` does:
 * the triangle by its share of the area, and the place within it by draws of their own. One word
 * must never name both unless what is left of it is stretched over the triangle that it chose.
 * A host shader gives `Start`, `ANON`, `next` and the `launch` rows of the cells' triangles.
 */
export const gatherPointsWgsl = (rows: number): string => /* wgsl */ `
fn pointOn(header: vec4f, count: u32, u0: f32, u1: f32, u2: f32) -> Start {
	let first = bitcast<u32>(header.w);
	let wanted = u0 * launch[first + ${rows}u * (count - 1u)].w;
	var i = 0u;
	while (i + 1u < count && wanted >= launch[first + ${rows}u * i].w) { i++; }
	let row = first + ${rows}u * i;
	let r = sqrt(u1);
	let at = (1. - r) * launch[row].xyz + r * (1. - u2) * launch[row + 1u].xyz + r * u2 * launch[row + 2u].xyz;
	return Start(at, header.xyz, ANON, 0u);
}

/** Whether the triangles of a cell are all of one size: each of them gets as many points as the next. */
fn triAlike(first: u32, triCount: u32) -> bool {
	let totalA = launch[first + ${rows}u * (triCount - 1u)].w;
	var before = 0.;
	for (var t = 0u; t < triCount; t++) {
		let sum = launch[first + ${rows}u * t].w;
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
			let row = first + ${rows}u * ti;
			let at = w * launch[row].xyz + u * launch[row + 1u].xyz + v * launch[row + 2u].xyz;
			return Start(at, header.xyz, ANON, 0u);
		}
	}
	return pointOn(header, triCount, (f32(k) + next()) / f32(samples_), spreadXY.x, spreadXY.y);
}
`;
