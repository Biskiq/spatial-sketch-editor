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

describe('S03 no-task press routing', () => {
	it('offers the press to an armed no-task surface tool without a selection', async () => {
		const { facade } = await mount(undefined, false);
		const id = evaluate(facade);
		const layout = vi.fn(() => true);
		const scene = vi.fn(() => true);
		facade.registerStageAdapter({ id: 'layout', pressWhenNoTask: true, pointerIntent: layout });
		facade.registerStageAdapter({
			id: 'scene',
			pressWhenNoTask: true,
			pointerWhenNoSelection: () => true,
			pointerIntent: scene,
		});
		const down = { phase: 'down' as const, css: [0, 0] as const, evaluationId: id };
		expect(facade.pointerIntent(down)).toEqual({
			claimed: true,
			adapterId: 'scene',
			surfaceTool: true,
		});
		expect(scene).toHaveBeenCalledOnce();
		expect(layout).not.toHaveBeenCalled();
	});
	it('asks no adapter without a selection and only Layout for its selection', async () => {
		const { facade } = await mount(undefined, false);
		const id = evaluate(facade);
		const layout = vi.fn(() => true);
		const scene = vi.fn(() => true);
		facade.registerStageAdapter({ id: 'scene', pressWhenNoTask: true, pointerIntent: scene });
		facade.registerStageAdapter({ id: 'layout', pressWhenNoTask: true, pointerIntent: layout });
		const down = { phase: 'down' as const, css: [0, 0] as const, evaluationId: id };
		expect(facade.pointerIntent(down).claimed).toBe(false);
		expect(layout).not.toHaveBeenCalled();
		expect(scene).not.toHaveBeenCalled();
		const fragment = facade.eligibleFragments().find((item) => item.ref.sourceKind === 'wall')!;
		facade.select({ sourceId: fragment.ref.sourceId, sourceKind: fragment.ref.sourceKind, generationId: fragment.ref.generationId, ref: fragment.ref });
		expect(facade.pointerIntent(down)).toEqual({ claimed: true, adapterId: 'layout' });
		expect(layout).toHaveBeenCalledOnce();
		expect(scene).not.toHaveBeenCalled();
	});
	it('never offers a Scene selection press to Layout', async () => {
		const base = await enclosureProject(STARTER_ENCLOSURE_POINTS);
		const scene = { formatVersion: 1 as const, textures: [], materials: [], navigationNodes: [], connections: [], entities: [{
			kind: 'primitive' as const, primitive: 'box' as const, id: 'selected-box', name: 'Box', dimensions: { width: 1, height: 1, depth: 1 },
			materialId: 'plaster-warm' as const, castShadow: true, receiveShadow: true, position: [2, .5, -2] as [number, number, number], rotation: [0, 0, 0] as [number, number, number]
		}] };
		const source = await createUnitProject({ id: base.id, name: base.name, layout: base.units.layout.data, scene });
		const { facade } = await mount(source, false);
		const id = evaluate(facade);
		const layout = vi.fn(() => true), sceneClaim = vi.fn(() => true);
		facade.registerStageAdapter({ id: 'layout', pressWhenNoTask: true, pointerIntent: layout });
		facade.registerStageAdapter({ id: 'scene', pressWhenNoTask: true, pointerIntent: sceneClaim });
		const reference = sceneEntityReference('selected-box', facade.snapshot().domain.unitRevisions.scene);
		expect(facade.setSelection({ ordered: [{ reference }], primary: reference }).kind).toBe('selected');
		const direct = facade.pointerIntent({ phase: 'down', css: [0, 0], evaluationId: id });
		expect(direct).toEqual({ claimed: true, adapterId: 'scene' });
		// An ordinary selection press is not an armed surface tool: its release
		// click still belongs to selection, exactly as before D8d.
		expect(direct).not.toHaveProperty('surfaceTool');
		expect(layout).not.toHaveBeenCalled();
		expect(sceneClaim).toHaveBeenCalledOnce();
	});
	it('keeps the subject projection identity across selection and refreshes it for contributions', async () => {
		const { facade, snapshot } = await mount();
		const reference = sceneEntityReference('stable-box', snapshot.domain.unitRevisions.scene);
		const subject = {
			id: 'scene:entity:stable-box',
			label: 'Stable box',
			reference,
			worldPoint: [0, 0, 0] as [number, number, number]
		};
		const unregister = facade.registerStageAdapter({ id: 'stable-subject-probe', subjects: [subject] });
		if (unregister.kind !== 'registered') throw new Error('the subject probe was refused');
		const before = facade.subjects();
		expect(before).toContain(subject);

		const fragment = facade.eligibleFragments().find((item) => item.ref.sourceKind === 'wall')!;
		const layoutReference = {
			version: 1 as const,
			domain: 'layout' as const,
			revision: { kind: 'exact' as const, contentRevision: snapshot.domain.unitRevisions.layout },
			subject: { kind: 'wall' as const, id: fragment.ref.sourceId },
			instancePath: [],
			location: {
				kind: 'layout-location' as const,
				levelId: snapshot.domain.layoutLevelId,
				structureInstancePath: []
			},
			componentId: null,
			capabilityId: null
		};
		expect(facade.setSelection({ ordered: [{ reference: layoutReference }], primary: layoutReference }).kind).toBe('selected');
		expect(facade.subjects()).toBe(before);

		const second = facade.registerStageAdapter({
			id: 'second-subject-probe',
			subjects: [{
				...subject,
				id: 'scene:entity:second-box',
				label: 'Second box',
				reference: sceneEntityReference('second-box', snapshot.domain.unitRevisions.scene)
			}]
		});
		if (second.kind !== 'registered') throw new Error('the second subject probe was refused');
		const afterContribution = facade.subjects();
		expect(afterContribution).not.toBe(before);
		expect(afterContribution.some((item) => item.id === 'scene:entity:second-box')).toBe(true);

		second.dispose();
		expect(facade.subjects()).not.toBe(afterContribution);
		unregister.dispose();
	});

});
