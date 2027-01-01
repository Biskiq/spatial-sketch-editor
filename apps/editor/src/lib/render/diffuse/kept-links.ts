/**
 * G4 C1d · what patches exchange, part by part. Parts of the exchange that share no ray have nothing
 * to do with one another: one that an edit leaves alone keeps the links that the device put together
 * for it, and its light where the light on it is the same. Only the others are assembled, balanced and
 * solved. The links of patches that are gone stay beside those of their neighbours until the block
 * they are in is let go; nothing asks for them, and they are never more than those in use.
 *
 * A patch that sees no other is given no budget, so it gives nothing and hands nothing on: one that
 * two parts see, as the ground outside of two buildings, does not join them. Each block has such a
 * patch beside those that see it, for they lose what they saw of it.
 */
import { createSliceClock, runCooperativeSteps } from '../optics/cooperative';
import type { Fog } from '../weather/bounds';
import type { HeldLinks, OwnLinks, RaySums } from './resident-rays';
import { LOCAL_FLOOR } from './solve';

/** Blocks that one exchange may be in. Past that the smallest is put together anew with what changed. */
const MOST_BLOCKS = 8;
/** Solutions that a block remembers: that of ordinary light, and that with more light added to it. */
const SOLVED = 2;

/** Of each patch what its links follow from. */
export type LinkRows = {
	readonly names: readonly string[];
	readonly covered: Float64Array;
	readonly shares: Float64Array;
	/** What its rays met. The same rays have the very same sums. */
	readonly sums: readonly (readonly RaySums[])[];
	/** Which patch each place is of, or -1. */
	readonly patchAt: Int32Array;
	readonly fog: Fog;
};

/** Cached solution for one connected component within a block. */
type SolvedComp = {
	readonly grey: boolean;
	readonly tolerance: number;
	readonly passes: Float64Array;
	readonly b: Float64Array;
	readonly x: Float64Array;
	readonly residual: number;
	readonly bound: number;
	readonly q: number;
	readonly steps: number;
	readonly settled: boolean;
	/** Active peak at the time this component was certified. */
	readonly peak: number;
	readonly floorPeak?: number;
};
/** Links that were put together at once. */
type Block = {
	readonly held: HeldLinks;
	readonly size: number;
	/** The patch of each of its rows, some of which stand only beside those that see them. */
	readonly names: readonly string[];
	/** Actual emitted incoming link counts for closed rows when this block was assembled. */
	readonly closedCounts: ReadonlyMap<string, number>;
	/** Number of open rows that were assembled into this block. */
	readonly openCount: number;
	/** Per-component cached solutions keyed by sorted block-local row indices. */
	readonly solved: Map<string, readonly SolvedComp[]>;
};
/** An exchange and where its links are. It never changes. */
export type KeptLinks = {
	readonly from: LinkRows;
	readonly medium: string;
	/** The part of each patch over all colours, by the first patch in it, and how many patches that has. */
	readonly part: Int32Array;
	readonly sizes: Int32Array;
	/** Patches that see no other. */
	readonly closed: Uint8Array;
	readonly blocks: readonly Block[];
	/** The block of each patch, and its row there. */
	readonly block: Int32Array;
	readonly row: Int32Array;
	readonly links: OwnLinks;
};

/**
 * The patches that a patch sees, by whatever way, some more than once. Where `lit`, a way that no
 * light is left on leads nowhere: no link comes of it. Ends where `visit` says `false`, and then is
 * `false` itself.
 */
function eachSeen(
	{ sums, patchAt }: Pick<LinkRows, 'sums' | 'patchAt'>,
	i: number,
	lit: boolean,
	visit: (patch: number) => boolean | void,
): boolean {
	for (const { seats, hits, through, dimmed } of sums[i]!) {
		for (let k = 0; k < seats.length; k++) {
			if (lit && !(hits[k]! > 0 || through[k]! > 0)) continue;
			const patch = patchAt[seats[k]!]!;
			if (patch >= 0 && visit(patch) === false) return false;
		}
		for (const { seat, left } of dimmed)
			if (seat >= 0 && (!lit || left.some((share) => share > 0)) && patchAt[seat]! >= 0)
				if (visit(patchAt[seat]!) === false) return false;
	}
	return true;
}
/** Which patches see no other. */
export const closedRows = (rows: Pick<LinkRows, 'sums' | 'patchAt'>): Uint8Array =>
	Uint8Array.from(rows.sums, (_, i) => (eachSeen(rows, i, true, () => false) ? 1 : 0));

/**
 * The parts of an exchange: patches that see one another by any way at all, or by those alone that
 * light is left on and that do not lead to a patch of `apart`.
 */
export function partsOf(rows: Pick<LinkRows, 'sums' | 'patchAt'>, apart?: Uint8Array) {
	const n = rows.sums.length;
	const part = Int32Array.from({ length: n }, (_, i) => i);
	const find = (i: number) => {
		while (part[i] !== i) i = part[i] = part[part[i]!]!;
		return i;
	};
	for (let i = 0; i < n; i++)
		eachSeen(rows, i, !!apart, (j) => {
			if (apart?.[j]) return;
			const a = find(i);
			const b = find(j);
			if (a < b) part[b] = a;
			else part[a] = b;
		});
	const sizes = new Int32Array(n);
	for (let i = 0; i < n; i++) sizes[(part[i] = find(i))]!++;
	return { part, sizes };
}

/**
 * Of each patch the one that it was before, where all of its part is as it was; -1 elsewhere. Then
 * no ray joins the part to another, now or before, and none that did is gone.
 */
export function unchangedRows(
	now: LinkRows,
	{ part, sizes }: ReturnType<typeof partsOf>,
	before: Pick<KeptLinks, 'from' | 'medium' | 'part' | 'sizes'>,
	/** Patches that see no other, now and before, where the parts were told without the ways to them. */
	apart?: { readonly now: Uint8Array; readonly before: Uint8Array },
): Int32Array {
	const n = now.names.length;
	const same = new Int32Array(n).fill(-1);
	if (JSON.stringify(now.fog) !== before.medium) return same;
	const then = new Map(before.from.names.map((name, i) => [name, i]));
	const changed = new Uint8Array(n);
	/** The last row of a part in the order of now. Sums of floats follow it, so it must stay. */
	const last = new Int32Array(n).fill(-1);
	for (let i = 0; i < n; i++) {
		const root = part[i]!;
		const old = then.get(now.names[i]!);
		const own = now.sums[i]!;
		const had = old === undefined ? null : before.from.sums[old]!;
		if (
			old === undefined ||
			had?.length !== own.length ||
			own.some((one, c) => one !== had[c]) ||
			now.covered[i] !== before.from.covered[old] ||
			now.shares[i] !== before.from.shares[old] ||
			before.sizes[before.part[old]!] !== sizes[root] ||
			old < last[root]!
		)
			changed[root] = 1;
		else last[root] = same[i] = old;
		// The sums are the same, but a patch that they lead to may have begun to see others.
		if (apart && !changed[root])
			eachSeen(now, i, true, (j) => {
				if (!apart.now[j]) return;
				const beside = then.get(now.names[j]!);
				if (beside === undefined || !apart.before[beside]) changed[root] = 1;
			});
	}
	for (let i = 0; i < n; i++) if (changed[part[i]!]) same[i] = -1;
	return same;
}

/** How far the patches of an exchange were from saying the same of one another. */
export type KeptDoubts = Pick<KeptLinks, 'from' | 'medium' | 'part' | 'sizes'> & {
	readonly doubts: Float64Array;
	/** Patches that this was worked out for. The parts of the others were as before. */
	readonly asked: number;
};

/** `disagreement` of every patch, asked of `ask` for the parts alone that are not as in `before`. */
export async function keepDoubts(
	now: LinkRows,
	before: KeptDoubts | undefined,
	/** Of each of these the sum over its pairs, and how many they are. */
	ask: (only: Uint32Array) => Promise<ArrayLike<number> | null>,
): Promise<KeptDoubts | null> {
	const parts = partsOf(now);
	const same = before && unchangedRows(now, parts, before);
	const doubts = Float64Array.from(now.names, (_, i) =>
		same && same[i]! >= 0 ? before.doubts[same[i]!]! : 0,
	);
	const only = Uint32Array.from(now.names.keys()).filter((i) => !same || same[i]! < 0);
	if (only.length) {
		const found = await ask(only);
		if (!found) return null;
		for (const [row, i] of only.entries())
			doubts[i] = found[2 * row + 1]! ? found[2 * row]! / found[2 * row + 1]! : 0;
	}
	return { from: now, medium: JSON.stringify(now.fog), ...parts, doubts, asked: only.length };
}

/** Puts together the links of the patches with these numbers alone, which see no others. */
export type Assemble = (
	only: Uint32Array,
	/** What the new links belong with. */
	group: object,
) => Promise<Omit<OwnLinks, 'keptRows'> | null>;

const NOTHING_DONE = {
	steps: 0,
	off: 0,
	proof: { walks: 0, bytes: 0, milliseconds: 0 },
	host: { rows: 0, links: 0, bytes: 0, milliseconds: 0 },
};

export async function keepLinks(
	now: LinkRows,
	/** Exchanges before this one, the last one first. */
	earlier: readonly KeptLinks[],
	assemble: Assemble,
): Promise<KeptLinks | null> {
	const n = now.names.length;
	const closed = closedRows(now);
	const parts = partsOf(now, closed);
	let before: KeptLinks | null = null;
	let same: Int32Array = new Int32Array(n).fill(-1);
	let kept = 0;
	for (const one of earlier) {
		if (kept === n) break;
		if (!one.links.held.there()) continue;
		const found = unchangedRows(now, parts, one, { now: closed, before: one.closed });
		const count = found.reduce((sum, old) => sum + (old >= 0 ? 1 : 0), 0);
		if (count > kept) [before, same, kept] = [one, found, count];
	}
	const made = before && (await joined(before));
	return made ?? joined(null);

	async function joined(before: KeptLinks | null): Promise<KeptLinks | null> {
		const block = new Int32Array(n).fill(-1);
		const row = new Int32Array(n).fill(-1);
		const live = new Map<number, number>();
		if (before)
			for (let i = 0; i < n; i++) {
				if (same[i]! < 0) continue;
				const own = before.block[same[i]!]!;
				live.set(own, (live.get(own) ?? 0) + 1);
			}
		const using = [...live].sort((a, b) => b[1] - a[1]).map(([own]) => own);
		const total = () => using.reduce((sum, own) => sum + before!.blocks[own]!.size, 0);
		const left = () => n - using.reduce((sum, own) => sum + live.get(own)!, 0);
		while (using.length >= MOST_BLOCKS || (using.length && total() + left() > 2 * n)) using.pop();
		const blocks = using.map((own) => before!.blocks[own]!);
		const numberOf = new Map(using.map((own, k) => [own, k]));
		const news: number[] = [];
		for (let i = 0; i < n; i++) {
			const own = same[i]! < 0 || !before ? undefined : numberOf.get(before.block[same[i]!]!);
			if (own === undefined) news.push(i);
			else [block[i], row[i]] = [own, before!.row[same[i]!]!];
		}
		if (before && news.length === n) return null;

		const group = {};
		// With them the patches that they see and that see none, which may have their row elsewhere.
		const beyond = new Uint8Array(n);
		for (const i of news) {
			beyond[i] = 1;
			eachSeen(now, i, true, (j) => void (beyond[j] = 1));
		}
		const only = Uint32Array.from(now.names.keys()).filter((i) => beyond[i]);
		const beside = blocks.map(({ held }) => held);
		for (const held of beside) held.join(group);
		const fresh = news.length ? await assemble(only, group) : null;
		if (news.length && !fresh) return null;
		if (fresh) {
			const mine = new Set(news);
			const closedCounts = new Map<string, number>();
			let openCount = 0;
			for (const [k, i] of only.entries()) {
				if (mine.has(i)) [block[i], row[i]] = [blocks.length, k];
				if (closed[i]) {
					const emitted = fresh.rows[12 * k + 3]!;
					if (emitted > 0) closedCounts.set(now.names[i]!, emitted);
				} else {
					openCount++;
				}
			}
			const names = Array.from(only, (i) => now.names[i]!);
			blocks.push({
				held: fresh.held,
				size: only.length,
				names,
				closedCounts,
				openCount,
				solved: new Map(),
			});
		}

		// What is told of each patch goes along with it.
		const rows = new Float32Array(12 * n);
		const named = new Uint32Array(4 * n);
		const components: OwnLinks['components'][number][] = [];
		const place = (
			from: Pick<OwnLinks, 'rows' | 'parts' | 'components'>,
			to: ReadonlyMap<number, number>,
		) => {
			for (const [k, i] of to) {
				rows.set(from.rows.subarray(12 * k, 12 * k + 12), 12 * i);
				for (let c = 0; c < 4; c++) named[4 * i + c] = to.get(from.parts[4 * k + c]!) ?? i;
			}
			for (const one of from.components) {
				const first = to.get(one.first);
				if (first !== undefined) components.push({ ...one, first });
			}
		};
		const stayed = new Map<number, number>();
		for (let i = 0; i < n; i++) if (block[i]! < beside.length) stayed.set(same[i]!, i);
		if (before && stayed.size) place(before.links, stayed);
		if (fresh) place(fresh, new Map(news.map((i) => [row[i]!, i])));
		/** Actual emitted link count into each closed patch across retained and new blocks. */
		const seers = new Uint32Array(n);
		const placeByName = new Map(now.names.map((name, i) => [name, i]));
		const liveOpenInBlock = new Uint32Array(blocks.length);
		for (let i = 0; i < n; i++) if (!closed[i]) liveOpenInBlock[block[i]!]!++;
		for (let b = 0; b < blocks.length; b++) {
			const own = blocks[b]!;
			if (own.closedCounts.size === 0) continue;
			if (liveOpenInBlock[b] === own.openCount) {
				// All open rows in this block are still live: its emitted closed counts are exact.
				for (const [name, emitted] of own.closedCounts) {
					const j = placeByName.get(name);
					if (j !== undefined && closed[j]) seers[j]! += emitted;
				}
			} else {
				// Some open rows were dropped from this retained block: count actual emitted pairs from live open rows.
				const liveOpenRows = new Set<number>();
				for (let i = 0; i < n; i++) if (!closed[i] && block[i] === b) liveOpenRows.add(row[i]!);
				if (liveOpenRows.size === 0) continue;
				const emittedRows = await own.held.rows();
				if (!emittedRows) return null;
				const { ends } = emittedRows;
				for (let e = 0; e < ends.length; e += 2) {
					const rFrom = ends[e]!;
					if (!liveOpenRows.has(rFrom)) continue;
					const j = placeByName.get(own.names[ends[e + 1]!]!);
					if (j !== undefined && closed[j]) seers[j]!++;
				}
			}
		}
		for (let i = 0; i < n; i++) if (closed[i]) rows[12 * i + 3] = seers[i]!;
		let count = 0;
		for (let i = 0; i < n; i++) count += rows[12 * i + 3]!;
		const { steps, off, proof, host } = fresh ?? NOTHING_DONE;
		const where = { block, row, blocks };
		const held = heldBlocks(where, group, now.names, closed, parts.part);
		const links = {
			count,
			held,
			rows,
			parts: named,
			keptRows: n - news.length,
			steps,
			off,
			proof,
			host,
			components,
		};
		return { from: now, medium: JSON.stringify(now.fog), ...parts, closed, ...where, links };
	}
}

type ReadRows = NonNullable<Awaited<ReturnType<HeldLinks['rows']>>>;
/** Links, or patches, between two pauses. */
const ROWS_STEP = 4096;

/**
 * The links of every patch out of the blocks they are in, in small steps. A row is that of its block;
 * one of a patch that sees none has the links of all who see it, in their order.
 */
function* joinedRows(
	{ block, row, blocks }: Pick<KeptLinks, 'block' | 'row' | 'blocks'>,
	read: readonly ReadRows[],
	names: readonly string[],
	closed: Uint8Array,
): Generator<void, ReadRows, void> {
	const n = block.length;
	/** Where the links of each row begin, and the patch of each row, by block. */
	const starts: Uint32Array[] = [];
	for (const [k, { ends }] of read.entries()) {
		const at = new Uint32Array(blocks[k]!.size + 1);
		for (let e = 0; e < ends.length; e += 2) {
			at[ends[e]! + 1]!++;
			if (e % (8 * ROWS_STEP) === 0) yield;
		}
		for (let i = 0; i < blocks[k]!.size; i++) at[i + 1]! += at[i]!;
		starts.push(at);
	}
	const place = new Map<string, number>();
	for (const [i, name] of names.entries()) {
		place.set(name, i);
		if (i % ROWS_STEP === 0) yield;
	}
	const patch: Int32Array[] = [];
	for (const own of blocks) {
		yield;
		patch.push(Int32Array.from(own.names, (name) => place.get(name) ?? -1));
	}
	/** Where the links of each patch go. */
	const to = new Uint32Array(n + 1);
	let since = 0;
	for (let i = 0; i < n; i++) {
		if (closed[i]) continue;
		const [k, r] = [block[i]!, row[i]!];
		const [from, end, ends, of] = [starts[k]![r]!, starts[k]![r + 1]!, read[k]!.ends, patch[k]!];
		to[i + 1]! += end - from;
		for (let e = from; e < end; e++) {
			const j = of[ends[2 * e + 1]!]!;
			if (closed[j]) to[j + 1]!++;
		}
		if ((since += 1 + end - from) >= ROWS_STEP) {
			since = 0;
			yield;
		}
	}
	for (let i = 0; i < n; i++) to[i + 1]! += to[i]!;
	const count = to[n]!;
	const joined = {
		ends: new Uint32Array(2 * count),
		gives: new Float32Array(4 * count),
		off: new Float32Array(4 * n),
	};
	const put = (i: number, j: number, gives: Float32Array, e: number) => {
		const at = to[i]!++;
		joined.ends[2 * at] = i;
		joined.ends[2 * at + 1] = j;
		for (let c = 0; c < 4; c++) joined.gives[4 * at + c] = gives[4 * e + c]!;
	};
	for (let i = 0; i < n; i++) {
		const [k, r] = [block[i]!, row[i]!];
		const { ends, gives, off } = read[k]!;
		for (let c = 0; c < 4; c++) joined.off[4 * i + c] = off[4 * r + c]!;
		if (closed[i]) continue;
		const [from, end, of] = [starts[k]![r]!, starts[k]![r + 1]!, patch[k]!];
		for (let e = from; e < end; e++) {
			const j = of[ends[2 * e + 1]!]!;
			put(i, j, gives, e);
			if (closed[j]) put(j, i, gives, e);
		}
		if ((since += 1 + end - from) >= ROWS_STEP) {
			since = 0;
			yield;
		}
	}
	return joined;
}

function heldBlocks(
	{ block, row, blocks }: Pick<KeptLinks, 'block' | 'row' | 'blocks'>,
	group: object,
	names: readonly string[],
	closed: Uint8Array,
	part: Int32Array,
): HeldLinks {
	const n = block.length;
	/** Of each block the patches that count, and their rows in it. */
	const live = blocks.map(() => [] as number[]);
	for (let i = 0; i < n; i++) live[block[i]!]!.push(i);
	const there = () => blocks.every(({ held }) => held.there());
	const join = (into: object) => {
		for (const { held } of blocks) held.join(into);
	};
	return {
		there,
		join,
		async rows() {
			join(group);
			const read = [];
			for (const { held } of blocks) {
				const own = await held.rows();
				if (!own) return null;
				read.push(own);
			}
			const steps = joinedRows({ block, row, blocks }, read, names, closed);
			return (await runCooperativeSteps(steps, createSliceClock()))!.value;
		},
		async solve({ passes, b, x0, grey, tolerance, checkpoint }) {
			join(group);
			const x = new Float64Array(3 * n);
			let [residual, bound, q, steps, solved, settled] = [0, 0, 0, 0, 0, true];
			for (const [k, own] of blocks.entries()) {
				const patches = live[k]!;
				if (patches.length === 0) continue;

				// Group live patches in this block by connected component so unchanged components
				// are never re-solved when another component's RHS changes.
				const byPart = new Map<number, number[]>();
				for (const i of patches) {
					const root = part[i]!;
					let list = byPart.get(root);
					if (!list) byPart.set(root, (list = []));
					list.push(i);
				}

				type CompWork = {
					readonly compKey: string;
					readonly members: readonly number[];
					readonly compPasses: Float64Array;
					readonly compB: Float64Array;
					readonly hasLight: boolean;
					hit: SolvedComp | null;
				};
				const comps: CompWork[] = [];
				let activePeak = 0;
				for (const members of byPart.values()) {
					const compPasses = new Float64Array(3 * members.length);
					const compB = new Float64Array(3 * members.length);
					let hasLight = false;
					for (let m = 0; m < members.length; m++) {
						const i = members[m]!;
						for (let c = 0; c < 3; c++) {
							const pv = passes[3 * i + c]!;
							const bv = b[3 * i + c]!;
							compPasses[3 * m + c] = pv;
							compB[3 * m + c] = bv;
							if (bv !== 0) hasLight = true;
							activePeak = Math.max(activePeak, Math.abs(bv));
						}
					}
					const compKey = members.map((i) => row[i]!).join(',');
					comps.push({ compKey, members, compPasses, compB, hasLight, hit: null });
				}

				const sameCompInput = (one: SolvedComp, c: CompWork): boolean => {
					if (one.grey !== grey || one.tolerance > tolerance) return false;
					if (one.b.length !== c.compB.length) return false;
					for (let idx = 0; idx < one.b.length; idx++) {
						if (one.b[idx] !== c.compB[idx] || one.passes[idx] !== c.compPasses[idx]) return false;
					}
					return true;
				};

				// First pass: find matching cached entries to establish current active peak across retained + dirty comps.
				for (const c of comps) {
					if (!c.hasLight) continue;
					const list = own.solved.get(c.compKey);
					if (!list) continue;
					const match = list.find((one) => sameCompInput(one, c)) ?? null;
					if (match) {
						for (let idx = 0; idx < match.x.length; idx++) {
							activePeak = Math.max(activePeak, Math.abs(match.x[idx]!));
						}
					}
				}

				// Second pass: certify each component against the current active peak (global + local floor).
				const dirtyComps: CompWork[] = [];
				for (const c of comps) {
					if (!c.hasLight) continue;
					const list = own.solved.get(c.compKey);
					const cert =
						list?.find((one) => {
							if (!sameCompInput(one, c)) return false;
							const targetNow = tolerance * Math.max(activePeak, 1e-30);
							if (!(one.bound <= targetNow)) return false;
							if (one.floorPeak !== undefined) return one.floorPeak <= activePeak;
							if (one.peak <= activePeak) return true;
							const oldFloor = LOCAL_FLOOR * one.peak;
							const newFloor = LOCAL_FLOOR * activePeak;
							for (let idx = 0; idx < one.x.length; idx++) {
								const mag = Math.abs(one.x[idx]!);
								if (mag >= oldFloor) continue;
								if (one.bound <= tolerance * Math.max(mag, newFloor, 1e-30)) continue;
								if (one.residual === 0 && mag === 0 && c.compB[idx] === 0) continue;
								return false;
							}
							return true;
						}) ?? null;
					if (cert) {
						c.hit = cert;
					} else {
						dirtyComps.push(c);
					}
				}

				// Apply retained components directly (0 rows solved).
				for (const c of comps) {
					if (!c.hit) continue;
					for (let m = 0; m < c.members.length; m++) {
						const i = c.members[m]!;
						for (let ch = 0; ch < 3; ch++) x[3 * i + ch] = c.hit.x[3 * m + ch]!;
					}
					residual = Math.max(residual, c.hit.residual);
					bound = Math.max(bound, c.hit.bound);
					q = Math.max(q, c.hit.q);
					settled &&= c.hit.settled;
				}

				if (dirtyComps.length === 0) continue;

				// Solve ONLY dirty components by masking retained components to 0 (early-out in SOLVE_ROWS).
				const dirtyPasses = new Float64Array(3 * own.size);
				const dirtyB = new Float64Array(3 * own.size);
				let hasSeed = false;
				const dirtySeed = new Float64Array(3 * own.size);
				let dirtyRowCount = 0;
				for (const c of dirtyComps) {
					dirtyRowCount += c.members.length;
					const warm = own.solved.get(c.compKey)?.find((one) => sameCompInput(one, c))?.x ?? null;
					for (let m = 0; m < c.members.length; m++) {
						const i = c.members[m]!;
						const r = row[i]!;
						for (let ch = 0; ch < 3; ch++) {
							dirtyPasses[3 * r + ch] = c.compPasses[3 * m + ch]!;
							dirtyB[3 * r + ch] = c.compB[3 * m + ch]!;
							if (warm) {
								dirtySeed[3 * r + ch] = warm[3 * m + ch]!;
								hasSeed = true;
							} else if (x0) {
								dirtySeed[3 * r + ch] = x0[3 * i + ch]!;
								hasSeed = true;
							}
						}
					}
				}
				const found = await own.held.solve({
					passes: dirtyPasses,
					b: dirtyB,
					x0: hasSeed ? dirtySeed : null,
					grey,
					tolerance,
					checkpoint,
				});
				if (!found) return null;
				solved += dirtyRowCount;
				steps = Math.max(steps, found.steps);
				let dirtyPeak = 0;
				for (const c of dirtyComps) {
					for (let m = 0; m < c.members.length; m++) {
						const r = row[c.members[m]!]!;
						for (let ch = 0; ch < 3; ch++) {
							dirtyPeak = Math.max(
								dirtyPeak,
								Math.abs(found.x[3 * r + ch]!),
								Math.abs(dirtyB[3 * r + ch]!),
							);
						}
					}
				}
				for (const c of dirtyComps) {
					const compX = new Float64Array(3 * c.members.length);
					for (let m = 0; m < c.members.length; m++) {
						const i = c.members[m]!;
						const r = row[i]!;
						for (let ch = 0; ch < 3; ch++) {
							const v = found.x[3 * r + ch]!;
							compX[3 * m + ch] = v;
							x[3 * i + ch] = v;
						}
					}
					if (found.settled) {
						const prevList = own.solved.get(c.compKey) ?? [];
						const entry: SolvedComp = {
							grey,
							tolerance,
							passes: c.compPasses,
							b: c.compB,
							x: compX,
							residual: found.residual,
							bound: found.bound,
							q: found.q,
							steps: found.steps,
							settled: found.settled,
							peak: dirtyPeak,
							...(found.floorPeak !== undefined ? { floorPeak: found.floorPeak } : {}),
						};
						own.solved.set(c.compKey, [entry, ...prevList].slice(0, SOLVED));
					}
				}
				residual = Math.max(residual, found.residual);
				bound = Math.max(bound, found.bound);
				q = Math.max(q, found.q);
				settled &&= found.settled;
			}
			return { x, residual, bound, q, steps, solved, settled };
		},
	};
}

/** The host's own arrays of kept links or doubts, each with what it holds. The links are on the device. */
export function* keptArrays(kept: KeptLinks | KeptDoubts): Iterable<ArrayBufferView> {
	const { from } = kept;
	yield* [from.covered, from.shares, from.patchAt, kept.part, kept.sizes];
	if ('doubts' in kept) {
		yield kept.doubts;
		return;
	}
	yield* [kept.closed, kept.block, kept.row, kept.links.rows, kept.links.parts];
	for (const { solved } of kept.blocks)
		for (const list of solved.values()) for (const one of list) yield* [one.passes, one.b, one.x];
}
