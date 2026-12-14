/**
 * The merged LF quadrature the display gathers along.
 *
 * The display bank reads LF's cube directions; `stride` 2 merges 2×2 blocks per
 * cube face, `stride` 1 is the full quadrature. The cache is per stride because
 * every receiver in one solve integrates the same set.
 */
import type { Vec3 } from '../atmosphere/types';
import { directions, FACE_SIZE, unit } from '../skylight/sampling';

export type DirectionSet = {
	direction: Vec3[];
	omega: Float64Array;
	members: number[][];
};

const sets = new Map<number, DirectionSet>();

/** LF's directions, optionally merged into stride × stride blocks per cube face. */
export function directionSet(stride: number): DirectionSet {
	let set = sets.get(stride);
	if (set) return set;
	const direction: Vec3[] = [];
	const omega: number[] = [];
	const members: number[][] = [];
	for (let face = 0; face < 6; face++)
		for (let row = 0; row < FACE_SIZE; row += stride)
			for (let column = 0; column < FACE_SIZE; column += stride) {
				const block: number[] = [];
				for (let r = row; r < row + stride; r++)
					for (let c = column; c < column + stride; c++)
						block.push(face * FACE_SIZE ** 2 + r * FACE_SIZE + c);
				const sum = [0, 0, 0];
				let w = 0;
				for (const j of block) {
					const d = directions[j]!;
					for (let k = 0; k < 3; k++) sum[k] += d.direction[k]! * d.omega;
					w += d.omega;
				}
				direction.push(
					stride === 1 ? directions[block[0]!]!.direction : unit(sum as unknown as Vec3),
				);
				omega.push(w);
				members.push(block);
			}
	set = { direction, omega: Float64Array.from(omega), members };
	sets.set(stride, set);
	return set;
}
