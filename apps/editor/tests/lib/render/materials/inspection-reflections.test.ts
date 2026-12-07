import { describe, expect, it, vi } from 'vitest';
import { createInspectionReflections } from '$lib/render/materials/inspection-reflections';
import type { InspectionRenderer } from '$lib/render/materials/inspection';
import {
	activateLocalReflectionTransfer,
	type LocalReflectionTransfer,
} from '$lib/render/resources/local-reflection-transfer';
import type { ReflectionFaces } from '$lib/render/resources/reflection-store';

const reflection = {
	selection: 'interior',
	source: null,
	acceptedSkyKey: null,
	localKey: 'local:exact',
} as never;

function faces(key: string): ReflectionFaces {
	return {
		key,
		contentKey: 'exact',
		size: 1,
		backend: 'webgpu',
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
		faces: Array.from({ length: 6 }, () => new Float32Array(4)),
	};
}

describe('LF3 inspection transfer identity', () => {
	it('rejects a cancelled reply before constructing the inspection PMREM', async () => {
		const pending = Promise.withResolvers<ReflectionFaces | null>();
		const read = vi.fn((_key: string, _signal: AbortSignal) => pending.promise);
		const transfer: LocalReflectionTransfer = {
			key: 'local:exact',
			contains: () => true,
			faces: read,
			box: null,
			origin: null,
		};
		const release = activateLocalReflectionTransfer(Symbol('test'), transfer);
		const reflections = createInspectionReflections({
			isWebGPURenderer: true,
		} as unknown as InspectionRenderer);
		const controller = new AbortController();
		try {
			const requested = reflections.bindingFor(reflection, [1, 2, 3], controller.signal);
			await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
			controller.abort();
			pending.resolve(faces('local:exact'));
			await expect(requested).resolves.toBeNull();
			expect(read.mock.calls[0]![1]).toBe(controller.signal);
		} finally {
			reflections.dispose();
			release();
		}
	});

	it('rejects a reply overtaken by a newer active transfer before constructing PMREM', async () => {
		const pending = Promise.withResolvers<ReflectionFaces | null>();
		const transfer: LocalReflectionTransfer = {
			key: 'local:exact',
			contains: () => true,
			faces: () => pending.promise,
			box: null,
			origin: null,
		};
		const release = activateLocalReflectionTransfer(Symbol('old'), transfer);
		const reflections = createInspectionReflections({
			isWebGPURenderer: true,
		} as unknown as InspectionRenderer);
		const newer: LocalReflectionTransfer = {
			key: 'local:newer',
			contains: () => true,
			faces: async () => null,
			box: null,
			origin: null,
		};
		const releaseNewer = activateLocalReflectionTransfer(Symbol('new'), newer);
		try {
			const requested = reflections.bindingFor(reflection, [1, 2, 3], new AbortController().signal);
			pending.resolve(faces('local:exact'));
			await expect(requested).resolves.toBeNull();
		} finally {
			reflections.dispose();
			releaseNewer();
			release();
		}
	});

	it('recomputes the anchor placement on a cache hit for the same Room', async () => {
		const read = vi.fn(async () => faces('local:exact'));
		const transfer: LocalReflectionTransfer = {
			key: 'local:exact',
			contains: () => true,
			faces: read,
			box: null,
			origin: null,
		};
		const release = activateLocalReflectionTransfer(Symbol('test'), transfer);
		const reflections = createInspectionReflections({
			isWebGPURenderer: true,
			hasInitialized: () => true,
			coordinateSystem: 2000,
			getRenderTarget: () => null,
			getActiveCubeFace: () => 0,
			getActiveMipmapLevel: () => 0,
			toneMapping: 0,
			toneMappingExposure: 1,
			getClearColor: (color: { set(): void }) => color,
			getClearAlpha: () => 1,
			setRenderTarget: () => undefined,
			setClearColor: () => undefined,
			autoClear: true,
			xr: { enabled: false },
			render: () => undefined,
			backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
		} as unknown as InspectionRenderer);
		try {
			const first = await reflections.bindingFor(
				reflection,
				[1, 2, 3],
				new AbortController().signal,
			);
			const second = await reflections.bindingFor(
				reflection,
				[4, 6, 8],
				new AbortController().signal,
			);
			if (first === null || second === null) throw new Error('missing binding');
			const firstUpdates: Parameters<Parameters<typeof first.subscribe>[0]>[0][] = [];
			const secondUpdates: Parameters<Parameters<typeof second.subscribe>[0]>[0][] = [];
			first.subscribe((update) => {
				firstUpdates.push(update);
			});
			second.subscribe((update) => {
				secondUpdates.push(update);
			});
			expect(firstUpdates[0]?.local?.box.center).toEqual([-1, -2, -3]);
			expect(secondUpdates[0]?.local?.box.center).toEqual([-4, -6, -8]);
			expect(read).toHaveBeenCalledTimes(1);
		} finally {
			reflections.dispose();
			release();
		}
	});

	it('rejects a stale product key before constructing the inspection PMREM', async () => {
		const read = vi.fn(async () => faces('local:newer'));
		const transfer: LocalReflectionTransfer = {
			key: 'local:exact',
			contains: () => true,
			faces: read,
			box: null,
			origin: null,
		};
		const release = activateLocalReflectionTransfer(Symbol('test'), transfer);
		const reflections = createInspectionReflections({
			isWebGPURenderer: true,
		} as unknown as InspectionRenderer);
		try {
			const requested = reflections.bindingFor(reflection, [1, 2, 3], new AbortController().signal);
			await expect(requested).resolves.toBeNull();
		} finally {
			reflections.dispose();
			release();
		}
	});
});
