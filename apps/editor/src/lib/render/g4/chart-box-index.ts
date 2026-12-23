/**
 * G4 · uniform grid over axis-aligned chart boxes.
 *
 * Overlap work pairs every receiver cell with the few D1 patches under it. The
 * grid lists those patches without testing the others. It only rejects: callers
 * still clip each candidate, so results do not depend on the grid pitch.
 */
import type { ChartBox } from './chart-geometry';

const MAX_BINS_PER_AXIS = 512;

export type ChartBoxIndex = {
	/** Indices of the boxes that touch `box` grown by `slack`, in ascending order. */
	query(box: ChartBox, slack?: number): readonly number[];
};

export function createChartBoxIndex(boxes: readonly ChartBox[]): ChartBoxIndex {
	const n = boxes.length;
	let minU = Number.POSITIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	let width = 0;
	let height = 0;
	for (const box of boxes) {
		minU = Math.min(minU, box.minU);
		minV = Math.min(minV, box.minV);
		maxU = Math.max(maxU, box.maxU);
		maxV = Math.max(maxV, box.maxV);
		width += (box.maxU - box.minU) / n;
		height += (box.maxV - box.minV) / n;
	}
	const axis = (min: number, max: number, mean: number) => {
		const bins = Math.min(MAX_BINS_PER_AXIS, Math.max(1, Math.ceil((max - min) / mean) || 1));
		const scale = max > min ? bins / (max - min) : 0;
		return {
			bins,
			at: (value: number) => Math.min(bins - 1, Math.max(0, Math.floor((value - min) * scale))),
		};
	};
	const u = axis(minU, maxU, width);
	const v = axis(minV, maxV, height);
	const bins: number[][] = Array.from({ length: n ? u.bins * v.bins : 0 }, () => []);
	for (let i = 0; i < n; i++) {
		const box = boxes[i]!;
		for (let y = v.at(box.minV); y <= v.at(box.maxV); y++)
			for (let x = u.at(box.minU); x <= u.at(box.maxU); x++) bins[y * u.bins + x]!.push(i);
	}
	const seenBy = new Uint32Array(n);
	let turn = 0;
	return {
		query(box, slack = 0) {
			const found: number[] = [];
			if (n === 0) return found;
			turn += 1;
			const x1 = u.at(box.maxU + slack);
			const y1 = v.at(box.maxV + slack);
			for (let y = v.at(box.minV - slack); y <= y1; y++)
				for (let x = u.at(box.minU - slack); x <= x1; x++)
					for (const i of bins[y * u.bins + x]!) {
						if (seenBy[i] === turn) continue;
						seenBy[i] = turn;
						const other = boxes[i]!;
						if (
							other.minU > box.maxU + slack ||
							other.maxU < box.minU - slack ||
							other.minV > box.maxV + slack ||
							other.maxV < box.minV - slack
						)
							continue;
						found.push(i);
					}
			return found.sort((a, b) => a - b);
		},
	};
}
