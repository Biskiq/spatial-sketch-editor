/**
 * G4 C1e · whether what the device solve proves holds, asked of made-up exchanges that it is free to
 * get wrong: far weak links, dark rows, light of both signs, rows that see nothing, rows that lose
 * almost nothing. The reference owes nothing to any solver of the renderer: elimination in 64 bits of
 * the operator in 64 bits, whose areas the device holds rounded to 32, with what patches pass on and
 * what comes to them not rounded either.
 */
import { balanceSteps, exchanged, type BalanceInput } from '$lib/render/diffuse/balance';
import { WEIGHT_STEP } from '$lib/render/diffuse/exchange';
import { type Assemble, keepLinks, type KeptLinks, type LinkRows } from '$lib/render/diffuse/kept-links';
import type { RaySums } from '$lib/render/diffuse/resident-rays';
import { Pacer } from '$lib/render/diffuse/pacer';
import { drainSteps } from '$lib/render/optics/cooperative';
import { openDevice, USAGE, type GpuBuffer, type GpuDevice } from '$lib/render/gpu-view/device';
import {
	assembleLinks,
	type LinkBuffers,
	openOperatorKernels,
	solveLinks,
	SOLVE_VECTORS,
	type OperatorScope,
} from '$lib/render/gpu-photons/resident-operator';

type Exchange = {
	readonly n: number;
	/** Areas that two patches exchange, the lower first. */
	readonly links: readonly (readonly [number, number, number])[];
	/** What a patch passes on over its area, and what comes to it, three colours each. */
	readonly passes: Float64Array;
	readonly b: Float64Array;
};
export type Certified = {
	readonly name: string;
	/** `null` where no weight shrinks, which a lossless exchange must come to. */
	readonly solved: null | {
		readonly settled: boolean;
		readonly steps: number;
		readonly q: number;
		readonly bound: number;
		/** Greatest error against the reference, and that where the reference is not greatest. */
		readonly error: number;
		readonly peak: number;
		/** Greatest error of a row over what the tolerance allows its own light, or the dim floor. */
		readonly worstRow: number;
		/** Over the rows that the source does not see: greatest error and greatest light. */
		readonly remoteError: number;
		readonly remotePeak: number;
	};
};

let seed = 1;
const random = () => (seed = (Math.imul(seed, 48271) >>> 0) % 2147483647) / 2147483647;

/** Rows along a chain, each tied to its neighbours and to a few others; `give` is what a row gives. */
function chain(n: number, degree: number, give: (i: number) => number, reach: number) {
	const links: [number, number, number][] = [];
	const seen = new Set<number>();
	for (let i = 0; i < n; i++)
		for (let k = 0; k < degree; k++) {
			const j = Math.min(n - 1, i + 1 + Math.floor(random() * reach));
			if (j === i || seen.has(i * n + j)) continue;
			seen.add(i * n + j);
			links.push([i, j, 0.1 + random()]);
		}
	// What a patch gives over must not exceed its area, which here is what `give` says it gives.
	const sum = new Float64Array(n);
	for (const [i, j, a] of links) {
		sum[i]! += a;
		sum[j]! += a;
	}
	const scale = Array.from({ length: n }, (_, i) => (sum[i]! > 0 ? Math.min(1, give(i) / sum[i]!) : 1));
	return links.map(([i, j, a]) => [i, j, a * Math.min(scale[i]!, scale[j]!)] as const);
}
function exchange(
	n: number,
	degree: number,
	{
		send = () => 0.6,
		source = () => 1,
		reach = 8,
	}: {
		send?: (i: number, c: number) => number;
		source?: (i: number, c: number) => number;
		reach?: number;
	},
): Exchange {
	const links = chain(n, degree, () => 1, reach);
	return {
		n,
		links,
		passes: Float64Array.from({ length: 3 * n }, (_, k) => send(Math.floor(k / 3), k % 3)),
		b: Float64Array.from({ length: 3 * n }, (_, k) => source(Math.floor(k / 3), k % 3)),
	};
}

const EXCHANGES: Record<string, () => Exchange> = {
	'a source at one end': () => exchange(300, 2, { source: (i) => (i < 3 ? 1e5 : 0), reach: 3 }),
	'dark but for one patch': () => exchange(200, 3, { source: (i) => (i === 7 ? 1 : 0) }),
	'light of both signs': () =>
		exchange(200, 4, { source: (i, c) => (i % 11 === 3 ? [1, 0.4, -0.2][c]! * 100 : 0) }),
	'both signs that all but cancel': () =>
		exchange(64, 6, { source: (i) => (i % 2 ? -1 : 1) * 1e4 + 1e-2 }),
	'rows that see nothing': () => {
		const made = exchange(120, 3, {});
		return { ...made, links: made.links.filter(([i, j]) => i % 5 && j % 5) };
	},
	'rows of many links': () => exchange(400, 300, { reach: 399 }),
	'ten orders of light': () => exchange(200, 3, { source: (i) => 10 ** (i % 11) * 1e-5 }),
	'loses very little': () => exchange(100, 4, { send: () => 0.995 }),
	// Two rooms with a slit between: the far one is dim by what the slit lets by.
	'a dim room behind a slit': () => {
		const made = exchange(200, 4, { source: (i) => (i < 5 ? 1e4 : 0) });
		const links = made.links.filter(([i, j]) => i < 100 === j < 100);
		return { ...made, links: [...links, [99, 100, 1e-4] as const] };
	},
	// A ring in which every row gives all it has to two others, and passes all of it on.
	'loses nothing': () => ({
		n: 100,
		links: Array.from({ length: 100 }, (_, i) => [i, (i + 1) % 100, 0.5] as const).map(
			([i, j, gives]) => [Math.min(i, j), Math.max(i, j), gives] as const,
		),
		passes: new Float64Array(300).fill(1),
		b: new Float64Array(300).fill(1),
	}),
};

/** Elimination with partial pivots, one colour. */
function exactly({ n, links, passes, b }: Exchange, c: number): Float64Array {
	const a = Array.from({ length: n }, (_, i) => {
		const row = new Float64Array(n + 1);
		row[i] = 1;
		row[n] = b[3 * i + c]!;
		return row;
	});
	for (const [i, j, gives] of links) {
		a[i]![j]! -= passes[3 * i + c]! * gives;
		a[j]![i]! -= passes[3 * j + c]! * gives;
	}
	for (let col = 0; col < n; col++) {
		let pivot = col;
		for (let r = col + 1; r < n; r++)
			if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
		[a[col], a[pivot]] = [a[pivot]!, a[col]!];
		const top = a[col]!;
		for (let r = col + 1; r < n; r++) {
			const by = a[r]![col]! / top[col]!;
			if (by) for (let k = col; k <= n; k++) a[r]![k]! -= by * top[k]!;
		}
	}
	const x = new Float64Array(n);
	for (let i = n - 1; i >= 0; i--) {
		let left = a[i]![n]!;
		for (let k = i + 1; k < n; k++) left -= a[i]![k]! * x[k]!;
		x[i] = left / a[i]![i]!;
	}
	return x;
}

function scope(device: GpuDevice, made: GpuBuffer[]): OperatorScope {
	const make = async (sizes: readonly number[], usage = USAGE.storage | USAGE.from | USAGE.to) =>
		sizes.map((size) => {
			const buffer = device.createBuffer({ size: Math.max(16, size), usage });
			made.push(buffer);
			return buffer;
		});
	return {
		objects: [],
		make,
		async filled(...data) {
			const buffers = await make(data.map((one) => one.byteLength));
			for (const [i, one] of data.entries()) device.queue.writeBuffer(buffers[i]!, 0, one);
			return buffers;
		},
		async read(from, bytes, at = 0) {
			const [to] = await make([bytes], USAGE.read | USAGE.to);
			const encoder = device.createCommandEncoder();
			encoder.copyBufferToBuffer(from, at, to!, 0, bytes);
			device.queue.submit([encoder.finish()]);
			await to!.mapAsync(1, 0, bytes);
			const read = to!.getMappedRange(0, bytes).slice(0);
			to!.unmap();
			return read;
		},
	};
}

export async function certified(tolerance: number): Promise<Certified[]> {
	const device = (await openDevice())!;
	const kernels = await openOperatorKernels(device);
	const out: Certified[] = [];
	for (const [name, make] of Object.entries(EXCHANGES)) {
		seed = 1;
		const asked = make();
		const { n, passes, b } = asked;
		const both = asked.links
			.flatMap(([i, j, gives]) => [
				[i, j, gives],
				[j, i, gives],
			])
			.sort((a, c) => a[0]! - c[0]! || a[1]! - c[1]!);
		const rows = new Uint32Array(n + 1);
		const pairs = new Uint32Array(2 * both.length);
		const gives = new Float32Array(4 * both.length);
		for (const [e, [i, j, area]] of both.entries()) {
			rows[i! + 1]!++;
			pairs.set([i!, j!], 2 * e);
			gives.set([area!, area!, area!], 4 * e);
		}
		for (let i = 0; i < n; i++) rows[i + 1]! += rows[i]!;
		const made: GpuBuffer[] = [];
		const own = scope(device, made);
		const [rowsB, pairsB, givesB] = await own.filled(rows, pairs, gives);
		// The areas are rounded to 32 bits, and no balance was asked for.
		const [room] = await own.filled(new Float32Array(4 * n).fill(6e-8));
		const [v, stats] = await own.make([16 * SOLVE_VECTORS * n, 32]);
		const found = await solveLinks(
			device,
			kernels,
			own,
			{ patches: n, count: both.length, rows: rowsB!, pairs: pairsB!, gives: givesB!, room: room! },
			{ v: v!, stats: stats!, weighed: null },
			{ passes, b, x0: null, grey: false, tolerance, checkpoint: async () => {} },
		);
		let solved: Certified['solved'] = null;
		if (found) {
			const near = new Uint8Array(n);
			for (const [i, j] of both)
				if (b[3 * j!] || b[3 * j! + 1] || b[3 * j! + 2]) near[i!] = 1;
			let [error, peak, remoteError, remotePeak, worstRow] = [0, 0, 0, 0, 0];
			const solutions = [0, 1, 2].map((c) => exactly(asked, c));
			const floor = 1e-6 * Math.max(...solutions.flatMap((one) => Array.from(one, Math.abs)));
			for (let c = 0; c < 3; c++) {
				const exact = solutions[c]!;
				for (let i = 0; i < n; i++) {
					const off = Math.abs(found.x[3 * i + c]! - exact[i]!);
					error = Math.max(error, off);
					peak = Math.max(peak, Math.abs(exact[i]!));
					worstRow = Math.max(worstRow, off / (tolerance * Math.max(Math.abs(exact[i]!), floor)));
					if (near[i]) continue;
					remoteError = Math.max(remoteError, off);
					remotePeak = Math.max(remotePeak, Math.abs(exact[i]!));
				}
			}
			const { settled, steps, q, bound } = found;
			solved = { settled, steps, q, bound, error, peak, worstRow, remoteError, remotePeak };
		}
		for (const buffer of made) buffer.destroy();
		out.push({ name, solved });
	}
	device.destroy?.();
	return out;
}

export type Retained = {
	readonly name: string;
	/** Rows that were put together anew and that were solved, and how many of either an edit should take. */
	readonly assembled: number;
	readonly solved: number;
	readonly changed: number;
	/** Numbers of the rows and links that are not, bit for bit, those of an assembly afresh. */
	readonly differ: number;
	/** How far the light is from that of a solve afresh, and how far both may be together. */
	readonly apart: number;
	readonly bound: number;
	readonly links: number;
};
/** A part of the exchange: its patches by name, what each of them met, and how much light comes to them. */
type Part = {
	readonly names: readonly string[];
	readonly sums: readonly RaySums[];
	readonly light: number;
};
/** Places of patches, which last for as long as the patch does. */
const seats = new Map<string, number>();
const seatOf = (name: string) => seats.get(name) ?? (seats.set(name, seats.size), seats.size - 1);
type Runs = readonly (readonly [from: number, to: number, steps: number])[];
/** The same runs of the same names have the very same sums, as rays that stay have. */
const madeSums = new Map<string, RaySums>();
function partOf(name: string, size: number, runs: Runs, light = 1): Part {
	const names = Array.from({ length: size }, (_, i) => `${name}:${i}`);
	const own = names.map(() => new Map<number, number>());
	for (const [i, j, steps] of runs) own[i]!.set(seatOf(names[j]!), (own[i]!.get(seatOf(names[j]!)) ?? 0) + steps);
	const sums = own.map((hits, i): RaySums => {
		const key = `${names[i]} ${JSON.stringify([...hits])}`;
		let one = madeSums.get(key);
		if (!one) {
			const [to, steps] = [Uint32Array.from(hits.keys()), Uint32Array.from(hits.values())];
			one = { accepted: 1, uncertain: 0, lost: 0, seats: to, hits: steps, through: steps, open: new Uint32Array(8), dimmed: [] };
			madeSums.set(key, one);
		}
		return one;
	});
	return { names, sums, light };
}
function mixed(size: number, from: number): Runs {
	seed = from;
	const runs: [number, number, number][] = [];
	for (let i = 0; i < size; i++)
		for (let k = 1; k <= 4; k++) {
			// Rows of unlike weight, so that scaling has work to do.
			const j = (i + (k === 1 ? 1 : 2 + Math.floor(random() * 9))) % size;
			if (i !== j) runs.push([i, j, 1 + Math.floor(random() * 4000)], [j, i, 1 + Math.floor(random() * 4000)]);
		}
	return runs;
}

/** A step of weight stands for one 4096th of an area. */
const EVEN = (n: number) => ({ covered: new Float64Array(n).fill(1), shares: new Float64Array(n).fill(1 / (4096 * WEIGHT_STEP)) });

/**
 * Whether parts that an edit leaves alone keep their links and their light, take no work, and still
 * come, bit for bit, to what an assembly afresh comes to. The parts share nothing; an edit changes
 * one, removes one or adds one, which moves the patches of those after it.
 */
export async function retained(): Promise<Retained[]> {
	const device = (await openDevice())!;
	const kernels = await openOperatorKernels(device);
	const made: GpuBuffer[] = [];
	const own = scope(device, made);
	const [points, ways, rays, odds] = await own.make([16, 16, 16, 16]);
	const now = async () => {};
	/** Rows that the device put together. */
	let assembled = 0;
	/** As `ResidentRays.links` does it, from sums that no rays stand behind. */
	const assembler =
		(from: LinkRows): Assemble =>
		async (only) => {
			assembled += only.length;
			const rowOf = new Map([...only].map((patch, row) => [patch, row]));
			const dimmed: number[] = [];
			for (const [row, patch] of only.entries())
				for (const { seats: to, hits } of from.sums[patch]!)
					for (const [k, seat] of to.entries()) dimmed.push(row, rowOf.get(from.patchAt[seat]!)!, hits[k]!, hits[k]!, hits[k]!);
			const out = await assembleLinks(
				device,
				kernels,
				scope(device, made),
				own,
				() => {
					// Closed as the renderer closes them, so that what is used after that shows here.
					const mine: GpuBuffer[] = [];
					return { ...scope(device, mine), close: () => mine.forEach((buffer) => buffer.destroy()) };
				},
				{
					list: new Uint32Array(4),
					chunks: 0,
					airs: 0,
					patchAt: new Uint32Array(Math.max(4, only.length)),
					...EVEN(only.length),
					dimmed: Uint32Array.from(dimmed),
					most: Math.max(1, dimmed.length / 5),
					held: { points: points!, ways: ways!, rays: rays!, odds: odds! },
				},
				now,
			);
			if (!out) return null;
			const { links, ...rest } = out;
			const [v, stats] = await own.make([16 * SOLVE_VECTORS * only.length, 32]);
			const memory = { v: v!, stats: stats!, weighed: null };
			return {
				...rest,
				held: {
					there: () => true,
					join: () => {},
					rows: async () => ({
						ends: new Uint32Array(await own.read(links.pairs, 8 * Math.max(1, links.count))).subarray(0, 2 * links.count),
						gives: new Float32Array(await own.read(links.gives, 16 * Math.max(1, links.count))).subarray(0, 4 * links.count),
						off: new Float32Array(await own.read(links.room, 16 * links.patches)),
					}),
					solve: (asked) => solveLinks(device, kernels, scope(device, made), links, memory, asked),
				},
			};
		};
	async function assemble(parts: readonly Part[], earlier: readonly KeptLinks[]) {
		const names = parts.flatMap((one) => one.names);
		const n = names.length;
		const patchAt = new Int32Array(seats.size).fill(-1);
		for (const [i, name] of names.entries()) patchAt[seatOf(name)] = i;
		const from: LinkRows = { names, ...EVEN(n), sums: parts.flatMap((one) => one.sums.map((sums) => [sums])), patchAt, fog: undefined };
		assembled = 0;
		const kept = (await keepLinks(from, earlier, assembler(from)))!;
		const mine = assembled;
		// Each patch passes on half of what comes to it; the first of a part is lit.
		const passes = Float64Array.from({ length: 3 * n }, (_, k) => 0.5 / Math.max(1e-3, kept.links.rows[12 * Math.floor(k / 3) + (k % 3)]!));
		const b = Float64Array.from(parts.flatMap(({ names, light }) => names.flatMap((_, i) => (i ? [0, 0, 0] : [light, light, light]))));
		const found = (await kept.links.held.solve({ passes, b, x0: null, grey: false, tolerance: 1e-3, checkpoint: now }))!;
		const { ends, gives, off } = (await kept.links.held.rows())!;
		const words = [kept.links.rows, ends, gives, off, kept.links.parts].map((all) => new Uint32Array(all.buffer, all.byteOffset, all.length));
		return { kept, assembled: mine, found, words };
	}
	const [aRuns, bRuns, cRuns, dRuns] = [mixed(300, 2), mixed(200, 3), mixed(150, 4), mixed(100, 5)];
	/** Seen by others and seeing none, as the ground outside. */
	const ground = partOf('ground', 1, []);
	const [a, b, c, d] = [partOf('a', 300, aRuns), partOf('b', 200, bRuns), partOf('c', 150, cRuns), partOf('d', 100, dRuns)];
	// One whose budgets no exchange meets, which the host balances: the rim saw more than the hub did.
	const starRuns = Array.from({ length: 89 }, (_, i) => [[i + 1, 0, 4000 + i], [0, i + 1, 7]] as const).flat();
	const star = partOf('star', 90, starRuns);
	const heavier = partOf('b', 200, bRuns.map(([i, j, s], k) => [i, j, k === 7 ? s + 1 : s] as const));
	// A patch that stops seeing anything of its own loses its budget: rows that link to it are as
	// they were, and their part is not.
	const darker = partOf('b', 200, bRuns.filter(([i]) => i !== 7));
	/** Many times the rest, and nobody's neighbour. */
	const far = partOf('far', 1500, mixed(1500, 6));
	type Edit = readonly [name: string, before: readonly Part[], after: readonly Part[], assembled: number, solved?: number];
	const whole = [a, b, c, star];
	const edits: readonly Edit[] = [
		['nothing changed', whole, whole, 0],
		['one run of one part changed', whole, [a, heavier, c, star], 200],
		['the same beside a part far larger', [...whole, far], [a, heavier, c, star, far], 200],
		['a part new before the others', whole, [d, ...whole], 100],
		['a part gone', whole, [a, c, star], 0],
		['one patch without a budget', whole, [a, darker, c, star], 200],
		['the unbalanced part changed', whole, [a, b, c, partOf('star', 90, starRuns.slice(2))], 90],
		// Two parts that see one another from now on, and that no longer do.
		['two parts joined', whole, [partOf('a', 300, aRuns), b, c, star].map((one, k) => (k ? one : { ...one, sums: joinedTo(one, b) })), 500],
		['two parts taken apart', [{ ...a, sums: joinedTo(a, b) }, b, c, star], whole, 500],
		// Both see the ground, which sees none: it stands beside whichever is put together.
		['a patch that sees none between two parts', [overGround(a), overGround(b), ground], [overGround(a), overGround(heavier), ground], 201],
		// All of a block is solved, whichever of its parts has other light on it.
		['other light on one part', whole, [a, { ...b, light: 2 }, c, star], 0, 740],
		['all new', whole, [d], 100],
	];
	function overGround(one: Part): Part {
		return { ...one, sums: joinedTo(one, ground, 0) };
	}
	function joinedTo(one: Part, other: Part, at = 3): RaySums[] {
		const [first, ...rest] = one.sums;
		const key = `${one.names[0]} joined ${other.names[at]}`;
		if (!madeSums.has(key)) {
			const steps = Uint32Array.of(...first!.hits, 900);
			madeSums.set(key, { ...first!, seats: Uint32Array.of(...first!.seats, seatOf(other.names[at]!)), hits: steps, through: steps });
		}
		return [madeSums.get(key)!, ...rest];
	}
	const out: Retained[] = [];
	const compare = (name: string, from: Awaited<ReturnType<typeof assemble>>, fresh: typeof from, changed: number) => {
		let [differ, apart] = [0, 0];
		for (const [k, words] of fresh.words.entries()) {
			differ += Math.abs(words.length - from.words[k]!.length);
			for (let i = 0; i < words.length; i++) if (words[i] !== from.words[k]![i]) differ++;
		}
		for (const [k, x] of fresh.found.x.entries()) apart = Math.max(apart, Math.abs(x - from.found.x[k]!));
		const bound = fresh.found.settled && from.found.settled ? fresh.found.bound + from.found.bound : 0;
		out.push({ name, assembled: from.assembled, solved: from.found.solved, changed, differ, apart, bound, links: fresh.kept.links.count });
	};
	for (const [name, before, after, changed, solved = changed] of edits) {
		const first = await assemble(before, []);
		const from = await assemble(after, [first.kept]);
		const fresh = await assemble(after, []);
		if (from.assembled !== changed) throw new Error(`${name}: ${from.assembled} rows put together, not ${changed}`);
		compare(name, from, fresh, solved);
	}
	// One part after the other, there and back: blocks come and go, and the last is as if there had been none.
	const chain: KeptLinks[] = [];
	const more = [a, b, c, d, star, ...Array.from({ length: 8 }, (_, k) => partOf(`e${k}`, 70 + k, mixed(70 + k, 20 + k)))];
	let last = await assemble(more, []);
	for (let k = 0; k < more.length; k++) {
		chain.unshift(last.kept);
		const all = more.map((one, i) => (i <= k ? { ...one, sums: one.sums.map((sums, r) => (r ? sums : madeAnew(sums))) } : one));
		last = await assemble(all, chain);
	}
	function madeAnew(sums: RaySums): RaySums {
		const again = remade.get(sums) ?? { ...sums };
		remade.set(sums, again);
		return again;
	}
	compare('one part after the other', last, await assemble(more, []), last.found.solved);
	for (const buffer of made) buffer.destroy();
	device.destroy?.();
	return out;
}
const remade = new Map<RaySums, RaySums>();

/** Whole steps that one row saw of another, for each colour. */
type Seen = readonly [from: number, to: number, r: number, g: number, b: number];
type Balanced = {
	readonly n: number;
	readonly runs: readonly Seen[];
	/** Rows of each colour that the host must balance; the device proves the others. */
	readonly host: readonly [number, number, number];
	/** As if the device rounded what numbers in two halves are for. */
	readonly coarse?: boolean;
};
const [ALL_DEVICE, colour] = [
	[0, 0, 0] as const,
	/** The same of one colour only, the others from elsewhere. */
	(runs: readonly Seen[], c: number) =>
		runs.map(([i, j, s]): Seen => [i, j, c === 0 ? s : 0, c === 1 ? s : 0, c === 2 ? s : 0]),
];
const between = (from: number, to: number) => from + Math.floor(random() * (to - from));

/** Rows on two sides that see each other, and their own side by `within` of that. */
function twoSides(size: number, within: number, at = 0, degree = 6): Seen[] {
	const runs: Seen[] = [];
	const see = (i: number, j: number, steps: number) => {
		if (i !== j && steps > 0) runs.push([at + i, at + j, steps, steps, steps]);
	};
	const half = size >> 1;
	for (let i = 0; i < half; i++)
		for (let k = 0; k < degree; k++) {
			const j = half + ((i + k * k) % half);
			see(i, j, between(1e6, 3e6));
			see(j, i, between(1e6, 3e6));
		}
	for (let i = 0; i < size; i++) {
		const j = i < half ? (i + 1) % half : half + ((i - half + 1) % half);
		see(i, j, Math.round(within * between(1e6, 3e6)));
	}
	return runs;
}
/** Rows that see many others, any two of which see each other too. */
function crowd(size: number, degree: number, at = 0, by = 1): Seen[] {
	const runs: Seen[] = [];
	for (let i = 0; i < size; i++)
		for (let k = 1; k <= degree; k++) {
			const steps = by * between(1e6, 3e6);
			runs.push([at + i, at + ((i + k) % size), steps, steps, steps]);
		}
	return runs;
}
/** One row that all others see far more than it sees them: no exchange meets its budget. */
const hub = (size: number, at = 0) =>
	Array.from({ length: size - 1 }, (_, i): Seen[] => [[at + i + 1, at, 4e6, 4e6, 4e6], [at, at + i + 1, 3, 3, 3]]).flat();
const BALANCED: Record<string, () => Balanced> = {
	'rows that see many': () => ({ n: 200, runs: crowd(200, 12), host: ALL_DEVICE }),
	'more steps than a word holds': () => {
		const runs = Array.from({ length: 4 }, () => crowd(150, 20, 0, 1400)).flat();
		return { n: 150, runs, host: ALL_DEVICE };
	},
	// Weak links between parts that stand on their own are no trouble.
	'two crowds that hardly see each other': () => ({
		n: 200,
		runs: [...crowd(100, 10), ...crowd(100, 10, 100), [3, 150, 1, 1, 1], [160, 7, 2, 2, 2]],
		host: ALL_DEVICE,
	}),
	// Two sides of which one has more to give never balance, whatever the scales. Any link within a side
	// makes them balance, and decides what each gives: 500 sweeps of the host come nowhere near that.
	'two sides': () => ({ n: 200, runs: twoSides(200, 0), host: [200, 200, 200] }),
	'two sides that all but see only each other': () => ({ n: 200, runs: twoSides(200, 3e-6), host: ALL_DEVICE }),
	'two sides twice, by a weak link': () => ({
		n: 240,
		runs: [...twoSides(120, 1e-4), ...twoSides(120, 1e-4, 120), [5, 130, 9, 9, 9], [70, 200, 11, 11, 11]],
		host: ALL_DEVICE,
	}),
	'two sides that see a fiftieth of their own': () => ({ n: 200, runs: twoSides(200, 0.02), host: ALL_DEVICE }),
	'two sides that see a hundredth of their own': () => ({ n: 200, runs: twoSides(200, 0.01), host: ALL_DEVICE }),
	'one colour for the host, two for the device': () => ({
		n: 200,
		runs: [...colour(twoSides(200, 0), 0), ...colour(crowd(200, 12), 1), ...colour(crowd(200, 9), 2)],
		host: [200, 0, 0],
	}),
	'two colours for the host, one for the device': () => ({
		n: 200,
		runs: [...colour(crowd(200, 12), 0), ...colour(twoSides(200, 0), 1), ...colour(hub(200), 2)],
		host: [0, 200, 200],
	}),
	// Parts of one colour, each by itself: proved, never balanced, and too small to ask.
	'parts that come out apart in one colour': () => ({
		n: 500,
		runs: [
			...crowd(160, 12),
			...colour(twoSides(140, 0, 160), 0),
			...colour(crowd(140, 8, 160), 1),
			...colour(hub(120, 300), 1),
			...colour(crowd(120, 8, 300), 2),
			...crowd(30, 5, 420),
			...crowd(50, 5, 450),
		],
		host: [220, 200, 80],
	}),
	'a device without lower halves': () => ({ n: 200, runs: crowd(200, 12), host: [200, 200, 200], coarse: true }),
	'a row that saw nothing': () => ({
		n: 200,
		runs: [...crowd(200, 12), ...twoSides(200, 0.01)].filter(([i]) => i !== 9),
		host: ALL_DEVICE,
	}),
};

export type BalanceProof = {
	readonly name: string;
	/** Rows of each colour that the host balanced, and that it had to. */
	readonly hostRows: readonly number[];
	readonly host: Balanced['host'];
	/** Rows and colours with a budget. */
	readonly all: number;
	/** Steps towards the proof. */
	readonly walks: number;
	/**
	 * Most that a link is off, as a share of what was proved: those of the host against the reference,
	 * those of the device against the balance itself, and against the reference where that settled.
	 */
	readonly overHost: number;
	readonly overBalance: number;
	readonly overReference: number;
	readonly worstRoom: number;
	/** The solve of these links against elimination in the operator of the reference. */
	readonly solved: null | { readonly settled: boolean; readonly error: number; readonly bound: number; readonly peak: number };
};
/**
 * Whether links that the device balanced are as near to the balance in 64 bits as it says, of parts
 * where little is left over far from it. The reference takes the same steps and nothing of 32 bits.
 */
export async function balancedRight(): Promise<BalanceProof[]> {
	const device = (await openDevice())!;
	const kernels = await openOperatorKernels(device);
	const out: BalanceProof[] = [];
	for (const [name, make] of Object.entries(BALANCED)) {
		seed = 11;
		const { n, runs, host, coarse } = make();
		const made: GpuBuffer[] = [];
		const own = scope(device, made);
		const [points, ways, rays, odds] = await own.make([16, 16, 16, 16]);
		// Areas that 32 bits do not hold.
		const covered = Float64Array.from({ length: n }, (_, i) => 1 / 3 + i / 7919);
		const shares = Float64Array.from({ length: n }, (_, i) => 1 / (48 + (i % 5)));
		const found = (await assembleLinks(
			device,
			coarse ? { ...kernels, fine: false } : kernels,
			own,
			own,
			() => ({ ...own, close() {} }),
			{
				list: new Uint32Array(4),
				chunks: 0,
				airs: 0,
				patchAt: new Uint32Array(n),
				covered,
				shares,
				dimmed: Uint32Array.from(runs.flat()),
				most: runs.length,
				held: { points: points!, ways: ways!, rays: rays!, odds: odds! },
			},
			async () => {},
		))!;
		const { links } = found;
		const pairs = new Uint32Array(await own.read(links.pairs, 8 * links.count));
		const gives = new Float32Array(await own.read(links.gives, 16 * links.count));
		const room = new Float32Array(await own.read(links.room, 16 * n));
		const rowPtr = new Int32Array(n + 1);
		for (let e = 0; e < links.count; e++) rowPtr[pairs[2 * e]! + 1]!++;
		for (let i = 0; i < n; i++) rowPtr[i + 1]! += rowPtr[i]!;
		const col = Int32Array.from({ length: links.count }, (_, e) => pairs[2 * e + 1]!);
		const area = Float64Array.from(covered, (a) => a);
		const reference: [number, number, number][][] = [];
		let [overHost, overReference, overBalance, all, worstRoom] = [0, 0, 0, 0, 0];
		const hostRows = [0, 1, 2].map((c) => found.components.reduce((sum, { channel, rows }) => sum + (channel === c ? rows : 0), 0));
		for (let c = 0; c < 3; c++) {
			const saw = new Map<number, number>();
			const available = new Float64Array(n);
			for (const run of runs) {
				const key = run[0] * n + run[1];
				saw.set(key, (saw.get(key) ?? 0) + run[2 + c]!);
			}
			const each = (i: number, j: number) => covered[i]! * (saw.get(i * n + j) ?? 0) * WEIGHT_STEP * shares[i]!;
			for (const [key, steps] of saw) available[Math.floor(key / n)]! += steps;
			for (let i = 0; i < n; i++) {
				available[i] = covered[i]! * (available[i]! * WEIGHT_STEP * shares[i]!);
				if (available[i]! > 0) all++;
			}
			const mean = Float64Array.from({ length: links.count }, (_, e) => {
				const [i, j] = [pairs[2 * e]!, col[e]!];
				return 0.5 * (each(i, j) + each(j, i));
			});
			const held = (input: BalanceInput) => {
				const balance = drainSteps(balanceSteps(input, new Pacer()));
				const gone = Float64Array.from(mean, (m, e) => exchanged(balance, m, pairs[2 * e]!, col[e]!));
				const hold = Float64Array.from({ length: n }, (_, i) => {
					const sum = gone.subarray(rowPtr[i], rowPtr[i + 1]).reduce((a, b) => a + b, 0);
					return sum > 0 ? Math.min(1, available[i]! / sum) : 1;
				});
				return { balance, gone: gone.map((g, e) => g * Math.min(hold[pairs[2 * e]!]!, hold[col[e]!]!)) };
			};
			const input = { n, rowPtr, col, mean, available };
			const mine = held(input);
			const { member, components } = mine.balance.report;
			// Swept on for far longer than the renderer would.
			const start = { scale: mine.balance.scale.map((s) => s || 1), sweeps: 40_000 };
			const last = components.every(({ outcome }) => outcome === 'infeasible') ? mine : held({ ...input, start });
			const over = (e: number, right: number) => {
				const got = gives[4 * e + c]!;
				if (!(right > 1e-37) && !(got > 1e-37)) return 0;
				const most = room[4 * pairs[2 * e]! + c]! + room[4 * col[e]! + c]!;
				worstRoom = Math.max(worstRoom, most);
				return Math.abs(Math.log(got / right)) / most;
			};
			// Parts of one colour differ in how many rows they have, by which they are told apart.
			const theirs = new Set(found.components.filter(({ channel }) => channel === c).map(({ rows }) => rows));
			const right = Float64Array.from(mine.gone);
			for (let e = 0; e < links.count; e++) {
				const part = components[member[pairs[2 * e]!]!];
				if (part && !theirs.has(part.rows)) {
					right[e] = last.gone[e]!;
					overBalance = Math.max(overBalance, over(e, last.gone[e]!));
					if (part.outcome === 'settled') overReference = Math.max(overReference, over(e, mine.gone[e]!));
				} else overHost = Math.max(overHost, over(e, mine.gone[e]!));
			}
			reference.push(Array.from(right, (g, e) => [pairs[2 * e]!, col[e]!, g]));
		}
		// The light of a few rows by these links, against the reference by elimination.
		const passes = Float64Array.from({ length: 3 * n }, (_, k) => 0.7 / area[Math.floor(k / 3)]! / 1.4);
		let sent = 0;
		for (let i = 0; i < n; i++)
			for (let c = 0; c < 3; c++) {
				let sum = 0;
				for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) sum += reference[c]![e]![2];
				sent = Math.max(sent, sum * passes[3 * i + c]!);
			}
		passes.forEach((p, k) => (passes[k] = (0.7 * p) / sent));
		const b = Float64Array.from({ length: 3 * n }, (_, k) => (Math.floor(k / 3) % 41 === 5 ? 1 : 0));
		const [v, stats] = await own.make([16 * SOLVE_VECTORS * n, 32]);
		const light = await solveLinks(
			device,
			kernels,
			own,
			links,
			{ v: v!, stats: stats!, weighed: null },
			{ passes, b, x0: null, grey: false, tolerance: 1e-3, checkpoint: async () => {} },
		);
		let solved: BalanceProof['solved'] = null;
		if (light) {
			let [error, peak] = [0, 0];
			for (let c = 0; c < 3; c++) {
				const exact = exactly({ n, links: reference[c]!.filter(([i, j]) => i < j), passes, b }, c);
				for (let i = 0; i < n; i++) {
					error = Math.max(error, Math.abs(light.x[3 * i + c]! - exact[i]!));
					peak = Math.max(peak, Math.abs(exact[i]!));
				}
			}
			solved = { settled: light.settled, error, bound: light.bound, peak };
		}
		out.push({ name, hostRows, host, all, walks: found.proof.walks, overHost, overBalance, overReference, worstRoom, solved });
		for (const buffer of made) buffer.destroy();
	}
	device.destroy?.();
	return out;
}
