/**
 * Exact ring simplicity for evaluated profile outlines.
 *
 * Moved verbatim from `profile.ts`; the arithmetic contract stated there holds
 * here too: `+ − × ÷`, `Math.sqrt`, comparisons, admitted rounding helpers and
 * the exact orientation predicate only.
 */
import { orient2dExact } from './predicates';

/** The ring fields the check reads: evaluated points, edge keys and bounds. */
type SimplicityRing = {
	readonly points: Float64Array;
	readonly pointEdgeKeys: Float64Array;
	readonly bounds: {
		readonly minU: number;
		readonly minV: number;
		readonly maxU: number;
		readonly maxV: number;
	};
};

/**
 * Exact simplicity check with a bounded uniform-grid broad phase.
 *
 * Every candidate pair is decided by the same exact predicate; the grid only
 * limits how many pairs reach it. The worst admitted ring is 4,096 points.
 */
export function findIntersection(ring: SimplicityRing): readonly number[] | null {
	const count = ring.points.length / 2;

	// Adjacent segments may meet only at their shared point.
	for (let index = 0; index < count; index += 1) {
		const previous = (index + count - 1) % count;
		const aU = ring.points[previous * 2]!;
		const aV = ring.points[previous * 2 + 1]!;
		const sharedU = ring.points[index * 2]!;
		const sharedV = ring.points[index * 2 + 1]!;
		const next = (index + 1) % count;
		const bU = ring.points[next * 2]!;
		const bV = ring.points[next * 2 + 1]!;
		if (orient2dExact(aU, aV, sharedU, sharedV, bU, bV) !== 0) continue;
		const dot = (aU - sharedU) * (bU - sharedU) + (aV - sharedV) * (bV - sharedV);
		if (dot > 0) {
			return [ring.pointEdgeKeys[previous]!, ring.pointEdgeKeys[index]!];
		}
	}

	const bounds = ring.bounds;
	const width = bounds.maxU - bounds.minU;
	const height = bounds.maxV - bounds.minV;
	const resolution = Math.max(1, Math.min(64, Math.ceil(Math.sqrt(count))));
	const columns = resolution;
	const rows = resolution;
	const cellWidth = width === 0 ? 1 : width / columns;
	const cellHeight = height === 0 ? 1 : height / rows;
	const cells: number[][] = Array.from({ length: columns * rows }, () => []);

	const cellRange = (minX: number, maxX: number, minY: number, maxY: number) => {
		const startColumn = Math.max(
			0,
			Math.min(columns - 1, Math.floor((minX - bounds.minU) / cellWidth)),
		);
		const endColumn = Math.max(
			0,
			Math.min(columns - 1, Math.floor((maxX - bounds.minU) / cellWidth)),
		);
		const startRow = Math.max(0, Math.min(rows - 1, Math.floor((minY - bounds.minV) / cellHeight)));
		const endRow = Math.max(0, Math.min(rows - 1, Math.floor((maxY - bounds.minV) / cellHeight)));
		return { startColumn, endColumn, startRow, endRow };
	};

	for (let index = 0; index < count; index += 1) {
		const next = (index + 1) % count;
		const aU = ring.points[index * 2]!;
		const aV = ring.points[index * 2 + 1]!;
		const bU = ring.points[next * 2]!;
		const bV = ring.points[next * 2 + 1]!;
		const range = cellRange(Math.min(aU, bU), Math.max(aU, bU), Math.min(aV, bV), Math.max(aV, bV));
		for (let row = range.startRow; row <= range.endRow; row += 1) {
			for (let column = range.startColumn; column <= range.endColumn; column += 1) {
				cells[row * columns + column]!.push(index);
			}
		}
	}

	const checked = new Set<number>();
	for (const cell of cells) {
		for (let first = 0; first < cell.length; first += 1) {
			for (let second = first + 1; second < cell.length; second += 1) {
				const i = cell[first]!;
				const j = cell[second]!;
				if (i > j) continue;
				if (j === i + 1 || (i === 0 && j === count - 1)) continue;
				const pair = i * count + j;
				if (checked.has(pair)) continue;
				checked.add(pair);
				if (segmentsIntersect(ring, i, j)) {
					return [ring.pointEdgeKeys[i]!, ring.pointEdgeKeys[j]!];
				}
			}
		}
	}
	return null;
}

function segmentsIntersect(ring: SimplicityRing, first: number, second: number): boolean {
	const aU = ring.points[first * 2]!;
	const aV = ring.points[first * 2 + 1]!;
	const bU = ring.points[((first + 1) % (ring.points.length / 2)) * 2]!;
	const bV = ring.points[((first + 1) % (ring.points.length / 2)) * 2 + 1]!;
	const cU = ring.points[second * 2]!;
	const cV = ring.points[second * 2 + 1]!;
	const dU = ring.points[((second + 1) % (ring.points.length / 2)) * 2]!;
	const dV = ring.points[((second + 1) % (ring.points.length / 2)) * 2 + 1]!;

	const firstC = orient2dExact(aU, aV, bU, bV, cU, cV);
	const firstD = orient2dExact(aU, aV, bU, bV, dU, dV);
	const secondA = orient2dExact(cU, cV, dU, dV, aU, aV);
	const secondB = orient2dExact(cU, cV, dU, dV, bU, bV);

	if (firstC === 0 && onSegment(cU, cV, aU, aV, bU, bV)) return true;
	if (firstD === 0 && onSegment(dU, dV, aU, aV, bU, bV)) return true;
	if (secondA === 0 && onSegment(aU, aV, cU, cV, dU, dV)) return true;
	if (secondB === 0 && onSegment(bU, bV, cU, cV, dU, dV)) return true;
	return (
		firstC > 0 !== firstD > 0 &&
		secondA > 0 !== secondB > 0 &&
		firstC !== 0 &&
		firstD !== 0 &&
		secondA !== 0 &&
		secondB !== 0
	);
}

function onSegment(u: number, v: number, aU: number, aV: number, bU: number, bV: number): boolean {
	return (
		u >= Math.min(aU, bU) && u <= Math.max(aU, bU) && v >= Math.min(aV, bV) && v <= Math.max(aV, bV)
	);
}
