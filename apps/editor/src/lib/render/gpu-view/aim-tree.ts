/**
 * WS8 · where the bounces of the GPU view aim: a tree over the lit patches.
 *
 * Every patch keeps a short list of clusters of this tree, as finely cut as the light it gets from
 * them asks for, each with the light it should send as far as it is seen. The GPU makes the lists
 * (`wgsl/aim.ts`). A bounce chooses a cluster, and a patch of it by its power.
 */
import type { Vec3 } from '../atmosphere/types';
import type { PatchGeometry } from '../diffuse/patches';
import { drainSteps } from '../optics/cooperative';
import type { FlatSheet } from '../optics/flat-sheet';
import type { GuideTargets } from '../transport/broad-guide';
import { ENTRY_WORDS, type PackedScene } from './scene-pack';

/** Groups of four floats of one node. */
export const NODE_ROWS = 5;
/** Clusters a patch keeps: those it sees straight, and those it sees in panes. */
export const AIM_CUT = 64;
/** Groups of four words of a list with both kinds, and of one without panes. */
export const LIST_ROWS = { both: AIM_CUT, straight: AIM_CUT / 2 } as const;

/** More panes than this show no images to aim at; a list has ten bits for them. */
export const MOST_PANES = 1023;

const BINS = 12;

type Bounds = {
	readonly low: Vec3;
	readonly high: Vec3;
	/** All its normals lie within this cone. */
	readonly axis: Vec3;
	readonly cosine: number;
	readonly power: number;
};

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const each = (f: (k: 0 | 1 | 2) => number): Vec3 => [f(0), f(1), f(2)];
const angle = (cosine: number) => Math.acos(Math.max(-1, Math.min(1, cosine)));

function joinCones(a: Bounds, b: Bounds): Pick<Bounds, 'axis' | 'cosine'> {
	const [wideA, wideB, between] = [angle(a.cosine), angle(b.cosine), angle(dot(a.axis, b.axis))];
	if (Math.min(between + wideB, Math.PI) <= wideA) return a;
	if (Math.min(between + wideA, Math.PI) <= wideB) return b;
	const wide = (wideA + between + wideB) / 2;
	const [x, y] = [a.axis, b.axis];
	const w: Vec3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
	const length = Math.hypot(...w);
	if (wide >= Math.PI || length < 1e-12) return { axis: x, cosine: -1 };
	const [c, s] = [Math.cos(wide - wideA), Math.sin(wide - wideA) / length];
	const turned: Vec3 = [
		w[1] * x[2] - w[2] * x[1],
		w[2] * x[0] - w[0] * x[2],
		w[0] * x[1] - w[1] * x[0],
	];
	return { axis: each((k) => x[k] * c + turned[k] * s), cosine: Math.cos(wide) };
}
const join = (a: Bounds | null, b: Bounds | null): Bounds | null =>
	a && b
		? {
				...joinCones(a, b),
				low: each((k) => Math.min(a.low[k], b.low[k])),
				high: each((k) => Math.max(a.high[k], b.high[k])),
				power: a.power + b.power,
			}
		: (a ?? b);

/** Power times area times the solid angle its light covers: what a cluster costs to keep whole. */
function costOf(bounds: Bounds | null): number {
	if (!bounds) return 0;
	const { low, high, cosine, power } = bounds;
	const wide = angle(cosine);
	const reach = Math.min(wide + Math.PI / 2, Math.PI);
	const s = Math.sin(wide);
	const solid =
		2 * Math.PI * (1 - cosine) +
		(Math.PI / 2) * (2 * reach * s - Math.cos(wide - 2 * reach) - 2 * wide * s + cosine);
	const [x, y, z] = each((k) => high[k] - low[k]);
	return power * solid * (x * y + y * z + z * x);
}

export type AimTree = {
	/** Nodes from the root down, each before all of its first child and that before its second. */
	readonly nodes: Float32Array;
	/** The leaf of each patch, or −1 for one without light. */
	readonly leafOf: Int32Array;
};

type Lit = Pick<GuideTargets, 'count' | 'centres' | 'normals' | 'areas' | 'powers'>;

/**
 * A node: middle of its box + radius, half its size + power, cone, middle of its light + second
 * child, normal of its light + the node after its last. A leaf has −2 − patch for a child.
 */
export function* buildAimTreeSteps({
	count,
	centres,
	normals,
	areas,
	powers,
}: Lit): Generator<undefined, AimTree, undefined> {
	const ids: number[] = [];
	for (let i = 0; i < count; i++) if (powers[i]! > 0 && areas[i]! > 0) ids.push(i);
	const nodes = new Float32Array(Math.max(1, 2 * ids.length - 1) * NODE_ROWS * 4);
	const leafOf = new Int32Array(count).fill(-1);
	const centre = (i: number, k: number) => centres[3 * i + k]!;
	const leaves = new Map(
		ids.map((i): [number, Bounds] => {
			const axis = each((k) => normals[3 * i + k]!);
			const half = each(
				(k) => (Math.sqrt(areas[i]!) / 2) * Math.sqrt(Math.max(0, 1 - axis[k] ** 2)),
			);
			return [
				i,
				{
					low: each((k) => centre(i, k) - half[k]),
					high: each((k) => centre(i, k) + half[k]),
					axis,
					cosine: 1,
					power: powers[i]!,
				},
			];
		}),
	);
	const facing = (i: number) =>
		each((k) => Math.round(2 * normals[3 * i + k]!)).reduce((sum, v) => sum * 5 + v + 2, 0);

	/** The two parts to split patches into. */
	function split(list: readonly number[], whole: Bounds): [number[], number[]] {
		// Surfaces that face different ways send their light to different places.
		const ways = [...new Set(list.map(facing))].sort((a, b) => a - b);
		if (ways.length > 1) {
			const cut = ways[ways.length >> 1]!;
			return [list.filter((i) => facing(i) < cut), list.filter((i) => facing(i) >= cut)];
		}
		const size = each((k) => whole.high[k] - whole.low[k]);
		let best = Number.POSITIVE_INFINITY;
		let side: ((i: number) => boolean) | null = null;
		for (const k of [0, 1, 2] as const) {
			let [low, high] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
			for (const i of list) {
				low = Math.min(low, centre(i, k));
				high = Math.max(high, centre(i, k));
			}
			if (!(high > low)) continue;
			const binOf = (i: number) =>
				Math.min(BINS - 1, Math.floor((BINS * (centre(i, k) - low)) / (high - low)));
			const bins = new Array<Bounds | null>(BINS).fill(null);
			for (const i of list) bins[binOf(i)] = join(bins[binOf(i)]!, leaves.get(i)!);
			const thin = Math.max(...size) / size[k];
			const after = bins.slice();
			for (let b = BINS - 2; b >= 0; b--) after[b] = join(bins[b]!, after[b + 1]!);
			let before: Bounds | null = null;
			for (let b = 1; b < BINS; b++) {
				before = join(before, bins[b - 1]!);
				if (!before || !after[b]) continue;
				const cost = thin * (costOf(before) + costOf(after[b]!));
				if (cost < best) {
					best = cost;
					side = (i) => binOf(i) < b;
				}
			}
		}
		if (!side) return [list.slice(0, list.length >> 1), list.slice(list.length >> 1)];
		return [list.filter(side), list.filter((i) => !side(i))];
	}

	let used = 0;
	function* make(list: readonly number[]): Generator<undefined, void, undefined> {
		const at = used++;
		if (at % 64 === 0) yield;
		let whole: Bounds | null = null;
		const light: [number, number, number] = [0, 0, 0];
		const normal: [number, number, number] = [0, 0, 0];
		for (const i of list) {
			whole = join(whole, leaves.get(i)!);
			for (const k of [0, 1, 2] as const) {
				light[k] += powers[i]! * centre(i, k);
				normal[k] += powers[i]! * normals[3 * i + k]!;
			}
		}
		const { low, high, axis, cosine, power } = whole!;
		const half = each((k) => (high[k] - low[k]) / 2);
		let second = -2 - list[0]!;
		if (list.length === 1) leafOf[list[0]!] = at;
		else {
			const [a, b] = split(list, whole!);
			yield* make(a);
			second = used;
			yield* make(b);
		}
		nodes.set(
			[
				...each((k) => (low[k] + high[k]) / 2),
				Math.hypot(...half),
				...half,
				power,
				...axis,
				cosine,
				...each((k) => light[k] / power),
				second,
				...each((k) => normal[k] / power),
				used,
			],
			at * NODE_ROWS * 4,
		);
	}
	if (ids.length) yield* make(ids);
	return { nodes, leafOf };
}

/** The same in one go. */
export const buildAimTree = (lit: Lit): AimTree => drainSteps(buildAimTreeSteps(lit));

/** Both trees, then the two leaves of each patch. `patchLight` holds it, for it goes with the light. */
export function packAimTrees(ordinary: AimTree, caustic: AimTree | null) {
	const count = ordinary.leafOf.length;
	const trees = caustic ? [ordinary, caustic] : [ordinary];
	const leaves = new Float32Array(count * 4).fill(-1);
	trees.forEach(({ leafOf }, t) => {
		for (let i = 0; i < count; i++) leaves[4 * i + t] = leafOf[i]!;
	});
	return { ordinary: ordinary.nodes, caustic: caustic?.nodes ?? new Float32Array(0), leaves };
}

/**
 * What stays when the light changes: size and triangles of each patch, to aim at a point of it, and
 * the flat panes. The entries of a pane learn its number.
 */
export function packAimTargets(
	scene: PackedScene,
	patches: readonly PatchGeometry[],
	panes: readonly FlatSheet[],
) {
	const triangles = patches.reduce((sum, patch) => sum + patch.cdf.length, 0);
	const buffer = new ArrayBuffer((2 * patches.length + 3 * triangles + 4 * panes.length) * 16);
	const words = new Uint32Array(buffer);
	const floats = new Float32Array(buffer);
	let at = patches.length * 8;
	patches.forEach((patch, i) => {
		floats.set([...patch.centroid, patch.area, ...patch.normal], 8 * i);
		words[8 * i + 7] = at / 4;
		patch.cdf.forEach((until, t) => {
			for (let k = 0; k < 3; k++)
				floats.set(patch.triangles.subarray(9 * t + 3 * k, 9 * t + 3 * k + 3), at + 4 * k);
			// Rounding must not leave a way past the last.
			floats[at + 3] = t === patch.cdf.length - 1 ? 2 : until;
			at += 12;
		});
	});
	const panesAt = at / 4;
	panes.forEach(({ path, centre, normal, u, v }, i) => {
		floats.set([...centre, 0, ...normal, 0, ...u, 0, ...v, 0], at);
		at += 16;
		scene.entries.forEach((entry, e) => {
			if (entry.path === path) scene.geometry[scene.at.entries * 4 + ENTRY_WORDS * e + 32] = i + 1;
		});
	});
	return { words, panesAt };
}
