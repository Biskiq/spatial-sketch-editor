import { describe, expect, it } from 'vitest';
import { BufferGeometry, Float32BufferAttribute, Ray, Vector3, DoubleSide } from 'three';
import {
	MeshBVH,
	OPTICS_BVH_REVISION,
	buildOpticalMeshBVH,
} from '$lib/render/bvh-adapter';

describe('BV1 optical BVH dependency migration', () => {
	it('exposes the pinned revision through the adapter boundary', () => {
		expect(OPTICS_BVH_REVISION).toBe('0.10.1');
	});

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

	it('preserves original triangle identity under a non-identity permutation', () => {
		// Geometry with a permuted index buffer: triangle 0 of the BVH is not
		// triangle 0 of the position array order.
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new Float32BufferAttribute([
			0, 0, 0, 1, 0, 0, 0, 1, 0,   // base triangle A
			5, 5, 5, 6, 5, 5, 5, 6, 5,   // base triangle B
		], 3));
		// Non-identity permutation: second triangle first, then first.
		geometry.setIndex([3, 4, 5, 0, 1, 2]);

		const bvh = buildOpticalMeshBVH(geometry, { indirect: true, targetLeafSize: 1 });
		const ray = new Ray(new Vector3(5.2, 5.2, -1), new Vector3(0, 0, 1));
		const first = (bvh as any).raycastFirst(ray, DoubleSide);
		// The hit triangle is the second logical triangle, whose original index
		// in the index buffer is 0 (first triplet of the permuted buffer).
		// In indirect mode faceIndex is already the original triangle index.
		expect(first.faceIndex).toBe(0);
		// Applying resolveTriangleIndex again corrupts identity (0 -> 1).
		expect((bvh as any).resolveTriangleIndex(first.faceIndex)).not.toBe(first.faceIndex);

		// A ray through the first logical triangle (stored second in buffer)
		// must report faceIndex 1, proving permutation is honoured.
		const ray2 = new Ray(new Vector3(0.2, 0.2, -1), new Vector3(0, 0, 1));
		const first2 = (bvh as any).raycastFirst(ray2, DoubleSide);
		expect(first2.faceIndex).toBe(1);
	});
});
