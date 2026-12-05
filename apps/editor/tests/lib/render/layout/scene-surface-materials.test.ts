import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MaterialStore } from '$lib/render/resources/material-store';
import type { FinishViewLease } from '$lib/render/resources/finish-views';
import type { SceneSurfaceLook, SceneSurfaceRef } from '$lib/render/layout/surface-look';

const mocks = vi.hoisted(() => ({ acquireFinishViews: vi.fn() }));

vi.mock('$lib/render/resources/finish-views', () => ({
	acquireFinishViews: mocks.acquireFinishViews,
}));

import { createSceneSurfaceMaterials } from '$lib/render/layout/scene-surface-materials';

const surface: SceneSurfaceRef = { kind: 'wall-side', wallId: 'wall-1', side: 'left' };

function look(): SceneSurfaceLook {
	return {
		material: {
			kind: 'standard' as const,
			color: '#ffffff',
			roughness: 1,
			metalness: 0,
			finish: { profile: 'test', entries: [], occlusionStrength: 1, normalScale: 1 },
		},
		textures: {
			variantSeed: 'seed',
			slotUris: { map: '/color.png' },
			repeat: [1, 1] as const,
			rotation: 0,
			offset: [0, 0] as const,
			views: [{ view: 'color', uri: '/color.png', role: 'color' as const }],
		},
		finishKey: 'curated:test',
	};
}

function store(): MaterialStore {
	const lease = {
		key: 'material-key',
		material: {},
		release: vi.fn(),
	};
	return {
		acquire: vi.fn(() => lease),
		peek: vi.fn(() => null),
		stats: vi.fn(() => ({
			live: 0,
			created: 0,
			disposed: 0,
			acquired: 0,
			treated: 0,
			treatmentSkipped: 0,
			sampled: 0,
		})),
		dispose: vi.fn(),
	} as unknown as MaterialStore;
}

function makeLease(key = 'finish-lease', issues: FinishViewLease['issues'] = [], complete = true): FinishViewLease {
	return {
		key,
		issues,
		views: complete ? { color: {} as never } : {},
		leaseCount: () => (complete ? 1 : 0),
		release: vi.fn(),
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe('scene surface materials', () => {
	beforeEach(() => {
		mocks.acquireFinishViews.mockReset();
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('retries one rejected Finish-view acquisition and releases on dispose', async () => {
		const lease = makeLease();
		mocks.acquireFinishViews
			.mockRejectedValueOnce(new Error('canvas generation changed'))
			.mockResolvedValueOnce(lease);
		const onMaterialChange = vi.fn();
		const materials = createSceneSurfaceMaterials({
			store: store(),
			scope: null,
			onMaterialChange,
			resolveSurfaceLook: () => look(),
		});

		expect(materials.materialFor(surface)).not.toBeNull();
		await vi.runAllTimersAsync();
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(2);
		expect(onMaterialChange).toHaveBeenCalledTimes(1);
		expect(lease.release).not.toHaveBeenCalled();

		materials.dispose();
		expect(lease.release).toHaveBeenCalledTimes(1);
	});

	it('retries pending generation mismatches up to exhaustion and skips typed failures', async () => {
		const pendingA = makeLease('p1', [{ code: 'generation-mismatch', action: 'wait' }], false);
		const pendingB = makeLease('p2', [{ code: 'generation-mismatch', action: 'wait' }], false);
		const pendingC = makeLease('p3', [{ code: 'generation-mismatch', action: 'wait' }], false);
		mocks.acquireFinishViews
			.mockResolvedValueOnce(pendingA)
			.mockResolvedValueOnce(pendingB)
			.mockResolvedValueOnce(pendingC);

		const materials = createSceneSurfaceMaterials({
			store: store(),
			scope: null,
			onMaterialChange: vi.fn(),
			resolveSurfaceLook: () => look(),
		});

		materials.materialFor(surface);
		await vi.runAllTimersAsync();
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(3);
		expect(pendingA.release).toHaveBeenCalledTimes(1);
		expect(pendingB.release).toHaveBeenCalledTimes(1);
		expect(pendingC.release).toHaveBeenCalledTimes(1);
		materials.dispose();

		mocks.acquireFinishViews.mockReset();
		const typedFailure = makeLease(
			'f1',
			[{ code: 'image-load-failed', phase: 'acquire', action: 'repair' }],
			false,
		);
		mocks.acquireFinishViews.mockResolvedValueOnce(typedFailure);
		const typedMaterials = createSceneSurfaceMaterials({
			store: store(),
			scope: null,
			onMaterialChange: vi.fn(),
			resolveSurfaceLook: () => look(),
		});
		typedMaterials.materialFor(surface);
		await vi.runAllTimersAsync();
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(1);
		expect(typedFailure.release).toHaveBeenCalledTimes(1);
		typedMaterials.dispose();
	});

	it('cancels a pending retry timer when reloadTextures supersedes it', async () => {
		const reloadedLease = makeLease('reloaded');
		mocks.acquireFinishViews
			.mockRejectedValueOnce(new Error('transient'))
			.mockResolvedValueOnce(reloadedLease);
		const onMaterialChange = vi.fn();
		const materials = createSceneSurfaceMaterials({
			store: store(),
			scope: null,
			onMaterialChange,
			resolveSurfaceLook: () => look(),
		});

		materials.materialFor(surface);
		// Flush only microtasks so the first rejection schedules the 60ms retry timer.
		await Promise.resolve();
		await Promise.resolve();
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(1);

		// Explicit reload while the retry timer is pending must clear the timer.
		materials.reloadTextures();
		await vi.runAllTimersAsync();
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(2);
		expect(onMaterialChange).toHaveBeenCalledTimes(1);
		expect(reloadedLease.release).not.toHaveBeenCalled();

		materials.dispose();
		expect(reloadedLease.release).toHaveBeenCalledTimes(1);
	});

	it('drops pending retries and releases late-resolving leases on reconcile', async () => {
		const late = deferred<FinishViewLease>();
		mocks.acquireFinishViews.mockReturnValueOnce(late.promise);
		const onMaterialChange = vi.fn();
		const materials = createSceneSurfaceMaterials({
			store: store(),
			scope: null,
			onMaterialChange,
			resolveSurfaceLook: () => look(),
		});

		materials.materialFor(surface);
		materials.beginRefresh();
		materials.reconcile();

		const lateLease = makeLease('late');
		late.resolve(lateLease);
		await vi.runAllTimersAsync();
		expect(lateLease.release).toHaveBeenCalledTimes(1);
		expect(onMaterialChange).not.toHaveBeenCalled();
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(1);
		materials.dispose();
	});

	it('cancels pending retries and releases late-resolving leases on dispose', async () => {
		const late = deferred<FinishViewLease>();
		mocks.acquireFinishViews.mockReturnValueOnce(late.promise);
		const onMaterialChange = vi.fn();
		const materials = createSceneSurfaceMaterials({
			store: store(),
			scope: null,
			onMaterialChange,
			resolveSurfaceLook: () => look(),
		});

		materials.materialFor(surface);
		materials.dispose();

		const lateLease = makeLease('late-disposed');
		late.resolve(lateLease);
		await vi.runAllTimersAsync();
		expect(lateLease.release).toHaveBeenCalledTimes(1);
		expect(onMaterialChange).not.toHaveBeenCalled();
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(1);
	});

	it('does not retry or leak the lease when onMaterialChange throws after installation', async () => {
		const lease = makeLease('installed');
		mocks.acquireFinishViews.mockResolvedValueOnce(lease);
		const onMaterialChange = vi.fn(() => {
			throw new Error('listener failure');
		});
		const materials = createSceneSurfaceMaterials({
			store: store(),
			scope: null,
			onMaterialChange,
			resolveSurfaceLook: () => look(),
		});

		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);
		try {
			materials.materialFor(surface);
			await vi.runAllTimersAsync();
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
		expect(unhandled).toHaveLength(1);
		expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(1);
		expect(lease.release).not.toHaveBeenCalled();
		materials.dispose();
		expect(lease.release).toHaveBeenCalledTimes(1);
	});
});
