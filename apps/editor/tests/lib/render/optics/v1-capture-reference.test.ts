/**
 * V1 · optical capture, exhaustive raycast reference, geometry admission and
 * lifecycle witnesses.
 *
 * The independent reference reads world-space triangles and intersects each
 * plane directly; it shares neither traversal nor triangle intersection with
 * the optical scene. The optical answers must agree with it, preserve original
 * face and material identity, continue past rejected coverage, enforce thin
 * media, masks, stand-ins and bounded leases, and expose uncertainty instead of
 * guessing.
 */
import {
	BackSide,
	Box3,
	BoxGeometry,
	BufferGeometry,
	DataTexture,
	DoubleSide,
	Float32BufferAttribute,
	FrontSide,
	Group,
	InterleavedBuffer,
	InterleavedBufferAttribute,
	Mesh,
	MeshBasicMaterial,
	MirroredRepeatWrapping,
	NearestFilter,
	PlaneGeometry,
	Ray,
	RepeatWrapping,
	Triangle,
	Vector3,
	type Object3D,
} from 'three';
import { bool } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { planCreateVoid } from '@portfolio/layout-core/room';
import type { SceneFormEntity } from '@portfolio/project-model/scene';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { opticalObjectIndex } from '$lib/render/bvh-adapter';
import { createSliceClipMask, createSliceClipUniforms } from '$lib/render/clip/slice-clip-mask';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { createRegionRepresentation } from '$lib/render/layout-region-representation';
import { boxEntry } from '$lib/render/optics/bounds';
import { createOpticalCapture, type CaptureLease } from '$lib/render/optics/capture';
import { MAX_OPTICAL_COVERAGE_BYTES } from '$lib/render/optics/coverage';
import { registerOpticalEntity, registerOpticalStandIn } from '$lib/render/optics/identity';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import { buildOccurrenceTree } from '$lib/render/optics/tlas';
import type { OpticalHit, Query, QueryResult } from '$lib/render/optics/types';
import { setOpticalPresentationHidden } from '$lib/render/render-layers';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { describeSceneRender } from '$lib/render/scene-render-description';
import { sceneFormSupport } from '$lib/render/scene-form-support';
import {
	box,
	slab,
	stackStoreys,
	storey,
} from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const epoch = (acceptance: number, source = acceptance, assets = 0) => ({
	project: 'v1',
	source,
	assets,
	acceptance,
});
const ray = (origin: Vec3, direction: Vec3 = [0, 0, -1], far?: number): Query => ({
	kind: 'nearest',
	ray: { origin, direction, far, mip: 0 },
});

function requireHit(result: QueryResult): OpticalHit {
	expect(result.status, JSON.stringify(result)).toBe('hit');
	if (result.status !== 'hit') throw new Error('No hit');
	return result.hit;
}

type ReferenceHit = {
	mesh: Mesh;
	distance: number;
	face: number;
	group: number;
	slot: number;
	barycentric: Vec3;
	side: 'front' | 'back';
};

/** Exhaustive plane-intersection reference over the drawn world triangles. */
function exhaustive(root: Object3D, origin: Vec3, direction: Vec3, far = Infinity, inclusive = false) {
	root.updateMatrixWorld(true);
	const o = new Vector3().fromArray(origin);
	const d = new Vector3().fromArray(direction).normalize();
	const hits: ReferenceHit[] = [];
	root.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh || !mesh.visible) return;
		const { index, drawRange, groups } = mesh.geometry;
		const position = mesh.geometry.getAttribute('position');
		const count = index?.count ?? position.count;
		const draws = Array.isArray(mesh.material) ? groups : [{ start: 0, count, materialIndex: 0 }];
		const reverse = mesh.matrixWorld.determinant() < 0 ? -1 : 1;
		draws.forEach((draw, group) => {
			const slot = draw.materialIndex ?? 0;
			const material = Array.isArray(mesh.material) ? mesh.material[slot] : mesh.material;
			if (!material?.visible) return;
			const end = Math.min(count, draw.start + draw.count, drawRange.start + drawRange.count);
			for (let i = Math.max(draw.start, drawRange.start); i + 2 < end; i += 3) {
				const vertex = (offset: number) =>
					new Vector3()
						.fromBufferAttribute(position, index?.getX(i + offset) ?? i + offset)
						.applyMatrix4(mesh.matrixWorld);
				const [a, b, c] = [vertex(0), vertex(1), vertex(2)];
				const n = b.clone().sub(a).cross(c.clone().sub(a));
				const denom = n.dot(d);
				if (!denom) continue;
				const front = denom * reverse < 0;
				if (front ? material.side === BackSide : material.side === FrontSide) continue;
				const distance = n.dot(a.clone().sub(o)) / denom;
				if (distance < 0 || (inclusive ? distance > far : distance >= far)) continue;
				const p = d.clone().multiplyScalar(distance).add(o);
				const area = (u: Vector3, v: Vector3) =>
					u.clone().sub(p).cross(v.clone().sub(p)).dot(n) / n.lengthSq();
				const barycentric: Vec3 = [area(b, c), area(c, a), area(a, b)];
				if (barycentric.some((value) => value < -1e-12)) continue;
				hits.push({
					mesh,
					distance,
					face: i / 3,
					group: Array.isArray(mesh.material) ? group : -1,
					slot,
					barycentric,
					side: front ? 'front' : 'back',
				});
			}
		});
	});
	return hits.sort((a, b) => a.distance - b.distance || a.group - b.group || a.face - b.face);
}

function triangleGeometry(depths: readonly number[]) {
	const geometry = new BufferGeometry();
	const points: number[] = [];
	depths.forEach((z) => points.push(0, 0, z, 1, 0, z, 0, 1, z));
	geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
	geometry.setIndex(points.filter((_, i) => i % 3 === 0).map((_, i) => i));
	return geometry;
}

function tagged(root: Group, name: string, mesh: Mesh) {
	registerOpticalEntity(mesh, name);
	root.add(mesh);
	return mesh;
}

function harness(root: Group) {
	const scene = new OpticalScene();
	const capture = createOpticalCapture();
	let lease: CaptureLease | null = null;
	async function accept(index: number, source = index, assets = 0) {
		const prepared = await capture([root], epoch(index, source, assets), lease);
		const result = scene.install(prepared.update);
		expect(result.status, JSON.stringify(result)).toBe('installed');
		if (result.status !== 'installed') throw new Error(result.reason);
		lease = prepared.lease;
		return { ...prepared, work: result.work };
	}
	return { accept, scene, query: (q: Query) => queryOpticalScene(scene, q) };
}

function steleEntity(): SceneFormEntity {
	const outline: [number, number, boolean][] = [
		[-0.12, 0, false],
		[0.12, 0, false],
		[0.13, 0.1, true],
		[0.06, 0.26, true],
		[0.1, 0.4, true],
		[0, 0.5, true],
		[-0.1, 0.38, true],
		[-0.06, 0.2, true],
		[-0.13, 0.08, true],
	];
	return {
		kind: 'form',
		id: 'v1-stele',
		name: 'Stele',
		position: [3.1, 0.9, 2.45],
		rotation: [0, 0, 0],
		materialId: 'stone-travertine',
		castShadow: true,
		receiveShadow: true,
		form: {
			generator: {
				kind: 'extrude',
				plane: 'elevation',
				extent: 0.16,
				outline: outline.map(([u, v, smooth], index) => ({ key: index + 1, u, v, smooth })),
				holes: [],
			},
			scale: [1, 1, 1],
			nextKey: outline.length + 1,
		},
	};
}

describe('V1 optical capture reference', () => {
	it('matches exhaustive world triangles for interleaved active draws, mirrored transforms and original identities', async () => {
		const root = new Group();
		const arrangement = triangleGeometry([0, -8, -1, -2, -4, -5, -6, -7, -3, -9, -12, -11]);
		const position = arrangement.getAttribute('position');
		const wires: number[] = [];
		for (let i = 0; i < position.count; i++)
			wires.push(99, position.getX(i), position.getY(i), position.getZ(i), (i % 3) * 0.25, (i % 3) * 0.5, -99);
		const interleaved = new InterleavedBuffer(new Float32Array(wires), 7);
		arrangement.setAttribute('position', new InterleavedBufferAttribute(interleaved, 3, 1));
		arrangement.setAttribute('uv1', new InterleavedBufferAttribute(interleaved, 2, 4));
		const indexBefore = arrangement.index!.array.slice();
		arrangement.setDrawRange(3, 30);
		arrangement.addGroup(0, 12, 0);
		arrangement.addGroup(6, 27, 1);
		arrangement.addGroup(33, 3, 2); // wholly outside drawRange
		const materials = [
			new MeshBasicMaterial(),
			new MeshBasicMaterial({ side: DoubleSide }),
			new MeshBasicMaterial(),
		];
		const positive = tagged(root, 'positive', new Mesh(arrangement, materials));
		const negative = tagged(root, 'negative', new Mesh(arrangement.clone(), materials));
		positive.position.set(4, 2, 5);
		positive.scale.set(2, 0.75, 1.5);
		negative.position.set(-3, 2, 3);
		negative.scale.set(-0.8, 2, 0.4);
		negative.rotation.set(0.12, -0.7, 0.27);
		const { accept, query } = harness(root);
		const { update, work } = await accept(0);
		expect(update.meshes).toHaveLength(1);
		expect(work.blasBuilds).toBe(2);
		expect(arrangement.index!.array).toEqual(indexBefore);
		const witnessed = new Set<number>();
		for (const mesh of [positive, negative]) {
			for (const side of [1, -1]) {
				for (const [x, y] of [[0.15, 0.35], [0.41, 0.13]]) {
					const origin = mesh.localToWorld(new Vector3(x!, y!, side === 1 ? 1 : -13)).toArray();
					const direction = new Vector3(0, 0, -side)
						.transformDirection(mesh.matrixWorld)
						.multiplyScalar(9)
						.toArray();
					const reference = exhaustive(root, origin, direction)[0]!;
					const actual = requireHit(query(ray(origin, direction)));
					expect(actual.distance).toBeCloseTo(reference.distance, 10);
					expect(actual.sourceTriangle).toBe(reference.face);
					expect(actual.groupIndex).toBe(reference.group);
					expect(actual.materialId).toBe(materials[reference.slot]!.uuid);
					expect(actual.side).toBe(reference.side);
					expect(actual.windingParity).toBe(mesh === negative ? -1 : 1);
					actual.barycentric.forEach((weight, i) =>
						expect(weight).toBeCloseTo(reference.barycentric[i]!, 10),
					);
					expect(actual.uv.uv1![0]).toBeCloseTo(
						0.25 * reference.barycentric[1] + 0.5 * reference.barycentric[2],
						10,
					);
					expect(actual.uv.uv1![0]).not.toBeCloseTo(
						0.25 * reference.barycentric[2] + 0.5 * reference.barycentric[1],
						4,
					);
					witnessed.add(reference.face);
				}
			}
		}
		expect(witnessed.size).toBeGreaterThan(1);
	});

	it('continues rejected coverage, keeps opaque coplanar groups, and marks unready pixels', async () => {
		const root = new Group();
		const geometry = triangleGeometry([-1, -2, -3]);
		const maskCoordinates = new Float32BufferAttribute(
			Array.from({ length: 9 }).flatMap(() => [0.25, 0.25]),
			2,
		);
		geometry.setAttribute('uv1', maskCoordinates);
		geometry.setAttribute(
			'color',
			new Float32BufferAttribute(Array.from({ length: 9 }).flatMap(() => [1, 1, 1, 0.5]), 4),
		);
		geometry.addGroup(0, 3, 0);
		geometry.addGroup(3, 3, 0);
		geometry.addGroup(3, 3, 1);
		geometry.addGroup(6, 3, 2);
		const texels = new Uint8Array([
			128, 8, 255, 128, 255, 255, 255, 255, 255, 0, 255, 0, 255, 64, 255, 64,
		]);
		const map = new DataTexture(texels, 2, 2);
		map.channel = 1;
		map.wrapS = RepeatWrapping;
		map.wrapT = MirroredRepeatWrapping;
		map.offset.set(1, 1);
		map.flipY = true;
		map.magFilter = NearestFilter;
		const opacity = 0.5 * (128 / 255) ** 2;
		const mask = new MeshBasicMaterial({
			map,
			alphaMap: map,
			alphaTest: opacity,
			vertexColors: true,
			side: DoubleSide,
		});
		tagged(
			root,
			'slat',
			new Mesh(geometry, [mask, new MeshBasicMaterial({ side: DoubleSide }), new MeshBasicMaterial({ side: BackSide })]),
		);
		const { accept, query } = harness(root);
		const first = await accept(0);
		expect(first.work.textureBytes).toBe(8);
		const q = ray([0.2, 0.3, 0]);
		expect(requireHit(query(q))).toMatchObject({ distance: 2, sourceTriangle: 1, groupIndex: 2 });
		mask.alphaTest = opacity - 0.001;
		await accept(1);
		expect(requireHit(query(q))).toMatchObject({
			distance: 1,
			groupIndex: 0,
			coverage: { opacity },
		});
		mask.alphaTest = opacity + 0.001;
		await accept(2);
		expect(requireHit(query(q)).distance).toBe(2);
		mask.map = map.clone();
		mask.map.image = { width: 0, height: 0, data: null };
		await accept(3, 2, 1);
		expect(query(q)).toMatchObject({ status: 'uncertain', reason: 'unavailable-coverage' });
	});

	it('reports exact self-hit, lets a bounded restart retain the next face, and refuses an invalid transform', async () => {
		const root = new Group();
		const geometry = triangleGeometry([0, -0.000002]);
		const mesh = tagged(root, 'thin', new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide })));
		mesh.position.set(10000, 20, 10);
		const { accept, query, scene } = harness(root);
		const { update } = await accept(0);
		const origin: Vec3 = [10000.2, 20.3, 10];
		const onSurface = requireHit(query(ray(origin, [0, 0, -1])));
		expect(onSurface.distance).toBe(0);
		const restart = requireHit(
			query({ kind: 'nearest', ray: { origin, direction: [0, 0, -1], from: onSurface, mip: 0 } }),
		);
		expect(restart.sourceTriangle).toBe(1);
		expect(restart.distance).toBeCloseTo(0.000002, 8);
		expect(query(ray(origin, [1, 0, 0]))).toMatchObject({
			status: 'uncertain',
			reason: 'grazing-coplanar-ray',
		});
		const grazingOrigin: Vec3 = [10000.2, 20.3, 10 + 1e-8];
		expect(requireHit(query(ray(grazingOrigin, [1, 0, -1e-7]))).distance).toBeCloseTo(
			exhaustive(root, grazingOrigin, [1, 0, -1e-7])[0]!.distance,
			8,
		);
		expect(
			scene.install({
				...update,
				epoch: epoch(1),
				moved: [],
				changed: update.changed.map((entry) => ({ ...entry, world: new Array<number>(16).fill(0) })),
			}),
		).toMatchObject({ status: 'refused', reason: 'invalid-transform' });
		expect(scene.current(epoch(0))).toBe(false);
	});

	it('labels a sampled mesh tangent separately from a synthetic orthonormal axis', async () => {
		const root = new Group();
		const geometry = triangleGeometry([-1]);
		const material = new MeshBasicMaterial();
		const mesh = tagged(root, 'basis', new Mesh(geometry, material));
		mesh.scale.x = -1;
		const { accept, query } = harness(root);
		const input = ray([-0.25, 0.25, 0]);
		try {
			await accept(0);
			const synthetic = requireHit(query(input)).shading;
			expect(synthetic.basis).toMatchObject({ kind: 'sampling' });
			if (synthetic.basis.kind !== 'sampling') throw new Error('Unlabelled sampling basis');
			const axis = new Vector3(...synthetic.basis.axis);
			expect(axis.length()).toBeCloseTo(1, 12);
			expect(axis.dot(new Vector3(...synthetic.normal))).toBeCloseTo(0, 12);
			expect(synthetic.basis).not.toHaveProperty('tangent');

			geometry.setAttribute(
				'tangent',
				new Float32BufferAttribute([0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, -1], 4),
			);
			await accept(1);
			expect(requireHit(query(input)).shading.basis).toEqual({
				kind: 'mesh-tangent',
				tangent: [0, 1, 0],
				parity: 1,
			});

			// A degenerate mesh tangent parallel to the normal cannot establish a material basis.
			geometry.setAttribute(
				'tangent',
				new Float32BufferAttribute([0, 0, 1, -1, 0, 0, 1, -1, 0, 0, 1, -1], 4),
			);
			await accept(2);
			expect(requireHit(query(input)).shading.basis.kind).toBe('sampling');
		} finally {
			geometry.dispose();
			material.dispose();
		}
	});

	it('traces the evaluated void, soffit and physical top with original face ownership', async () => {
		const baseline = {
			...stackStoreys(storey('ground', 0, 3, 8), storey('upper', 4, 3, 8)),
			regions: [slab('slab', 'upper', 'floor', 0, box(0, 0, 12, 8))],
		};
		const cut = planCreateVoid({
			baseline,
			capture: captureFor('v1-void-cut'),
			intent: {
				levelId: 'upper',
				contour: { center: [6, 4], width: 2.5, depth: 2.25, rotation: 0.2 },
				cuts: ['slab'],
				span: { bottom: -0.3, top: 0.05 },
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
			const { accept, query } = harness(root);
			const { update } = await accept(0);
			expect(update.unqualified).toEqual([]);
			const up: Vec3 = [0, 1, 0];
			expect(query(ray([6, 3.5, 4], up, 1))).toMatchObject({ status: 'clear' });
			const probes = [
				{ origin: [3.1, 3.5, 4.2] as Vec3, dir: up },
				{ origin: [3.1, 4.5, 4.2] as Vec3, dir: [0, -1, 0] as Vec3 },
				{ origin: [6, 3.85, 4] as Vec3, dir: [1, 0, 0] as Vec3 },
			];
			for (const { origin, dir } of probes) {
				const expected = exhaustive(root, origin, dir, 2)[0];
				expect(expected, JSON.stringify({ origin, dir })).toBeDefined();
				const actual = query(ray(origin, dir, 2));
				expect(actual).toMatchObject({
					status: 'hit',
					hit: { sourceTriangle: expected!.face, identity: { id: 'slab' } },
				});
				if (actual.status !== 'hit') throw new Error('Expected region hit');
				expect(actual.hit.distance).toBeCloseTo(expected!.distance, 8);
				expect(actual.hit.localRole).toBe(
					(expected!.mesh.geometry.userData.physicalSurfaceRoles as readonly string[])[expected!.face],
				);
				if (dir[0] === 1) expect(actual.hit.localRole).toMatch(/revision-local:region:slab:edge:void:/);
			}
		} finally {
			representation.dispose();
			materials.dispose();
		}
	});

	it('preserves a native form role through rigid motion and rebuilds on extent change', async () => {
		const stele = steleEntity();
		const empty = { entities: [], objects: [], materials: [], textures: [] };
		const accepted = { ...empty, entities: [stele] };
		expect(describeSceneRender(empty)).toMatchObject({ items: [] });
		expect(describeSceneRender(accepted)).toMatchObject({ items: [], unrealizedBodies: [stele.id] });
		const realized = describeSceneRender(accepted, sceneFormSupport);
		expect(realized.unrealizedBodies).toBeUndefined();
		expect(realized.items).toMatchObject([{ id: stele.id, geometry: { kind: 'form' } }]);

		const { form } = stele;
		const generator = form.generator;
		if (generator.kind !== 'extrude') throw new Error('Expected extrude generator');
		const native = evaluateFormMesh(form);
		if (!native) throw new Error('Native form refused');
		const root = new Group();
		const material = new MeshBasicMaterial();
		const mesh = new Mesh(buildFormGeometry(native, generator.plane), material);
		registerOpticalEntity(mesh, stele.id);
		root.add(mesh);
		const { accept, query } = harness(root);

		function witness() {
			root.updateMatrixWorld(true);
			const attr = mesh.geometry.getAttribute('position');
			const indices = mesh.geometry.index!;
			let area = 0;
			const face = new Triangle();
			for (let i = 0; i < indices.count; i += 3) {
				const point = (k: number) =>
					new Vector3()
						.fromBufferAttribute(attr, indices.getX(i + k))
						.applyMatrix4(mesh.matrixWorld);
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
			const result = query(ray(origin, direction, 0.01));
			expect(result).toMatchObject({
				status: 'hit',
				hit: {
					sourceTriangle: expected!.face,
					localRole: (mesh.geometry.userData.formRegions as readonly string[])[expected!.face],
					identity: { id: stele.id },
				},
			});
			if (result.status !== 'hit') throw new Error('Moved native hit lost');
			expect(result.hit.distance).toBeCloseTo(expected!.distance, 10);
			return result.hit;
		}

		try {
			await accept(0);
			const first = witness();
			mesh.position.set(2, 1, 4);
			mesh.rotation.y = 0.71;
			expect(await accept(1)).toMatchObject({
				work: { occurrenceRecords: 1, blasBuilds: 0, tlasBuilds: 0 },
			});
			expect(witness().instancePath).toBe(first.instancePath);
			const extended = evaluateFormMesh({
				...form,
				generator: { ...generator, extent: generator.extent * 1.5 },
			});
			if (!extended) throw new Error('Extended form refused');
			mesh.geometry.dispose();
			mesh.geometry = buildFormGeometry(extended, generator.plane);
			expect(await accept(2)).toMatchObject({
				work: { occurrenceRecords: 1, blasBuilds: 1, tlasBuilds: 1 },
			});
			expect(witness().meshRevision).not.toBe(first.meshRevision);
		} finally {
			mesh.geometry.dispose();
			material.dispose();
		}
	});

	it('multiplies admitted thin-sheet transmission and refuses thick glass', async () => {
		const root = new Group();
		const material = new MeshBasicMaterial({ side: DoubleSide });
		tagged(root, 'sheet-a', new Mesh(triangleGeometry([-1]), material));
		tagged(root, 'sheet-b', new Mesh(triangleGeometry([-2]), material));
		const { scene, accept, query } = harness(root);
		const initial = await accept(0);
		const sheet = initial.update.materials[0]!;
		expect(
			scene.install({
				...initial.update,
				epoch: epoch(1),
				materials: [{ ...sheet, surface: { kind: 'thin-sheet', transmission: [12 / 13, 0.5, 1], roughness: 0 } }],
			}).status,
		).toBe('installed');
		const segment: Query = {
			kind: 'segment',
			start: [0.1, 0.2, 0],
			end: [0.1, 0.2, -3],
			mip: 0,
			extinction: [0.1, 0.2, 0],
		};
		const attenuated = query(segment);
		expect(attenuated).toMatchObject({ status: 'segment', termination: 'endpoint', hit: null });
		if (attenuated.status !== 'segment') throw new Error('Expected attenuation');
		expect(attenuated.transmission[0]).toBeCloseTo((12 / 13) ** 2 * Math.exp(-0.3), 12);
		expect(attenuated.transmission[1]).toBeCloseTo(0.25 * Math.exp(-0.6), 12);
		expect(
			query({ kind: 'incident', ray: { origin: [0.1, 0.2, 0], direction: [0, 0, -1], mip: 0 } }),
		).toMatchObject({ termination: 'environment', transmission: [(12 / 13) ** 2, 0.25, 1] });
		expect(
			scene.install({
				...initial.update,
				epoch: epoch(2, 0, 1),
				materials: [{ ...sheet, surface: { kind: 'unsupported', reason: 'unclosed-volume' } }],
			}).status,
		).toBe('installed');
		expect(query(segment)).toMatchObject({ status: 'uncertain', reason: 'unclosed-volume' });
	});

	it('preserves session-only masks and refuses unsupported masks and stand-ins', async () => {
		const root = new Group();
		const material = new MeshBasicNodeMaterial();
		const mesh = tagged(root, 'screen', new Mesh(triangleGeometry([-1]), material));
		const uniforms = createSliceClipUniforms();
		uniforms.levelTopY.value = -10;
		material.maskNode = createSliceClipMask(uniforms).colour as typeof material.maskNode;
		const { accept, query } = harness(root);
		await accept(0);
		const eye = ray([0.2, 0.23, 0]);
		expect(requireHit(query(eye)).distance).toBe(1);
		const reverse: Query = {
			kind: 'nearest',
			ray: { origin: [0.2, 0.23, -2], direction: [0, 0, 1], mip: 0, blockBackfaces: true },
		};
		expect(requireHit(query(reverse))).toMatchObject({ side: 'back', receives: false, normal: [0, 0, 1] });
		expect(query(ray([0.2, 0.23, -2], [0, 0, 1])).status).toBe('clear');
		material.maskNode = bool(false) as typeof material.maskNode;
		await accept(1);
		expect(query(eye)).toMatchObject({ status: 'uncertain', reason: 'unsupported-material' });
		registerOpticalStandIn(mesh);
		await accept(2, 1, 1);
		expect(query(ray([50, 50, 0]))).toMatchObject({
			status: 'uncertain',
			reason: expect.stringContaining('unbounded-participant'),
		});
	});

	it('clips finite endpoints, moves narrow thin geometry by refit, and retires hidden and removed leases', async () => {
		const root = new Group();
		const wall = new BoxGeometry(0.499, 1, 0.000005);
		const solid = new MeshBasicMaterial();
		const left = tagged(root, 'left', new Mesh(wall, solid));
		const right = tagged(root, 'right', new Mesh(wall.clone(), solid));
		left.position.set(-0.2505, 0, -10);
		right.position.set(0.2505, 0, -10);
		const shutter = tagged(root, 'shutter', new Mesh(new BoxGeometry(0.008, 1, 0.000005), solid));
		shutter.position.z = -11;
		for (let i = 0; i < 48; i++) {
			const repeated = tagged(root, 'repeat-' + i, new Mesh(wall, solid));
			repeated.position.set(2 + i, 0, -10);
		}
		const { accept, query, scene } = harness(root);
		const before = await accept(0);
		expect(before.work.blasBuilds).toBe(2);
		const remote: Vec3 = [0.0001, 0.12, 0];
		const next = ray(remote);
		const face = requireHit(query(next));
		expect(face.identity?.id).toBe('shutter');
		expect(query(ray(remote, [0, 0, -1], face.distance)).status).toBe('clear');
		expect(exhaustive(root, remote, [0, 0, -1], face.distance + 1e-11, true)).not.toHaveLength(0);
		expect(query(ray(remote, [0, 0, -1], face.distance + 1e-8)).status).toBe('hit');
		expect(query({ kind: 'segment', start: remote, end: remote, mip: 0 })).toMatchObject({
			hit: null,
			transmission: [1, 1, 1],
		});
		expect(
			query({ kind: 'nearest', ray: { origin: remote, direction: [0, 0, -1], mip: 0, maxTriangleTests: 0 } }),
		).toMatchObject({ status: 'uncertain', reason: 'traversal-exhausted' });
		shutter.position.x = 0.08;
		const moved = await accept(1);
		expect(moved.update.meshes).toHaveLength(0);
		expect(moved.update.changed).toHaveLength(0);
		expect(moved.update.moved).toHaveLength(1);
		expect(moved.work).toMatchObject({
			occurrenceRecords: 1,
			blasBuilds: 0,
			tlasBuilds: 0,
			meshUploadBytes: 0,
			textureUploadBytes: 0,
		});
		expect(moved.work.nodesRefit).toBeGreaterThan(0);
		expect(moved.work.nodesRefit).toBeLessThan(moved.work.tlasNodes / 4);
		expect(query(next).status).toBe('clear');
		expect(requireHit(query(ray([0.005, 0.12, 0]))).identity?.id).toBe('right');
		setOpticalPresentationHidden(right, true);
		await accept(2);
		expect(requireHit(query(ray([0.005, 0.12, 0]))).identity?.id).toBe('right');
		shutter.removeFromParent();
		const removed = await accept(3);
		expect(removed.work).toMatchObject({ removedRecords: 1, tlasBuilds: 1 });
		expect(removed.work.geometryBytes).toBeLessThan(before.work.geometryBytes);
		expect(scene.install(before.update).status).toBe('superseded');
		expect(scene.current(epoch(0))).toBe(false);
	});

	it('rebuilds the TLAS when retained topology has twice its initial cost', async () => {
		const root = new Group();
		const geometry = new BoxGeometry(0.06, 0.06, 0.06);
		const material = new MeshBasicMaterial();
		const slats = Array.from({ length: 64 }, (_, i) => {
			const mesh = tagged(root, 'slat-' + i, new Mesh(geometry, material));
			mesh.position.set(i / 2, 0, -2);
			return mesh;
		});
		const { accept, query } = harness(root);
		const first = await accept(0);
		for (const [i, mesh] of slats.entries()) mesh.position.x = ((i * 29) % 64) / 2;
		const moved = await accept(1);
		expect(moved.work).toMatchObject({ tlasBuilds: 1, blasBuilds: 0, meshUploadBytes: 0 });
		expect(moved.work.nodesRefit).toBeGreaterThan(first.work.tlasNodes / 2);
		expect(moved.work.tlasCost).toBeCloseTo(first.work.tlasCost, 9);
		expect(requireHit(query(ray([0.01, 0.015, 0]))).identity?.id).toBe('slat-0');
	});

	it('charges shared decoded planes once and refuses the same coverage overage cold or warm', async () => {
		const root = new Group();
		const geometry = new PlaneGeometry();
		const plane = (width: number) => new DataTexture(new Uint8Array(width * 1024 * 4).fill(255), width, 1024);
		const large = plane(768);
		const alias = large.clone();
		alias.offset.x = 0.25;
		const small = plane(256);
		const extra = plane(256);
		const draw = (map: DataTexture) => new Mesh(geometry, new MeshBasicMaterial({ map, alphaTest: 0.5 }));
		const first = draw(large);
		const sharedView = draw(alias);
		const second = draw(small);
		const excess = draw(extra);
		const capture = createOpticalCapture();
		const worker = new OpticalScene();
		let lease: CaptureLease | null = null;
		let acceptance = 0;
		async function install() {
			const prepared = await capture([root], epoch(acceptance++), lease);
			const result = worker.install(structuredClone(prepared.update));
			expect(result.status, JSON.stringify(result)).toBe('installed');
			if (result.status !== 'installed') throw new Error(result.reason);
			lease = prepared.lease;
			return result.work;
		}
		try {
			root.add(first);
			expect(await install()).toMatchObject({ textureBytes: 786_432, textureUploadBytes: 786_432 });
			root.add(sharedView);
			expect(await install()).toMatchObject({ textureBytes: 786_432 });
			root.add(second);
			expect(await install()).toMatchObject({
				textureBytes: MAX_OPTICAL_COVERAGE_BYTES,
				textureUploadBytes: 262_144,
			});
			const cold = await createOpticalCapture()([root], epoch(0), null);
			expect(new OpticalScene().install(structuredClone(cold.update))).toMatchObject({
				status: 'installed',
				work: { textureBytes: MAX_OPTICAL_COVERAGE_BYTES },
			});
			root.add(excess);
			await expect(capture([root], epoch(acceptance++), lease)).rejects.toThrow('optical-coverage-budget');
			await expect(createOpticalCapture()([root], epoch(0), null)).rejects.toThrow('optical-coverage-budget');
			root.remove(first, excess);
			expect(await install()).toMatchObject({
				textureBytes: MAX_OPTICAL_COVERAGE_BYTES,
				textureUploadBytes: 0,
			});
			root.remove(sharedView).add(excess);
			expect(await install()).toMatchObject({ textureBytes: 524_288, textureUploadBytes: 262_144 });
			root.remove(second, excess);
			expect(await install()).toMatchObject({ textureBytes: 0, textureUploadBytes: 0 });
			root.add(first);
			expect(await install()).toMatchObject({ textureBytes: 786_432, textureUploadBytes: 786_432 });
		} finally {
			geometry.dispose();
			for (const mesh of [first, sharedView, second, excess]) mesh.material.dispose();
			for (const texture of [large, alias, small, extra]) texture.dispose();
		}
	});

	it('prefers occurrence-granularity traversal and rigid-motion refit over full ObjectBVH refit', () => {
		const entries = Array.from({ length: 192 }, (_, index) => {
			const x = (index % 48) * 0.27;
			const z = -(Math.floor(index / 48) + 1) * 4;
			return {
				path: String(index),
				bounds: new Box3(new Vector3(x, 0, z - 0.01), new Vector3(x + 0.08, 2.2, z)),
			};
		});
		const rays = Array.from(
			{ length: 512 },
			(_, index) =>
				new Ray(
					new Vector3((index % 131) * 0.1, 0.025 + ((index * 7) % 12) * 0.21, 0),
					new Vector3((((index * 23) % 37) - 18) * 0.013, 0, -1).normalize(),
				),
		);
		const changed = [
			{ path: '25', bounds: entries[25]!.bounds.clone().translate(new Vector3(0.13, 0, 0)) },
		];
		const added = {
			path: 'added',
			bounds: new Box3(new Vector3(5, 0, -17), new Vector3(5.3, 3, -16)),
		};

		function compare(kind: 'local' | 'object') {
			const index = kind === 'local' ? buildOccurrenceTree(entries) : opticalObjectIndex(entries);
			const refitNodes = index.refit(changed);
			const replacement = entries.map((entry) => (entry.path === '25' ? changed[0]! : entry));
			const lookup = new Map(replacement.map(({ path, bounds }) => [path, bounds]));
			const expected = rays.map((ray) =>
				replacement
					.filter(({ bounds }) => boxEntry(bounds, ray, 0, 20) < Infinity)
					.map(({ path }) => path)
					.sort(),
			);
			let boxTests = 0;
			let candidates = 0;
			const casts = rays.map((ray) => {
				const hits: string[] = [];
				const visit = (path: string) => {
					candidates++;
					if (boxEntry(lookup.get(path)!, ray, 0, 20) < Infinity) hits.push(path);
					return false;
				};
				if ('cost' in index) boxTests += index.cast(ray, 0, () => 20, visit);
				else
					index.cast((box) => {
						boxTests++;
						return boxEntry(box, ray, 0, 20) < Infinity;
					}, visit);
				return hits.sort();
			});
			expect(casts).toEqual(expected);
			const totalNodes = index.nodes;
			const rebuilt =
				kind === 'local'
					? buildOccurrenceTree([...replacement, added])
					: opticalObjectIndex([...replacement, added]);
			expect(rebuilt.nodes).toBeGreaterThan(totalNodes);
			return { kind, refitNodes, totalNodes, boxTests, candidates };
		}

		const local = compare('local');
		const object = compare('object');
		expect(local.candidates).toBe(object.candidates);
		expect(local.candidates).toBeGreaterThan(0);
		expect(local.boxTests).toBeGreaterThan(0);
		// A rigid move dirties only its ancestor path; ObjectBVH refits every node.
		expect(local.refitNodes).toBeGreaterThan(0);
		expect(local.refitNodes).toBeLessThan(local.totalNodes);
		expect(object.refitNodes).toBe(object.totalNodes);
	});
});
