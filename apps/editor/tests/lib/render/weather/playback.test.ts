import { describe, expect, it, vi } from 'vitest';
import { Data3DTexture, PerspectiveCamera } from 'three';
import type { FogVolume } from '@portfolio/project-model/units';
import { fogView } from '$lib/render/weather/playback';

function fog(seed: number) {
	return {
		n: 2,
		data: new Float32Array(192).fill(seed),
		volumes: [
			{ center: [0, 1, 0], halfSize: [1, 1, 1], density: 0.1 + seed, yaw: 0 } as unknown as FogVolume,
		],
	};
}

describe('fogView grid lifetime', () => {
	it('reuses the grid for an unchanged fog and retires replaced grids in queue order', () => {
		const spy = vi.spyOn(Data3DTexture.prototype, 'dispose');
		const releases: (() => void)[] = [];
		const view = fogView({ refine: 'always', retire: (release) => releases.push(release) });
		view.set(undefined);
		view.set(fog(1));
		expect(releases).toHaveLength(0);
		view.set(fog(1));
		expect(releases).toHaveLength(0);
		view.set(fog(2));
		expect(releases).toHaveLength(1);
		expect(spy).not.toHaveBeenCalled();
		releases.shift()!();
		expect(spy).toHaveBeenCalledTimes(1);
		view.dispose();
		expect(releases).toHaveLength(2);
		for (const release of releases.splice(0)) release();
		spy.mockRestore();
	});

	it('destroys a replaced grid after two prepared frames without a retire callback', () => {
		const spy = vi.spyOn(Data3DTexture.prototype, 'dispose');
		const view = fogView({ refine: 'always' });
		const camera = new PerspectiveCamera();
		view.updateCamera(camera);
		view.set(fog(1));
		view.set(fog(2));
		expect(spy).not.toHaveBeenCalled();
		view.updateCamera(camera);
		expect(spy).not.toHaveBeenCalled();
		view.updateCamera(camera);
		expect(spy).toHaveBeenCalledTimes(1);
		view.dispose();
		expect(spy).toHaveBeenCalledTimes(3);
		spy.mockRestore();
	});
});
