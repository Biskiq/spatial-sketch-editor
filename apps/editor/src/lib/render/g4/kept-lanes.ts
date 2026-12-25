/**
 * WS10 · lanes of reconstructed light, kept for the next solve.
 *
 * The solve of a surface depends on its cells and the light on them, and on nothing else. After an
 * edit most surfaces have the same of both, bit for bit, so their numbers are those of a fresh
 * solve. A digest of 128 bits says which; forgetting everything costs time and changes no light.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import {
	compensatedSumWs6,
	type Ws6LaneExtensiveInput,
	type Ws6LaneReconstructionResult,
	type Ws6LaneShape,
} from './ws6-reconstruction';

/** Finished light of one lane: the surfaces that have some, one after another. */
export type KeptLane = {
	readonly surfaces: ReadonlyMap<string, number>;
	/** Four words for each surface; all zero where there is no light. */
	readonly digests: Uint32Array;
	readonly starts: Uint32Array;
	readonly values: Float64Array | Float32Array;
	readonly maxRelativeResidualInf: number;
};

const OWNER = 'g4-kept-lanes';

/** Solves that are kept: undoing an edit finds the light from before it. */
const SOLVES = 2;

/** Keeps the light of the last solves. */
export type KeptLanes = {
	/** What was kept under a name, the newest first. */
	get(slot: string): readonly KeptLane[];
	/** Keep the lanes of a solve, in place of the oldest of this group. */
	add(lanes: ReadonlyMap<string, KeptLane>, group: string, costMs: number): void;
	release(): void;
};

export function createKeptLanes(capacity?: OpticalCapacity): KeptLanes {
	type Solve = {
		readonly id: string;
		readonly group: string;
		readonly lanes: ReadonlyMap<string, KeptLane>;
		readonly lease: CapacityLease | null;
	};
	let solves: readonly Solve[] = [];
	let serial = 0;
	const forget = (solve: Solve) => {
		if (!solves.includes(solve)) return;
		solves = solves.filter((held) => held !== solve);
		capacity?.unregisterCache(solve.id);
		solve.lease?.release();
	};
	return {
		get: (slot) => solves.flatMap(({ lanes }) => lanes.get(slot) ?? []),
		add(lanes, group, costMs) {
			for (const old of solves.filter((solve) => solve.group === group).slice(SOLVES - 1))
				forget(old);
			let cpu = 0;
			for (const { digests, starts, values } of lanes.values())
				cpu += digests.byteLength + starts.byteLength + values.byteLength;
			const bytes = { gpu: 0, cpu };
			const lease = capacity?.reserve(OWNER, bytes, 'reproducible-cache', costMs) ?? null;
			if (capacity && !lease) return;
			const solve = { id: `${OWNER}:${++serial}`, group, lanes, lease };
			solves = [solve, ...solves];
			capacity?.registerCache({
				id: solve.id,
				owner: OWNER,
				bytes,
				recomputeCostMs: costMs,
				evict: () => forget(solve),
			});
		},
		release() {
			for (const solve of solves) forget(solve);
		},
	};
}

const rotate = (x: number, by: number) => (x << by) | (x >>> (32 - by));
const spread = (x: number) => {
	let h = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
	return h ^ (h >>> 16);
};

/** MurmurHash3 x86-128 of doubles, by their bits. */
export function createNumberDigest() {
	const number = new Float64Array(2);
	const words = new Uint32Array(number.buffer);
	const h = new Uint32Array(4);
	let count = 0;
	const block = () => {
		let [a, b, c, d] = h as unknown as [number, number, number, number];
		a ^= Math.imul(rotate(Math.imul(words[0]!, 0x239b961b), 15), 0xab0e9789);
		a = (Math.imul(rotate(a, 19) + b, 5) + 0x561ccd1b) | 0;
		b ^= Math.imul(rotate(Math.imul(words[1]!, 0xab0e9789), 16), 0x38b34ae5);
		b = (Math.imul(rotate(b, 17) + c, 5) + 0x0bcaa747) | 0;
		c ^= Math.imul(rotate(Math.imul(words[2]!, 0x38b34ae5), 17), 0xa1e38b93);
		c = (Math.imul(rotate(c, 15) + d, 5) + 0x96cd1c35) | 0;
		d ^= Math.imul(rotate(Math.imul(words[3]!, 0xa1e38b93), 18), 0x239b961b);
		d = (Math.imul(rotate(d, 13) + a, 5) + 0x32ac3b17) | 0;
		[h[0], h[1], h[2], h[3]] = [a, b, c, d];
	};
	return {
		start(from?: ArrayLike<number>, at = 0) {
			for (let k = 0; k < 4; k++) h[k] = from ? from[at + k]! : 0;
			count = 0;
		},
		add(value: number) {
			number[count++ & 1] = value;
			if ((count & 1) === 0) block();
		},
		/** Never four zeros, which stand for no light. */
		end(into: Uint32Array, at: number) {
			if (count & 1) {
				number[1] = 0;
				block();
			}
			let [a, b, c, d] = [...h].map((word) => word ^ count) as [number, number, number, number];
			a += b + c + d;
			b += a;
			c += a;
			d += a;
			[a, b, c, d] = [spread(a), spread(b), spread(c), spread(d)];
			a += b + c + d;
			into[at] = a;
			into[at + 1] = b + a;
			into[at + 2] = c + a;
			into[at + 3] = (d + a) | 1;
		},
	};
}

/** The surfaces of an operator: what they are called and a digest of their cells and edges. */
type Surfaces = { readonly names: ReadonlyMap<string, number>; readonly digests: Uint32Array };
const surfacesOf = new WeakMap<Ws6LaneShape, Surfaces>();

function describe(shape: Ws6LaneShape, cellIds: readonly string[]): Surfaces {
	const known = surfacesOf.get(shape);
	if (known) return known;
	const digest = createNumberDigest();
	const digests = new Uint32Array(4 * shape.components.length);
	const names = new Map<string, number>();
	for (const [c, { globalIndices, pcg }] of shape.components.entries()) {
		names.set(cellIds[globalIndices[0]!]!, c);
		digest.start();
		digest.add(pcg.n);
		for (const list of [pcg.area, pcg.diagonal, pcg.a, pcg.b, pcg.quarter])
			for (let i = 0; i < list.length; i++) digest.add(list[i]!);
		digest.end(digests, 4 * c);
	}
	const described = { names, digests };
	surfacesOf.set(shape, described);
	return described;
}

const DARK = -1;
const CHANGED = -2;

/** A lane whose digests are known, and which of its surfaces changed. */
export type OpenLane = {
	readonly lane: Pick<Ws6LaneExtensiveInput, 'laneId' | 'committedRoots' | 'nonnegative'>;
	readonly massBefore: number;
	readonly digests: Uint32Array;
	readonly before: readonly KeptLane[];
	readonly surfaces: Surfaces;
	/** For every surface which of `before` holds its light, or `DARK` or `CHANGED`. */
	readonly from: Int8Array;
	/** Its place there. */
	readonly place: Int32Array;
};

export const isChanged = ({ from }: OpenLane, surface: number) => from[surface] === CHANGED;

const digest = createNumberDigest();

export function openLane(
	shape: Ws6LaneShape,
	cellIds: readonly string[],
	{ extensiveSums: sums, ...lane }: Ws6LaneExtensiveInput,
	before: readonly KeptLane[],
): OpenLane {
	const surfaces = describe(shape, cellIds);
	const count = shape.components.length;
	const digests = new Uint32Array(4 * count);
	const from = new Int8Array(count).fill(DARK);
	const place = new Int32Array(count);
	const { areas } = shape;
	const mass = new Float64Array(areas.length);
	for (let i = 0; i < areas.length; i++)
		mass[i] = areas[i]! * (sums[i]! / (areas[i]! * lane.committedRoots));
	for (const [name, c] of surfaces.names) {
		const { globalIndices } = shape.components[c]!;
		let any = false;
		for (let i = 0; i < globalIndices.length && !any; i++) any = sums[globalIndices[i]!] !== 0;
		if (!any) continue;
		const at = 4 * c;
		digest.start(surfaces.digests, at);
		digest.add(lane.committedRoots);
		digest.add(lane.nonnegative === undefined ? 2 : Number(lane.nonnegative));
		for (let i = 0; i < globalIndices.length; i++) digest.add(sums[globalIndices[i]!]!);
		digest.end(digests, at);
		from[c] = CHANGED;
		for (let b = 0; b < before.length && from[c] === CHANGED; b++) {
			const old = before[b]!.surfaces.get(name);
			if (old === undefined) continue;
			const known = before[b]!.digests;
			let same = true;
			for (let k = 0; k < 4; k++) same &&= known[4 * old + k] === digests[at + k];
			if (!same) continue;
			from[c] = b;
			place[c] = old;
		}
	}
	return { lane, massBefore: compensatedSumWs6(mass), digests, before, surfaces, from, place };
}

/** The surfaces that `wanted` marks, as an operator of their own, and which cells it has. */
export function partOfShape(
	shape: Ws6LaneShape,
	wanted: Uint8Array,
): { readonly shape: Ws6LaneShape; readonly cells: Int32Array; readonly surfaces: Int32Array } {
	const surfaces: number[] = [];
	for (let c = 0; c < wanted.length; c++) if (wanted[c]) surfaces.push(c);
	const picked = surfaces.map((c) => shape.components[c]!);
	const cells = new Int32Array(picked.reduce((sum, { pcg }) => sum + pcg.n, 0));
	let n = 0;
	const components = picked.map(({ globalIndices, pcg }) => {
		cells.set(globalIndices, n);
		const globalIndicesHere = Int32Array.from(globalIndices, (_, i) => n + i);
		n += pcg.n;
		return { globalIndices: globalIndicesHere, pcg };
	});
	return {
		shape: {
			areas: Float64Array.from(cells, (cell) => shape.areas[cell]!),
			components,
			maxComponentSize: picked.reduce((most, { pcg }) => Math.max(most, pcg.n), 1),
		},
		cells,
		surfaces: Int32Array.from(surfaces),
	};
}

/** The whole lane from what was solved now and what was kept, and what to keep of it. */
export function closeLane(
	{ areas, components }: Ws6LaneShape,
	{ lane, massBefore, digests, before, surfaces, from, place }: OpenLane,
	solved: { readonly cells: Int32Array; readonly result: Ws6LaneReconstructionResult } | null,
	single: boolean,
): { readonly result: Ws6LaneReconstructionResult; readonly kept: KeptLane | null } {
	const n = areas.length;
	const values = new Float64Array(n);
	const now = solved?.result;
	if (solved && now)
		for (let i = 0; i < solved.cells.length; i++) values[solved.cells[i]!] = now.values[i]!;
	const starts = new Uint32Array(from.length + 1);
	for (let c = 0; c < from.length; c++)
		starts[c + 1] = starts[c]! + (from[c] === DARK ? 0 : components[c]!.pcg.n);
	const light = new (single ? Float32Array : Float64Array)(starts[from.length]!);
	for (let c = 0; c < from.length; c++) {
		if (from[c] === DARK) continue;
		const { globalIndices } = components[c]!;
		const to = starts[c]!;
		if (from[c]! >= 0) {
			const old = before[from[c]!]!;
			const at = old.starts[place[c]!]!;
			for (let i = 0; i < globalIndices.length; i++)
				values[globalIndices[i]!] = old.values[at + i]!;
		}
		for (let i = 0; i < globalIndices.length; i++) light[to + i] = values[globalIndices[i]!]!;
	}
	const mass = new Float64Array(n);
	let minValue = Number.POSITIVE_INFINITY;
	for (let i = 0; i < n; i++) {
		mass[i] = areas[i]! * values[i]!;
		minValue = Math.min(minValue, values[i]!);
	}
	const massAfter = compensatedSumWs6(mass);
	// Kept light brings the worst residual of the lane it is from, so this is a bound.
	const maxRelativeResidualInf = before.reduce(
		(worst, old, b) => (from.includes(b) ? Math.max(worst, old.maxRelativeResidualInf) : worst),
		now?.maxRelativeResidualInf ?? 0,
	);
	const result: Ws6LaneReconstructionResult = Object.freeze({
		ok: now?.ok ?? true,
		laneId: lane.laneId,
		...(now?.reason ? { reason: now.reason } : {}),
		committedRoots: lane.committedRoots,
		values,
		iterations: now?.iterations ?? 0,
		maxRelativeResidualInf,
		massBefore,
		massAfter,
		massDrift: Math.abs(massAfter - massBefore),
		maxComponentMassDrift: now?.maxComponentMassDrift ?? 0,
		minValue,
		nonnegativeInput: lane.nonnegative ?? now?.nonnegativeInput ?? true,
		nonnegativeReSolved: now?.nonnegativeReSolved ?? false,
	});
	if (!result.ok) return { result, kept: null };
	return {
		result,
		kept: { surfaces: surfaces.names, digests, starts, values: light, maxRelativeResidualInf },
	};
}
