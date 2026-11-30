/**
 * §6.4 — the Plan cut and depth a working horizon implies.
 *
 * The faceted Plan reads a horizontal slice through the horizon's storey: the cut
 * sits up to 1.2 m above the horizon, clamped below the next datum and its storey
 * slab, and the slice reaches down to the highest datum at or below the horizon.
 * All of it is pure arithmetic here, so the numbers are pinned without a viewport.
 */
import { describe, expect, it } from 'vitest';
import {
	PLAN_CUT_ABOVE_HORIZON_METERS,
	PLAN_CUT_SLAB_CLEARANCE_METERS,
	stagePlanCut
} from '$lib/authoring/stage/stage-plan-cut';
import type { StageHorizonLevel } from '$lib/authoring/stage/stage-height-sheet';

const FLOOR: StageHorizonLevel = {
	id: 'floor',
	name: 'Floor',
	elevationMeters: 0,
	nextElevationMeters: null
};

const GALLERY: StageHorizonLevel = {
	id: 'gallery',
	name: 'Gallery',
	elevationMeters: 4,
	nextElevationMeters: null
};

describe('the Plan cut above the working horizon', () => {
	it('sits 1.2 m above a horizon with no close datum and reaches its own floor', () => {
		const cut = stagePlanCut({ levels: [FLOOR], levelId: 'floor', heightMeters: 1.2 });
		expect(cut.cutHeightMeters).toBeCloseTo(2.4, 9);
		expect(cut.cutWorldMeters).toBeCloseTo(2.4, 9);
		expect(cut.bottomWorldMeters).toBe(0);
		// The slice spans the whole storey from Floor to the cut.
		expect(cut.depthMeters).toBeCloseTo(2.4, 9);
	});

	it('clamps below a Gallery slab: 3.0 m under a 0.25 m slab cuts at 3.70 m, not 4.20', () => {
		const cut = stagePlanCut({
			levels: [FLOOR, GALLERY],
			levelId: 'floor',
			heightMeters: 3,
			nextStoreySlabUndersidesMeters: [GALLERY.elevationMeters - 0.25]
		});
		expect(cut.cutWorldMeters).toBeCloseTo(3.7, 9);
		expect(cut.cutHeightMeters).toBeCloseTo(3.7, 9);
		expect(cut.depthMeters).toBeCloseTo(3.7, 9);
	});

	it('uses the next datum when it is closer than 1.2 m, keeping the 5 cm clearance', () => {
		const close: StageHorizonLevel = { ...GALLERY, elevationMeters: 3 };
		const cut = stagePlanCut({ levels: [FLOOR, close], levelId: 'floor', heightMeters: 2.4 });
		expect(cut.cutWorldMeters).toBeCloseTo(3 - PLAN_CUT_SLAB_CLEARANCE_METERS, 9);
	});

	it('takes the lowest of the next datum and a slab hanging below it', () => {
		const cut = stagePlanCut({
			levels: [FLOOR, GALLERY],
			levelId: 'floor',
			heightMeters: 3.8,
			// 3.9 is below Gallery's 4.0 datum and is the real ceiling.
			nextStoreySlabUndersidesMeters: [3.9]
		});
		expect(cut.cutWorldMeters).toBeCloseTo(3.85, 9);
	});

	it('never cuts below the horizon, and keeps a hairline slice instead of refusing', () => {
		const cut = stagePlanCut({
			levels: [FLOOR, GALLERY],
			levelId: 'floor',
			heightMeters: 4,
			// A slab sitting on the horizon cannot clamp the cut under itself.
			nextStoreySlabUndersidesMeters: [4.001]
		});
		expect(cut.cutWorldMeters).toBe(4);
		expect(cut.cutHeightMeters).toBe(4);
		expect(cut.depthMeters).toBeCloseTo(0.01, 9);
	});
});

describe('the Plan depth under the horizon', () => {
	it('stops at a datum exactly on the horizon, not the Level below it', () => {
		const cut = stagePlanCut({ levels: [FLOOR, GALLERY], levelId: 'floor', heightMeters: 4 });
		expect(cut.cutWorldMeters).toBeCloseTo(5.2, 9);
		expect(cut.bottomWorldMeters).toBe(4);
		expect(cut.depthMeters).toBeCloseTo(PLAN_CUT_ABOVE_HORIZON_METERS, 9);
	});

	it('reads a negative horizon as a pit, clamped below the datum above it', () => {
		const cut = stagePlanCut({ levels: [FLOOR, GALLERY], levelId: 'floor', heightMeters: -0.5 });
		// Floor's own datum is the next one above a sunken horizon; the slice stops
		// 5 cm below that floor rather than cutting through it at full 1.2 m.
		expect(cut.cutWorldMeters).toBeCloseTo(-PLAN_CUT_SLAB_CLEARANCE_METERS, 9);
		expect(cut.cutHeightMeters).toBeCloseTo(-PLAN_CUT_SLAB_CLEARANCE_METERS, 9);
		expect(cut.bottomWorldMeters).toBeCloseTo(-1.7, 9);
		expect(cut.depthMeters).toBeCloseTo(1.65, 9);
	});

	it('stops at the highest datum at or below the horizon, even from another Level', () => {
		const cut = stagePlanCut({ levels: [FLOOR, GALLERY], levelId: 'gallery', heightMeters: -2 });
		expect(cut.cutWorldMeters).toBeCloseTo(3.2, 9);
		expect(cut.bottomWorldMeters).toBe(0);
		expect(cut.depthMeters).toBeCloseTo(3.2, 9);
	});

	it('falls back to the lowest Level and the origin when the working Level is unknown', () => {
		const unknown = stagePlanCut({ levels: [GALLERY, FLOOR], levelId: 'gone', heightMeters: 1 });
		expect(unknown.cutHeightMeters).toBeCloseTo(2.2, 9);
		expect(unknown.bottomWorldMeters).toBe(0);
		const empty = stagePlanCut({ levels: [], levelId: 'floor', heightMeters: 1 });
		expect(empty.cutWorldMeters).toBeCloseTo(2.2, 9);
		// No datum below: the slice is the fixed 1.2 m under the horizon.
		expect(empty.bottomWorldMeters).toBeCloseTo(-0.2, 9);
		expect(empty.depthMeters).toBeCloseTo(2.4, 9);
	});
});
