import type { Vec3 } from '../kernel/types';
import { finiteBounds3, includeBounds3 } from './query-records';
import type { LayoutBounds3 } from './types';

export type Bounds3Accumulator = {
	include(min: Vec3, max: Vec3): void;
	build(): LayoutBounds3 | null;
};

/** Grow a document's world bounds from each compiled sub-unit. */
export function createBounds3Accumulator(initial: LayoutBounds3 | null): Bounds3Accumulator {
	let min: Vec3 | null = initial ? ([...initial.min] as Vec3) : null;
	let max: Vec3 | null = initial ? ([...initial.max] as Vec3) : null;
	return {
		include(nextMin, nextMax) {
			if (!min || !max) {
				min = [...nextMin] as Vec3;
				max = [...nextMax] as Vec3;
				return;
			}
			includeBounds3(min, max, nextMin, nextMax);
		},
		build: () => (min && max ? finiteBounds3(min, max) : null),
	};
}
