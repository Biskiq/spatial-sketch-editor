import { Box3, type Ray } from 'three';
import { boxArea, slabInverse, slabMargin, slabReach } from './bounds';

type Entry = { path: string; bounds: Box3 };
type Node = {
	box: Box3;
	cost: number;
	parent: Node | null;
	children?: readonly [Node, Node];
	path?: string;
};
const BINS = 16;

function split(entries: Entry[]): [Entry[], Entry[]] | null {
	let best = Infinity;
	let axis = -1;
	let cut = 0;
	let low = 0;
	let width = 0;
	const midpoint = ({ bounds }: Entry, k: number) =>
		(bounds.min.getComponent(k) + bounds.max.getComponent(k)) * 0.5;
	for (let k = 0; k < 3; k++) {
		let min = Infinity;
		let max = -Infinity;
		for (const entry of entries) {
			const point = midpoint(entry, k);
			min = Math.min(min, point);
			max = Math.max(max, point);
		}
		if (!(max > min)) continue;
		const buckets = Array.from({ length: BINS }, () => ({ box: new Box3(), count: 0 }));
		const step = (max - min) / BINS;
		if (!(step > 0)) continue;
		for (const entry of entries) {
			const bin = buckets[Math.min(BINS - 1, Math.floor((midpoint(entry, k) - min) / step))]!;
			bin.box.union(entry.bounds);
			bin.count++;
		}
		const suffix = new Box3();
		const costs = new Float64Array(BINS);
		let count = 0;
		for (let i = BINS - 1; i > 0; i--) {
			suffix.union(buckets[i]!.box);
			count += buckets[i]!.count;
			costs[i] = count ? boxArea(suffix) * count : Infinity;
		}
		const prefix = new Box3();
		count = 0;
		for (let i = 0; i < BINS - 1; i++) {
			prefix.union(buckets[i]!.box);
			count += buckets[i]!.count;
			const cost = boxArea(prefix) * count + costs[i + 1]!;
			if (count && cost < best) {
				best = cost;
				axis = k;
				cut = i + 1;
				low = min;
				width = step;
			}
		}
	}
	if (axis < 0) return null;
	const left: Entry[] = [];
	const right: Entry[] = [];
	for (const entry of entries) {
		(Math.floor((midpoint(entry, axis) - low) / width) < cut ? left : right).push(entry);
	}
	return left.length && right.length ? [left, right] : null;
}

function refresh(node: Node) {
	if (node.children) {
		const [left, right] = node.children;
		node.box.copy(left.box).union(right.box);
		node.cost = left.cost + right.cost + boxArea(node.box);
	} else {
		node.cost = boxArea(node.box);
	}
}

/** LF's binned surface-area split at occurrence granularity. One occurrence per leaf. */
export function buildOccurrenceTree(entries: readonly Entry[]) {
	const leaves = new Map<string, Node>();
	let nodes = 0;
	function build(items: Entry[], parent: Node | null, depth: number): Node {
		const node: Node = { box: new Box3(), cost: 0, parent };
		nodes++;
		if (items.length === 1) {
			const { path, bounds } = items[0]!;
			node.box.copy(bounds);
			node.path = path;
			leaves.set(path, node);
		} else {
			const mid = items.length >> 1;
			const [left, right] = (depth < 40 ? split(items) : null) ?? [
				items.slice(0, mid),
				items.slice(mid),
			];
			node.children = [build(left, node, depth + 1), build(right, node, depth + 1)];
		}
		refresh(node);
		return node;
	}
	const root = entries.length ? build([...entries], null, 0) : null;
	/** The nodes for a walk: every first child is the next one. */
	const boxes = new Float64Array(nodes * 6);
	const second = new Int32Array(nodes);
	const paths: (string | undefined)[] = [];
	function lay(node: Node): number {
		const at = paths.push(node.path) - 1;
		node.box.min.toArray(boxes, at * 6);
		node.box.max.toArray(boxes, at * 6 + 3);
		if (node.children) {
			lay(node.children[0]);
			second[at] = lay(node.children[1]);
		}
		return at;
	}
	if (root) lay(root);
	let reach = slabReach(boxes, 6);
	function cost() {
		return root ? root.cost / Math.max(Number.MIN_VALUE, boxArea(root.box)) : 0;
	}
	return {
		nodes,
		// Six numeric box components and cached cost per node, excluding JS object overhead.
		numericBytes: nodes * 7 * 8 + boxes.byteLength + second.byteLength,
		cost,
		baseline: cost(),
		refit(changed: readonly Entry[]) {
			const dirty = new Set<Node>();
			for (const { path, bounds } of changed) {
				const leaf = leaves.get(path)!;
				leaf.box.copy(bounds);
				for (let node: Node | null = leaf; node && !dirty.has(node); node = node.parent)
					dirty.add(node);
			}
			function update(node: Node) {
				if (!dirty.has(node)) return;
				node.children?.forEach(update);
				refresh(node);
			}
			if (root) {
				update(root);
				paths.length = 0;
				lay(root);
				reach = slabReach(boxes, 6);
			}
			return dirty.size;
		},
		cast(ray: Ray, near: number, far: () => number, visit: (path: string) => boolean) {
			if (!root) return 0;
			let tests = 0;
			let bound = far();
			const { x: ox, y: oy, z: oz } = ray.origin;
			const { x: dx, y: dy, z: dz } = ray.direction;
			const [mx, my, mz] = [slabMargin(reach, ox), slabMargin(reach, oy), slabMargin(reach, oz)];
			const [ix, iy, iz] = [slabInverse(dx), slabInverse(dy), slabInverse(dz)];
			const [gx, gy, gz] = [ox + mx, oy + my, oz + mz];
			const [hx, hy, hz] = [mx - ox, my - oy, mz - oz];
			const entry = (node: number): number => {
				tests++;
				const at = node * 6;
				const x0 = (boxes[at]! - gx) * ix;
				const x1 = (boxes[at + 3]! + hx) * ix;
				const y0 = (boxes[at + 1]! - gy) * iy;
				const y1 = (boxes[at + 4]! + hy) * iy;
				const z0 = (boxes[at + 2]! - gz) * iz;
				const z1 = (boxes[at + 5]! + hz) * iz;
				const begin = Math.max(near, Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1));
				const end = Math.min(bound, Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1));
				return begin <= end ? begin : Infinity;
			};
			function walk(node: number, distance: number): boolean {
				if (distance === Infinity || distance > bound) return false;
				const path = paths[node];
				if (path !== undefined) {
					const stop = visit(path);
					bound = far();
					return stop;
				}
				const a = node + 1;
				const b = second[node]!;
				const aa = entry(a);
				const bb = entry(b);
				return aa <= bb ? walk(a, aa) || walk(b, bb) : walk(b, bb) || walk(a, aa);
			}
			walk(0, entry(0));
			return tests;
		},
	};
}

export type OccurrenceTree = ReturnType<typeof buildOccurrenceTree>;
