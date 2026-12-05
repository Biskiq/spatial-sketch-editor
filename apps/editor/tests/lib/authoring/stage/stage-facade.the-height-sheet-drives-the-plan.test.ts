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
import { EMPTY_CHAIN_DRAFT } from '$lib/authoring/adapters/layout/chain';
import { inkTargetAt } from '$lib/authoring/adapters/layout/ink-targeting';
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

describe('the Height Sheet drives the Plan cut', () => {
	/** The placement stream one Wall earned in the current Plan evaluation. */
	function wallStream(facade: StageFacade, wallId: string): string | null {
		const result = facade.plan();
		return result.kind === 'evaluated' ? planFragmentOf(result.plan, wallId)?.ref.stream ?? null : null;
	}

	it('derives the Plan cut 1.2 m above the horizon, including a sunken pit', async () => {
		const base = await enclosureProject(STARTER_ENCLOSURE_POINTS);
		const layout = structuredClone(base.units.layout.data);
		const lowWallId = layout.walls[0]!.id;
		const highWallId = layout.walls[1]!.id;
		layout.walls[0]!.height = 2;
		layout.walls[1]!.height = 3;
		const source = await createUnitProject({ id: base.id, name: base.name, layout });
		const { facade } = await mount(source, false);

		// The cut consumer is registered by the facade itself; this test never calls
		// setPlanParameters. On open the horizon is the Floor's own floor (0 m) and
		// the Plan cut is 1.2 m above it, so the 2 m Wall spans the cut and the 3 m
		// Wall does too.
		expect(wallStream(facade, lowWallId)).toBe('cut');
		expect(wallStream(facade, highWallId)).toBe('cut');
		const acceptedRevision = facade.snapshot().acceptedRevision;
		const sourceContentId = facade.snapshot().sourceContentId;

		// A horizon at 1.0 m puts the derived cut at 2.2 m: the 2 m Wall is now
		// wholly below it and hidden, while the 3 m Wall still spans it. Nothing
		// set the cut directly.
		facade.heightSheet().set(1, 'drag');
		expect(wallStream(facade, lowWallId)).toBe('hidden');
		expect(wallStream(facade, highWallId)).toBe('cut');

		// A sunken horizon reads a pit: the cut is clamped 5 cm below Floor's datum
		// (the next datum above), so both floor-standing Walls are above the slice.
		facade.heightSheet().set(-0.5, 'drag');
		expect(wallStream(facade, lowWallId)).toBe('projected');
		expect(wallStream(facade, highWallId)).toBe('projected');

		facade.heightSheet().set(0, 'drag');
		expect(wallStream(facade, lowWallId)).toBe('cut');

		// The height is session view state: no revision, byte or history moved.
		expect(facade.snapshot().acceptedRevision).toBe(acceptedRevision);
		expect(facade.snapshot().sourceContentId).toBe(sourceContentId);
	});

	it('reads ticks only from owner declarations and drops them with their owner', async () => {
		const { facade } = await mount(undefined, false);
		evaluate(facade);
		let sceneTicks: readonly StageHeightTick[] = [
			{ kind: 'found', heightMeters: 0.75, label: 'Table top' }
		];
		facade.registerStageAdapter({
			id: 'layout',
			heightTicks: () => [
				{ kind: 'datum', heightMeters: 0, label: 'Floor' },
				{ kind: 'found', heightMeters: 0.9, label: 'Plinth' }
			]
		});
		facade.registerStageAdapter({ id: 'scene', heightTicks: () => sceneTicks });

		expect(facade.heightTicks().map((tick) => [tick.kind, tick.heightMeters, tick.label])).toEqual([
			['level', 0, 'Floor'],
			['surface', 0.75, 'Table top'],
			['surface', 0.9, 'Plinth']
		]);

		// The Scene binding declares nothing any more. The host computes no surface
		// of its own, so the 0.75 m tick disappears rather than being guessed.
		sceneTicks = [];
		expect(facade.heightTicks().map((tick) => tick.heightMeters)).toEqual([0, 0.9]);
	});

	it('publishes the height to a test-only role and creates no source effect', async () => {
		const { facade } = await mount(undefined, false);
		const seen: number[] = [];
		const off = facade.heightSheet().subscribe('probe', (height) => seen.push(height));
		const revision = facade.snapshot().acceptedRevision;
		facade.heightSheet().set(1.8, 'key');
		facade.heightSheet().addPin(0.75);
		facade.heightSheet().removePin(0.75);
		expect(seen).toEqual([1.8]);
		expect(facade.heightSheet().pins()).toEqual([]);
		expect(facade.snapshot().acceptedRevision).toBe(revision);
		off();
		facade.heightSheet().set(2.1, 'key');
		expect(seen).toEqual([1.8]);
	});

	it('lands a raised Ink press in Plan on an empty scene', async () => {
		// Empty Layout bounds give the Camera a one-metre scene radius, so the Plan
		// near plane stands 1 m below its eye. A height horizon at 2.6 m is above
		// that near origin; the mounted pointer must still resolve the plane.
		const source = await createUnitProject({ id: 'raised-plan-empty', name: 'Raised Plan' });
		const { facade } = await mount(source, false);
		facade.acquireInspection('exclusive');
		expect(facade.camera.applyIntent({ kind: 'set-reading', reading: 'plan' }, 0).kind).toBe(
			'accepted',
		);
		const evaluated = facade.camera.evaluate(RECT, 10);
		if (evaluated.kind !== 'evaluated') throw new Error('the Plan view did not evaluate');
		expect(evaluated.evaluation.renderedReading).toBe('plan');

		let context: StageAdapterContext | null = null;
		facade.registerStageAdapter({
			id: 'raised-plan-probe',
			bind(next) {
				context = next;
				return {};
			}
		});
		if (context === null) throw new Error('the Plan probe did not bind');
		facade.heightSheet().set(2.6, 'key');
		const target = inkTargetAt(
			{
				memory: { wallMode: 'line' },
				draft: () => EMPTY_CHAIN_DRAFT,
				document: source.units.layout.data,
				workingBaseMeters: () => 2.6,
				linePreviewBase: () => EMPTY_CHAIN_DRAFT,
				setSnap: () => {}
			},
			context,
			[RECT.width / 2, RECT.height / 2]
		);
		expect(target?.target).toEqual({ kind: 'free' });
	});
});
