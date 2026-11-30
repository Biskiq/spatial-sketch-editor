/** ML6a — PageUp/PageDown land on a Level, and PageDown returns a raised horizon to its own floor. */
import { describe, expect, it } from 'vitest';
import { levelStepTarget } from '$lib/authoring/stage/route/stage-horizon-controls';
import type { StageHorizonLevel } from '$lib/authoring/stage/stage-height-sheet';

const level = (id: string, name: string, elevationMeters: number): StageHorizonLevel => ({
	id,
	name,
	elevationMeters,
	nextElevationMeters: null
});

const FLOOR = level('floor', 'Floor', 0);
const GALLERY = level('gallery', 'Gallery', 4);

describe('the Level step', () => {
	it('returns a raised horizon to its own floor before stepping down', () => {
		expect(levelStepTarget({ levels: [FLOOR, GALLERY], levelId: 'gallery', heightMeters: 0.7 }, -1)).toEqual({
			levelId: 'gallery',
			heightMeters: 0
		});
	});

	it('steps down once the horizon is already on the floor', () => {
		expect(levelStepTarget({ levels: [FLOOR, GALLERY], levelId: 'gallery', heightMeters: 0 }, -1)).toEqual({
			levelId: 'floor',
			heightMeters: 0
		});
	});

	it('steps up by elevation and stops at the catalog ends', () => {
		expect(levelStepTarget({ levels: [GALLERY, FLOOR], levelId: 'floor', heightMeters: 0.7 }, 1)).toEqual({
			levelId: 'gallery',
			heightMeters: 0
		});
		expect(levelStepTarget({ levels: [FLOOR, GALLERY], levelId: 'gallery', heightMeters: 0 }, 1)).toBeNull();
		expect(levelStepTarget({ levels: [FLOOR, GALLERY], levelId: 'floor', heightMeters: 0 }, -1)).toBeNull();
	});

	it('never lets a negative horizon fake a raised one', () => {
		expect(levelStepTarget({ levels: [FLOOR, GALLERY], levelId: 'gallery', heightMeters: -0.4 }, -1)).toEqual({
			levelId: 'floor',
			heightMeters: 0
		});
	});
});
