/**
 * T1 ML10 — selecting and directly manipulating an authored opening.
 *
 * The opening is a real current-format record in an admitted Layout. This suite
 * proves the consumers that need identity: the Plan pick names the void only on
 * its contour (never inside the hole), the F.1 Layout scope resolves it, the
 * Card is reachable from that selection, its handles commit one history entry,
 * and deletion preview/Undo restore the exact carriers.
 */
import { describe, expect, it, vi } from 'vitest';
import { compileLayoutDocumentFreshly, compiledLayoutVoids, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	createViewportCameraState,
	evaluateViewport,
	projectWorld,
} from '@portfolio/camera-core/viewport';
import {
	createEmptyWallFirstLayoutDocument,
	serializeWallFirstLayoutDocument,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { evaluateLayoutPlan, type PlanEvaluationResult } from '@portfolio/layout-core/world';
import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import type {
	StageAdapterContext,
	StagePickQuery,
} from '$lib/authoring/stage/stage-facade';
import { createStageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { mountStageAdapter } from '$lib/authoring/stage/stage-adapter-host';
import { createAdapter } from '$lib/authoring/adapters/layout.adapter';
import { inkSurface, LAYOUT_INK_TASK } from '$lib/authoring/adapters/layout/ink';
import { layoutSubjectOf } from '$lib/authoring/adapters/layout/precision';
import { selectedVoid } from '$lib/authoring/adapters/layout/layout-subjects';
import { layoutOwnerLevel } from '$lib/authoring/stage/layout-level-ownership';
import { layoutVoidCardActions } from '$lib/authoring/adapters/layout/layout-void-card-actions';
import { LAYOUT_VOID_REMOVE_KIND, voidEditIntent } from '$lib/authoring/adapters/layout/void-planners';
import { stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import { createUnitProject } from '../authoring/__fixtures__/unit-envelope-fixtures';

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
const VOID_ID = 'V-2345';
const PROJECT_ID = 'project-ml10-void-selection';

const box = (x0: number, z0: number, x1: number, z1: number): LayoutVec2[] => [
	[x0, z0],
	[x1, z0],
	[x1, z1],
	[x0, z1],
];

function voidDocument(): LayoutDocumentWallFirst {
	const base = createEmptyWallFirstLayoutDocument();
	return {
		...base,
		levels: [{ id: 'ground', name: 'Ground', elevation: 0 }],
		regions: [
			{
				id: 'slab',
				levelId: 'ground',
				role: 'overhead',
				footprint: { kind: 'polygon', points: box(0, 0, 12, 8) },
				elevation: 3,
				thickness: 0.25,
				form: { kind: 'flat' },
				intendedGaps: [],
			},
		],
		voids: [
			{
				id: VOID_ID,
				levelId: 'ground',
				name: 'Stair',
				contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
				cuts: ['slab'],
				span: { bottom: 2.9, top: 3.35 },
			},
		],
	};
}

function planOf(document: LayoutDocumentWallFirst) {
	const geometry = compileLayoutDocumentFreshly(document).geometry;
	const result = evaluateLayoutPlan(
		geometry,
		{
			cutHeightMeters: 4,
			depthMeters: 100,
			lateralSpanHalfWidthMeters: null,
			sourceKindFilter: null,
			reveal: [],
		},
		{ generationId: 'ml10-void-select', target: [6, 4], datumMeters: 0 },
	);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result.issues));
	return { geometry, plan: result.plan };
}

describe('ML10 · Plan picks an opening by its contour', () => {
	const document = voidDocument();
	const { geometry, plan } = planOf(document);
	const planFor = (): PlanEvaluationResult => ({ kind: 'evaluated', plan });
	const provider = createPlanPickProvider(
		planFor,
		() => [],
		() => null,
		() => null,
		() => compiledLayoutVoids(document),
	);
	const camera = createViewportCameraState({
		outputId: 'output-ml10-void-pick',
		sessionEpoch: 'session-ml10-void-pick',
		sourceRevision: 'content-ml10-void-pick',
		reading: 'plan',
		pose: {
			target: [6, 3.35, 4],
			azimuthRadians: 0,
			elevationRadians: Math.PI / 2,
			targetPlaneHeightMeters: 12,
		},
		sceneRadiusMeters: 10,
	} as never);
	const viewport = evaluateViewport(camera, RECT, 0, 1);
	if (viewport.kind !== 'evaluated') throw new Error('the Plan viewport did not evaluate');
	const evaluation = viewport.evaluation;
	const context = {
		snapshot: { compileGeneration: 'ml10-void-select', domain: { geometry, datumMeters: 0 } },
		evaluation,
		evaluationId: 'evaluation',
		pickScene: () => null,
	} as unknown as StageAdapterContext;
	const cssFor = (point: readonly [number, number, number]) => {
		const projected = projectWorld(point, evaluation, evaluation.token);
		if (projected.kind !== 'projected') throw new Error('probe did not project');
		return [projected.css[0] - evaluation.rect.left, projected.css[1] - evaluation.rect.top] as [number, number];
	};
	const pick = (css: readonly [number, number]) =>
		provider(
			{ evaluationId: 'evaluation', css, purpose: 'select', tool: null } as StagePickQuery,
			context,
		)?.hit ?? null;

	it('names the void within the hit tolerance of its drawn contour', () => {
		expect(pick(cssFor([6, 3.35, 3]))).toMatchObject({
			sourceKind: 'void',
			sourceId: VOID_ID,
			stream: 'symbol',
		});
	});

	it('never treats the hole as solid material', () => {
		const inside = pick(cssFor([6, 3.35, 4]));
		expect(inside?.sourceKind).not.toBe('void');
		// Two metres outside the slab there is nothing at all.
		expect(pick(cssFor([20, 3.35, 4]))).toBeNull();
	});

	it('resolves the void as a first-class Layout subject on its own Level', () => {
		expect(layoutOwnerLevel(document, 'void', VOID_ID)).toBe('ground');
		expect(layoutSubjectOf({ sourceKind: 'void', sourceId: VOID_ID })).toEqual({
			kind: 'void',
			id: VOID_ID,
		});
	});

	it('puts Plan handles on the drawn cut plane, never above it', () => {
		const context = (renderedReading: 'plan' | '3d') =>
			({
				selectionState: () => ({
					primary: { domain: 'layout', subject: { kind: 'void', id: VOID_ID } },
				}),
				evaluation: { renderedReading },
			}) as unknown as StageAdapterContext;
		expect(selectedVoid(document, context('plan'), 3)?.elevation).toBeCloseTo(3, 9);
		expect(selectedVoid(document, context('plan'), 5)?.elevation).toBeCloseTo(3.35, 9);
		expect(selectedVoid(document, context('3d'), 3)?.elevation).toBeCloseTo(3.35, 9);
	});
});

	describe('ML10 · Ink creation, the opening Card, handles and deletion', () => {
	function slabDocument(): LayoutDocumentWallFirst {
		const base = createEmptyWallFirstLayoutDocument();
		return {
			...base,
			levels: [{ id: 'ground', name: 'Ground', elevation: 0 }],
			regions: [
				{
					id: 'slab',
					levelId: 'ground',
					role: 'floor',
					footprint: { kind: 'polygon', points: box(0, 0, 12, 8) },
					// A Plan cut at the Ground datum hosts the carrier at that datum;
					// the earlier fixture sat 2.5 m overhead and only worked through a
					// scene hit, which Plan must not use as a carrier pick.
					elevation: 0,
					thickness: 0.25,
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
		};
	}

	async function mount(
		document: LayoutDocumentWallFirst = voidDocument(),
		id: string = PROJECT_ID,
	) {
		const project = await createUnitProject({
			id,
			name: 'ML10 void selection',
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
			sessionEpoch: 'session-ml10-void-selection',
			acceptedRevision: { projectId: id, revisionId: 'revision-boot' },
		});
		if (admitted.kind !== 'admitted') throw new Error(`admission refused: ${admitted.kind}`);
		const snapshot = admitted.snapshot;
		const session = createStageSession({ sessionEpoch: snapshot.sessionEpoch });
		session.replace(snapshot);
		const facade = createStageFacade({ snapshot, session });
		facade.acquireInspection('exclusive');
		facade.camera.applyIntent({ kind: 'set-reading', reading: 'plan' }, 2);
		facade.camera.evaluate(RECT, 3);
		const host = createStageAcceptanceHost({
			facade,
			sessionEpoch: snapshot.sessionEpoch,
			baseline: {
				revision: snapshot.acceptedRevision,
				source: project,
				canonicalJson: snapshot.canonicalJson,
				sourceContentId: snapshot.sourceContentId,
			},
		});
		let services: Parameters<typeof createAdapter>[0] | undefined;
		const registration = mountStageAdapter(facade, host, (port) => {
			services = port;
			return createAdapter(port);
		});
		if (registration.kind !== 'registered' || services === undefined)
			throw new Error('the Layout adapter did not mount');
		return { facade, host, services, session };
	}

	type Mounted = Awaited<ReturnType<typeof mount>>;

	function settle(mounted: Mounted): void {
		const result = mounted.facade.camera.evaluate(RECT, 5);
		if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
		mounted.facade.overlays();
		mounted.facade.tasks();
	}

	function acceptedLayout(mounted: Mounted): LayoutDocumentWallFirst {
		return stageEnvelope(mounted.facade.snapshot()).units.layout.data;
	}

	it('draws one opening in Ink, cuts the flat carrier and selects it', async () => {
		const mounted = await mount(slabDocument(), 'project-ml10-void-ink');
		try {
			expect(mounted.facade.openContributedTask(LAYOUT_INK_TASK, 'layout').kind).toBe('opened');
			inkSurface()!.controller.setReading('void');
			const targetAt = (point: readonly [number, number]) => {
				// Each tap reads the live evaluation: an accepted Ink release
				// notifies a surface change and retires the previous id.
				const evaluationId = mounted.facade.evaluationId()!;
				const projected = mounted.facade.projectWorld([point[0], 0, point[1]], evaluationId);
				if (projected.kind !== 'projected') throw new Error('probe did not project');
				return {
					css: [projected.css[0] - RECT.left, projected.css[1] - RECT.top] as [number, number],
					evaluationId,
				};
			};
			// Two taps name opposite corners; the second down commits the Box.
			for (const [phase, point] of [
				['down', [4.5, 3.5]],
				['up', [4.5, 3.5]],
				['down', [7.5, 5.5]],
				['up', [7.5, 5.5]],
			] as const) {
				mounted.facade.pointerIntent({ phase, ...targetAt(point) });
				// The scene renders between real taps; refresh the retained evaluation
				// so the next projected point and working plane are the same frame.
				settle(mounted);
			}
			// §6.14 keeps the discovered targets reviewable: the second tap opens the
			// proposal and Create commits it.
			inkSurface()!.controller.finish();
			await vi.waitFor(() => {
				expect(acceptedLayout(mounted).voids).toHaveLength(1);
			});
			const authored = acceptedLayout(mounted).voids[0]!;
			expect(authored.contour.center[0]).toBeCloseTo(6, 9);
			expect(authored.contour.center[1]).toBeCloseTo(4.5, 9);
			expect(authored.contour.width).toBeCloseTo(3, 9);
			expect(authored.contour.depth).toBeCloseTo(2, 9);
			expect(authored.cuts).toEqual(['slab']);
			expect(authored.span).toEqual({ bottom: -0.26, top: 0.01 });
			expect(mounted.facade.selection()?.sourceKind).toBe('void');
			// The Ink task keeps the surface; its handles appear when it closes.
			mounted.session.closeTask();
			settle(mounted);
			expect(mounted.facade.marks().some((mark) => mark.id === 'layout-void-corner:0')).toBe(true);
		} finally {
			mounted.facade.dispose();
			mounted.host.dispose();
		}
	});

	function selectVoid(mounted: Mounted): void {
		const snapshot = mounted.facade.snapshot();
		const reference = {
			version: 1 as const,
			domain: 'layout' as const,
			revision: { kind: 'exact' as const, contentRevision: snapshot.domain.unitRevisions.layout },
			subject: { kind: 'void' as const, id: VOID_ID },
			instancePath: [],
			location: {
				kind: 'layout-location' as const,
				levelId: 'ground',
				structureInstancePath: [],
			},
			componentId: null,
			capabilityId: null,
		};
		const selected = mounted.facade.setSelection({ ordered: [{ reference }], primary: reference });
		settle(mounted);
		expect(selected.kind).toBe('selected');
	}

	function worldCss(mounted: Mounted, point: readonly [number, number, number]): [number, number] {
		const evaluationId = mounted.facade.evaluationId()!;
		const projected = mounted.facade.projectWorld(point, evaluationId);
		if (projected.kind !== 'projected') throw new Error('probe did not project');
		return [projected.css[0] - RECT.left, projected.css[1] - RECT.top];
	}

	function press(mounted: Mounted, point: readonly [number, number], handleId?: string) {
		return mounted.facade.pointerIntent({
			phase: 'down',
			css: worldCss(mounted, [point[0], 3.35, point[1]]),
			evaluationId: mounted.facade.evaluationId()!,
			...(handleId === undefined ? {} : { handleId }),
		});
	}

	function moveTo(mounted: Mounted, point: readonly [number, number]): void {
		mounted.facade.pointerIntent({
			phase: 'move',
			css: worldCss(mounted, [point[0], 3.35, point[1]]),
			evaluationId: mounted.facade.evaluationId()!,
		});
	}

	function releaseAt(mounted: Mounted, point: readonly [number, number]): void {
		mounted.facade.pointerIntent({
			phase: 'up',
			css: worldCss(mounted, [point[0], 3.35, point[1]]),
			evaluationId: mounted.facade.evaluationId()!,
		});
	}

	it('publishes the four corners, body and turn handles for the selected opening', async () => {
		const mounted = await mount();
		try {
			selectVoid(mounted);
			const marks = mounted.facade.marks();
			for (const id of [
				'layout-void-corner:0',
				'layout-void-corner:1',
				'layout-void-corner:2',
				'layout-void-corner:3',
				'layout-void-turn-mark',
			]) {
				expect(marks.find((mark) => mark.id === id), id).toBeDefined();
			}
		} finally {
			mounted.facade.dispose();
			mounted.host.dispose();
		}
	});

	it('moves and resizes with one history entry and exact Undo', async () => {
		const mounted = await mount();
		try {
			selectVoid(mounted);
			const before = acceptedLayout(mounted);
			const depth = mounted.host.history().position;
			expect(press(mounted, [6, 4]).claimed).toBe(true);
			moveTo(mounted, [6.4, 4.2]);
			releaseAt(mounted, [6.4, 4.2]);
			await vi.waitFor(() => {
				const current = acceptedLayout(mounted).voids[0]!;
				expect(current.contour.center[0]).toBeCloseTo(6.4, 6);
			});
			expect(mounted.host.history().position).toBe(depth + 1);
			expect((await mounted.host.undo()).kind).toBe('installed');
			expect(acceptedLayout(mounted)).toEqual(before);
			settle(mounted);

			const resizeDepth = mounted.host.history().position;
			expect(press(mounted, [7.5, 5], 'layout-void-corner:2').claimed).toBe(true);
			moveTo(mounted, [8, 5.5]);
			releaseAt(mounted, [8, 5.5]);
			await vi.waitFor(() => {
				const current = acceptedLayout(mounted).voids[0]!;
				expect(current.contour.width).toBeCloseTo(3.5, 6);
			});
			expect(mounted.host.history().position).toBe(resizeDepth + 1);
			expect((await mounted.host.undo()).kind).toBe('installed');
			expect(acceptedLayout(mounted)).toEqual(before);
		} finally {
			mounted.facade.dispose();
			mounted.host.dispose();
		}
	});

	it('deletes through the Card in one entry and Undo restores the exact carriers', async () => {
		const mounted = await mount();
		try {
			selectVoid(mounted);
			const before = acceptedLayout(mounted);
			const beforeJson = serializeWallFirstLayoutDocument(before);
			const depth = mounted.host.history().position;
			const actions = layoutVoidCardActions({ services: mounted.services, voidId: VOID_ID });
			const remove = actions.find((action) => action.id === 'layout-void-delete');
			expect(remove?.detail).toContain('exact uncut material');
			expect(await remove!.run()).toMatchObject({ kind: 'accepted' });
			expect(acceptedLayout(mounted).voids).toHaveLength(0);
			expect(mounted.host.history().position).toBe(depth + 1);
			expect((await mounted.host.undo()).kind).toBe('installed');
			expect(serializeWallFirstLayoutDocument(acceptedLayout(mounted))).toBe(beforeJson);
			// The fresh source resolves the restored opening again.
			selectVoid(mounted);
			expect(
				mounted.facade.marks().some((mark) => mark.id === 'layout-void-corner:0'),
			).toBe(true);
		} finally {
			mounted.facade.dispose();
			mounted.host.dispose();
		}
	});

	it('addresses the void itself in the Card delete intent', async () => {
		const mounted = await mount();
		try {
			const snapshot = mounted.facade.snapshot();
			const intent = voidEditIntent({
				kind: LAYOUT_VOID_REMOVE_KIND,
				voidId: VOID_ID,
				levelId: 'ground',
				payload: { voidId: VOID_ID },
				operationId: 'ml10-void-remove-probe',
				projectId: snapshot.acceptedRevision.projectId,
				revisionId: snapshot.acceptedRevision.revisionId,
				contentRevision: snapshot.domain.unitRevisions.layout,
			});
			expect(intent.targets[0]?.subject).toEqual({ kind: 'void', id: VOID_ID });
		} finally {
			mounted.facade.dispose();
			mounted.host.dispose();
		}
	});
});
