/**
 * The live Slice reading, the pure cut predicates and the drawn Face frame.
 *
 * These are one contract: the reading is session state, `resolveSlice` turns it
 * into the plane/band the renderer and pick paths consume, and the Face frame
 * squares the Camera to a drawn cut's own extent. No serialization, history or
 * source-text checks belong here; the behavior is enough.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
	createViewportCameraState,
	evaluateViewport,
	facePoseFromBounds,
	projectWorld,
	type ViewportRect
} from '@portfolio/camera-core/viewport';
import { sliceReading } from '$lib/authoring/stage/slice/slice-reading.svelte';
import { slicePressRefusal } from '$lib/authoring/stage/stage-input';
import {
	clampDrawnDepth,
	drawnFarSideDistance,
	drawnHiddenSide,
	hiddenPiecesOf,
	pieceContains,
	planOverridesOf,
	resolveSlice,
	sectionParametersOf,
	sliceDepthItems,
	sliceHides,
	snapDrawnAngle,
	type DrawnResolvedSlice,
	type SliceDrawnSide,
	type SliceReading,
	type SliceVec2
} from '$lib/authoring/stage/slice/slice-cut';
import { sliceFaceFrame, sliceVerticalRange } from '$lib/authoring/stage/slice/slice-face';
import { PLAN_DEFAULT_DEPTH_METERS } from '$lib/authoring/stage/plan-parameters';
import type { StageHorizonTick } from '$lib/authoring/stage/stage-height-sheet';

const LEVEL_TO_FLOOR: Extract<SliceReading, { kind: 'level' }> = {
	kind: 'level',
	depth: { kind: 'to-floor' }
};
const levelBelow = (meters: number): Extract<SliceReading, { kind: 'level' }> => ({
	kind: 'level',
	depth: { kind: 'below', meters }
});

function resolveLevel(
	reading: Extract<SliceReading, { kind: 'level' }>,
	input: { readonly sheetHeight: number; readonly datumMeters: number }
) {
	const resolved = resolveSlice(reading, input);
	if (resolved.kind !== 'level') throw new Error('expected a Level reading');
	return resolved;
}

function drawnOf(input: {
	readonly start: SliceVec2;
	readonly end: SliceVec2;
	readonly hidden?: SliceDrawnSide;
	readonly depthMeters?: number;
}): DrawnResolvedSlice {
	const resolved = resolveSlice(
		{
			kind: 'drawn',
			start: input.start,
			end: input.end,
			hidden: input.hidden ?? 'right',
			depthMeters: input.depthMeters ?? 2
		},
		{ sheetHeight: 0, datumMeters: 0.4 }
	);
	if (resolved.kind !== 'drawn') throw new Error('the fixture did not resolve as drawn');
	return resolved;
}

describe('sliceReading', () => {
	beforeEach(() => sliceReading.clear());

	it('starts off, replaces the live reading, and ignores a depth change with no reading', () => {
		expect(sliceReading.isActive()).toBe(false);
		sliceReading.setDepth({ kind: 'below', meters: 1 });
		expect(sliceReading.reading).toBeNull();

		sliceReading.level();
		expect(sliceReading.reading).toEqual({ kind: 'level', depth: { kind: 'to-floor' } });
		sliceReading.level({ kind: 'below', meters: 0.7 });
		expect(sliceReading.reading).toEqual({ kind: 'level', depth: { kind: 'below', meters: 0.7 } });
	});

	it('puts the reading back and clears it without a control', () => {
		sliceReading.level();
		sliceReading.setDepth({ kind: 'below', meters: 0.3 });
		expect(sliceReading.reading).toEqual({ kind: 'level', depth: { kind: 'below', meters: 0.3 } });
		sliceReading.putBack();
		expect(sliceReading.reading).toBeNull();
		sliceReading.level();
		sliceReading.clear();
		expect(sliceReading.reading).toBeNull();
	});

	describe('the Section flag', () => {
		const drawn = {
			start: [0, 0] as const,
			end: [4, 0] as const,
			hidden: 'right' as const,
			depthMeters: 4
		};

		it('turns on only for a drawn cut and survives a replaced drawn cut', () => {
			sliceReading.setSection(true);
			expect(sliceReading.section).toBe(false);
			sliceReading.drawn(drawn);
			sliceReading.setSection(true);
			expect(sliceReading.section).toBe(true);
			// A new drawn reading replaces the old one and keeps the Section (B.6).
			sliceReading.drawn({ ...drawn, end: [5, 0] });
			expect(sliceReading.section).toBe(true);
			sliceReading.set({ kind: 'drawn', ...drawn, end: [6, 0] });
			expect(sliceReading.section).toBe(true);
		});

		it('ends with the reading, and a Level reading has none', () => {
			sliceReading.drawn(drawn);
			sliceReading.setSection(true);
			sliceReading.level();
			expect(sliceReading.reading?.kind).toBe('level');
			expect(sliceReading.section).toBe(false);
			sliceReading.drawn(drawn);
			sliceReading.setSection(true);
			sliceReading.putBack();
			expect(sliceReading.section).toBe(false);
			sliceReading.drawn(drawn);
			sliceReading.setSection(true);
			sliceReading.clear();
			expect(sliceReading.section).toBe(false);
		});

		it('survives Flip, depth and segment edits on the same cut', () => {
			sliceReading.drawn(drawn);
			sliceReading.setSection(true);
			sliceReading.flipDrawn();
			sliceReading.setDrawnDepth(2);
			sliceReading.setDrawnSegment({ start: [0, 0], end: [3, 0] });
			expect(sliceReading.section).toBe(true);
		});
	});
});

describe('the armed Slice tool refuses a Stage press; a live cut does not', () => {
	it('refuses only while the Slice tool is armed, never for a reading under Select or after Put back', () => {
		expect(slicePressRefusal(true)).not.toBeNull();
		expect(slicePressRefusal(false)).toBeNull();
	});
});

describe('resolveSlice', () => {
	it('puts the plane at the Sheet height above the datum', () => {
		expect(resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0 })).toEqual({
			kind: 'level',
			cutY: 1.2,
			lowerY: null
		});
		const offset = resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0.6 });
		expect(offset.cutY).toBeCloseTo(1.8, 12);
		expect(offset.lowerY).toBeNull();
	});

	it('turns a finite depth into a lower bound that travels with the cut', () => {
		expect(resolveLevel(levelBelow(0.7), { sheetHeight: 1.2, datumMeters: 0 })).toEqual({
			kind: 'level',
			cutY: 1.2,
			lowerY: 0.5
		});
	});

	it('normalises a lower bound at or under the datum, and a non-distance, to none', () => {
		expect(resolveLevel(levelBelow(1.2), { sheetHeight: 1.2, datumMeters: 0 }).lowerY).toBeNull();
		expect(resolveLevel(levelBelow(9), { sheetHeight: 1.2, datumMeters: 0 }).lowerY).toBeNull();
		expect(
			resolveLevel(levelBelow(Number.POSITIVE_INFINITY), { sheetHeight: 1, datumMeters: 0 }).lowerY
		).toBeNull();
		expect(resolveLevel(levelBelow(0), { sheetHeight: 1, datumMeters: 0 }).lowerY).toBeNull();
		expect(resolveLevel(levelBelow(-2), { sheetHeight: 1, datumMeters: 0 }).lowerY).toBeNull();
	});

	it('reduces hidden pieces to the band and keeps the band inclusive', () => {
		const resolved = { kind: 'level' as const, cutY: 1.2, lowerY: 0.5 };
		expect(hiddenPiecesOf(resolved).map((piece) => piece.kind)).toEqual(['above', 'below']);
		expect(hiddenPiecesOf({ kind: 'level', cutY: 1.2, lowerY: null }).map((piece) => piece.kind)).toEqual([
			'above'
		]);
		expect(sliceHides(resolved, 0, 1.21, 0)).toBe(true);
		expect(sliceHides(resolved, 0, 1.2, 0)).toBe(false);
		expect(sliceHides(resolved, 0, 1.0, 0)).toBe(false);
		expect(sliceHides(resolved, 0, 0.5, 0)).toBe(false);
		expect(sliceHides(resolved, 0, 0.49, 0)).toBe(true);
		// A tolerance above the offset reads the boundary as shown.
		expect(sliceHides(resolved, 0, 1.21, 0, 0.05)).toBe(false);
		expect(pieceContains({ kind: 'above', cutY: 1.2 }, 1.2)).toBe(false);
	});

	it('hides everything above a To-the-floor cut and nothing below it', () => {
		const floor = resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0 });
		expect(sliceHides(floor, 0, 5, 0)).toBe(true);
		expect(sliceHides(floor, 0, 0, 0)).toBe(false);
		expect(sliceHides(floor, 0, -3, 0)).toBe(false);
	});

	it('narrows Plan to the drawn band, keeping its own depth for To the floor', () => {
		expect(planOverridesOf({ kind: 'level', cutY: 1.2, lowerY: null })).toEqual({
			depthMeters: PLAN_DEFAULT_DEPTH_METERS
		});
		expect(planOverridesOf({ kind: 'level', cutY: 1.2, lowerY: 0.5 })).toEqual({
			depthMeters: 0.7
		});
	});

	it('offers To the floor and only ticks strictly below the cut, checking the live depth', () => {
		const tick = (heightMeters: number, label: string): StageHorizonTick => ({
			kind: 'surface',
			heightMeters,
			worldElevationMeters: heightMeters,
			label,
			levelId: 'floor',
			owners: [{ levelId: 'floor', name: 'Floor', heightMeters }]
		});
		const ticks = [tick(0, 'Floor'), tick(0.9, 'Sill'), tick(1.2, 'Head'), tick(2.1, 'Lintel')];
		const items = sliceDepthItems({ reading: LEVEL_TO_FLOOR, sheetHeightMeters: 1.2, ticks });
		expect(items.map((item) => item.label)).toEqual(['To the floor', 'Sill']);
		expect(items[0]!.checked).toBe(true);
		expect(items[1]!.kind === 'below' && items[1]!.meters).toBeCloseTo(0.3, 9);
		expect(items.every((item) => item.label.length > 0)).toBe(true);

		const live = sliceDepthItems({ reading: levelBelow(0.3), sheetHeightMeters: 1.2, ticks });
		expect(live[0]!.checked).toBe(false);
		expect(live.find((item) => item.kind === 'below')!.checked).toBe(true);
	});
});

describe('sectionParametersOf — the live drawn Slice as layout.section@1', () => {
	it('keeps the datum, half length, depth and plan line', () => {
		const resolved = resolveSlice(
			{ kind: 'drawn', start: [0, 0], end: [4, 0], hidden: 'left', depthMeters: 6 },
			{ sheetHeight: 0, datumMeters: 2.5 }
		);
		if (resolved.kind !== 'drawn') throw new Error('expected a drawn reading');
		const parameters = sectionParametersOf(resolved);
		expect(parameters).not.toBeNull();
		expect(parameters!.origin).toEqual([2, 0]);
		expect(parameters!.datumMeters).toBeCloseTo(2.5, 12);
		expect(parameters!.halfLength).toBeCloseTo(2, 12);
		expect(parameters!.depthMeters).toBeCloseTo(6, 12);
		expect(parameters!.normal[0]).toBeCloseTo(resolved.hiddenNormal[0], 12);
		expect(parameters!.normal[1]).toBeCloseTo(resolved.hiddenNormal[2], 12);
		// along = (n_z, -n_x): the faced view's plan screen-right.
		expect(parameters!.along[0]).toBeCloseTo(resolved.hiddenNormal[2], 12);
		expect(parameters!.along[1]).toBeCloseTo(-resolved.hiddenNormal[0], 12);
	});

	it('Flip reverses along and the normal; a Level reading has no Section parameters', () => {
		const reading = { kind: 'drawn' as const, start: [0, 0] as const, end: [4, 0] as const, depthMeters: 6 };
		const left = resolveSlice({ ...reading, hidden: 'left' }, { sheetHeight: 0, datumMeters: 0 });
		const right = resolveSlice({ ...reading, hidden: 'right' }, { sheetHeight: 0, datumMeters: 0 });
		if (left.kind !== 'drawn' || right.kind !== 'drawn') throw new Error('expected drawn');
		const a = sectionParametersOf(left)!;
		const b = sectionParametersOf(right)!;
		expect(a.origin).toEqual(b.origin);
		expect(a.along[0]).toBeCloseTo(-b.along[0], 12);
		expect(a.along[1]).toBeCloseTo(-b.along[1], 12);
		expect(a.normal[0]).toBeCloseTo(-b.normal[0], 12);
		expect(a.normal[1]).toBeCloseTo(-b.normal[1], 12);
		expect(sectionParametersOf(resolveLevel(LEVEL_TO_FLOOR, { sheetHeight: 1.2, datumMeters: 0 }))).toBeNull();
	});
});

describe('N16/F35 — Section along is Camera screen-right', () => {
	const RECT: ViewportRect = { left: 0, top: 0, width: 900, height: 600, devicePixelRatio: 1 };
	const BOUNDS: { min: [number, number, number]; max: [number, number, number] } = {
		min: [-2, 0, -2],
		max: [2, 3, 2]
	};

	it('projects +u right and +v up at eight headings on both sides', () => {
		for (let heading = 0; heading < 8; heading += 1) {
			const angle = (heading * Math.PI) / 4;
			const dx = Math.cos(angle);
			const dz = Math.sin(angle);
			for (const hidden of ['left', 'right'] as const) {
				const resolved = resolveSlice(
					{
						kind: 'drawn',
						start: [-5 * dx, -5 * dz],
						end: [5 * dx, 5 * dz],
						hidden,
						depthMeters: 4
					},
					{ sheetHeight: 0, datumMeters: 1 }
				);
				if (resolved.kind !== 'drawn') throw new Error('expected drawn');
				const parameters = sectionParametersOf(resolved)!;
				const pose = facePoseFromBounds({
					bounds: BOUNDS,
					look: [-resolved.hiddenNormal[0], -resolved.hiddenNormal[1], -resolved.hiddenNormal[2]],
					rect: RECT
				});
				if (pose === null) throw new Error('camera-core refused the faced pose');
				const state = createViewportCameraState({
					outputId: 'section-n16',
					sessionEpoch: 'session-n16',
					sourceRevision: 'content-n16',
					reading: '3d',
					pose,
					sceneRadiusMeters: 4
				});
				const evaluated = evaluateViewport(state, RECT, 0, 1);
				if (evaluated.kind !== 'evaluated') throw new Error(evaluated.reason);
				const projection = evaluated.evaluation;
				const project = (point: readonly [number, number, number]) => {
					const result = projectWorld(point, projection, projection.token);
					if (result.kind !== 'projected') throw new Error(result.message);
					return result.css;
				};
				const origin: [number, number, number] = [
					parameters.origin[0],
					parameters.datumMeters,
					parameters.origin[1]
				];
				const along: [number, number, number] = [
					origin[0] + parameters.along[0],
					origin[1],
					origin[2] + parameters.along[1]
				];
				const up: [number, number, number] = [origin[0], origin[1] + 1, origin[2]];
				const o = project(origin);
				const u = project(along);
				const v = project(up);
				expect(u[0], `heading ${heading}, ${hidden}`).toBeGreaterThan(o[0]);
				expect(v[1], `heading ${heading}, ${hidden}`).toBeLessThan(o[1]);
			}
		}
	});
});

describe('drawn arm arithmetic and predicate', () => {
	it('resolves the finite segment around its midpoint and hides nothing at zero extent', () => {
		const cut = drawnOf({ start: [0, 0], end: [2, 0], depthMeters: 2 });
		expect(cut.origin).toEqual([1, 0.4, 0]);
		expect(cut.along).toEqual([1, 0, 0]);
		expect(cut.hiddenNormal).toEqual([0, 0, 1]);
		expect(cut.halfLength).toBe(1);
		expect(cut.depthMeters).toBe(2);
		expect(cut.start).toEqual([0, 0.4, 0]);
		expect(cut.end).toEqual([2, 0.4, 0]);

		const degenerate = resolveSlice(
			{ kind: 'drawn', start: [0, 0], end: [0.01, 0], hidden: 'right', depthMeters: 0 },
			{ sheetHeight: 0, datumMeters: 0 }
		);
		if (degenerate.kind !== 'drawn') throw new Error('expected a drawn reading');
		expect(degenerate.halfLength).toBe(0);
		expect(degenerate.depthMeters).toBe(0.1);
		expect(sliceHides(degenerate, 0, 1, 0.5)).toBe(false);
		expect(hiddenPiecesOf(degenerate)).toEqual([]);
	});

	it('hides the near side inside the segment and only beyond the depth behind it; Flip removes the other side', () => {
		const cut = drawnOf({ start: [0, 0], end: [2, 0], depthMeters: 1 });
		expect(sliceHides(cut, 1, 1, 0.5)).toBe(true);
		expect(sliceHides(cut, 1, 1, 0)).toBe(false);
		expect(sliceHides(cut, 1, 1, -0.5)).toBe(false);
		expect(sliceHides(cut, 1, 1, -1)).toBe(false);
		expect(sliceHides(cut, 1, 1, -1.5)).toBe(true);
		expect(sliceHides(cut, 1, -100, 0.5)).toBe(true);
		expect(sliceHides(cut, 2.1, 1, 0.5)).toBe(false);
		expect(sliceHides(cut, -0.1, 1, 0.5)).toBe(false);
		expect(sliceHides(cut, 1, 1, -2)).toBe(true);

		const flipped = drawnOf({ start: [0, 0], end: [2, 0], hidden: 'left', depthMeters: 1 });
		expect(flipped.hiddenNormal).toEqual([0, 0, -1]);
		expect(sliceHides(flipped, 1, 1, -0.5)).toBe(true);
		expect(sliceHides(flipped, 1, 1, 0.5)).toBe(false);
	});

	it('measures the far side, clamps depth, chooses the hidden side and snaps the angle', () => {
		const cut = drawnOf({ start: [0, 0], end: [2, 0], depthMeters: 1 });
		expect(drawnFarSideDistance(cut, { min: [-1, 0, -2], max: [3, 1, 2] })).toBeCloseTo(2, 9);
		expect(clampDrawnDepth(0, 3)).toBe(0.1);
		expect(clampDrawnDepth(-4, 3)).toBe(0.1);
		expect(clampDrawnDepth(8, 3)).toBe(3);
		expect(clampDrawnDepth(Number.NaN, 3)).toBe(0.1);
		expect(
			drawnHiddenSide({ start: [0, 0], end: [1, 0], eye: [0, 2, 5], datumMeters: 0, reading: 'plan' })
		).toBe('right');
		expect(
			drawnHiddenSide({ start: [0, 0], end: [1, 0], eye: [0, 2, 5], datumMeters: 0, reading: '3d' })
		).toBe('right');
		expect(
			drawnHiddenSide({ start: [0, 0], end: [1, 0], eye: [0, 2, -5], datumMeters: 0, reading: '3d' })
		).toBe('left');
		const length = Math.hypot(2, 0.02);
		const axis = snapDrawnAngle([0, 0], [2, 0.02]);
		expect(axis[0]).toBeCloseTo(length, 9);
		expect(axis[1]).toBe(0);
		const diagonal = snapDrawnAngle([0, 0], [2, 2.05]);
		expect(diagonal[0]).toBeCloseTo(Math.hypot(2, 2.05) / Math.SQRT2, 9);
		expect(diagonal[1]).toBeCloseTo(Math.hypot(2, 2.05) / Math.SQRT2, 9);
	});
});

describe('SL3a — the drawn Slice Face frame', () => {
	const RECT: ViewportRect = { left: 0, top: 0, width: 900, height: 600, devicePixelRatio: 1 };
	const DATUM = 0.4;

	function cameraRight(look: readonly [number, number, number]): readonly [number, number, number] {
		const backward = [-look[0], -look[1], -look[2]] as const;
		const cross: [number, number, number] = [backward[2], 0, -backward[0]];
		const length = Math.hypot(cross[0], cross[2]);
		return [cross[0] / length, 0, cross[2] / length];
	}

	function rightExtentOf(frame: {
		readonly bounds: {
			readonly min: readonly [number, number, number];
			readonly max: readonly [number, number, number];
		};
		readonly look: readonly [number, number, number];
	}): number {
		const centre: [number, number, number] = [
			(frame.bounds.min[0] + frame.bounds.max[0]) / 2,
			(frame.bounds.min[1] + frame.bounds.max[1]) / 2,
			(frame.bounds.min[2] + frame.bounds.max[2]) / 2
		];
		const right = cameraRight(frame.look);
		let extent = 0;
		for (const x of [frame.bounds.min[0], frame.bounds.max[0]]) {
			for (const y of [frame.bounds.min[1], frame.bounds.max[1]]) {
				for (const z of [frame.bounds.min[2], frame.bounds.max[2]]) {
					extent = Math.max(
						extent,
						Math.abs((x - centre[0]) * right[0] + (y - centre[1]) * right[1] + (z - centre[2]) * right[2])
					);
				}
			}
		}
		return extent;
	}

	it('looks into the slab from the removed side, horizontally', () => {
		const resolved = drawnOf({ start: [-2, 0], end: [2, 0], hidden: 'right' });
		const frame = sliceFaceFrame(resolved, null)!;
		expect(frame.look).toEqual([
			-resolved.hiddenNormal[0] === 0 ? 0 : -resolved.hiddenNormal[0],
			0,
			-resolved.hiddenNormal[2] === 0 ? 0 : -resolved.hiddenNormal[2]
		]);
		expect(frame.look[1]).toBe(0);
		expect(Math.hypot(frame.look[0], frame.look[2])).toBeCloseTo(1, 12);
		expect(frame.look[2]).toBeCloseTo(-1, 12);

		const flipped = sliceFaceFrame(drawnOf({ start: [-2, 0], end: [2, 0], hidden: 'left' }), null)!;
		expect(flipped.look[0]).toBeCloseTo(-frame.look[0], 12);
		expect(flipped.look[2]).toBeCloseTo(-frame.look[2], 12);
	});

	it('frames the AABB at representative headings with the half-length on the Camera right axis', () => {
		const cases: { readonly start: SliceVec2; readonly end: SliceVec2 }[] = [
			{ start: [-2, 0], end: [2, 0] },
			{ start: [0, -2], end: [0, 2] },
			{ start: [0, 0], end: [4 * Math.cos(Math.PI / 6), 4 * Math.sin(Math.PI / 6)] }
		];
		for (const entry of cases) {
			const resolved = drawnOf(entry);
			const frame = sliceFaceFrame(resolved, { min: 0, max: 3 })!;
			expect(frame.bounds.min[0]).toBeCloseTo(Math.min(entry.start[0], entry.end[0]), 12);
			expect(frame.bounds.max[0]).toBeCloseTo(Math.max(entry.start[0], entry.end[0]), 12);
			expect(frame.bounds.min[2]).toBeCloseTo(Math.min(entry.start[1], entry.end[1]), 12);
			expect(frame.bounds.max[2]).toBeCloseTo(Math.max(entry.start[1], entry.end[1]), 12);
			expect(frame.bounds.min[1]).toBe(0);
			expect(frame.bounds.max[1]).toBe(3);
			expect(rightExtentOf(frame)).toBeCloseTo(resolved.halfLength, 9);
		}
	});

	it('keeps a cardinal cut’s zero-thickness AABB, which the Camera accepts', () => {
		const resolved = drawnOf({ start: [-2, 0], end: [2, 0] });
		const frame = sliceFaceFrame(resolved, { min: 0, max: 3 })!;
		expect(frame.bounds.max[2] - frame.bounds.min[2]).toBe(0);
		expect(facePoseFromBounds({ bounds: frame.bounds, look: frame.look, rect: RECT })).not.toBeNull();
	});

	it('falls back to the cut’s own length when the World has no bounds, and widens the compiled range to include the datum', () => {
		const resolved = drawnOf({ start: [-2, 0], end: [2, 0] });
		expect(sliceVerticalRange(null, DATUM)).toBeNull();
		const frame = sliceFaceFrame(resolved, sliceVerticalRange(null, DATUM))!;
		expect(frame.bounds.min[1]).toBe(DATUM);
		expect(frame.bounds.max[1]).toBeCloseTo(DATUM + 2 * resolved.halfLength, 12);
		expect(frame.bounds.max[1]).toBeGreaterThan(frame.bounds.min[1]);
		expect(facePoseFromBounds({ bounds: frame.bounds, look: frame.look, rect: RECT })).not.toBeNull();

		const geometry = {
			bounds: { min: [0, 1.2, 0] as [number, number, number], max: [4, 3.4, 4] as [number, number, number] }
		};
		expect(sliceVerticalRange(geometry, DATUM)).toEqual({ min: DATUM, max: 3.4 });
		const aboveDatum = {
			bounds: { min: [0, 0, 0] as [number, number, number], max: [4, 1.1, 4] as [number, number, number] }
		};
		expect(sliceVerticalRange(aboveDatum, 0.4)).toEqual({ min: 0, max: 1.1 });
		const flat = {
			bounds: { min: [0, 2, 0] as [number, number, number], max: [4, 2, 4] as [number, number, number] }
		};
		expect(sliceVerticalRange(flat, 2)).toBeNull();
	});

	it('refuses a cut with no extent: zero, negative and non-finite half-lengths', () => {
		const undersized = drawnOf({ start: [-0.02, 0], end: [0.02, 0] });
		expect(undersized.halfLength).toBe(0);
		expect(sliceFaceFrame(undersized, null)).toBeNull();
		expect(sliceFaceFrame(undersized, { min: 0, max: 3 })).toBeNull();

		const valid = drawnOf({ start: [-2, 0], end: [2, 0] });
		for (const halfLength of [-2, Number.NaN, Number.POSITIVE_INFINITY]) {
			const invalid = { ...valid, halfLength };
			expect(sliceFaceFrame(invalid, null)).toBeNull();
			expect(sliceFaceFrame(invalid, { min: 0, max: 3 })).toBeNull();
		}
	});
});
