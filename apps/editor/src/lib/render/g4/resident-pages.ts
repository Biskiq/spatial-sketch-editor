/**
 * G4 · Chart-aligned 1 m resident page directory, deterministic 64-bit signed
 * integer accumulation (two u32 words with explicit carry propagation), keyed
 * cumulative unbiased rounding, exact `sum - old + new` repair, and adaptive
 * bottom-up pooling with joint 8-replicate regional SE.
 *
 * Design invariants (g4-synthesis.md & Brief A):
 * - Page size is 1 m (level 0); 0.5 m (level 1), 0.25 m (level 2), 0.125 m
 *   (level 3), refined children (level 4+).
 * - All accumulation uses exact two-word signed 64-bit integers (`lo: u32`,
 *   `hi: i32` stored as `u32` two's complement) with a frozen power-of-two
 *   quantum `Q = 2^q` chosen per `(source, lane)` from an absolute contribution
 *   bound before writing. Addition and subtraction form an abelian group modulo
 *   `2^64`, so batch reordering, GPU atomic carries, and `sum - old + new`
 *   repair are bit-identical.
 * - Multi-cell footprint partitions use keyed unbiased rounding with common
 *   cumulative boundaries `cut_i = floor(Q * C_i + U)` so rounded children
 *   telescope identically to the rounded parent total.
 * - Adaptive cell pooling / split decisions use ONLY independent pilot replicate
 *   vectors (never the estimation samples!) with area-weighted split contrast:
 *     `C = Σ m_j²/a_j − m²/A − (Σ Var(m_j)/a_j − Var(m)/A)`.
 * - Regional SE is always computed from joint replicate sums across all cells
 *   in the region (`SE² = Σ_r (x_r − mean)² / (R * (R - 1))`), never diagonal
 *   cell-variance sums.
 */
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';

/** Chart-aligned root page edge in metres (level 0). */
export const RESIDENT_PAGE_SIZE_M = 1.0;

/** One 1 m chart-aligned page and its flat leaf range. */
export type ResidentPage = {
	readonly pageId: number;
	readonly chartKey: string;
	readonly gridX: number;
	readonly gridY: number;
	/** Slice `[leafStart, leafEnd)` into `directory.pageLeaves`. */
	readonly leafStart: number;
	readonly leafEnd: number;
	/** Total covered area across all leaves in this page (m²). */
	readonly coveredAreaM2: number;
};

/**
 * Immutable chart-aligned 1 m page directory over a `ReceiverMesh`.
 * Leaves are ordered deterministically by `cellId` (matching `ws6-terminal-checks`).
 */
export type ResidentPageDirectory = {
	readonly leafCount: number;
	readonly pageCount: number;
	readonly leafIds: readonly string[];
	/** Covered area of leaf `i` (m²). */
	readonly leafAreasM2: Float64Array;
	/** Page index of leaf `i`. */
	readonly leafToPage: Uint32Array;
	/** Leaf indices grouped contiguously by page (`page.leafStart .. page.leafEnd`). */
	readonly pageLeaves: Uint32Array;
	/** Morton/quadtree depth of leaf `i` relative to its 1 m page (0 = 1 m, 3 = 0.125 m, 4+ = refined). */
	readonly leafDepth: Uint8Array;
	/** Local 2D grid coordinates within its 1 m page at level `leafDepth[i]`. */
	readonly leafLocalX: Uint16Array;
	readonly leafLocalY: Uint16Array;
	readonly pages: readonly ResidentPage[];
	readonly leafIndexById: ReadonlyMap<string, number>;
};

const directories = new WeakMap<ReceiverMesh, ResidentPageDirectory>();
/** Leaves between two pauses. */
const STEP = 8192;
/** No page, or no leaf, of another World. */
export const NO_PLACE = 0xffffffff;

/** The chart-aligned 1 m page directory of a mesh: the plan and the field read the same one. */
export function* residentPageDirectorySteps(
	mesh: ReceiverMesh,
): Generator<void, ResidentPageDirectory, void> {
	const known = directories.get(mesh);
	if (known) return known;
	const made = yield* directorySteps(mesh);
	directories.set(mesh, made);
	return made;
}

/** The same at once. */
export function buildResidentPageDirectory(mesh: ReceiverMesh): ResidentPageDirectory {
	const steps = residentPageDirectorySteps(mesh);
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
	}
}

function* directorySteps(mesh: ReceiverMesh): Generator<void, ResidentPageDirectory, void> {
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	const leafCount = leaves.length;
	const leafIds = leaves.map((c) => c.cellId);
	const leafAreasM2 = new Float64Array(leafCount);
	const leafToPage = new Uint32Array(leafCount);
	const leafDepth = new Uint8Array(leafCount);
	const leafLocalX = new Uint16Array(leafCount);
	const leafLocalY = new Uint16Array(leafCount);
	const leafIndexById = new Map<string, number>();

	type PageBucket = {
		readonly chartKey: string;
		readonly gridX: number;
		readonly gridY: number;
		readonly members: number[];
		area: number;
	};
	const buckets: PageBucket[] = [];
	const byChart = new Map<string, Map<string, PageBucket>>();
	yield;

	for (let i = 0; i < leafCount; i++) {
		if (i % STEP === STEP - 1) yield;
		const cell = leaves[i]!;
		leafIndexById.set(cell.cellId, i);
		leafAreasM2[i] = cell.coveredAreaM2;
		const cx = cell.centroidChart[0];
		const cy = cell.centroidChart[1];
		const gx = Math.floor(cx / RESIDENT_PAGE_SIZE_M);
		const gy = Math.floor(cy / RESIDENT_PAGE_SIZE_M);
		let own = byChart.get(cell.chartKey);
		if (!own) byChart.set(cell.chartKey, (own = new Map()));
		const key = `${gx},${gy}`;
		let bucket = own.get(key);
		if (!bucket) {
			bucket = { chartKey: cell.chartKey, gridX: gx, gridY: gy, members: [], area: 0 };
			own.set(key, bucket);
			buckets.push(bucket);
		}
		bucket.members.push(i);
		bucket.area += cell.coveredAreaM2;

		// Infer quadtree level relative to 1 m from cell span.
		const span = Math.max(
			cell.bounds.uMax - cell.bounds.uMin,
			cell.bounds.vMax - cell.bounds.vMin,
			1e-4,
		);
		const depth = Math.max(0, Math.min(8, Math.round(Math.log2(RESIDENT_PAGE_SIZE_M / span))));
		leafDepth[i] = depth;
		const cellsPerSide = 1 << depth;
		const fracX = (cx - gx * RESIDENT_PAGE_SIZE_M) / RESIDENT_PAGE_SIZE_M;
		const fracY = (cy - gy * RESIDENT_PAGE_SIZE_M) / RESIDENT_PAGE_SIZE_M;
		leafLocalX[i] = Math.max(0, Math.min(cellsPerSide - 1, Math.floor(fracX * cellsPerSide)));
		leafLocalY[i] = Math.max(0, Math.min(cellsPerSide - 1, Math.floor(fracY * cellsPerSide)));
	}

	// Deterministic page order: chartKey, gridY, gridX.
	const orderedBuckets = buckets.sort(
		(a, b) =>
			(a.chartKey < b.chartKey ? -1 : a.chartKey > b.chartKey ? 1 : 0) ||
			a.gridY - b.gridY ||
			a.gridX - b.gridX,
	);
	const pages: ResidentPage[] = [];
	const pageLeaves = new Uint32Array(leafCount);
	let cursor = 0;
	for (let p = 0; p < orderedBuckets.length; p++) {
		const b = orderedBuckets[p]!;
		const start = cursor;
		for (const leafIdx of b.members) {
			pageLeaves[cursor++] = leafIdx;
			leafToPage[leafIdx] = p;
		}
		pages.push({
			pageId: p,
			chartKey: b.chartKey,
			gridX: b.gridX,
			gridY: b.gridY,
			leafStart: start,
			leafEnd: cursor,
			coveredAreaM2: b.area,
		});
	}
	return {
		leafCount,
		pageCount: pages.length,
		leafIds,
		leafAreasM2,
		leafToPage,
		pageLeaves,
		leafDepth,
		leafLocalX,
		leafLocalY,
		pages,
		leafIndexById,
	};
}

/** What of a directory outlives its World. */
export type PageTable = Pick<
	ResidentPageDirectory,
	'pages' | 'pageCount' | 'pageLeaves' | 'leafToPage' | 'leafCount'
>;

/** Where the cells of one World are in another, and in which of its pages. */
export type CellPlaces = {
	/** `[leaf, page]` of every leaf of the first World; `NO_PLACE` twice where it is no more. */
	readonly words: Uint32Array;
	/** Leaves of the second World. */
	readonly leafCount: number;
};

export function cellPlaces(leafNow: Uint32Array, now: PageTable): CellPlaces {
	const words = new Uint32Array(2 * leafNow.length);
	for (const [i, leaf] of leafNow.entries()) {
		words[2 * i] = leaf;
		words[2 * i + 1] = leaf === NO_PLACE ? NO_PLACE : now.leafToPage[leaf]!;
	}
	return { words, leafCount: now.leafCount };
}

/** From the first World to the third, by way of the second. */
export function throughPlaces(first: CellPlaces, then: CellPlaces): CellPlaces {
	const words = new Uint32Array(first.words.length).fill(NO_PLACE);
	for (let i = 0; i < words.length; i += 2) {
		const leaf = first.words[i]!;
		if (leaf !== NO_PLACE) words.set(then.words.subarray(2 * leaf, 2 * leaf + 2), i);
	}
	return { words, leafCount: then.leafCount };
}

/**
 * For every page of the present World the page of an earlier one that has the same leaves, all of them
 * and no others; `NO_PLACE` without one. Leaves of a page come by name, so the same are in one order.
 */
export function samePages(
	then: PageTable,
	now: PageTable,
	{ words }: CellPlaces,
): Uint32Array {
	const same = new Uint32Array(now.pageCount).fill(NO_PLACE);
	for (const { pageId, leafStart, leafEnd } of then.pages) {
		const page = words[2 * then.pageLeaves[leafStart]! + 1]!;
		if (page === NO_PLACE) continue;
		const other = now.pages[page]!;
		if (other.leafEnd - other.leafStart !== leafEnd - leafStart) continue;
		let k = leafStart;
		while (
			k < leafEnd &&
			words[2 * then.pageLeaves[k]!] === now.pageLeaves[other.leafStart + k - leafStart]
		)
			k++;
		if (k === leafEnd) same[page] = pageId;
	}
	return same;
}

/**
 * Choose a frozen power-of-two quantum `Q = 2^q` such that `maxTotalAbs * Q < 2^52`
 * (safe inside both IEEE-754 f64 exact integers and signed 64-bit two's complement
 * with > 2,000× overflow headroom for carries and signed cancellations).
 */
export function chooseFrozenQuantum(maxTotalAbs: number): number {
	const bound = Math.max(1e-12, Math.abs(maxTotalAbs));
	// Target `bound * 2^q <= 2^50` so sums + negative differences stay far below 2^62.
	const q = Math.floor(50 - Math.log2(bound));
	const clamped = Math.max(-30, Math.min(50, q));
	return 2 ** clamped;
}

/** Most quanta that all light of one root may be; the kernel refuses a source that has more. */
export const RESIDENT_EVENT_LIMIT = 2 ** 38;

/**
 * The quantum of a source on the GPU: a power of two, by which no value up to `most` passes the
 * event limit. It knows nothing of how many roots are traced, so all prefixes count in one unit.
 */
export function residentQuantum(most: number): number {
	const exponent = Math.floor(
		Math.log2(RESIDENT_EVENT_LIMIT) - Math.log2(Math.max(1e-12, Math.abs(most))),
	);
	return 2 ** Math.max(-30, Math.min(60, exponent));
}

/** Whether no sum of `roots` can leave 64 bits, even where all their light falls on one cell. */
export const residentRootsFit = (roots: number): boolean => roots * RESIDENT_EVENT_LIMIT <= 2 ** 62;

/**
 * Convert a finite signed integer in `[-2^53, 2^53]` to two unsigned 32-bit
 * two's-complement limbs `(lo, hi)`.
 */
export function i53ToLimbs(value: number): readonly [number, number] {
	const v = Math.trunc(value);
	const lo = v >>> 0;
	const hi = Math.floor((v - lo) / 4294967296) >>> 0;
	return [lo, hi];
}

/** Convert two unsigned 32-bit two's-complement limbs `(lo, hi)` back to signed JS number. */
export function limbsToSigned(lo: number, hi: number): number {
	return (lo >>> 0) + (hi | 0) * 4294967296;
}

/**
 * Order-independent two-word signed 64-bit addition into `words[2*idx .. 2*idx+1]`.
 * Matches WGSL `atomicAdd` carry-propagation semantics identically.
 */
export function addLimbsAt(
	words: Uint32Array,
	idx: number,
	deltaLo: number,
	deltaHi: number,
): void {
	const at = idx * 2;
	const oldLo = words[at]!;
	const nextLo = (oldLo + (deltaLo >>> 0)) >>> 0;
	const carry = nextLo < oldLo ? 1 : 0;
	words[at] = nextLo;
	words[at + 1] = (words[at + 1]! + (deltaHi >>> 0) + carry) >>> 0;
}

/**
 * Keyed unbiased rounding of a single signed value `v` with frozen quantum `Q`
 * and root-keyed uniform `u ∈ [0, 1)`.
 * Satisfies `E[roundUnbiased(v, Q, u) / Q] === v`.
 */
export function roundUnbiased(v: number, quantum: number, u: number): number {
	return Math.floor(v * quantum + u);
}

/**
 * Keyed unbiased rounding of an ordered multi-cell partition `values` with one
 * shared root-keyed uniform `u ∈ [0, 1)`.
 *
 * Uses common cumulative boundaries `cut_k = floor(Q * Σ_{j < k} values[j] + u)`
 * so the returned integer shares `out[k] = cut_{k+1} - cut_k` telescope
 * IDENTICALLY to `floor(Q * Σ values + u)` with zero cumulative rounding drift.
 */
export function roundPartitionTelescoping(
	values: readonly number[],
	quantum: number,
	u: number,
): Int32Array | Float64Array {
	const out = new Float64Array(values.length);
	let cum = 0;
	let prevCut = Math.floor(u); // 0 for u in [0, 1)
	for (let i = 0; i < values.length; i++) {
		cum += values[i]!;
		const nextCut = Math.floor(cum * quantum + u);
		out[i] = nextCut - prevCut;
		prevCut = nextCut;
	}
	return out;
}

/**
 * Resident 64-bit signed integer accumulator for one source across `replicates`
 * and `lanes` over a `ResidentPageDirectory`.
 *
 * Layout: `words[2 * (((rep * leafCount + leafIdx) * lanes) + lane) + {0,1}]`.
 */
export class ResidentSourceAccumulator {
	readonly leafCount: number;
	readonly replicates: number;
	readonly lanes: number;
	readonly quantums: Float64Array;
	readonly words: Uint32Array;
	readonly rootCounts: Uint32Array;

	constructor(leafCount: number, replicates: number, lanes: number, quantums: readonly number[]) {
		if (quantums.length !== lanes) throw new Error('resident-accumulator: quantum mismatch');
		this.leafCount = leafCount;
		this.replicates = replicates;
		this.lanes = lanes;
		this.quantums = Float64Array.from(quantums);
		this.words = new Uint32Array(replicates * leafCount * lanes * 2);
		this.rootCounts = new Uint32Array(replicates);
	}

	private slot(rep: number, leafIdx: number, lane: number): number {
		return (rep * this.leafCount + leafIdx) * this.lanes + lane;
	}

	/** Add a signed quantized integer delta (or subtract by negating `qInt`). */
	addQuantized(rep: number, leafIdx: number, lane: number, qInt: number): void {
		if (qInt === 0) return;
		const [lo, hi] = i53ToLimbs(qInt);
		addLimbsAt(this.words, this.slot(rep, leafIdx, lane), lo, hi);
	}

	/** Add an unquantized contribution using keyed unbiased rounding. */
	addDeposit(
		rep: number,
		leafIdx: number,
		lane: number,
		value: number,
		u: number,
		sign: 1 | -1 = 1,
	): number {
		const qInt = roundUnbiased(value, this.quantums[lane]!, u) * sign;
		this.addQuantized(rep, leafIdx, lane, qInt);
		return qInt;
	}

	/**
	 * Deposit an ordered multi-cell footprint partition with telescoping cumulative
	 * rounding so `Σ_k rounded_k === floor(Q * total + u)`.
	 */
	addFootprintPartition(
		rep: number,
		lane: number,
		leafIndices: readonly number[],
		values: readonly number[],
		u: number,
		sign: 1 | -1 = 1,
	): void {
		const qShares = roundPartitionTelescoping(values, this.quantums[lane]!, u);
		for (let i = 0; i < leafIndices.length; i++) {
			const q = qShares[i]! * sign;
			if (q !== 0) this.addQuantized(rep, leafIndices[i]!, lane, q);
		}
	}

	/** Read exact extensive sum for `(rep, leafIdx, lane)`. */
	readExtensive(rep: number, leafIdx: number, lane: number): number {
		const at = this.slot(rep, leafIdx, lane) * 2;
		return limbsToSigned(this.words[at]!, this.words[at + 1]!) / this.quantums[lane]!;
	}

	/**
	 * Read joint regional mean and standard error across all replicates for an
	 * arbitrary set of leaves (extensive flux when `areasM2 == null`, or density
	 * over the union area when `asDensity == true`).
	 *
	 * Preserves all cross-cell covariance because leaves are summed within each
	 * replicate BEFORE computing variance across replicates.
	 */
	readJointRegion(
		leafIndices: readonly number[],
		lane: number,
		totalAreaM2?: number,
	): {
		readonly mean: number;
		readonly se: number;
		readonly perReplicate: readonly number[];
	} {
		const R = this.replicates;
		const vals = new Array<number>(R);
		const invQ = 1 / this.quantums[lane]!;
		const invArea = totalAreaM2 && totalAreaM2 > 0 ? 1 / totalAreaM2 : 1;
		let sum = 0;
		for (let r = 0; r < R; r++) {
			const n = this.rootCounts[r]!;
			let loSum = 0;
			let hiSum = 0;
			// Sum exact 64-bit limbs across leaves in this replicate first.
			for (let k = 0; k < leafIndices.length; k++) {
				const at = this.slot(r, leafIndices[k]!, lane) * 2;
				const nextLo = (loSum + this.words[at]!) >>> 0;
				const carry = nextLo < loSum ? 1 : 0;
				loSum = nextLo;
				hiSum = (hiSum + this.words[at + 1]! + carry) >>> 0;
			}
			const extensive = limbsToSigned(loSum, hiSum) * invQ;
			const val = n > 0 ? (extensive / n) * invArea : 0;
			vals[r] = val;
			sum += val;
		}
		const mean = sum / R;
		let ss = 0;
		for (let r = 0; r < R; r++) {
			const d = vals[r]! - mean;
			ss += d * d;
		}
		const se = R > 1 ? Math.sqrt(ss / (R * (R - 1))) : 0;
		return { mean, se, perReplicate: vals };
	}

	/**
	 * Export replicate extensive sums as `Float64Array` in `[rep][leaf][lane]`
	 * order, compatible with `Ws6ReplicateLeafSums`.
	 */
	toReplicateLeafSums(): {
		readonly roots: readonly number[];
		readonly dimension: number;
		readonly sums: Float64Array;
	} {
		const { replicates, leafCount, lanes, quantums, words } = this;
		const sums = new Float64Array(replicates * leafCount * lanes);
		for (let r = 0; r < replicates; r++) {
			for (let leaf = 0; leaf < leafCount; leaf++) {
				const base = (r * leafCount + leaf) * lanes;
				for (let l = 0; l < lanes; l++) {
					const at = (base + l) * 2;
					sums[base + l] = limbsToSigned(words[at]!, words[at + 1]!) / quantums[l]!;
				}
			}
		}
		return {
			roots: Array.from(this.rootCounts),
			dimension: lanes,
			sums,
		};
	}
}

/**
 * Pack sparse telescoping integer deposits from a multi-cell partition into
 * GPU upload words `[slotIndex, lo, hi, 0]` for `addSparseI64`.
 */
export function packTelescopingSparseDeltas(input: {
	readonly leafCount: number;
	readonly rep: number;
	readonly lane: number;
	readonly leafIndices: readonly number[];
	readonly values: readonly number[];
	readonly quantum: number;
	readonly uniformU: number;
	readonly sign?: 1 | -1;
}): Uint32Array {
	const sign = input.sign ?? 1;
	const qShares = roundPartitionTelescoping(input.values, input.quantum, input.uniformU);
	const out: number[] = [];
	for (let i = 0; i < input.leafIndices.length; i++) {
		const q = qShares[i]! * sign;
		if (q === 0) continue;
		const [lo, hi] = i53ToLimbs(q);
		const slot = (input.rep * input.leafCount + input.leafIndices[i]!) * 3 + input.lane;
		out.push(slot, lo, hi, 0);
	}
	return Uint32Array.from(out);
}

/**
 * Area-weighted adaptive 1 m page split contrast evaluated strictly on independent
 * pilot replicate vectors (never production estimation samples):
 *
 *   C = Σ (m_j² / a_j) − m² / A − (Σ (Var(m_j) / a_j) − Var(m) / A)
 *
 * Returns the page-local split decision per 1 m page with 2:1 neighbor level closure
 * (never coarsening below the 0.125 m exhibition base or breaking fixed probes).
 */
export type AdaptivePageDecision = {
	readonly pageId: number;
	readonly chartKey: string;
	readonly gridX: number;
	readonly gridY: number;
	/** Target quadtree depth within the 1 m page (0 = 1 m, 3 = 0.125 m, 4+ = refined). */
	readonly targetDepth: number;
	readonly contrast: number;
	readonly pooledMean: number;
	readonly pooledSe: number;
};

export function evaluateAdaptivePageSplits(input: {
	readonly directory: ResidentPageDirectory;
	/** Pilot replicate extensive sums `[rep][leaf]` (length = replicates * leafCount). */
	readonly pilotReplicateLeafSums: Float64Array;
	readonly replicates: number;
	/** Minimum depth preserved on exhibition base (3 = 0.125 m). */
	readonly minDepth?: number;
	readonly maxDepth?: number;
	/** Positive contrast threshold above noise floor to trigger refinement. */
	readonly contrastFloor?: number;
}): readonly AdaptivePageDecision[] {
	const { directory, pilotReplicateLeafSums, replicates } = input;
	const minDepth = input.minDepth ?? 3;
	const maxDepth = input.maxDepth ?? 5;
	const contrastFloor = input.contrastFloor ?? 1e-12;
	const R = Math.max(1, replicates);
	const leafCount = directory.leafCount;

	const rawDecisions: {
		pageId: number;
		chartKey: string;
		gridX: number;
		gridY: number;
		targetDepth: number;
		contrast: number;
		pooledMean: number;
		pooledSe: number;
	}[] = [];

	const pageByCoord = new Map<string, number>();

	for (const page of directory.pages) {
		pageByCoord.set(`${page.chartKey}\0${page.gridX},${page.gridY}`, page.pageId);
		const A = Math.max(1e-12, page.coveredAreaM2);
		const count = page.leafEnd - page.leafStart;
		const pageRep = new Float64Array(R);
		let maxLeafDepth = minDepth;
		let sumChildEnergy = 0;
		let sumChildVarOverArea = 0;

		for (let k = page.leafStart; k < page.leafEnd; k++) {
			const li = directory.pageLeaves[k]!;
			const aj = Math.max(1e-12, directory.leafAreasM2[li]!);
			const d = directory.leafDepth[li]!;
			if (d > maxLeafDepth) maxLeafDepth = d;
			let mj = 0;
			for (let r = 0; r < R; r++) {
				const v = pilotReplicateLeafSums[r * leafCount + li]!;
				mj += v;
				pageRep[r]! += v;
			}
			mj /= R;
			let ssj = 0;
			for (let r = 0; r < R; r++) {
				const diff = pilotReplicateLeafSums[r * leafCount + li]! - mj;
				ssj += diff * diff;
			}
			const varMeanJ = R > 1 ? ssj / (R * (R - 1)) : 0;
			sumChildEnergy += (mj * mj) / aj;
			sumChildVarOverArea += varMeanJ / aj;
		}

		let m = 0;
		for (let r = 0; r < R; r++) m += pageRep[r]!;
		m /= R;
		let ss = 0;
		for (let r = 0; r < R; r++) {
			const diff = pageRep[r]! - m;
			ss += diff * diff;
		}
		const varMean = R > 1 ? ss / (R * (R - 1)) : 0;
		const contrast = sumChildEnergy - (m * m) / A - (sumChildVarOverArea - varMean / A);

		let targetDepth = Math.max(minDepth, Math.min(maxDepth, maxLeafDepth));
		if (count > 1 && contrast > contrastFloor && targetDepth < maxDepth) {
			targetDepth = Math.min(maxDepth, targetDepth + 1);
		}
		rawDecisions.push({
			pageId: page.pageId,
			chartKey: page.chartKey,
			gridX: page.gridX,
			gridY: page.gridY,
			targetDepth,
			contrast,
			pooledMean: m,
			pooledSe: Math.sqrt(Math.max(0, varMean)),
		});
	}

	// Enforce 2:1 neighbor balance across adjacent 1 m pages on the same chart.
	let changed = true;
	let passes = 0;
	while (changed && passes < 16) {
		changed = false;
		passes++;
		for (const d of rawDecisions) {
			const neighbors = [
				`${d.chartKey}\0${d.gridX - 1},${d.gridY}`,
				`${d.chartKey}\0${d.gridX + 1},${d.gridY}`,
				`${d.chartKey}\0${d.gridX},${d.gridY - 1}`,
				`${d.chartKey}\0${d.gridX},${d.gridY + 1}`,
			];
			for (const nKey of neighbors) {
				const nId = pageByCoord.get(nKey);
				if (nId === undefined) continue;
				const nb = rawDecisions[nId]!;
				if (nb.targetDepth > d.targetDepth + 1) {
					d.targetDepth = nb.targetDepth - 1;
					changed = true;
				}
			}
		}
	}

	return rawDecisions;
}

export type { ReceiverCell };
