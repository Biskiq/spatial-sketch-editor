import { describe, expect, it } from 'vitest';
import {
	createViewportCameraState,
	evaluateViewport,
	projectWorld,
} from '@portfolio/camera-core/viewport';
import {
	compileWallFirstLayoutGeometry,
	pointStrictlyInsidePolygon,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { polygonContainsWithTolerance } from '@portfolio/layout-core/room';
import { evaluateLayoutPlan } from '@portfolio/layout-core/world';
import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import {
	box,
	nestedHall,
} from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';

describe('Plan Paint on a claimed carrier', () => {
	const { doc, hallId, boothId, carrier } = nestedHall();
	const geometry = compileWallFirstLayoutGeometry({ ...doc, regions: [carrier] }).geometry;
	const view = evaluateViewport(
		createViewportCameraState({
			outputId: 'stage',
			sessionEpoch: 'test',
			sourceRevision: 'test',
			reading: 'plan',
			pose: {
				target: [6, 0, 4],
				azimuthRadians: 0,
				elevationRadians: Math.PI / 2,
				targetPlaneHeightMeters: 10,
			},
			sceneRadiusMeters: 10,
		}),
		{ left: 0, top: 0, width: 1200, height: 900, devicePixelRatio: 1 },
		0,
		1,
	);
	if (view.kind !== 'evaluated') throw new Error('Expected a Plan viewport');
	const { evaluation } = view;
	const plan = evaluateLayoutPlan(
		geometry,
		{
			cutHeightMeters: 1,
			depthMeters: 2,
			lateralSpanHalfWidthMeters: null,
			sourceKindFilter: ['region'],
			reveal: [],
		},
		{ generationId: 'physical', target: [6, 4], datumMeters: 0 },
	);
	const pick = createPlanPickProvider(
		() => plan,
		undefined,
		() => null,
		() => null,
	);

	function paintAt([x, z]: LayoutVec2, compiled = geometry) {
		const projection = projectWorld([x, 0, z], evaluation, evaluation.token);
		if (projection.kind !== 'projected') throw new Error('Expected a projected paint point');
		const context = {
			evaluation,
			snapshot: { domain: { geometry: compiled, datumMeters: 0 } },
		} as unknown as StageAdapterContext;
		return pick(
			{
				evaluationId: 'test',
				css: projection.css,
				purpose: 'tool',
				tool: { kind: 'paint', scope: 'domain' },
			},
			context,
		)?.hit;
	}

	it('keeps the Room ref on a shared edge between pieces of its own claim', () => {
		const hall = geometry.surfaces!.find(
			({ owner, ref }) =>
				owner.id === carrier.id && ref.kind === 'room-floor' && ref.roomId === hallId,
		)!;
		// Model float64 drift on either side of an internal partition seam.
		const evaluation = hall.pieces[0]!.evaluation;
		const pieces = [box(0.25, 0.25, 1 - 2e-8, 1.75), box(1 + 2e-8, 0.25, 1.75, 1.75)].map(
			(ring) => ({ ring, evaluation }),
		);
		const seam: LayoutVec2 = [1, 1];
		expect(pieces.every(({ ring }) => polygonContainsWithTolerance(seam, ring))).toBe(true);
		expect(pieces.some(({ ring }) => pointStrictlyInsidePolygon(ring, seam))).toBe(false);
		const compiled = {
			...geometry,
			surfaces: geometry.surfaces!.map((surface) =>
				surface === hall ? { ...hall, pieces } : surface,
			),
		};
		expect(paintAt(seam, compiled)).toMatchObject({
			sourceKind: 'room-floor',
			sourceId: hallId,
			carrierId: carrier.id,
			surfaceRef: { kind: 'room-floor', roomId: hallId },
		});
	});

	it('withholds a Paint ref where two different Room claims meet', () => {
		expect(paintAt([2.5, 3])?.sourceId).toBe(boothId);
		expect(paintAt([1.5, 3])?.sourceId).toBe(hallId);
		const seam = paintAt([2, 3]);
		expect(seam).toMatchObject({ sourceId: carrier.id, carrierId: carrier.id, subRef: null });
		expect(seam).not.toHaveProperty('surfaceRef');
	});
});
