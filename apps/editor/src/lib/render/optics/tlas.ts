import { Box3, type Ray } from 'three';
import { boxArea, boxEntry } from './bounds';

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
	function cost() {
		return root ? root.cost / Math.max(Number.MIN_VALUE, boxArea(root.box)) : 0;
	}
	return {
		nodes,
		// Six numeric box components and cached cost per node, excluding JS object overhead.
		numericBytes: nodes * 7 * 8,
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
			if (root) update(root);
			return dirty.size;
		},
		cast(ray: Ray, near: number, far: () => number, visit: (path: string) => boolean) {
			let tests = 0;
			const entry = (node: Node) => {
				tests++;
				return boxEntry(node.box, ray, near, far());
			};
			function walk(node: Node, distance: number): boolean {
				if (distance === Infinity || distance > far()) return false;
				if (node.path !== undefined) return visit(node.path);
				const [a, b] = node.children!;
				const aa = entry(a);
				const bb = entry(b);
				return aa <= bb ? walk(a, aa) || walk(b, bb) : walk(b, bb) || walk(a, aa);
			}
			if (root) walk(root, entry(root));
			return tests;
		},
	};
}

export type OccurrenceTree = ReturnType<typeof buildOccurrenceTree>;
