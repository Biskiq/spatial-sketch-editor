/**
 * D2 · residual dipole refinement of the constructive bottom.
 *
 * A room aggregate cannot represent a zero-sum alcove mode; the constructive arm
 * refines only where one is measured, and only when both sides hold enough area and
 * the split explains most of the aggregate's variance.
 */
import { MAX_COARSE, aggregateLinks, type Hierarchy, type Level } from './hierarchy';
import type { FineGraph } from './graph';

/**
 * Split a constructive aggregate at a resolvable signed residual dipole: remove the
 * area-weighted mean, then split along the sign of the remaining residual when both
 * sides hold enough area and the split explains most of the group's variance. This
 * is the six-room counterexample made physical: a room aggregate cannot represent a
 * zero-sum alcove mode, so the constructive hierarchy refines where one is measured.
 */
export function splitDipoles(
	graph: FineGraph,
	hierarchy: Hierarchy,
	residual: Float64Array,
	minimumFraction = 0.1,
): { splits: number } {
	const level = hierarchy.levels[hierarchy.levels.length - 1];
	if (hierarchy.arm !== 'constructive' || !hierarchy.usable || !level) return { splits: 0 };
	const inside = new Set<number>();
	const connected = (list: readonly number[]) => {
		inside.clear();
		for (const i of list) inside.add(i);
		const start = list[0]!;
		const seen = new Set<number>([start]);
		const stack = [start];
		while (stack.length) {
			const i = stack.pop()!;
			for (let e = graph.ptr[i]!; e < graph.ptr[i + 1]!; e++) {
				const j = graph.col[e]!;
				if (!inside.has(j) || seen.has(j)) continue;
				seen.add(j);
				stack.push(j);
			}
		}
		return seen.size === list.length;
	};
	const count = level.count;
	const members: number[][] = Array.from({ length: count }, (_, g) => [...level.members[g]!]);
	let next = count;
	let splits = 0;
	for (let g = 0; g < count; g++) {
		const list = members[g]!;
		if (list.length < 4) continue;
		const total = list.reduce((sum, i) => sum + graph.area[i]!, 0);
		if (!(total > 0)) continue;
		const value = (i: number) => residual[i * 3]! + residual[i * 3 + 1]! + residual[i * 3 + 2]!;
		const mean = list.reduce((sum, i) => sum + graph.area[i]! * value(i), 0) / total;
		let variance = 0;
		let positiveArea = 0;
		let negativeArea = 0;
		let positiveSum = 0;
		let negativeSum = 0;
		const halves: number[][] = [[], []];
		for (const i of list) {
			const delta = value(i) - mean;
			variance += graph.area[i]! * delta * delta;
			if (delta >= 0) {
				halves[0]!.push(i);
				positiveArea += graph.area[i]!;
				positiveSum += graph.area[i]! * delta;
			} else {
				halves[1]!.push(i);
				negativeArea += graph.area[i]!;
				negativeSum += graph.area[i]! * delta;
			}
		}
		if (!(variance > 0) || !halves[0]!.length || !halves[1]!.length) continue;
		if (Math.min(positiveArea, negativeArea) < minimumFraction * total) continue;
		// Between-half variance of the zero-sum mode, over the total variance. The
		// sums are already deviations from the area mean, so the group means are
		// compared with zero, not with `mean` a second time.
		const meanPositive = positiveSum / positiveArea;
		const meanNegative = negativeSum / negativeArea;
		const between = positiveArea * meanPositive ** 2 + negativeArea * meanNegative ** 2;
		if (between < 0.5 * variance) continue;
		// Both halves must stay connected aggregates under verified geometry.
		if (!connected(halves[0]!) || !connected(halves[1]!)) continue;
		members[g] = halves[0]!;
		members[next] = halves[1]!;
		next++;
		splits++;
	}
	if (!splits) return { splits: 0 };
	const pool = new Int32Array(graph.n);
	const areas = new Float64Array(next);
	const centroids = new Float64Array(3 * next);
	const normals = new Float64Array(3 * next);
	const seeds: string[] = Array.from({ length: next }, () => '');
	for (let g = 0; g < next; g++) {
		const list = members[g] ?? [];
		if (!list.length) continue;
		areas[g] = list.reduce((sum, i) => sum + graph.area[i]!, 0);
		seeds[g] = graph.role[list[0]!] ?? graph.path[list[0]!] ?? '';
		for (const i of list) {
			pool[i] = g;
			for (let k = 0; k < 3; k++) {
				centroids[g * 3 + k]! += graph.centroid[i * 3 + k]! * graph.area[i]!;
				normals[g * 3 + k]! += graph.normal[i * 3 + k]! * graph.area[i]!;
			}
		}
		if (areas[g]! > 0) for (let k = 0; k < 3; k++) centroids[g * 3 + k]! /= areas[g]!;
		const length = Math.hypot(normals[g * 3]!, normals[g * 3 + 1]!, normals[g * 3 + 2]!);
		if (length > 0) for (let k = 0; k < 3; k++) normals[g * 3 + k]! /= length;
	}
	level.finePool = pool;
	level.count = next;
	level.area = areas;
	level.centroid = centroids;
	level.normal = normals;
	level.seed = seeds;
	level.members = members.map((list) => Int32Array.from(list));
	const links = aggregateLinks(graph, level);
	level.ptr = links.ptr;
	level.col = links.col;
	level.exchange = links.exchange;
	hierarchy.bottom = level;
	hierarchy.counts.coarse = next;
	hierarchy.counts.links = hierarchy.levels.reduce((sum, l) => sum + l.col.length / 2, 0);
	// A split may push the bottom past the dense bound; the cycle then falls back.
	hierarchy.usable = hierarchy.usable && next <= MAX_COARSE;
	hierarchy.bytes += splits * 64;
	hierarchy.dipoles += splits;
	return { splits };
}

/** A deep copy of the partition, so a dipole split never mutates a retained one. */
export function cloneHierarchy(hierarchy: Hierarchy): Hierarchy {
	const clone = (level: Level): Level => ({
		finePool: Int32Array.from(level.finePool),
		count: level.count,
		area: Float64Array.from(level.area),
		centroid: Float64Array.from(level.centroid),
		normal: Float64Array.from(level.normal),
		seed: [...level.seed],
		members: level.members.map((list) => Int32Array.from(list)),
		ptr: Int32Array.from(level.ptr),
		col: Int32Array.from(level.col),
		exchange: Float64Array.from(level.exchange),
	});
	const levels = hierarchy.levels.map(clone);
	return {
		...hierarchy,
		levels,
		bottom: levels.length ? levels[levels.length - 1]! : clone(hierarchy.bottom),
	};
}
