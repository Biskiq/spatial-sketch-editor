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

describe('Stage viewport output identity (E3)', () => {
	it('returns the identical Camera evaluation until an input changes', async () => {
		const { facade } = await mount();
		const first = facade.camera.evaluate(RECT, 0);
		expect(first.kind).toBe('evaluated');
		if (first.kind !== 'evaluated') return;
		const retained = first.evaluation;

		const repeated = facade.camera.evaluate(RECT, 0.5);
		expect(repeated.kind).toBe('evaluated');
		if (repeated.kind !== 'evaluated') return;
		expect(repeated.evaluation).toBe(retained);

		facade.camera.applyIntent({ kind: 'pan', deltaCss: [10, 0], rect: RECT }, 0.5);
		const panned = facade.camera.evaluate(RECT, 0.5);
		expect(panned.kind).toBe('evaluated');
		if (panned.kind !== 'evaluated') return;
		expect(panned.evaluation).not.toBe(retained);

		const resized = facade.camera.evaluate({ ...RECT, width: RECT.width - 100 }, 0.5);
		expect(resized.kind).toBe('evaluated');
		if (resized.kind !== 'evaluated') return;
		expect(resized.evaluation).not.toBe(panned.evaluation);

		facade.camera.rebaseSource('source-next');
		expect(facade.camera.evaluation()).toBeNull();
		const rebased = facade.camera.evaluate(RECT, 0.5);
		expect(rebased.kind).toBe('evaluated');
		if (rebased.kind !== 'evaluated') return;
		expect(rebased.evaluation).not.toBe(resized.evaluation);
	});

	it('retains contributed output arrays until an input changes', async () => {
		const { facade } = await mount();
		facade.camera.evaluate(RECT, 0);
		facade.registerStageAdapter({
			id: 'e3-identity-probe',
			overlay: () => [{ id: 'probe-marker', css: [12, 18], label: 'probe' }],
			guides: () => [{ id: 'probe-guide', role: 'selection', segments: [] }],
			candidatePreview: () => [
				{ id: 'probe-candidate', role: 'subject', polygons: [], segments: [], labels: [] }
			],
			ghosts: () => []
		});

		const overlays = facade.overlays();
		const guides = facade.guides();
		const candidates = facade.candidatePreviews();
		const ghosts = facade.ghosts();
		expect(facade.overlays()).toBe(overlays);
		expect(facade.guides()).toBe(guides);
		expect(facade.candidatePreviews()).toBe(candidates);
		expect(facade.ghosts()).toBe(ghosts);

		// An adapter's own surface change is explicit; the read then rebuilds once.
		facade.notifySurfaceChange();
		const changed = facade.overlays();
		expect(changed).not.toBe(overlays);
		expect(facade.overlays()).toBe(changed);

		// A selection change is a new input even when the contributed content is
		// textually the same.
		const fragment = facade.eligibleFragments()[0];
		expect(fragment).toBeDefined();
		if (fragment === undefined) return;
		facade.select({
			sourceId: fragment.ref.sourceId,
			sourceKind: fragment.ref.sourceKind,
			generationId: fragment.ref.generationId,
			ref: fragment.ref
		});
		const selected = facade.overlays();
		expect(selected).not.toBe(changed);
		expect(facade.overlays()).toBe(selected);
	});
});
