import { describe, expect, it } from 'vitest';
import { BufferGeometry, Float32BufferAttribute, Ray, Vector3, DoubleSide } from 'three';
import { MeshBVH } from 'biskiq-optics-bvh';

describe('BV1 optical BVH dependency migration', () => {
	it('preserves source indices and returns the covered hit', () => {
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new Float32BufferAttribute([
			-1, -1, 1, 1, -1, 1, 0, 1, 1,
			-1, -1, 2, 1, -1, 2, 0, 1, 2,
		], 3));
		geometry.setIndex([0, 1, 2, 3, 4, 5]);
		const before = Array.from(geometry.index!.array);
		const bvh = new MeshBVH(geometry, { indirect: true });
		const ray = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, 1));
		const localPerWorldMetre = 0.5;
		function query(farWorld: number) {
			const hits = (bvh as any).raycast(ray, DoubleSide, 0, farWorld * localPerWorldMetre);
			hits.sort((a: any, b: any) => a.distance - b.distance);
			const hit = hits.find((candidate: any) => candidate.faceIndex === 1);
			return hit ? hit.distance / localPerWorldMetre : null;
		}
		expect((bvh as any).raycastFirst(ray, DoubleSide).faceIndex).toBe(0);
		expect(Array.from(geometry.index!.array)).toEqual(before);
		expect(query(3)).toBeNull();
		expect(query(5)).toBe(4);
	});

});
