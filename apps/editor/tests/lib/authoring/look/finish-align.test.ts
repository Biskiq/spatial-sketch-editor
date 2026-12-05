import { describe, expect, it, vi } from 'vitest';
import {
	alignArrowDirection,
	alignArrowTurn,
	alignOccluders,
	createFinishAlign
} from '$lib/authoring/look/finish-align.svelte';
import { wallSideFaceFrame } from '$lib/layout/wall-face';
import { wallFace } from '$lib/authoring/layout/wall-face-store';
import type { MetricAlignment } from '@portfolio/project-model/materials';
import type { CompiledPhysicalWall } from '@portfolio/layout-core/geometry';

const emptyRecipes = new Map();
const source = { base: { catalogue: 'wood-oak-veneer' as const } };
const common = {
	place: 'Surface',
	layout: { walls: [] } as never,
	source: source as never,
	recipes: emptyRecipes as never
};

function straightWall(id: string, floorY = 0): CompiledPhysicalWall {
	return {
		wallId: id,
		floorId: 'f1',
		length: 4,
		height: 3,
		thickness: 0.2,
		bounds3: { min: [0, floorY, -0.1], max: [4, floorY + 3, 0.1] },
		samples: [
			{ distance: 0, point: [0, 0], tangent: [1, 0], normal: [0, 1] },
			{ distance: 2, point: [2, 0], tangent: [1, 0], normal: [0, 1] },
			{ distance: 4, point: [4, 0], tangent: [1, 0], normal: [0, 1] }
		]
	} as unknown as CompiledPhysicalWall;
}

/** A centreline whose exposed side points do not share one planar run. */
function brokenWall(id: string): CompiledPhysicalWall {
	const wall = straightWall(id) as unknown as {
		samples: { distance: number; point: number[]; tangent: number[]; normal: number[] }[];
	};
	wall.samples = [
		{ distance: 0, point: [0, 0], tangent: [1, 0], normal: [0, 1] },
		{ distance: 2, point: [2, 0.6], tangent: [0.8, 0.6], normal: [-0.6, 0.8] },
		{ distance: 4, point: [4, 0], tangent: [1, 0], normal: [0, 1] }
	];
	return wall as unknown as CompiledPhysicalWall;
}

function floorGeometry(floorY = 0) {
	return {
		walls: [],
		floors: [{ floorId: 'f1', elevation: floorY }],
		rooms: [{ roomId: 'r1', floorElevation: floorY, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]] }]
	} as never;
}

function wallGeometry(wall: CompiledPhysicalWall, floorY = 0) {
	return { walls: [wall], floors: [{ floorId: 'f1', elevation: floorY }], rooms: [] } as never;
}

function withCamera(face = vi.fn(() => true), frameFloor = vi.fn(() => true)) {
	const entryState = { reading: '3d', pose: { target: [0, 0, 0] } } as never;
	const putBack = vi.fn(() => true);
	wallFace.setCameraPort({ standpoint: () => entryState, face, frameFloor, putBack });
	return { entryState, face, frameFloor, putBack };
}

describe('Align math and session (T2 P4)', () => {
	it('maps arrows to screen directions and ±15° turns', () => {
		expect(alignArrowDirection('ArrowRight')).toEqual([1, 0]);
		expect(alignArrowDirection('ArrowUp')).toEqual([0, -1]);
		expect(alignArrowDirection('KeyA')).toBeNull();
		expect(alignArrowTurn('ArrowLeft')).toBe(1);
		expect(alignArrowTurn('ArrowDown')).toBe(-1);
	});

	it('refuses a Finish that maps an enabled role with its own UV mapping', () => {
		const align = createFinishAlign();
		const uvSource = {
			base: { catalogue: 'wood-oak-veneer' as const },
			overrides: {
				maps: {
					color: {
						image: 'img-1',
						mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] }
					}
				}
			}
		} as never;
		const res = align.enter({
			...common,
			target: { kind: 'surface', surface: { kind: 'room-floor', roomId: 'r1' } },
			geometry: floorGeometry(),
			source: uvSource,
			recipes: emptyRecipes as never
		});
		expect(res.ok).toBe(false);
		expect(align.refusal).toContain('UV mapping');
		wallFace.setCameraPort(null);
	});

	it('refuses a Region top rather than approximating its chart', () => {
		const align = createFinishAlign();
		const res = align.enter({
			...common,
			target: {
				kind: 'surface',
				surface: { kind: 'region-face', regionId: 'rg1', face: 'top' }
			} as never,
			geometry: floorGeometry()
		});
		expect(res.ok).toBe(false);
		expect(align.refusal).toContain('Region top');
	});

	it('refuses a wall side whose exposed stations do not share one planar run', () => {
		const { face } = withCamera();
		const align = createFinishAlign();
		const curved = align.enter({
			...common,
			target: { kind: 'surface', surface: { kind: 'wall-side', wallId: 'w-broken', side: 'left' } },
			geometry: wallGeometry(brokenWall('w-broken'))
		});
		expect(curved.ok).toBe(false);
		expect(align.refusal).toContain('flat run');
		expect(face).not.toHaveBeenCalled();
		wallFace.setCameraPort(null);
	});

	it('measures a raised Wall side from its Floor datum, not the world origin', () => {
		const { face } = withCamera();
		const align = createFinishAlign();
		const res = align.enter({
			...common,
			target: { kind: 'surface', surface: { kind: 'wall-side', wallId: 'w1', side: 'right' } },
			geometry: wallGeometry(straightWall('w1', 2.4), 2.4)
		});
		expect(res.ok).toBe(true);
		const [frame, fit] = face.mock.calls[0] as unknown as [
			{ look: number[] },
			{ center: number[]; surfaceMeters: number[] }
		];
		expect(frame.look[2]).toBeCloseTo(1, 9);
		expect(fit.center[0]).toBeCloseTo(2, 9);
		expect(fit.center[1]).toBeCloseTo(3.9, 9);
		expect(fit.center[2]).toBeCloseTo(-0.1, 9);
		expect(fit.surfaceMeters[0]).toBeCloseTo(4, 9);
		expect(fit.surfaceMeters[1]).toBeCloseTo(3, 9);
		expect(align.active?.base.tileMeters).toBeDefined();
		expect(align.active?.corners[0]).toEqual([0, 2.4, -0.1]);
		expect(align.active?.occluders).toEqual([]);
		wallFace.setCameraPort(null);
		wallFace.clear();
	});

	it('carries the accepted local alignment into the session', () => {
		withCamera();
		const alignment: MetricAlignment = { scale: 2, angle: 0.4, offsetMeters: [1.2, -0.3] };
		const align = createFinishAlign();
		const res = align.enter({
			...common,
			target: { kind: 'surface', surface: { kind: 'room-floor', roomId: 'r1' } },
			geometry: floorGeometry(),
			alignment
		});
		expect(res.ok).toBe(true);
		expect(align.active?.alignment).toEqual(alignment);
		wallFace.setCameraPort(null);
	});

	it('adopts an accepted commit into the open session so the overlay reads it back', () => {
		withCamera();
		const align = createFinishAlign();
		const target = { kind: 'surface' as const, surface: { kind: 'room-floor' as const, roomId: 'r1' } };
		const res = align.enter({
			...common,
			target,
			geometry: floorGeometry()
		});
		expect(res.ok).toBe(true);
		const alignment: MetricAlignment = { scale: 1, angle: 0, offsetMeters: [0.01, 0] };
		expect(align.acceptAlignment(target, alignment)).toBe(true);
		expect(align.active?.alignment).toEqual(alignment);
		// A structurally identical target still addresses the open session.
		expect(
			align.acceptAlignment(
				{ kind: 'surface', surface: { kind: 'room-floor', roomId: 'r1' } },
				alignment,
			),
		).toBe(true);
		// A different target (or a closed session) never receives another's commit.
		expect(
			align.acceptAlignment(
				{ kind: 'surface', surface: { kind: 'room-floor', roomId: 'r2' } },
				alignment,
			),
		).toBe(false);
		wallFace.setCameraPort(null);
	});

	it('faces the floor through the geometry-owned chart and restores the standpoint on Put back', () => {
		const { entryState, frameFloor, putBack } = withCamera();
		putBack.mockReturnValueOnce(false).mockReturnValue(true);
		const align = createFinishAlign();
		const floor = align.enter({
			...common,
			target: { kind: 'surface', surface: { kind: 'room-floor', roomId: 'r1' } },
			geometry: floorGeometry()
		});
		expect(floor.ok).toBe(true);
		expect(frameFloor).toHaveBeenCalledTimes(1);
		expect(frameFloor.mock.calls[0]).toHaveLength(2);
		expect(align.active?.surface).toBe('floor');
		// The floor chart is the renderer's (u = x, v = −z) over the polygon bounds.
		expect(align.active?.chart).toMatchObject({ uMin: 0, uMax: 5, vMin: -4, vMax: -0 });
		expect((frameFloor.mock.calls[0] as unknown[])[1]).toMatchObject({
			center: [2.5, 0, 2],
			surfaceMeters: [5, 4]
		});
		// A resized Stage re-frames without a new standpoint.
		expect(align.reframe()).toBe(true);
		expect(frameFloor).toHaveBeenCalledTimes(2);
		expect(wallFace.reading()?.entry).toBe(entryState);

		expect(align.putBack(false)).toBe(false);
		expect(align.active?.surface).toBe('floor');
		expect(align.refusal).toContain('Camera could not return');
		expect(wallFace.reading()?.entry).toBe(entryState);
		expect(align.putBack(false)).toBe(true);
		expect(putBack).toHaveBeenCalledWith(entryState);
		expect(align.active).toBeNull();
		expect(align.refusal).toBeNull();
		wallFace.setCameraPort(null);
	});
});

describe('Align wall entry', () => {
	it('faces the Card target side and charts that side with a region fit', () => {
		const face = vi.fn(() => true);
		wallFace.setCameraPort({ standpoint: () => ({ reading: '3d' }) as never, face, putBack: vi.fn(() => true) });
		const align = createFinishAlign();
		const res = align.enter({
			...common,
			target: { kind: 'surface', surface: { kind: 'wall-side', wallId: 'w1', side: 'right' } },
			geometry: wallGeometry(straightWall('w1')),
			layout: { walls: [{ id: 'w1', centerline: { kind: 'line' } }] } as never
		});
		expect(res.ok).toBe(true);
		const [frame, fit] = face.mock.calls[0] as unknown as [
			{ look: number[] },
			{ center: number[]; surfaceMeters: number[] }
		];
		// Right side = −normal (normal = (−t_z, t_x) = (0, 1)): the eye looks toward +z.
		expect(frame.look[2]).toBeCloseTo(1, 9);
		expect(fit.center).toEqual([2, 1.5, -0.1]);
		expect(fit.surfaceMeters[0]).toBeCloseTo(4, 9);
		expect(fit.surfaceMeters[1]).toBeCloseTo(3, 9);
		expect(align.active?.corners[0]).toEqual([0, 0, -0.1]);
		expect(align.active?.occluders).toEqual([]);
		wallFace.setCameraPort(null);
		wallFace.clear();
	});
});

describe('Align occluders', () => {
	it('cuts every other Wall in front of the faced plane, never the faced one or those behind', () => {
		const box = (id: string, min: number[], max: number[]) => ({ wallId: id, bounds3: { min, max } });
		const active = {
			surface: 'wall' as const,
			target: { kind: 'surface' as const, surface: { kind: 'wall-side' as const, wallId: 'far', side: 'right' as const } },
			// Inside face of the far wall at z = 0.1, eye toward +z.
			corners: [[0, 0, 0.1], [4, 0, 0.1], [4, 3, 0.1], [0, 3, 0.1]] as const,
			toward: [0, 0, 1] as const
		};
		const walls = [
			box('far', [0, 0, -0.1], [4, 3, 0.1]),
			box('near', [0, 0, 3.9], [4, 3, 4.1]),
			box('side', [-0.1, 0, -0.1], [0.1, 3, 4.1]),
			box('behind', [0, 0, -3], [4, 3, -2.8])
		];
		expect(alignOccluders(active, walls)).toEqual(['near', 'side']);
		expect(alignOccluders({ ...active, surface: 'floor' }, walls)).toEqual([]);
	});
});
