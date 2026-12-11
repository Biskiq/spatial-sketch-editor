import { Group, Mesh, MeshBasicMaterial, Triangle, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { planCreateVoid } from '@portfolio/layout-core/room';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { describeSceneRender } from '$lib/render/scene-render-description';
import { sceneFormSupport } from '$lib/render/scene-form-support';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { createRegionRepresentation } from '$lib/render/layout-region-representation';
import { createOpticalCapture, type CaptureLease } from '$lib/render/optics/capture';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import { createMaterialStore } from '$lib/render/resources/material-store';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { box, slab, stackStoreys, storey } from '../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { buildStudyProject, STUDY_IDS } from '../lf1-study/study-recipe';
import { LABORATORY_ARTWORK_ID } from '../l0-laboratory/fixtures';
import { exhaustive } from './reference';

function evaluated(root: Group) {
	const read = createOpticalCapture();
	const scene = new OpticalScene();
	let lease: CaptureLease | null = null;
	let acceptance = 0;
	return {
		async install() {
			const prepared = await read([root], { project: 'admitted', source: acceptance, assets: 0, acceptance: acceptance++ }, lease);
			const result = scene.install(prepared.update);
			expect(result.status, JSON.stringify(result)).toBe('installed');
			expect(prepared.update.unqualified).toEqual([]);
			lease = prepared.lease;
			return result;
		},
		query(origin: Vec3, direction: Vec3, far: number) {
			return queryOpticalScene(scene, { kind: 'nearest', ray: { origin, direction, far, mip: 0 } });
		},
	};
}

it('traces the evaluated void, soffit and physical top with original face ownership', async () => {
	const baseline = {
		...stackStoreys(storey('ground', 0, 3, 8), storey('upper', 4, 3, 8)),
		regions: [slab('slab', 'upper', 'floor', 0, box(0, 0, 12, 8))],
	};
	const cut = planCreateVoid({
		baseline, capture: captureFor('v1-void-cut'),
		intent: {
			levelId: 'upper', contour: { center: [6, 4], width: 2.5, depth: 2.25, rotation: 0.2 },
			cuts: ['slab'], span: { bottom: -0.3, top: 0.05 },
		},
	});
	expect(cut.kind).toBe('success');
	if (cut.kind !== 'success') throw new Error('Void was refused');
	const materials = createMaterialStore();
	const representation = createRegionRepresentation(materials);
	representation.update(compileWallFirstLayoutGeometry(cut.document).geometry);
	const root = new Group();
	root.add(representation.object3d);
	try {
		const world = evaluated(root);
		await world.install();
		const up: Vec3 = [0, 1, 0];
		expect(world.query([6, 3.5, 4], up, 1)).toMatchObject({ status: 'clear' });
		const rays = [
			{ origin: [3.1, 3.5, 4.2] as Vec3, dir: up },
			{ origin: [3.1, 4.5, 4.2] as Vec3, dir: [0, -1, 0] as Vec3 },
			{ origin: [6, 3.85, 4] as Vec3, dir: [1, 0, 0] as Vec3 },
		];
		for (const { origin, dir } of rays) {
			const expected = exhaustive(root, origin, dir, 2)[0];
			expect(expected, JSON.stringify({ origin, dir })).toBeDefined();
			const actual = world.query(origin, dir, 2);
			expect(actual).toMatchObject({ status: 'hit', hit: { sourceTriangle: expected!.face, identity: { id: 'slab' } } });
			if (actual.status !== 'hit') throw new Error('Expected region hit');
			expect(actual.hit.distance).toBeCloseTo(expected!.distance, 8);
			expect(actual.hit.localRole).toBe(expected!.mesh.geometry.userData.physicalSurfaceRoles[expected!.face]);
			if (dir[0] === 1) expect(actual.hit.localRole).toMatch(/revision-local:region:slab:edge:void:/);
		}
	} finally {
		representation.dispose();
		materials.dispose();
	}
});

it('preserves the Stele native role through motion and rebuilds on extent change', async () => {
	const { project } = await buildStudyProject({ projectId: 'v1-formed', artworkAssetId: LABORATORY_ARTWORK_ID });
	const stele = project.units.scene.data.entities.find((entity) => entity.id === STUDY_IDS.sculpture);
	if (stele?.kind !== 'form' || stele.form.generator.kind !== 'extrude') throw new Error('Missing Stele');
	const empty = { entities: [], objects: [], materials: [], textures: [] };
	const accepted = { ...empty, entities: [stele] };
	expect(describeSceneRender(empty)).toMatchObject({ items: [] });
	expect(describeSceneRender(empty).unrealizedBodies).toBeUndefined();
	expect(describeSceneRender(accepted)).toMatchObject({ items: [], unrealizedBodies: [stele.id] });
	expect(describeSceneRender(accepted, { evaluate: () => null })).toMatchObject({
		items: [], unrealizedBodies: [stele.id],
	});
	const realized = describeSceneRender(accepted, sceneFormSupport);
	expect(realized.unrealizedBodies).toBeUndefined();
	expect(realized.items).toMatchObject([{ id: stele.id, geometry: { kind: 'form' } }]);

	const { form } = stele;
	const generator = stele.form.generator;
	const native = evaluateFormMesh(form);
	if (!native) throw new Error('Stele refused');
	const root = new Group();
	const material = new MeshBasicMaterial();
	const mesh = new Mesh(buildFormGeometry(native, generator.plane), material);
	registerOpticalEntity(mesh, stele.id);
	root.add(mesh);
	const world = evaluated(root);

	function witness() {
		root.updateMatrixWorld(true);
		const attr = mesh.geometry.getAttribute('position');
		const indices = mesh.geometry.index!;
		let area = 0;
		const face = new Triangle();
		for (let i = 0; i < indices.count; i += 3) {
			const point = (k: number) => new Vector3().fromBufferAttribute(attr, indices.getX(i + k)).applyMatrix4(mesh.matrixWorld);
			const candidate = new Triangle(point(0), point(1), point(2));
			if (candidate.getArea() > area) {
				area = candidate.getArea();
				face.copy(candidate);
			}
		}
		const normal = face.getNormal(new Vector3());
		const origin = face.getMidpoint(new Vector3()).addScaledVector(normal, 0.002).toArray();
		const direction = normal.negate().toArray();
		const expected = exhaustive(root, origin, direction, 0.01)[0];
		expect(expected).toBeDefined();
		const result = world.query(origin, direction, 0.01);
		expect(result).toMatchObject({ status: 'hit', hit: {
			sourceTriangle: expected!.face, localRole: mesh.geometry.userData.formRegions[expected!.face], identity: { id: stele!.id },
		} });
		if (result.status !== 'hit') throw new Error('Moved native hit lost');
		expect(result.hit.distance).toBeCloseTo(expected!.distance, 10);
		return result.hit;
	}

	try {
		await world.install();
		const first = witness();
		mesh.position.set(2, 1, 4);
		mesh.rotation.y = 0.71;
		expect(await world.install()).toMatchObject({ work: { occurrenceRecords: 1, blasBuilds: 0, tlasBuilds: 0 } });
		expect(witness().instancePath).toBe(first.instancePath);
		const extended = evaluateFormMesh({ ...form, generator: { ...generator, extent: generator.extent * 1.5 } });
		if (!extended) throw new Error('Extended Stele refused');
		mesh.geometry.dispose();
		mesh.geometry = buildFormGeometry(extended, generator.plane);
		expect(await world.install()).toMatchObject({ work: { occurrenceRecords: 1, blasBuilds: 1, tlasBuilds: 1 } });
		expect(witness().meshRevision).not.toBe(first.meshRevision);
	} finally {
		mesh.geometry.dispose();
		material.dispose();
	}
});
