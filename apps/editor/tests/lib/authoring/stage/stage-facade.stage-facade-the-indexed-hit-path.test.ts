/**
 * The Stage facade is the **consumer boundary** of `T1.viewport-projection@1`.
 *
 * Four claims are pinned here, in the order the seam makes them:
 *
 * 1. one evaluation drives the meshes, the Plan and the hit path, so the render
 *    and the selection cannot disagree about which generation is live;
 * 2. a source the Plan excludes can never intercept input, and Reveal widens the
 *    **hit** path as well as display — the same room floor is unpickable while it
 *    is `filtered-type` and pickable once it is revealed;
 * 3. there is one selection owner, one task home and one gesture lease, and an
 *    adapter that requires a capability this host does not provide refuses to
 *    mount rather than mounting degraded;
 * 4. inspection ownership is the landed ticket protocol's answer: a viewing intent
 *    presented without the live claim is `superseded`, never silently applied.
 *
 * Every source here is built through the retained chain planner and admitted
 * through the one admission path, so the suite exercises the host on real
 * current-format documents rather than on hand-written shapes.
 */
import { describe, expect, it, vi } from 'vitest';
import { VIEWPORT_READING_TRANSITION_SECONDS } from '@portfolio/camera-core/viewport';
import { sceneEntityReference } from '$lib/authoring/adapters/scene/placement';
import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import { resolveStagePick } from '$lib/authoring/stage/stage-pick';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-facade';
import { createEmptyWallFirstLayoutDocument, planCreateWallFirstOpening, planWallChain } from '@portfolio/layout-core/wall';
import { planFragmentOf } from '@portfolio/layout-core/world';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import {
	admitSource,
	type AdmissionContext,
	type StageReadSnapshot
} from '$lib/authoring/stage/source-admission';
import { createStageSession, type StageSession } from '$lib/authoring/stage/stage-session';
import type { StageHeightTick } from '$lib/authoring/stage/stage-height-sheet';
import {
	createStageFacade,
	HOST_STAGE_CAPABILITIES,
	type StageFacade
} from '$lib/authoring/stage/stage-facade';
import { STARTER_ENCLOSURE_POINTS } from '$lib/authoring/stage/starter-gallery';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import {
	admissionContext,
	enclosureProject,
	enclosureWithDoor,
	evaluate,
	fragmentCentre,
	mount,
	PROJECT_ID,
	RECT,
	type Mounted
} from './stage-facade-fixtures';


/**
 * The Plan is **retained across a camera move**, because a pan is not a Plan
 * change.
 *
 * `evaluateLayoutPlan` reads the inspection target in one place only, the
 * `lateral-span` stage, whose provider default is explicit unbounded coverage. So
 * a pan cannot change a fragment, a membership row, a stream or a bound — yet the
 * host used to re-evaluate the whole Plan on every pan frame and hand every
 * consumer a new object to re-derive from. These tests pin the retention *and* its
 * two boundaries: an input that does matter still re-evaluates, and a bounded
 * lateral span goes back to depending on the target.
 */

/**
 * The indexed hit path is a **broad phase**, so it can only ever remove work —
 * never a candidate.
 *
 * Each eligible fragment's own drawn vertices project to a point at distance `0`
 * from itself, which is inside the tolerance by definition. If the index pruned
 * any fragment that can be hit, one of these points would answer `no-fragment`.
 */


/**
 * E3 — identity retention at the Camera host and at the facade's output boundary.
 *
 * A settled Stage refreshes every display frame. These are the two identities
 * that make that refresh publish nothing: the Camera returns its previous
 * evaluation for identical inputs, and the facade returns its previous
 * contribution arrays until one of their inputs changes.
 */

describe('Stage facade — the indexed hit path never prunes a real hit', () => {
	it('resolves at every eligible fragment’s own projected vertices', async () => {
		const { facade } = await mount(await enclosureWithDoor());
		const id = evaluate(facade);
		const eligible = facade.eligibleFragments();
		expect(eligible.length).toBeGreaterThan(0);
		let resolved = 0;
		for (const fragment of eligible) {
			const geometry = fragment.geometry;
			const points: readonly LayoutVec2[] =
				geometry.kind === 'span'
					? [geometry.start, geometry.end]
					: geometry.kind === 'polyline'
						? geometry.polyline
						: geometry.polygon;
			for (const point of points) {
				const projected = facade.projectWorld(
					[point[0], fragment.elevationMeters, point[1]],
					id
				);
				if (projected.kind !== 'projected') continue;
				const hit = facade.resolveSourceHit({ evaluationId: id, css: projected.css });
				expect(
					hit.kind,
					`the index pruned ${fragment.ref.sourceId} at one of its own vertices`
				).toBe('resolved');
				if (hit.kind === 'resolved') resolved += 1;
			}
		}
		expect(resolved).toBeGreaterThan(0);
	});

	it('is deterministic at the same pointer and identical after a pan', async () => {
		const { facade } = await mount(await enclosureWithDoor());
		const id = evaluate(facade);
		const fragment = facade.eligibleFragments()[0]!;
		const centre = fragmentCentre(fragment);
		if (centre === null) throw new Error('the fixture fragment has no centre');
		const projected = facade.projectWorld(centre, id);
		if (projected.kind !== 'projected') throw new Error('the fixture centre did not project');
		const first = facade.resolveSourceHit({ evaluationId: id, css: projected.css });
		expect(facade.resolveSourceHit({ evaluationId: id, css: projected.css })).toEqual(first);

		// A pan keeps the retained Plan, so the same subject is still reachable through
		// the same retained index: re-projected, not re-derived.
		facade.acquireInspection('exclusive');
		facade.requestViewingIntent(
			{ kind: 'pan', deltaCss: [18, 12], rect: RECT },
			facade.inspectionTicket(),
			1
		);
		const movedId = evaluate(facade);
		const reprojected = facade.projectWorld(centre, movedId);
		if (reprojected.kind !== 'projected') return;
		const after = facade.resolveSourceHit({ evaluationId: movedId, css: reprojected.css });
		expect(after.kind).toBe('resolved');
	});
});
