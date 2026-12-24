import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, Ray, Triangle, Vector3 } from 'three';
import { buildOpticalMeshBVH } from '$lib/render/bvh-adapter';
import { castTriangles } from '$lib/render/optics/triangle-cast';
import type { QueryWork } from '$lib/render/optics/types';

/** A reproducible stream of numbers in [0, 1). */
function stream(seed: number) {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
}

const emptyWork = (): QueryWork => ({ tlasNodes: 0, blasNodes: 0, triangles: 0, hits: 0 }) as never;

/** A grid of squares with shared edges, and loose triangles of very different sizes. */
function scene(seed: number) {
	const next = stream(seed);
	const points: number[] = [];
	const faces: number[] = [];
	const side = 9;
	for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) points.push(x - 4, y - 4, 0);
	for (let y = 0; y + 1 < side; y++)
		for (let x = 0; x + 1 < side; x++) {
			const a = y * side + x;
			faces.push(a, a + 1, a + side, a + 1, a + side + 1, a + side);
		}
	for (let k = 0; k < 300; k++) {
		const size = 10 ** (-3 + 4 * next());
		const centre = [0, 0, 0].map(() => 10 * next() - 5);
		for (let corner = 0; corner < 3; corner++) {
			faces.push(points.length / 3);
			points.push(...centre.map((c) => c + size * (next() - 0.5)));
		}
	}
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array(points), 3));
	geometry.setIndex(new BufferAttribute(new Uint32Array(faces), 1));
	return { geometry, faces, points: new Float32Array(points), next };
}

describe('castTriangles', () => {
	it('hands over every triangle the reference test meets, whatever the ray', () => {
		let met = 0;
		let handed = 0;
		for (const seed of [1, 2, 3]) {
			const { geometry, faces, points, next } = scene(seed);
			const tree = buildOpticalMeshBVH(geometry);
			const reference = Array.from({ length: faces.length / 3 }, (_, face) => {
				const [a, b, c] = [0, 1, 2].map((k) =>
					new Vector3().fromArray(points, 3 * faces[3 * face + k]!),
				);
				return new Triangle(a, b, c);
			});
			const grid = () => new Vector3(Math.floor(9 * next()) - 4, Math.floor(9 * next()) - 4, 0);
			for (let k = 0; k < 1500; k++) {
				const origin = new Vector3(12 * next() - 6, 12 * next() - 6, 12 * next() - 6);
				// Random, through a shared corner, along an axis, and within the plane of the grid.
				const direction =
					k % 4 === 0
						? new Vector3(next() - 0.5, next() - 0.5, next() - 0.5)
						: k % 4 === 1
							? grid().sub(origin)
							: new Vector3().setComponent(k % 3, next() < 0.5 ? -1 : 1);
				if (k % 4 === 2) origin.copy(grid()).addScaledVector(direction, -7);
				if (k % 4 === 3) {
					origin.z = 0;
					direction.set(next() - 0.5, next() - 0.5, 0);
				}
				direction.normalize();
				const ray = new Ray(origin, direction);
				const [near, far] = [k % 5 === 0 ? 2 : 0, k % 7 === 0 ? 6 : Infinity];
				const seen = new Set<number>();
				const triangle = new Triangle();
				const stopped = castTriangles(
					tree,
					ray,
					near,
					() => far,
					Infinity,
					emptyWork(),
					triangle,
					(face) => {
						expect(seen.has(face)).toBe(false);
						seen.add(face);
						expect(triangle.a.toArray()).toEqual(reference[face]!.a.toArray());
						expect(triangle.c.toArray()).toEqual(reference[face]!.c.toArray());
						return false;
					},
				);
				expect(stopped).toBe(false);
				handed += seen.size;
				reference.forEach(({ a, b, c }, face) => {
					const point = ray.intersectTriangle(a, b, c, false, new Vector3());
					if (!point) return;
					const t = point.sub(origin).dot(direction);
					if (t < near || t > far) return;
					met++;
					expect(seen.has(face), `seed ${seed} ray ${k} face ${face}`).toBe(true);
				});
			}
		}
		expect(met).toBeGreaterThan(3000);
		// Handing everything over would pass the check above and save nothing.
		expect(handed).toBeLessThan(met * 8);
	});

	it('stops at the limit, when told to, and leaves nothing behind for the next cast', () => {
		const { geometry } = scene(4);
		const tree = buildOpticalMeshBVH(geometry);
		const ray = new Ray(new Vector3(0.3, 0.2, 9), new Vector3(0, 0, -1));
		const cast = (limit: number, visit: () => boolean) => {
			const work = emptyWork();
			const stopped = castTriangles(
				tree,
				ray,
				0,
				() => Infinity,
				limit,
				work,
				new Triangle(),
				visit,
			);
			return { stopped, triangles: work.triangles };
		};
		const whole = cast(Infinity, () => false);
		expect(whole.stopped).toBe(false);
		expect(cast(1, () => false)).toEqual({ stopped: true, triangles: 1 });
		expect(cast(Infinity, () => true).stopped).toBe(true);
		expect(() =>
			cast(Infinity, () => {
				throw new Error('visit');
			}),
		).toThrow('visit');
		// Casts within casts keep apart.
		let inner = 0;
		const outer = cast(Infinity, () => {
			inner = cast(Infinity, () => false).triangles;
			return false;
		});
		expect(outer).toEqual(whole);
		expect(inner).toBe(whole.triangles);
	});
});
