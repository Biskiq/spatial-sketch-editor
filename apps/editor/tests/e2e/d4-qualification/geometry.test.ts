import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, MeshLambertMaterial, type BufferGeometry } from 'three';
import { createOpticalBvhComputeData, measureOpticalBvhLayout, buildOpticalMeshBVH } from '$lib/render/bvh-adapter';
import { d4World } from './fixtures';
import { install, positions4 } from './harness';

function geometryWithTree(shared: BufferGeometry | null) {
	if (shared) return shared;
	const geometry = new BoxGeometry(0.6, 0.4, 0.3);
	geometry.boundsTree = buildOpticalMeshBVH(geometry, { targetLeafSize: 1 });
	return geometry;
}

async function packedLayout(sharedGeometry: boolean) {
	const shared = sharedGeometry
		? (() => {
				const g = new BoxGeometry(0.6, 0.4, 0.3);
				g.boundsTree = buildOpticalMeshBVH(g, { targetLeafSize: 1 });
				return g;
			})()
		: null;
	const meshes = positions4.map((position, i) => {
		const geometry = geometryWithTree(shared);
		const material = new MeshLambertMaterial();
		material.color.setRGB(0.8, 0.1 + i * 0.2, 0.2);
		const mesh = new Mesh(geometry, material);
		mesh.position.set(...position);
		mesh.updateMatrixWorld(true);
		return mesh;
	});
	const data = await createOpticalBvhComputeData(meshes, { autogenerateBvh: false });
	await data.update();
	const layout = measureOpticalBvhLayout(data);
	const info = data.getAllObjectInfo().map((entry) => ({
		objectIndex: entry.objectIndex,
		indexOffset: entry.indexOffset,
		attributesOffset: entry.attributesOffset,
		primitiveOffset: entry.primitiveOffset,
		primitiveCount: entry.primitiveCount,
	}));
	data.dispose();
	return { layout, info, meshCount: meshes.length };
}

const bayColors: [number, number, number][] = Array.from({ length: 48 }, (_, i) => {
	const h = (i * 0.61803398875) % 1;
	return [0.25 + 0.65 * Math.abs(Math.sin(h * 6.283)), 0.25 + 0.65 * Math.abs(Math.sin(h * 6.283 + 2.1)), 0.25 + 0.65 * Math.abs(Math.sin(h * 6.283 + 4.2))];
});

const series48 = Array.from({ length: 48 }, (_, i) => ({
	position: [0.65 + (i % 8) * 0.67, 1.4, 0.65 + Math.floor(i / 8) * 0.9] as [number, number, number],
	color: bayColors[i]!,
}));

describe('D4 shared geometry baseline before optical reuse', () => {
	it('packs one shared BLAS/index/attribute block for four distinct-finish placements', async () => {
		const shared = await packedLayout(true);
		const distinct = await packedLayout(false);
		expect(shared.meshCount).toBe(4);
		expect(distinct.meshCount).toBe(4);
		expect(shared.info).toHaveLength(4);
		expect(distinct.info).toHaveLength(4);
		expect(shared.layout.primitiveCount).toBe(48);
		expect(distinct.layout.primitiveCount).toBe(48);
		expect(shared.layout.geometryBytes).toBeLessThan(distinct.layout.geometryBytes);
		expect(shared.layout.nodesBytes).toBeLessThan(distinct.layout.nodesBytes);
		expect(shared.info.every((entry) => entry.indexOffset === shared.info[0]!.indexOffset)).toBe(true);
		expect(distinct.info.some((entry) => entry.indexOffset !== distinct.info[0]!.indexOffset)).toBe(true);
		expect(shared.info.every((entry) => entry.attributesOffset === shared.info[0]!.attributesOffset)).toBe(true);
		expect(shared.info.every((entry) => entry.primitiveCount === 12)).toBe(true);
		expect(new Set(distinct.info.map((entry) => entry.indexOffset)).size).toBeGreaterThan(1);
		expect(new Set(distinct.info.map((entry) => entry.attributesOffset)).size).toBeGreaterThan(1);
	});

	it('does not upload or rebuild bay geometry on repeated placements, finishes or rigid moves', async () => {
		// Same room and one bay definition; 1 occurrence vs 48 occurrences with
		// 48 distinct finish overrides. The capture layer deduplicates geometry
		// independently of D4 optical reuse.
		const room: [number, number, number] = [6, 3, 6];
		const one = d4World({ room, bays: [{ position: [0.65, 1.4, 0.65], color: bayColors[0]! }] });
		const many = d4World({ room, bays: series48 });
		const oneInstall = await one.install();
		const manyInstall = await many.install();
		expect(oneInstall.work.occurrenceRecords).toBe(2);
		expect(manyInstall.work.occurrenceRecords).toBe(49);
		expect(oneInstall.work.meshInstalls).toBe(2);
		expect(manyInstall.work.meshInstalls).toBe(2);
		expect(manyInstall.work.geometryBytes).toBe(oneInstall.work.geometryBytes);
		expect(manyInstall.work.meshUploadBytes).toBe(oneInstall.work.meshUploadBytes);
		// Rigid placement keeps the resident upload bytes and tree identity.
		const before = manyInstall.work;
		many.bays[0]!.mesh.position.set(0.7, 1.4, 0.7);
		const moved = await many.install();
		expect(moved.work.meshInstalls).toBe(0);
		expect(moved.work.meshUploadBytes).toBe(0);
		expect(moved.work.geometryBytes).toBe(before.geometryBytes);
		expect(moved.work.blasBuilds).toBe(0);
	});

	it('lists the independent no-optical-reuse baseline on the four-bay witness', async () => {
		const { installWork } = await install({ bays: positions4.map((position) => ({ position })) });
		expect(installWork.occurrenceRecords).toBe(5);
		expect(installWork.meshInstalls).toBe(2);
		expect(installWork.meshUploadBytes).toBeGreaterThan(0);
		expect(installWork.geometryBytes).toBeGreaterThan(0);
	});
});
