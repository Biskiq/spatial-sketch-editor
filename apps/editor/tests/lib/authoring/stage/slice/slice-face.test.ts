/**
 * SL3a — the Face frame of the drawn cut.
 *
 * These pin what the Camera cannot check for itself: the frame is the cut's own
 * extent facing into the slab, at any heading, on either removed side, with or
 * without a compiled World around it. The screen-right proof is taken through
 * Camera's own `facePoseFromBounds` basis, not a re-derived one.
 */
import { describe, expect, it } from 'vitest';
import { facePoseFromBounds, type ViewportRect } from '@portfolio/camera-core/viewport';

import {
	resolveSlice,
	type DrawnResolvedSlice,
	type SliceDrawnSide,
	type SliceVec2
} from '$lib/authoring/stage/slice/slice-cut';
import {
	SLICE_FACE_KEY,
	sliceFaceFrame,
	sliceVerticalRange
} from '$lib/authoring/stage/slice/slice-face';

const RECT: ViewportRect = { left: 0, top: 0, width: 900, height: 600, devicePixelRatio: 1 };
const DATUM = 0.4;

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
		{ sheetHeight: 0, datumMeters: DATUM }
	);
	if (resolved.kind !== 'drawn') throw new Error('the fixture did not resolve as drawn');
	return resolved;
}

/** Camera's own faced basis: `right = up × backward`, with `backward = −look`. */
function cameraRight(look: readonly [number, number, number]): readonly [number, number, number] {
	const backward = [-look[0], -look[1], -look[2]] as const;
	const cross: [number, number, number] = [
		backward[2],
		0,
		-backward[0]
	];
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

describe('SL3a — the drawn Slice Face frame', () => {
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

	it('frames the AABB of the segment at east, west, north, south and 30°', () => {
		const cases: { readonly start: SliceVec2; readonly end: SliceVec2 }[] = [
			{ start: [-2, 0], end: [2, 0] },
			{ start: [2, 0], end: [-2, 0] },
			{ start: [0, -2], end: [0, 2] },
			{ start: [0, 2], end: [0, -2] },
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
			// Camera's derived right axis measures exactly the cut's half length.
			expect(rightExtentOf(frame)).toBeCloseTo(resolved.halfLength, 9);
		}
	});

	it('keeps a cardinal cut’s zero-thickness AABB, which the Camera accepts', () => {
		const resolved = drawnOf({ start: [-2, 0], end: [2, 0] });
		const frame = sliceFaceFrame(resolved, { min: 0, max: 3 })!;
		expect(frame.bounds.max[2] - frame.bounds.min[2]).toBe(0);
		expect(facePoseFromBounds({ bounds: frame.bounds, look: frame.look, rect: RECT })).not.toBeNull();
	});

	it('falls back to the cut’s own length when the World has no bounds', () => {
		const resolved = drawnOf({ start: [-2, 0], end: [2, 0] });
		expect(sliceVerticalRange(null, DATUM)).toBeNull();
		const frame = sliceFaceFrame(resolved, sliceVerticalRange(null, DATUM))!;
		expect(frame.bounds.min[1]).toBe(DATUM);
		expect(frame.bounds.max[1]).toBeCloseTo(DATUM + 2 * resolved.halfLength, 12);
		expect(frame.bounds.max[1]).toBeGreaterThan(frame.bounds.min[1]);
		expect(facePoseFromBounds({ bounds: frame.bounds, look: frame.look, rect: RECT })).not.toBeNull();
	});

	it('widens the compiled range to include the datum', () => {
		const geometry = {
			bounds: { min: [0, 1.2, 0] as [number, number, number], max: [4, 3.4, 4] as [number, number, number] }
		};
		expect(sliceVerticalRange(geometry, DATUM)).toEqual({ min: DATUM, max: 3.4 });
		const aboveDatum = {
			bounds: { min: [0, 0, 0] as [number, number, number], max: [4, 1.1, 4] as [number, number, number] }
		};
		expect(sliceVerticalRange(aboveDatum, 0.4)).toEqual({ min: 0, max: 1.1 });
		// A range with no height is no face at all.
		const flat = {
			bounds: { min: [0, 2, 0] as [number, number, number], max: [4, 2, 4] as [number, number, number] }
		};
		expect(sliceVerticalRange(flat, 2)).toBeNull();
	});

	it('refuses a cut with no extent: zero, negative and non-finite half-lengths', () => {
		// An undersized drag still resolves, but to zero extent: it hides nothing, so
		// there is no surface for the Camera to square to.
		const undersized = drawnOf({ start: [-0.02, 0], end: [0.02, 0] });
		expect(undersized.halfLength).toBe(0);
		expect(sliceFaceFrame(undersized, null)).toBeNull();
		expect(sliceFaceFrame(undersized, { min: 0, max: 3 })).toBeNull();

		// A reading is data, so a hand-built one can carry the other invalid extents.
		const valid = drawnOf({ start: [-2, 0], end: [2, 0] });
		for (const halfLength of [-2, Number.NaN, Number.POSITIVE_INFINITY]) {
			const invalid = { ...valid, halfLength };
			expect(sliceFaceFrame(invalid, null)).toBeNull();
			expect(sliceFaceFrame(invalid, { min: 0, max: 3 })).toBeNull();
		}
	});

	it('names its one reading with the Slice key', () => {
		expect(SLICE_FACE_KEY).toBe('slice:drawn');
	});
});
