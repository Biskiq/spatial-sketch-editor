import { bool } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { createSliceClipMask, createSliceClipUniforms } from '$lib/render/clip/slice-clip-mask';
import {
	BackSide, BoxGeometry, BufferGeometry, DataTexture, DoubleSide, Float32BufferAttribute,
	Group, InterleavedBuffer, InterleavedBufferAttribute, Mesh, MeshBasicMaterial,
	MirroredRepeatWrapping, NearestFilter, RepeatWrapping, Vector3,
} from 'three';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { createOpticalCapture, type CaptureLease } from '$lib/render/optics/capture';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OpticalHit, Query, QueryResult } from '$lib/render/optics/types';
import { registerOpticalEntity, registerOpticalStandIn } from '$lib/render/optics/identity';
import { setOpticalPresentationHidden } from '$lib/render/render-layers';
import { evaluateWorld } from '../l0-laboratory/world';
import { buildFixture } from '../l0-laboratory/fixtures';
import { exhaustive } from './reference';

const epoch = (acceptance: number, source = acceptance, assets = 0) => ({ project: 'v1', source, assets, acceptance });
const ray = (origin: Vec3, direction: Vec3 = [0, 0, -1], far?: number): Query => ({
	kind: 'nearest', ray: { origin, direction, far, mip: 0 },
});
function requireHit(result: QueryResult): OpticalHit {
	expect(result.status, JSON.stringify(result)).toBe('hit');
	if (result.status !== 'hit') throw new Error('No hit');
	return result.hit;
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

describe('V1 optical geometry', () => {
	it('matches independent world triangles for interleaved active draws, mirrored transforms and original identities', async () => {
		const root = new Group();
		const arrangement = triangleGeometry([0, -8, -1, -2, -4, -5, -6, -7, -3, -9, -12, -11]);
		const position = arrangement.getAttribute('position');
		const wires: number[] = [];
		for (let i = 0; i < position.count; i++) wires.push(99, position.getX(i), position.getY(i), position.getZ(i), (i % 3) * 0.25, (i % 3) * 0.5, -99);
		const interleaved = new InterleavedBuffer(new Float32Array(wires), 7);
		arrangement.setAttribute('position', new InterleavedBufferAttribute(interleaved, 3, 1));
		arrangement.setAttribute('uv1', new InterleavedBufferAttribute(interleaved, 2, 4));
		const indexBefore = arrangement.index!.array.slice();
		arrangement.setDrawRange(3, 30);
		arrangement.addGroup(0, 12, 0);
		arrangement.addGroup(6, 27, 1);
		arrangement.addGroup(33, 3, 2); // wholly outside drawRange
		const materials = [new MeshBasicMaterial(), new MeshBasicMaterial({ side: DoubleSide }), new MeshBasicMaterial()];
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
				for (const [x, y] of [[0.15, 0.35], [0.41, 0.13], [0.3, 0.52]]) {
					const origin = mesh.localToWorld(new Vector3(x, y, side === 1 ? 1 : -13)).toArray();
					const direction = new Vector3(0, 0, -side).transformDirection(mesh.matrixWorld).multiplyScalar(9).toArray();
					const candidates = exhaustive(root, origin, direction);
					const reference = candidates[0]!;
					const actual = requireHit(query(ray(origin, direction)));
					expect(actual.distance).toBeCloseTo(reference.distance, 10);
					expect(actual.sourceTriangle).toBe(reference.face);
					expect(actual.groupIndex).toBe(reference.group);
					expect(actual.materialId).toBe(materials[reference.slot]!.uuid);
					expect(actual.side).toBe(reference.side);
					expect(actual.windingParity).toBe(mesh === negative ? -1 : 1);
					actual.barycentric.forEach((w, i) => expect(w).toBeCloseTo(reference.barycentric[i]!, 10));
					expect(actual.uv.uv1![0]).toBeCloseTo(0.25 * reference.barycentric[1] + 0.5 * reference.barycentric[2], 10);
					expect(actual.uv.uv1![0]).not.toBeCloseTo(0.25 * reference.barycentric[2] + 0.5 * reference.barycentric[1], 4);
					witnessed.add(reference.face);
				}
			}
		}
		expect(witnessed.size).toBeGreaterThan(1);
	});

	it('continues rejected coverage, keeps opaque coplanar groups, and marks unready pixels', async () => {
		const root = new Group();
		const geometry = triangleGeometry([-1, -2, -3]);
		geometry.setAttribute('uv1', new Float32BufferAttribute(Array.from({ length: 9 }).flatMap(() => [0.25, 0.25]), 2));
		geometry.setAttribute('color', new Float32BufferAttribute(Array.from({ length: 9 }).flatMap(() => [1, 1, 1, 0.5]), 4));
		geometry.addGroup(0, 3, 0);
		geometry.addGroup(3, 3, 0);
		geometry.addGroup(3, 3, 1);
		geometry.addGroup(6, 3, 2);
		const texels = new Uint8Array([128, 8, 255, 128, 255, 255, 255, 255, 255, 0, 255, 0, 255, 64, 255, 64]);
		const map = new DataTexture(texels, 2, 2);
		map.channel = 1;
		map.wrapS = RepeatWrapping;
		map.wrapT = MirroredRepeatWrapping;
		map.offset.set(1, 1);
		map.flipY = true;
		map.magFilter = NearestFilter;
		const opacity = 0.5 * (128 / 255) ** 2;
		const mask = new MeshBasicMaterial({ map, alphaMap: map, alphaTest: opacity, vertexColors: true, side: DoubleSide });
		const solid = new MeshBasicMaterial({ side: DoubleSide });
		const back = new MeshBasicMaterial({ side: BackSide });
		tagged(root, 'slat', new Mesh(geometry, [mask, solid, back]));
		const { accept, query } = harness(root);
		const first = await accept(0);
		expect(first.work.textureBytes).toBe(8);
		const q = ray([0.2, 0.3, 0]);
		expect(requireHit(query(q))).toMatchObject({ distance: 2, sourceTriangle: 1, groupIndex: 2 });
		mask.alphaTest = opacity - 0.001;
		await accept(1);
		expect(requireHit(query(q))).toMatchObject({ distance: 1, groupIndex: 0, coverage: { opacity } });
		mask.alphaTest = opacity + 0.001;
		await accept(2);
		expect(requireHit(query(q)).distance).toBe(2);
		mask.map = map.clone();
		mask.map.image = { width: 0, height: 0, data: null };
		await accept(3, 2, 1);
		expect(query(q)).toMatchObject({ status: 'uncertain', reason: 'unavailable-coverage' });
	});

	it('clips finite endpoints, protects narrow and thin geometry, and retires the shutter lease', async () => {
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
		expect(query({ kind: 'segment', start: remote, end: remote, mip: 0 })).toMatchObject({ hit: null, transmission: [1, 1, 1] });
		expect(query({ kind: 'nearest', ray: { origin: remote, direction: [0, 0, -1], mip: 0, maxTriangleTests: 0 } }))
			.toMatchObject({ status: 'uncertain', reason: 'traversal-exhausted' });
		shutter.position.x = 0.08;
		const moved = await accept(1);
		expect(moved.update.meshes).toHaveLength(0);
		expect(moved.update.changed).toHaveLength(0);
		expect(moved.update.moved).toHaveLength(1);
		expect(moved.work).toMatchObject({ occurrenceRecords: 1, blasBuilds: 0, tlasBuilds: 0, meshUploadBytes: 0, textureUploadBytes: 0 });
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

	it('preserves session-only masks and refuses unknown discard and pending geometry', async () => {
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
		const reverse: Query = { kind: 'nearest', ray: {
			origin: [0.2, 0.23, -2], direction: [0, 0, 1], mip: 0, blockBackfaces: true,
		} };
		expect(requireHit(query(reverse))).toMatchObject({ side: 'back', receives: false, normal: [0, 0, 1] });
		expect(query(ray([0.2, 0.23, -2], [0, 0, 1])).status).toBe('clear');
		material.maskNode = bool(false) as typeof material.maskNode;
		await accept(1);
		expect(query(eye)).toMatchObject({ status: 'uncertain', reason: 'unsupported-material' });
		registerOpticalStandIn(mesh);
		await accept(2, 1, 1);
		expect(query(ray([50, 50, 0]))).toMatchObject({ status: 'uncertain', reason: expect.stringContaining('unbounded-participant') });
	});

	it('multiplies admitted thin-sheet and homogeneous transmission and refuses thick glass', async () => {
		const root = new Group();
		const material = new MeshBasicMaterial({ side: DoubleSide });
		tagged(root, 'sheet-a', new Mesh(triangleGeometry([-1]), material));
		tagged(root, 'sheet-b', new Mesh(triangleGeometry([-2]), material));
		const { scene, accept, query } = harness(root);
		const initial = await accept(0);
		const sheet = initial.update.materials[0]!;
		expect(scene.install({ ...initial.update, epoch: epoch(1), materials: [
			{ ...sheet, surface: { kind: 'thin-sheet', transmission: [12 / 13, 0.5, 1] } },
		] }).status).toBe('installed');
		const segment: Query = { kind: 'segment', start: [0.1, 0.2, 0], end: [0.1, 0.2, -3], mip: 0, extinction: [0.1, 0.2, 0] };
		const attenuated = query(segment);
		expect(attenuated).toMatchObject({ status: 'segment', termination: 'endpoint', hit: null });
		if (attenuated.status !== 'segment') throw new Error('Expected attenuation');
		expect(attenuated.transmission[0]).toBeCloseTo((12 / 13) ** 2 * Math.exp(-0.3), 12);
		expect(attenuated.transmission[1]).toBeCloseTo(0.25 * Math.exp(-0.6), 12);
		expect(query({ kind: 'incident', ray: { origin: [0.1, 0.2, 0], direction: [0, 0, -1], mip: 0 } }))
			.toMatchObject({ termination: 'environment', transmission: [(12 / 13) ** 2, 0.25, 1] });
		expect(scene.install({ ...initial.update, epoch: epoch(2, 0, 1), materials: [
			{ ...sheet, surface: { kind: 'unsupported', reason: 'unclosed-volume' } },
		] }).status).toBe('installed');
		expect(query(segment)).toMatchObject({ status: 'uncertain', reason: 'unclosed-volume' });
	});

	it('matches L0 Study and sealed-room emitted physical participants', async () => {
		let hits = 0;
		let clear = 0;
		for (const fixture of ['lf1-study', 'sealed-room'] as const) {
			const { root } = await evaluateWorld((await buildFixture(fixture)).project);
			const { accept, query } = harness(root);
			const installed = await accept(0);
			expect(installed.update.unqualified).toEqual([]);
			for (const y of [0.34, 1.2, 2.29, 3.4, 5.5]) {
				for (const x of [-3.13, -1.71, 0.124, 1.27, 3.11]) {
					for (const direction of [[0, -1, -0.3], [0, 0, -1], [0.21, 0, 1]] as Vec3[]) {
						const origin: Vec3 = [x, y, 0.21];
						const actual = query(ray(origin, direction, 30));
						const expected = exhaustive(root, origin, direction, 30)[0];
						if (expected) {
							const candidate = requireHit(actual);
							expect(Math.abs(candidate.distance - expected.distance)).toBeLessThan(1e-7);
							expect(candidate.materialId).toBe((Array.isArray(expected.mesh.material) ? expected.mesh.material[expected.slot] : expected.mesh.material)!.uuid);
							hits++;
						} else {
							expect(actual.status, JSON.stringify(actual)).toBe('clear');
							clear++;
						}
					}
				}
			}
		}
		expect(hits).toBeGreaterThan(20);
		expect(clear).toBeGreaterThan(20);
	});

	it('reports exact self-hit and lets a bounded restart retain a closely spaced next face', async () => {
		const root = new Group();
		const geometry = triangleGeometry([0, -0.000002]);
		const material = new MeshBasicMaterial({ side: DoubleSide });
		const mesh = tagged(root, 'thin', new Mesh(geometry, material));
		mesh.position.set(10000, 20, 10);
		const { accept, query, scene } = harness(root);
		const { update } = await accept(0);
		const origin: Vec3 = [10000.2, 20.3, 10];
		const onSurface = requireHit(query(ray(origin, [0, 0, -1])));
		expect(onSurface.distance).toBe(0);
		const restart = requireHit(query({ kind: 'nearest', ray: { origin, direction: [0, 0, -1], from: onSurface, mip: 0 } }));
		expect(restart.sourceTriangle).toBe(1);
		expect(restart.distance).toBeCloseTo(0.000002, 8);
		expect(query(ray(origin, [1, 0, 0]))).toMatchObject({ status: 'uncertain', reason: 'grazing-coplanar-ray' });
		const grazingOrigin: Vec3 = [10000.2, 20.3, 10 + 1e-8];
		const grazing = requireHit(query(ray(grazingOrigin, [1, 0, -1e-7])));
		expect(grazing.distance).toBeCloseTo(exhaustive(root, grazingOrigin, [1, 0, -1e-7])[0]!.distance, 8);
		expect(scene.install({ ...update, epoch: epoch(1), moved: [],
			changed: update.changed.map((entry) => ({ ...entry, world: new Array<number>(16).fill(0) })),
		})).toMatchObject({ status: 'refused', reason: 'invalid-transform' });
		expect(scene.current(epoch(0))).toBe(false);
	});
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

		geometry.setAttribute('tangent', new Float32BufferAttribute([0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, -1], 4));
		await accept(1);
		expect(requireHit(query(input)).shading.basis).toEqual({
			kind: 'mesh-tangent', tangent: [0, 1, 0], parity: 1,
		});

		// A degenerate mesh tangent parallel to the normal cannot establish a material basis.
		geometry.setAttribute('tangent', new Float32BufferAttribute([0, 0, 1, -1, 0, 0, 1, -1, 0, 0, 1, -1], 4));
		await accept(2);
		expect(requireHit(query(input)).shading.basis.kind).toBe('sampling');
	} finally {
		geometry.dispose();
		material.dispose();
	}
});
