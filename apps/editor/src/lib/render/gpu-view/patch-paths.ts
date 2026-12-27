/**
 * WS8 · the caustic light of the patches, traced on the GPU: what `solveCaustic` does with helpers.
 *
 * The same paths by the same draws, but for where they aim. A patch with a path that the GPU cannot
 * settle is traced by the CPU, all of it.
 */
import type { OpticalScene } from '../optics/scene';
import { createBroadGuide, type GuideTargets } from '../transport/broad-guide';
import {
	gatherPatchesSteps,
	luminance,
	MORE_READINGS,
	PATCH_STREAMS,
	PATHS,
	READINGS,
	readingsWanted,
	type CausticPatches,
	type PatchPaths,
	type SolvedCaustic,
} from '../g4/caustic-closure';
import { PATCH_LINKS } from './wgsl/caustic';
import { patchPath, PATCH_PATH, PATCH_ROWS } from './wgsl/patches';

/** Traces paths of the list, and hands on the rows of each. False when it was stopped. */
export type PatchSweep = (
	mode: 1 | 2,
	seed: number,
	list: Uint32Array,
	read: (first: number, count: number, rows: Float32Array) => void,
) => Promise<boolean>;

const log2 = (n: number) => Math.ceil(Math.log2(n));

/** Paths `0 … of` of each patch. */
export function pathsOf(patches: readonly (readonly [number, number])[]): Uint32Array {
	const list = new Uint32Array(patches.reduce((sum, [, of]) => sum + of, 0));
	let at = 0;
	for (const [patch, of] of patches)
		for (let k = 0; k < of; k++) list[at++] = patchPath(patch, k, log2(of));
	return list;
}

export type GpuReadings = {
	readonly own: Float64Array;
	readonly exposed: Float64Array;
	/** Patches that are left to the CPU. */
	readonly undecided: ReadonlySet<number>;
	/** What turns the radiance of a patch into its exitance. */
	readonly factors: Float64Array;
};

/** What each patch sends out by itself. `shown` is the daylight of a cell by its number. */
export async function readPatches(
	count: number,
	sweep: PatchSweep,
	shown: ((cell: number) => ArrayLike<number> | null) | null,
): Promise<GpuReadings | null> {
	const own = new Float64Array(count * 3);
	const exposed = new Float64Array(count);
	const factors = new Float64Array(count);
	const undecided = new Set<number>();
	const seen = new Int32Array(count);
	const squares = new Float64Array(count);
	const run = (seed: number, patches: readonly (readonly [number, number])[]) => {
		const list = pathsOf(patches);
		return sweep(1, seed, list, (first, n, rows) => {
			for (let i = 0; i < n; i++) {
				const at = i * PATCH_ROWS * 4;
				const patch = list[first + i]! & 0xfffff;
				if (rows[at + 3] === PATCH_PATH.covered) continue;
				if (rows[at + 3] !== PATCH_PATH.good) undecided.add(patch);
				if (rows[at + 4]! > 0) factors[patch] = rows[at + 4]!;
				const cell = rows[at + 5]!;
				const daylight = cell < 0 ? null : shown?.(cell);
				const light = [0, 1, 2].map((c) => rows[at + c]! + (daylight?.[c] ?? 0));
				for (let c = 0; c < 3; c++) own[3 * patch + c]! += light[c]!;
				squares[patch]! += luminance(light) ** 2;
				seen[patch]!++;
			}
		});
	};
	const all = Array.from({ length: count }, (_, i): [number, number] => [i, READINGS]);
	if (!(await run(PATCH_STREAMS.read, all))) return null;
	const taken = new Int32Array(count).fill(READINGS);
	const more: [number, number][] = [];
	for (let i = 0; i < count; i++) {
		const wanted = readingsWanted(luminance(own, 3 * i), squares[i]!, seen[i]!);
		if (!wanted) continue;
		more.push([i, Math.min(MORE_READINGS, wanted)]);
		// The first ones chose how many more there are, so they do not count.
		own.fill(0, 3 * i, 3 * i + 3);
		seen[i] = 0;
		taken[i] = wanted;
	}
	if (more.length && !(await run(PATCH_STREAMS.more, more))) return null;
	for (let i = 0; i < count; i++) {
		exposed[i] = seen[i]! / taken[i]!;
		for (let c = 0; c < 3; c++) own[3 * i + c]! *= factors[i]! / Math.max(1, seen[i]!);
	}
	return { own, exposed, undecided, factors };
}

/** What the patches send each other, and the patches left to the CPU. */
export async function linkPatches(
	count: number,
	sweep: PatchSweep,
	{ exposed, factors }: GpuReadings,
): Promise<{ readonly found: PatchPaths; readonly undecided: ReadonlySet<number> } | null> {
	const more = new Float64Array(count * 3);
	const links = new Int32Array(count);
	const from: number[] = [];
	const weights: number[] = [];
	const undecided = new Set<number>();
	const list = pathsOf(
		Array.from({ length: count }, (_, i): [number, number] => [i, exposed[i] ? PATHS : 0]),
	);
	/** The paths of a patch come one after another; its weights wait for their number. */
	let current = -1;
	let landed = 0;
	let begun = 0;
	const finish = () => {
		if (current < 0) return;
		const scale = factors[current]! / Math.max(1, landed);
		for (let c = 0; c < 3; c++) more[3 * current + c]! *= scale;
		for (let i = 3 * begun; i < weights.length; i++) weights[i]! *= scale / Math.PI;
		links[current] = from.length - begun;
	};
	const sound = await sweep(2, PATCH_STREAMS.path, list, (first, n, rows) => {
		for (let i = 0; i < n; i++) {
			const at = i * PATCH_ROWS * 4;
			const patch = list[first + i]! & 0xfffff;
			if (patch !== current) {
				finish();
				current = patch;
				landed = 0;
				begun = from.length;
			}
			if (rows[at + 3] === PATCH_PATH.covered) continue;
			landed++;
			if (rows[at + 3] !== PATCH_PATH.good) undecided.add(patch);
			for (let c = 0; c < 3; c++) more[3 * patch + c]! += rows[at + c]!;
			for (let l = 0; l < Math.min(PATCH_LINKS, rows[at + 6]!); l++) {
				const o = at + 8 + 4 * l;
				from.push(rows[o + 3]!);
				weights.push(rows[o]!, rows[o + 1]!, rows[o + 2]!);
			}
		}
	});
	if (!sound) return null;
	finish();
	const found = { more, links, from: Int32Array.from(from), weights: Float64Array.from(weights) };
	return { found, undecided };
}

/** `found` in pieces, with other paths for some patches. */
function withPaths(found: PatchPaths, others: ReadonlyMap<number, PatchPaths>): PatchPaths[] {
	const pieces: PatchPaths[] = [];
	const count = found.links.length;
	let start = 0;
	let link = 0;
	const cut = (end: number) => {
		const until = found.links.subarray(start, end).reduce((sum, n) => sum + n, link);
		pieces.push({
			more: found.more.subarray(3 * start, 3 * end),
			links: found.links.subarray(start, end),
			from: found.from.subarray(link, until),
			weights: found.weights.subarray(3 * link, 3 * until),
		});
		link = until;
	};
	for (const patch of [...others.keys()].sort((a, b) => a - b)) {
		cut(patch);
		pieces.push(others.get(patch)!);
		link += found.links[patch]!;
		start = patch + 1;
	}
	cut(count);
	return pieces;
}

/** More patches than this share left to the CPU, and its helpers are the faster way. */
const MOST_UNDECIDED = 0.05;

/** The solution, or `null` when it was stopped or the CPU has to find it. */
export async function solvePatches(input: {
	readonly targets: GuideTargets;
	readonly patches: CausticPatches;
	readonly scene: OpticalScene;
	readonly sweep: PatchSweep;
	readonly shown: ((cell: number) => ArrayLike<number> | null) | null;
	/** Has the paths aim at patches of these powers. */
	readonly aim: (powers: Float64Array) => Promise<boolean>;
	/** Brings what the CPU needs to finish a patch itself; `false` when it cannot. */
	readonly here: () => Promise<boolean>;
	readonly due: () => boolean;
	readonly pause: () => Promise<boolean>;
}): Promise<SolvedCaustic | null> {
	const { targets, patches, scene, sweep, due, pause } = input;
	const { count, areas } = targets;
	const finish = async <T>(steps: Generator<void, T, void>): Promise<T | null> => {
		for (let step = steps.next(); ; step = steps.next()) {
			if (step.done) return step.value;
			if (due() && !(await pause())) return null;
		}
	};
	const read = await readPatches(count, sweep, input.shown);
	if (!read || read.undecided.size > MOST_UNDECIDED * count) return null;
	const { own, exposed } = read;
	if (read.undecided.size && !(await input.here())) return null;
	for (const i of read.undecided) {
		const block = await finish(patches.read(i, i + 1));
		if (!block) return null;
		own.set(block.own, 3 * i);
		exposed[i] = block.exposed[0]!;
		read.factors[i] = block.factors[0]!;
	}
	const powers = new Float64Array(count);
	for (let i = 0; i < count; i++)
		powers[i] = exposed[i]! * areas[i]! * Math.max(0, luminance(own, 3 * i));
	if (!(await input.aim(powers))) return null;
	const linked = await linkPatches(count, sweep, read);
	if (!linked || linked.undecided.size > MOST_UNDECIDED * count) return null;
	const others = new Map<number, PatchPaths>();
	if (linked.undecided.size) {
		if (!(await input.here())) return null;
		const guide = createBroadGuide({ ...targets, powers }, scene);
		for (const i of linked.undecided) {
			const block = await finish(patches.paths(i, i + 1, guide, exposed));
			if (!block) return null;
			others.set(i, block);
		}
	}
	return finish(gatherPatchesSteps(targets, own, exposed, withPaths(linked.found, others), scene));
}
