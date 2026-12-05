/**
 * T1 ML10 — Voids in the editor.
 *
 * The kernel proves the material; this suite proves the editor consumers read
 * the same material: Paper draws the contour and never fills the hole, the
 * rendered region mesh has no triangle in the hole and a ray passes through it,
 * the Card's target list distinguishes a listed target from one no longer met,
 * and a datum edit warns without blocking.
 */
import { describe, expect, it } from 'vitest';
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
		const met = voidCardModel(source, source.voids[0]!);
		expect(met.targets).toHaveLength(1);
		expect(met.targets[0]).toMatchObject({
			listed: true,
			met: true,
			target: { regionId: 'slab', name: 'slab' },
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
		const stale = voidCardModel(moved, moved.voids[0]!);
		expect(stale.targets[0]).toMatchObject({
			listed: true,
			met: false,
			target: { regionId: 'slab' },
		});
		const shortSpan = {
			...source,
			voids: [{ ...source.voids[0]!, span: { bottom: -0.3, top: -0.26 } }],
		};
		expect(voidCardModel(shortSpan, shortSpan.voids[0]!).targets[0]).toMatchObject({
			listed: true,
			met: false,
		});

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
		expect(voidCardModel(withFloor, withFloor.voids[0]!).obstructions.map(({ name }) => name)).toEqual([
			'ground-floor',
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
		const lowerModel = voidCardModel(lower, lower.voids[0]!);
		expect(lowerModel.column!.hostRegionId).toBe('ground-ceiling');
		expect(lowerModel.targets.map(({ target }) => target.regionId)).toEqual(['ground-ceiling']);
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
