/**
 * X1 · metric chart marks: determinism, nesting, orientation, boundaries and
 * pinned imported islands.
 */
import { describe, expect, it } from 'vitest';
import { chartDomainPoint, type ChartDomain } from '@portfolio/geometry-core';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	planMoveWallFirstOpening,
	type LayoutDocumentFields,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { surfaceKey } from '@portfolio/layout-core/plan';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import {
	layoutSurfaceTransition,
	layoutWallChart,
} from '$lib/render/correspondence/layout-correspondence';
import { triangleLocalDomain } from '$lib/render/correspondence/triangle-local-chart';
import {
	measureStyleSurvival,
	surviveStyleMarks,
	worldOnDomain,
} from '$lib/render/presentation/style/correspondence';
import { chartStyleLayout, domainBoundarySegments } from '$lib/render/presentation/style/marks';
import { importStyleDomains } from '$lib/render/presentation/style/import-domains';
import type { StyleCamera } from '$lib/render/presentation/style/projection';
import { STYLE_PRESETS, normalizeStyleRecipe } from '$lib/render/presentation/style/recipe';
import {
	createStyleSurfaceSource,
	primitiveStyleDomains,
} from '$lib/render/presentation/style/surface-source';

const WALL: ChartDomain = {
	roleKey: 'wall-side:test-left',
	chart: [
		[[0, 0], [2, 0], [2, 1]],
		[[0, 0], [2, 1], [0, 1]],
	],
	world: [
		[[0, 0, 0], [2, 0, 0], [2, 1, 0]],
		[[0, 0, 0], [2, 1, 0], [0, 1, 0]],
	],
};

const FLOOR: ChartDomain = {
	roleKey: 'room-floor:test',
	chart: [
		[[0, 0], [3, 0], [3, 2]],
		[[0, 0], [3, 2], [0, 2]],
	],
	world: [
		[[0, 0, 0], [3, 0, 0], [3, 0, -2]],
		[[0, 0, 0], [3, 0, -2], [0, 0, -2]],
	],
};

const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

describe('X1 · chart marks', () => {
	const recipe = normalizeStyleRecipe({ ...STYLE_PRESETS.illustrated, markMeters: 0.2, seed: 4242 });

	it('lays deterministic marks on the chart and nowhere else', () => {
		const first = chartStyleLayout([WALL, FLOOR], recipe);
		const second = chartStyleLayout([WALL, FLOOR], recipe);
		expect(JSON.stringify(second)).toBe(JSON.stringify(first));
		expect(first.counts.marks).toBeGreaterThan(50);
		for (const mark of first.marks) {
			const domain = mark.roleKey === WALL.roleKey ? WALL : FLOOR;
			const inChart = domain.chart.some((triangle) => {
				const [a, b, c] = triangle;
				const v0x = b[0] - a[0];
				const v0y = b[1] - a[1];
				const v1x = c[0] - a[0];
				const v1y = c[1] - a[1];
				const det = v0x * v1y - v1x * v0y;
				const dx = mark.intrinsic[0] - a[0];
				const dy = mark.intrinsic[1] - a[1];
				const wb = (dx * v1y - v1x * dy) / det;
				const wc = (v0x * dy - dx * v0y) / det;
				return 1 - wb - wc >= -1e-9 && wb >= -1e-9 && wc >= -1e-9;
			});
			expect(inChart).toBe(true);
			expect(mark.position.every(Number.isFinite)).toBe(true);
			expect(Math.hypot(...mark.normal)).toBeCloseTo(1, 6);
			expect(Math.hypot(...mark.tangent)).toBeCloseTo(1, 6);
			// Every footprint fragment is inside the chart and on the surface.
			expect(mark.footprints.length).toBeGreaterThan(0);
			for (const footprint of mark.footprints) {
				expect(footprint.vertices.length).toBeGreaterThanOrEqual(3);
				for (const vertex of footprint.vertices) {
					expect(Math.abs(vertex.uv[0])).toBeLessThanOrEqual(1.0001);
					expect(Math.abs(vertex.uv[1])).toBeLessThanOrEqual(1.0001);
					if (mark.roleKey === WALL.roleKey) expect(Math.abs(vertex.position[2])).toBeLessThan(1e-9);
					else expect(Math.abs(vertex.position[1])).toBeLessThan(1e-9);
				}
			}
		}
		// Marks lie on the surface plane: the wall is z = 0, the floor y = 0.
		expect(first.marks.filter((mark) => mark.roleKey === WALL.roleKey).every((mark) => Math.abs(mark.position[2]) < 1e-9)).toBe(true);
		expect(first.marks.filter((mark) => mark.roleKey === FLOOR.roleKey).every((mark) => Math.abs(mark.position[1]) < 1e-9)).toBe(true);
	});

	it('nests LOD levels: a coarse set is always a subset of a fine set', () => {
		const levels = 5;
		const layout = chartStyleLayout([WALL, FLOOR], recipe, { levels });
		for (let level = 0; level < levels; level += 1) {
			const coarse = layout.marks.filter((mark) => mark.level <= level).map((mark) => mark.id);
			const fine = layout.marks.filter((mark) => mark.level <= level + 1).map((mark) => mark.id);
			expect(new Set(fine).size).toBe(fine.length);
			expect(coarse.every((id) => fine.includes(id))).toBe(true);
		}
		// The fine set is independent of how many levels were requested.
		const short = chartStyleLayout([WALL, FLOOR], recipe, { levels: 3 });
		const fineIds = new Set(layout.marks.filter((mark) => mark.level === 0).map((mark) => mark.id));
		const shortLevel0 = short.marks.filter((mark) => mark.level === 0).map((mark) => mark.id);
		expect(shortLevel0.every((id) => fineIds.has(id))).toBe(true);
		expect(short.marks.length).toBeLessThanOrEqual(layout.marks.length);
	});

	it('resolves undirected orientation against the role frame, never flipping sign', () => {
		const layout = chartStyleLayout([WALL], recipe);
		const reference = [1, 0, 0] as const;
		const directional = layout.marks.filter((mark) => mark.stipple === 0);
		expect(directional.length).toBeGreaterThan(0);
		for (const mark of directional) expect(dot(mark.tangent, reference)).toBeGreaterThanOrEqual(-1e-9);
		// The cross-hatch families are the deliberate exception to parallelism, and
		// the palette temperature carries that family without a sign flip.
		expect(new Set(layout.marks.map((mark) => mark.family.toFixed(3))).size).toBeGreaterThan(1);
	});

	it('scales marks in metres with the recipe and keeps a distinct painterly footprint', () => {
		const small = chartStyleLayout([WALL], normalizeStyleRecipe({ ...recipe, markMeters: 0.1 }));
		const large = chartStyleLayout([WALL], normalizeStyleRecipe({ ...recipe, markMeters: 0.4 }));
		expect(small.counts.marks).toBeGreaterThan(large.counts.marks);
		const illustrated = chartStyleLayout([FLOOR], recipe);
		const painterly = chartStyleLayout([FLOOR], normalizeStyleRecipe(STYLE_PRESETS.painterly));
		const ratio = (marks: typeof illustrated.marks) =>
			marks.reduce((total, mark) => total + mark.lengthMeters / mark.widthMeters, 0) / marks.length;
		expect(ratio(illustrated.marks)).toBeGreaterThan(ratio(painterly.marks));
		expect(painterly.marks.length).toBeGreaterThan(0);
	});

	it('draws only keyed physical boundaries and creases', () => {
		const segments = domainBoundarySegments(WALL);
		// Four boundary edges and one smooth shared edge. The shared edge is a
		// silhouette candidate, never a crease.
		expect(segments).toHaveLength(5);
		expect(segments.every((segment) => !segment.crease)).toBe(true);
		expect(segments.filter((segment) => segment.adjacent !== undefined)).toHaveLength(1);
		// A folded pair shares an edge whose normals disagree: that edge is a crease,
		// and the outer boundary is still drawn once.
		const fold: ChartDomain = {
			roleKey: 'fold',
			chart: [
				[[0, 0], [1, 0], [1, 1]],
				[[0, 0], [1, 1], [0, 1]],
			],
			world: [
				[[0, 0, 0], [1, 0, 0], [1, 1, 0]],
				[[0, 0, 0], [1, 1, 0], [0, 1, 1]],
			],
		};
		const folded = domainBoundarySegments(fold);
		expect(folded.some((segment) => segment.crease)).toBe(true);
		expect(folded.filter((segment) => !segment.crease)).toHaveLength(4);
	});

	it('coarsens the chart before allocation when the cell budget is exceeded', () => {
		const bounded = chartStyleLayout([WALL, FLOOR], recipe, { maxCells: 40 });
		expect(bounded.counts.coarsened).toBeGreaterThan(1);
		expect(bounded.counts.cellMeters).toBeGreaterThan(recipe.markMeters);
		expect(bounded.work).toBeLessThanOrEqual(40 * 2);
		expect(bounded.marks.length).toBeGreaterThan(0);
	});

	it('thins deterministically above its mark budget', () => {
		const full = chartStyleLayout([WALL, FLOOR], recipe);
		const capped = chartStyleLayout([WALL, FLOOR], recipe, { maxMarks: 17 });
		expect(capped.counts.marks).toBe(17);
		expect(capped.counts.thinned).toBe(full.counts.marks - 17);
		const again = chartStyleLayout([WALL, FLOOR], recipe, { maxMarks: 17 });
		expect(again.marks.map((mark) => mark.id)).toEqual(capped.marks.map((mark) => mark.id));
	});
});

describe('X1 · mark survival through a moved opening', () => {
	const side = (which: 'left' | 'right') => surfaceKey({ kind: 'wall-side', wallId: 'w1a', side: which });
	const WALL_SIDES = new Set([side('left'), side('right')]);
	const DOOR = { offset: 0.3, width: 0.9, height: 2, moved: 1.0 };
	const POSES: readonly StyleCamera[] = [
		{ eye: [1, 1.5, 4.5], target: [1, 1.5, 0], up: [0, 1, 0], fovDegrees: 50, width: 1440, height: 900 },
		{ eye: [4.5, 2.2, 2.5], target: [1, 1.5, 0], up: [0, 1, 0], fovDegrees: 50, width: 1440, height: 900 },
		{ eye: [-3, 1.8, 3.5], target: [1, 1.5, 0], up: [0, 1, 0], fovDegrees: 50, width: 1440, height: 900 },
	];

	function roomDocument(): LayoutDocumentFields {
		const wall = (id: string, start: string, end: string) => ({
			levelId: 'floor',
			id,
			startJunctionId: start,
			endJunctionId: end,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' as const },
			centerline: { kind: 'line' as const },
		});
		return {
			units: 'meters',
			formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
			levels: [{ id: 'floor', name: 'Floor 1', elevation: 0 }],
			junctions: [
				{ id: 'A', point: [0, 0] },
				{ id: 'M', point: [2, 0] },
				{ id: 'B', point: [4, 0] },
				{ id: 'C', point: [4, 3] },
				{ id: 'D', point: [0, 3] },
			],
			walls: [wall('w1a', 'A', 'M'), wall('w1b', 'M', 'B'), wall('w2', 'B', 'C'), wall('w3', 'C', 'D'), wall('w4', 'D', 'A')],
			rooms: [
				{
					id: 'room',
					name: 'Room',
					boundary: ['w1a', 'w1b', 'w2', 'w3', 'w4'].map((wallId) => ({ wallId, direction: 'forward' as const })),
					virtualEdges: [],
					overhead: 'closed',
				},
			],
			openings: [
				{
					id: 'door',
					wallId: 'w1a',
					kind: 'door',
					offset: DOOR.offset,
					width: DOOR.width,
					height: DOOR.height,
					sillHeight: 0,
					profile: 'rectangular',
				},
			],
			objects: [],
			voids: [],
			regions: [],
		} as LayoutDocumentFields;
	}

	function domains(document: LayoutDocumentFields): ChartDomain[] {
		const { geometry } = compileWallFirstLayoutGeometry(document);
		const chart = layoutWallChart(geometry, 'w1a');
		if ('kind' in chart) throw new Error(`${chart.code}: ${chart.message}`);
		return [...chart.domains];
	}

	function insideDoor(point: readonly [number, number], offset: number): boolean {
		const margin = 1e-6;
		return (
			point[0] > offset + margin &&
			point[0] < offset + DOOR.width - margin &&
			point[1] > margin &&
			point[1] < DOOR.height - margin
		);
	}

	it('carries surviving marks with <=1px residual and refuses pigment on the cut reveal', () => {
		const before = roomDocument();
		const planned = planMoveWallFirstOpening(before, 'door', DOOR.moved);
		if (planned.kind !== 'success') throw new Error(JSON.stringify(planned));
		const previous = domains(before);
		const next = domains(planned.document);
		const transition = layoutSurfaceTransition(previous, next);
		const recipe = normalizeStyleRecipe({ ...STYLE_PRESETS.illustrated, markMeters: 0.2, seed: 4242 });
		const beforeLayout = chartStyleLayout(previous, recipe, { levels: 2 });
		const afterLayout = chartStyleLayout(next, recipe, { levels: 2 });
		expect(beforeLayout.counts.marks).toBeGreaterThan(50);
		expect(afterLayout.counts.marks).toBeGreaterThan(0);

		const survival = surviveStyleMarks(beforeLayout.marks, transition);
		expect(survival.survived.length).toBeGreaterThan(0);
		expect(survival.refused).toBeGreaterThan(0);
		const nextIntrinsic = new Set(
			afterLayout.marks.map(
				(mark) => `${mark.roleKey}|${mark.intrinsic[0].toFixed(6)}|${mark.intrinsic[1].toFixed(6)}`,
			),
		);
		const missing = survival.survived.filter(
			(survived) =>
				!nextIntrinsic.has(
					`${survived.nextRoleKey}|${survived.nextIntrinsic[0].toFixed(6)}|${survived.nextIntrinsic[1].toFixed(6)}`,
				),
		);
		expect(missing).toHaveLength(0);

		const measurement = measureStyleSurvival({ survival, nextDomains: next, cameras: POSES });
		expect(measurement.unmapped).toBe(0);
		expect(measurement.worstPx).toBeLessThanOrEqual(1);
		expect(measurement.poses.every((pose) => pose.marks > 0)).toBe(true);

		// Old marks in the moved door's new opening are refused, and the fresh
		// layout draws none inside it: no pigment on a cut reveal.
		const refusedInsideNewHole = beforeLayout.marks.filter(
			(mark) =>
				WALL_SIDES.has(mark.roleKey) &&
				transition.toNew(mark.roleKey, mark.intrinsic as [number, number]) === null &&
				insideDoor(mark.intrinsic as [number, number], DOOR.moved),
		);
		expect(refusedInsideNewHole.length).toBeGreaterThan(0);
		const drawnInNewHole = afterLayout.marks.filter(
			(mark) => WALL_SIDES.has(mark.roleKey) && insideDoor(mark.intrinsic as [number, number], DOOR.moved),
		);
		expect(drawnInNewHole).toHaveLength(0);

		// An unchanged part of the wall maps exactly and does not smear.
		const unchanged = survival.survived.filter((survived) => {
			const nextWorld = worldOnDomain(next, survived.nextRoleKey, survived.nextIntrinsic as [number, number]);
			return (
				nextWorld !== null &&
				Math.hypot(...nextWorld.map((value, axis) => value - survived.mark.position[axis]!)) < 1e-9
			);
		});
		expect(unchanged.length).toBeGreaterThan(0);
	});
});

describe('X1 · imported islands', () => {
	const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
	const indices = [0, 1, 2, 0, 2, 3];
	const occurrence = (pin: string, translation = 0) => ({
		pin,
		matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, translation, 0, 0, 1],
		primitives: [{ mesh: 0, primitive: 0, indices, positions }],
	});
	const recipe = normalizeStyleRecipe({ ...STYLE_PRESETS.painterly, markMeters: 0.2 });

	it('keeps every mark and its intrinsic coordinate under a rigid move', () => {
		const still = importStyleDomains(occurrence('sha256:a'));
		const moved = importStyleDomains(occurrence('sha256:a', 5));
		expect(still.map((domain) => domain.roleKey)).toEqual(moved.map((domain) => domain.roleKey));
		const before = chartStyleLayout(still, recipe);
		const after = chartStyleLayout(moved, recipe);
		expect(after.marks.map((mark) => mark.id)).toEqual(before.marks.map((mark) => mark.id));
		expect(after.marks.map((mark) => mark.intrinsic)).toEqual(before.marks.map((mark) => mark.intrinsic));
		for (let index = 0; index < after.marks.length; index += 1) {
			expect(after.marks[index]!.position[0] - before.marks[index]!.position[0]).toBeCloseTo(5, 9);
		}
	});

	it('has no inherited mark identity after a replaced pin', () => {
		const first = chartStyleLayout(importStyleDomains(occurrence('sha256:a')), recipe);
		const second = chartStyleLayout(importStyleDomains(occurrence('sha256:b')), recipe);
		const firstIds = new Set(first.marks.map((mark) => mark.id));
		expect(second.marks.some((mark) => firstIds.has(mark.id))).toBe(false);
	});

	it('refuses degenerate triangles instead of laying a mark on nothing', () => {
		const degenerate = importStyleDomains({
			pin: 'sha256:a',
			matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
			primitives: [{ mesh: 0, primitive: 0, indices: [0, 1, 2], positions: [0, 0, 0, 1, 0, 0, 2, 0, 0] }],
		});
		expect(degenerate).toHaveLength(0);
	});

	it('uses the smooth corner normal field for marks and footprint normals', () => {
		const domain: ChartDomain = {
			roleKey: 'primitive/smooth/t0',
			chart: [[[0, 0], [1, 0], [0, 1]]],
			world: [[[0, 0, 0], [1, 0, 1], [0, 1, 1]]],
			cornerNormals: [[[0, 0, 1], [1, 0, 1], [0, 1, 1]]],
		};
		const flat = chartDomainPoint({ ...domain, cornerNormals: undefined }, 0, [0.5, 0.25, 0.25])!;
		const smooth = chartDomainPoint(domain, 0, [0.5, 0.25, 0.25])!;
		expect(smooth.normal[0]).toBeGreaterThan(flat.normal[0] + 0.05);
		const layout = chartStyleLayout([domain], normalizeStyleRecipe({ ...recipe, markMeters: 0.25 }));
		expect(layout.marks.length).toBeGreaterThan(0);
		for (const mark of layout.marks) {
			for (const footprint of mark.footprints) {
				for (const vertex of footprint.vertices) {
					expect(vertex.normal).toBeDefined();
					expect(Math.hypot(...vertex.normal!)).toBeCloseTo(1, 6);
				}
			}
		}
	});

	it('keeps tessellation edges uninked under a smooth normal field', () => {
		const domain: ChartDomain = {
			roleKey: 'primitive/curved-strip/t0',
			chart: [
				[[0, 0], [1, 0], [1, 1]],
				[[0, 0], [1, 1], [0, 1]],
			],
			world: [
				[[0, 0, 0], [1, 0, 0], [1, 1, 0]],
				[[0, 0, 0], [1, 1, 0], [0, 1, 0]],
			],
			cornerNormals: [
				[[0, 0, 1], [0.2, 0, 0.98], [0.2, 0.2, 0.96]],
				[[0, 0, 1], [0.2, 0.2, 0.96], [0, 0.2, 0.98]],
			],
		};
		const segments = domainBoundarySegments(domain);
		const shared = segments.find((segment) => segment.adjacent !== undefined);
		expect(shared).toBeDefined();
		expect(shared!.crease).toBe(false);
	});
});

describe('X1 · production surface source', () => {
	it('consumes imported triangle islands with stable pin roles and rigid moves', () => {
		const imports = (pin: string, x: number) => [
			{
				pin,
				occurrence: 'lamp',
				matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1],
				primitives: [
					{
						mesh: 0,
						primitive: 0,
						partKey: '0:0:0',
						indices: [0, 1, 2, 0, 2, 3],
						positions: [0, 0, 0, 2, 0, 0, 2, 1, 0, 0, 1, 0],
						normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
					},
				],
			},
		];
		const geometry = {} as Parameters<typeof createStyleSurfaceSource>[0]['geometry'];
		const recipe = normalizeStyleRecipe({ ...STYLE_PRESETS.painterly, markMeters: 0.2 });
		const first = createStyleSurfaceSource({ geometry, scene: null, imports: imports('sha256:a', 0) });
		expect(first.stats().imports).toBe(1);
		expect(first.stats().importDomains).toBeGreaterThan(0);
		const before = first.layout(recipe);
		expect(before.marks.some((mark) => mark.roleKey.startsWith('import-style/1|sha256:a|lamp|0:0:0|'))).toBe(true);
		const moved = createStyleSurfaceSource({ geometry, scene: null, imports: imports('sha256:a', 3) });
		const after = moved.layout(recipe);
		expect(after.marks.map((mark) => mark.id)).toEqual(before.marks.map((mark) => mark.id));
		const replaced = createStyleSurfaceSource({ geometry, scene: null, imports: imports('sha256:b', 0) });
		const fresh = replaced.layout(recipe).marks;
		expect(fresh.some((mark) => before.marks.some((old) => old.id === mark.id))).toBe(false);
		first.dispose();
		moved.dispose();
		replaced.dispose();
	});

	it('populates smooth corner normals on curved native primitives', () => {
		const scene = {
			entities: [
				{
					kind: 'primitive',
					id: 'ball',
					primitive: 'sphere',
					dimensions: { radius: 1 },
					position: [0, 0, 0],
					rotation: [0, 0, 0],
					scale: 1,
					materialId: 'mat',
					castShadow: false,
					receiveShadow: false,
				},
			],
		} as unknown as RuntimeScene;
		const { domains, primitives } = primitiveStyleDomains(scene);
		expect(primitives).toBe(1);
		expect(domains.length).toBeGreaterThan(10);
		let smoothDiffered = false;
		for (const domain of domains) {
			expect(domain.cornerNormals).toBeDefined();
			const flat = triangleLocalDomain(domain.roleKey, domain.world[0] as unknown as Parameters<typeof triangleLocalDomain>[1])!;
			const a = chartDomainPoint(domain, 0, [1 / 3, 1 / 3, 1 / 3])!;
			const b = chartDomainPoint(flat, 0, [1 / 3, 1 / 3, 1 / 3])!;
			if (Math.hypot(a.normal[0] - b.normal[0], a.normal[1] - b.normal[1], a.normal[2] - b.normal[2]) > 0.01) smoothDiffered = true;
		}
		expect(smoothDiffered).toBe(true);
	});
});
