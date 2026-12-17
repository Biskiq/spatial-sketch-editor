/**
 * Stage facade — picking, dispatch, Plan retention and the Height Sheet.
 *
 * One evaluation drives the Plan, the hit path and the pick providers. The Plan
 * is retained across camera-only pans, re-evaluates for parameters that matter,
 * and names its dependencies. Excluded sources never intercept input unless
 * Reveal widens the hit path. Layout/Scene dispatch priority, no-task press
 * routing, host-tool picks, investigated halos, and the Height Sheet-driven Plan
 * cut are pinned against real admitted sources.
 */
import { describe, expect, it, vi } from 'vitest';
import { VIEWPORT_READING_TRANSITION_SECONDS } from '@portfolio/camera-core/viewport';
import { planFragmentOf } from '@portfolio/layout-core/world';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { sceneEntityReference } from '$lib/authoring/adapters/scene/placement';
import { EMPTY_CHAIN_DRAFT } from '$lib/authoring/adapters/layout/chain';
import { inkTargetAt } from '$lib/authoring/adapters/layout/ink-targeting';
import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import { resolveStagePick } from '$lib/authoring/stage/stage-pick';
import type {
	StageAdapterContext,
	StageFacade
} from '$lib/authoring/stage/stage-facade';
import type { StageHeightTick } from '$lib/authoring/stage/stage-height-sheet';
import { STARTER_ENCLOSURE_POINTS } from '$lib/authoring/stage/starter-gallery';
import {
	enclosureProject,
	enclosureWithDoor,
	evaluate,
	fragmentCentre,
	mount,
	RECT
} from './stage-facade-fixtures';

const STARTER_CENTRE = STARTER_ENCLOSURE_POINTS.reduce<[number, number]>(
	(sum, point) => [
		sum[0] + point[0] / STARTER_ENCLOSURE_POINTS.length,
		sum[1] + point[1] / STARTER_ENCLOSURE_POINTS.length
	],
	[0, 0]
);

/** Acquire inspection and fit the enclosure, then return the live evaluation id. */
function fitEnclosure(facade: StageFacade): string {
	const bounds = facade.snapshot().domain.geometry.bounds;
	if (bounds === null) throw new Error('the enclosure has no bounds');
	expect(facade.acquireInspection('exclusive').kind).toBe('acquired');
	expect(
		facade.requestViewingIntent(
			{ kind: 'fit', bounds: { min: bounds.min, max: bounds.max }, rect: RECT },
			facade.inspectionTicket(),
			1
		).kind
	).toBe('accepted');
	return evaluate(facade);
}

describe('Stage facade — one evaluation, one Plan, one hit path', () => {
	it('names every Plan fragment with the compile generation and refuses stale evaluations', async () => {
		const { facade, snapshot } = await mount();
		const plan = facade.plan();
		expect(plan.kind).toBe('evaluated');
		if (plan.kind !== 'evaluated') return;

		expect(plan.plan.generationId).toBe(snapshot.compileGeneration);
		expect(plan.plan.fragments.length).toBeGreaterThan(0);
		for (const fragment of plan.plan.fragments) {
			expect(fragment.ref.generationId).toBe(snapshot.compileGeneration);
		}
		expect(facade.eligibleFragments().length).toBeGreaterThan(0);

		const id = evaluate(facade);
		const evaluation = facade.evaluation();
		expect(evaluation).not.toBeNull();
		if (evaluation === null) return;
		expect(id).toBe(
			`${evaluation.token.outputId}::${evaluation.token.sessionEpoch}::${evaluation.token.sourceRevision}::${evaluation.token.evaluationGeneration}`
		);
		const bounds = snapshot.domain.geometry.bounds;
		expect(bounds).not.toBeNull();
		if (bounds === null) return;
		const centre: [number, number, number] = [
			(bounds.min[0] + bounds.max[0]) / 2,
			(bounds.min[1] + bounds.max[1]) / 2,
			(bounds.min[2] + bounds.max[2]) / 2
		];
		expect(facade.projectWorld(centre, id).kind).toBe('projected');
		expect(facade.projectWorld(centre, 'not-the-live-evaluation').kind).toBe('failed');
		expect(facade.resolveSourceHit({ evaluationId: 'stale', css: [10, 10] })).toEqual({
			kind: 'failed',
			code: 'stale-evaluation'
		});
	});

	it('indexed hit path resolves every eligible fragment’s own vertices and stays deterministic after a pan', async () => {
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

		const fragment = facade.eligibleFragments()[0]!;
		const centre = fragmentCentre(fragment);
		if (centre === null) throw new Error('the fixture fragment has no centre');
		const projected = facade.projectWorld(centre, id);
		if (projected.kind !== 'projected') throw new Error('the fixture centre did not project');
		const first = facade.resolveSourceHit({ evaluationId: id, css: projected.css });
		expect(facade.resolveSourceHit({ evaluationId: id, css: projected.css })).toEqual(first);

		// A pan keeps the retained Plan, so the same subject stays reachable through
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
		expect(facade.resolveSourceHit({ evaluationId: movedId, css: reprojected.css }).kind).toBe(
			'resolved'
		);
	});

	it('keeps an excluded source unpickable, while Reveal widens the hit path too', async () => {
		const { facade } = await mount();
		const id = evaluate(facade);
		const defaultPlan = facade.plan();
		expect(defaultPlan.kind).toBe('evaluated');
		if (defaultPlan.kind !== 'evaluated') return;
		const floor = defaultPlan.plan.membership.find((row) => row.sourceKind === 'room-floor');
		expect(floor, 'the enclosure must compile a room-floor source').toBeDefined();
		if (floor === undefined) return;

		const interior: [number, number, number] = [STARTER_CENTRE[0], 0, STARTER_CENTRE[1]];
		const projected = facade.projectWorld(interior, id);
		expect(projected.kind).toBe('projected');
		if (projected.kind !== 'projected') return;
		const css: [number, number] = [projected.css[0], projected.css[1]];
		const before = facade.resolveSourceHit({ evaluationId: id, css });
		expect(before.kind === 'resolved' ? before.hit.sourceId : null).toBe(floor.sourceId);

		// Filtered out: the source stays discoverable but is not selectable.
		facade.setPlanParameters({ sourceKindFilter: ['wall'] });
		const filtered = facade.plan();
		expect(filtered.kind).toBe('evaluated');
		if (filtered.kind !== 'evaluated') return;
		const excluded = filtered.plan.membership.find((row) => row.sourceId === floor.sourceId);
		expect(excluded?.reason).toBe('filtered-type');
		expect(excluded?.eligible).toBe(false);
		expect(
			filtered.plan.fragments.some((fragment) => fragment.ref.sourceId === floor.sourceId)
		).toBe(false);
		expect(facade.resolveSourceHit({ evaluationId: id, css })).toEqual({
			kind: 'none',
			reason: 'no-fragment'
		});

		// Reveal widens display and hit eligibility while the reason stays declared.
		facade.setPlanParameters({ sourceKindFilter: ['wall'], reveal: [floor.sourceId] });
		const revealed = facade.plan();
		expect(revealed.kind).toBe('evaluated');
		if (revealed.kind !== 'evaluated') return;
		const widened = revealed.plan.membership.find((row) => row.sourceId === floor.sourceId);
		expect(widened?.reason).toBe('filtered-type');
		expect(widened?.revealed).toBe(true);
		expect(widened?.eligible).toBe(true);
		const after = facade.resolveSourceHit({ evaluationId: id, css });
		expect(after.kind === 'resolved' ? after.hit.sourceId : null).toBe(floor.sourceId);

		// No ineligible source may ever intercept input.
		const eligibleIds = new Set(
			revealed.plan.membership.filter((row) => row.eligible).map((row) => row.sourceId)
		);
		for (let x = 0; x <= RECT.width; x += 160) {
			for (let y = 0; y <= RECT.height; y += 120) {
				const hit = facade.resolveSourceHit({ evaluationId: id, css: [x, y] });
				if (hit.kind === 'resolved') expect(eligibleIds.has(hit.hit.sourceId)).toBe(true);
			}
		}
	});

	it('dispatch matches the Layout pick provider across both readings', async () => {
		const fixtures = [
			await enclosureProject(STARTER_ENCLOSURE_POINTS),
			await enclosureWithDoor()
		];
		let exactCount = 0;
		for (const fixture of fixtures) {
			const { facade, snapshot } = await mount(fixture);
			evaluate(facade);
			const provider = createPlanPickProvider(() => facade.plan());
			for (const reading of ['3d', 'plan'] as const) {
				if (reading === 'plan') {
					facade.acquireInspection('exclusive');
					facade.requestViewingIntent({ kind: 'set-reading', reading }, facade.inspectionTicket(), 1);
					facade.camera.evaluate(RECT, 1 + VIEWPORT_READING_TRANSITION_SECONDS + 0.5);
				}
				const evaluation = facade.evaluation()!;
				const id = facade.evaluationId()!;
				const context = { snapshot, evaluation, pickScene: () => null };
				for (let x = 0; x < 6; x += 1) {
					for (let y = 0; y < 5; y += 1) {
						const css = [
							((x + 0.5) * RECT.width) / 6,
							((y + 0.5) * RECT.height) / 5
						] as const;
						const previous = facade.resolveSourceHit({ css, evaluationId: id });
						const next = provider(
							{ css, evaluationId: id, purpose: 'select', tool: null },
							context
						);
						expect(
							next?.hit ?? null,
							`${reading} sample ${x},${y}`
						).toEqual(previous.kind === 'resolved' ? previous.hit : null);
						if (reading === '3d' && next?.depthMeters != null) {
							expect(Number.isFinite(next.depthMeters) && next.depthMeters >= 0).toBe(true);
							exactCount += 1;
						}
					}
				}
			}
		}
		expect(exactCount).toBeGreaterThan(0);
	});
});

describe('Stage facade — S03 dispatch and priority', () => {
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
			pointerIntent: scene
		});
		const down = { phase: 'down' as const, css: [0, 0] as const, evaluationId: id };
		expect(facade.pointerIntent(down)).toEqual({
			claimed: true,
			adapterId: 'scene',
			surfaceTool: true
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
		facade.select({
			sourceId: fragment.ref.sourceId,
			sourceKind: fragment.ref.sourceKind,
			generationId: fragment.ref.generationId,
			ref: fragment.ref
		});
		expect(facade.pointerIntent(down)).toEqual({ claimed: true, adapterId: 'layout' });
		expect(layout).toHaveBeenCalledOnce();
		expect(scene).not.toHaveBeenCalled();
	});

	it('never offers a Scene selection press to Layout', async () => {
		const base = await enclosureProject(STARTER_ENCLOSURE_POINTS);
		const scene = {
			formatVersion: 1 as const,
			textures: [],
			materials: [],
			navigationNodes: [],
			connections: [],
			entities: [
				{
					kind: 'primitive' as const,
					primitive: 'box' as const,
					id: 'selected-box',
					name: 'Box',
					dimensions: { width: 1, height: 1, depth: 1 },
					materialId: 'plaster-warm' as const,
					castShadow: true,
					receiveShadow: true,
					position: [2, 0.5, -2] as [number, number, number],
					rotation: [0, 0, 0] as [number, number, number]
				}
			]
		};
		const source = await createUnitProject({
			id: base.id,
			name: base.name,
			layout: base.units.layout.data,
			scene
		});
		const { facade } = await mount(source, false);
		const id = evaluate(facade);
		const layout = vi.fn(() => true);
		const sceneClaim = vi.fn(() => true);
		facade.registerStageAdapter({ id: 'layout', pressWhenNoTask: true, pointerIntent: layout });
		facade.registerStageAdapter({
			id: 'scene',
			pressWhenNoTask: true,
			pointerIntent: sceneClaim
		});
		const reference = sceneEntityReference(
			'selected-box',
			facade.snapshot().domain.unitRevisions.scene
		);
		expect(facade.setSelection({ ordered: [{ reference }], primary: reference }).kind).toBe(
			'selected'
		);
		const direct = facade.pointerIntent({ phase: 'down', css: [0, 0], evaluationId: id });
		expect(direct).toEqual({ claimed: true, adapterId: 'scene' });
		// An ordinary selection press is not an armed surface tool.
		expect(direct).not.toHaveProperty('surfaceTool');
		expect(layout).not.toHaveBeenCalled();
		expect(sceneClaim).toHaveBeenCalledOnce();
	});

	it('keeps the subject projection identity across selection and refreshes it for contributions', async () => {
		const { facade, snapshot } = await mount();
		const reference = sceneEntityReference(
			'stable-box',
			snapshot.domain.unitRevisions.scene
		);
		const subject = {
			id: 'scene:entity:stable-box',
			label: 'Stable box',
			reference,
			worldPoint: [0, 0, 0] as [number, number, number]
		};
		const unregister = facade.registerStageAdapter({
			id: 'stable-subject-probe',
			subjects: [subject]
		});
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
		expect(
			facade.setSelection({ ordered: [{ reference: layoutReference }], primary: layoutReference })
				.kind
		).toBe('selected');
		expect(facade.subjects()).toBe(before);

		const second = facade.registerStageAdapter({
			id: 'second-subject-probe',
			subjects: [
				{
					...subject,
					id: 'scene:entity:second-box',
					label: 'Second box',
					reference: sceneEntityReference(
						'second-box',
						snapshot.domain.unitRevisions.scene
					)
				}
			]
		});
		if (second.kind !== 'registered') throw new Error('the second subject probe was refused');
		const afterContribution = facade.subjects();
		expect(afterContribution).not.toBe(before);
		expect(afterContribution.some((item) => item.id === 'scene:entity:second-box')).toBe(true);

		second.dispose();
		expect(facade.subjects()).not.toBe(afterContribution);
		unregister.dispose();
	});

	it('selects a hosted Opening in Plan and through its aperture in 3D', async () => {
		const { facade, snapshot } = await mount(await enclosureWithDoor());
		const opening = snapshot.domain.geometry.walls.flatMap((wall) => wall.openings)[0]!;
		facade.acquireInspection('exclusive');
		for (const reading of ['3d', 'plan'] as const) {
			facade.camera.applyIntent({ kind: 'set-reading', reading }, 1);
			facade.camera.evaluate(RECT, 3);
			const id = facade.evaluationId()!;
			const fragment = facade.eligibleFragments().find(
				(entry) => entry.ref.sourceId === opening.openingId
			)!;
			const css = facade.projectWorld(
				[
					opening.center.point[0],
					reading === '3d' ? 1 : fragment.elevationMeters,
					opening.center.point[1]
				],
				id
			);
			expect(css.kind).toBe('projected');
			if (css.kind !== 'projected') return;
			expect(facade.resolveSourceHit({ evaluationId: id, css: css.css })).toMatchObject({
				kind: 'resolved',
				hit: { sourceKind: 'opening', sourceId: opening.openingId }
			});
			if (reading === '3d') {
				const provider = createPlanPickProvider(() => facade.plan());
				const context: Pick<StageAdapterContext, 'snapshot' | 'evaluation' | 'pickScene'> = {
					snapshot,
					evaluation: facade.evaluation()!,
					pickScene: () => ({
						kind: 'layout',
						entityId: null,
						distanceMeters: 0,
						worldPoint: [0, 0, 0]
					})
				};
				expect(
					provider(
						{ evaluationId: id, css: css.css, purpose: 'select', tool: null },
						context
					)?.hit.sourceKind
				).not.toBe('opening');
			}
		}
	});

	it('refuses an erase on the winning Room floor and snaps measure to a Wall end', async () => {
		const { facade } = await mount(undefined, false);
		facade.registerStageAdapter({
			id: 'layout',
			pick: createPlanPickProvider(() => facade.plan()),
			hostTools: ['erase', 'measure']
		});
		const id = evaluate(facade);
		const center: [number, number, number] = [STARTER_CENTRE[0], 0, STARTER_CENTRE[1]];
		const floor = facade.projectWorld(center, id);
		if (floor.kind !== 'projected') throw new Error('floor not projected');
		const erased = facade.resolvePick({
			css: floor.css,
			evaluationId: id,
			purpose: 'tool',
			tool: { kind: 'erase', scope: 'host' }
		});
		expect(erased).toMatchObject({
			kind: 'refused',
			hit: { sourceKind: 'room-floor' },
			message: 'A Room floor cannot be erased.'
		});
		const wall = facade.snapshot().domain.geometry.walls[0]!;
		const end = wall.samples[0]!.point;
		const endpoint: [number, number, number] = [
			end[0],
			facade.snapshot().domain.datumMeters,
			end[1]
		];
		const projected = facade.projectWorld(endpoint, id);
		if (projected.kind !== 'projected') throw new Error('wall end not projected');
		const measured = facade.resolvePick({
			css: projected.css,
			evaluationId: id,
			purpose: 'tool',
			tool: { kind: 'measure', scope: 'host' }
		});
		expect(measured.kind).toBe('resolved');
		if (measured.kind === 'resolved') expect(measured.hit.worldPoint).toEqual(endpoint);
	});

	it('can resolve an investigated Wall at a point not on the pointer ray', async () => {
		const { facade } = await mount(await enclosureWithDoor());
		const id = evaluate(facade);
		const walls = facade
			.eligibleFragments()
			.filter((fragment) => fragment.ref.sourceKind === 'wall');
		const compiled = facade.snapshot().domain.geometry.walls;
		let example: { css: readonly [number, number]; separation: number } | null = null;
		for (const fragment of walls) {
			if (fragment.geometry.kind !== 'span' || example !== null) continue;
			const top = compiled.find((wall) => wall.wallId === fragment.ref.sourceId)?.height ?? 0;
			for (const endpoint of [fragment.geometry.start, fragment.geometry.end]) {
				const projected = facade.projectWorld([endpoint[0], top, endpoint[1]], id);
				if (projected.kind !== 'projected') continue;
				for (let dx = -7; dx <= 7 && example === null; dx += 2) {
					for (let dy = -7; dy <= 7 && example === null; dy += 2) {
						const css: [number, number] = [projected.css[0] + dx, projected.css[1] + dy];
						const hit = facade.resolveSourceHit({ evaluationId: id, css });
						const ray = facade.pointerRay(css, id);
						if (hit.kind !== 'resolved' || hit.hit.sourceKind !== 'wall' || ray.kind !== 'ray') {
							continue;
						}
						const d = hit.hit.worldPoint.map((v, i) => v - ray.ray.origin[i]!);
						const t = d.reduce((sum, v, i) => sum + v * ray.ray.direction[i]!, 0);
						const separation = Math.hypot(...d.map((v, i) => v - t * ray.ray.direction[i]!));
						if (separation > 0.001) example = { css, separation };
					}
				}
			}
		}
		expect(example).not.toBeNull();
		const context = {
			snapshot: facade.snapshot(),
			evaluation: facade.evaluation()!,
			evaluationId: id
		} as StageAdapterContext;
		const provider = createPlanPickProvider(() => facade.plan());
		const halo = provider(
			{ css: example!.css, evaluationId: id, purpose: 'select', tool: null },
			context
		);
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

	it('lets a domain adapter claim a candidate the Layout Plan resolves to nothing', async () => {
		const { facade, snapshot } = await mount();
		const id = evaluate(facade);

		// A frame point where the built-in Layout resolution finds nothing.
		let freeCss: [number, number] | null = null;
		for (let x = 8; x < RECT.width && freeCss === null; x += 24) {
			for (let y = 8; y < RECT.height; y += 24) {
				if (facade.resolveSourceHit({ evaluationId: id, css: [x, y] }).kind === 'none') {
					freeCss = [x, y];
					break;
				}
			}
		}
		expect(freeCss, 'the frame must have at least one point with nothing selectable').not.toBeNull();
		if (freeCss === null) return;
		expect(facade.resolveSourceHit({ evaluationId: id, css: freeCss })).toEqual({
			kind: 'none',
			reason: 'no-fragment'
		});

		// A domain provider can answer when Layout finds no eligible fragment.
		const contexts: string[] = [];
		const probe = facade.registerStageAdapter({
			id: 'scene-probe',
			pick: (candidate, context) => {
				contexts.push(context.evaluationId);
				if (candidate.css[0] !== freeCss[0] || candidate.css[1] !== freeCss[1]) return null;
				return {
					refusal: null,
					depthMeters: 1,
					planLayer: 60,
					cssDistance: 0,
					hit: {
						sourceId: 'entity-plinth',
						sourceKind: 'object',
						generationId: snapshot.compileGeneration,
						stream: 'symbol',
						subRef: null,
						worldPoint: [0, 0, 0]
					}
				};
			}
		});
		expect(probe.kind).toBe('registered');

		const claimed = facade.resolveSourceHit({ evaluationId: id, css: freeCss });
		expect(claimed.kind === 'resolved' ? claimed.hit.sourceId : null).toBe('entity-plinth');
		expect(contexts).toEqual([id]);
		expect(facade.adapters().find((adapter) => adapter.id === 'scene-probe')?.pick).toBeDefined();

		// A provider that declines leaves the Layout winner available over the room floor.
		const floorPlan = facade.plan();
		expect(floorPlan.kind).toBe('evaluated');
		if (floorPlan.kind !== 'evaluated') return;
		const floorId = floorPlan.plan.membership.find((row) => row.sourceKind === 'room-floor')?.sourceId;
		expect(floorId).toBeDefined();
		const onFloor = (() => {
			const floor = facade.eligibleFragments().find((fragment) => fragment.ref.sourceId === floorId);
			if (floor === undefined) return null;
			const geometry = floor.geometry;
			const points =
				geometry.kind === 'span'
					? [geometry.start, geometry.end]
					: geometry.kind === 'polyline'
						? geometry.polyline
						: geometry.polygon;
			const middle = points.reduce<[number, number]>(
				(accumulator, point) => [
					accumulator[0] + point[0] / points.length,
					accumulator[1] + point[1] / points.length
				],
				[0, 0]
			);
			return facade.projectWorld([middle[0], floor.elevationMeters, middle[1]], id);
		})();
		expect(onFloor?.kind).toBe('projected');
		if (onFloor === null || onFloor === undefined || onFloor.kind !== 'projected') return;
		const layoutHit = facade.resolveSourceHit({ evaluationId: id, css: onFloor.css });
		expect(layoutHit.kind === 'resolved' ? layoutHit.hit.sourceKind : null).toBe('room-floor');

		// A finite, closer Scene winner beats the Layout winner independently of order.
		const claiming = facade.registerStageAdapter({
			id: 'scene-claim-all',
			pick: () => ({
				refusal: null,
				depthMeters: 0,
				planLayer: 60,
				cssDistance: 0,
				hit: {
					sourceId: 'entity-claim',
					sourceKind: 'object',
					generationId: snapshot.compileGeneration,
					stream: 'symbol',
					subRef: null,
					worldPoint: [0, 0, 0]
				}
			})
		});
		expect(claiming.kind).toBe('registered');
		const overridden = facade.resolveSourceHit({ evaluationId: id, css: onFloor.css });
		expect(overridden.kind === 'resolved' ? overridden.hit.sourceId : null).toBe('entity-claim');

		// A stale candidate is refused before any provider is asked.
		const callsBefore = contexts.length;
		expect(facade.resolveSourceHit({ evaluationId: 'stale', css: freeCss })).toEqual({
			kind: 'failed',
			code: 'stale-evaluation'
		});
		expect(contexts.length).toBe(callsBefore);

		if (claiming.kind === 'registered') claiming.dispose();
		if (probe.kind === 'registered') probe.dispose();
		expect(facade.resolveSourceHit({ evaluationId: id, css: freeCss })).toEqual({
			kind: 'none',
			reason: 'no-fragment'
		});
	});
});

describe('Stage facade — visible Walls, split spans and the retained Plan', () => {
	it('selects the visible Wall in the 3D reading, where a datum-plane pick lands metres away', async () => {
		const { facade } = await mount();
		const id = fitEnclosure(facade);
		expect(facade.evaluation()?.settledReading).toBe('3d');

		const wall = facade.eligibleFragments().find((fragment) => fragment.ref.sourceKind === 'wall');
		expect(wall).toBeDefined();
		if (wall === undefined) return;
		const geometry = wall.geometry;
		const points =
			geometry.kind === 'span'
				? [geometry.start, geometry.end]
				: geometry.kind === 'polyline'
					? geometry.polyline
					: geometry.polygon;
		const start = points[0];
		const end = points[Math.min(1, points.length - 1)];
		if (start === undefined || end === undefined) return;
		const midpoint: [number, number, number] = [
			(start[0] + end[0]) / 2,
			wall.elevationMeters,
			(start[1] + end[1]) / 2
		];
		const onWall = facade.projectWorld(midpoint, id);
		expect(onWall.kind).toBe('projected');
		if (onWall.kind !== 'projected') return;
		const hit = facade.resolveSourceHit({ evaluationId: id, css: onWall.css });
		expect(hit.kind === 'resolved' ? hit.hit.sourceId : null).toBe(wall.ref.sourceId);

		// The middle of the drawn face, not its top edge.
		const datum = facade.snapshot().domain.datumMeters;
		const onFace = facade.projectWorld(
			[
				(start[0] + end[0]) / 2,
				datum + (wall.elevationMeters - datum) / 2,
				(start[1] + end[1]) / 2
			],
			id
		);
		expect(onFace.kind).toBe('projected');
		if (onFace.kind !== 'projected') return;
		const faceHit = facade.resolveSourceHit({ evaluationId: id, css: onFace.css });
		expect(faceHit.kind === 'resolved' ? faceHit.hit.sourceId : null).toBe(wall.ref.sourceId);
	});

	it('picks the Wall above the Plan cut, where the cut fragment is shorter than the Wall', async () => {
		const { facade } = await mount();
		const id = fitEnclosure(facade);
		const datum = facade.snapshot().domain.datumMeters;

		const plan = facade.plan();
		expect(plan.kind).toBe('evaluated');
		if (plan.kind !== 'evaluated') return;
		const wall = facade.eligibleFragments().find((fragment) => fragment.ref.sourceKind === 'wall');
		expect(wall).toBeDefined();
		if (wall === undefined) return;
		const compiled = facade
			.snapshot()
			.domain.geometry.walls.find((candidate) => candidate.wallId === wall.ref.sourceId);
		expect(compiled).toBeDefined();
		if (compiled === undefined) return;

		expect(wall.ref.stream).toBe('cut');
		expect(wall.elevationMeters).toBeCloseTo(plan.plan.cutHeightMeters + datum, 6);
		expect(compiled.height).toBeGreaterThan(plan.plan.cutHeightMeters + 1);

		const geometry = wall.geometry;
		const points =
			geometry.kind === 'span'
				? [geometry.start, geometry.end]
				: geometry.kind === 'polyline'
					? geometry.polyline
					: geometry.polygon;
		const start = points[0];
		const end = points[Math.min(1, points.length - 1)];
		if (start === undefined || end === undefined) return;
		const along: [number, number] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];

		for (const heightFraction of [0.85, 0.98]) {
			const height = datum + compiled.height * heightFraction;
			expect(height).toBeGreaterThan(wall.elevationMeters);
			const projected = facade.projectWorld([along[0], height, along[1]], id);
			expect(projected.kind).toBe('projected');
			if (projected.kind !== 'projected') return;
			const hit = facade.resolveSourceHit({ evaluationId: id, css: projected.css });
			expect(hit.kind === 'resolved' ? hit.hit.sourceKind : null).toBe('wall');
			if (hit.kind !== 'resolved') return;
			expect(hit.hit.sourceId).toBe(wall.ref.sourceId);
			expect(hit.hit.worldPoint[1]).toBeCloseTo(height, 1);
			const dx = end[0] - start[0];
			const dz = end[1] - start[1];
			const length = Math.hypot(dx, dz);
			const offsetX = hit.hit.worldPoint[0] - start[0];
			const offsetZ = hit.hit.worldPoint[2] - start[1];
			const perpendicular = Math.abs(offsetX * dz - offsetZ * dx) / length;
			expect(perpendicular).toBeLessThan(0.05);
		}
	});

	it('picks only the span its own fragment names on a Wall split by an Opening', async () => {
		const { facade } = await mount(await enclosureWithDoor());
		const id = fitEnclosure(facade);
		const datum = facade.snapshot().domain.datumMeters;
		const splitWall = facade
			.snapshot()
			.domain.geometry.walls.find((wall) => wall.solidSpans.some((span) => span.bottomY > 0));
		expect(splitWall).toBeDefined();
		if (splitWall === undefined) return;
		const wallId = splitWall.wallId;

		const spans = facade
			.eligibleFragments()
			.filter((fragment) => fragment.ref.sourceId === wallId);
		expect(spans.length).toBeGreaterThan(1);

		const intervalOf = (fragment: (typeof spans)[number]): readonly [number, number] => {
			if (fragment.ref.subRef?.kind !== 'interval') {
				throw new Error('a Wall placement lost its interval');
			}
			return [fragment.ref.subRef.start, fragment.ref.subRef.end];
		};
		const midpointOf = (fragment: (typeof spans)[number]): [number, number] => {
			const geometry = fragment.geometry;
			if (geometry.kind !== 'span') throw new Error('a Wall placement is not a span');
			return [(geometry.start[0] + geometry.end[0]) / 2, (geometry.start[1] + geometry.end[1]) / 2];
		};
		const compiledSpanOf = (fragment: (typeof spans)[number]) => {
			const [start, end] = intervalOf(fragment);
			return splitWall.solidSpans.find(
				(span) =>
					Math.abs(span.startDistance - start) < 1e-6 &&
					Math.abs(span.endDistance - end) < 1e-6
			);
		};
		const resolveAt = (point: readonly [number, number], height: number) => {
			const projected = facade.projectWorld([point[0], height, point[1]], id);
			expect(projected.kind).toBe('projected');
			if (projected.kind !== 'projected') throw new Error('the probe did not project');
			return facade.resolveSourceHit({ evaluationId: id, css: projected.css });
		};

		for (const fragment of spans) {
			const span = compiledSpanOf(fragment);
			expect(span, 'every Wall fragment names a compiled span').toBeDefined();
			if (span === undefined) return;
			const [x, z] = midpointOf(fragment);
			const hit = resolveAt([x, z], datum + (span.bottomY + span.topY) / 2);
			expect(hit.kind === 'resolved' ? hit.hit.sourceId : null).toBe(wallId);
			if (
				hit.kind !== 'resolved' ||
				hit.hit.reference !== undefined ||
				hit.hit.subRef?.kind !== 'interval'
			) {
				return;
			}
			expect([hit.hit.subRef.start, hit.hit.subRef.end]).toEqual(intervalOf(fragment));
		}

		// Eligibility is per placement, not per source.
		const target = facade.camera.state().pose.target;
		const distanceOf = (fragment: (typeof spans)[number]): number => {
			const [x, z] = midpointOf(fragment);
			return Math.hypot(x - target[0], z - target[2]);
		};
		const ordered = [...spans].sort((left, right) => distanceOf(left) - distanceOf(right));
		const far = ordered[ordered.length - 1]!;
		const halfWidth = (distanceOf(ordered[0]!) + distanceOf(far)) / 2;
		facade.setPlanParameters({ lateralSpanHalfWidthMeters: halfWidth });

		const visible = facade
			.eligibleFragments()
			.filter((fragment) => fragment.ref.sourceId === wallId);
		expect(visible.length).toBeGreaterThan(0);
		expect(
			visible.some(
				(fragment) => intervalOf(fragment).join(':') === intervalOf(far).join(':')
			)
		).toBe(false);

		const farSpan = compiledSpanOf(far);
		const [farX, farZ] = midpointOf(far);
		const farHeight = datum + ((farSpan?.bottomY ?? 0) + (farSpan?.topY ?? 0)) / 2;
		expect(resolveAt([farX, farZ], farHeight)).toEqual({ kind: 'none', reason: 'no-fragment' });
	});

	it('retains the Plan across a camera pan and re-evaluates when reveal changes', async () => {
		const { facade } = await mount();
		evaluate(facade);
		const first = facade.plan();
		expect(first.kind).toBe('evaluated');
		if (first.kind !== 'evaluated') return;

		expect(facade.acquireInspection('exclusive').kind).toBe('acquired');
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
		expect(again.plan.target).toEqual([
			facade.camera.state().pose.target[0],
			facade.camera.state().pose.target[2]
		]);
		expect(again.plan.fragments).toBe(first.plan.fragments);

		// `reveal` widens eligibility, so it produces a new evaluation.
		const revealedId = first.plan.membership[0]!.sourceId;
		facade.setPlanParameters({ reveal: [revealedId] });
		const revealed = facade.plan();
		expect(revealed).not.toBe(first);
		if (revealed.kind !== 'evaluated') throw new Error('the revealed Plan did not evaluate');
		expect(revealed.plan.reveal).toEqual([revealedId]);

		const before = facade.camera.state().pose.target;
		facade.requestViewingIntent(
			{ kind: 'pan', deltaCss: [30, 0], rect: RECT },
			facade.inspectionTicket(),
			7
		);
		expect(facade.camera.state().pose.target).not.toEqual(before);
		expect(facade.plan()).toBe(revealed);
	});

	it('names its Plan dependencies and re-evaluates when the lateral span is bounded', async () => {
		const { facade } = await mount();
		evaluate(facade);
		const before = facade.planDependencyKey();
		expect(facade.acquireInspection('exclusive').kind).toBe('acquired');

		// Unbounded span: a pan names the same evaluation.
		facade.requestViewingIntent(
			{ kind: 'pan', deltaCss: [26, 0], rect: RECT },
			facade.inspectionTicket(),
			1
		);
		expect(facade.planDependencyKey()).toBe(before);

		// A parameter that changes the result names a different key.
		facade.setPlanParameters({ cutHeightMeters: 2.4 });
		const afterParameter = facade.planDependencyKey();
		expect(afterParameter).not.toBe(before);
		expect(facade.plan()).toBe(facade.plan());

		// A bounded span makes the target an input again.
		facade.setPlanParameters({ lateralSpanHalfWidthMeters: 4 });
		const bounded = facade.planDependencyKey();
		facade.requestViewingIntent(
			{ kind: 'pan', deltaCss: [26, 0], rect: RECT },
			facade.inspectionTicket(),
			2
		);
		expect(facade.planDependencyKey()).not.toBe(bounded);

		facade.setPlanParameters({ lateralSpanHalfWidthMeters: 3 });
		const first = facade.plan();
		if (first.kind !== 'evaluated') throw new Error('the bounded Plan did not evaluate');
		for (let step = 0; step < 8; step += 1) {
			facade.requestViewingIntent(
				{ kind: 'pan', deltaCss: [40, 0], rect: RECT },
				facade.inspectionTicket(),
				3 + step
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

describe('the Height Sheet drives the Plan cut', () => {
	it('derives the Plan cut 1.2 m above the horizon, includes a sunken pit, and creates no source effect', async () => {
		const base = await enclosureProject(STARTER_ENCLOSURE_POINTS);
		const layout = structuredClone(base.units.layout.data);
		const lowWallId = layout.walls[0]!.id;
		const highWallId = layout.walls[1]!.id;
		layout.walls[0]!.height = 2;
		layout.walls[1]!.height = 3;
		const source = await createUnitProject({ id: base.id, name: base.name, layout });
		const { facade } = await mount(source, false);
		const wallStream = (wallId: string): string | null => {
			const result = facade.plan();
			return result.kind === 'evaluated'
				? (planFragmentOf(result.plan, wallId)?.ref.stream ?? null)
				: null;
		};

		expect(wallStream(lowWallId)).toBe('cut');
		expect(wallStream(highWallId)).toBe('cut');
		const acceptedRevision = facade.snapshot().acceptedRevision;
		const sourceContentId = facade.snapshot().sourceContentId;

		// A horizon at 1.0 m puts the derived cut at 2.2 m.
		facade.heightSheet().set(1, 'drag');
		expect(wallStream(lowWallId)).toBe('hidden');
		expect(wallStream(highWallId)).toBe('cut');

		// A sunken horizon reads a pit.
		facade.heightSheet().set(-0.5, 'drag');
		expect(wallStream(lowWallId)).toBe('projected');
		expect(wallStream(highWallId)).toBe('projected');

		facade.heightSheet().set(0, 'drag');
		expect(wallStream(lowWallId)).toBe('cut');

		// The height is session view state: no revision, byte or history moved.
		expect(facade.snapshot().acceptedRevision).toBe(acceptedRevision);
		expect(facade.snapshot().sourceContentId).toBe(sourceContentId);

		const seen: number[] = [];
		const off = facade.heightSheet().subscribe('probe', (height) => seen.push(height));
		facade.heightSheet().set(1.8, 'key');
		facade.heightSheet().addPin(0.75);
		facade.heightSheet().removePin(0.75);
		expect(seen).toEqual([1.8]);
		expect(facade.heightSheet().pins()).toEqual([]);
		expect(facade.snapshot().acceptedRevision).toBe(acceptedRevision);
		off();
		facade.heightSheet().set(2.1, 'key');
		expect(seen).toEqual([1.8]);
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

		// The Scene binding declares nothing any more; the 0.75 m tick disappears.
		sceneTicks = [];
		expect(facade.heightTicks().map((tick) => tick.heightMeters)).toEqual([0, 0.9]);
	});

	it('lands a raised Ink press in Plan on an empty scene', async () => {
		const source = await createUnitProject({ id: 'raised-plan-empty', name: 'Raised Plan' });
		const { facade } = await mount(source, false);
		facade.acquireInspection('exclusive');
		expect(facade.camera.applyIntent({ kind: 'set-reading', reading: 'plan' }, 0).kind).toBe(
			'accepted'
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
