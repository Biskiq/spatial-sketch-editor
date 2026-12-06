/**
 * SP3 W12 (SC4): Plan picking reads a floor-backed Space's floor at its own
 * elevation through the Plan's physical tier.
 *
 * A 2.4 m mezzanine Terrace stands inside a walled hall. From the hall's
 * horizon the mezzanine floor lies above the cut, so a click there selects the
 * hall; from a horizon on the mezzanine, the same click selects the mezzanine.
 * The production path is the Plan pick provider over the eligible Plan
 * fragments, the one tier rule every Plan pick shares.
 */
import { describe, expect, it } from 'vitest';
import {
	createViewportCameraState,
	evaluateViewport,
	projectWorld,
} from '@portfolio/camera-core/viewport';
import { compileWallFirstLayoutGeometry, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { planCreateTerrace } from '@portfolio/layout-core/room';
import { evaluateLayoutPlan } from '@portfolio/layout-core/world';
import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import { drawnRegionHit } from '$lib/authoring/layout/plan-surface-ref';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import {
	box,
	storey,
} from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const MEZZANINE = 2.4;

function hallWithMezzanine() {
	const hall = storey('ground', 0, 5, 8);
	const plan = planCreateTerrace({
		baseline: hall,
		capture: captureFor('mezzanine'),
		intent: { footprint: box(1, 1, 5, 7), elevation: MEZZANINE, thickness: 0.2 },
	});
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	return {
		geometry: compileWallFirstLayoutGeometry(plan.document).geometry,
		hallId: hall.rooms[0]!.id,
		mezzanineId: plan.createdRoomId!,
	};
}

describe('SP3 W12 · Plan picks a Space floor through the physical tier', () => {
	const { geometry, hallId, mezzanineId } = hallWithMezzanine();
	const view = evaluateViewport(
		createViewportCameraState({
			outputId: 'stage',
			sessionEpoch: 'sp3-w12',
			sourceRevision: 'sp3-w12',
			reading: 'plan',
			pose: {
				target: [6, 0, 4],
				azimuthRadians: 0,
				elevationRadians: Math.PI / 2,
				targetPlaneHeightMeters: 14,
			},
			sceneRadiusMeters: 12,
		}),
		{ left: 0, top: 0, width: 1200, height: 900, devicePixelRatio: 1 },
		0,
		1,
	);
	if (view.kind !== 'evaluated') throw new Error('Expected a Plan viewport');
	const { evaluation } = view;

	function selectAt([x, z]: LayoutVec2, datumMeters: number, erase = false) {
		const plan = evaluateLayoutPlan(
			geometry,
			{
				cutHeightMeters: 1.2,
				depthMeters: 1.5,
				lateralSpanHalfWidthMeters: null,
				sourceKindFilter: null,
				reveal: [],
			},
			{ generationId: 'sp3-w12', target: [6, 4], datumMeters },
		);
		const pick = createPlanPickProvider(
			() => plan,
			undefined,
			() => null,
			() => null,
		);
		const projection = projectWorld([x, datumMeters, z], evaluation, evaluation.token);
		if (projection.kind !== 'projected') throw new Error('Expected a projected point');
		const context = {
			evaluation,
			snapshot: { compileGeneration: 'sp3-w12', domain: { geometry, datumMeters } },
		} as unknown as StageAdapterContext;
		return pick(
			{
				evaluationId: 'sp3-w12',
				css: projection.css,
				...(erase
					? { purpose: 'tool' as const, tool: { kind: 'erase' } }
					: { purpose: 'select' as const, tool: null }),
			} as never,
			context,
		)?.hit;
	}

	it('selects the hall under the mezzanine from the hall horizon', () => {
		expect(selectAt([3, 4], 0)).toMatchObject({ sourceKind: 'room-floor', sourceId: hallId });
	});

	it('selects the mezzanine from a horizon on the mezzanine', () => {
		expect(selectAt([3, 4], MEZZANINE)).toMatchObject({
			sourceKind: 'room-floor',
			sourceId: mezzanineId,
		});
	});

	it('erases the floor, not the Space, from a horizon on the mezzanine', () => {
		expect(selectAt([3, 4], MEZZANINE, true)).toMatchObject({ sourceKind: 'region' });
	});

	it('keeps the hall beside the mezzanine from either horizon', () => {
		expect(selectAt([9, 4], 0)).toMatchObject({ sourceKind: 'room-floor', sourceId: hallId });
	});
});

describe('SP3 §11 · a 3D click on the drawn floor selects the Space', () => {
	const { geometry, mezzanineId } = hallWithMezzanine();
	const regionId = geometry.rooms.find((room) => room.roomId === mezzanineId)!.floorRegionId!;
	// The rendered top's piece is the Space's published claim on its floor.
	const claim = { kind: 'room-floor' as const, roomId: mezzanineId };
	const drawn = {
		region: { kind: 'region-face' as const, regionId, face: 'top' as const },
		surfaceRef: claim,
		worldPoint: [3, MEZZANINE, 4] as [number, number, number],
	};

	it('names the Space for a selection, with the floor as its carrier', () => {
		expect(
			geometry.surfaces!.some(
				({ ref }) => ref.kind === 'room-floor' && ref.roomId === mezzanineId,
			),
		).toBe(true);
		expect(drawnRegionHit(drawn, geometry, 'g', true)).toMatchObject({
			sourceKind: 'room-floor',
			sourceId: mezzanineId,
			subRef: null,
			carrierId: regionId,
		});
	});

	it('keeps the Region for a tool (Erase)', () => {
		expect(drawnRegionHit(drawn, geometry, 'g', false)).toMatchObject({
			sourceKind: 'region',
			sourceId: regionId,
			subRef: { kind: 'component', componentId: 'top' },
		});
	});

	it('keeps the Region for a selection of its underside', () => {
		const underside = { ...drawn, region: { ...drawn.region, face: 'underside' as const } };
		expect(
			drawnRegionHit({ ...underside, surfaceRef: undefined }, geometry, 'g', true),
		).toMatchObject({ sourceKind: 'region', sourceId: regionId });
	});
});
