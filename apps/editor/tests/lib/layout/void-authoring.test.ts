/**
 * T1 ML10 — Voids in the editor.
 *
 * The kernel proves the material; this suite proves the editor consumers read
 * the same material: Paper draws the contour and never fills the hole, the
 * rendered region mesh has no triangle in the hole and a ray passes through it,
 * the Card's target list distinguishes a listed target from one no longer met,
 * and a datum edit warns without blocking.
 */
import { describe, expect, it, vi } from 'vitest';
import { Mesh, Raycaster, Vector3 } from 'three';
import {
	compileLayoutDocumentFreshly,
	compiledLayoutVoids,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { evaluateLayoutPlan } from '@portfolio/layout-core/world';
import { buildPaperPlan, type PaperVoid } from '$lib/authoring/stage/paper-plan';
import { buildRegionMeshGeometry } from '$lib/render/layout/region-mesh-builder';
import { voidCardModel } from '$lib/authoring/adapters/layout/layout-void-card-actions';
import { createVoidInkSession, pickVoidCarrier } from '$lib/authoring/adapters/layout/void-ink-session';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';

const layoutRevision = vi.hoisted(() => ({ current: 'test-content-revision' }));
vi.mock('$lib/authoring/stage/unit-stage-source', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/authoring/stage/unit-stage-source')>();
	return {
		...actual,
		stageUnitRevision: () => layoutRevision.current,
		// The harness Stage carries its full accepted Layout on the snapshot.
		stageLayout: (snapshot: { layout?: unknown }) =>
			snapshot.layout ?? actual.stageLayout(snapshot as never),
	};
});
import { levelDatumOpeningWarnings } from '$lib/authoring/adapters/layout/level-card';

const box = (x0: number, z0: number, x1: number, z1: number): LayoutVec2[] => [
	[x0, z0],
	[x1, z0],
	[x1, z1],
	[x0, z1],
];

const VOID_ID = 'V-2345';

function document(overrides: Partial<LayoutDocumentWallFirst> = {}): LayoutDocumentWallFirst {
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'upper', name: 'Upper', elevation: 4 },
		],
		junctions: [],
		walls: [],
		rooms: [],
		openings: [],
		objects: [],
		regions: [
			{
				id: 'slab',
				levelId: 'upper',
				role: 'floor',
				footprint: { kind: 'polygon', points: box(0, 0, 12, 8) },
				elevation: 0,
				thickness: 0.25,
				form: { kind: 'flat' },
				intendedGaps: [],
			},
		],
		voids: [
			{
				id: VOID_ID,
				levelId: 'upper',
				contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
				cuts: ['slab'],
				span: { bottom: -0.3, top: 0.05 },
			},
		],
		...overrides,
	};
}

const EMPTY_PROJECTION = { footprints: [] } as const;

function paperVoids(source: LayoutDocumentWallFirst): readonly PaperVoid[] {
	return compiledLayoutVoids(source);
}

function geometryOf(source: LayoutDocumentWallFirst) {
	const { geometry, issues } = compileLayoutDocumentFreshly(source);
	if (issues.length > 0) throw new Error(JSON.stringify(issues));
	return geometry;
}

describe('ML10 Paper symbology', () => {
	it('draws the opening contour and both diagonals, and never fills the hole', () => {
		const source = document();
		const { geometry } = compileLayoutDocumentFreshly(source);
		const plan = evaluateLayoutPlan(
			geometry,
			{
				cutHeightMeters: 5,
				depthMeters: 100,
				lateralSpanHalfWidthMeters: null,
				sourceKindFilter: null,
				reveal: [],
			},
			{ generationId: 'ml10-paper', target: [6, 4], datumMeters: 0 },
		);
		if (plan.kind !== 'evaluated') throw new Error(JSON.stringify(plan.issues));
		const drawing = buildPaperPlan(plan.plan, geometry, EMPTY_PROJECTION, {
			voids: paperVoids(source),
		});
		const opening = drawing.lines.find((line) => line.sourceId === VOID_ID);
		expect(opening).toBeDefined();
		// Four contour edges plus the two diagonals of the opening convention.
		expect(opening!.segments).toHaveLength(6);
		expect(drawing.fills.some((fill) => fill.sourceId === VOID_ID)).toBe(false);
	});

	it('does not draw an opening entirely below the visible depth window', () => {
		const base = document();
		const source: LayoutDocumentWallFirst = {
			...base,
			voids: [{ ...base.voids[0]!, span: { bottom: -1, top: -0.9 } }],
		};
		const { geometry } = compileLayoutDocumentFreshly(source);
		const plan = evaluateLayoutPlan(
			geometry,
			{
				cutHeightMeters: 5,
				depthMeters: 0.05,
				lateralSpanHalfWidthMeters: null,
				sourceKindFilter: null,
				reveal: [],
			},
			{ generationId: 'ml10-paper-depth', target: [6, 4], datumMeters: 0 },
		);
		if (plan.kind !== 'evaluated') throw new Error(JSON.stringify(plan.issues));
		const drawing = buildPaperPlan(plan.plan, geometry, EMPTY_PROJECTION, {
			voids: paperVoids(source),
		});
		expect(drawing.lines.some((line) => line.sourceId === VOID_ID)).toBe(false);
	});
});

describe('ML10 render and picking geometry', () => {
	it('publishes no triangle inside the hole, so a ray passes through it', () => {
		const source = document();
		const { geometry } = compileLayoutDocumentFreshly(source);
		const region = geometry.regions.find(({ regionId }) => regionId === 'slab')!;
		const mesh = new Mesh(buildRegionMeshGeometry(region));
		const inside = new Raycaster(new Vector3(6, 20, 4), new Vector3(0, -1, 0));
		expect(inside.intersectObject(mesh, false)).toHaveLength(0);
		const solid = new Raycaster(new Vector3(1, 20, 1), new Vector3(0, -1, 0));
		expect(solid.intersectObject(mesh, false).length).toBeGreaterThan(0);
	});
});

describe('ML10 Opening Card readings', () => {
	it('lists a met target and then reports it as no longer cut when the contour leaves it', () => {
		const source = document();
		const met = voidCardModel(source, geometryOf(source), source.voids[0]!);
		expect(met.targets).toHaveLength(1);
		expect(met.targets[0]).toMatchObject({
			listed: true,
			met: true,
			target: { regionId: 'slab', name: 'Region 1' },
		});
		expect(met.width).toBe(3);
		expect(met.depth).toBe(2);
		expect(met.worldBottom).toBeCloseTo(3.7, 9);
		expect(met.worldTop).toBeCloseTo(4.05, 9);

		const moved = {
			...source,
			voids: [
				{
					...source.voids[0]!,
					contour: { ...source.voids[0]!.contour, center: [40, 40] as LayoutVec2 },
				},
			],
		};
		const stale = voidCardModel(moved, geometryOf(moved), moved.voids[0]!);
		expect(stale.targets[0]).toMatchObject({
			listed: true,
			met: false,
			target: { regionId: 'slab' },
		});
		const shortSpan = {
			...source,
			voids: [{ ...source.voids[0]!, span: { bottom: -0.3, top: -0.26 } }],
		};
		// The span does not gate an explicit target: the stage still removes the
		// slab's material, so the Card must not claim it is no longer cut.
		expect(voidCardModel(shortSpan, geometryOf(shortSpan), shortSpan.voids[0]!).targets[0]).toMatchObject({
			listed: true,
			met: true,
			reaches: false,
		});
		const cutArea = (doc: LayoutDocumentWallFirst) =>
			geometryOf(doc)
				.regions.find(({ regionId }) => regionId === 'slab')!
				.material!.pieces.reduce((total, ring) => {
					let area = 0;
					for (let i = 0; i < ring.length; i += 1) {
						const [x0, z0] = ring[i]!;
						const [x1, z1] = ring[(i + 1) % ring.length]!;
						area += x0 * z1 - x1 * z0;
					}
					return total + Math.abs(area) / 2;
				}, 0);
		expect(cutArea(source)).toBeCloseTo(96 - 6, 9);
		expect(cutArea(shortSpan)).toBeCloseTo(cutArea(source), 9);

		const withFloor = document({
			regions: [
				...source.regions,
				{
					id: 'ground-floor',
					levelId: 'ground',
					role: 'floor',
					footprint: { kind: 'polygon', points: box(0, 0, 12, 8) },
					elevation: 0,
					thickness: 0.2,
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
		});
		expect(voidCardModel(withFloor, geometryOf(withFloor), withFloor.voids[0]!).obstructions.map(({ name }) => name)).toEqual([
			// An unnamed Region reads as its Index label, never its raw id.
			'Region 1',
		]);

		// A picked lower carrier is still the Card's host: the column is not
		// silently re-discovered from the highest flat carrier.
		const lower = document({
			regions: [
				...source.regions,
				{
					id: 'ground-ceiling',
					levelId: 'ground',
					role: 'overhead',
					footprint: { kind: 'polygon', points: box(4, 3, 8, 5) },
					elevation: 3.5,
					thickness: 0.25,
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
			voids: [{ ...source.voids[0]!, cuts: ['ground-ceiling'] }],
		});
		const lowerModel = voidCardModel(lower, geometryOf(lower), lower.voids[0]!);
		expect(lowerModel.column!.hostRegionId).toBe('ground-ceiling');
		expect(lowerModel.targets.map(({ target }) => target.regionId)).toEqual(['ground-ceiling']);
	});

	it('lists each discovered target once when the authored span no longer reaches it', () => {
		const base = document();
		const source: LayoutDocumentWallFirst = {
			...base,
			regions: [
				...base.regions,
				{
					id: 'ground-ceiling',
					levelId: 'ground',
					role: 'overhead',
					footprint: { kind: 'polygon', points: box(4, 3, 8, 5) },
					elevation: 3.5,
					thickness: 0.25,
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
			voids: [
				{
					...base.voids[0]!,
					cuts: ['slab', 'ground-ceiling'],
					span: { bottom: -0.4, top: -0.4 },
				},
			],
		};
		const model = voidCardModel(source, geometryOf(source), source.voids[0]!);
		expect(model.targets.map(({ target }) => target.regionId)).toEqual([
			'slab',
			'ground-ceiling',
		]);
		expect(model.targets.find(({ target }) => target.regionId === 'slab')).toMatchObject({
			met: true,
			reaches: false,
		});
		expect(
			model.targets.find(({ target }) => target.regionId === 'ground-ceiling')!.met,
		).toBe(true);
	});
});

describe('ML10 Ink carrier plane', () => {
	it('picks through the viewport ray and draws on the picked carrier plane, not the horizon', () => {
		const rays: (readonly [number, number])[] = [];
		const planes: number[] = [];
		const context = {
			evaluation: { rect: { left: 10, top: 20 } },
			ray: (css: readonly [number, number]) => {
				rays.push(css);
				return {};
			},
			pickScene: () => ({ layoutKind: 'region', layoutId: 'slab', worldPoint: [2, 4, 3] }),
			intersect: (_ray: unknown, plane: { originMeters: readonly [number, number, number] }) => {
				planes.push(plane.originMeters[1]);
				return { kind: 'intersected', worldPoint: [2, plane.originMeters[1], 3] };
			},
		} as unknown as StageAdapterContext;
		const pick = pickVoidCarrier({
			context,
			css: [4, 5],
			fallbackWorldY: 0,
		});
		expect(pick).toEqual({ point: [2, 3], hostRegionId: 'slab', worldY: 4 });
		// The pick and the working-plane projection consume the same translated
		// viewport ray; the plane is the carrier's world height, not the horizon.
		expect(rays).toEqual([
			[14, 25],
			[14, 25],
		]);
		expect(planes).toEqual([4]);
	});

	it('keeps the horizon when the 3D pick is not a flat carrier', () => {
		const context = {
			evaluation: { rect: { left: 0, top: 0 } },
			ray: () => ({}),
			pickScene: () => ({
				layoutKind: 'object',
				layoutId: 'stair-1',
				worldPoint: [2, 1.8, 3],
			}),
			intersect: (_ray: unknown, plane: { originMeters: readonly [number, number, number] }) => ({
				kind: 'intersected',
				worldPoint: [1, plane.originMeters[1], 2],
			}),
		} as unknown as StageAdapterContext;
		expect(
			pickVoidCarrier({ context, css: [0, 0], fallbackWorldY: 4 }),
		).toEqual({ point: [1, 2], hostRegionId: null, worldY: 4 });
	});

	it('keeps the horizon when Plan has no scene hit', () => {
		const context = {
			evaluation: { rect: { left: 0, top: 0 } },
			ray: () => ({}),
			pickScene: () => null,
			intersect: (_ray: unknown, plane: { originMeters: readonly [number, number, number] }) => ({
				kind: 'intersected',
				worldPoint: [1, plane.originMeters[1], 2],
			}),
		} as unknown as StageAdapterContext;
		expect(
			pickVoidCarrier({ context, css: [0, 0], fallbackWorldY: 1.5 }),
		).toEqual({ point: [1, 2], hostRegionId: null, worldY: 1.5 });
	});

	it('keeps the horizon when Plan sees the roof through the working Level', () => {
		const context = {
			evaluation: { rect: { left: 0, top: 0 }, orthographicWeight: 1, renderedReading: 'plan' },
			ray: () => ({}),
			pickScene: () => ({ layoutKind: 'region', layoutId: 'slab-roof', worldPoint: [2, 6.3, 3] }),
			intersect: (_ray: unknown, plane: { originMeters: readonly [number, number, number] }) => ({
				kind: 'intersected',
				worldPoint: [2, plane.originMeters[1], 3],
			}),
		} as unknown as StageAdapterContext;
		expect(
			pickVoidCarrier({ context, css: [0, 0], fallbackWorldY: 3.2 }),
		).toEqual({ point: [2, 3], hostRegionId: null, worldY: 3.2 });
	});
});

function proposalHarness() {
	const base = document({ voids: [] });
	const source: LayoutDocumentWallFirst = {
		...base,
		regions: [
			...base.regions,
			{
				id: 'ground-ceiling',
				levelId: 'ground',
				role: 'overhead',
				footprint: { kind: 'polygon', points: box(4, 3, 8, 5) },
				elevation: 3.5,
				thickness: 0.25,
				form: { kind: 'flat' },
				intendedGaps: [],
			},
		],
	};
	const geometry = geometryOf(source);
	const accepted: {
		readonly intent: {
			readonly payload?: unknown;
			readonly [key: string]: unknown;
		};
	}[] = [];
	const selected: string[] = [];
	const services = {
		stage: {
			notifySurfaceChange: () => {},
			heightSheet: () => undefined,
			snapshot: () => ({
				layout: source,
				domain: { datumMeters: 4, geometry, unitRevisions: { layout: 1 } },
				acceptedRevision: { projectId: 'project' },
			}),
			acquireGesture: () => ({
				kind: 'granted',
				owner: 'layout-void-draw',
				lease: { active: true, release: () => {} },
			}),
		},
		authoring: {
			accept: async (intent: unknown) => {
				accepted.push({ intent: intent as never });
				return { kind: 'accepted' };
			},
			acceptedRevision: () => ({ revisionId: 'revision' }),
		},
	} as unknown as StageAdapterServices;
	let cursor: [number, number] = [2, 3];
	const context = {
		evaluation: { rect: { left: 0, top: 0 } },
		ray: () => ({}),
		pickScene: () => ({
			layoutKind: 'region',
			layoutId: 'slab',
			worldPoint: [2, 4, 3],
		}),
		intersect: (_ray: unknown, plane: { originMeters: readonly [number, number, number] }) => ({
			kind: 'intersected',
			worldPoint: [cursor[0], plane.originMeters[1], cursor[1]],
		}),
	} as unknown as StageAdapterContext;
	const session = createVoidInkSession({
		services,
		levelId: 'upper',
		inkTaskOpen: () => true,
		publish: () => {},
		select: (kind, id) => selected.push(`${kind}:${id}`),
	});
return { session, accepted, selected, context, moveCursor: (next: [number, number]) => (cursor = next) };
}

describe('ML10 Ink pre-commit proposal', () => {
	it('reviews discovered targets, excludes one, refuses an empty cuts list and then accepts', async () => {
		layoutRevision.current = 'test-content-revision';
		const { session, accepted, selected, context, moveCursor } = proposalHarness();
		session.pointer({ phase: 'down', css: [10, 10], evaluationId: 'e1' }, context);
		moveCursor([5, 5]);
		session.pointer({ phase: 'move', css: [60, 60], evaluationId: 'e1' }, context);
		// A surface publish refreshes the evaluation id mid-press; the captured
		// gesture lease, not that id, still owns the drag.
		session.pointer({ phase: 'move', css: [70, 70], evaluationId: 'e2' }, context);
		session.pointer({ phase: 'up', css: [60, 60], evaluationId: 'e1' }, context);
		const proposal = session.snapshot().proposal;
		expect(proposal).not.toBeNull();
		expect(proposal!.targets).toEqual([
			{ regionId: 'slab', name: 'Region 2', chosen: true },
			{ regionId: 'ground-ceiling', name: 'Region 1', chosen: true },
		]);
		expect(accepted).toHaveLength(0);

		session.setTarget('slab', false);
		const ceilingOnly = session.snapshot().proposal!;
		expect(ceilingOnly.targets[0]!.chosen).toBe(false);
		// Excluding the highest target lowers the top to the remaining carrier's
		// band instead of leaving a cut through the air above it.
		expect(ceilingOnly.span.top).toBeCloseTo(-0.24, 9);
		expect(ceilingOnly.span.bottom).toBeCloseTo(-0.51, 9);
		session.setTarget('ground-ceiling', false);
		await session.accept();
		expect(session.snapshot().refusal).toContain('at least one target');
		expect(accepted).toHaveLength(0);

		session.setTarget('ground-ceiling', true);
		await session.accept();
		expect(accepted).toHaveLength(1);
		const payload = accepted[0]!.intent.payload as {
			readonly cuts: readonly string[];
			readonly top: number;
			readonly bottom: number;
		};
		expect(payload.cuts).toEqual(['ground-ceiling']);
		expect(payload.top).toBeCloseTo(-0.24, 9);
		expect(payload.bottom).toBeCloseTo(-0.51, 9);
		expect(session.snapshot().proposal).toBeNull();
		expect(selected).toHaveLength(1);
	});
	it('drops a proposal reviewed against an older Layout revision instead of creating it', async () => {
		layoutRevision.current = 'test-content-revision';
		const { session, accepted, context, moveCursor } = proposalHarness();
		session.pointer({ phase: 'down', css: [10, 10], evaluationId: 'e1' }, context);
		moveCursor([5, 5]);
		session.pointer({ phase: 'move', css: [60, 60], evaluationId: 'e1' }, context);
		session.pointer({ phase: 'up', css: [60, 60], evaluationId: 'e1' }, context);
		expect(session.snapshot().proposal).not.toBeNull();
		// A stray pointer cancel ends no press and must not discard the review.
		session.pointer({ phase: 'cancel', css: [60, 60], evaluationId: 'e1' }, context);
		expect(session.snapshot().proposal).not.toBeNull();

		layoutRevision.current = 'another-content-revision';
		await session.accept();
		expect(accepted).toHaveLength(0);
		expect(session.snapshot().proposal).toBeNull();
		expect(session.snapshot().refusal).toContain('layout changed');
		layoutRevision.current = 'test-content-revision';
	});
});

describe('ML10 datum warning', () => {
	it('names an opening whose moved span no longer reaches a target on another Level', () => {
		const source = document({
			levels: [
				{ id: 'ground', name: 'Ground', elevation: 0 },
				{ id: 'upper', name: 'Upper', elevation: 4 },
			],
			regions: [
				{
					id: 'slab',
					levelId: 'ground',
					role: 'overhead',
					footprint: { kind: 'polygon', points: box(0, 0, 12, 8) },
					elevation: 0,
					thickness: 0.25,
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
			voids: [
				{
					id: VOID_ID,
					levelId: 'upper',
					name: 'Stair',
					contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
					cuts: ['slab'],
					span: { bottom: -4.05, top: -3.95 },
				},
			],
		});
		expect(levelDatumOpeningWarnings(source, 'upper')).toEqual([]);
		const lifted = {
			...source,
			levels: source.levels.map((level) =>
				level.id === 'upper' ? { ...level, elevation: 10 } : level,
			),
		};
		expect(levelDatumOpeningWarnings(lifted, 'upper')).toEqual([
			'Stair · Opening no longer reaches slab',
		]);
	});
});
