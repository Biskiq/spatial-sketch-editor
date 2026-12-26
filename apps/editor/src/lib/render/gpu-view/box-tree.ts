/** WS8 · the upper tree of the GPU view: a binary tree over world boxes. */

/** Node layout shared by both trees: two children, each a padded box and a reference. */
export const NODE_WORDS = 16;
export const LEAF = 0x80000000;
const BINS = 16;

/** Relative padding that covers the rounding of a 32-bit slab test. */
const PAD = 4e-7;

/** Write one child of a node: `ref` is a node, or a leaf when it has the `LEAF` bit. */
export function writeChild(
	words: Uint32Array,
	node: number,
	child: 0 | 1,
	box: ArrayLike<number>,
	at: number,
	ref: number,
): void {
	const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
	const o = node * NODE_WORDS + child * 8;
	for (let k = 0; k < 3; k++) {
		const [lo, hi] = [box[at + k]!, box[at + 3 + k]!];
		const pad = PAD * Math.max(1, Math.abs(lo), Math.abs(hi));
		floats[o + k] = lo - pad;
		floats[o + 4 + k] = hi + pad;
	}
	words[o + 3] = ref;
	words[o + 7] = 0;
}

/** A child that no ray meets. */
export function writeNoChild(words: Uint32Array, node: number, child: 0 | 1): void {
	const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
	const o = node * NODE_WORDS + child * 8;
	floats.fill(1e30, o, o + 3);
	floats.fill(-1e30, o + 4, o + 7);
	words[o + 3] = LEAF;
}

const area = (b: Float64Array | number[]) => {
	const [x, y, z] = [b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!];
	return x < 0 ? 0 : x * y + y * z + z * x;
};
const grow = (into: number[], boxes: Float64Array, at: number) => {
	for (let k = 0; k < 3; k++) {
		into[k] = Math.min(into[k]!, boxes[at + k]!);
		into[k + 3] = Math.max(into[k + 3]!, boxes[at + 3 + k]!);
	}
};
const none = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

/** `boxes`: least and greatest corner of each item. Leaves hold one item. Node 0 is the root. */
export function buildBoxTree(boxes: Float64Array): Uint32Array {
	const count = boxes.length / 6;
	const words = new Uint32Array(Math.max(1, count - 1) * NODE_WORDS);
	if (count < 2) {
		if (count) writeChild(words, 0, 0, boxes, 0, LEAF);
		else writeNoChild(words, 0, 0);
		writeNoChild(words, 0, 1);
		return words;
	}
	const middle = (i: number, k: number) => (boxes[6 * i + k]! + boxes[6 * i + 3 + k]!) / 2;
	const split = (items: number[]): [number[], number[]] => {
		let best = { cost: Infinity, axis: -1, cut: 0, low: 0, step: 1 };
		for (let k = 0; k < 3; k++) {
			let low = Infinity;
			let high = -Infinity;
			for (const i of items) {
				low = Math.min(low, middle(i, k));
				high = Math.max(high, middle(i, k));
			}
			const step = (high - low) / BINS;
			if (!(step > 0)) continue;
			const bins = Array.from({ length: BINS }, () => ({ box: none(), count: 0 }));
			for (const i of items) {
				const bin = bins[Math.min(BINS - 1, Math.floor((middle(i, k) - low) / step))]!;
				grow(bin.box, boxes, 6 * i);
				bin.count++;
			}
			const right = new Float64Array(BINS);
			let run = none();
			let n = 0;
			for (let b = BINS - 1; b > 0; b--) {
				grow(run, Float64Array.from(bins[b]!.box), 0);
				right[b] = (n += bins[b]!.count) * area(run);
			}
			run = none();
			n = 0;
			for (let b = 1; b < BINS; b++) {
				grow(run, Float64Array.from(bins[b - 1]!.box), 0);
				n += bins[b - 1]!.count;
				const cost = n * area(run) + right[b]!;
				if (n && n < items.length && cost < best.cost) best = { cost, axis: k, cut: b, low, step };
			}
		}
		if (best.axis < 0) return [items.slice(0, items.length >> 1), items.slice(items.length >> 1)];
		const left = (i: number) =>
			Math.min(BINS - 1, Math.floor((middle(i, best.axis) - best.low) / best.step)) < best.cut;
		return [items.filter(left), items.filter((i) => !left(i))];
	};
	let used = 0;
	const lay = (items: number[]): number => {
		const node = used++;
		split(items).forEach((part, child) => {
			const box = none();
			for (const i of part) grow(box, boxes, 6 * i);
			const ref = part.length === 1 ? (LEAF | part[0]!) >>> 0 : lay(part);
			writeChild(words, node, child as 0 | 1, box, 0, ref);
		});
		return node;
	};
	lay(Array.from({ length: count }, (_, i) => i));
	return words;
}
