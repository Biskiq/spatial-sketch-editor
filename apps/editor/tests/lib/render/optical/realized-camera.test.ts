/**
 * A Stage camera is written as evaluated matrices, never as a position and an angle of view. Panes
 * and planar mirrors have to be judged, and their reflected views drawn, from what those say.
 */
import { describe, expect, it } from 'vitest';
import type { ViewportEvaluation } from '@portfolio/camera-core/viewport';
import { Matrix4, Mesh, PerspectiveCamera, PlaneGeometry, Quaternion, Scene, Vector3 } from 'three';
import { realizeEvaluatedCamera } from '$lib/render/camera-realization';
import { discoverOpticalReceivers } from '$lib/render/optical/receiver-discovery';
import { virtualCamera } from '$lib/render/optical/secondary-view';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';

const EYE = new Vector3(0.4, 1.7, 3.7);
const TURN = new Quaternion().setFromRotationMatrix(
	new Matrix4().lookAt(EYE, new Vector3(-0.3, 1.5, 0), new Vector3(0, 1, 0)),
);

/** The Stage's camera: its own fields say 50 degrees and square; what is drawn is neither. */
function stageCamera(): PerspectiveCamera {
	const lens = new PerspectiveCamera(58, 1.6, 0.05, 100);
	// The centre of the picture is off the axis, as in a view with a shifted lens.
	lens.setViewOffset(960, 600, 70, -40, 960, 600);
	const camera = new PerspectiveCamera(50, 1, 0.1, 10);
	realizeEvaluatedCamera(
		camera,
		{
			inverseViewMatrix: new Matrix4().compose(EYE, TURN, new Vector3(1, 1, 1)).elements,
			projectionMatrix: lens.projectionMatrix.elements,
			near: 0.05,
			far: 100,
		} as unknown as ViewportEvaluation,
		'webgpu',
	);
	return camera;
}

function paneInWall(): { scene: Scene; pane: Mesh } {
	const { material } = createThinPaneMaterial({ colour: '#a9d6ea', roughness: 0.04 });
	const pane = new Mesh(new PlaneGeometry(1.9, 1.5), material);
	pane.position.set(0, 1.7, 0);
	const scene = new Scene();
	scene.add(pane);
	scene.updateMatrixWorld(true);
	return { scene, pane };
}

describe('a camera written as matrices', () => {
	it('mirrors its matrix in position and quaternion for whoever reads them', () => {
		const camera = stageCamera();
		expect(camera.position.distanceTo(EYE)).toBeLessThan(1e-9);
		expect(camera.quaternion.angleTo(TURN)).toBeLessThan(1e-7);
	});

	it('sees a pane in a wall through the origin from where it stands, not edge-on', () => {
		const { scene, pane } = paneInWall();
		const found = discoverOpticalReceivers(scene, stageCamera());
		expect(found.unsupported).toEqual([]);
		const receiver = found.panes.find(({ mesh }) => mesh === pane)!;
		expect(receiver.plane!.normal[2]).toBeCloseTo(1, 9);
	});

	it('has a reflected view that is its own picture of the pane, mirrored in x', () => {
		const { scene } = paneInWall();
		const camera = stageCamera();
		const { plane } = discoverOpticalReceivers(scene, camera).panes[0]!;
		const reflected = virtualCamera(camera, plane!, {
			coordinateSystem: camera.coordinateSystem,
			reversedDepth: false,
		})!;
		for (const [x, y] of [
			[-0.9, 1.0],
			[0, 1.7],
			[0.8, 2.3],
		] as const) {
			const own = new Vector3(x, y, 0).project(camera);
			const other = new Vector3(x, y, 0).project(reflected);
			expect(other.x).toBeCloseTo(-own.x, 6);
			expect(other.y).toBeCloseTo(own.y, 6);
		}
	});
});
