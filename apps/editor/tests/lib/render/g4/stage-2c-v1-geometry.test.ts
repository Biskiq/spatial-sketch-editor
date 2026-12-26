import {
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	DataTexture,
	DoubleSide,
	FrontSide,
	Mesh,
	MeshBasicMaterial,
	NearestFilter,
	PlaneGeometry,
} from 'three';
import { describe, expect, it } from 'vitest';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import {
	buildV1ReceiverGeometry,
	receiverMeshCoveredArea,
	validateV1SeamProofs,
	V1_SEAM_POLICY,
} from '$lib/render/g4/receiver-v1-geometry';

async function captureScene(roots: readonly Mesh[]): Promise<OpticalScene> {
	for (const root of roots) root.updateMatrixWorld();
	const prepared = await createOpticalCapture()(
		roots,
		{ project: 'g4-2c', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const installed = scene.install(prepared.update);
	expect(installed.status, JSON.stringify(installed)).toBe('installed');
	return scene;
}

function geometryOptions(scene: OpticalScene, patchSizeM = 1) {
	return {
		scene,
		partitionGeneration: 'v1-part-1',
		coverageRevision: 'v1-cov-1',
		contactRevision: 'v1-contact-1',
		patchSizeM,
	};
}

describe('Stage 2c B3 V1 geometry integration', () => {
	it('cuts contacts from closed V1 solids and excludes covered floor area', async () => {
		const floor = new Mesh(
			new PlaneGeometry(4, 4),
			new MeshBasicMaterial({ side: FrontSide }),
		);
		floor.uuid = 'floor';
		floor.rotation.x = -Math.PI / 2;
		const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ side: FrontSide }));
		box.uuid = 'box';
		box.position.set(0, 0.5, 0);
		const scene = await captureScene([floor, box]);
		const built = buildV1ReceiverGeometry(geometryOptions(scene, 1));
		expect(built.ok, JSON.stringify(built)).toBe(true);
		if (!built.ok) return;
		expect(built.seamPolicy).toBe(V1_SEAM_POLICY);
		const floorSummary = built.occurrences.find((entry) => entry.path.includes('floor'))!;
		const boxSummary = built.occurrences.find((entry) => entry.path.includes('box'))!;
		expect(floorSummary).toBeDefined();
		expect(boxSummary).toBeDefined();
		expect(floorSummary.contactCutCount).toBeGreaterThan(0);
		expect(floorSummary.coveredAreaM2).toBeCloseTo(15, 4);
		expect(boxSummary.coveredAreaM2).toBeCloseTo(6, 4);
		expect(receiverMeshCoveredArea(built.mesh)).toBeCloseTo(21, 4);
		expect(built.solids.length).toBe(1);
		expect(built.solids[0]).toContain('box');
		const floorLeaves = built.mesh.cells.filter(
			(cell) => cell.isLeaf && cell.occurrencePath.includes('floor'),
		);
		expect(floorLeaves.length).toBeGreaterThan(1);
		expect(new Set(floorLeaves.map((cell) => cell.chartKey)).size).toBe(1);
		expect(built.mesh.faceLinks.length).toBeGreaterThan(0);
		const cellById = new Map(built.mesh.cells.map((cell) => [cell.cellId, cell]));
		let floorLinks = 0;
		for (const link of built.mesh.faceLinks) {
			const a = cellById.get(link.cellA)!;
			const b = cellById.get(link.cellB)!;
			expect(a.occurrencePath).toBe(b.occurrencePath);
			expect(a.side).toBe(b.side);
			expect(a.chartKey).toBe(b.chartKey);
			if (a.occurrencePath.includes('floor')) floorLinks += 1;
		}
		expect(floorLinks).toBeGreaterThan(0);
	});

	it('measures alpha-cutout coverage masks with bounded quadrature on a real V1 texture', async () => {
		const texels = new Uint8Array([
			255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0,
		]);
		const map = new DataTexture(texels, 2, 2);
		map.magFilter = NearestFilter;
		map.minFilter = NearestFilter;
		map.generateMipmaps = false;
		map.needsUpdate = true;
		const plane = new Mesh(
			new PlaneGeometry(2, 2),
			new MeshBasicMaterial({ map, alphaTest: 0.5, side: FrontSide }),
		);
		plane.uuid = 'alpha-plane';
		const scene = await captureScene([plane]);
		const built = buildV1ReceiverGeometry({
			...geometryOptions(scene, 1),
			maxQuadratureDepth: 6,
		});
		expect(built.ok, JSON.stringify(built)).toBe(true);
		if (!built.ok) return;
		const summary = built.occurrences[0]!;
		expect(summary.alphaMaskedCellCount).toBeGreaterThan(0);
		// 2x2 plane with one transparent quadrant: 3 m² covered, within the
		// declared bounded-quadrature error around the cutout boundary.
		expect(summary.coveredAreaM2).toBeGreaterThan(2.9);
		expect(summary.coveredAreaM2).toBeLessThanOrEqual(3 + 1e-9);
		expect(Math.abs(summary.coveredAreaM2 - 3)).toBeLessThanOrEqual(
			built.mesh.areaErrorM2 + 1e-6,
		);
		expect(receiverMeshCoveredArea(built.mesh)).toBeCloseTo(summary.coveredAreaM2, 9);
		const quadratureCells = built.mesh.cells.filter(
			(cell) => cell.isLeaf && cell.coverageMethod === 'bounded-quadrature',
		);
		expect(quadratureCells.length).toBeGreaterThan(0);
		for (const cell of quadratureCells) {
			expect(cell.coveredAreaM2).toBeLessThanOrEqual(cell.geometricAreaM2 + 1e-9);
			expect(cell.coverageErrorM2).toBeGreaterThanOrEqual(0);
		}
	});

	it('conservatively detects an off-grid tiny alpha cutout with texel coverage bounds', async () => {
		const size = 8;
		const texels = new Uint8Array(size * size * 4).fill(255);
		// Transparent texel at column 5, row 3; off a 9-point probe grid.
		texels[(3 * size + 5) * 4 + 3] = 0;
		const map = new DataTexture(texels, size, size);
		map.magFilter = NearestFilter;
		map.minFilter = NearestFilter;
		map.generateMipmaps = false;
		map.needsUpdate = true;
		const plane = new Mesh(
			new PlaneGeometry(8, 8),
			new MeshBasicMaterial({ map, alphaTest: 0.5, side: FrontSide }),
		);
		plane.uuid = 'tiny-cutout-plane';
		const scene = await captureScene([plane]);
		const built = buildV1ReceiverGeometry({ ...geometryOptions(scene, 4), maxQuadratureDepth: 7 });
		expect(built.ok, JSON.stringify(built)).toBe(true);
		if (!built.ok) return;
		const summary = built.occurrences[0]!;
		expect(summary.alphaMaskedCellCount).toBeGreaterThan(0);
		// One 1 m² texel is transparent; conservative bounds must not report full 64 m².
		expect(summary.coveredAreaM2).toBeLessThan(64 - 0.01);
		expect(summary.coveredAreaM2).toBeGreaterThan(60);
		expect(summary.coveredAreaM2).toBeLessThanOrEqual(64 + 1e-9);
		expect(built.mesh.areaErrorM2).toBeGreaterThanOrEqual(0);
		const cells = built.mesh.cells.filter((cell) => cell.isLeaf);
		expect(cells.some((cell) => cell.coverageMethod === 'bounded-quadrature')).toBe(true);
	});

	it('checks perpendicular plane distance when matching parallel same-material triangles', async () => {
		// Two parallel quads share one material. The transparent quad is listed first
		// with UVs aimed at a transparent texel; without the plane-distance check,
		// barycentric projection matches it and drops the opaque quad.
		const positions = new Float32Array([
			-1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, // quad B (transparent)
			-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, // quad A (opaque corner)
		]);
		const uvs = new Float32Array([
			0.75, 0.25, 0.75, 0.25, 0.75, 0.25, 0.75, 0.25,
			0, 0, 1, 0, 1, 1, 0, 1,
		]);
		const normals = new Float32Array([
			0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
			0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
		]);
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new BufferAttribute(positions, 3));
		geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
		geometry.setAttribute('normal', new BufferAttribute(normals, 3));
		geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
		const texels = new Uint8Array(16);
		texels[3] = 255; // only the first 2x2 texel is opaque
		const map = new DataTexture(texels, 2, 2);
		map.magFilter = NearestFilter;
		map.minFilter = NearestFilter;
		map.generateMipmaps = false;
		map.needsUpdate = true;
		const mesh = new Mesh(
			geometry,
			new MeshBasicMaterial({ map, alphaTest: 0.5, side: DoubleSide }),
		);
		mesh.uuid = 'parallel-quads';
		const scene = await captureScene([mesh]);
		const built = buildV1ReceiverGeometry({ ...geometryOptions(scene, 2), maxQuadratureDepth: 5 });
		expect(built.ok, JSON.stringify(built)).toBe(true);
		if (!built.ok) return;
		const summary = built.occurrences[0]!;
		expect(summary.coveredAreaM2).toBeGreaterThan(0.5);
		expect(summary.coveredAreaM2).toBeLessThanOrEqual(2.1);
	});

	it('preserves mirrored-instance determinant/winding parity and keeps front/back side isolation', async () => {
		const geometry = new PlaneGeometry(2, 2);
		const material = new MeshBasicMaterial({ side: DoubleSide });
		const normal = new Mesh(geometry, material);
		normal.uuid = 'plane-normal';
		normal.position.set(-2, 0, 0);
		const mirrored = new Mesh(geometry, material);
		mirrored.uuid = 'plane-mirrored';
		mirrored.position.set(2, 0, 0);
		mirrored.scale.x = -1;
		const scene = await captureScene([normal, mirrored]);
		const built = buildV1ReceiverGeometry(geometryOptions(scene, 1));
		expect(built.ok, JSON.stringify(built)).toBe(true);
		if (!built.ok) return;
		const normalSummary = built.occurrences.find((entry) => entry.path.includes('plane-normal'))!;
		const mirroredSummary = built.occurrences.find((entry) =>
			entry.path.includes('plane-mirrored'),
		)!;
		expect(normalSummary.parity).toBe(1);
		expect(normalSummary.determinantSign).toBe(1);
		expect(mirroredSummary.parity).toBe(-1);
		expect(mirroredSummary.determinantSign).toBe(-1);
		expect(normalSummary.sides).toEqual(['back', 'front']);
		expect(mirroredSummary.sides).toEqual(['back', 'front']);
		const sharedBarrier = normalSummary.barrierGroups.filter((group) =>
			mirroredSummary.barrierGroups.includes(group),
		);
		expect(sharedBarrier).toEqual([]);
		const cellById = new Map(built.mesh.cells.map((cell) => [cell.cellId, cell]));
		expect(built.mesh.faceLinks.length).toBeGreaterThan(0);
		for (const link of built.mesh.faceLinks) {
			const a = cellById.get(link.cellA)!;
			const b = cellById.get(link.cellB)!;
			expect(a.occurrencePath).toBe(b.occurrencePath);
			expect(a.side).toBe(b.side);
			expect(a.barrierGroup).toBe(b.barrierGroup);
		}
		const mirroredFront = built.mesh.cells.filter(
			(cell) =>
				cell.isLeaf &&
				cell.occurrencePath.includes('plane-mirrored') &&
				cell.side === 'front',
		);
		const mirroredBack = built.mesh.cells.filter(
			(cell) =>
				cell.isLeaf &&
				cell.occurrencePath.includes('plane-mirrored') &&
				cell.side === 'back',
		);
		expect(mirroredFront.length).toBeGreaterThan(0);
		expect(mirroredBack.length).toBeGreaterThan(0);
		const frontBarriers = new Set(mirroredFront.map((cell) => cell.barrierGroup));
		const backBarriers = new Set(mirroredBack.map((cell) => cell.barrierGroup));
		for (const group of frontBarriers) expect(backBarriers.has(group)).toBe(false);
		// Mirrored chart keys carry parity and differ from the unmirrored instance.
		const normalFront = built.mesh.cells.find(
			(cell) => cell.isLeaf && cell.occurrencePath.includes('plane-normal') && cell.side === 'front',
		)!;
		expect(mirroredFront[0]!.chartKey).not.toBe(normalFront.chartKey);
	});

	it('does not subdivide overlapping duplicate triangles into an empty quadrant', async () => {
		// Two identical right triangles cover half of a 1 m² patch. Their summed
		// area equals the patch bounds area, but the upper-right quadrant is empty.
		const positions = new Float32Array([
			0, 0, 0, 1, 0, 0, 0, 1, 0,
			0, 0, 0, 1, 0, 0, 0, 1, 0,
		]);
		const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
		const normals = new Float32Array([
			0, 0, 1, 0, 0, 1, 0, 0, 1,
			0, 0, 1, 0, 0, 1, 0, 0, 1,
		]);
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new BufferAttribute(positions, 3));
		geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
		geometry.setAttribute('normal', new BufferAttribute(normals, 3));
		const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: FrontSide }));
		mesh.uuid = 'overlapping-right-triangles';
		const scene = await captureScene([mesh]);
		const built = buildV1ReceiverGeometry({ ...geometryOptions(scene, 1), cellSizeM: 0.5 });
		expect(built.ok, JSON.stringify(built)).toBe(true);
		if (!built.ok) return;
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		expect(leaves).toHaveLength(3);
		for (const leaf of leaves) {
			expect(leaf.bounds.uMin >= 0.5 && leaf.bounds.vMin >= 0.5).toBe(false);
			expect(leaf.coveredAreaM2).toBeGreaterThan(0);
		}
		expect(built.occurrences[0]!.coveredAreaM2).toBeCloseTo(0.5, 12);
	});

	it('rejects overlapping non-identical triangles that sum to a full leaf area', async () => {
		// Two right triangles inside a 0.5 m square overlap and leave a gap: their
		// summed area equals the square (0.25 m²) while the union is 0.1875 m².
		const positions = new Float32Array([
			0, 0, 0, 0.5, 0, 0, 0, 0.5, 0,
			0, 0, 0, 0.5, 0, 0, 0.5, 0.5, 0,
		]);
		const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 1]);
		const normals = new Float32Array([
			0, 0, 1, 0, 0, 1, 0, 0, 1,
			0, 0, 1, 0, 0, 1, 0, 0, 1,
		]);
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new BufferAttribute(positions, 3));
		geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
		geometry.setAttribute('normal', new BufferAttribute(normals, 3));
		const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: FrontSide }));
		mesh.uuid = 'overlapping-non-identical-triangles';
		const scene = await captureScene([mesh]);
		const built = buildV1ReceiverGeometry({ ...geometryOptions(scene, 1), cellSizeM: 0.5 });
		// The child must keep its coverage polygons; the mesh refuses the overlap
		// instead of accepting the gap as a full-cell leaf.
		expect(built).toMatchObject({ ok: false, reason: 'overlapping-coverage-polygons' });
	});

	it('keeps draw ranges that meet on a slant in charts of their own', async () => {
		// One floor in two ranges, as two rooms with a slanted wall between them share it.
		const floor = (cut: number) => {
			const geometry = new BufferGeometry();
			const corners = [0, 0, 0, 2 + cut, 0, 0, 2 - cut, 2, 0, 0, 2, 0, 4, 0, 0, 4, 2, 0];
			geometry.setAttribute('position', new BufferAttribute(new Float32Array(corners), 3));
			const up = Array.from({ length: 6 }, () => [0, 0, 1]).flat();
			geometry.setAttribute('normal', new BufferAttribute(new Float32Array(up), 3));
			geometry.setIndex([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2]);
			geometry.addGroup(0, 6, 0);
			geometry.addGroup(6, 6, 1);
			return new Mesh(geometry, [new MeshBasicMaterial(), new MeshBasicMaterial()]);
		};
		for (const [cut, charts] of [
			[0, 1],
			[0.3, 2],
		] as const) {
			const mesh = floor(cut);
			mesh.uuid = `two-room-floor-${cut}`;
			const built = buildV1ReceiverGeometry({
				...geometryOptions(await captureScene([mesh]), 0.5),
				cellSizeM: 0.25,
			});
			if (!built.ok) throw new Error(built.message);
			const byChart = new Map<string, (typeof built.mesh.cells)[number][]>();
			for (const cell of built.mesh.cells.filter(({ isLeaf }) => isLeaf))
				byChart.set(cell.chartKey, [...(byChart.get(cell.chartKey) ?? []), cell]);
			expect(byChart.size).toBe(charts);
			expect(receiverMeshCoveredArea(built.mesh)).toBeCloseTo(8, 6);
			for (const cells of byChart.values())
				cells.forEach(({ bounds: a }, i) => {
					for (const { bounds: b } of cells.slice(0, i))
						expect(
							a.uMin < b.uMax && b.uMin < a.uMax && a.vMin < b.vMax && b.vMin < a.vMax,
						).toBe(false);
				});
		}
	});

	it('keeps chart seams identity-only and rejects non-identity transforms', () => {
		const identity = validateV1SeamProofs([
			{
				chartKeyA: 'chart-a',
				chartKeyB: 'chart-b',
				continuousSupport: true,
				frameTransport: 'identity',
			},
		]);
		expect(identity.ok).toBe(true);
		const rotated = validateV1SeamProofs([
			{
				chartKeyA: 'chart-a',
				chartKeyB: 'chart-b',
				continuousSupport: true,
				frameTransport: 'rotation' as never,
			},
		]);
		expect(rotated.ok).toBe(false);
		expect(rotated.issues.some((entry) => entry.code === 'invalid-frame-transport')).toBe(true);
		const unproved = validateV1SeamProofs([
			{
				chartKeyA: 'chart-a',
				chartKeyB: 'chart-b',
				continuousSupport: false,
				frameTransport: 'identity',
			} as never,
		]);
		expect(unproved.ok).toBe(false);
		expect(unproved.issues.some((entry) => entry.code === 'unproved-seam-continuity')).toBe(true);
	});
});
