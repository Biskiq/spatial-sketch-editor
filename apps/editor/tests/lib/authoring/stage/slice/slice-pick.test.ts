/**
 * What a Slice hides is what neither a click nor placement can pick.
 *
 * The ghost rule classifies whole subjects, the Scene pick skips hidden bodies
 * and faces, the wrapped Stage pick follows the live reading, and the Layout
 * provider clamps faces, flats and cap bands to what the cut draws.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import {
	createViewportCameraState,
	evaluateViewport,
	projectWorld,
	type PointerRay,
	type ViewportEvaluation
} from '@portfolio/camera-core/viewport';
import { compileWallFirstLayoutGeometryFresh, type CompiledLayoutGeometry, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { evaluateLayoutPlan, type PlanEvaluation, type PlanEvaluationResult } from '@portfolio/layout-core/world';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { pickThroughSlice } from '$lib/authoring/stage/slice/stage-slice-pick';
import { resolveSlice, sliceHides, type ResolvedSlice } from '$lib/authoring/stage/slice/slice-cut';
import { subjectWhollyHidden, type SliceGhostSubject } from '$lib/authoring/stage/slice/slice-ghost';
import { clusterObjectsOf, ghostSubjectOf } from '$lib/authoring/stage/shell/stage-selection-source';
import {
	clampFaceToSlice,
	clipSurfaceToSlice,
	flatDrawn,
	type StagePickSurface
} from '$lib/authoring/layout/plan-pick-geometry';
import { createPlanPickProvider } from '$lib/authoring/layout/plan-pick-provider';
import type { StageAdapterContext, StageDomainPick, StagePickQuery } from '$lib/authoring/stage/stage-facade';
import { buildRegionMeshGeometry } from '$lib/render/layout/region-mesh-builder';
import { tagRenderIdentity } from '$lib/render/render-identity';
import { twoRoomGeometry, FIRST_ROOM_STANDING_POINT } from '../../../layout/__fixtures__/two-room-fixture';

function box(
	position: readonly [number, number, number],
	size: readonly [number, number, number] = [1, 1, 1]
): Mesh {
	const mesh = new Mesh(new BoxGeometry(size[0], size[1], size[2]));
	mesh.position.set(position[0], position[1], position[2]);
	mesh.updateMatrixWorld(true);
	return mesh;
}

function triangle(
	a: readonly [number, number, number],
	b: readonly [number, number, number],
	c: readonly [number, number, number]
): SliceGhostSubject {
	return { triangles: [{ positions: new Float32Array([...a, ...b, ...c]) }] };
}

describe('ghost rule (test 15)', () => {
	const resolved = { kind: 'level' as const, cutY: 1.2, lowerY: 0.5 };

	it('keeps a Wall spanning the whole band visible, even with only end vertices', () => {
		// Seven metres tall both ways: every vertex is hidden (some above, some below),
		// yet the face crosses the visible band, so it is visible.
		const wall = triangle([0, -1, 0], [1, 2.2, 0], [1, -1, 0]);
		expect(subjectWhollyHidden(resolved, wall)).toBe(false);
	});

	it('ghosts geometry wholly above the cut or wholly below the bound', () => {
		expect(subjectWhollyHidden(resolved, triangle([0, 2, 0], [1, 2, 0], [1, 2.2, 0]))).toBe(true);
		expect(subjectWhollyHidden(resolved, triangle([0, 0, 0], [1, 0, 0], [1, 0.2, 0]))).toBe(true);
	});

	it('keeps a triangle that straddles the cut, the lower bound, or has one vertex above and two below', () => {
		expect(subjectWhollyHidden(resolved, triangle([0, 1.1, 0], [1, 1.3, 0], [1, 1.1, 0]))).toBe(false);
		expect(subjectWhollyHidden(resolved, triangle([0, 0.4, 0], [1, 0.6, 0], [1, 0.4, 0]))).toBe(false);
		expect(subjectWhollyHidden(resolved, triangle([0, 2.4, 0], [1, 0.8, 0], [1, 1.0, 0]))).toBe(false);
	});

	it('reads a finite approximate subject from its bounds, erring toward hidden', () => {
		const skinned: SliceGhostSubject = {
			triangles: [{ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }],
			roughBounds: undefined,
			bounds: { min: [0, 1.3, 0], max: [1, 2, 0] },
			approximate: true
		} as SliceGhostSubject;
		expect(subjectWhollyHidden(resolved, skinned)).toBe(true);
		const banded: SliceGhostSubject = {
			triangles: [{ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }],
			bounds: { min: [0, 0.9, 0], max: [1, 5, 0] },
			approximate: true
		};
		expect(subjectWhollyHidden(resolved, banded)).toBe(true);
		const visible: SliceGhostSubject = {
			triangles: [{ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }],
			bounds: { min: [0, 0.8, 0], max: [1, 1.0, 0] },
			approximate: true
		};
		expect(subjectWhollyHidden(resolved, visible)).toBe(false);
	});

	it('does not ghost a subject with no drawable triangle', () => {
		expect(subjectWhollyHidden(resolved, { triangles: [] })).toBe(false);
		expect(
			subjectWhollyHidden(resolved, { triangles: [{ positions: new Float32Array([0, 0, 0]) }] })
		).toBe(false);
	});

	it('agrees between the AABB fast path and the triangle test', () => {
		const above = triangle([0, 2, 0], [1, 2, 0], [1, 2.2, 0]);
		const withBounds: SliceGhostSubject = {
			...above,
			bounds: { min: [0, 2, 0], max: [1, 2.2, 0] }
		};
		expect(subjectWhollyHidden(resolved, withBounds)).toBe(subjectWhollyHidden(resolved, above));
		const banded = triangle([0, -1, 0], [1, 2.2, 0], [1, -1, 0]);
		const bandedBounds: SliceGhostSubject = {
			...banded,
			bounds: { min: [0, -1, 0], max: [1, 2.2, 0] }
		};
		expect(subjectWhollyHidden(resolved, bandedBounds)).toBe(false);
	});
});

describe('group marks and the ghost input from meshes', () => {
	it('returns the mounted member roots in the group’s own order and ignores retired members', () => {
		const pick = createScenePickSource();
		const first = new Group();
		const second = new Group();
		pick.register('a', first);
		pick.register('b', second);
		expect(clusterObjectsOf(pick, ['b', 'missing', 'a'])).toEqual([second, first]);
		expect(ghostSubjectOf([])).toBeNull();
		expect(ghostSubjectOf([new Group()])).toBeNull();
	});

	it('hands the group’s union of bodies to the ghost rule', () => {
		const pick = createScenePickSource();
		const above = new Group();
		above.add(box([0, 2, 0], [1, 1, 1]));
		pick.register('a', above);
		const subject = ghostSubjectOf(clusterObjectsOf(pick, ['a']))!;
		expect(subject).not.toBeNull();
		expect(subjectWhollyHidden({ kind: 'level', cutY: 1.2, lowerY: null }, subject)).toBe(true);

		const crossing = ghostSubjectOf([box([0, 1.2, 0], [1, 2.4, 1])])!;
		expect(subjectWhollyHidden({ kind: 'level', cutY: 1.2, lowerY: null }, crossing)).toBe(false);
	});
});

describe('the ghost rule on drawn pieces', () => {
	const cut = resolveSlice(
		{ kind: 'drawn', start: [0, 0], end: [2, 0], hidden: 'right', depthMeters: 1 },
		{ sheetHeight: 0, datumMeters: 0 }
	);
	if (cut.kind !== 'drawn') throw new Error('expected a drawn reading');

	const piece = (z: number) => ({ positions: [0.5, 1, z, 1.5, 1, z, 1, 2, z] });

	it('ghosts a subject wholly inside the near piece or the far slab', () => {
		expect(subjectWhollyHidden(cut, { triangles: [piece(0.5)] })).toBe(true);
		expect(subjectWhollyHidden(cut, { triangles: [piece(-2)] })).toBe(true);
	});

	it('does not ghost a subject crossing the shown band and depth, or wholly outside the extent', () => {
		const crossing = { positions: [0.5, 1, -2, 1.5, 1, -2, 1, 2, 0.5] };
		expect(subjectWhollyHidden(cut, { triangles: [crossing] })).toBe(false);
		expect(
			subjectWhollyHidden(cut, {
				triangles: [{ positions: [3, 1, 0.5, 4, 1, 0.5, 3.5, 2, 0.5] }]
			})
		).toBe(false);
	});

	it('ghosts a subject split across both hidden pieces even when its box corners are all shown', () => {
		// One sliver in the near piece (z > 0) and one in the far slab (z < −1), both
		// inside the extent x ∈ [0, 2]. The box spans x ∈ [−1, 3] at its extreme
		// corners, so every corner is outside the extent and its centre sits in the
		// shown band: a corner+centre shortcut would call it fully shown.
		const near = { positions: [0.9, 1, 0.5, 1.1, 1, 0.5, 1, 2, 0.6] };
		const far = { positions: [0.9, 1, -2, 1.1, 1, -2, 1, 2, -2.1] };
		const bounds = { min: [-1, 1, -2.1] as const, max: [3, 2, 0.6] as const };
		expect(sliceHides(cut, -1, 1, -2.1)).toBe(false);
		expect(sliceHides(cut, 3, 2, 0.6)).toBe(false);
		expect(sliceHides(cut, 1, 1.5, -0.75)).toBe(false);
		expect(subjectWhollyHidden(cut, { triangles: [near, far], bounds })).toBe(true);
	});
});

describe('scene pick — a hidden hit is skipped', () => {
	function scene() {
		const source = createScenePickSource();
		const data = { entities: [{ id: 'near' }, { id: 'far' }] } as never;
		const geometry = new BoxGeometry(1, 1, 1);
		const material = new MeshBasicMaterial();
		const near = new Mesh(geometry, material);
		near.position.set(0, 0, 0);
		const far = new Mesh(geometry, material);
		far.position.set(0, 0, -3);
		source.register('near', near);
		source.register('far', far);
		source.setSource(data);
		return {
			source,
			data,
			dispose: () => {
				geometry.dispose();
				material.dispose();
			}
		};
	}

	const RAY: PointerRay = { origin: [0, 0, 5], direction: [0, 0, -1] };

	it('picks the nearest body as today when no filter is given', () => {
		const { source, data, dispose } = scene();
		expect(source.pick(RAY, data)?.entityId).toBe('near');
		dispose();
	});

	it('reaches the body behind a hidden one, and only that one', () => {
		const { source, data, dispose } = scene();
		// The near box sits at z = 0; a cut that hides z > -1.5 hides only it.
		const hidden = (point: readonly [number, number, number]): boolean => point[2] > -1.5;
		const hit = source.pick(RAY, data, { hiddenAt: hidden });
		expect(hit?.entityId).toBe('far');
		expect(hit?.distanceMeters).toBeGreaterThan(2.5);
		expect(source.pick(RAY, data, { hiddenAt: () => true })).toBeNull();
		dispose();
	});

	const acceptNear = (hit: { readonly entityId: string | null }): boolean => hit.entityId === 'near';

	it('accepts the near face when no filter is given', () => {
		const { source, data, dispose } = scene();
		expect(source.pickVisibleFace(RAY, data, acceptNear)?.entityId).toBe('near');
		dispose();
	});

	it('refuses a hidden face and does not let it block the one behind', () => {
		const { source, data, dispose } = scene();
		const hidden = (point: readonly [number, number, number]): boolean => point[2] > -1.5;
		expect(source.pickVisibleFace(RAY, data, acceptNear, { hiddenAt: hidden })).toBeNull();
		expect(
			source.pickVisibleFace(RAY, data, (hit) => hit.entityId === 'far', { hiddenAt: hidden })?.entityId
		).toBe('far');
		dispose();
	});
});

describe('the Stage pick through a Slice', () => {
	function stage() {
		const source = createScenePickSource();
		const data = { entities: [{ id: 'high' }, { id: 'low' }] } as never;
		const geometry = new BoxGeometry(1, 1, 1);
		const material = new MeshBasicMaterial();
		// The upper body spans 1.5–2.5 m, the lower one −0.1–0.9 m: a cut at 1.2 m
		// separates them with room to spare, and the ray meets the upper one first.
		const high = new Mesh(geometry, material);
		high.position.set(0, 2, 0);
		const low = new Mesh(geometry, material);
		low.position.set(0, 0.4, 0);
		source.register('high', high);
		source.register('low', low);
		source.setSource(data);
		return {
			source,
			data,
			dispose: () => {
				geometry.dispose();
				material.dispose();
			}
		};
	}

	const RAY = { origin: [0, 5, 0] as [number, number, number], direction: [0, -1, 0] as [number, number, number] };
	const TO_FLOOR: ResolvedSlice = { kind: 'level', cutY: 1.2, lowerY: null };

	it('selects the nearest body as today with no Slice on', () => {
		const { source, data, dispose } = stage();
		const pick = pickThroughSlice(source, () => null);
		expect(pick(RAY, data)?.entityId).toBe('high');
		expect(source.pick(RAY, data)?.entityId).toBe('high');
		dispose();
	});

	it('skips a body above the cut, takes the one below it, and follows a put back', () => {
		const { source, data, dispose } = stage();
		let resolved: ResolvedSlice | null = null;
		const pick = pickThroughSlice(source, () => resolved);
		resolved = TO_FLOOR;

		const hit = pick(RAY, data);
		expect(hit?.entityId).toBe('low');
		// The point is the visible surface, not the hidden one the ray met first.
		expect(hit?.worldPoint[1]).toBeLessThan(1.2);

		resolved = null;
		expect(pick(RAY, data)?.entityId).toBe('high');
		dispose();
	});

	it('skips the lower hidden piece as well, and reports no hit when nothing is shown', () => {
		const { source, data, dispose } = stage();
		let resolved: ResolvedSlice = { kind: 'level', cutY: 1.2, lowerY: 0.6 };
		const pick = pickThroughSlice(source, () => resolved);
		// A band of 1.2 → 0.6 keeps the lower body's surface at 0.9 m.
		expect(pick(RAY, data)?.entityId).toBe('low');

		// A band that starts above it hides both: the click lands on nothing rather
		// than on the nearer of two invisible bodies.
		resolved = { kind: 'level', cutY: 1.2, lowerY: 0.95 };
		expect(pick(RAY, data)).toBeNull();
		dispose();
	});

	it('picks the slab top and follows Level and finite Drawn cap identity', () => {
		const document = createEmptyWallFirstLayoutDocument();
		document.regions = [
			{
				id: 'terrace',
				levelId: 'floor',
				role: 'floor',
				elevation: 0,
				thickness: 0.4,
				form: { kind: 'flat' },
				intendedGaps: [],
				footprint: { kind: 'polygon', points: [[-1, -1], [1, -1], [1, 1], [-1, 1]] }
			}
		];
		const { geometry } = compileWallFirstLayoutGeometryFresh(document);
		const source = createScenePickSource();
		const data = { entities: [] } as never;
		const root = new Group();
		const material = new MeshBasicMaterial();
		const slab = new Mesh(buildRegionMeshGeometry(geometry.regions[0]!), [material, material, material]);
		tagRenderIdentity(slab, 'region', 'terrace');
		root.add(slab);
		source.registerLayout(root);
		source.registerLayoutIdentity({ objectOf: () => slab, regionMeshes: () => [slab] });
		source.setSource(data);
		let resolved: ResolvedSlice | null = null;
		const pick = pickThroughSlice(source, () => resolved);
		expect(pick(RAY, data)?.region).toEqual({ kind: 'region-face', regionId: 'terrace', face: 'top' });
		resolved = { kind: 'level', cutY: 0, lowerY: null };
		expect(pick(RAY, data)?.region?.face).toBe('top');
		resolved = { kind: 'level', cutY: -0.2, lowerY: null };
		const levelHit = pick(RAY, data);
		expect(levelHit?.region).toEqual({ kind: 'region-face', regionId: 'terrace', face: 'edge' });
		expect(levelHit?.worldPoint[1]).toBeCloseTo(-0.2001, 8);

		resolved = resolveSlice(
			{ kind: 'drawn', start: [-0.5, 0], end: [0.5, 0], hidden: 'right', depthMeters: 0.5 },
			{ sheetHeight: 1.2, datumMeters: 0 }
		);
		const drawnRay = { origin: [0, -0.2, 2], direction: [0, 0, -1] } satisfies PointerRay;
		const drawnHit = pick(drawnRay, data);
		expect(drawnHit?.region).toEqual({ kind: 'region-face', regionId: 'terrace', face: 'edge' });
		expect(drawnHit?.worldPoint[2]).toBeCloseTo(-0.0001, 8);
		expect(pick({ ...drawnRay, origin: [0.8, -0.2, 2] }, data)?.worldPoint[2]).toBe(1);
		slab.geometry.dispose();
		material.dispose();
	});
});

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
const CUT: ResolvedSlice = { kind: 'level', cutY: 1.2, lowerY: null };
const DRAWN: ResolvedSlice = {
	kind: 'drawn',
	origin: [0, 0, 0],
	along: [1, 0, 0],
	hiddenNormal: [0, 0, 1],
	halfLength: 2,
	depthMeters: 1,
	hidden: 'right',
	start: [-2, 0, 0],
	end: [2, 0, 0]
};

function planOf(geometry: CompiledLayoutGeometry): PlanEvaluation {
	const bounds = geometry.bounds!;
	const target: LayoutVec2 = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[2] + bounds.max[2]) / 2];
	const result = evaluateLayoutPlan(
		geometry,
		{
			cutHeightMeters: 1.2,
			depthMeters: 100,
			lateralSpanHalfWidthMeters: null,
			sourceKindFilter: null,
			reveal: []
		},
		{ generationId: 'generation-slice-pick', target, datumMeters: 0 }
	);
	if (result.kind !== 'evaluated') throw new Error('the fixture Plan did not evaluate');
	return result.plan;
}

function viewOf(): ViewportEvaluation {
	const camera = createViewportCameraState({
		outputId: 'output-slice-pick',
		sessionEpoch: 'session-slice-pick',
		sourceRevision: 'content-slice-pick',
		reading: '3d',
		pose: {
			target: [FIRST_ROOM_STANDING_POINT[0], 0, FIRST_ROOM_STANDING_POINT[2]],
			azimuthRadians: Math.PI / 4,
			elevationRadians: 0.6,
			targetPlaneHeightMeters: 12
		},
		sceneRadiusMeters: 10
	} as never);
	const result = evaluateViewport(camera, RECT, 0, 1);
	if (result.kind !== 'evaluated') throw new Error(`the viewport did not evaluate: ${result.reason}`);
	return result.evaluation;
}

describe('clampFaceToSlice: a face answers only where it is drawn', () => {
	const face: StagePickSurface = { kind: 'face', start: [0, 0], end: [4, 0], bottomMeters: 0, topMeters: 3 };

	it('leaves a face untouched without a cut, clamps its band, and drops faces outside it', () => {
		expect(clampFaceToSlice(face, null)).toBe(face);
		expect(clampFaceToSlice(face, CUT)).toMatchObject({ bottomMeters: 0, topMeters: 1.2 });
		expect(clampFaceToSlice(face, { ...CUT, lowerY: 0.5 })).toMatchObject({
			bottomMeters: 0.5,
			topMeters: 1.2
		});
		expect(clampFaceToSlice({ ...face, bottomMeters: 2, topMeters: 3 }, CUT)).toBeNull();
		expect(clampFaceToSlice({ ...face, bottomMeters: 0, topMeters: 1.2 }, CUT)).toMatchObject({
			topMeters: 1.2
		});
		expect(
			clampFaceToSlice({ ...face, bottomMeters: 0, topMeters: 0.8 }, { ...CUT, lowerY: 1 })
		).toBeNull();
	});

	it('leaves flat surfaces to the elevation test and drops a flat fragment the cut hides', () => {
		const flat: StagePickSurface = {
			kind: 'flat',
			elevationMeters: 2,
			geometry: { kind: 'polygon', polygon: [[0, 0], [1, 0], [1, 1]] }
		};
		expect(clampFaceToSlice(flat, CUT)).toBe(flat);
		expect(flatDrawn(flat, CUT)).toBe(false);
		expect(flatDrawn({ ...flat, elevationMeters: 0.4 }, CUT)).toBe(true);
		expect(flatDrawn(flat, null)).toBe(true);
	});

	it('clips a face crossing the drawn slab to its shown span and splits it when it leaves the extent', () => {
		// z from −2 (beyond the 1 m depth) to 2.1 (near side); the shown band −1…0
		// lies wholly between the endpoints and the midpoint.
		const crossing: StagePickSurface = {
			kind: 'face',
			start: [1, -2],
			end: [1, 2.1],
			bottomMeters: 0,
			topMeters: 3
		};
		const shown = clipSurfaceToSlice(crossing, DRAWN);
		expect(shown).toHaveLength(1);
		const span = shown[0]! as Extract<StagePickSurface, { kind: 'face' }>;
		expect(Math.min(span.start[1], span.end[1])).toBeCloseTo(-1, 3);
		expect(Math.max(span.start[1], span.end[1])).toBeCloseTo(0, 3);
		expect(span).toMatchObject({ bottomMeters: 0, topMeters: 3 });
		expect(clipSurfaceToSlice({ ...crossing, start: [1, 2], end: [1, 4] }, DRAWN)).toEqual([]);
		const outside = clipSurfaceToSlice({ ...crossing, start: [3, -2], end: [3, 2] }, DRAWN);
		expect(outside).toHaveLength(1);
		expect(outside[0]).toMatchObject({ start: [3, -2], end: [3, 2] });

		// Along the near side at z = 0.5, from x = −4 to 4: shown beyond |x| > 2 only.
		const split = clipSurfaceToSlice(
			{ kind: 'face', start: [-4, 0.5], end: [4, 0.5], bottomMeters: 0, topMeters: 3 },
			DRAWN
		) as Extract<StagePickSurface, { kind: 'face' }>[];
		expect(split).toHaveLength(2);
		const xs = split.map((piece) => [piece.start[0], piece.end[0]].sort((a, b) => a - b));
		expect(xs[0]![0]).toBeCloseTo(-4, 9);
		expect(xs[0]![1]).toBeCloseTo(-2, 3);
		expect(xs[1]![0]).toBeCloseTo(2, 3);
		expect(xs[1]![1]).toBeCloseTo(4, 9);
	});

	it('keeps a shown flat fragment or narrow sliver and drops a hidden one; clips a line to its shown pieces', () => {
		const floor: StagePickSurface = {
			kind: 'flat',
			elevationMeters: 0,
			geometry: { kind: 'polygon', polygon: [[-3, -2], [3, -2], [3, 2], [-3, 2]] }
		};
		expect(flatDrawn(floor, DRAWN)).toBe(true);
		// Three pieces: both ends beyond the extent and the shown band between.
		expect(clipSurfaceToSlice(floor, DRAWN)).toHaveLength(3);

		// A thin triangle crossing the shown band −1…0 with all samples in hidden
		// regions, in either winding.
		for (const polygon of [
			[[-1, 10], [1, 10], [0, -1.1]],
			[[0, -1.1], [1, 10], [-1, 10]]
		] as [number, number][][]) {
			const sliver: StagePickSurface = {
				kind: 'flat',
				elevationMeters: 0,
				geometry: { kind: 'polygon', polygon }
			};
			expect(flatDrawn(sliver, DRAWN)).toBe(true);
			const pieces = clipSurfaceToSlice(sliver, DRAWN);
			expect(pieces).toHaveLength(1);
			const points = (pieces[0]! as { geometry: { polygon: readonly (readonly [number, number])[] } }).geometry.polygon;
			for (const [x, z] of points) {
				expect(z).toBeGreaterThanOrEqual(-1 - 1e-3);
				expect(z).toBeLessThanOrEqual(1e-3);
				expect(sliceHides(DRAWN, x, 0, z, 1e-3)).toBe(false);
			}
		}

		const near: StagePickSurface = {
			kind: 'flat',
			elevationMeters: 0,
			geometry: { kind: 'polygon', polygon: [[-1, 0.5], [1, 0.5], [1, 1.5], [-1, 1.5]] }
		};
		expect(flatDrawn(near, DRAWN)).toBe(false);
		expect(clipSurfaceToSlice(near, DRAWN)).toEqual([]);
		const line: StagePickSurface = {
			kind: 'flat',
			elevationMeters: 0,
			geometry: { kind: 'span', start: [0, -3], end: [0, 3] }
		};
		const shown = clipSurfaceToSlice(line, DRAWN);
		expect(shown).toHaveLength(1);
		expect(shown[0]).toMatchObject({ geometry: { kind: 'span' } });

		expect(clipSurfaceToSlice(face, CUT)).toEqual([{ ...face, topMeters: 1.2 }]);
		expect(clipSurfaceToSlice(face, null)).toEqual([face]);
	});
});

describe('the pick provider under a cut: nothing above is selectable', () => {
	const geometry = twoRoomGeometry();
	const plan = planOf(geometry);
	const planFor = (): PlanEvaluationResult => ({ kind: 'evaluated', plan });
	const view = viewOf();

	function cssOf(point: readonly [number, number, number]): [number, number] {
		const projected = projectWorld(point as [number, number, number], view, view.token);
		if (projected.kind !== 'projected' || projected.visibility === 'behind') {
			throw new Error('the probe did not project');
		}
		return [projected.css[0] - view.rect.left, projected.css[1] - view.rect.top];
	}

	function pick(
		css: readonly [number, number],
		slice: ResolvedSlice | null,
		cutaway: { readonly wallIds: ReadonlySet<string>; readonly stubTopY: number } | null = null
	): StageDomainPick | null {
		const context = {
			snapshot: { domain: { geometry, datumMeters: 0 } },
			evaluation: view,
			evaluationId: 'evaluation',
			pickScene: () => null
		} as unknown as StageAdapterContext;
		const query: StagePickQuery = {
			evaluationId: 'evaluation',
			css,
			purpose: 'select',
			tool: null
		} as StagePickQuery;
		return createPlanPickProvider(planFor, () => [], () => slice, () => cutaway)(query, context);
	}

	const wall = geometry.walls[0]!;
	const sample = wall.samples[Math.floor(wall.samples.length / 2)]!;
	const station: readonly [number, number] = [sample.point[0], sample.point[1]];

	it('selects the Wall above the cut when there is no Slice', () => {
		const hit = pick(cssOf([station[0], 2.6, station[1]]), null);
		expect(hit).not.toBeNull();
		expect(hit!.hit.sourceId).toBe(wall.wallId);
		expect(hit!.hit.worldPoint[1]).toBeGreaterThan(CUT.cutY);
	});

	it('returns no point above the cut once the Slice exists, while keeping the visible band and cap band', () => {
		const above = pick(cssOf([station[0], 2.6, station[1]]), CUT);
		// Either nothing is there, or what answered is inside the drawn band: a hit
		// that reports a height the creator cannot see is the defect this pins.
		if (above !== null) expect(above.hit.worldPoint[1]).toBeLessThanOrEqual(CUT.cutY + 1e-6);
		expect(above?.hit.sourceId).not.toBe(wall.wallId);

		const inside = pick(cssOf([station[0], 0.5, station[1]]), CUT);
		expect(inside).not.toBeNull();
		expect(inside!.hit.sourceId).toBe(wall.wallId);
		expect(inside!.hit.worldPoint[1]).toBeLessThanOrEqual(CUT.cutY + 1e-6);

		// On the cut plane the exposed top is a surface: the pick reports a point at
		// `cutY` there rather than nothing.
		const cap = pick(cssOf([station[0], CUT.cutY, station[1]]), CUT);
		expect(cap).not.toBeNull();
		expect(cap!.hit.worldPoint[1]).toBeCloseTo(CUT.cutY, 5);
	});

	describe('X2 cutaway: only the cut Wall loses its upper pick quad', () => {
		const cutaway = { wallIds: new Set([wall.wallId]), stubTopY: 1 };
		const other = geometry.walls[1]!;
		const otherSample = other.samples[Math.floor(other.samples.length / 2)]!;
		const otherStation: readonly [number, number] = [otherSample.point[0], otherSample.point[1]];

		it('still selects a whole Wall above the shared stub height', () => {
			const hit = pick(cssOf([otherStation[0], 2.6, otherStation[1]]), null, cutaway);
			expect(hit?.hit.sourceId).toBe(other.wallId);
			expect(hit!.hit.worldPoint[1]).toBeGreaterThan(1);
		});

		it('removes the cut Wall above its stub and keeps it below', () => {
			const above = pick(cssOf([station[0], 2.6, station[1]]), null, cutaway);
			expect(above?.hit.sourceId).not.toBe(wall.wallId);

			const below = pick(cssOf([station[0], 0.5, station[1]]), null, cutaway);
			expect(below?.hit.sourceId).toBe(wall.wallId);
			expect(below!.hit.worldPoint[1]).toBeLessThanOrEqual(1 + 1e-6);
		});
	});
});

describe('the pick provider under a drawn cut: only what is drawn answers', () => {
	const geometry = twoRoomGeometry();
	const plan = planOf(geometry);
	const planFor = (): PlanEvaluationResult => ({ kind: 'evaluated', plan });
	const view = viewOf();
	const wall = geometry.walls[0]!;
	const sample = wall.samples[Math.floor(wall.samples.length / 2)]!;
	const station: readonly [number, number] = [sample.point[0], sample.point[1]];
	const first = wall.samples[0]!.point;
	const last = wall.samples[wall.samples.length - 1]!.point;
	const length = Math.hypot(last[0] - first[0], last[1] - first[1]);
	const along: [number, number] = [(last[0] - first[0]) / length, (last[1] - first[1]) / length];
	const across: [number, number] = [-along[1], along[0]];
	// A segment across the Wall at its midpoint; the depth leaves a 0.5 m shown strip
	// of the Wall on one side and hides the rest of it inside the extent.
	const drawn = (() => {
		const value = resolveSlice(
			{
				kind: 'drawn',
				start: [station[0] - across[0] * 1.5, station[1] - across[1] * 1.5],
				end: [station[0] + across[0] * 1.5, station[1] + across[1] * 1.5],
				hidden: 'right',
				depthMeters: 0.5
			},
			{ sheetHeight: 0, datumMeters: 0 }
		);
		if (value.kind !== 'drawn') throw new Error('expected a drawn reading');
		return value;
	})();
	const shownSign = -Math.sign(drawn.hiddenNormal[0] * along[0] + drawn.hiddenNormal[2] * along[1]);
	const onWall = (offset: number, y: number): [number, number, number] => [
		station[0] + along[0] * offset * shownSign,
		y,
		station[1] + along[1] * offset * shownSign
	];

	function cssOf(point: readonly [number, number, number]): [number, number] {
		const projected = projectWorld(point as [number, number, number], view, view.token);
		if (projected.kind !== 'projected' || projected.visibility === 'behind') {
			throw new Error('the probe did not project');
		}
		return [projected.css[0] - view.rect.left, projected.css[1] - view.rect.top];
	}

	function pick(css: readonly [number, number], slice: ResolvedSlice | null): StageDomainPick | null {
		const context = {
			snapshot: { domain: { geometry, datumMeters: 0 } },
			evaluation: view,
			evaluationId: 'evaluation',
			pickScene: () => null
		} as unknown as StageAdapterContext;
		const query = { evaluationId: 'evaluation', css, purpose: 'select', tool: null } as StagePickQuery;
		return createPlanPickProvider(planFor, () => [], () => slice)(query, context);
	}

	it('selects the Wall on its shown strip and never through its clipped-away part', () => {
		// The probes are where the test says: one on the shown strip, one hidden.
		expect(sliceHides(drawn, ...onWall(0.25, 1.5))).toBe(false);
		expect(sliceHides(drawn, ...onWall(-1, 2))).toBe(true);
		expect(pick(cssOf(onWall(-1, 2)), null)?.hit.sourceId).toBe(wall.wallId);

		const hit = pick(cssOf(onWall(0.25, 1.5)), drawn);
		expect(hit?.hit.sourceId).toBe(wall.wallId);
		expect(sliceHides(drawn, ...(hit!.hit.worldPoint as [number, number, number]))).toBe(false);

		const hidden = pick(cssOf(onWall(-1, 2)), drawn);
		expect(hidden?.hit.sourceId).not.toBe(wall.wallId);
	});

	it('no direct (zero-distance) hit across the viewport lands on a hidden point', () => {
		let direct = 0;
		for (let x = 40; x < RECT.width; x += 40) {
			for (let y = 30; y < RECT.height; y += 30) {
				const hit = pick([x, y], drawn);
				if (hit === null || hit.cssDistance !== 0) continue;
				direct += 1;
				const [px, py, pz] = hit.hit.worldPoint as [number, number, number];
				expect(sliceHides(drawn, px, py, pz, 1e-3), `hit at css ${x},${y}`).toBe(false);
			}
		}
		expect(direct).toBeGreaterThan(20);
	});
});
