import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Ray, Vector3 } from 'three';
import { OPTICS_BVH_REVISION, buildOpticalMeshBVH } from '$lib/render/bvh-adapter';

const EDITOR_ROOT = path.resolve(__dirname, '../../..');

/**
 * Resolve `three-mesh-bvh` the way `@threlte/extras` does: from Extras' own
 * package directory. Extras exports only an ESM entry, so its directory is
 * found through Node's lookup paths rather than `require.resolve`.
 */
function resolveExtrasBvh() {
	const fromEditor = createRequire(path.join(EDITOR_ROOT, 'package.json'));
	const extrasManifest = (fromEditor.resolve.paths('@threlte/extras') ?? [])
		.map((dir) => path.join(dir, '@threlte/extras/package.json'))
		.find((candidate) => existsSync(candidate));
	if (!extrasManifest) throw new Error('@threlte/extras is not installed');
	const entry = createRequire(extrasManifest).resolve('three-mesh-bvh/src/index.js');
	const manifestPath = path.join(path.dirname(path.dirname(entry)), 'package.json');
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name: string; version: string };
	return { manifest, entry };
}

describe('BV1 optical BVH dependency migration', () => {
	it('resolves the pinned alias on the optics side and the old line on the Extras side', async () => {
		expect(OPTICS_BVH_REVISION).toBe('0.10.1');

		const extras = resolveExtrasBvh();
		expect(extras.manifest.name).toBe('three-mesh-bvh');
		expect(extras.manifest.version).toMatch(/^0\.9\./);
		// Extras' raycast plugin imports `MeshBVHHelper`, which 0.10 removed.
		const extrasBvh = (await import(pathToFileURL(extras.entry).href)) as Record<string, unknown>;
		expect(typeof extrasBvh.MeshBVHHelper).toBe('function');
	});

	it('builds the worker BVH indirect with the requested leaf size', () => {
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 1, 1, -1, 1, 0, 1, 1], 3));
		const bvh = buildOpticalMeshBVH(geometry, { targetLeafSize: 4 });
		expect((bvh as unknown as { indirect: boolean }).indirect).toBe(true);
		// Indirect builds leave the source index untouched.
		expect(geometry.index).toBeNull();
	});

	it('preserves source indices and returns the covered hit', () => {
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new Float32BufferAttribute([
			-1, -1, 1, 1, -1, 1, 0, 1, 1,
			-1, -1, 2, 1, -1, 2, 0, 1, 2,
		], 3));
		geometry.setIndex([0, 1, 2, 3, 4, 5]);
		const before = Array.from(geometry.index!.array);
		const bvh = buildOpticalMeshBVH(geometry) as any;
		const ray = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, 1));
		const localPerWorldMetre = 0.5;
		function query(farWorld: number) {
			const hits = bvh.raycast(ray, DoubleSide, 0, farWorld * localPerWorldMetre);
			hits.sort((a: any, b: any) => a.distance - b.distance);
			const hit = hits.find((candidate: any) => candidate.faceIndex === 1);
			return hit ? hit.distance / localPerWorldMetre : null;
		}
		expect(bvh.raycastFirst(ray, DoubleSide).faceIndex).toBe(0);
		expect(Array.from(geometry.index!.array)).toEqual(before);
		expect(query(3)).toBeNull();
		expect(query(5)).toBe(4);
	});

	it('preserves original triangle identity under a non-identity permutation', () => {
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new Float32BufferAttribute([
			0, 0, 0, 1, 0, 0, 0, 1, 0, // triangle A
			5, 5, 5, 6, 5, 5, 5, 6, 5, // triangle B
		], 3));
		// Triangle 0 references B's vertices, triangle 1 references A's.
		geometry.setIndex([3, 4, 5, 0, 1, 2]);

		const bvh = buildOpticalMeshBVH(geometry, { targetLeafSize: 1 }) as any;
		// The build order differs from the source order, so the permutation is not the identity.
		expect(Array.from(bvh._indirectBuffer)).not.toEqual([0, 1]);

		const first = bvh.raycastFirst(new Ray(new Vector3(5.2, 5.2, -1), new Vector3(0, 0, 1)), DoubleSide);
		// In indirect mode faceIndex is already the original triangle index.
		expect(first.faceIndex).toBe(0);
		// Applying resolveTriangleIndex again corrupts identity.
		expect(bvh.resolveTriangleIndex(first.faceIndex)).not.toBe(first.faceIndex);

		const second = bvh.raycastFirst(new Ray(new Vector3(0.2, 0.2, -1), new Vector3(0, 0, 1)), DoubleSide);
		expect(second.faceIndex).toBe(1);
	});
});
