/**
 * G4 Stage 6b WS8 · one ray through the triangles of one tree.
 *
 * Nearly all triangles a ray is tested against are missed, and nearly all time went into the
 * objects and callbacks around those tests. Here the walk and the misses are plain arithmetic on
 * the tree's own arrays; only a triangle that may be met is handed to `visit`, which decides
 * exactly as before. Boxes are padded no less than in `boxEntry`.
 */
import type { Ray, Triangle } from 'three';
import { opticalTreeArrays, OPTICAL_TREE_NODE, type OpticalTree } from '../bvh-adapter';
import { slabInverse, slabMargin } from './bounds';
import type { QueryWork } from './types';

const {
	stride: STRIDE,
	second: SECOND,
	count: COUNT,
	leaf: LEAF,
	isLeaf: IS_LEAF,
} = OPTICAL_TREE_NODE;
/** Square of the sine to its plane under which a triangle is handed over, whatever it misses. */
const NEARLY_PARALLEL = 1e-24;
/** Rounding allowed to the distance of a triangle before it counts as out of reach. */
const BEYOND = 1e-9;

/** Nodes still to be walked and how far away they begin. Casts nest, each above the last. */
const nodes = new Uint32Array(4096);
const entries = new Float64Array(4096);
let depth = 0;

/**
 * `near` and `far()` are in units of the ray's direction. `visit` gets a pooled triangle and
 * returns true to stop. Returns true when stopped, or when `limit` triangles have been tested.
 */
export function castTriangles(
	tree: OpticalTree,
	ray: Ray,
	near: number,
	far: () => number,
	limit: number,
	work: QueryWork,
	triangle: Triangle,
	visit: (face: number) => boolean,
): boolean {
	const { roots, order, index, position, reach } = opticalTreeArrays(tree);
	const { x: ox, y: oy, z: oz } = ray.origin;
	const { x: dx, y: dy, z: dz } = ray.direction;
	const [ax, ay, az] = [Math.abs(dx), Math.abs(dy), Math.abs(dz)];
	/** The longest axis of the direction, and the other two in a turn that keeps triangles' winding. */
	const kz = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
	const along = kz === 0 ? dx : kz === 1 ? dy : dz;
	if (along === 0) return false;
	const kx = along >= 0 ? (kz + 1) % 3 : (kz + 2) % 3;
	const ky = along >= 0 ? (kz + 2) % 3 : (kz + 1) % 3;
	const sx = (kx === 0 ? dx : kx === 1 ? dy : dz) / along;
	const sy = (ky === 0 ? dx : ky === 1 ? dy : dz) / along;
	const sz = 1 / along;
	const o0 = kx === 0 ? ox : kx === 1 ? oy : oz;
	const o1 = ky === 0 ? ox : ky === 1 ? oy : oz;
	const o2 = kz === 0 ? ox : kz === 1 ? oy : oz;
	const [mx, my, mz] = [slabMargin(reach, ox), slabMargin(reach, oy), slabMargin(reach, oz)];
	const [ix, iy, iz] = [slabInverse(dx), slabInverse(dy), slabInverse(dz)];
	const [gx, gy, gz] = [ox + mx, oy + my, oz + mz];
	const [hx, hy, hz] = [mx - ox, my - oy, mz - oz];
	let bound = far();
	const base = depth;
	try {
		for (const root of roots) {
			const { box, words, halves } = root;
			let node = 0;
			for (;;) {
				if (halves[2 * node + LEAF] === IS_LEAF) {
					const first = words[node + SECOND]!;
					const end = first + halves[2 * node + COUNT]!;
					for (let slot = first; slot < end; slot++) {
						if (work.triangles >= limit) return true;
						work.triangles++;
						const face = order[slot]!;
						const ia = 3 * index[3 * face]!;
						const ib = 3 * index[3 * face + 1]!;
						const ic = 3 * index[3 * face + 2]!;
						// Woop, Benthin and Wald 2013, as `Ray.intersectTriangle` has it.
						const az2 = position[ia + kz]! - o2;
						const bz2 = position[ib + kz]! - o2;
						const cz2 = position[ic + kz]! - o2;
						const x0 = position[ia + kx]! - o0 - sx * az2;
						const y0 = position[ia + ky]! - o1 - sy * az2;
						const x1 = position[ib + kx]! - o0 - sx * bz2;
						const y1 = position[ib + ky]! - o1 - sy * bz2;
						const x2 = position[ic + kx]! - o0 - sx * cz2;
						const y2 = position[ic + ky]! - o1 - sy * cz2;
						const u = x2 * y1 - y2 * x1;
						const v = x0 * y2 - y0 * x2;
						const w = x1 * y0 - y1 * x0;
						const det = u + v + w;
						let missed = (u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0);
						if (!missed && det !== 0) {
							const t = (sz * (u * az2 + v * bz2 + w * cz2)) / det;
							const slack = BEYOND * (1 + Math.abs(t));
							missed = t < near - slack || t > bound + slack;
						}
						if (missed) {
							const e0 = x1 - x0;
							const f0 = y1 - y0;
							const g0 = bz2 - az2;
							const e1 = x2 - x0;
							const f1 = y2 - y0;
							const g1 = cz2 - az2;
							if (
								det * det >
								NEARLY_PARALLEL * (e0 * e0 + f0 * f0 + g0 * g0) * (e1 * e1 + f1 * f1 + g1 * g1)
							)
								continue;
						}
						triangle.a.set(position[ia]!, position[ia + 1]!, position[ia + 2]!);
						triangle.b.set(position[ib]!, position[ib + 1]!, position[ib + 2]!);
						triangle.c.set(position[ic]!, position[ic + 1]!, position[ic + 2]!);
						if (visit(face)) return true;
						bound = far();
					}
				} else {
					const left = node + STRIDE;
					const right = node + words[node + SECOND]! * STRIDE;
					const lx0 = (box[left]! - gx) * ix;
					const lx1 = (box[left + 3]! + hx) * ix;
					const ly0 = (box[left + 1]! - gy) * iy;
					const ly1 = (box[left + 4]! + hy) * iy;
					const lz0 = (box[left + 2]! - gz) * iz;
					const lz1 = (box[left + 5]! + hz) * iz;
					let first = Math.max(near, Math.min(lx0, lx1), Math.min(ly0, ly1), Math.min(lz0, lz1));
					if (
						!(first <= Math.min(bound, Math.max(lx0, lx1), Math.max(ly0, ly1), Math.max(lz0, lz1)))
					)
						first = Infinity;
					const rx0 = (box[right]! - gx) * ix;
					const rx1 = (box[right + 3]! + hx) * ix;
					const ry0 = (box[right + 1]! - gy) * iy;
					const ry1 = (box[right + 4]! + hy) * iy;
					const rz0 = (box[right + 2]! - gz) * iz;
					const rz1 = (box[right + 5]! + hz) * iz;
					let second = Math.max(near, Math.min(rx0, rx1), Math.min(ry0, ry1), Math.min(rz0, rz1));
					if (
						!(second <= Math.min(bound, Math.max(rx0, rx1), Math.max(ry0, ry1), Math.max(rz0, rz1)))
					)
						second = Infinity;
					const swap = second < first;
					nodes[depth] = swap ? left : right;
					entries[depth++] = swap ? first : second;
					nodes[depth] = swap ? right : left;
					entries[depth++] = swap ? second : first;
				}
				let found = false;
				while (depth > base) {
					work.blasNodes++;
					const begin = entries[--depth]!;
					if (begin === Infinity || begin > bound) continue;
					node = nodes[depth]!;
					found = true;
					break;
				}
				if (!found) break;
			}
		}
		return false;
	} finally {
		depth = base;
	}
}
