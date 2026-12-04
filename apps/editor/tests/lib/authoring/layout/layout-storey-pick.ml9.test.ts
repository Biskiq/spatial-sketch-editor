/**
 * ML9 (§6.6, §6.12): in the 3D reading every visible subject on every Level is
 * pickable, and the surface under the pointer is the one that answers.
 *
 * A Gallery stacked on Ground by `Add a floor above` puts a Ground Wall's face
 * behind the Gallery Wall above it on screen. The Layout pick reads the
 * whole-building Plan in 3D and ranks crossed faces by ray depth, so the Gallery
 * face selects the Gallery Wall and the Ground face selects the Ground Wall —
 * whichever Level the horizon is working on.
 */
import { describe, expect, it } from 'vitest';
import {
	createViewportCameraState,
	evaluateViewport,
	eyeOfInspectionPose,
	projectWorld,
	type ViewportEvaluation,
} from '@portfolio/camera-core/viewport';
import { compileLayoutDocumentFreshly } from '@portfolio/layout-core/geometry';
import { planAddFloorAbove } from '@portfolio/layout-core/level';
import { evaluateLayoutPlan, type PlanEvaluationResult } from '@portfolio/layout-core/world';

import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import type { StageAdapterContext, StagePickQuery } from '$lib/authoring/stage/stage-facade';
import { storey } from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };

function stacked() {
	const ground = storey('ground', 0, 3);
	const raised = planAddFloorAbove(
		ground,
		compileLayoutDocumentFreshly(ground).geometry,
		{ roomId: ground.rooms[0]!.id },
		captureFor('ml9-storey-pick'),
	);
	if (raised.kind !== 'planned') throw new Error(raised.message);
	const gallery = raised.document.levels.find((level) => level.id === raised.levelId)!;
	return {
		geometry: compileLayoutDocumentFreshly(raised.document).geometry,
		galleryId: raised.levelId,
		galleryDatum: gallery.elevation,
	};
}

/** A 3D view from in front of the z = 0 face, looking slightly down at the stack. */
function frontView(): ViewportEvaluation {
	for (let step = 0; step < 64; step += 1) {
		const azimuthRadians = (step / 64) * Math.PI * 2;
		const camera = createViewportCameraState({
			outputId: 'output-ml9-storey',
			sessionEpoch: 'session-ml9-storey',
			sourceRevision: 'content-ml9-storey',
			reading: '3d',
			pose: { target: [6, 3, 2], azimuthRadians, elevationRadians: 0.35, targetPlaneHeightMeters: 14 },
			sceneRadiusMeters: 12,
		} as never);
		const result = evaluateViewport(camera, RECT, 0, 1);
		if (result.kind !== 'evaluated') continue;
		const eye = eyeOfInspectionPose(result.evaluation.pose);
		if (eye[2] < -4 && Math.abs(eye[0] - 6) < 1) return result.evaluation;
	}
	throw new Error('no front view');
}

describe('ML9 · 3D picks the storey under the pointer', () => {
	const { geometry, galleryId, galleryDatum } = stacked();
	const view = frontView();
	const frontWall = (floorId: string) =>
		geometry.walls.find(
			(wall) =>
				wall.floorId === floorId &&
				wall.samples.every((sample) => Math.abs(sample.point[1]) < 1e-6),
		)!.wallId;

	function pickAt(point: readonly [number, number, number], workingDatum: number) {
		const projected = projectWorld(point as [number, number, number], view, view.token);
		if (projected.kind !== 'projected') throw new Error('probe did not project');
		// The 3D reading asks for the whole building whatever the horizon's Level.
		const planFor = (overrides?: { readonly vertical: 'whole' }): PlanEvaluationResult =>
			evaluateLayoutPlan(
				geometry,
				{ cutHeightMeters: 1.2, depthMeters: 100, lateralSpanHalfWidthMeters: null, sourceKindFilter: null, reveal: [] },
				{
					generationId: 'ml9-storey-pick',
					target: [6, 2],
					datumMeters: workingDatum,
					...overrides,
				},
			);
		const provider = createPlanPickProvider(planFor, () => [], () => null, () => null);
		const context = {
			snapshot: { compileGeneration: 'ml9-storey-pick', domain: { geometry, datumMeters: 0 } },
			evaluation: view,
			evaluationId: 'evaluation',
			pickScene: () => null,
		} as unknown as StageAdapterContext;
		const query = { evaluationId: 'evaluation', css: projected.css, purpose: 'select', tool: null } as StagePickQuery;
		return provider(query, context)?.hit ?? null;
	}

	for (const [label, datum] of [
		['Ground', 0],
		['the Gallery', 1],
	] as const) {
		it(`selects each storey's own front Wall while working on ${label}`, () => {
			const working = datum === 0 ? 0 : galleryDatum;
			expect(pickAt([6, 1.5, 0], working)).toMatchObject({ sourceKind: 'wall', sourceId: frontWall('ground') });
			expect(pickAt([6, galleryDatum + 1.5, 0], working)).toMatchObject({
				sourceKind: 'wall',
				sourceId: frontWall(galleryId),
			});
		});
	}
});
