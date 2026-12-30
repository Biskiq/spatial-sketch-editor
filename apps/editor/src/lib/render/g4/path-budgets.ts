/**
 * G4 WS9 · paths budgeted for each source and glass object.
 *
 * A source's roots repeat in cycles. In each cycle a fixed number of roots start anywhere, a fixed
 * number aim at each target box, and the rest stay idle: they trace nothing and count as zero. With
 * `n0` general roots of density `p` and `n_b` aimed at box `b` with density `g_b`, a path weighs
 * `1 / (n0·p + Σ n_b·g_b)`, which is unbiased. A new pane takes idle roots, so it changes only
 * the paths that meet it.
 *
 * For that, a path draws from numbers named by what it aims at and its place there, never by the
 * scene or by its ordinal. They are 32-bit integers, which a shader repeats exactly.
 */
import { hashed } from '../transport/random';
import type { RootRandomStream } from './forward-rng';
import { hashWords128 } from './measure-stage';
import { bounceDimension, launchDimension } from './random-coordinates';

/** Slots of one cycle in production; the roots of a replicate are always whole cycles. */
export const PATH_CYCLE = 4096;
const GENERAL_SHARE = 1 / 4;

/** The aims of the solve before stay while they leave at most this much more noise than the best. */
const KEPT_AIMS_NOISE = 1.25;

export type PathBudget = {
	/** Names the numbers drawn, so that pilots and production never share any. */
	readonly stream: string;
	readonly cycle: number;
	/** Slots of roots that start anywhere. */
	readonly general: number;
	/** Slots aimed at each box, in the order of the launch guide. */
	readonly aimed: readonly number[];
};

export type PathAim = {
	/** Box in the launch guide, or -1 for a root that starts anywhere. */
	readonly box: number;
	/** Place among all roots of this replicate with the same aim. */
	readonly index: number;
};

const powerBelow = (value: number) => 2 ** Math.floor(Math.log2(value));
const whole = (value: number) => Number.isSafeInteger(value) && value >= 0;

export function validPathBudget({ stream, cycle, general, aimed }: PathBudget): boolean {
	return (
		stream.length > 0 &&
		whole(cycle) &&
		whole(general) &&
		general > 0 &&
		aimed.every(whole) &&
		aimed.reduce((sum, slots) => sum + slots, general) <= cycle
	);
}

/** The same slots for every box; `null` when there are more boxes than slots. */
export function evenPathBudget(stream: string, cycle: number, boxes: number): PathBudget | null {
	const general = boxes ? cycle * GENERAL_SHARE : cycle;
	const each = boxes ? powerBelow((cycle - general) / boxes) : 0;
	if (boxes && each < 1) return null;
	return { stream, cycle, general, aimed: new Array<number>(boxes).fill(each) };
}

/** What a root of this ordinal aims at; `null` when it stays idle. Roots of one aim lie together. */
export function pathAim(budget: PathBudget, ordinal: number): PathAim | null {
	const { cycle, general, aimed } = budget;
	const turn = Math.floor(ordinal / cycle);
	let slot = ordinal % cycle;
	if (slot < general) return { box: -1, index: turn * general + slot };
	slot -= general;
	for (let box = 0; box < aimed.length; box++) {
		const slots = aimed[box]!;
		if (slot < slots) return { box, index: turn * slots + slot };
		slot -= slots;
	}
	return null;
}

const SHARES = new WeakMap<PathBudget, readonly number[]>();
/** The share of the roots that each aim has: general first, then every box. */
export function pathShares(budget: PathBudget): readonly number[] {
	let shares = SHARES.get(budget);
	if (!shares) {
		shares = [budget.general, ...budget.aimed].map((slots) => slots / budget.cycle);
		SHARES.set(budget, shares);
	}
	return shares;
}

/** A budget as a plan keeps it: boxes by name, since a guide only orders them. */
export type PlannedAims = Pick<PathBudget, 'stream' | 'general'> & {
	readonly aimed: readonly (readonly [occurrence: string, slots: number])[];
};

export function plannedAims(budget: PathBudget, occurrences: readonly string[]): PlannedAims {
	return {
		stream: budget.stream,
		general: budget.general,
		aimed: budget.aimed.map((slots, i) => [occurrences[i]!, slots] as const),
	};
}

/** `null` when the plan was made for other boxes. */
export function budgetOfAims(
	{ stream, general, aimed }: PlannedAims,
	occurrences: readonly string[],
): PathBudget | null {
	const slots = new Map(aimed);
	if (aimed.length !== occurrences.length || !occurrences.every((id) => slots.has(id))) return null;
	return { stream, cycle: PATH_CYCLE, general, aimed: occurrences.map((id) => slots.get(id)!) };
}

export function validPlannedAims(aims: PlannedAims): boolean {
	const ids = new Set(aims.aimed.map(([id]) => id));
	return (
		ids.size === aims.aimed.length &&
		validPathBudget({ ...aims, cycle: PATH_CYCLE, aimed: aims.aimed.map(([, slots]) => slots) })
	);
}

export type AimEvidence = {
	/** Sum of the squared field noise of the roots with this aim. */
	readonly noise: number;
	/** Mean work of one such root. */
	readonly work: number;
};

/**
 * An even share for every box, and what is left of the cycle where it removes the most noise for the
 * work, from a pilot with `pilot` slots. No box gets less than even: a pilot sees too little of rare
 * bright paths to tell where they are missing. Counts are powers of two, so small changes in the
 * evidence leave them, and with them the paths, as they were.
 */
export function choosePathBudget(input: {
	readonly stream: string;
	readonly pilot: PathBudget;
	/** General first, then every box. */
	readonly evidence: readonly AimEvidence[];
	/** The budget of the solve before. Its paths need no tracing where nothing changed. */
	readonly before?: PathBudget | null;
	/** Boxes whose primary light is already gathered or analytically excluded (keep >0 MIS floor). */
	readonly deprioritized?: readonly boolean[];
	/** Boxes whose caster was sparse in the pilot and benefit from additional aimed slots. */
	readonly sparse?: readonly boolean[];
}): { readonly budget: PathBudget; readonly noiseRatio: number } | null {
	const { stream, pilot, evidence, deprioritized, sparse } = input;
	const boxes = pilot.aimed.length;
	const even = evenPathBudget(stream, PATH_CYCLE, boxes);
	if (!even || evidence.length !== boxes + 1) return null;
	const scale = PATH_CYCLE / pilot.cycle;
	/** Noise of an aim times its slots. */
	const load = evidence.map(
		({ noise }, i) => noise * (i ? pilot.aimed[i - 1]! : pilot.general) * scale,
	);
	const slots = evidence.map((_, i) => {
		if (i === 0) return even.general;
		const base = even.aimed[i - 1]!;
		return deprioritized?.[i - 1] ? Math.min(base, 32) : base;
	});
	let free = PATH_CYCLE - slots.reduce((sum, count) => sum + count, 0);
	// Phase 1: reinforce pilot-sparse active casters (smallest slot count first, up to 1024/cycle)
	// before purely noise-driven allocation, while keeping every box a power of two.
	if (sparse) {
		for (;;) {
			let next = -1;
			let minSlots = Infinity;
			for (let i = 1; i < slots.length; i++) {
				if (!sparse[i - 1] || deprioritized?.[i - 1]) continue;
				const s = slots[i]!;
				if (s >= 1024 || s > free) continue;
				if (s < minSlots) {
					minSlots = s;
					next = i;
				}
			}
			if (next < 0) break;
			free -= slots[next]!;
			slots[next]! *= 2;
		}
	}
	// Phase 2: allocate remaining slots where they remove the most field noise per unit work.
	for (;;) {
		let next = -1;
		let bestRate = 0;
		for (let i = 0; i < slots.length; i++) {
			if (slots[i]! > free) continue;
			const rate = load[i]! / (slots[i]! ** 2 * Math.max(1, evidence[i]!.work));
			if (rate > bestRate) [next, bestRate] = [i, rate];
		}
		if (next < 0) break;
		free -= slots[next]!;
		slots[next]! *= 2;
	}
	const piloted = evidence.reduce((sum, { noise }) => sum + noise, 0);
	const noiseOf = ({ general, aimed }: PathBudget) =>
		load.reduce((sum, value, i) => sum + value / (i ? aimed[i - 1]! : general), 0);
	const best = { stream, cycle: PATH_CYCLE, general: slots[0]!, aimed: slots.slice(1) };
	const { before } = input;
	const keep =
		before?.stream === stream &&
		before.cycle === PATH_CYCLE &&
		before.aimed.length === boxes &&
		before.general > 0 &&
		before.aimed.every((count) => count > 0) &&
		noiseOf(before) <= KEPT_AIMS_NOISE * noiseOf(best);
	const budget = keep ? before : best;
	return { budget, noiseRatio: piloted > 0 ? noiseOf(budget) / piloted : 1 };
}

/** First two words of every number drawn by the roots of one aim. */
export function pathSeed(
	stream: string,
	sourceId: string,
	replicateId: string,
	/** `''` for roots that start anywhere. */
	occurrence: string,
): readonly [number, number] {
	const [first, second] = hashWords128(
		JSON.stringify(['g4-path/v2', stream, sourceId, replicateId, occurrence]),
	);
	return [first, second];
}

/** The numbers of path `index` of an aim. */
export function pathDraws(
	seed: readonly [number, number],
	index: number,
	root: { readonly replicateId: string; readonly ordinal: number },
): RootRandomStream {
	const a = hashed(seed[0] ^ hashed(index));
	const b = hashed(seed[1] ^ hashed(index + 0x9e3779b9));
	const draw = (dimension: number, lane: number, attempt: number, splits: readonly number[]) => {
		let word = hashed(a ^ hashed(b ^ hashed(dimension + 0x2545f491)));
		if (lane || attempt || splits.length)
			for (const part of [lane, attempt, ...splits])
				word = hashed(word ^ hashed(part + 0x632be5ab));
		return word / 4294967296;
	};
	return {
		...root,
		launch: (slot, lane = 0, attempt = 0) => draw(launchDimension(slot), lane, attempt, []),
		bounce: (bounce, slot, { lane = 0, splitAncestry = [], rejectionAttempt = 0 } = {}) =>
			draw(bounceDimension(bounce, slot), lane, rejectionAttempt, splitAncestry),
	};
}
