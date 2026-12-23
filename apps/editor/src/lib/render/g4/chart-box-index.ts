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
	readonly bytes: number;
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
	// Two passes: count each bin, then fill it, so the grid is a few flat arrays.
	const start = new Uint32Array(n ? u.bins * v.bins + 1 : 1);
	const packed = new Float64Array(4 * n);
	const eachBin = (box: ChartBox, slack: number, visit: (bin: number) => void) => {
		const x0 = u.at(box.minU - slack);
		const x1 = u.at(box.maxU + slack);
		const y1 = v.at(box.maxV + slack);
		for (let y = v.at(box.minV - slack); y <= y1; y++)
			for (let x = x0; x <= x1; x++) visit(y * u.bins + x);
	};
	for (let i = 0; i < n; i++) {
		const box = boxes[i]!;
		packed.set([box.minU, box.maxU, box.minV, box.maxV], 4 * i);
		eachBin(box, 0, (bin) => start[bin + 1]!++);
	}
	for (let bin = 1; bin < start.length; bin++) start[bin]! += start[bin - 1]!;
	const items = new Uint32Array(start[start.length - 1]!);
	const next = start.slice(0, -1);
	for (let i = 0; i < n; i++) eachBin(boxes[i]!, 0, (bin) => (items[next[bin]!++] = i));
	const seenBy = new Uint32Array(n);
	let turn = 0;
	return {
		bytes: start.byteLength + items.byteLength + packed.byteLength + seenBy.byteLength,
		query(box, slack = 0) {
			const found: number[] = [];
			if (n === 0) return found;
			turn += 1;
			eachBin(box, slack, (bin) => {
				for (let k = start[bin]!; k < start[bin + 1]!; k++) {
					const i = items[k]!;
					if (seenBy[i] === turn) continue;
					seenBy[i] = turn;
					if (
						packed[4 * i]! > box.maxU + slack ||
						packed[4 * i + 1]! < box.minU - slack ||
						packed[4 * i + 2]! > box.maxV + slack ||
						packed[4 * i + 3]! < box.minV - slack
					)
						continue;
					found.push(i);
				}
			});
			return found.length > 1 ? found.sort((a, b) => a - b) : found;
		},
	};
}
