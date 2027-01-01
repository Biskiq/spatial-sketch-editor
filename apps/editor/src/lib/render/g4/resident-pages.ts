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
import type { Polygon2 } from './chart-geometry';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
import { packedLinksOf, type PackedFaceLinks } from './receiver-links';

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
 * Single authoritative directory for photons, gathers, production fields, and reverse dependencies.
 * Leaves are ordered deterministically by `cellId` (matching `ws6-terminal-checks`).
 */
export type ResidentPageDirectory = {
	/** Monotonic immutable generation ID for this directory publication. */
	readonly generation: number;
	readonly leafCount: number;
	readonly pageCount: number;
	readonly leafIds: readonly string[];
	/** Chart key (occurrence/face/side) of leaf `i`. */
	readonly leafChartKeys: readonly string[];
	/** Base cell ID of leaf `i` (used for inherited patch and base-tile membership). */
	readonly leafBaseCellIds: readonly string[];
	/** Barrier group of leaf `i` (semantic connectivity boundary). */
	readonly leafBarrierGroups: readonly string[];
	/** Connected component ID of leaf `i` (semantic component membership). */
	readonly leafComponentIds: readonly string[];
	/** Chart area scale of leaf `i` (m² per unit chart area). */
	readonly leafChartAreaScaleM2: Float64Array;
	/** Covered area of leaf `i` (m²). */
	readonly leafAreasM2: Float64Array;
	/** Chart-space centroid `[u, v]` of leaf `i` (`2 * leafCount`). */
	readonly leafCentroids: Float64Array;
	/** Chart-space bounds `[uMin, vMin, uMax, vMax]` of leaf `i` (`4 * leafCount`). */
	readonly leafBounds: Float64Array;
	/** Exact chart-space polygon of leaf `i` (reference into mesh cell, or `null` for synthetic cells). */
	readonly leafPolygons: readonly (Polygon2 | null)[];
	/** Exact count of incident face links touching leaf `i`. */
	readonly leafFaceCount: Uint32Array;
	/** Deterministic revision of all incident face links & proved seams touching leaf `i`. */
	readonly leafFaceRevision: Uint32Array;
	/** Packed face links of the owning mesh when available (for exact face/seam equality verification). */
	readonly packedLinks: PackedFaceLinks | null;
	/** Per-leaf CSR offsets into `leafFaceOrder` (`length === leafCount + 1`) when `packedLinks` is present. */
	readonly leafFaceStart: Uint32Array | null;
	/** Incident packed link indices per leaf in canonical link order when `packedLinks` is present. */
	readonly leafFaceOrder: Uint32Array | null;
	/** Deterministic content revision of leaf `i` (chart, area, centroid, bounds, polygon, faces, depth, local coords). */
	readonly leafCoverageRevision: Uint32Array;
	/** Page index of leaf `i`. */
	readonly leafToPage: Uint32Array;
	/** Leaf indices grouped contiguously by page (`page.leafStart .. page.leafEnd`). */
	readonly pageLeaves: Uint32Array;
	/** Combined content revision of page `p` over its ordered leaves. */
	readonly pageCoverageRevision: Uint32Array;
	/** 4×4 sub-tile occupancy mask within each 1 m page. */
	readonly pageOccupancyMask: Uint32Array;
	/** Sub-tile split mask (leaves refined deeper than 0.125 m base) within each 1 m page. */
	readonly pageSplitMask: Uint32Array;
	/** Morton/quadtree depth of leaf `i` relative to its 1 m page (0 = 1 m, 3 = 0.125 m, 4+ = refined). */
	readonly leafDepth: Uint8Array;
	/** Local 2D grid coordinates within its 1 m page at level `leafDepth[i]`. */
	readonly leafLocalX: Uint16Array;
	readonly leafLocalY: Uint16Array;
	readonly pages: readonly ResidentPage[];
	readonly leafIndexById: ReadonlyMap<string, number>;
	/** Reverse dependency index: chartKey -> ordered pageIds belonging to that chart. */
	readonly chartToPages: ReadonlyMap<string, Uint32Array>;
};

/** Exact structural diff between two immutable `ResidentPageDirectory` generations. */
export type ResidentDirectoryDiff = {
	/** For each leaf of `now`, its index in `before` if identity and coverage revision match, else `NO_PLACE`. */
	readonly cellThen: Uint32Array;
	/** For each leaf of `before`, its index in `now` if identity and coverage revision match, else `NO_PLACE`. */
	readonly leafNow: Uint32Array;
	/** For each page of `now`, its matching unchanged page in `before`, else `NO_PLACE`. */
	readonly samePage: Uint32Array;
	/** Ordered list of page IDs in `now` that changed or are new. */
	readonly dirtyPages: Uint32Array;
	/** Ordered list of leaf indices in `now` whose identity or coverage changed. */
	readonly dirtyLeaves: Uint32Array;
	readonly untouchedPages: number;
	readonly untouchedLeaves: number;
};

/**
 * Unified immutable publication root binding photons, gathers, production fields,
 * reverse dependencies, and C2-preserved bounds/energy records to one directory generation.
 */
export type ResidentDirectoryPublication<TPhoton = unknown, TGather = unknown, TField = unknown> = {
	readonly directory: ResidentPageDirectory;
	readonly photons: ReadonlyMap<string, TPhoton>;
	readonly gathers: ReadonlyMap<string, TGather>;
	readonly field: TField | null;
	readonly reverseDeps: {
		readonly chartToPages: ReadonlyMap<string, Uint32Array>;
		readonly leafToPatch?: ReadonlyMap<string, string>;
		readonly objectiveToLeaves?: ReadonlyMap<string, Uint32Array>;
	};
	readonly energyRecords?: ReadonlyMap<
		string,
		{
			readonly launchPowerW: number;
			readonly absorbedPowerW: number;
			readonly escapedPowerW: number;
			readonly diffuseRemovedW: number;
			readonly uncertainPowerW: number;
		}
	>;
};

let nextDirectoryGeneration = 1;
const directories = new WeakMap<ReceiverMesh, ResidentPageDirectory>();
const directoryDiffs = new WeakMap<
	ResidentPageDirectory,
	WeakMap<ResidentPageDirectory, ResidentDirectoryDiff>
>();
/** Leaves between two pauses. */
const STEP = 1024;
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

function hashMixU32(h: number, v: number): number {
	return Math.imul(h ^ (v >>> 0), 0x01000193) >>> 0;
}

const f64Scratch = new Float64Array(1);
const u32Scratch = new Uint32Array(f64Scratch.buffer);
function hashMixF64(h: number, v: number): number {
	f64Scratch[0] = v;
	return hashMixU32(hashMixU32(h, u32Scratch[0]!), u32Scratch[1]!);
}

function hashMixStr(h: number, s: string): number {
	for (let i = 0; i < s.length; i++) h = hashMixU32(h, s.charCodeAt(i));
	return h;
}

function samePolygon(a: Polygon2 | null, b: Polygon2 | null): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let k = 0; k < a.length; k++) {
		if (a[k]![0] !== b[k]![0] || a[k]![1] !== b[k]![1]) return false;
	}
	return true;
}

function sameCanonicalIncidentFaces(
	before: ResidentPageDirectory,
	oldIdx: number,
	now: ResidentPageDirectory,
	nowIdx: number,
): boolean {
	const count = now.leafFaceCount[nowIdx]!;
	if (before.leafFaceCount[oldIdx] !== count) return false;
	if (count === 0) return true;
	const linksA = before.packedLinks;
	const linksB = now.packedLinks;
	const startA = before.leafFaceStart;
	const orderA = before.leafFaceOrder;
	const startB = now.leafFaceStart;
	const orderB = now.leafFaceOrder;
	if (!linksA || !linksB || !startA || !orderA || !startB || !orderB) {
		// Conservative refusal when exact canonical adjacency proof is unavailable.
		return false;
	}
	const offA = startA[oldIdx]!;
	const offB = startB[nowIdx]!;
	if (startA[oldIdx + 1]! - offA !== count || startB[nowIdx + 1]! - offB !== count) return false;
	for (let m = 0; m < count; m++) {
		const kA = orderA[offA + m]!;
		const kB = orderB[offB + m]!;
		const partnerA =
			linksA.cellA[kA] === oldIdx
				? before.leafIds[linksA.cellB[kA]!]!
				: before.leafIds[linksA.cellA[kA]!]!;
		const partnerB =
			linksB.cellA[kB] === nowIdx
				? now.leafIds[linksB.cellB[kB]!]!
				: now.leafIds[linksB.cellA[kB]!]!;
		if (partnerA !== partnerB) return false;
		if (linksA.acrossProvedSeam[kA] !== linksB.acrossProvedSeam[kB]) return false;
		const eStartA = linksA.edgeStart[kA]!;
		const eEndA = linksA.edgeStart[kA + 1]!;
		const eStartB = linksB.edgeStart[kB]!;
		const eEndB = linksB.edgeStart[kB + 1]!;
		const fragCount = eEndA - eStartA;
		if (eEndB - eStartB !== fragCount) return false;
		const baseA = eStartA * 5;
		const baseB = eStartB * 5;
		for (let f = 0; f < fragCount * 5; f++) {
			if (linksA.edges[baseA + f] !== linksB.edges[baseB + f]) return false;
		}
	}
	return true;
}

function* directorySteps(mesh: ReceiverMesh): Generator<void, ResidentPageDirectory, void> {
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	const leafCount = leaves.length;
	const leafIds = leaves.map((c) => c.cellId);
	const leafChartKeys = leaves.map((c) => c.chartKey);
	const leafBaseCellIds = leaves.map((c) => c.baseCellId ?? c.cellId);
	const leafBarrierGroups = leaves.map((c) => c.barrierGroup ?? '');
	const leafComponentIds = leaves.map((c) => c.connectedComponentId ?? '');
	const leafChartAreaScaleM2 = new Float64Array(leafCount);
	const leafAreasM2 = new Float64Array(leafCount);
	const leafCentroids = new Float64Array(leafCount * 2);
	const leafBounds = new Float64Array(leafCount * 4);
	const leafPolygons: (Polygon2 | null)[] = new Array(leafCount);
	const leafFaceCount = new Uint32Array(leafCount);
	const leafFaceRevision = new Uint32Array(leafCount).fill(0x811c9dc5);
	const leafCoverageRevision = new Uint32Array(leafCount);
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
		occupancyMask: number;
		splitMask: number;
	};
	const buckets: PageBucket[] = [];
	const byChart = new Map<string, Map<string, PageBucket>>();
	yield;

	for (let i = 0; i < leafCount; i++) {
		if (i % STEP === STEP - 1) yield;
		const cell = leaves[i]!;
		leafIndexById.set(cell.cellId, i);
		const chartAreaScale = cell.chartAreaScaleM2 ?? 1;
		leafChartAreaScaleM2[i] = chartAreaScale;
		leafAreasM2[i] = cell.coveredAreaM2;
		const cx = cell.centroidChart[0];
		const cy = cell.centroidChart[1];
		leafCentroids[2 * i] = cx;
		leafCentroids[2 * i + 1] = cy;
		leafBounds[4 * i] = cell.bounds.uMin;
		leafBounds[4 * i + 1] = cell.bounds.vMin;
		leafBounds[4 * i + 2] = cell.bounds.uMax;
		leafBounds[4 * i + 3] = cell.bounds.vMax;
		const poly = Array.isArray(cell.polygon) ? cell.polygon : null;
		leafPolygons[i] = poly;
		const gx = Math.floor(cx / RESIDENT_PAGE_SIZE_M);
		const gy = Math.floor(cy / RESIDENT_PAGE_SIZE_M);
		let own = byChart.get(cell.chartKey);
		if (!own) byChart.set(cell.chartKey, (own = new Map()));
		const key = `${gx},${gy}`;
		let bucket = own.get(key);
		if (!bucket) {
			bucket = {
				chartKey: cell.chartKey,
				gridX: gx,
				gridY: gy,
				members: [],
				area: 0,
				occupancyMask: 0,
				splitMask: 0,
			};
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
		const lx = Math.max(0, Math.min(cellsPerSide - 1, Math.floor(fracX * cellsPerSide)));
		const ly = Math.max(0, Math.min(cellsPerSide - 1, Math.floor(fracY * cellsPerSide)));
		leafLocalX[i] = lx;
		leafLocalY[i] = ly;

		const subX = Math.max(0, Math.min(3, Math.floor(fracX * 4)));
		const subY = Math.max(0, Math.min(3, Math.floor(fracY * 4)));
		const subBit = 1 << (subY * 4 + subX);
		bucket.occupancyMask |= subBit;
		if (depth > 3) bucket.splitMask |= subBit;

		let rev = 0x811c9dc5;
		rev = hashMixStr(rev, cell.chartKey);
		rev = hashMixStr(rev, leafBaseCellIds[i]!);
		rev = hashMixStr(rev, leafBarrierGroups[i]!);
		rev = hashMixStr(rev, leafComponentIds[i]!);
		rev = hashMixF64(rev, chartAreaScale);
		rev = hashMixF64(rev, cell.coveredAreaM2);
		rev = hashMixF64(rev, cx);
		rev = hashMixF64(rev, cy);
		rev = hashMixF64(rev, cell.bounds.uMin);
		rev = hashMixF64(rev, cell.bounds.vMin);
		rev = hashMixF64(rev, cell.bounds.uMax);
		rev = hashMixF64(rev, cell.bounds.vMax);
		if (poly) {
			rev = hashMixU32(rev, poly.length);
			for (let v = 0; v < poly.length; v++) {
				rev = hashMixF64(rev, poly[v]![0]);
				rev = hashMixF64(rev, poly[v]![1]);
			}
		}
		rev = hashMixU32(rev, (depth << 16) | (lx << 8) | ly);
		leafCoverageRevision[i] = rev;
	}

	// Fold incident face geometry, adjacency, and proved-seam flags into each leaf's revision.
	const packedLinks = packedLinksOf(mesh) ?? null;
	let leafFaceStart: Uint32Array | null = null;
	let leafFaceOrder: Uint32Array | null = null;
	if (packedLinks && packedLinks.leaves.length === leafCount) {
		const { cellA, cellB, edgeStart, edges, acrossProvedSeam } = packedLinks;
		for (let k = 0; k < cellA.length; k++) {
			if (k % STEP === STEP - 1) yield;
			const ia = cellA[k]!;
			const ib = cellB[k]!;
			const eStart = edgeStart[k]!;
			const eEnd = edgeStart[k + 1]!;
			let fh = 0x811c9dc5;
			fh = hashMixStr(fh, leafIds[ia]!);
			fh = hashMixStr(fh, leafIds[ib]!);
			fh = hashMixU32(fh, acrossProvedSeam[k]!);
			fh = hashMixU32(fh, eEnd - eStart);
			for (let e = eStart * 5; e < eEnd * 5; e++) fh = hashMixF64(fh, edges[e]!);
			leafFaceCount[ia]!++;
			leafFaceCount[ib]!++;
			leafFaceRevision[ia] = hashMixU32(leafFaceRevision[ia]!, fh);
			leafFaceRevision[ib] = hashMixU32(leafFaceRevision[ib]!, fh);
		}
		leafFaceStart = new Uint32Array(leafCount + 1);
		for (let i = 0; i < leafCount; i++)
			leafFaceStart[i + 1] = leafFaceStart[i]! + leafFaceCount[i]!;
		const faceCursor = leafFaceStart.slice();
		leafFaceOrder = new Uint32Array(2 * cellA.length);
		yield;
		for (let k = 0; k < cellA.length; k++) {
			leafFaceOrder[faceCursor[cellA[k]!]!++] = k;
			leafFaceOrder[faceCursor[cellB[k]!]!++] = k;
		}
	} else if (Array.isArray(mesh.faceLinks) && mesh.faceLinks.length > 0) {
		for (let k = 0; k < mesh.faceLinks.length; k++) {
			if (k % STEP === STEP - 1) yield;
			const link = mesh.faceLinks[k]!;
			const ia = leafIndexById.get(link.cellA);
			const ib = leafIndexById.get(link.cellB);
			if (ia === undefined || ib === undefined) continue;
			let fh = 0x811c9dc5;
			fh = hashMixStr(fh, link.cellA);
			fh = hashMixStr(fh, link.cellB);
			fh = hashMixU32(fh, link.acrossProvedSeam ? 1 : 0);
			fh = hashMixU32(fh, link.fragments.length);
			for (const frag of link.fragments) {
				fh = hashMixF64(fh, frag.lengthM);
				fh = hashMixF64(fh, frag.startChart[0]);
				fh = hashMixF64(fh, frag.startChart[1]);
				fh = hashMixF64(fh, frag.endChart[0]);
				fh = hashMixF64(fh, frag.endChart[1]);
			}
			leafFaceCount[ia]!++;
			leafFaceCount[ib]!++;
			leafFaceRevision[ia] = hashMixU32(leafFaceRevision[ia]!, fh);
			leafFaceRevision[ib] = hashMixU32(leafFaceRevision[ib]!, fh);
		}
	}
	yield;
	for (let i = 0; i < leafCount; i++) {
		leafCoverageRevision[i] = hashMixU32(
			hashMixU32(leafCoverageRevision[i]!, leafFaceCount[i]!),
			leafFaceRevision[i]!,
		);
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
	const pageCoverageRevision = new Uint32Array(orderedBuckets.length);
	const pageOccupancyMask = new Uint32Array(orderedBuckets.length);
	const pageSplitMask = new Uint32Array(orderedBuckets.length);
	const chartPageLists = new Map<string, number[]>();
	let cursor = 0;
	for (let p = 0; p < orderedBuckets.length; p++) {
		const b = orderedBuckets[p]!;
		const start = cursor;
		let pRev = hashMixU32(hashMixU32(0x811c9dc5, b.gridX), b.gridY);
		for (const leafIdx of b.members) {
			pageLeaves[cursor++] = leafIdx;
			leafToPage[leafIdx] = p;
			pRev = hashMixU32(pRev, leafCoverageRevision[leafIdx]!);
		}
		pageCoverageRevision[p] = pRev;
		pageOccupancyMask[p] = b.occupancyMask;
		pageSplitMask[p] = b.splitMask;
		let list = chartPageLists.get(b.chartKey);
		if (!list) chartPageLists.set(b.chartKey, (list = []));
		list.push(p);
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
	const chartToPages = new Map<string, Uint32Array>();
	for (const [chartKey, list] of chartPageLists) {
		chartToPages.set(chartKey, Uint32Array.from(list));
	}
	return {
		generation: nextDirectoryGeneration++,
		leafCount,
		pageCount: pages.length,
		leafIds,
		leafChartKeys,
		leafBaseCellIds,
		leafBarrierGroups,
		leafComponentIds,
		leafChartAreaScaleM2,
		leafAreasM2,
		leafCentroids,
		leafBounds,
		leafPolygons,
		leafFaceCount,
		leafFaceRevision,
		packedLinks,
		leafFaceStart,
		leafFaceOrder,
		leafCoverageRevision,
		leafToPage,
		pageLeaves,
		pageCoverageRevision,
		pageOccupancyMask,
		pageSplitMask,
		leafDepth,
		leafLocalX,
		leafLocalY,
		pages,
		leafIndexById,
		chartToPages,
	};
}

/**
 * Compute (and memoize) the exact structural diff between two immutable `ResidentPageDirectory`
 * generations. Shared across photons, gathers, production fields, and incremental planning.
 */
export function diffPageDirectories(
	before: ResidentPageDirectory,
	now: ResidentPageDirectory,
): ResidentDirectoryDiff {
	let byNow = directoryDiffs.get(before);
	if (!byNow) directoryDiffs.set(before, (byNow = new WeakMap()));
	const cached = byNow.get(now);
	if (cached) return cached;

	const cellThen = new Uint32Array(now.leafCount).fill(NO_PLACE);
	const leafNow = new Uint32Array(before.leafCount).fill(NO_PLACE);
	const dirtyLeavesList: number[] = [];
	let untouchedLeaves = 0;

	if (before === now) {
		for (let i = 0; i < now.leafCount; i++) {
			cellThen[i] = i;
			leafNow[i] = i;
		}
		const samePage = Uint32Array.from({ length: now.pageCount }, (_, p) => p);
		const diff: ResidentDirectoryDiff = {
			cellThen,
			leafNow,
			samePage,
			dirtyPages: new Uint32Array(0),
			dirtyLeaves: new Uint32Array(0),
			untouchedPages: now.pageCount,
			untouchedLeaves: now.leafCount,
		};
		byNow.set(now, diff);
		return diff;
	}

	for (let i = 0; i < now.leafCount; i++) {
		const id = now.leafIds[i]!;
		const old = before.leafIndexById.get(id);
		if (
			old !== undefined &&
			before.leafCoverageRevision[old] === now.leafCoverageRevision[i] &&
			before.leafAreasM2[old] === now.leafAreasM2[i] &&
			before.leafChartKeys[old] === now.leafChartKeys[i] &&
			before.leafBaseCellIds[old] === now.leafBaseCellIds[i] &&
			before.leafBarrierGroups[old] === now.leafBarrierGroups[i] &&
			before.leafComponentIds[old] === now.leafComponentIds[i] &&
			before.leafChartAreaScaleM2[old] === now.leafChartAreaScaleM2[i] &&
			before.leafCentroids[2 * old] === now.leafCentroids[2 * i] &&
			before.leafCentroids[2 * old + 1] === now.leafCentroids[2 * i + 1] &&
			before.leafBounds[4 * old] === now.leafBounds[4 * i] &&
			before.leafBounds[4 * old + 1] === now.leafBounds[4 * i + 1] &&
			before.leafBounds[4 * old + 2] === now.leafBounds[4 * i + 2] &&
			before.leafBounds[4 * old + 3] === now.leafBounds[4 * i + 3] &&
			before.leafFaceCount[old] === now.leafFaceCount[i] &&
			before.leafFaceRevision[old] === now.leafFaceRevision[i] &&
			samePolygon(before.leafPolygons[old] ?? null, now.leafPolygons[i] ?? null) &&
			sameCanonicalIncidentFaces(before, old, now, i) &&
			before.leafDepth[old] === now.leafDepth[i] &&
			before.leafLocalX[old] === now.leafLocalX[i] &&
			before.leafLocalY[old] === now.leafLocalY[i]
		) {
			cellThen[i] = old;
			leafNow[old] = i;
			untouchedLeaves++;
		} else {
			dirtyLeavesList.push(i);
		}
	}

	const samePage = new Uint32Array(now.pageCount).fill(NO_PLACE);
	const dirtyPagesList: number[] = [];
	let untouchedPages = 0;
	for (let p = 0; p < now.pageCount; p++) {
		const pg = now.pages[p]!;
		if (pg.leafStart >= pg.leafEnd) {
			dirtyPagesList.push(p);
			continue;
		}
		const firstOld = cellThen[now.pageLeaves[pg.leafStart]!]!;
		if (firstOld === NO_PLACE) {
			dirtyPagesList.push(p);
			continue;
		}
		const oldPageId = before.leafToPage[firstOld]!;
		const oldPg = before.pages[oldPageId]!;
		const len = pg.leafEnd - pg.leafStart;
		if (
			oldPg.leafEnd - oldPg.leafStart !== len ||
			oldPg.chartKey !== pg.chartKey ||
			oldPg.gridX !== pg.gridX ||
			oldPg.gridY !== pg.gridY ||
			before.pageCoverageRevision[oldPageId] !== now.pageCoverageRevision[p]
		) {
			dirtyPagesList.push(p);
			continue;
		}
		let allMatch = true;
		for (let k = 0; k < len; k++) {
			const nowLeaf = now.pageLeaves[pg.leafStart + k]!;
			const expectedOld = before.pageLeaves[oldPg.leafStart + k]!;
			if (cellThen[nowLeaf] !== expectedOld) {
				allMatch = false;
				break;
			}
		}
		if (allMatch) {
			samePage[p] = oldPageId;
			untouchedPages++;
		} else {
			dirtyPagesList.push(p);
		}
	}

	const diff: ResidentDirectoryDiff = {
		cellThen,
		leafNow,
		samePage,
		dirtyPages: Uint32Array.from(dirtyPagesList),
		dirtyLeaves: Uint32Array.from(dirtyLeavesList),
		untouchedPages,
		untouchedLeaves,
	};
	byNow.set(now, diff);
	return diff;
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
export function samePages(then: PageTable, now: PageTable, { words }: CellPlaces): Uint32Array {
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
	 * order, compatible with `Ws6ReplicateLeafSums`. Pauses after every replicate.
	 */
	*toReplicateLeafSumsSteps(): Generator<
		void,
		{
			readonly roots: readonly number[];
			readonly dimension: number;
			readonly sums: Float64Array;
		},
		void
	> {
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
			yield;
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
