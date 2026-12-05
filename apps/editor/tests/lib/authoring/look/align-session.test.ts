// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { MetricAlignment } from '@portfolio/project-model/materials';
import type { ActiveFinishAlign } from '$lib/authoring/look/finish-align.svelte';
import { mountAlignSession, reactiveCell } from './__fixtures__/align-session-root.svelte';

describe('createAlignSession accepted alignment authority', () => {
	it('derives live accepted alignment from the snapshot across commit and Undo/Redo', () => {
		const target = {
			kind: 'surface' as const,
			surface: { kind: 'room-floor' as const, roomId: 'room-1' },
		};
		const active: ActiveFinishAlign = {
			target,
			surface: 'floor',
			place: 'Room 1 · Floor',
			widthMeters: 4,
			heightMeters: 3,
			chart: {
				origin: [0, 0, 0],
				uAxis: [1, 0, 0],
				vAxis: [0, 0, -1],
				uMin: 0,
				uMax: 4,
				vMin: -3,
				vMax: 0,
				uvMeters: [1, 1],
			},
			corners: [
				[0, 0, 0],
				[4, 0, 0],
				[4, 0, 3],
				[0, 0, 3],
			],
			toward: [0, 1, 0],
			occluders: [],
			alignment: null,
			base: { tileMeters: [1, 1], repeat: [1, 1], rotation: 0, offset: [0, 0] },
			invoker: null,
		};

		const alignment = reactiveCell<MetricAlignment | null>(null);
		const mounted = mountAlignSession({
			shell: {
				contributionsVersion: 0,
				indexOpen: false,
				lowerColumnHeight: 0,
				preferences: { planAppearance: 'paper' },
			} as never,
			finishes: () =>
				({
					align: {
						active,
						refusal: null,
						putBack: vi.fn(),
						reframe: vi.fn(),
					},
					card: {
						focusedKey: 'surface:room-floor:room-1',
						inspectedOf: () => ({ ref: { materialId: 'oak' } }),
						previewAlignment: vi.fn(),
						cancel: vi.fn(),
						alignSurface: vi.fn(async () => true),
					},
				}) as never,
			previewing: () => false,
			lens: () => 'world',
			available: () => true,
			rect: () => ({ width: 1200, height: 800 }),
			facade: () => null,
			evaluation: () => null,
			snapshot: () =>
				({
					domain: {
						scene: {
							surfaceFinishes: [
								{
									surface: target.surface,
									finish: { materialId: 'oak' },
									...(alignment.value === null ? {} : { alignment: alignment.value }),
								},
							],
						},
					},
				}) as never,
			alignHiddenWallIds: () => [],
		});

		try {
			expect(mounted.session.props?.align.alignment).toBeNull();

			const committed: MetricAlignment = { scale: 1, angle: 0, offsetMeters: [-0.01, 0] };
			alignment.value = committed;
			mounted.flush();
			expect(mounted.session.props?.align.alignment).toEqual(committed);

			// Undo restores null without closing the session.
			alignment.value = null;
			mounted.flush();
			expect(mounted.session.props?.align.alignment).toBeNull();

			// Redo restores the committed alignment.
			alignment.value = committed;
			mounted.flush();
			expect(mounted.session.props?.align.alignment).toEqual(committed);
		} finally {
			mounted.dispose();
		}
	});
});
