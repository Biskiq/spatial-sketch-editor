/**
 * CP3 · where the direct gather puts its samples: points of a Sobol set, shuffled and scrambled as
 * Owen does, and the place on a cell that such a point names. A host shader gives `Start`, `ANON`
 * and the `launch` rows of the cells' triangles.
 */
import { GATHER_ROWS } from './gather-rows';

/** Direction numbers of the first four dimensions of a Sobol set, after Joe and Kuo. */
export const SOBOL_MATRIX: readonly number[] = (
	[
		[0, 0, []],
		[1, 0, [1]],
		[2, 1, [1, 3]],
		[3, 1, [1, 3, 1]],
	] as const
).flatMap(([degree, polynomial, first]) => {
	if (!degree) return Array.from({ length: 32 }, (_, i) => (1 << (31 - i)) >>> 0);
	const m = first.map(BigInt);
	for (let i = degree; i < 32; i++) {
		let v = m[i - degree]! ^ (m[i - degree]! << BigInt(degree));
		for (let k = 1; k < degree; k++)
			if ((polynomial >> (degree - 1 - k)) & 1) v ^= m[i - k]! << BigInt(k);
		m.push(v);
	}
	return m.map((v, i) => Number((v << BigInt(31 - i)) & 0xffffffffn) >>> 0);
});

export const gatherPointsWgsl = (): string => /* wgsl */ `
const SOBOL_MATRIX = array<u32, 128>(${SOBOL_MATRIX.map((v) => `${v}u`).join(', ')});
/** Component \`d\` of point \`index\` of the set that \`seed\` names: its index shuffled and its bits
 * scrambled as Owen does, so the first 2^m points of a set stay a net for every m. */
fn sobolWord(index: u32, seed: u32, d: u32) -> u32 {
	var i = scrambled(index, mixed(seed ^ 0x5bd1e995u));
	var x = 0u;
	for (var k = 0u; i != 0u; k++) {
		if ((i & 1u) != 0u) { x ^= SOBOL_MATRIX[32u * d + k]; }
		i >>= 1u;
	}
	return scrambled(x, mixed(seed ^ mixed(d + 0x51ed270bu)));
}

fn scrambled(v: u32, seed: u32) -> u32 {
	var x = reverseBits(v) + seed;
	x ^= x * 0x6c50b47cu;
	x ^= x * 0xb82f1e52u;
	x ^= x * 0xc7afe638u;
	x ^= x * 0x8d22f6e6u;
	return reverseBits(x);
}

fn mixed(v: u32) -> u32 {
	var x = (v ^ (v >> 16u)) * 0x7feb352du;
	x = (x ^ (x >> 15u)) * 0x846ca68bu;
	return x ^ (x >> 16u);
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

/**
 * The point of a cell that \`u0\` and \`u1\` name, evenly by area: the triangle by \`u0\`, and what is left
 * of \`u0\` within it for the place, so that even points stay even on triangles of unlike size.
 */
fn pointInside(header: vec4f, count: u32, u0: f32, u1: f32) -> Start {
	let first = bitcast<u32>(header.w);
	let wanted = u0 * launch[first + ${GATHER_ROWS.triangle}u * (count - 1u)].w;
	var i = 0u;
	var before = 0.;
	while (i + 1u < count && wanted >= launch[first + ${GATHER_ROWS.triangle}u * i].w) {
		before = launch[first + ${GATHER_ROWS.triangle}u * i].w;
		i++;
	}
	let here = launch[first + ${GATHER_ROWS.triangle}u * i].w - before;
	let within = clamp((wanted - before) / max(1e-30, here), 0., 0.99999994);
	return pointOn(header, count, u0, within, u1);
}
`;
