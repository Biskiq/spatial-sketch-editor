import {
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	type BufferGeometry,
	type Material,
} from 'three';
import { describe, expect, it } from 'vitest';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { flatSheets } from '$lib/render/optics/flat-sheet';
import { OpticalScene } from '$lib/render/optics/scene';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { holedPane, rectangles } from './flat-sheet-cover.fixture';

async function sheetsOf(geometry: BufferGeometry, material?: Material) {
	const pane = new Mesh(
		geometry,
		material ?? createThinPaneMaterial({ colour: '#f0f0f0', roughness: 0.04 }).material,
	);
	pane.position.set(3, 1.5, -2);
	pane.updateMatrixWorld(true);
	const floor = new Mesh(new PlaneGeometry(9, 9), new MeshStandardMaterial({ side: DoubleSide }));
	floor.rotation.x = -Math.PI / 2;
	floor.updateMatrixWorld(true);
	const { update } = await createOpticalCapture()(
		[pane, floor],
		{ project: 'cover', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	expect(scene.install(update).status).toBe('installed');
	return [...flatSheets(scene)];
}

describe('what counts as a covered sheet', () => {
	it('takes whole rectangles, however they are tiled edge to edge', async () => {
		expect(await sheetsOf(rectangles([[-0.5, 0.5, -0.5, 0.5]]))).toHaveLength(1);
		expect(
			await sheetsOf(
				rectangles([
					[-0.5, 0.1, -0.5, 0.5],
					[0.1, 0.5, -0.5, 0.5],
				]),
			),
		).toHaveLength(1);
		expect(await sheetsOf(new PlaneGeometry(2.6, 1.8, 5, 3).rotateX(-Math.PI / 2))).toHaveLength(1);
	});

	it('refuses an off-centre opening of 24% that every probe ray misses', async () => {
		expect(await sheetsOf(holedPane(-0.4, 0, -0.4, 0.2))).toHaveLength(0);
	});

	it('refuses slivers, overlaps that hide a hole in the area, and two layers', async () => {
		expect(await sheetsOf(holedPane(-0.31, -0.31 + 1e-4, -0.4, 0.4))).toHaveLength(0);
		expect(
			await sheetsOf(
				rectangles([
					[-0.5, 0, -0.5, 0.5],
					[0.1, 0.5, -0.5, 0.5],
					[-0.4, -0.3, -0.5, 0.5],
				]),
			),
		).toHaveLength(0);
		const whole = [-0.5, 0.5, -0.5, 0.5] as const;
		expect(await sheetsOf(rectangles([whole, whole]))).toHaveLength(0);
	});
});
