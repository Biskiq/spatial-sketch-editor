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

describe('Stage facade — the Plan is retained across a camera move that cannot change it', () => {
	it('answers a pan with the same evaluation, still reporting the live target', async () => {
		const { facade } = await mount();
		evaluate(facade);
		const first = facade.plan();
		expect(first.kind).toBe('evaluated');
		if (first.kind !== 'evaluated') return;

		const acquired = facade.acquireInspection('exclusive');
		expect(acquired.kind).toBe('acquired');
		const targetBefore = facade.camera.state().pose.target;
		for (let step = 0; step < 6; step += 1) {
			const panned = facade.requestViewingIntent(
				{ kind: 'pan', deltaCss: [24, -16], rect: RECT },
				facade.inspectionTicket(),
				1 + step
			);
			expect(panned.kind).toBe('accepted');
		}
		expect(facade.camera.state().pose.target).not.toEqual(targetBefore);

		const again = facade.plan();
		expect(again).toBe(first);
		if (again.kind !== 'evaluated') return;
		// The retained object is not a frozen snapshot of a stale view: the echo follows
		// the camera without rebuilding the fragments.
		expect(again.plan.target).toEqual([
			facade.camera.state().pose.target[0],
			facade.camera.state().pose.target[2]
		]);
		expect(again.plan.fragments).toBe(first.plan.fragments);
	});

	it('re-evaluates when a parameter that does matter changes', async () => {
		const { facade } = await mount();
		evaluate(facade);
		const first = facade.plan();
		if (first.kind !== 'evaluated') throw new Error('the fixture Plan did not evaluate');

		// `reveal` widens eligibility, so it must produce a new evaluation.
		const revealedId = first.plan.membership[0]!.sourceId;
		facade.setPlanParameters({ reveal: [revealedId] });
		const revealed = facade.plan();
		expect(revealed).not.toBe(first);
		if (revealed.kind !== 'evaluated') throw new Error('the revealed Plan did not evaluate');
		expect(revealed.plan.reveal).toEqual([revealedId]);

		// And the target-independent retention resumes from the new evaluation.
		const before = facade.camera.state().pose.target;
		facade.acquireInspection('exclusive');
		facade.requestViewingIntent(
			{ kind: 'pan', deltaCss: [30, 0], rect: RECT },
			facade.inspectionTicket(),
			1
		);
		expect(facade.camera.state().pose.target).not.toEqual(before);
		expect(facade.plan()).toBe(revealed);
	});

	it('names its own dependencies, so a presenter cannot guess them wrong', async () => {
		const { facade } = await mount();
		evaluate(facade);
		const before = facade.planDependencyKey();

		// Unbounded span: a pan names the same evaluation.
		facade.acquireInspection('exclusive');
		facade.requestViewingIntent(
			{ kind: 'pan', deltaCss: [26, 0], rect: RECT },
			facade.inspectionTicket(),
			1
		);
		expect(facade.planDependencyKey()).toBe(before);

		// A parameter that changes the result names a different one.
		facade.setPlanParameters({ cutHeightMeters: 2.4 });
		const afterParameter = facade.planDependencyKey();
		expect(afterParameter).not.toBe(before);
		expect(facade.plan()).toBe(facade.plan());

		// A bounded span makes the target an input again, so the target re-enters the
		// key — the case a presenter keyed on "target never matters" would get wrong.
		facade.setPlanParameters({ lateralSpanHalfWidthMeters: 4 });
		const bounded = facade.planDependencyKey();
		facade.requestViewingIntent(
			{ kind: 'pan', deltaCss: [26, 0], rect: RECT },
			facade.inspectionTicket(),
			2
		);
		expect(facade.planDependencyKey()).not.toBe(bounded);
	});

	it('depends on the target again when the lateral span is bounded', async () => {
		const { facade } = await mount();
		evaluate(facade);
		facade.setPlanParameters({ lateralSpanHalfWidthMeters: 3 });
		const first = facade.plan();
		if (first.kind !== 'evaluated') throw new Error('the bounded Plan did not evaluate');
		facade.acquireInspection('exclusive');
		// Pan far enough that the bounded span must exclude what it included before.
		for (let step = 0; step < 8; step += 1) {
			facade.requestViewingIntent(
				{ kind: 'pan', deltaCss: [40, 0], rect: RECT },
				facade.inspectionTicket(),
				1 + step
			);
		}
		const moved = facade.plan();
		expect(moved).not.toBe(first);
		if (moved.kind !== 'evaluated') return;
		expect(moved.plan.target).toEqual([
			facade.camera.state().pose.target[0],
			facade.camera.state().pose.target[2]
		]);
	});
});
