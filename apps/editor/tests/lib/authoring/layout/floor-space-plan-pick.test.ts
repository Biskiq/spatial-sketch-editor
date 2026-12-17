/**
 * Plan picking reads a floor-backed Space's floor at its own elevation through
 * the Plan's physical tier.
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
import {
	compileWallFirstLayoutGeometry,
	faceArea,
	ownedFloorArea,
	pointInPolygon,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { planCreateTerrace, planCreateVoid } from '@portfolio/layout-core/room';
import { planWallChain } from '@portfolio/layout-core/wall';
import { evaluateLayoutPlan } from '@portfolio/layout-core/world';
import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import { drawnRegionHit } from '$lib/authoring/layout/plan-surface-ref';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import { projectRoomLabels, roomLabelFacts } from '$lib/authoring/stage/room-labels';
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

function planView() {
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
	return view.evaluation;
}

function planSelector(geometry: CompiledLayoutGeometry) {
	const evaluation = planView();
	return function selectAt([x, z]: LayoutVec2, datumMeters: number, erase = false) {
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
	};
}

describe('Plan picks a Space floor through the physical tier', () => {
	const { geometry, hallId, mezzanineId } = hallWithMezzanine();
	const selectAt = planSelector(geometry);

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

describe('a 3D click on the drawn floor selects the Space', () => {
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

describe('Plan picks on a terrace with a raised pavilion', () => {
	function pavilionOnTerrace() {
		const ground = storey('ground', 0, 1, 1);
		const terrace = planCreateTerrace({
			baseline: ground,
			capture: captureFor('terracebirth'),
			intent: { footprint: box(2, 0, 11, 8), elevation: 0.3, thickness: 0.1 },
		});
		if (terrace.kind !== 'success') throw new Error(JSON.stringify(terrace));
		const pavilion = planWallChain({
			baseline: terrace.document,
			levelId: 'ground',
			points: box(3, 2, 7, 6),
			height: 2.4,
			close: true,
			baseOffset: 0.3,
			capture: captureFor('pavilion'),
		});
		if (pavilion.kind !== 'success') throw new Error(JSON.stringify(pavilion));
		const born = pavilion.document.rooms.find(
			(room) => !terrace.document.rooms.some(({ id }) => id === room.id),
		)!;
		return {
			geometry: compileWallFirstLayoutGeometry(pavilion.document).geometry,
			rooms: pavilion.document.rooms,
			terraceId: terrace.createdRoomId!,
			pavilionId: born.id,
		};
	}
	const { geometry, rooms, terraceId, pavilionId } = pavilionOnTerrace();
	const selectAt = planSelector(geometry);

	it('selects the terrace beside the pavilion', () => {
		expect(selectAt([9.5, 4], 0)).toMatchObject({ sourceKind: 'room-floor', sourceId: terraceId });
	});

	it('keeps the landed walled-claim rule inside the pavilion (D7): the carrier, with the claim', () => {
		// A walled Room's claim on a slab selects the slab, as before SP3; Paint
		// still reaches the pavilion's own floor through the surface reference.
		expect(selectAt([5, 4], 0)).toMatchObject({
			sourceKind: 'region',
			surfaceRef: { kind: 'room-floor', roomId: pavilionId },
		});
	});

	it('labels the terrace with the owned area its Card reads; the pavilion keeps its floor area', () => {
		const labels = new Map(roomLabelFacts(geometry, rooms).map((fact) => [fact.id, fact.area]));
		const owned = ownedFloorArea(geometry, terraceId)!;
		expect(labels.get(terraceId)).toBeCloseTo(owned, 9);
		expect(owned).toBeLessThan(72);
		const pavilion = geometry.rooms.find(({ roomId }) => roomId === pavilionId)!;
		expect(labels.get(pavilionId)).toBe(faceArea({ polygon: pavilion.floorPolygon }));
		expect(owned + labels.get(pavilionId)!).toBeCloseTo(72, 6);
	});

	it('anchors the terrace label on its own floor and leaves the nested pavilion label visible', () => {
		const facts = roomLabelFacts(geometry, rooms);
		const { world } = facts.find(({ id }) => id === terraceId)!;
		const point: LayoutVec2 = [world[0], world[2]];
		const pavilion = geometry.rooms.find(({ roomId }) => roomId === pavilionId)!;
		expect(pointInPolygon(point, pavilion.floorPolygon)).toBe(false);
		const terrace = geometry.rooms.find(({ roomId }) => roomId === terraceId)!;
		expect(terrace.floorRings!.some((ring) => pointInPolygon(point, ring))).toBe(true);
		const labels = projectRoomLabels(facts, ([x, , z]) => [x * 100, z * 100], 0.01);
		expect(labels.map(({ id }) => id)).toEqual(expect.arrayContaining([terraceId, pavilionId]));
	});
});

it('places a gallery Space label outside a central opening without counting the opening area', () => {
	const gallery = planCreateTerrace({
		baseline: storey('gallery', 4, 3, 8),
		capture: captureFor('terrace-gallery-label'),
		intent: { footprint: box(14, 0, 24, 8), elevation: 0, thickness: 0.3 },
	});
	if (gallery.kind !== 'success') throw new Error(JSON.stringify(gallery));
	const plan = planCreateVoid({
		baseline: gallery.document,
		capture: captureFor('opening-gallery-label'),
		intent: {
			levelId: 'gallery',
			contour: { center: [19, 4], width: 4, depth: 4 },
			cuts: [gallery.regionId],
			span: { bottom: -0.4, top: 0.05 },
		},
	});
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	const { geometry } = compileWallFirstLayoutGeometry(plan.document);
	const label = roomLabelFacts(geometry, plan.document.rooms).find(
		({ id }) => id === gallery.createdRoomId,
	)!;
	expect(label.area).toBeCloseTo(64, 9);
	expect(label.span).toBeCloseTo(10, 9);
	expect(pointInPolygon([label.world[0], label.world[2]], box(17, 2, 21, 6))).toBe(false);
});

describe('Room labels on the Plan', () => {
	it('uses usable compiled area and a strict interior position on a concave floor, then declutters labels', () => {
		const polygon: [number, number][] = [[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]];
		const geometry = { rooms: [{ roomId: 'r', floorPolygon: polygon, floorElevation: 2 }] } as unknown as CompiledLayoutGeometry;
		const facts = roomLabelFacts(geometry, [{ id: 'r', name: 'Gallery' }]);
		expect(facts[0]?.area).toBe(5);
		expect(facts[0]?.world[1]).toBe(2);
		expect(pointInPolygon([facts[0]!.world[0], facts[0]!.world[2]], polygon)).toBe(true);
		expect(projectRoomLabels(facts, point => [point[0] * 100, point[2] * 100], .01)).toMatchObject([{ name: 'Gallery', area: 5 }]);
		expect(projectRoomLabels(facts, point => [point[0], point[2]], 1)).toEqual([]);
		expect(projectRoomLabels([...facts, { ...facts[0]!, id: 'overlap' }], () => [100,100], .01)).toHaveLength(1);
		expect(roomLabelFacts({ rooms: [] } as unknown as CompiledLayoutGeometry, [{ id: 'draft', name: 'Draft' }])).toEqual([]);
		const renamed = roomLabelFacts(geometry, [{ id: 'r', name: 'East wing' }]);
		expect(renamed[0]?.name).toBe('East wing');
	});
});
