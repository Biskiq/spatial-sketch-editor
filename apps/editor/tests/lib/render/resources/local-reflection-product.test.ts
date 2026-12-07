import { describe, expect, it, vi } from 'vitest';
import { CubeRenderTarget } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { createReflectionResourceLedger } from '$lib/render/resources/reflection-resource-ledger';
import { LocalProduct, cubeBytes } from '$lib/render/resources/local-reflection-product';
import { LOCAL_REFLECTION_FACE_SIZE } from '$lib/render/resources/local-reflection-capture-constants';

describe('LF3 local product ownership', () => {
	it('keeps the cube and PMREM leased until every in-flight face read completes', async () => {
		const release = Promise.withResolvers<void>();
		let reads = 0;
		const renderer = {
			readRenderTargetPixelsAsync: async () => {
				reads += 1;
				await release.promise;
				return new Uint16Array(LOCAL_REFLECTION_FACE_SIZE * LOCAL_REFLECTION_FACE_SIZE * 4);
			},
			backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
		} as unknown as WebGPURenderer;
		const cube = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE);
		const pmrem = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE);
		const ledger = createReflectionResourceLedger();
		const releasePmrem = vi.fn();
		const cubeToken = ledger.track(cubeBytes(LOCAL_REFLECTION_FACE_SIZE), 'staging', 'cube');
		const pmremToken = ledger.track(cubeBytes(LOCAL_REFLECTION_FACE_SIZE), 'staging', 'pmrem');
		const cubeDispose = vi.spyOn(cube, 'dispose');
		const pmremDispose = vi.spyOn(pmrem, 'dispose');
		const product = new LocalProduct(
			renderer,
			'webgpu',
			cube,
			pmrem,
			{
				kind: 'local',
				box: {
					roomId: 'room',
					center: [0, 0, 0],
					axisX: [1, 0],
					axisZ: [0, 1],
					halfExtents: [2, 2, 2],
					floorElevation: -2,
					ceilingElevation: 2,
					planArea: 16,
				},
				origin: [0, 0, 0],
				contentKey: 'lease',
			},
			{
				ledger,
				cube: cubeToken,
				pmrem: pmremToken,
				releasePmrem: () => {
					pmremToken.release();
					releasePmrem();
				},
				retire: (release) => release(),
				onReleased: () => undefined,
			},
		);
		const reading = product.readFaces(new AbortController().signal);
		await vi.waitFor(() => expect(reads).toBe(1));
		product.dispose();
		expect(cubeDispose).not.toHaveBeenCalled();
		expect(pmremDispose).not.toHaveBeenCalled();
		release.resolve();
		const faces = await reading;
		expect(faces).toBeNull();
		await vi.waitFor(() => expect(cubeDispose).toHaveBeenCalledTimes(1));
		expect(pmremDispose).not.toHaveBeenCalled();
		expect(releasePmrem).toHaveBeenCalledTimes(1);
		await vi.waitFor(() => expect(ledger.stats().totalTargets).toBe(0));
	});

	it('settles mid-read abort promptly and drains the ledger on dispose', async () => {
		let reads = 0;
		const never = new Promise<Uint16Array>(() => undefined);
		const renderer = {
			readRenderTargetPixelsAsync: async () => {
				reads += 1;
				return never;
			},
			backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
		} as unknown as WebGPURenderer;
		const cube = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE);
		const pmrem = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE);
		const ledger = createReflectionResourceLedger();
		const cubeToken = ledger.track(cubeBytes(LOCAL_REFLECTION_FACE_SIZE), 'staging', 'cube');
		const pmremToken = ledger.track(cubeBytes(LOCAL_REFLECTION_FACE_SIZE), 'staging', 'pmrem');
		const product = new LocalProduct(
			renderer,
			'webgpu',
			cube,
			pmrem,
			{
				kind: 'local',
				box: {
					roomId: 'room',
					center: [0, 0, 0],
					axisX: [1, 0],
					axisZ: [0, 1],
					halfExtents: [2, 2, 2],
					floorElevation: -2,
					ceilingElevation: 2,
					planArea: 16,
				},
				origin: [0, 0, 0],
				contentKey: 'abort-mid-read',
			},
			{
				ledger,
				cube: cubeToken,
				pmrem: pmremToken,
				releasePmrem: () => pmremToken.release(),
				retire: (release) => release(),
				onReleased: () => undefined,
			},
		);
		const controller = new AbortController();
		const reading = product.readFaces(controller.signal);
		await vi.waitFor(() => expect(reads).toBe(1));
		controller.abort();
		await expect(reading).resolves.toBeNull();
		product.dispose();
		await vi.waitFor(() => expect(ledger.stats().totalTargets).toBe(0));
		expect(ledger.stats().totalBytes).toBe(0);
	});

	it('drains active reads immediately on drain() and releases ledger resources', async () => {
		let reads = 0;
		const never = new Promise<Uint16Array>(() => undefined);
		const renderer = {
			readRenderTargetPixelsAsync: async () => {
				reads += 1;
				return never;
			},
			backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
		} as unknown as WebGPURenderer;
		const cube = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE);
		const pmrem = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE);
		const ledger = createReflectionResourceLedger();
		const releasePmrem = vi.fn();
		const cubeToken = ledger.track(cubeBytes(LOCAL_REFLECTION_FACE_SIZE), 'staging', 'cube');
		const pmremToken = ledger.track(cubeBytes(LOCAL_REFLECTION_FACE_SIZE), 'staging', 'pmrem');
		const cubeDispose = vi.spyOn(cube, 'dispose');
		const product = new LocalProduct(
			renderer,
			'webgpu',
			cube,
			pmrem,
			{
				kind: 'local',
				box: {
					roomId: 'room',
					center: [0, 0, 0],
					axisX: [1, 0],
					axisZ: [0, 1],
					halfExtents: [2, 2, 2],
					floorElevation: -2,
					ceilingElevation: 2,
					planArea: 16,
				},
				origin: [0, 0, 0],
				contentKey: 'drain-active-read',
			},
			{
				ledger,
				cube: cubeToken,
				pmrem: pmremToken,
				releasePmrem: () => {
					pmremToken.release();
					releasePmrem();
				},
				retire: (release) => release(),
				onReleased: () => undefined,
			},
		);
		const reading = product.readFaces(new AbortController().signal);
		await vi.waitFor(() => expect(reads).toBe(1));
		await product.drain();
		await expect(reading).resolves.toBeNull();
		expect(cubeDispose).toHaveBeenCalledTimes(1);
		expect(releasePmrem).toHaveBeenCalledTimes(1);
		expect(ledger.stats()).toMatchObject({ totalTargets: 0, totalBytes: 0 });
	});
});
