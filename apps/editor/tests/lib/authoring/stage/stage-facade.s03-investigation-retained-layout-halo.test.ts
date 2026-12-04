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

describe('S03 investigation — retained Layout halo', () => {
	it('can resolve a Wall at a point not on the pointer ray', async () => {
		const { facade } = await mount(await enclosureWithDoor());
		const id = evaluate(facade);
		const walls = facade.eligibleFragments().filter((fragment) => fragment.ref.sourceKind === 'wall');
		const compiled = facade.snapshot().domain.geometry.walls;
		let example: { css: readonly [number, number]; separation: number } | null = null;
		for (const fragment of walls) {
			if (fragment.geometry.kind !== 'span' || example !== null) continue;
			// In 3D a face under the pointer outranks a near miss, so a halo answers only
			// off every drawn face: just past a Wall's top edge.
			const top = compiled.find((wall) => wall.wallId === fragment.ref.sourceId)?.height ?? 0;
			for (const endpoint of [fragment.geometry.start, fragment.geometry.end]) {
				const projected = facade.projectWorld([endpoint[0], top, endpoint[1]], id);
				if (projected.kind !== 'projected') continue;
				for (let dx = -7; dx <= 7 && example === null; dx += 2) for (let dy = -7; dy <= 7 && example === null; dy += 2) {
					const css: [number, number] = [projected.css[0] + dx, projected.css[1] + dy];
					const hit = facade.resolveSourceHit({ evaluationId: id, css });
					const ray = facade.pointerRay(css, id);
					if (hit.kind !== 'resolved' || hit.hit.sourceKind !== 'wall' || ray.kind !== 'ray') continue;
					const d = hit.hit.worldPoint.map((v, i) => v - ray.ray.origin[i]!);
					const t = d.reduce((sum, v, i) => sum + v * ray.ray.direction[i]!, 0);
					const separation = Math.hypot(...d.map((v, i) => v - t * ray.ray.direction[i]!));
					if (separation > 0.001) example = { css, separation };
				}
			}
		}
		expect(example).not.toBeNull();
		const context = { snapshot: facade.snapshot(), evaluation: facade.evaluation()!, evaluationId: id } as StageAdapterContext;
		const provider = createPlanPickProvider(() => facade.plan());
		const halo = provider({ css: example!.css, evaluationId: id, purpose: 'select', tool: null }, context);
		expect(halo?.hit.sourceKind).toBe('wall');
		expect(halo?.depthMeters).toBeNull();
		const exact = { ...halo!, depthMeters: 12, cssDistance: 3 };
		const providers = [
			{ adapterId: 'layout', binding: { pick: () => halo } },
			{ adapterId: 'scene', binding: { pick: () => exact } }
		];
		const query = { css: example!.css, evaluationId: id, purpose: 'select' as const, tool: null };
		expect(resolveStagePick(query, providers, context, '3d')?.adapterId).toBe('scene');
		expect(resolveStagePick(query, [providers[0]!], context, '3d')?.adapterId).toBe('layout');
	});
});
