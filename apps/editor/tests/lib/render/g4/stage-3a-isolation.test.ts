/**
 * G4 Stage 3a · V1 surface separation and bounded-quadrature restriction.
 *
 * Real V1 geometry witnesses for zero cross-component / cross-side /
 * cross-barrier / parity leakage and alpha-masked bounded quadrature.
 */
import {
	DataTexture,
	DoubleSide,
	FrontSide,
	Mesh,
	MeshBasicMaterial,
	NearestFilter,
	PlaneGeometry,
} from 'three';
import { describe, expect, it } from 'vitest';
import type { PatchSet } from '$lib/render/diffuse/exchange';
import { buildCausticQOnlyRhs } from '$lib/render/g4/caustic-rhs';
import { buildV1ReceiverGeometry, type V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { opticalWorld } from '../diffuse/world';
import { IDENTITY, makeRgbField } from './stage-3a-fixtures';

async function capture(root: Mesh) {
	const world = opticalWorld([root]);
	await world.install();
	return world;
}

function patchContext(bindings: readonly V1PatchChartBinding[]) {
	const patches = bindings.map((binding) => ({
		key: binding.patchKey,
		domain: '',
		path: binding.path,
		range: binding.range,
		side: binding.side,
		material: binding.material,
		area: binding.area,
		centroid: [0, 0, 0] as [number, number, number],
		normal: [
			binding.frame.normal[0]!,
			binding.frame.normal[1]!,
			binding.frame.normal[2]!,
		] as [number, number, number],
		triangles: Float64Array.from(binding.triangles),
		normals: new Float64Array(0),
		faces: new Int32Array(0),
		cdf: new Float64Array(0),
		covered: false,
	}));
	const set: PatchSet = {
		patches,
		occurrences: new Map(),
		index: new Map(patches.map((patch, index) => [patch.key, index])),
		contacts: new Map(),
		h: 1,
	};
	const reflectance = new Map<string, { rho: [number, number, number] }>();
	for (const binding of bindings)
		reflectance.set(binding.material, { rho: [0.5, 0.5, 0.5] });
	return { set, reflectance };
}

describe('G4 Stage 3a V1 surface separation and alpha masking', () => {
	it('isolates cross-component, cross-side, cross-barrier and mirrored-parity flux', async () => {
		const geometry = new PlaneGeometry(2, 2);
		const materialA = new MeshBasicMaterial({ side: DoubleSide });
		const materialB = new MeshBasicMaterial({ side: DoubleSide });
		const materialM = new MeshBasicMaterial({ side: DoubleSide });
		const planeA = new Mesh(geometry, materialA);
		registerOpticalEntity(planeA, 'plane-a');
		planeA.position.set(-3, 0, 0);
		const planeB = new Mesh(geometry, materialB);
		registerOpticalEntity(planeB, 'plane-b');
		planeB.position.set(3, 0, 0);
		const mirrored = new Mesh(geometry, materialM);
		registerOpticalEntity(mirrored, 'mirrored');
		mirrored.position.set(0, 0, -3);
		mirrored.scale.x = -1;
		const world = opticalWorld([planeA, planeB, mirrored]);
		await world.install();
		const built = buildV1ReceiverGeometry({
			scene: world.scene,
			partitionGeneration: 'v1-part-iso',
			coverageRevision: 'cov-iso',
			contactRevision: 'contact-iso',
			patchSizeM: 1,
		});
		expect(built.ok, built.ok ? '' : built.message).toBe(true);
		if (!built.ok) return;
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		const targetPaths = new Set(
			[...world.scene.occurrences.keys()].filter(
				(path) => path.includes('plane-a') || path.includes('mirrored'),
			),
		);
		expect([...targetPaths].length).toBe(2);
		const values: Record<string, [number, number, number]> = {};
		for (const leaf of leaves)
			values[leaf.cellId] =
				targetPaths.has(leaf.occurrencePath) && leaf.side === 'front'
					? [2, 2, 2]
					: [0, 0, 0];
		const { set, reflectance } = patchContext(built.patchBindings);
		const result = buildCausticQOnlyRhs({
			mesh: built.mesh,
			field: makeRgbField(built.mesh, values),
			set,
			bindings: built.patchBindings,
			reflectance,
			identity: IDENTITY,
			expected: IDENTITY,
		});
		expect(result.ok, result.ok ? '' : `${result.reason}: ${result.message}`).toBe(true);
		if (!result.ok) return;
		expect(result.status).toBe('qualified');
		let flux = 0;
		let targetCellArea = 0;
		for (const leaf of leaves)
			if (targetPaths.has(leaf.occurrencePath) && leaf.side === 'front')
				targetCellArea += leaf.coveredAreaM2;
		const barriersSeen = new Set<string>();
		const componentsSeen = new Set<string>();
		for (let i = 0; i < set.patches.length; i++) {
			const binding = built.patchBindings[i]!;
			barriersSeen.add(binding.barrierGroup);
			componentsSeen.add(binding.component);
			const target = targetPaths.has(binding.path) && binding.side === 0;
			for (let channel = 0; channel < 3; channel++) {
				const rhs = result.rhs[i * 3 + channel]!;
				const incident = result.incident[i * 3 + channel]!;
				if (target) {
					expect(rhs).toBeGreaterThan(0);
					expect(incident).toBeCloseTo(2, 10);
				} else {
					expect(rhs).toBe(0);
					expect(incident).toBe(0);
				}
			}
			if (target) flux += set.patches[i]!.area * result.rhs[i * 3]!;
		}
		expect(barriersSeen.size).toBeGreaterThan(1);
		expect(componentsSeen.size).toBeGreaterThan(1);
		expect(flux).toBeCloseTo(0.5 * 2 * targetCellArea, 6);
		for (const error of result.provenance.totalFluxRelativeError ?? [])
			expect(error).toBeLessThan(1e-9);
	});

	it('restricts alpha-masked bounded-quadrature cells with declared area uncertainty', async () => {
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
		registerOpticalEntity(plane, 'alpha-plane');
		const world = await capture(plane);
		const built = buildV1ReceiverGeometry({
			scene: world.scene,
			partitionGeneration: 'v1-part-alpha',
			coverageRevision: 'cov-alpha',
			contactRevision: 'contact-alpha',
			patchSizeM: 1,
			maxQuadratureDepth: 6,
		});
		expect(built.ok, built.ok ? '' : built.message).toBe(true);
		if (!built.ok) return;
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		expect(leaves.some((cell) => cell.coverageMethod === 'bounded-quadrature')).toBe(true);
		const values: Record<string, [number, number, number]> = {};
		for (const leaf of leaves) values[leaf.cellId] = [2, 2, 2];
		const { set, reflectance } = patchContext(built.patchBindings);
		const result = buildCausticQOnlyRhs({
			mesh: built.mesh,
			field: makeRgbField(built.mesh, values),
			set,
			bindings: built.patchBindings,
			reflectance,
			identity: IDENTITY,
			expected: IDENTITY,
		});
		expect(result.ok, result.ok ? '' : `${result.reason}: ${result.message}`).toBe(true);
		if (!result.ok) return;
		expect(result.status).toBe('qualified');
		expect(result.provenance.labels).toContain('bounded-quadrature-area-uncertainty');
		expect(result.provenance.areaUncertaintyM2).toBeGreaterThan(0);
		expect(result.provenance.areaUncertaintyM2).toBeLessThan(1);
		let flux = 0;
		let coveredArea = 0;
		for (const leaf of leaves) coveredArea += leaf.coveredAreaM2;
		for (let i = 0; i < set.patches.length; i++) {
			for (let channel = 0; channel < 3; channel++) {
				const rhs = result.rhs[i * 3 + channel]!;
				expect(Number.isFinite(rhs)).toBe(true);
				expect(rhs).toBeGreaterThanOrEqual(0);
			}
			flux += set.patches[i]!.area * result.rhs[i * 3]!;
		}
		const expected = 0.5 * 2 * coveredArea;
		expect(flux).toBeGreaterThan(0);
		expect(Math.abs(flux - expected)).toBeLessThanOrEqual(2 * result.provenance.areaUncertaintyM2 + 1e-6);
	});
});
