/** What proves that triangles in one plane cover a convex outline. */
import type { Vec3 } from '../atmosphere/types';

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];

/** How far a vertex may be from the plane, or from an edge, of a face that it belongs to. */
export const FLAT_M = 1e-6;

/**
 * Whether triangles in one plane leave no opening inside a convex outline. Seen from one side, every
 * edge that two of them do not share has to lie on the outline: then the same number of triangles is
 * over each point inside. Areas cannot tell, for an overlap makes up for a hole. An edge that ends
 * in the middle of another counts as open, so such a face is not certified and its light is sampled.
 */
export function tilesFill(
	tiles: readonly (readonly [Vec3, Vec3, Vec3])[],
	normal: Vec3,
	edges: readonly { readonly normal: Vec3; readonly d: number }[],
): boolean {
	const open = new Map<string, { readonly ends: readonly [Vec3, Vec3]; more: number }>();
	for (const [a, b, c] of tiles) {
		const turned = dot(cross3(sub3(b, a), sub3(c, a)), normal) >= 0 ? [a, b, c] : [a, c, b];
		for (let i = 0; i < 3; i++) {
			const ends = [turned[i]!, turned[(i + 1) % 3]!] as const;
			const [from, to] = ends.map((p) => p.join());
			const forth = from! < to!;
			const key = forth ? `${from}|${to}` : `${to}|${from}`;
			const edge = open.get(key) ?? { ends, more: 0 };
			edge.more += forth ? 1 : -1;
			open.set(key, edge);
		}
	}
	return (
		tiles.length > 0 &&
		[...open.values()].every(
			({ ends, more }) =>
				more === 0 ||
				edges.some((edge) => ends.every((p) => Math.abs(dot(edge.normal, p) + edge.d) <= FLAT_M)),
		)
	);
}
