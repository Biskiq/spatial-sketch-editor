/**
 * G4 C1d · what patches exchange, part by part. Parts of the exchange that share no ray have nothing
 * to do with one another: one that an edit leaves alone keeps the links that the device put together
 * for it, and its light where the light on it is the same. Only the others are assembled, balanced and
 * solved. The links of patches that are gone stay beside those of their neighbours until the block
 * they are in is let go; nothing asks for them, and they are never more than those in use.
 */
import type { Fog } from '../weather/bounds';
import type { LinkSolution, LinkSolve, HeldLinks, OwnLinks, RaySums } from './resident-rays';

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

type Solved = {
	readonly asked: Pick<LinkSolve, 'passes' | 'b' | 'grey' | 'tolerance'>;
	readonly found: LinkSolution;
};
/** Links that were put together at once. */
type Block = {
	readonly held: HeldLinks;
	readonly size: number;
	solved: readonly Solved[];
};
/** An exchange and where its links are. It never changes. */
export type KeptLinks = {
	readonly from: LinkRows;
	readonly medium: string;
	/** The part of each patch over all colours, by the first patch in it, and how many patches that has. */
	readonly part: Int32Array;
	readonly sizes: Int32Array;
	readonly blocks: readonly Block[];
	/** The block of each patch, and its row there. */
	readonly block: Int32Array;
	readonly row: Int32Array;
	readonly links: OwnLinks;
};

/** The parts of an exchange: patches that see one another, by whatever way. */
export function partsOf({ sums, patchAt }: Pick<LinkRows, 'sums' | 'patchAt'>) {
	const n = sums.length;
	const part = Int32Array.from({ length: n }, (_, i) => i);
	const find = (i: number) => {
		while (part[i] !== i) i = part[i] = part[part[i]!]!;
		return i;
	};
	const join = (i: number, seat: number) => {
		const j = seat < 0 ? -1 : patchAt[seat]!;
		if (j < 0) return;
		const [a, b] = [find(i), find(j)];
		part[Math.max(a, b)] = Math.min(a, b);
	};
	for (let i = 0; i < n; i++)
		for (const { seats, dimmed } of sums[i]!) {
			for (const seat of seats) join(i, seat);
			for (const { seat } of dimmed) join(i, seat);
		}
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
	const parts = partsOf(now);
	let before: KeptLinks | null = null;
	let same: Int32Array = new Int32Array(n).fill(-1);
	let kept = 0;
	for (const one of earlier) {
		if (kept === n) break;
		if (!one.links.held.there()) continue;
		const found = unchangedRows(now, parts, one);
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
		const only = Uint32Array.from(news);
		const beside = blocks.map(({ held }) => held);
		for (const held of beside) held.join(group);
		const fresh = news.length ? await assemble(only, group) : null;
		if (news.length && !fresh) return null;
		if (fresh) {
			for (const [k, i] of news.entries()) [block[i], row[i]] = [blocks.length, k];
			blocks.push({ held: fresh.held, size: news.length, solved: [] });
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
		if (fresh) place(fresh, new Map(news.map((i, k) => [k, i])));
		let count = 0;
		for (let i = 0; i < n; i++) count += rows[12 * i + 3]!;
		const { steps, off, proof, host } = fresh ?? NOTHING_DONE;
		const where = { block, row, blocks };
		const held = heldBlocks(where, group);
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
		return { from: now, medium: JSON.stringify(now.fog), ...parts, ...where, links };
	}
}

function heldBlocks(
	{ block, row, blocks }: Pick<KeptLinks, 'block' | 'row' | 'blocks'>,
	group: object,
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
			/** Where the links of each row begin, and the patch of each row, by block. */
			const starts = read.map(({ ends }, k) => {
				const at = new Uint32Array(blocks[k]!.size + 1);
				for (let e = 0; e < ends.length; e += 2) at[ends[e]! + 1]!++;
				for (let i = 0; i < blocks[k]!.size; i++) at[i + 1]! += at[i]!;
				return at;
			});
			const patch = blocks.map(({ size }) => new Uint32Array(size));
			for (let i = 0; i < n; i++) patch[block[i]!]![row[i]!] = i;
			let count = 0;
			for (let i = 0; i < n; i++) {
				const at = starts[block[i]!]!;
				count += at[row[i]! + 1]! - at[row[i]!]!;
			}
			const ends = new Uint32Array(2 * count);
			const gives = new Float32Array(4 * count);
			const off = new Float32Array(4 * n);
			let to = 0;
			for (let i = 0; i < n; i++) {
				const [k, r] = [block[i]!, row[i]!];
				const own = read[k]!;
				off.set(own.off.subarray(4 * r, 4 * r + 4), 4 * i);
				for (let e = starts[k]![r]!; e < starts[k]![r + 1]!; e++, to++) {
					ends[2 * to] = i;
					ends[2 * to + 1] = patch[k]![own.ends[2 * e + 1]!]!;
					gives.set(own.gives.subarray(4 * e, 4 * e + 4), 4 * to);
				}
			}
			return { ends, gives, off };
		},
		async solve({ passes, b, x0, grey, tolerance, checkpoint }) {
			join(group);
			const x = new Float64Array(3 * n);
			let [residual, bound, q, steps, solved, settled] = [0, 0, 0, 0, 0, true];
			for (const [k, own] of blocks.entries()) {
				const patches = live[k]!;
				/** Values of patches by the rows of the block; patches that are gone have none. */
				const local = (values: Float64Array) => {
					const out = new Float64Array(3 * own.size);
					for (const i of patches)
						for (let c = 0; c < 3; c++) out[3 * row[i]! + c] = values[3 * i + c]!;
					return out;
				};
				const asked = { passes: local(passes), b: local(b), grey, tolerance };
				if (asked.b.every((value) => value === 0)) continue;
				const alike = (then: Solved['asked']) =>
					then.grey === grey &&
					then.tolerance <= tolerance &&
					patches.every((i) =>
						[0, 1, 2].every((c) => {
							const at = 3 * row[i]! + c;
							return then.b[at] === asked.b[at] && then.passes[at] === asked.passes[at];
						}),
					);
				let found = own.solved.find((one) => alike(one.asked))?.found ?? null;
				if (!found) {
					found = await own.held.solve({ ...asked, x0: x0 && local(x0), checkpoint });
					if (!found) return null;
					solved += own.size;
					steps = Math.max(steps, found.steps);
					if (found.settled) own.solved = [{ asked, found }, ...own.solved].slice(0, SOLVED);
				}
				for (const i of patches)
					for (let c = 0; c < 3; c++) x[3 * i + c] = found.x[3 * row[i]! + c]!;
				residual = Math.max(residual, found.residual);
				bound = Math.max(bound, found.bound);
				q = Math.max(q, found.q);
				settled &&= found.settled;
			}
			return { x, residual, bound, q, steps, solved, settled };
		},
	};
}
