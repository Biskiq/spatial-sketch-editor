import { DataTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
import { expect, it } from 'vitest';
import { createOpticalCapture, type CaptureLease } from '$lib/render/optics/capture';
import { MAX_OPTICAL_COVERAGE_BYTES } from '$lib/render/optics/coverage';
import { OpticalScene } from '$lib/render/optics/scene';

const epoch = (acceptance: number) => ({ project: 'coverage', source: acceptance, assets: 0, acceptance });

it('charges shared decoded planes once across cloned deltas and refuses the same overage cold or warm', async () => {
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
		// This is a distinct material and sampler on its own worker message.
		expect(await install()).toMatchObject({ textureBytes: 786_432 });
		root.add(second);
		expect(await install()).toMatchObject({
			textureBytes: MAX_OPTICAL_COVERAGE_BYTES, textureUploadBytes: 262_144,
		});
		const cold = await createOpticalCapture()([root], epoch(0), null);
		expect(new OpticalScene().install(structuredClone(cold.update))).toMatchObject({
			status: 'installed', work: { textureBytes: MAX_OPTICAL_COVERAGE_BYTES },
		});

		root.add(excess);
		await expect(capture([root], epoch(acceptance++), lease)).rejects.toThrow('optical-coverage-budget');
		await expect(createOpticalCapture()([root], epoch(0), null)).rejects.toThrow('optical-coverage-budget');

		// Retire the last use of the large source. The existing small plane and a new
		// small plane now fit in the same incremental snapshot.
		root.remove(first, excess);
		expect(await install()).toMatchObject({ textureBytes: MAX_OPTICAL_COVERAGE_BYTES, textureUploadBytes: 0 });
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
