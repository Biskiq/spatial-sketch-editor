/**
 * G2 M1 — camera eligibility follows the projection the backend draws.
 *
 * The side planes are convention-independent, but the near and far planes move
 * with the WebGPU `[0, w]` clip range and with reversed depth. A wholly
 * off-screen receiver is skipped; a sphere that only touches a plane is still
 * eligible, because the test may only remove a receiver it can prove is outside.
 */
import { describe, expect, it } from 'vitest';
import {
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Scene,
	WebGLCoordinateSystem,
	WebGPUCoordinateSystem,
	type BufferGeometry,
} from 'three';
import { discoverOpticalReceivers } from '$lib/render/optical/receiver-discovery';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';

const NEAR = 1;
const FAR = 10;
const MATERIAL = new MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.02 });

function cameraWith(coordinateSystem: number, reversedDepth: boolean): PerspectiveCamera {
	const camera = new PerspectiveCamera(40, 1, NEAR, FAR);
	camera.position.set(0, 0, 0);
	camera.lookAt(0, 0, -1);
	camera.coordinateSystem = coordinateSystem as PerspectiveCamera['coordinateSystem'];
	(camera as unknown as { _reversedDepth: boolean })._reversedDepth = reversedDepth;
	camera.updateProjectionMatrix();
	camera.updateMatrixWorld(true);
	return camera;
}

function sphereRadius(geometry: BufferGeometry): number {
	geometry.computeBoundingSphere();
	return geometry.boundingSphere?.radius ?? 0;
}

function isOffscreen(z: number, camera: PerspectiveCamera, geometry: BufferGeometry): boolean {
	const scene = new Scene();
	const mirror = new Mesh(geometry, MATERIAL);
	mirror.position.z = z;
	scene.add(mirror);
	return discoverOpticalReceivers(scene, camera).offscreen.includes(
		`mirror-offscreen:${mirror.uuid}`,
	);
}

describe('receiver frustum eligibility', () => {
	const geometry = new PlaneGeometry(0.16, 0.16);
	const radius = sphereRadius(geometry);
	const cases: readonly [string, number, boolean][] = [
		['webgl', WebGLCoordinateSystem, false],
		['webgpu', WebGPUCoordinateSystem, false],
		['webgpu reversed', WebGPUCoordinateSystem, true],
	];

	for (const [name, coordinateSystem, reversedDepth] of cases) {
		it(`${name} culls only wholly outside spheres`, () => {
			const camera = cameraWith(coordinateSystem, reversedDepth);
			expect(isOffscreen(-(FAR + 0.3), camera, geometry)).toBe(true);
			expect(isOffscreen(-(FAR - 0.3), camera, geometry)).toBe(false);
			expect(isOffscreen(-(NEAR - 0.3), camera, geometry)).toBe(true);
			expect(isOffscreen(-(NEAR + 0.3), camera, geometry)).toBe(false);
		});

		it(`${name} keeps a sphere that only touches a clip plane`, () => {
			const camera = cameraWith(coordinateSystem, reversedDepth);
			expect(isOffscreen(-(FAR - radius), camera, geometry)).toBe(false);
			expect(isOffscreen(-(NEAR + radius), camera, geometry)).toBe(false);
		});
	}
});

describe('panes seen through one another', () => {
	const material = createThinPaneMaterial({ colour: '#ffffff', roughness: 0 }).material;
	const refusals = (panes: readonly (readonly [x: number, z: number])[]) => {
		const scene = new Scene();
		const meshes = panes.map(([x, z]) => {
			const mesh = new Mesh(new PlaneGeometry(0.4, 0.4), material);
			mesh.position.set(x, 0, z);
			scene.add(mesh);
			return mesh;
		});
		const found = discoverOpticalReceivers(scene, cameraWith(WebGPUCoordinateSystem, false));
		return meshes.map((mesh) => found.panes.find((pane) => pane.mesh === mesh)!.admission);
	};
	const overlapping = { status: 'refused', reason: 'overlapping' };

	it('refuses all of three or more in a row', () => {
		expect(refusals([[0, -3], [0, -4], [0, -5]])).toEqual([overlapping, overlapping, overlapping]);
	});

	it('lets a refused pane still cover the next one, and leaves one alone that stands clear', () => {
		// The second covers the first and the third, which do not cover each other.
		const [first, second, third, clear] = refusals([[-0.3, -3], [0, -3.2], [0.3, -3.4], [0.9, -3]]);
		expect([first, second, third]).toEqual([overlapping, overlapping, overlapping]);
		expect(clear).toMatchObject({ status: 'qualified' });
	});
});
