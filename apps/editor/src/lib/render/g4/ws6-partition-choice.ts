/**
 * G4 Stage 6b WS6-correct · receiver partition with the least expected error.
 *
 * Splitting a cell removes the error of averaging unequal light and adds
 * sampling noise, because each child receives fewer production roots. The pilot
 * halves are independent, so the product of their child means estimates the
 * removed squared error (without bias for a pilot of fixed size), and the pilot
 * variances predict the added noise at the planned root count. A source whose
 * pilot was extended because it found few deposits has a size that depends on what
 * it saw, so there the estimate is a planning heuristic. The published field never
 * uses pilot samples, so neither case can bias it. One standard error of the removed term is
 * charged as well: the choice searches many candidate splits, and without the
 * charge it keeps those whose pilot noise happened to look like structure. The
 * partition is the pruned quadtree that minimises the total. When it does not
 * fit the cell budget, one price per cell is raised until it does, so capacity
 * always buys the largest error reduction.
 */
import { clipPolygonToRect, polygonArea } from './chart-geometry';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
import { WS6_MAX_SUPPORT_DEPTH } from './receiver-support-forest';

/** Fewer pilot deposits than this in either half cannot justify a split. */
const MINIMUM_HALF_DEPOSITS = 4;

export type Ws6PartitionStream = {
	/** Launched roots in each half, misses included. */
	readonly roots: number;
	readonly a: readonly Ws6PartitionObservation[];
	readonly b: readonly Ws6PartitionObservation[];
};

export type Ws6PartitionObservation = {
	readonly cellId: string;
	readonly pointChart: readonly [number, number];
	readonly weight: number;
	readonly rootId: string;
};

type SplitNode = {
	readonly cellId: string;
	/** Estimated squared error a split removes, less one standard error of that estimate. */
	readonly gain: number;
	/** Added variance of one production root. */
	readonly rootVariance: number;
	readonly children: readonly SplitNode[];
};

export type Ws6PartitionChoice = {
	/** Cells to split, parents included; 2:1 closure is applied by the caller. */
	readonly splitCellIds: ReadonlySet<string>;
	/** Base cells that split. */
	readonly splitBaseCells: readonly ReceiverCell[];
	/** The unconstrained optimum needed more cells than the budget admits. */
	readonly capacityLimited: boolean;
};

const childFractions = (cell: ReceiverCell): readonly number[] => {
	const { uMin, uMax, vMin, vMax } = cell.bounds;
	const u = (uMin + uMax) / 2;
	const v = (vMin + vMax) / 2;
	const areas = [
		{ uMin, uMax: u, vMin, vMax: v },
		{ uMin: u, uMax, vMin, vMax: v },
		{ uMin, uMax: u, vMin: v, vMax },
		{ uMin: u, uMax, vMin: v, vMax },
	].map((rect) => {
		const clipped = clipPolygonToRect(cell.polygon, rect);
		return clipped.length >= 3 ? Math.max(0, polygonArea(clipped)) : 0;
	});
	const total = areas.reduce((sum, area) => sum + area, 0);
	return total > 0 ? areas.map((area) => area / total) : [0.25, 0.25, 0.25, 0.25];
};

/** Mean and second moment per root of the four children and their parent. */
class HalfMoments {
	readonly sums = new Float64Array(5);
	readonly squares = new Float64Array(5);
	private readonly open = new Float64Array(5);
	private root = '';

	add(rootId: string, child: number, weight: number): void {
		if (rootId !== this.root) this.close();
		this.root = rootId;
		this.open[child] = this.open[child]! + weight;
		this.open[4] = this.open[4]! + weight;
	}

	close(): void {
		for (let k = 0; k < 5; k++) {
			const value = this.open[k]!;
			this.sums[k] = this.sums[k]! + value;
			this.squares[k] = this.squares[k]! + value * value;
			this.open[k] = 0;
		}
	}
}

export function* chooseWs6PartitionSteps(input: {
	readonly mesh: ReceiverMesh;
	readonly streams: readonly Ws6PartitionStream[];
	/** Production roots per source the partition is chosen for. */
	readonly productionRoots: number;
	readonly maxLeaves: number;
	/** Smallest cell edge a split may create. */
	readonly floorM: number;
}): Generator<void, Ws6PartitionChoice, void> {
	type Half = readonly Ws6PartitionObservation[];
	type Sample = { readonly roots: number; readonly halves: readonly [Half, Half] };
	const byCell = new Map<string, Sample[]>();
	const leaves = input.mesh.cells.filter((cell) => cell.isLeaf);
	const leafIds = new Set(leaves.map((cell) => cell.cellId));
	for (const stream of input.streams) {
		const grouped = new Map<string, [Ws6PartitionObservation[], Ws6PartitionObservation[]]>();
		for (const side of [0, 1] as const) {
			let scanned = 0;
			for (const observation of side === 0 ? stream.a : stream.b) {
				if (++scanned % 512 === 0) yield;
				if (!(observation.weight > 0) || !leafIds.has(observation.cellId)) continue;
				let pair = grouped.get(observation.cellId);
				if (!pair) {
					pair = [[], []];
					grouped.set(observation.cellId, pair);
				}
				pair[side].push(observation);
			}
		}
		for (const [cellId, halves] of grouped) {
			const list = byCell.get(cellId) ?? [];
			list.push({ roots: stream.roots, halves });
			byCell.set(cellId, list);
		}
	}

	const grow = (
		cellId: string,
		bounds: ReceiverCell['bounds'],
		areaM2: number,
		fractions: readonly number[],
		samples: readonly Sample[],
		depth: number,
	): SplitNode | null => {
		const edge = Math.max(bounds.uMax - bounds.uMin, bounds.vMax - bounds.vMin);
		if (depth <= 0 || edge < 2 * input.floorM * (1 - 1e-9)) return null;
		if (!samples.some(({ halves }) => halves.every((half) => half.length >= MINIMUM_HALF_DEPOSITS)))
			return null;
		const u = (bounds.uMin + bounds.uMax) / 2;
		const v = (bounds.vMin + bounds.vMax) / 2;
		const mean = [new Float64Array(5), new Float64Array(5)] as const;
		const variance = new Float64Array(5);
		/** Variance of one half's mean, summed over the independent sources. */
		const halfVariance = new Float64Array(5);
		const childSamples: Sample[][] = [[], [], [], []];
		for (const { roots, halves } of samples) {
			const split = [0, 1, 2, 3].map(
				() => [[], []] as [Ws6PartitionObservation[], Ws6PartitionObservation[]],
			);
			const moments = halves.map((half, side) => {
				const moment = new HalfMoments();
				for (const observation of half) {
					const child =
						(observation.pointChart[0] >= u ? 1 : 0) + (observation.pointChart[1] >= v ? 2 : 0);
					split[child]![side]!.push(observation);
					moment.add(observation.rootId, child, observation.weight);
				}
				moment.close();
				return moment;
			});
			for (let k = 0; k < 5; k++) {
				const a = moments[0]!.sums[k]! / roots;
				const b = moments[1]!.sums[k]! / roots;
				mean[0][k] = mean[0][k]! + a;
				mean[1][k] = mean[1][k]! + b;
				const second = (moments[0]!.squares[k]! + moments[1]!.squares[k]!) / (2 * roots);
				const perRoot = Math.max(0, second - ((a + b) / 2) ** 2);
				variance[k] = variance[k]! + perRoot;
				halfVariance[k] = halfVariance[k]! + perRoot / roots;
			}
			for (let k = 0; k < 4; k++)
				if (split[k]![0].length + split[k]![1].length > 0)
					childSamples[k]!.push({ roots, halves: split[k]! });
		}
		let removed = -(mean[0][4]! * mean[1][4]!) / areaM2;
		let added = -variance[4]! / areaM2;
		let uncertainty = 0;
		const children: SplitNode[] = [];
		for (let k = 0; k < 4; k++) {
			// A sliver child cannot turn a stray deposit into a large density.
			const childArea = areaM2 * Math.max(1e-3, fractions[k]!);
			removed += (mean[0][k]! * mean[1][k]!) / childArea;
			added += variance[k]! / childArea;
			uncertainty += (halfVariance[k]! / childArea) ** 2;
			const child = grow(
				`${cellId}:q${k}`,
				{
					uMin: k & 1 ? u : bounds.uMin,
					uMax: k & 1 ? bounds.uMax : u,
					vMin: k & 2 ? v : bounds.vMin,
					vMax: k & 2 ? bounds.vMax : v,
				},
				childArea,
				[0.25, 0.25, 0.25, 0.25],
				childSamples[k]!,
				depth - 1,
			);
			if (child) children.push(child);
		}
		return {
			cellId,
			gain: removed - Math.sqrt(uncertainty),
			rootVariance: added,
			children,
		};
	};

	const roots: { readonly cell: ReceiverCell; readonly node: SplitNode }[] = [];
	for (const cell of leaves) {
		const samples = byCell.get(cell.cellId);
		if (!samples) continue;
		yield;
		const node = grow(
			cell.cellId,
			cell.bounds,
			Math.max(1e-12, cell.coveredAreaM2),
			childFractions(cell),
			samples,
			WS6_MAX_SUPPORT_DEPTH - cell.depth,
		);
		if (node) roots.push({ cell, node });
	}

	/** Best net reduction below `node` at one price per added cell. */
	const prune = (node: SplitNode, price: number, chosen: string[]): number => {
		const mark = chosen.length;
		chosen.push(node.cellId);
		let value = node.gain - node.rootVariance / input.productionRoots - 3 * price;
		for (const child of node.children) value += prune(child, price, chosen);
		if (value > 0) return value;
		chosen.length = mark;
		return 0;
	};
	const pruneAll = (price: number): string[] => {
		const chosen: string[] = [];
		for (const { node } of roots) prune(node, price, chosen);
		return chosen;
	};
	yield;
	let chosen = pruneAll(0);
	const splitBudget = Math.max(0, Math.floor((input.maxLeaves - leaves.length) / 3));
	const capacityLimited = chosen.length > splitBudget;
	if (capacityLimited) {
		let high = 0;
		for (const { node } of roots) high = Math.max(high, prune(node, 0, []));
		let low = high * 1e-12;
		chosen = [];
		for (let step = 0; step < 40; step++) {
			yield;
			const price = Math.sqrt(low * high);
			const candidate = pruneAll(price);
			if (candidate.length <= splitBudget) {
				chosen = candidate;
				high = price;
			} else low = price;
		}
	}
	const splitCellIds = new Set(chosen);
	return {
		splitCellIds,
		splitBaseCells: roots.map(({ cell }) => cell).filter((cell) => splitCellIds.has(cell.cellId)),
		capacityLimited,
	};
}
