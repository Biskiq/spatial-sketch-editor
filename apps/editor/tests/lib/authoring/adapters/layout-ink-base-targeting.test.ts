/**
 * ML11b — Ink targeting is base-aware.
 *
 * Two identically shaped chains on different bases project to the same Plan
 * pixels. The working base alone decides which Junction or host Wall a pointer
 * can connect to: a projected snap from the other base is never adopted.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometryFresh,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentFields,
} from '@portfolio/layout-core/wall';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import {
	boxChainDraft,
	classifyTypedChainPoint,
	EMPTY_CHAIN_DRAFT,
} from '$lib/authoring/adapters/layout/chain';
import { inkTargetAt, type InkTargetState } from '$lib/authoring/adapters/layout/ink-targeting';
import {
	classifyInkPointerTarget,
	offsetAlongWall,
	pointAlongWall,
	pointOnWallCenterline,
	projectedWallLength,
	type ProjectedWall
} from '$lib/authoring/adapters/layout/ink';
import { projectedScene } from '$lib/authoring/adapters/layout/stage-pointer';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const GROUND_BASE = 0;
const MEZZANINE_BASE = 2.6;
const FOOTPRINT: LayoutVec2[] = [
	[0, 0],
	[4, 0],
	[4, 3],
	[0, 3],
];

function chain(baseline: LayoutDocumentFields, name: string, baseOffset: number) {
	const plan = planWallChain({
		baseline,
		points: FOOTPRINT,
		close: true,
		capture: captureFor(`ml11b-ink-base-${name}`),
		levelId: baseline.levels[0]!.id,
		baseOffset,
		height: 1.1,
	});
	if (plan.kind !== 'success') throw new Error(plan.rejection.message);
	return plan.document;
}

function documentWithTwoBases(): LayoutDocumentFields {
	const empty = createEmptyWallFirstLayoutDocument();
	return chain(chain(empty, 'ground', GROUND_BASE), 'mezzanine', MEZZANINE_BASE);
}

function geometryOf(document: LayoutDocumentFields): CompiledLayoutGeometry {
	const compiled = compileWallFirstLayoutGeometryFresh(document);
	expect(compiled.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	return compiled.geometry;
}

function junctionOnBase(document: LayoutDocumentFields, baseOffset: number, point: LayoutVec2) {
	const ids = new Set(
		document.walls
			.filter((wall) => (wall.baseOffset ?? 0) === baseOffset)
			.flatMap((wall) => [wall.startJunctionId, wall.endJunctionId]),
	);
	const junction = document.junctions.find(
		(candidate) => ids.has(candidate.id) && candidate.point.every((value, index) => value === point[index]),
	);
	if (junction === undefined) throw new Error(`No Junction at ${point} on base ${baseOffset}`);
	return junction;
}

function wallOnBase(
	document: LayoutDocumentFields,
	baseOffset: number,
	from: LayoutVec2,
	to: LayoutVec2,
) {
	const pointOf = (id: string) => document.junctions.find((junction) => junction.id === id)!.point;
	const wall = document.walls.find((candidate) => {
		if ((candidate.baseOffset ?? 0) !== baseOffset) return false;
		const start = pointOf(candidate.startJunctionId);
		const end = pointOf(candidate.endJunctionId);
		return (
			(start.every((value, index) => value === from[index]) &&
				end.every((value, index) => value === to[index])) ||
			(start.every((value, index) => value === to[index]) &&
				end.every((value, index) => value === from[index]))
		);
	});
	if (wall === undefined) throw new Error(`No Wall ${from} → ${to} on base ${baseOffset}`);
	return wall;
}

/**
 * A top-down pointer projection: base elevation does not move the pixel, which
 * is exactly the Plan coincidence that must not imply a shared identity.
 */
function topDownContext(geometry: CompiledLayoutGeometry): StageAdapterContext {
	return {
		snapshot: {
			domain: { geometry, datumMeters: GROUND_BASE },
		},
		evaluation: {
			rect: { left: 0, top: 0 },
			targetPlaneMetersPerCssPixel: 0.01,
		},
		project: ([x, , z]: readonly [number, number, number]) => [x * 100, z * 100],
		ray: (css: readonly [number, number]) => ({ css }),
		intersect: (ray: { css: readonly [number, number] }, plane: { originMeters: readonly number[] }) => ({
			kind: 'intersected',
			worldPoint: [ray.css[0] / 100, plane.originMeters[1], ray.css[1] / 100],
		}),
		drafting: () => ({ grid: false, snap: false, snapSuspended: false }),
	} as unknown as StageAdapterContext;
}

/** A perspective-like projection where the working base moves the mark. */
function perspectiveContext(geometry: CompiledLayoutGeometry): StageAdapterContext {
	const project = ([x, y, z]: readonly [number, number, number]) => [
		x * 100 + y * 20,
		z * 100 - y * 10,
	];
	return {
		snapshot: { domain: { geometry, datumMeters: GROUND_BASE } },
		evaluation: {
			rect: { left: 0, top: 0 },
			targetPlaneMetersPerCssPixel: 0.01,
		},
		project,
		ray: (css: readonly [number, number]) => ({ css }),
		intersect: (ray: { css: readonly [number, number] }, plane: { originMeters: readonly number[] }) => {
			const y = plane.originMeters[1]!;
			return {
				kind: 'intersected',
				worldPoint: [(ray.css[0] - y * 20) / 100, y, (ray.css[1] + y * 10) / 100],
			};
		},
		drafting: () => ({ grid: false, snap: false, snapSuspended: false }),
	} as unknown as StageAdapterContext;
}

function targetState(
	document: LayoutDocumentFields,
	workingBaseMeters: number,
): { state: InkTargetState; snaps: unknown[] } {
	const snaps: unknown[] = [];
	return {
		state: {
			memory: { wallMode: 'line' },
			draft: () => EMPTY_CHAIN_DRAFT,
			document,
			workingBaseMeters: () => workingBaseMeters,
			linePreviewBase: () => EMPTY_CHAIN_DRAFT,
			setSnap: (winner) => snaps.push(winner),
		},
		snaps,
	};
}

describe('ML11b — Ink targeting never crosses a base', () => {
	it('projects each subject on its own base and filters connection targets', () => {
		const document = documentWithTwoBases();
		const geometry = geometryOf(document);
		const context = topDownContext(geometry);
		const scene = projectedScene(document, context, GROUND_BASE);
		const groundJunction = junctionOnBase(document, GROUND_BASE, [0, 0]);
		const mezzanineJunction = junctionOnBase(document, MEZZANINE_BASE, [0, 0]);
		expect(scene.junctions.find(({ id }) => id === groundJunction.id)?.base).toBe(GROUND_BASE);
		expect(scene.junctions.find(({ id }) => id === mezzanineJunction.id)?.base).toBe(
			MEZZANINE_BASE,
		);

		const raised = targetState(document, MEZZANINE_BASE);
		const raisedTarget = inkTargetAt(raised.state, context, [0, 0]);
		expect(raisedTarget).toMatchObject({
			target: { kind: 'junction', junctionId: mezzanineJunction.id },
		});
		expect(raised.snaps).toContainEqual(
			expect.objectContaining({ point: mezzanineJunction.point, kind: 'junction' }),
		);

		const ground = targetState(document, GROUND_BASE);
		const groundTarget = inkTargetAt(ground.state, context, [0, 0]);
		expect(groundTarget).toMatchObject({
			target: { kind: 'junction', junctionId: groundJunction.id },
		});
		expect(ground.snaps).toContainEqual(
			expect.objectContaining({ point: groundJunction.point, kind: 'junction' }),
		);
	});

	it('offers only the working base Wall as a host', () => {
		const document = documentWithTwoBases();
		const context = topDownContext(geometryOf(document));
		const groundWall = wallOnBase(document, GROUND_BASE, [0, 0], [4, 0]);
		const mezzanineWall = wallOnBase(document, MEZZANINE_BASE, [0, 0], [4, 0]);

		const raised = targetState(document, MEZZANINE_BASE);
		expect(inkTargetAt(raised.state, context, [200, 0])).toMatchObject({
			target: { kind: 'host', wallId: mezzanineWall.id },
		});
		expect(raised.snaps).not.toContainEqual(
			expect.objectContaining({ wallId: groundWall.id }),
		);

		const ground = targetState(document, GROUND_BASE);
		expect(inkTargetAt(ground.state, context, [200, 0])).toMatchObject({
			target: { kind: 'host', wallId: groundWall.id },
		});
		expect(ground.snaps).not.toContainEqual(
			expect.objectContaining({ wallId: mezzanineWall.id }),
		);
	});

	it('classifies a typed coordinate against the working base only', () => {
		const document = documentWithTwoBases();
		const levelId = document.levels[0]!.id;
		const groundJunction = junctionOnBase(document, GROUND_BASE, [4, 3]);
		const mezzanineJunction = junctionOnBase(document, MEZZANINE_BASE, [4, 3]);
		expect(classifyTypedChainPoint(document, [4, 3], MEZZANINE_BASE, levelId)).toMatchObject({
			target: { kind: 'junction', junctionId: mezzanineJunction.id },
		});
		expect(classifyTypedChainPoint(document, [4, 3], GROUND_BASE, levelId)).toMatchObject({
			target: { kind: 'junction', junctionId: groundJunction.id },
		});
	});

	it('keeps a raised Box on its own base', () => {
		const document = documentWithTwoBases();
		const mezzanineJunction = junctionOnBase(document, MEZZANINE_BASE, [4, 0]);
		const box = boxChainDraft(
			document,
			{ point: [0, 0], target: { kind: 'free' } },
			{ point: [4, 3], target: { kind: 'free' } },
			MEZZANINE_BASE,
			document.levels[0]!.id,
		);
		if ('kind' in box) throw new Error(box.message);
		expect(box.points[1]).toMatchObject({
			target: { kind: 'junction', junctionId: mezzanineJunction.id },
		});
	});

	it('resolves a raised Junction under a perspective projection', () => {
		const document = documentWithTwoBases();
		const context = perspectiveContext(geometryOf(document));
		const mezzanineJunction = junctionOnBase(document, MEZZANINE_BASE, [0, 0]);
		const raised = targetState(document, MEZZANINE_BASE);
		const css = context.project([
			mezzanineJunction.point[0],
			MEZZANINE_BASE,
			mezzanineJunction.point[1],
		]);
		if (css === null) throw new Error('the raised Junction did not project');
		expect(inkTargetAt(raised.state, context, css)).toMatchObject({
			target: { kind: 'junction', junctionId: mezzanineJunction.id },
		});
	});
});

describe('curved Ink hit test', () => {
	const SPAN = Math.hypot(5, 3);
	const curved: ProjectedWall = {
		id: 'wall-curve',
		startCss: [0, 0],
		endCss: [100, 0],
		start: [0, 0],
		end: [10, 0],
		path: [
			[0, 0],
			[5, 3],
			[10, 0]
		],
		pathCss: [
			[0, 0],
			[50, 30],
			[100, 0]
		]
	};

	it('names the curved body the Stage drew and rejects the endpoint chord', () => {
		expect(classifyInkPointerTarget({ css: [50, 30], junctions: [], walls: [curved] })).toEqual({
			kind: 'host',
			wallId: 'wall-curve'
		});
		// The chord's midpoint is 30 CSS px from the drawn curve: outside the 6 px
		// Wall tolerance, so it must never be reported as a host.
		expect(classifyInkPointerTarget({ css: [50, 0], junctions: [], walls: [curved] })).toBeNull();
	});

	it('projects the split point, arc-length offset and inverse point on the curve', () => {
		const split = pointOnWallCenterline(curved, [5, 5]);
		expect(split[0]).toBeCloseTo(5, 6);
		expect(split[1]).toBeCloseTo(3, 6);
		expect(projectedWallLength(curved)).toBeCloseTo(SPAN * 2, 6);
		expect(offsetAlongWall(curved, [5, 3])).toBeCloseTo(SPAN, 6);
		const inverse = pointAlongWall(curved, SPAN);
		expect(inverse[0]).toBeCloseTo(5, 6);
		expect(inverse[1]).toBeCloseTo(3, 6);
	});
});
