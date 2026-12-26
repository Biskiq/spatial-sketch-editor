/**
 * WS9 · areas of a World, and the size of receiver cells in each.
 *
 * An area is a block of a fixed grid in World space. It organizes computation and nothing else: light
 * crosses it freely, it knows no Rooms, and no edit ever moves its borders.
 *
 * While a World fits the cell limit every area has the finest cells, and areas change nothing. Beyond
 * it, cells double where that loses least: where glass and metal throw the weakest light.
 */
import type { Vec3 } from '../atmosphere/types';

/** One storey high, and no wider than the light that an exhibit throws about itself. */
export const AREA_SIZE_M: Vec3 = [4, 4, 4];
/** Floors often stand on a border of the grid. Rounding may not throw their patches to both sides. */
const BORDER_M = 1e-4;

/** Cells of the finest size, but for the areas named here, in the order of their names. */
export type BaseCells = {
	readonly sizeM: number;
	readonly coarser: readonly (readonly [area: string, sizeM: number])[];
};

export type CasterBox = { readonly min: Vec3; readonly max: Vec3 };

const indexOf = (value: number, axis: number) =>
	Math.floor((value + BORDER_M) / AREA_SIZE_M[axis]!);

export function areaOf(point: Vec3): string {
	return `${indexOf(point[0], 0)},${indexOf(point[1], 1)},${indexOf(point[2], 2)}`;
}

/** The largest cells there are: what a World as a whole can vouch for. */
export function coarsestCellM(cells: BaseCells): number {
	return cells.coarser.reduce((most, [, size]) => Math.max(most, size), cells.sizeM);
}

export function cellSizeByArea(cells: BaseCells): (point: Vec3) => number {
	if (cells.coarser.length === 0) return () => cells.sizeM;
	const sizes = new Map(cells.coarser);
	return (point) => sizes.get(areaOf(point)) ?? cells.sizeM;
}

/** Light that casters may throw into an area: their cross-section over the square of the way there. */
function castInto(area: string, casters: readonly CasterBox[]): number {
	const at = area.split(',').map(Number);
	const own = Math.hypot(...AREA_SIZE_M) / 2;
	let sum = 0;
	for (const { min, max } of casters) {
		let way = own * own;
		for (let axis = 0; axis < 3; axis += 1) {
			const low = at[axis]! * AREA_SIZE_M[axis]!;
			way += Math.max(0, min[axis]! - low - AREA_SIZE_M[axis]!, low - max[axis]!) ** 2;
		}
		const [x, y, z] = [0, 1, 2].map((axis) => max[axis]! - min[axis]!) as [number, number, number];
		sum += Math.max(x * y, y * z, z * x) / way;
	}
	return sum;
}

/**
 * Cells for a World that is too large for the finest ones everywhere, or null when even the coarsest
 * are too many. `counts` has the cells of each area at each of `sizes`, from the finest up.
 *
 * Doubling cells of size s in an area of light w leaves an error of about w·s, so a squared one of w²·s²
 * on each square metre, and saves about 1/s² of cells. The steps with the smallest w·s² come first.
 */
export function chooseBaseCells(
	sizes: readonly number[],
	counts: ReadonlyMap<string, readonly number[]>,
	casters: readonly CasterBox[],
	most: number,
): BaseCells | null {
	let total = 0;
	const steps: { area: string; to: number; loss: number }[] = [];
	for (const [area, count] of counts) {
		total += count[0]!;
		const light = castInto(area, casters);
		for (let to = 1; to < sizes.length; to += 1)
			steps.push({ area, to, loss: light * sizes[to - 1]! ** 2 });
	}
	steps.sort((a, b) => a.loss - b.loss || a.to - b.to || (a.area < b.area ? -1 : 1));
	const level = new Map<string, number>();
	for (const { area, to } of steps) {
		if (total <= most) break;
		total += counts.get(area)![to]! - counts.get(area)![to - 1]!;
		level.set(area, to);
	}
	if (total > most) return null;
	return {
		sizeM: sizes[0]!,
		coarser: [...level]
			.map(([area, to]) => [area, sizes[to]!] as const)
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	};
}
