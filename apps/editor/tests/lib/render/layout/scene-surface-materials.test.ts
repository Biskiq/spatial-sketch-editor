import { beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('scene surface materials', () => {
	beforeEach(() => {
		mocks.acquireFinishViews.mockReset();
	});

	it('retries one rejected Finish-view acquisition instead of stranding the look', async () => {
		const lease: FinishViewLease = {
			key: 'finish-lease',
			issues: [],
			views: { color: {} as never },
			leaseCount: () => 1,
			release: vi.fn(),
		};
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
		await vi.waitFor(() => expect(mocks.acquireFinishViews).toHaveBeenCalledTimes(2));
		expect(onMaterialChange).toHaveBeenCalled();
		materials.dispose();
	});
});
