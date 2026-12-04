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
import { createStageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { mountStageAdapter } from '$lib/authoring/stage/stage-adapter-host';
import { createAdapter as layoutAdapter } from '$lib/authoring/adapters/layout.adapter';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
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
		document: raised.document,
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

describe('ML9 · whole-building 3D picking through the facade', () => {
	async function mountedStackedFacade() {
		const { document, geometry, galleryDatum } = stacked();
		const project = await createUnitProject({
			id: 'ml9-whole-depth',
			name: 'ML9 whole depth',
			layout: document,
			scene: {
				formatVersion: 1,
				textures: [],
				materials: [],
				entities: [],
				navigationNodes: [],
				connections: [],
			},
		});
		const admitted = await admitSource(project, {
			sessionEpoch: 'ml9-whole-depth',
			acceptedRevision: { projectId: project.id, revisionId: 'ml9-whole-depth' },
		});
		if (admitted.kind !== 'admitted') throw new Error(`fixture admission refused: ${admitted.kind}`);
		const snapshot = admitted.snapshot;
		const session = createStageSession({ sessionEpoch: snapshot.sessionEpoch });
		session.replace(snapshot);
		const facade = createStageFacade({ snapshot, session });
		facade.acquireInspection('exclusive');
		facade.camera.evaluate(RECT, 1);
		const host = createStageAcceptanceHost({
			facade,
			sessionEpoch: snapshot.sessionEpoch,
			baseline: {
				revision: snapshot.acceptedRevision,
				source: project,
				canonicalJson: snapshot.canonicalJson,
				sourceContentId: snapshot.sourceContentId,
			},
			planners: [],
		});
		const registration = mountStageAdapter(facade, host, layoutAdapter);
		if (registration.kind !== 'registered') throw new Error('the Layout adapter did not register');
		return { facade, host, geometry, galleryDatum };
	}

	it('picks the Ground storey when the horizon Slice depth would exclude it', async () => {
		const mounted = await mountedStackedFacade();
		try {
			mounted.facade.camera.applyIntent({ kind: 'set-reading', reading: '3d' }, 2);
			mounted.facade.camera.evaluate(RECT, 4);
			// A Ground wall is behind the Gallery from the north; face the front so the
			// ray reaches the Ground storey rather than a Gallery surface above it.
			const eye = eyeOfInspectionPose(mounted.facade.camera.state().pose);
			const target = mounted.facade.camera.state().pose.target;
			if (eye[2] > target[2]) {
				mounted.facade.camera.applyIntent(
					{ kind: 'orbit', deltaAzimuthRadians: Math.PI, deltaElevationRadians: 0 },
					5,
				);
				mounted.facade.camera.evaluate(RECT, 8);
			}
			// The horizon's Slice narrows the storey Plan to half a metre below its cut.
			mounted.facade.setPlanParameters({ datumMeters: mounted.galleryDatum, depthMeters: 0.5 });
			const storey = mounted.facade.plan();
			expect(storey.kind).toBe('evaluated');
			if (storey.kind !== 'evaluated') return;

			const evaluationId = mounted.facade.evaluationId()!;
			const projected = mounted.facade.projectWorld([6, 1.5, 0], evaluationId);
			expect(projected.kind).toBe('projected');
			if (projected.kind !== 'projected') return;
			const hit = mounted.facade.resolveSourceHit({ css: projected.css, evaluationId });
			expect(hit.kind).toBe('resolved');
			if (hit.kind !== 'resolved') return;
			const picked = mounted.geometry.walls.find((wall) => wall.wallId === hit.hit.sourceId);
			expect(picked?.floorId).toBe('ground');
			expect(
				storey.plan.membership.find((row) => row.sourceId === hit.hit.sourceId)?.reason,
			).toBe('outside-depth');
		} finally {
			mounted.facade.dispose();
			mounted.host.dispose();
		}
	});
});
