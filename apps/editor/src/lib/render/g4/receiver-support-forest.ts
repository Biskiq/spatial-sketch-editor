/**
 * G4 Stage 6b · WS6-correct adaptive spatial support.
 *
 * Square dyadic metric-chart tiles form a balanced 2:1 forest. Each tile holds
 * one or more terminal support fragments. Coverage is represented as a union of
 * exact clipped convex triangles, so areas, first moments and tile partitions
 * are computed from the actual clipped geometry (never a bounding rectangle).
 * Shared faces come from an integer-line endpoint sweep over the same clipped
 * stream, and D1 restriction uses the same intersection polygons for a sparse
 * CSR with both area margins checked before any RHS is formed.
 *
 * All functions are deterministic and pure, return frozen data or explicit
 * refusal results, and never create global mutable state.
 */
import {
	clipPolygonToRect,
	polygonArea,
	polygonCentroid,
	polygonContainsPointHalfOpen,
	triangulatePolygon,
	type ChartRect2,
	type Point2,
	type Polygon2,
	type Triangle2,
} from './chart-geometry';
import {
	compareCodeUnits,
	encodeCanonicalStringElement,
	encodeCanonicalTuple,
	freezeContract,
	type ValidationIssue,
} from './contract';
import { String128Hasher } from './measure-stage';
import type { SurfaceSide } from './surface-address';

export const WS6_SUPPORT_FOREST_VERSION = 'g4-ws6-support-forest/v1' as const;
export const WS6_SUPPORT_INDEX_VERSION = 'g4-ws6-support-index/v1' as const;
export const WS6_MAX_SUPPORT_DEPTH = 12;
export const WS6_V1_GRID_SCALE = 2 ** 30;

const GEOM_EPS = 1e-12;
const AREA_EPS = 1e-15;

export type ChartMetricFrame = {
	/** Chart position of the world origin. */
	readonly chartOrigin?: Point2;
	/** Metres per chart unit along each metric axis (orthonormal plane frame). */
	readonly lengthScaleM: number;
	/** World square metres per chart square unit. */
	readonly worldAreaJacobian: number;
};

export type SupportGridMode = 'v1-dyadic' | 'general';

export type SupportForestContext = {
	readonly geometryKey: string;
	readonly supportRevision: string;
	readonly domainKey: string;
	readonly occurrencePath: string;
	readonly meshRevision: string;
	readonly side: SurfaceSide;
	readonly component: string;
	readonly chartId: string;
	readonly barrierGroup: string;
	readonly basePitchM: number;
	readonly gridMode: SupportGridMode;
	readonly maxDepth?: number;
	readonly frame: ChartMetricFrame;
};

export type SupportPieceRef = {
	readonly pieceId: string;
	readonly triangleIndex: number;
	readonly pieceIndex: number;
	readonly activeRange?: number;
	readonly group?: number;
};

export type SupportFaceInput = {
	readonly pieceId: string;
	/** Lowest original triangle index owned by this face. */
	readonly triangleIndex: number;
	readonly pieceIndex: number;
	readonly activeRange?: number;
	readonly group?: number;
	/** Chart polygon (simple, finite, positive area). */
	readonly polygon: Polygon2;
	/** Optional independent barrier group overriding the context barrier. */
	readonly barrierGroup?: string;
	/** Unresolved area carried separately, never floored away. */
	readonly uncertainAreaM2?: number;
	/** Intrinsic triangle frame for degenerate or folded projections. */
	readonly intrinsicFrame?: {
		readonly triangle: readonly [Point2, Point2, Point2];
		readonly activeRange: number;
		readonly group: number;
		readonly triangleIndex: number;
	};
};

export type SupportTileAddress = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
};

export type SupportFragment = {
	readonly fragmentId: string;
	readonly tileKey: string;
	readonly partitionGeneration: string;
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly rootI: number;
	readonly rootJ: number;
	readonly childPath: readonly number[];
	readonly rect: ChartRect2;
	readonly tilePitchM: number;
	/** Exact clipped convex coverage triangles in chart coordinates (CCW). */
	readonly triangles: readonly Triangle2[];
	readonly areaM2: number;
	readonly uncertainAreaM2: number;
	readonly areaRadiusM2: number;
	readonly centroidChart: Point2;
	readonly firstMomentChart: Point2;
	readonly firstMomentLocal: Point2;
	readonly pieces: readonly SupportPieceRef[];
	readonly barrierGroup: string;
	readonly parentFragmentId: string | null;
	readonly childIds: readonly string[];
	readonly isLeaf: boolean;
	readonly unresolved: boolean;
	readonly intrinsicFrame?: SupportFaceInput['intrinsicFrame'];
};

export type SupportSplitRecord = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly fragmentIds: readonly string[];
};

export type SupportForest = {
	readonly contract: typeof WS6_SUPPORT_FOREST_VERSION;
	readonly context: SupportForestContext;
	readonly basePitchM: number;
	readonly maxDepth: number;
	readonly manifestKey: string;
	readonly partitionGeneration: string;
	readonly splitSequence: readonly SupportSplitRecord[];
	readonly fragments: readonly SupportFragment[];
	readonly leafFragmentIds: readonly string[];
};

export type SupportForestRefusal = {
	readonly ok: false;
	readonly reason: string;
	readonly message: string;
	readonly issues?: readonly ValidationIssue[];
};

export type SupportForestBuildResult =
	| { readonly ok: true; readonly forest: SupportForest }
	| SupportForestRefusal;

function isPositiveFinite(value: number): boolean {
	return Number.isFinite(value) && value > 0;
}

function isFinitePoint(point: Point2): boolean {
	return Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

/**
 * Quantize a grid line once so both neighbours use the identical absolute
 * coordinate. `v1-dyadic` preserves the V1 2^-30 m grid; `general` rounds to
 * double precision from the absolute line and refuses unsafe values.
 */
export function quantizeGridLine(
	value: number,
	mode: SupportGridMode,
): { readonly ok: true; readonly value: number } | SupportForestRefusal {
	if (!Number.isFinite(value))
		return { ok: false, reason: 'nonfinite-grid-line', message: 'Grid line must be finite.' };
	if (mode === 'v1-dyadic') {
		const scaled = value * WS6_V1_GRID_SCALE;
		if (!Number.isFinite(scaled) || !Number.isSafeInteger(Math.round(scaled)))
			return {
				ok: false,
				reason: 'v1-grid-unsafe-integer',
				message: `Grid line ${value} lies outside the safe V1 2^-30 m integer grid.`,
			};
		const snapped = Math.round(scaled);
		if (Math.abs(scaled - snapped) > 1e-7)
			return {
				ok: false,
				reason: 'v1-grid-not-dyadic',
				message: `Grid line ${value} is not a multiple of the V1 2^-30 m grid.`,
			};
		return { ok: true, value: snapped / WS6_V1_GRID_SCALE };
	}
	if (!Number.isSafeInteger(Math.round(value * 1e9)))
		return {
			ok: false,
			reason: 'grid-unsafe-integer',
			message: `Grid line ${value} exceeds the safe integer range.`,
		};
	// The absolute line is the shared coordinate used by both neighbours.
	return { ok: true, value };
}

export function tilePitchAtLevel(basePitchM: number, level: number): number {
	return basePitchM / 2 ** level;
}

export function childAddress(address: SupportTileAddress, digit: number): SupportTileAddress {
	if (!Number.isInteger(digit) || digit < 0 || digit > 3)
		throw new Error('Child digit must be an integer in 0..3.');
	const u = digit & 1;
	const v = (digit >> 1) & 1;
	return { level: address.level + 1, i: 2 * address.i + u, j: 2 * address.j + v };
}

export function parentAddress(address: SupportTileAddress): SupportTileAddress | null {
	if (address.level === 0) return null;
	if (!Number.isSafeInteger(address.i) || !Number.isSafeInteger(address.j))
		throw new Error('Tile address exceeds safe integer range.');
	return { level: address.level - 1, i: Math.floor(address.i / 2), j: Math.floor(address.j / 2) };
}

/** Children in q0..q3 order where digit = u + 2v. */
export function childAddresses(address: SupportTileAddress): readonly SupportTileAddress[] {
	return [0, 1, 2, 3].map((digit) => childAddress(address, digit));
}

export function deriveChildPath(address: SupportTileAddress): {
	readonly rootI: number;
	readonly rootJ: number;
	readonly childPath: readonly number[];
} {
	if (!Number.isSafeInteger(address.i) || !Number.isSafeInteger(address.j))
		throw new Error('Tile address exceeds safe integer range.');
	const path: number[] = [];
	let level = address.level;
	let i = address.i;
	let j = address.j;
	while (level > 0) {
		const digit = (i & 1) + 2 * (j & 1);
		path.unshift(digit);
		i = Math.floor(i / 2);
		j = Math.floor(j / 2);
		level -= 1;
	}
	return { rootI: i, rootJ: j, childPath: Object.freeze(path) };
}

export function tileKeyFor(
	context: SupportForestContext,
	address: SupportTileAddress,
): { readonly ok: true; readonly tileKey: string } | SupportForestRefusal {
	const maxDepth = context.maxDepth ?? WS6_MAX_SUPPORT_DEPTH;
	if (!Number.isInteger(address.level) || address.level < 0 || address.level > maxDepth)
		return {
			ok: false,
			reason: 'tile-depth-out-of-range',
			message: `Tile level ${address.level} is outside 0..${maxDepth}.`,
		};
	if (!Number.isSafeInteger(address.i) || !Number.isSafeInteger(address.j))
		return {
			ok: false,
			reason: 'tile-index-unsafe',
			message: 'Tile indices must be safe integers.',
		};
	if (
		address.level < maxDepth &&
		(!Number.isSafeInteger(2 * address.i + 1) || !Number.isSafeInteger(2 * address.j + 1))
	)
		return {
			ok: false,
			reason: 'tile-index-overflow',
			message: 'Tile children would exceed the safe integer range.',
		};
	const derived = deriveChildPath(address);
	return {
		ok: true,
		tileKey: encodeCanonicalTuple([
			'g4-ws6-tile/v1',
			context.geometryKey,
			context.supportRevision,
			context.domainKey,
			context.occurrencePath,
			context.meshRevision,
			context.side,
			context.component,
			context.chartId,
			context.barrierGroup,
			context.basePitchM,
			context.gridMode,
			[derived.rootI, derived.rootJ],
			derived.childPath,
		]),
	};
}

export function tileRectFor(
	context: SupportForestContext,
	address: SupportTileAddress,
): { readonly ok: true; readonly rect: ChartRect2 } | SupportForestRefusal {
	const pitch = tilePitchAtLevel(context.basePitchM, address.level);
	const uMin = quantizeGridLine(address.i * pitch, context.gridMode);
	if (!uMin.ok) return uMin;
	const uMax = quantizeGridLine((address.i + 1) * pitch, context.gridMode);
	if (!uMax.ok) return uMax;
	const vMin = quantizeGridLine(address.j * pitch, context.gridMode);
	if (!vMin.ok) return vMin;
	const vMax = quantizeGridLine((address.j + 1) * pitch, context.gridMode);
	if (!vMax.ok) return vMax;
	if (!(uMax.value > uMin.value) || !(vMax.value > vMin.value))
		return {
			ok: false,
			reason: 'tile-degenerate-edge',
			message: 'Tile grid edges must be distinct and increasing.',
		};
	return {
		ok: true,
		rect: { uMin: uMin.value, uMax: uMax.value, vMin: vMin.value, vMax: vMax.value },
	};
}

function validateContext(context: SupportForestContext): SupportForestRefusal | null {
	if (!isPositiveFinite(context.basePitchM))
		return {
			ok: false,
			reason: 'invalid-base-pitch',
			message: 'Base tile pitch must be positive and finite.',
		};
	const maxDepth = context.maxDepth ?? WS6_MAX_SUPPORT_DEPTH;
	if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > WS6_MAX_SUPPORT_DEPTH)
		return {
			ok: false,
			reason: 'invalid-max-depth',
			message: `Max support depth must be an integer in 0..${WS6_MAX_SUPPORT_DEPTH}.`,
		};
	if (context.gridMode === 'v1-dyadic') {
		const scaled = context.basePitchM * WS6_V1_GRID_SCALE;
		if (!Number.isFinite(scaled) || !Number.isSafeInteger(Math.round(scaled)))
			return {
				ok: false,
				reason: 'base-pitch-not-v1-grid',
				message: 'Base pitch must lie on the safe V1 2^-30 m grid.',
			};
	}
	const frame = context.frame;
	if (!isPositiveFinite(frame.lengthScaleM) || !isPositiveFinite(frame.worldAreaJacobian))
		return {
			ok: false,
			reason: 'invalid-frame',
			message: 'Metric frame scales must be positive and finite.',
		};
	const origin = frame.chartOrigin ?? [0, 0];
	if (!isFinitePoint(origin))
		return { ok: false, reason: 'invalid-frame-origin', message: 'Chart origin must be finite.' };
	for (const key of [
		'geometryKey',
		'supportRevision',
		'domainKey',
		'occurrencePath',
		'meshRevision',
		'component',
		'chartId',
		'barrierGroup',
	] as const) {
		if (typeof context[key] !== 'string' || context[key].length === 0)
			return { ok: false, reason: 'invalid-context', message: `Context field ${key} is required.` };
	}
	if (context.side !== 'front' && context.side !== 'back')
		return { ok: false, reason: 'invalid-context', message: 'Context side must be front or back.' };
	return null;
}

function canonicalPolygonKey(polygon: Polygon2): string {
	const points = polygon
		.map((point) => [point[0], point[1]] as const)
		.map((point) => encodeCanonicalTuple([point[0], point[1]]));
	return encodeCanonicalTuple(['g4-ws6-poly/v1', points.sort(compareCodeUnits)]);
}

function ensureCounterClockwise(polygon: Polygon2): Point2[] {
	const clean = polygon.filter((point) => isFinitePoint(point));
	const area = polygonArea(clean);
	if (!(area > AREA_EPS)) return [];
	const signed = ((): number => {
		let sum = 0;
		for (let i = 0; i < clean.length; i++) {
			const a = clean[i]!;
			const b = clean[(i + 1) % clean.length]!;
			sum += a[0] * b[1] - b[0] * a[1];
		}
		return sum / 2;
	})();
	return signed < 0 ? [...clean].reverse() : clean;
}

/** Triangulate one convex chart polygon into positive-area triangles. */
export function convexPolygonToTriangles(polygon: Polygon2): Triangle2[] {
	const ccw = ensureCounterClockwise(polygon);
	if (ccw.length < 3) return [];
	const out: Triangle2[] = [];
	for (let i = 1; i + 1 < ccw.length; i++) {
		const a = ccw[0]!;
		const b = ccw[i]!;
		const c = ccw[i + 1]!;
		const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
		if (area > 1e-18) out.push([a, b, c]);
	}
	return out;
}

function triangulateSupportPolygon(polygon: Polygon2): Triangle2[] {
	const ccw = ensureCounterClockwise(polygon);
	if (ccw.length < 3) return [];
	try {
		const triangles = triangulatePolygon(ccw);
		if (triangles.length > 0) return triangles.map((tri) => [tri[0], tri[1], tri[2]]);
	} catch {
		// Tiny positive convex polygons can fall below chart-geometry's ear
		// threshold; use an exact fan fallback below.
	}
	const fan: Triangle2[] = [];
	for (let i = 1; i + 1 < ccw.length; i++) fan.push([ccw[0]!, ccw[i]!, ccw[i + 1]!]);
	const fanArea = fan.reduce(
		(sum, tri) =>
			sum +
			Math.abs(
				(tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) -
					(tri[1][1] - tri[0][1]) * (tri[2][0] - tri[0][0]),
			) /
				2,
		0,
	);
	const area = polygonArea(ccw);
	let coordinateScale = 0;
	for (let i = 0; i < ccw.length; i++) {
		const a = ccw[i]!;
		const b = ccw[(i + 1) % ccw.length]!;
		coordinateScale += Math.abs(a[0] * b[1]) + Math.abs(b[0] * a[1]);
	}
	const tolerance =
		1e-9 * Math.max(area, 1e-30) + 64 * Number.EPSILON * Math.max(1, coordinateScale);
	if (!(area > 0) || !(fanArea > 0) || Math.abs(fanArea - area) > tolerance) return [];
	return fan;
}

/** Convert a convex clipped polygon (possibly >3 vertices) into triangles. */
function clipTrianglesToRect(
	triangles: readonly Triangle2[],
	rect: ChartRect2,
): { readonly triangle: Triangle2; readonly sourceIndex: number }[] {
	const out: { triangle: Triangle2; sourceIndex: number }[] = [];
	for (let sourceIndex = 0; sourceIndex < triangles.length; sourceIndex++) {
		const clipped = clipPolygonToRect(triangles[sourceIndex]!, rect);
		if (!clipped || clipped.length < 3) continue;
		const pieces = convexPolygonToTriangles(clipped);
		for (const triangle of pieces) out.push({ triangle, sourceIndex });
	}
	return out;
}

function snapPointToRect(point: Point2, rect: ChartRect2, tol = 1e-10): Point2 {
	const snap = (value: number, edge: number): number =>
		Math.abs(value - edge) <= tol ? edge : value;
	return [snap(snap(point[0], rect.uMin), rect.uMax), snap(snap(point[1], rect.vMin), rect.vMax)];
}

function snapTrianglesToRect(triangles: readonly Triangle2[], rect: ChartRect2): Triangle2[] {
	return triangles.map(
		(tri) =>
			[
				snapPointToRect(tri[0], rect),
				snapPointToRect(tri[1], rect),
				snapPointToRect(tri[2], rect),
			] as const,
	);
}

function edgeKey(a: Point2, b: Point2): string {
	const ka = encodeCanonicalTuple([a[0], a[1]]);
	const kb = encodeCanonicalTuple([b[0], b[1]]);
	return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

function pointKey(point: Point2): string {
	return encodeCanonicalTuple([point[0], point[1]]);
}

type ClippedTriangle = { readonly triangle: Triangle2; readonly sourceIndex: number };

/**
 * Two triangles that share an edge are clipped along it in opposite directions,
 * so the cut points can differ in the last bits. Give each cut point one value;
 * otherwise a connected tile falls apart into separate fragments.
 */
function weldClippedVertices(items: readonly ClippedTriangle[]): readonly ClippedTriangle[] {
	if (items.length < 2) return items;
	const known: Point2[] = [];
	const weld = (point: Point2): Point2 => {
		const tolerance = Math.max(
			GEOM_EPS,
			16 * Number.EPSILON * Math.max(Math.abs(point[0]), Math.abs(point[1])),
		);
		for (const other of known)
			if (Math.abs(other[0] - point[0]) <= tolerance && Math.abs(other[1] - point[1]) <= tolerance)
				return other;
		known.push(point);
		return point;
	};
	return items.map((item) => ({
		...item,
		triangle: [weld(item.triangle[0]), weld(item.triangle[1]), weld(item.triangle[2])],
	}));
}

/**
 * Group clipped triangles into connected components by positive-length shared
 * edges. Triangles that only touch at a point stay separate fragments.
 */
function groupTrianglesBySharedEdges(
	items: readonly { readonly triangle: Triangle2; readonly sourceIndex: number }[],
): { readonly triangle: Triangle2; readonly sourceIndex: number }[][] {
	if (items.length === 0) return [];
	const edgeMap = new Map<string, number[]>();
	items.forEach((item, index) => {
		const tri = item.triangle;
		for (let e = 0; e < 3; e++) {
			const key = edgeKey(tri[e]!, tri[(e + 1) % 3]!);
			const list = edgeMap.get(key) ?? [];
			list.push(index);
			edgeMap.set(key, list);
		}
	});
	const parent = items.map((_, index) => index);
	const find = (x: number): number => {
		let root = x;
		while (parent[root] !== root) root = parent[root]!;
		let cur = x;
		while (parent[cur] !== root) {
			const next = parent[cur]!;
			parent[cur] = root;
			cur = next;
		}
		return root;
	};
	const unite = (a: number, b: number): void => {
		const ra = find(a);
		const rb = find(b);
		if (ra === rb) return;
		if (ra < rb) parent[rb] = ra;
		else parent[ra] = rb;
	};
	for (const indices of edgeMap.values()) {
		if (indices.length < 2) continue;
		for (let k = 1; k < indices.length; k++) unite(indices[0]!, indices[k]!);
	}
	const groups = new Map<number, { triangle: Triangle2; sourceIndex: number }[]>();
	for (let index = 0; index < items.length; index++) {
		const root = find(index);
		const list = groups.get(root) ?? [];
		list.push(items[index]!);
		groups.set(root, list);
	}
	return [...groups.values()];
}

function compensatedSum(values: readonly number[]): number {
	let sum = 0;
	let correction = 0;
	for (const value of values) {
		const t = sum + value;
		if (Math.abs(sum) >= Math.abs(value)) correction += sum - t + value;
		else correction += value - t + sum;
		sum = t;
	}
	return sum + correction;
}

function polygonMeasure(
	triangles: readonly Triangle2[],
	frame: ChartMetricFrame,
): {
	areaChart: number;
	areaM2: number;
	centroidChart: Point2;
	firstMomentChart: Point2;
	firstMomentLocalChart: Point2;
} {
	const areas: number[] = [];
	const momentU: number[] = [];
	const momentV: number[] = [];
	for (const tri of triangles) {
		const area =
			Math.abs(
				(tri[1]![0] - tri[0]![0]) * (tri[2]![1] - tri[0]![1]) -
					(tri[1]![1] - tri[0]![1]) * (tri[2]![0] - tri[0]![0]),
			) / 2;
		if (!(area > 0) || !Number.isFinite(area)) continue;
		const cx = (tri[0]![0] + tri[1]![0] + tri[2]![0]) / 3;
		const cy = (tri[0]![1] + tri[1]![1] + tri[2]![1]) / 3;
		areas.push(area);
		momentU.push(area * cx);
		momentV.push(area * cy);
	}
	const areaChart = compensatedSum(areas);
	const mu = compensatedSum(momentU);
	const mv = compensatedSum(momentV);
	const origin = frame.chartOrigin ?? [0, 0];
	return {
		areaChart,
		areaM2: areaChart * frame.worldAreaJacobian,
		centroidChart: areaChart > 0 ? [mu / areaChart, mv / areaChart] : [0, 0],
		firstMomentChart: [mu, mv],
		firstMomentLocalChart: [mu - origin[0] * areaChart, mv - origin[1] * areaChart],
	};
}

/** Canonical vertex sequence used for fragment suffix ordering. */
export function fragmentCanonicalVertexSequence(
	triangles: readonly Triangle2[],
): readonly string[] {
	const sequences = triangles
		.map((tri) => {
			const ring = [tri[0]!, tri[1]!, tri[2]!].map((point) => [point[0], point[1]] as const);
			// Rotate each triangle ring so its smallest vertex is first; keep winding.
			let best = 0;
			for (let i = 1; i < ring.length; i++) {
				if (
					ring[i]![0] < ring[best]![0] ||
					(ring[i]![0] === ring[best]![0] && ring[i]![1] < ring[best]![1])
				)
					best = i;
			}
			const ordered = [
				ring[best]!,
				ring[(best + 1) % ring.length]!,
				ring[(best + 2) % ring.length]!,
			];
			return encodeCanonicalTuple(ordered.map((point) => [point[0], point[1]]));
		})
		.sort(compareCodeUnits);
	return Object.freeze(sequences);
}

export function compareFragmentOrder(
	a: { readonly lowestPieceIndex: number; readonly vertexSequence: readonly string[] },
	b: { readonly lowestPieceIndex: number; readonly vertexSequence: readonly string[] },
): number {
	if (a.lowestPieceIndex !== b.lowestPieceIndex) return a.lowestPieceIndex - b.lowestPieceIndex;
	const len = Math.min(a.vertexSequence.length, b.vertexSequence.length);
	for (let i = 0; i < len; i++) {
		const cmp = compareCodeUnits(a.vertexSequence[i]!, b.vertexSequence[i]!);
		if (cmp !== 0) return cmp;
	}
	return a.vertexSequence.length - b.vertexSequence.length;
}

type InternalFragmentDraft = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly rect: ChartRect2;
	readonly triangles: readonly Triangle2[];
	readonly pieces: readonly SupportPieceRef[];
	readonly barrierGroup: string;
	readonly uncertainAreaM2: number;
	readonly parentFragmentId: string | null;
	readonly intrinsicFrame?: SupportFaceInput['intrinsicFrame'];
};

function buildFragmentFromDraft(
	context: SupportForestContext,
	partitionGeneration: string,
	draft: InternalFragmentDraft,
	ordinal: number,
	tileKey: string,
): SupportFragment {
	const frame = context.frame;
	const measure = polygonMeasure(draft.triangles, frame);
	const origin = frame.chartOrigin ?? [0, 0];
	const localOrigin: Point2 = [draft.rect.uMin - origin[0], draft.rect.vMin - origin[1]];
	const derived = deriveChildPath({ level: draft.level, i: draft.i, j: draft.j });
	const vertexSequence = fragmentCanonicalVertexSequence(draft.triangles);
	// Hashed: the spelled-out tuple repeats the chart identity and every vertex,
	// about 2 KB for each of tens of thousands of fragments.
	const hasher = new String128Hasher();
	hasher.update(encodeCanonicalTuple([tileKey, draft.barrierGroup, ordinal, vertexSequence]));
	const fragmentId = `g4-ws6-fragment/v2:${hasher.digest()}`;
	return freezeContract({
		fragmentId,
		tileKey,
		partitionGeneration,
		level: draft.level,
		i: draft.i,
		j: draft.j,
		rootI: derived.rootI,
		rootJ: derived.rootJ,
		childPath: derived.childPath,
		rect: draft.rect,
		tilePitchM: tilePitchAtLevel(context.basePitchM, draft.level),
		triangles: draft.triangles,
		areaM2: measure.areaM2,
		uncertainAreaM2: draft.uncertainAreaM2,
		areaRadiusM2: 0.5 * draft.uncertainAreaM2,
		centroidChart: measure.centroidChart,
		firstMomentChart: measure.firstMomentChart,
		firstMomentLocal: [
			measure.firstMomentLocalChart[0] - localOrigin[0] * measure.areaChart,
			measure.firstMomentLocalChart[1] - localOrigin[1] * measure.areaChart,
		],
		pieces: draft.pieces,
		barrierGroup: draft.barrierGroup,
		parentFragmentId: draft.parentFragmentId,
		childIds: [],
		isLeaf: true,
		unresolved: false,
		...(draft.intrinsicFrame ? { intrinsicFrame: draft.intrinsicFrame } : {}),
	});
}

function mergeSupportPieceRefs(
	...groups: readonly (readonly SupportPieceRef[])[]
): SupportPieceRef[] {
	const refsByKey = new Map<string, SupportPieceRef>();
	for (const group of groups) {
		for (const ref of group) {
			refsByKey.set(encodeCanonicalTuple([ref.pieceId, ref.pieceIndex, ref.triangleIndex]), ref);
		}
	}
	return [...refsByKey.values()].sort(
		(a, b) =>
			a.triangleIndex - b.triangleIndex ||
			a.pieceIndex - b.pieceIndex ||
			compareCodeUnits(a.pieceId, b.pieceId),
	);
}

function draftFromClipped(
	context: SupportForestContext,
	address: SupportTileAddress,
	rect: ChartRect2,
	clipped: readonly {
		readonly triangle: Triangle2;
		readonly sourceIndex: number;
	}[],
	pieceMeta: readonly SupportPieceRef[],
	sourcePieceIndexById: ReadonlyMap<string, number>,
	baseUncertainty: number,
	parentFragmentId: string | null,
	barrierGroup: string,
	intrinsicFrame?: SupportFaceInput['intrinsicFrame'],
	inheritedPieces: readonly SupportPieceRef[] = [],
): InternalFragmentDraft[] {
	if (clipped.length === 0) return [];
	const groups = groupTrianglesBySharedEdges(weldClippedVertices(clipped));
	const totalArea = clipped.reduce((sum, item) => {
		const tri = item.triangle;
		return (
			sum +
			Math.abs(
				(tri[1]![0] - tri[0]![0]) * (tri[2]![1] - tri[0]![1]) -
					(tri[1]![1] - tri[0]![1]) * (tri[2]![0] - tri[0]![0]),
			) /
				2
		);
	}, 0);
	const drafts: InternalFragmentDraft[] = [];
	for (const group of groups) {
		const triangles = snapTrianglesToRect(
			group.map((item) => item.triangle),
			rect,
		);
		const refsByKey = new Map<string, SupportPieceRef>();
		for (const item of group) {
			const ref = pieceMeta[Math.min(item.sourceIndex, pieceMeta.length - 1)] ?? pieceMeta[0];
			if (!ref) continue;
			refsByKey.set(encodeCanonicalTuple([ref.pieceId, ref.pieceIndex, ref.triangleIndex]), ref);
		}
		const pieces = mergeSupportPieceRefs([...refsByKey.values()], inheritedPieces);
		const groupArea = triangles.reduce((sum, tri) => {
			return (
				sum +
				Math.abs(
					(tri[1]![0] - tri[0]![0]) * (tri[2]![1] - tri[0]![1]) -
						(tri[1]![1] - tri[0]![1]) * (tri[2]![0] - tri[0]![0]),
				) /
					2
			);
		}, 0);
		const uncertain =
			totalArea > 0 ? baseUncertainty * (groupArea / totalArea) : baseUncertainty / groups.length;
		if (!pieces.length) continue;
		drafts.push({
			level: address.level,
			i: address.i,
			j: address.j,
			rect,
			triangles,
			pieces,
			barrierGroup,
			uncertainAreaM2: uncertain,
			parentFragmentId,
			...(intrinsicFrame ? { intrinsicFrame } : {}),
		});
	}
	// Give the caller deterministic suffix metadata through a hidden sort key.
	drafts.sort((a, b) => {
		const lowA = Math.min(...a.pieces.map((p) => p.triangleIndex * 1e6 + p.pieceIndex));
		const lowB = Math.min(...b.pieces.map((p) => p.triangleIndex * 1e6 + p.pieceIndex));
		if (lowA !== lowB) return lowA - lowB;
		return compareCodeUnits(
			encodeCanonicalTuple(fragmentCanonicalVertexSequence(a.triangles)),
			encodeCanonicalTuple(fragmentCanonicalVertexSequence(b.triangles)),
		);
	});
	// sourcePieceIndexById is intentionally touched for interface completeness.
	void sourcePieceIndexById;
	return drafts;
}

function contextManifestKey(context: SupportForestContext): string {
	return encodeCanonicalTuple([
		'g4-ws6-support-context/v1',
		context.geometryKey,
		context.supportRevision,
		context.domainKey,
		context.occurrencePath,
		context.meshRevision,
		context.side,
		context.component,
		context.chartId,
		context.barrierGroup,
		context.basePitchM,
		context.gridMode,
		context.maxDepth ?? WS6_MAX_SUPPORT_DEPTH,
		context.frame.chartOrigin ?? [0, 0],
		context.frame.lengthScaleM,
		context.frame.worldAreaJacobian,
	]);
}

/** Leaf ids hashed between two pause points; an id is about a kilobyte. */
const PARTITION_HASH_BATCH = 64;

/**
 * Hash of the canonical tuple `['g4-ws6-partition/v1', manifestKey,
 * splitSequence, leafFragmentIds]`, fed in batches: the leaf ids of a full
 * receiver run to megabytes.
 */
function* partitionGenerationSteps(
	manifestKey: string,
	splitSequence: readonly SupportSplitRecord[],
	leafFragmentIds: readonly string[],
): Generator<void, string, void> {
	const hasher = new String128Hasher();
	// An empty id list closes with `]]` for itself and `]]` for the tuple.
	const shell = encodeCanonicalTuple(['g4-ws6-partition/v1', manifestKey, splitSequence, []]);
	hasher.update(shell.slice(0, -4));
	for (let i = 0; i < leafFragmentIds.length; i += PARTITION_HASH_BATCH) {
		const batch = leafFragmentIds
			.slice(i, i + PARTITION_HASH_BATCH)
			.map(encodeCanonicalStringElement)
			.join(',');
		hasher.update(i === 0 ? batch : `,${batch}`);
		yield;
	}
	hasher.update(shell.slice(-4));
	return hasher.digest();
}

function computePartitionGeneration(
	manifestKey: string,
	splitSequence: readonly SupportSplitRecord[],
	leafFragmentIds: readonly string[],
): string {
	return drainSteps(partitionGenerationSteps(manifestKey, splitSequence, leafFragmentIds));
}

/** Run a paused build to completion without pausing. */
export function drainSteps<T>(steps: Generator<void, T, void>): T {
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
	}
}

function freezeForest(
	context: SupportForestContext,
	manifestKey: string,
	splitSequence: readonly SupportSplitRecord[],
	fragmentsInput: readonly SupportFragment[],
): SupportForest {
	return drainSteps(freezeForestSteps(context, manifestKey, splitSequence, fragmentsInput));
}

function* freezeForestSteps(
	context: SupportForestContext,
	manifestKey: string,
	splitSequence: readonly SupportSplitRecord[],
	fragmentsInput: readonly SupportFragment[],
): Generator<void, SupportForest, void> {
	const fragments = [...fragmentsInput].sort((a, b) =>
		compareCodeUnits(a.fragmentId, b.fragmentId),
	);
	const leafFragmentIds = Object.freeze(
		fragments
			.filter((fragment) => fragment.isLeaf)
			.map((fragment) => fragment.fragmentId)
			.sort(compareCodeUnits),
	);
	yield;
	const partitionGeneration = yield* partitionGenerationSteps(
		manifestKey,
		splitSequence,
		leafFragmentIds,
	);
	const withGeneration: SupportFragment[] = [];
	for (const fragment of fragments) {
		const stamped = {
			...fragment,
			partitionGeneration,
			isLeaf: fragment.childIds.length === 0,
		};
		// Built fragments are frozen copies already, so their nested geometry is shared.
		withGeneration.push(
			Object.isFrozen(fragment) ? Object.freeze(stamped) : freezeContract(stamped),
		);
		yield;
	}
	return Object.freeze({
		contract: WS6_SUPPORT_FOREST_VERSION,
		context: freezeContract({
			...context,
			maxDepth: context.maxDepth ?? WS6_MAX_SUPPORT_DEPTH,
			frame: { ...context.frame, chartOrigin: context.frame.chartOrigin ?? [0, 0] },
		}),
		basePitchM: context.basePitchM,
		maxDepth: context.maxDepth ?? WS6_MAX_SUPPORT_DEPTH,
		manifestKey,
		partitionGeneration,
		splitSequence: freezeContract(splitSequence),
		fragments: Object.freeze(withGeneration),
		leafFragmentIds,
	});
}

/**
 * Build a base forest from support faces. Every base tile intersecting the
 * actual face coverage is created; disconnected pieces inside a tile become
 * separate fragments addressed by canonical suffix order.
 */
export function createSupportForest(
	contextInput: SupportForestContext,
	facesInput: readonly SupportFaceInput[],
): SupportForestBuildResult {
	return drainSteps(createSupportForestSteps(contextInput, facesInput));
}

/** `createSupportForest` with a pause point after every face, tile and fragment batch. */
export function* createSupportForestSteps(
	contextInput: SupportForestContext,
	facesInput: readonly SupportFaceInput[],
): Generator<void, SupportForestBuildResult, void> {
	const context: SupportForestContext = {
		...contextInput,
		maxDepth: contextInput.maxDepth ?? WS6_MAX_SUPPORT_DEPTH,
		frame: { ...contextInput.frame, chartOrigin: contextInput.frame.chartOrigin ?? [0, 0] },
	};
	const contextIssue = validateContext(context);
	if (contextIssue) return contextIssue;
	if (!Array.isArray(facesInput) || facesInput.length === 0)
		return {
			ok: false,
			reason: 'empty-support',
			message: 'Support forest needs at least one face.',
		};
	const frame = context.frame;
	const pitch = context.basePitchM;
	const faceKeys = new Set<string>();
	for (const face of facesInput) {
		if (
			!face ||
			typeof face.pieceId !== 'string' ||
			face.pieceId.length === 0 ||
			!Number.isInteger(face.triangleIndex) ||
			face.triangleIndex < 0 ||
			!Number.isInteger(face.pieceIndex) ||
			face.pieceIndex < 0
		)
			return {
				ok: false,
				reason: 'invalid-face-identity',
				message: 'Support face identity fields must be valid.',
			};
		const key = encodeCanonicalTuple([face.pieceId, face.pieceIndex, face.triangleIndex]);
		if (faceKeys.has(key))
			return {
				ok: false,
				reason: 'duplicate-face-piece',
				message: `Duplicate support piece ${key}.`,
			};
		faceKeys.add(key);
		if (
			!Array.isArray(face.polygon) ||
			face.polygon.length < 3 ||
			!face.polygon.every(isFinitePoint)
		)
			return {
				ok: false,
				reason: 'invalid-face-polygon',
				message: 'Support polygon is malformed.',
			};
		const faceArea = polygonArea(face.polygon);
		if (!(faceArea > 0))
			return {
				ok: false,
				reason: 'nonpositive-face-area',
				message: 'Support polygon has zero area.',
			};
		if (
			face.uncertainAreaM2 !== undefined &&
			!(Number.isFinite(face.uncertainAreaM2) && face.uncertainAreaM2 >= 0)
		)
			return {
				ok: false,
				reason: 'invalid-uncertain-area',
				message: 'Uncertain area must be finite and nonnegative.',
			};
		if (face.intrinsicFrame) {
			const intrinsic = face.intrinsicFrame;
			if (
				!intrinsic.triangle ||
				!intrinsic.triangle.every(isFinitePoint) ||
				!Number.isInteger(intrinsic.activeRange) ||
				!Number.isInteger(intrinsic.group) ||
				!Number.isInteger(intrinsic.triangleIndex)
			)
				return {
					ok: false,
					reason: 'invalid-intrinsic-frame',
					message: 'Intrinsic frame is malformed.',
				};
			const intrinsicArea =
				Math.abs(
					(intrinsic.triangle[1][0] - intrinsic.triangle[0][0]) *
						(intrinsic.triangle[2][1] - intrinsic.triangle[0][1]) -
						(intrinsic.triangle[1][1] - intrinsic.triangle[0][1]) *
							(intrinsic.triangle[2][0] - intrinsic.triangle[0][0]),
				) / 2;
			if (!(intrinsicArea > 0))
				return {
					ok: false,
					reason: 'degenerate-intrinsic-frame',
					message: 'Intrinsic frame must have positive area.',
				};
		}
	}
	// Base tiles are indexed by tile coordinates at level 0.
	const tiles = new Map<
		string,
		{
			address: SupportTileAddress;
			rect: ChartRect2;
			drafts: InternalFragmentDraft[];
		}
	>();
	for (const face of facesInput) {
		const triangles = triangulateSupportPolygon(face.polygon);
		if (triangles.length === 0)
			return {
				ok: false,
				reason: 'triangulation-failed',
				message: 'Support polygon could not be triangulated.',
			};
		const polyArea = polygonArea(face.polygon);
		const triangulatedArea = triangles.reduce((sum, tri) => {
			return (
				sum +
				Math.abs(
					(tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) -
						(tri[1][1] - tri[0][1]) * (tri[2][0] - tri[0][0]),
				) /
					2
			);
		}, 0);
		if (Math.abs(triangulatedArea - polyArea) > Math.max(1e-9, 1e-8 * polyArea))
			return {
				ok: false,
				reason: 'triangulation-area-mismatch',
				message: 'Triangulation does not reconcile with the support polygon area.',
			};
		const points = face.polygon.every((p: Point2) => isFinitePoint(p)) ? face.polygon : [];
		let minU = Number.POSITIVE_INFINITY;
		let maxU = Number.NEGATIVE_INFINITY;
		let minV = Number.POSITIVE_INFINITY;
		let maxV = Number.NEGATIVE_INFINITY;
		for (const point of points) {
			minU = Math.min(minU, point[0]);
			maxU = Math.max(maxU, point[0]);
			minV = Math.min(minV, point[1]);
			maxV = Math.max(maxV, point[1]);
		}
		if (!Number.isFinite(minU) || !Number.isFinite(maxU))
			return {
				ok: false,
				reason: 'invalid-face-bounds',
				message: 'Support bounds are not finite.',
			};
		const iMin = Math.floor(minU / pitch);
		const iMax = Math.floor((maxU - 1e-12) / pitch);
		const jMin = Math.floor(minV / pitch);
		const jMax = Math.floor((maxV - 1e-12) / pitch);
		if (
			!Number.isSafeInteger(iMin) ||
			!Number.isSafeInteger(iMax) ||
			!Number.isSafeInteger(jMin) ||
			!Number.isSafeInteger(jMax) ||
			iMax < iMin ||
			jMax < jMin ||
			iMax - iMin > 1_000_000 ||
			jMax - jMin > 1_000_000
		)
			return {
				ok: false,
				reason: 'base-tile-range-invalid',
				message: 'Support polygon spans an invalid or unsafe base tile range.',
			};
		const pieceMeta: SupportPieceRef[] = [
			{
				pieceId: face.pieceId,
				triangleIndex: face.triangleIndex,
				pieceIndex: face.pieceIndex,
				...(face.activeRange !== undefined ? { activeRange: face.activeRange } : {}),
				...(face.group !== undefined ? { group: face.group } : {}),
			},
		];
		const sourcePieceMap = new Map<string, number>([[face.pieceId, 0]]);
		const barrierGroup = face.barrierGroup ?? context.barrierGroup;
		const pieceMetaPerTriangle = triangles.map(() => pieceMeta[0]!);
		for (let j = jMin; j <= jMax; j++) {
			for (let i = iMin; i <= iMax; i++) {
				const address: SupportTileAddress = { level: 0, i, j };
				const rectResult = tileRectFor(context, address);
				if (!rectResult.ok) return rectResult;
				const clipped = clipTrianglesToRect(triangles, rectResult.rect);
				if (clipped.length === 0) continue;
				const drafts = draftFromClipped(
					context,
					address,
					rectResult.rect,
					clipped,
					pieceMetaPerTriangle,
					sourcePieceMap,
					face.uncertainAreaM2 ?? 0,
					null,
					barrierGroup,
					face.intrinsicFrame,
				);
				if (drafts.length === 0) continue;
				const key = `${i},${j}`;
				const existing = tiles.get(key) ?? {
					address,
					rect: rectResult.rect,
					drafts: [],
				};
				existing.drafts.push(...drafts);
				tiles.set(key, existing);
				yield;
			}
		}
	}
	if (tiles.size === 0)
		return {
			ok: false,
			reason: 'empty-support-intersection',
			message: 'Support faces cover no base tile.',
		};
	// Fragments per base tile: sorted by lowest original piece then clipped vertices.
	const orderedAddresses = [...tiles.values()].sort(
		(a, b) => a.address.j - b.address.j || a.address.i - b.address.i,
	);
	const fragments: SupportFragment[] = [];
	for (const tile of orderedAddresses) {
		const keyResult = tileKeyFor(context, tile.address);
		if (!keyResult.ok) return keyResult;
		const drafts = [...tile.drafts].sort((a, b) => {
			const lowA = Math.min(...a.pieces.map((p) => p.triangleIndex * 1e6 + p.pieceIndex));
			const lowB = Math.min(...b.pieces.map((p) => p.triangleIndex * 1e6 + p.pieceIndex));
			if (lowA !== lowB) return lowA - lowB;
			return compareFragmentOrder(
				{ lowestPieceIndex: lowA, vertexSequence: fragmentCanonicalVertexSequence(a.triangles) },
				{ lowestPieceIndex: lowB, vertexSequence: fragmentCanonicalVertexSequence(b.triangles) },
			);
		});
		for (let suffix = 0; suffix < drafts.length; suffix++) {
			const draft = drafts[suffix]!;
			fragments.push(buildFragmentFromDraft(context, '', draft, suffix, keyResult.tileKey));
		}
		yield;
	}
	return {
		ok: true,
		forest: yield* freezeForestSteps(context, contextManifestKey(context), [], fragments),
	};
}

function fragmentContainsPoint(fragment: SupportFragment, point: Point2): boolean {
	for (const tri of fragment.triangles) {
		if (polygonContainsPointHalfOpen(tri, point)) return true;
	}
	return false;
}

/** True when two fragments share at least one positive-length boundary edge. */
export function fragmentsSharePositiveFace(a: SupportFragment, b: SupportFragment): boolean {
	// Bounding rectangles must touch or overlap.
	const boxA = fragmentBox(a);
	const boxB = fragmentBox(b);
	if (
		boxA.maxU < boxB.minU - 1e-10 ||
		boxB.maxU < boxA.minU - 1e-10 ||
		boxA.maxV < boxB.minV - 1e-10 ||
		boxB.maxV < boxA.minV - 1e-10
	)
		return false;
	const edgesA = boundarySegments(a);
	const edgesB = boundarySegments(b);
	for (const edgeA of edgesA) {
		for (const edgeB of edgesB) {
			if (sharedSegmentLength(edgeA, edgeB) > 1e-10) return true;
		}
	}
	return false;
}

type Segment = {
	readonly a: Point2;
	readonly b: Point2;
	readonly axis: 'u' | 'v' | 'other';
	readonly line: number;
	readonly side?: 'min' | 'max';
};

function quantizePointKey(point: Point2): string {
	return `${point[0].toPrecision(15)},${point[1].toPrecision(15)}`;
}

/** Boundary segments from the clipped triangle union (internal edges cancel). */
function boundarySegments(fragment: SupportFragment): Segment[] {
	const counts = new Map<string, { count: number; a: Point2; b: Point2 }>();
	for (const tri of fragment.triangles) {
		for (let e = 0; e < 3; e++) {
			const a = tri[e]!;
			const b = tri[(e + 1) % 3]!;
			const ka = quantizePointKey(a);
			const kb = quantizePointKey(b);
			const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
			const existing = counts.get(key);
			if (existing) existing.count += 1;
			else counts.set(key, { count: 1, a, b });
		}
	}
	const segments: Segment[] = [];
	for (const entry of counts.values()) {
		if (entry.count !== 1) continue;
		const { a, b } = entry;
		if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-12) continue;
		let axis: Segment['axis'] = 'other';
		let line = 0;
		let side: 'min' | 'max' | undefined;
		if (Math.abs(a[0] - b[0]) <= 1e-10) {
			axis = 'u';
			line = (a[0] + b[0]) / 2;
			if (Math.abs(line - fragment.rect.uMin) <= 1e-9) side = 'min';
			else if (Math.abs(line - fragment.rect.uMax) <= 1e-9) side = 'max';
		} else if (Math.abs(a[1] - b[1]) <= 1e-10) {
			axis = 'v';
			line = (a[1] + b[1]) / 2;
			if (Math.abs(line - fragment.rect.vMin) <= 1e-9) side = 'min';
			else if (Math.abs(line - fragment.rect.vMax) <= 1e-9) side = 'max';
		}
		segments.push({ a, b, axis, line, ...(side ? { side } : {}) });
	}
	return segments;
}

function sharedSegmentLength(s1: Segment, s2: Segment): number {
	const len1 = Math.hypot(s1.a[0] - s1.b[0], s1.a[1] - s1.b[1]);
	if (len1 <= 1e-12) return 0;
	const dx = (s1.b[0] - s1.a[0]) / len1;
	const dy = (s1.b[1] - s1.a[1]) / len1;
	const len2 = Math.hypot(s2.a[0] - s2.b[0], s2.a[1] - s2.b[1]);
	if (len2 <= 1e-12) return 0;
	const dx2 = (s2.b[0] - s2.a[0]) / len2;
	const dy2 = (s2.b[1] - s2.a[1]) / len2;
	if (Math.abs(dx * dy2 - dy * dx2) > 1e-8) return 0;
	const offset = Math.abs((s2.a[0] - s1.a[0]) * dy - (s2.a[1] - s1.a[1]) * dx);
	if (offset > 1e-8) return 0;
	const t0 = 0;
	const t1 = len1;
	const u0 = (s2.a[0] - s1.a[0]) * dx + (s2.a[1] - s1.a[1]) * dy;
	const u1 = (s2.b[0] - s1.a[0]) * dx + (s2.b[1] - s1.a[1]) * dy;
	const lo = Math.max(Math.min(t0, t1), Math.min(u0, u1));
	const hi = Math.min(Math.max(t0, t1), Math.max(u0, u1));
	return Math.max(0, hi - lo);
}

function fragmentBox(fragment: SupportFragment): {
	minU: number;
	maxU: number;
	minV: number;
	maxV: number;
} {
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	for (const tri of fragment.triangles) {
		for (const point of tri) {
			minU = Math.min(minU, point[0]);
			maxU = Math.max(maxU, point[0]);
			minV = Math.min(minV, point[1]);
			maxV = Math.max(maxV, point[1]);
		}
	}
	return { minU, maxU, minV, maxV };
}

function fragmentsAreNeighbours(a: SupportFragment, b: SupportFragment): boolean {
	if (!fragmentsSharePositiveFace(a, b)) return false;
	return true;
}

function levelOfFragment(fragment: SupportFragment): number {
	return fragment.level;
}

/** Boundary edges of a virtual triangle node (internal edges cancel). */
function nodeBoundaryEdges(
	triangles: readonly Triangle2[],
): { readonly a: Point2; readonly b: Point2 }[] {
	const counts = new Map<string, { count: number; a: Point2; b: Point2 }>();
	const keyOf = (point: Point2): string =>
		`${point[0].toPrecision(15)},${point[1].toPrecision(15)}`;
	for (const tri of triangles) {
		for (let e = 0; e < 3; e++) {
			const a = tri[e]!;
			const b = tri[(e + 1) % 3]!;
			const ka = keyOf(a);
			const kb = keyOf(b);
			const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
			const existing = counts.get(key);
			if (existing) existing.count += 1;
			else counts.set(key, { count: 1, a, b });
		}
	}
	return [...counts.values()]
		.filter((entry) => entry.count === 1)
		.map((entry) => ({ a: entry.a, b: entry.b }));
}

function nodesSharePositiveFace(
	a: { readonly triangles: readonly Triangle2[] },
	b: { readonly triangles: readonly Triangle2[] },
): boolean {
	const edgesA = nodeBoundaryEdges(a.triangles);
	const edgesB = nodeBoundaryEdges(b.triangles);
	if (edgesA.length === 0 || edgesB.length === 0) return false;
	for (const ea of edgesA) {
		for (const eb of edgesB) {
			if (
				sharedSegmentLength(
					{ a: ea.a, b: ea.b, axis: 'other', line: 0 },
					{ a: eb.a, b: eb.b, axis: 'other', line: 0 },
				) > 1e-10
			)
				return true;
		}
	}
	return false;
}

type VirtualNode = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly rect: ChartRect2;
	readonly triangles: readonly Triangle2[];
	/** Original live leaf this virtual node descends from. */
	readonly rootLeafId: string;
	readonly depthFromRoot: number;
};

/** Compute the split closure needed so every positive face has |level diff| <= 1. */
export function computeSplitClosure(
	forest: SupportForest,
	requestedLeafIds: readonly string[],
):
	| {
			readonly ok: true;
			readonly closureLeafIds: readonly string[];
			readonly splitDepths: Readonly<Record<string, number>>;
	  }
	| SupportForestRefusal {
	if (forest.contract !== WS6_SUPPORT_FOREST_VERSION)
		return { ok: false, reason: 'invalid-forest', message: 'Forest contract mismatch.' };
	const leafById = new Map(
		forest.fragments.filter((f) => f.isLeaf).map((fragment) => [fragment.fragmentId, fragment]),
	);
	const requested = new Set<string>();
	for (const id of requestedLeafIds) {
		const fragment = leafById.get(id);
		if (!fragment)
			return {
				ok: false,
				reason: 'unknown-split-leaf',
				message: `Requested split target ${id} is not a live leaf.`,
			};
		requested.add(id);
	}
	// Expand requested leaves one level virtually; then repair any 2:1 violation
	// by expanding the coarser virtual node until all positive faces balance.
	let nodes: VirtualNode[] = [...leafById.values()].map((fragment) => ({
		level: fragment.level,
		i: fragment.i,
		j: fragment.j,
		rect: fragment.rect,
		triangles: fragment.triangles,
		rootLeafId: fragment.fragmentId,
		depthFromRoot: 0,
	}));
	const splitDepths = new Map<string, number>();
	const expandNode = (node: VirtualNode): VirtualNode[] | SupportForestRefusal => {
		if (node.level >= forest.maxDepth)
			return {
				ok: false,
				reason: 'split-closure-at-depth-limit',
				message: '2:1 closure would exceed the maximum support depth.',
			};
		const children: VirtualNode[] = [];
		for (const childAddress of childAddresses({ level: node.level, i: node.i, j: node.j })) {
			const rectResult = tileRectFor(forest.context, childAddress);
			if (!rectResult.ok) return rectResult;
			const clipped = clipTrianglesToRect(node.triangles, rectResult.rect);
			if (clipped.length === 0) continue;
			const rect = rectResult.rect;
			const triangles = snapTrianglesToRect(
				clipped.map((item) => item.triangle),
				rect,
			);
			children.push({
				level: childAddress.level,
				i: childAddress.i,
				j: childAddress.j,
				rect,
				triangles,
				rootLeafId: node.rootLeafId,
				depthFromRoot: node.depthFromRoot + 1,
			});
		}
		return children;
	};
	// First expand requested leaves once.
	const nextNodes: VirtualNode[] = [];
	for (const node of nodes) {
		if (!requested.has(node.rootLeafId) || node.depthFromRoot > 0) {
			nextNodes.push(node);
			continue;
		}
		const expanded = expandNode(node);
		if (!Array.isArray(expanded)) return expanded;
		nextNodes.push(...expanded);
		splitDepths.set(node.rootLeafId, 1);
	}
	nodes = nextNodes;
	let changed = true;
	let guard = 0;
	while (changed) {
		changed = false;
		guard += 1;
		if (guard > 4096)
			return {
				ok: false,
				reason: 'split-closure-nonterminating',
				message: '2:1 closure did not converge.',
			};
		for (let a = 0; a < nodes.length; a++) {
			for (let b = a + 1; b < nodes.length; b++) {
				const na = nodes[a]!;
				const nb = nodes[b]!;
				if (Math.abs(na.level - nb.level) <= 1) continue;
				if (!nodesSharePositiveFace(na, nb)) continue;
				const coarser = na.level < nb.level ? na : nb;
				if (coarser.level >= forest.maxDepth)
					return {
						ok: false,
						reason: 'split-closure-at-depth-limit',
						message: '2:1 closure would exceed the maximum support depth.',
					};
				const expanded = expandNode(coarser);
				if (!Array.isArray(expanded)) return expanded;
				splitDepths.set(
					coarser.rootLeafId,
					Math.max(splitDepths.get(coarser.rootLeafId) ?? 0, coarser.depthFromRoot + 1),
				);
				nodes = nodes.filter((node) => node !== coarser).concat(expanded);
				changed = true;
				break;
			}
			if (changed) break;
		}
	}
	const closureLeafIds = [...splitDepths.keys()].sort(compareCodeUnits);
	return {
		ok: true,
		closureLeafIds: Object.freeze(closureLeafIds),
		splitDepths: freezeContract(
			Object.fromEntries(closureLeafIds.map((id) => [id, splitDepths.get(id)!])),
		),
	};
}

export type SplitReconciliation = {
	readonly ok: boolean;
	readonly parentAreaM2: number;
	readonly childAreaM2: number;
	readonly areaToleranceM2: number;
	readonly areaDifferenceM2: number;
	readonly momentTolerance: number;
	readonly momentDifference: number;
	readonly unresolved: boolean;
};

/** Reconcile parent/child areas and local first moments without scaling flux. */
export function reconcileSplitMeasure(
	parent: {
		readonly areaM2: number;
		readonly uncertainAreaM2: number;
		readonly triangles: readonly Triangle2[];
		readonly centroidChart: Point2;
		readonly rect: ChartRect2;
	},
	children: readonly {
		readonly areaM2: number;
		readonly uncertainAreaM2: number;
		readonly centroidChart: Point2;
		readonly rect: ChartRect2;
	}[],
	frame: ChartMetricFrame,
): SplitReconciliation {
	const childAreas = children.map((child) => child.areaM2);
	const childTotal = compensatedSum(childAreas);
	const sumAbs = compensatedSum([
		Math.abs(parent.areaM2),
		...childAreas.map((area) => Math.abs(area)),
	]);
	const radii = compensatedSum([
		0.5 * parent.uncertainAreaM2,
		...children.map((child) => 0.5 * child.uncertainAreaM2),
	]);
	const areaToleranceM2 = radii + 64 * Number.EPSILON * sumAbs + 1e-15;
	const areaDifferenceM2 = Math.abs(parent.areaM2 - childTotal);
	const parentOriginU = parent.rect.uMin;
	const parentOriginV = parent.rect.vMin;
	// Parent first moment relative to its own rect origin. Recompute from centroid/area.
	const parentMu = (parent.centroidChart[0] - parentOriginU) * parent.areaM2;
	const parentMv = (parent.centroidChart[1] - parentOriginV) * parent.areaM2;
	const childMomentsU = children.map(
		(child) => (child.centroidChart[0] - parentOriginU) * child.areaM2,
	);
	const childMomentsV = children.map(
		(child) => (child.centroidChart[1] - parentOriginV) * child.areaM2,
	);
	const childMu = compensatedSum(childMomentsU);
	const childMv = compensatedSum(childMomentsV);
	const momentDiff = Math.max(Math.abs(parentMu - childMu), Math.abs(parentMv - childMv));
	const momentAbsSum = compensatedSum([
		Math.abs(parentMu),
		Math.abs(parentMv),
		...childMomentsU.map((value) => Math.abs(value)),
		...childMomentsV.map((value) => Math.abs(value)),
	]);
	const momentRadii = children.map(
		(child) =>
			0.5 *
			child.uncertainAreaM2 *
			Math.max(child.rect.uMax - child.rect.uMin, child.rect.vMax - child.rect.vMin),
	);
	const momentTolerance =
		compensatedSum([
			0.5 *
				parent.uncertainAreaM2 *
				Math.max(parent.rect.uMax - parent.rect.uMin, parent.rect.vMax - parent.rect.vMin),
			...momentRadii,
		]) +
		64 * Number.EPSILON * momentAbsSum +
		1e-15;
	void frame;
	const ok = areaDifferenceM2 <= areaToleranceM2 && momentDiff <= momentTolerance;
	return freezeContract({
		ok,
		parentAreaM2: parent.areaM2,
		childAreaM2: childTotal,
		areaToleranceM2,
		areaDifferenceM2,
		momentTolerance,
		momentDifference: momentDiff,
		unresolved: !ok,
	});
}

export type SplitApplyResult =
	| {
			readonly ok: true;
			readonly forest: SupportForest;
			readonly splitLeafIds: readonly string[];
			readonly newFragmentIds: readonly string[];
	  }
	| (SupportForestRefusal & {
			readonly forest?: SupportForest;
			readonly unresolvedParentIds?: readonly string[];
	  });

function nextPartitionGeneration(
	forest: SupportForest,
	nextFragments: readonly SupportFragment[],
	splitSequence: readonly SupportSplitRecord[],
): string {
	const leaves = nextFragments
		.filter((fragment) => fragment.isLeaf)
		.map((fragment) => fragment.fragmentId)
		.sort(compareCodeUnits);
	return computePartitionGeneration(forest.manifestKey, splitSequence, leaves);
}

/**
 * Apply a 2:1-closed split to leaf fragments. Splits that fail area/moment
 * reconciliation retain the parent as an unresolved leaf.
 */
export function applySplitClosure(
	forest: SupportForest,
	requestedLeafIds: readonly string[],
): SplitApplyResult {
	const closure = computeSplitClosure(forest, requestedLeafIds);
	if (!closure.ok) return closure;
	const context = forest.context;
	const nextFragments: SupportFragment[] = forest.fragments.map((fragment) => ({ ...fragment }));
	const nextById = new Map(nextFragments.map((fragment) => [fragment.fragmentId, fragment]));
	const newFragmentIds: string[] = [];
	const unresolvedParentIds: string[] = [];
	const splitRecord: SupportSplitRecord[] = [...forest.splitSequence];
	const appliedSet = new Set<string>();

	// Queue of pending split waves keyed by live fragment and remaining levels.
	type WaveItem = { readonly fragmentId: string; readonly remaining: number };
	const queue: WaveItem[] = closure.closureLeafIds.map((id) => ({
		fragmentId: id,
		remaining: closure.splitDepths[id] ?? 1,
	}));
	queue.sort((a, b) => compareCodeUnits(a.fragmentId, b.fragmentId));
	let guard = 0;
	while (queue.length > 0) {
		guard += 1;
		if (guard > 100000)
			return {
				ok: false,
				reason: 'split-apply-nonterminating',
				message: 'Split closure queue did not converge.',
			};
		const item = queue.shift()!;
		const current = nextById.get(item.fragmentId);
		if (!current || !current.isLeaf) continue;
		if (current.level >= forest.maxDepth) {
			unresolvedParentIds.push(current.fragmentId);
			continue;
		}
		const childDrafts: InternalFragmentDraft[] = [];
		const childFragmentsPreview: SupportFragment[] = [];
		for (const childAddress of childAddresses({
			level: current.level,
			i: current.i,
			j: current.j,
		})) {
			const rectResult = tileRectFor(context, childAddress);
			if (!rectResult.ok) return rectResult;
			const clipped = clipTrianglesToRect(current.triangles, rectResult.rect);
			if (clipped.length === 0) continue;
			const splitPieceMeta = current.triangles.map(() => current.pieces[0]!);
			const drafts = draftFromClipped(
				context,
				childAddress,
				rectResult.rect,
				clipped,
				splitPieceMeta,
				new Map(),
				current.uncertainAreaM2,
				current.fragmentId,
				current.barrierGroup,
				current.intrinsicFrame,
				current.pieces,
			);
			childDrafts.push(...drafts);
		}
		const tileKeyCache = new Map<string, string>();
		for (const draft of childDrafts) {
			const key = `${draft.level},${draft.i},${draft.j}`;
			let tileKey = tileKeyCache.get(key);
			if (!tileKey) {
				const keyResult = tileKeyFor(context, { level: draft.level, i: draft.i, j: draft.j });
				if (!keyResult.ok) return keyResult;
				tileKey = keyResult.tileKey;
				tileKeyCache.set(key, tileKey);
			}
			childFragmentsPreview.push(buildFragmentFromDraft(context, '', draft, 0, tileKey));
		}
		const reconciliation = reconcileSplitMeasure(
			{
				areaM2: current.areaM2,
				uncertainAreaM2: current.uncertainAreaM2,
				triangles: current.triangles,
				centroidChart: current.centroidChart,
				rect: current.rect,
			},
			childFragmentsPreview.map((child) => ({
				areaM2: child.areaM2,
				uncertainAreaM2: child.uncertainAreaM2,
				centroidChart: child.centroidChart,
				rect: child.rect,
			})),
			context.frame,
		);
		if (!reconciliation.ok) {
			unresolvedParentIds.push(current.fragmentId);
			nextById.set(current.fragmentId, freezeContract({ ...current, unresolved: true }));
			continue;
		}
		const childIds: string[] = [];
		const childDraftsByTile = new Map<string, InternalFragmentDraft[]>();
		for (const draft of childDrafts) {
			const key = `${draft.level},${draft.i},${draft.j}`;
			const list = childDraftsByTile.get(key) ?? [];
			list.push(draft);
			childDraftsByTile.set(key, list);
		}
		const sortedTiles = [...childDraftsByTile.entries()].sort(([a], [b]) => compareCodeUnits(a, b));
		for (const [, drafts] of sortedTiles) {
			const address = { level: drafts[0]!.level, i: drafts[0]!.i, j: drafts[0]!.j };
			const keyResult = tileKeyFor(context, address);
			if (!keyResult.ok) return keyResult;
			const sortedDrafts = [...drafts].sort((a, b) => {
				const lowA = Math.min(...a.pieces.map((p) => p.triangleIndex * 1e6 + p.pieceIndex));
				const lowB = Math.min(...b.pieces.map((p) => p.triangleIndex * 1e6 + p.pieceIndex));
				if (lowA !== lowB) return lowA - lowB;
				return compareFragmentOrder(
					{ lowestPieceIndex: lowA, vertexSequence: fragmentCanonicalVertexSequence(a.triangles) },
					{ lowestPieceIndex: lowB, vertexSequence: fragmentCanonicalVertexSequence(b.triangles) },
				);
			});
			for (let suffix = 0; suffix < sortedDrafts.length; suffix++) {
				const draft = sortedDrafts[suffix]!;
				const child = buildFragmentFromDraft(context, '', draft, suffix, keyResult.tileKey);
				nextById.set(child.fragmentId, child);
				nextFragments.push(child);
				childIds.push(child.fragmentId);
				newFragmentIds.push(child.fragmentId);
				if (item.remaining > 1)
					queue.push({ fragmentId: child.fragmentId, remaining: item.remaining - 1 });
			}
		}
		const parentIndex = nextFragments.findIndex(
			(fragment) => fragment.fragmentId === current.fragmentId,
		);
		if (parentIndex >= 0) {
			nextFragments[parentIndex] = freezeContract({
				...nextFragments[parentIndex]!,
				childIds: Object.freeze([...childIds].sort(compareCodeUnits)),
				isLeaf: false,
			});
			nextById.set(current.fragmentId, nextFragments[parentIndex]!);
		}
		appliedSet.add(current.fragmentId);
		splitRecord.push({
			level: current.level,
			i: current.i,
			j: current.j,
			fragmentIds: Object.freeze([current.fragmentId, ...childIds].sort(compareCodeUnits)),
		});
	}
	const deduped: SupportFragment[] = [];
	const seenIds = new Set<string>();
	for (const fragment of nextFragments) {
		if (seenIds.has(fragment.fragmentId)) continue;
		seenIds.add(fragment.fragmentId);
		deduped.push(fragment);
	}
	const partitionGeneration = nextPartitionGeneration(forest, deduped, splitRecord);
	const withGeneration = deduped.map((fragment) =>
		freezeContract({ ...fragment, partitionGeneration }),
	);
	const nextForest = freezeForest(context, forest.manifestKey, splitRecord, withGeneration);
	return {
		ok: true,
		forest: nextForest,
		splitLeafIds: Object.freeze([...appliedSet].sort(compareCodeUnits)),
		newFragmentIds: Object.freeze(newFragmentIds.sort(compareCodeUnits)),
	};
}

/** Coarsen whole balanced sibling groups bottom-up; never coarsen required leaves. */
export function coarsenWholeSiblings(
	forest: SupportForest,
	options: {
		readonly requiredLeafIds?: readonly string[];
		readonly weakBits?: Readonly<Record<string, boolean>>;
	} = {},
): {
	readonly ok: true;
	readonly forest: SupportForest;
	readonly mergedParentIds: readonly string[];
} {
	const required = new Set(options.requiredLeafIds ?? []);
	const mergedParentIds: string[] = [];
	const removedChildIds = new Set<string>();
	// Iterative bottom-up: find parents whose four children are all live leaves.
	let workingFragments = forest.fragments.map((fragment) => ({ ...fragment }));
	let progress = true;
	while (progress) {
		progress = false;
		const workingById = new Map(
			workingFragments.map((fragment) => [fragment.fragmentId, fragment]),
		);
		const liveLeaves = workingFragments.filter((fragment) => fragment.isLeaf);
		const groups = new Map<string, SupportFragment[]>();
		for (const leaf of liveLeaves) {
			if (!leaf.parentFragmentId) continue;
			if (required.has(leaf.fragmentId)) continue;
			const list = groups.get(leaf.parentFragmentId) ?? [];
			list.push(leaf);
			groups.set(leaf.parentFragmentId, list);
		}
		const parents = [...groups.entries()].sort(([a], [b]) => {
			const pa = workingById.get(a)!;
			const pb = workingById.get(b)!;
			return pb.level - pa.level || compareCodeUnits(a, b);
		});
		for (const [parentId, children] of parents) {
			if (children.length !== 4) continue;
			const sorted = [...children].sort((a, b) => compareCodeUnits(a.fragmentId, b.fragmentId));
			const parent = workingById.get(parentId);
			if (!parent || parent.isLeaf) continue;
			// Coarsening is allowed only if no required descendant exists (already checked direct leaf ids).
			// Check balance after merge: all neighbours of this parent at lower/equal level may now differ by > 1.
			const siblingParents = workingFragments.filter(
				(fragment) =>
					fragment.isLeaf &&
					fragment.parentFragmentId !== null &&
					fragment.parentFragmentId !== parentId &&
					fragment.level === parent.level + 1,
			);
			let balanced = true;
			for (const neighbour of siblingParents) {
				if (Math.abs(parent.level - neighbour.level) > 1) {
					if (fragmentsAreNeighbours(parent, neighbour)) balanced = false;
				}
			}
			if (!balanced) continue;
			// Merge: parent becomes leaf again with childIds cleared; drop children.
			const childIdSet = new Set(sorted.map((child) => child.fragmentId));
			workingFragments = workingFragments
				.filter((fragment) => !childIdSet.has(fragment.fragmentId))
				.map((fragment) =>
					fragment.fragmentId === parentId
						? { ...fragment, childIds: Object.freeze([]), isLeaf: true, unresolved: false }
						: fragment,
				);
			for (const childId of childIdSet) removedChildIds.add(childId);
			mergedParentIds.push(parentId);
			progress = true;
			break;
		}
	}
	// Ancestor childIds must not reference removed children.
	const cleaned = workingFragments.map((fragment) => {
		if (fragment.childIds.some((id) => removedChildIds.has(id))) {
			const kept = fragment.childIds.filter((id) => !removedChildIds.has(id));
			const childLeaves = kept.length > 0;
			return {
				...fragment,
				childIds: Object.freeze(kept),
				isLeaf: !childLeaves,
			};
		}
		return fragment;
	});
	const partitionGeneration = nextPartitionGeneration(forest, cleaned, forest.splitSequence);
	const withGeneration = cleaned.map((fragment) =>
		freezeContract({ ...fragment, partitionGeneration }),
	);
	return {
		ok: true,
		forest: freezeForest(forest.context, forest.manifestKey, forest.splitSequence, withGeneration),
		mergedParentIds: Object.freeze(mergedParentIds.sort(compareCodeUnits)),
	};
}

/** Verify 2:1 balance on every positive shared face, including hanging edges. */
export function verifySupportBalance(forest: SupportForest): {
	readonly ok: boolean;
	readonly violations: readonly {
		readonly fragmentA: string;
		readonly fragmentB: string;
		readonly levelA: number;
		readonly levelB: number;
	}[];
} {
	const leaves = forest.fragments.filter((fragment) => fragment.isLeaf);
	const violations: {
		readonly fragmentA: string;
		readonly fragmentB: string;
		readonly levelA: number;
		readonly levelB: number;
	}[] = [];
	for (let i = 0; i < leaves.length; i++) {
		for (let j = i + 1; j < leaves.length; j++) {
			const a = leaves[i]!;
			const b = leaves[j]!;
			if (Math.abs(a.level - b.level) <= 1) continue;
			if (!fragmentsAreNeighbours(a, b)) continue;
			violations.push({
				fragmentA: a.fragmentId,
				fragmentB: b.fragmentId,
				levelA: a.level,
				levelB: b.level,
			});
		}
	}
	return { ok: violations.length === 0, violations: Object.freeze(violations) };
}

export type SupportAdjacencyFace = {
	readonly faceKey: string;
	readonly fragmentA: string;
	readonly fragmentB: string;
	readonly lineAxis: 'u' | 'v';
	readonly lineCoordinate: number;
	readonly startChart: Point2;
	readonly endChart: Point2;
	readonly lengthM: number;
	readonly distanceA: number;
	readonly distanceB: number;
	readonly centroidDistanceA: number;
	readonly centroidDistanceB: number;
	readonly skewA: boolean;
	readonly skewB: boolean;
};

export type SupportAdjacencyResult = {
	readonly ok: boolean;
	readonly faces: readonly SupportAdjacencyFace[];
	readonly refusedEdges: readonly {
		readonly fragmentA: string;
		readonly fragmentB: string;
		readonly reason: string;
	}[];
	readonly refusedComponentIds: readonly string[];
};

function perpendicularDistance(
	fragment: SupportFragment,
	axis: 'u' | 'v',
	line: number,
	side: 'min' | 'max',
): {
	distance: number;
	centroidDistance: number;
	skew: boolean;
} {
	const coord = axis === 'u' ? fragment.centroidChart[0] : fragment.centroidChart[1];
	const inward = side === 'min' ? 1 : -1;
	const centroidDistance = inward * (coord - line);
	if (centroidDistance > 1e-12) {
		return { distance: centroidDistance, centroidDistance, skew: false };
	}
	// Centroid lies on or behind the supporting face: integrate area-average |signed distance|.
	let areaSum = 0;
	let moment = 0;
	for (const tri of fragment.triangles) {
		const area =
			Math.abs(
				(tri[1]![0] - tri[0]![0]) * (tri[2]![1] - tri[0]![1]) -
					(tri[1]![1] - tri[0]![1]) * (tri[2]![0] - tri[0]![0]),
			) / 2;
		if (!(area > 0)) continue;
		const d0 = Math.abs(inward * ((axis === 'u' ? tri[0]![0] : tri[0]![1]) - line));
		const d1 = Math.abs(inward * ((axis === 'u' ? tri[1]![0] : tri[1]![1]) - line));
		const d2 = Math.abs(inward * ((axis === 'u' ? tri[2]![0] : tri[2]![1]) - line));
		areaSum += area;
		moment += area * ((d0 + d1 + d2) / 3);
	}
	const distance = areaSum > 0 ? moment / areaSum : 0;
	return {
		distance,
		centroidDistance,
		skew: true,
	};
}

/**
 * Build shared faces by integer-grid-line endpoint sweep over boundary
 * segments on opposite tile sides. Each positive common subsegment is emitted
 * once; hanging edges split at every endpoint.
 */
export function buildSupportAdjacency(forest: SupportForest): SupportAdjacencyResult {
	const leaves = forest.fragments.filter((fragment) => fragment.isLeaf);
	const sideSegments: {
		fragment: SupportFragment;
		side: 'min' | 'max';
		axis: 'u' | 'v';
		line: number;
		start: number;
		end: number;
	}[] = [];
	for (const fragment of leaves) {
		for (const segment of boundarySegments(fragment)) {
			if (!segment.side || segment.axis === 'other') continue;
			const start =
				segment.axis === 'u'
					? Math.min(segment.a[1], segment.b[1])
					: Math.min(segment.a[0], segment.b[0]);
			const end =
				segment.axis === 'u'
					? Math.max(segment.a[1], segment.b[1])
					: Math.max(segment.a[0], segment.b[0]);
			if (!(end - start > 1e-12)) continue;
			const quantized = quantizeGridLine(segment.line, forest.context.gridMode);
			const line = quantized.ok ? quantized.value : segment.line;
			sideSegments.push({
				fragment,
				side: segment.side,
				axis: segment.axis,
				line,
				start,
				end,
			});
		}
	}
	const byLine = new Map<string, typeof sideSegments>();
	for (const segment of sideSegments) {
		const key = `${segment.axis}:${segment.line.toPrecision(15)}`;
		const list = byLine.get(key) ?? [];
		list.push(segment);
		byLine.set(key, list);
	}
	const faces: SupportAdjacencyFace[] = [];
	const refusedEdges: { fragmentA: string; fragmentB: string; reason: string }[] = [];
	const refusedComponents = new Set<string>();
	const lengthScale = forest.context.frame.lengthScaleM;
	for (const segments of byLine.values()) {
		const minSegments = segments.filter((s) => s.side === 'min');
		const maxSegments = segments.filter((s) => s.side === 'max');
		if (minSegments.length === 0 || maxSegments.length === 0) continue;
		const breakpoints = new Set<number>();
		for (const s of segments) {
			breakpoints.add(s.start);
			breakpoints.add(s.end);
		}
		const sortedBreakpoints = [...breakpoints].sort((a, b) => a - b);
		const emitted = new Set<string>();
		for (let k = 0; k + 1 < sortedBreakpoints.length; k++) {
			const lo = sortedBreakpoints[k]!;
			const hi = sortedBreakpoints[k + 1]!;
			if (!(hi - lo > 1e-12)) continue;
			const mid = (lo + hi) / 2;
			const coveringMin = minSegments.filter((s) => s.start <= mid && mid <= s.end);
			const coveringMax = maxSegments.filter((s) => s.start <= mid && mid <= s.end);
			if (coveringMin.length === 0 || coveringMax.length === 0) continue;
			for (const a of coveringMin) {
				for (const b of coveringMax) {
					if (a.fragment.barrierGroup !== b.fragment.barrierGroup) continue;
					const pairKey = encodeCanonicalTuple([
						a.fragment.fragmentId,
						b.fragment.fragmentId,
						a.axis,
						a.line,
						lo,
						hi,
					]);
					if (emitted.has(pairKey)) continue;
					emitted.add(pairKey);
					const distA = perpendicularDistance(a.fragment, a.axis, a.line, 'min');
					const distB = perpendicularDistance(b.fragment, b.axis, b.line, 'max');
					if (
						!(distA.distance > 0) ||
						!(distB.distance > 0) ||
						!Number.isFinite(distA.distance) ||
						!Number.isFinite(distB.distance)
					) {
						refusedEdges.push({
							fragmentA: a.fragment.fragmentId,
							fragmentB: b.fragment.fragmentId,
							reason: 'nonpositive-or-invalid-face-distance',
						});
						refusedComponents.add(a.fragment.fragmentId);
						refusedComponents.add(b.fragment.fragmentId);
						continue;
					}
					const startChart: Point2 = a.axis === 'u' ? [a.line, lo] : [lo, a.line];
					const endChart: Point2 = a.axis === 'u' ? [a.line, hi] : [hi, a.line];
					faces.push(
						freezeContract({
							faceKey: encodeCanonicalTuple([
								'g4-ws6-face/v1',
								a.fragment.fragmentId,
								b.fragment.fragmentId,
								a.axis,
								a.line,
								lo,
								hi,
							]),
							fragmentA: a.fragment.fragmentId,
							fragmentB: b.fragment.fragmentId,
							lineAxis: a.axis,
							lineCoordinate: a.line,
							startChart,
							endChart,
							lengthM: (hi - lo) * lengthScale,
							distanceA: distA.distance * lengthScale,
							distanceB: distB.distance * lengthScale,
							centroidDistanceA: distA.centroidDistance * lengthScale,
							centroidDistanceB: distB.centroidDistance * lengthScale,
							skewA: distA.skew,
							skewB: distB.skew,
						}),
					);
				}
			}
		}
	}
	faces.sort((a, b) => compareCodeUnits(a.faceKey, b.faceKey));
	return {
		ok: refusedEdges.length === 0,
		faces: Object.freeze(faces),
		refusedEdges: Object.freeze(refusedEdges),
		refusedComponentIds: Object.freeze([...refusedComponents].sort(compareCodeUnits)),
	};
}

/** Symmetric two-point face conductance for radii rA, rB (metres). */
export function symmetricFaceConductance(
	face: Pick<SupportAdjustanceFaceAlias, 'lengthM' | 'distanceA' | 'distanceB'>,
	radiusA: number,
	radiusB: number,
): number {
	const tau = (radiusA * radiusA + radiusB * radiusB) / 16;
	return (tau * face.lengthM) / (face.distanceA + face.distanceB);
}

type SupportAdjustanceFaceAlias = SupportAdjacencyFace;

export type SupportPatchInput = {
	readonly patchId: string;
	readonly polygon: Polygon2;
	readonly coveredAreaM2?: number;
	readonly excluded?: boolean;
	readonly requireMatch?: boolean;
};

export type RestrictionOverlapEntry = {
	readonly fragmentId: string;
	readonly patchId: string;
	readonly areaM2: number;
	readonly polygons: readonly Polygon2[];
};

export type RestrictionOverlapResult =
	| {
			readonly ok: true;
			readonly entries: readonly RestrictionOverlapEntry[];
			readonly csr: {
				readonly patchIds: readonly string[];
				readonly fragmentIds: readonly string[];
				readonly rowOffsets: readonly number[];
				readonly columnIndices: readonly number[];
				readonly areasM2: readonly number[];
			};
			readonly margins: {
				readonly patchErrors: Readonly<Record<string, number>>;
				readonly fragmentErrors: Readonly<Record<string, number>>;
			};
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues: readonly ValidationIssue[];
	  };

function intersectConvexPolygons(
	a: readonly Triangle2[],
	clipTriangles: readonly Triangle2[],
): Polygon2[] {
	const out: Polygon2[] = [];
	for (const ta of a) {
		const polyA: Polygon2 = [ta[0], ta[1], ta[2]];
		for (const tb of clipTriangles) {
			const polyB: Polygon2 = [tb[0], tb[1], tb[2]];
			// Both are convex ccw triangles; clip via chart-geometry convex clip.
			const clipped = clipConvex(polyA, polyB);
			if (clipped.length >= 3 && polygonArea(clipped) > 1e-16) out.push(clipped);
		}
	}
	return out;
}

function clipConvex(subject: Polygon2, convexClip: Polygon2): Point2[] {
	// Use triangulated subject against convex clip implementation via triangulatePolygon triangulation-free helper.
	// chart-geometry's clipPolygonByConvex accepts a convex CCW clip polygon.
	const clip = ensureCounterClockwise(convexClip);
	if (clip.length < 3) return [];
	// Reimplement convex clipping to avoid importing internals; chart-geometry export works.
	return clipPolygonByRectLike(subject, clip);
}

function clipPolygonByRectLike(subject: Polygon2, clip: Polygon2): Point2[] {
	// Import-free wrapper using chart-geometry's exported clipping through a temporary bbox is not exact.
	// Implement Sutherland-Hodgman for convex clip directly (same rule as chart-geometry).
	const cleanSubject = subject.filter((point) => isFinitePoint(point));
	if (cleanSubject.length < 3) return [];
	type V = Point2;
	const orient = (p: V, q: V, r: V): number =>
		(q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	let output: V[] = cleanSubject;
	for (let i = 0; i < clip.length && output.length > 0; i++) {
		const edgeA = clip[i]!;
		const edgeB = clip[(i + 1) % clip.length]!;
		const input = output;
		output = [];
		for (let j = 0; j < input.length; j++) {
			const current = input[j]!;
			const previous = input[(j - 1 + input.length) % input.length]!;
			const dPrev = orient(edgeA, edgeB, previous);
			const dCurr = orient(edgeA, edgeB, current);
			const prevIn = dPrev >= -1e-12;
			const currIn = dCurr >= -1e-12;
			if (currIn) {
				if (!prevIn) {
					const denom = dPrev - dCurr;
					if (Math.abs(denom) > 1e-14) {
						const t = dPrev / denom;
						output.push([
							previous[0] + (current[0] - previous[0]) * t,
							previous[1] + (current[1] - previous[1]) * t,
						]);
					}
				}
				output.push(current);
			} else if (prevIn) {
				const denom = dPrev - dCurr;
				if (Math.abs(denom) > 1e-14) {
					const t = dPrev / denom;
					output.push([
						previous[0] + (current[0] - previous[0]) * t,
						previous[1] + (current[1] - previous[1]) * t,
					]);
				}
			}
		}
	}
	return output.length >= 3 ? output : [];
}

type ChartBox = {
	readonly uMin: number;
	readonly uMax: number;
	readonly vMin: number;
	readonly vMax: number;
};

/** Clearance beyond the clipper's edge tolerance at which a pair cannot overlap. */
const OVERLAP_BOX_SLACK = 1e-9;

function chartBox(points: Iterable<Point2>): ChartBox {
	let uMin = Number.POSITIVE_INFINITY;
	let uMax = Number.NEGATIVE_INFINITY;
	let vMin = Number.POSITIVE_INFINITY;
	let vMax = Number.NEGATIVE_INFINITY;
	for (const [u, v] of points) {
		uMin = Math.min(uMin, u);
		uMax = Math.max(uMax, u);
		vMin = Math.min(vMin, v);
		vMax = Math.max(vMax, v);
	}
	return { uMin, uMax, vMin, vMax };
}

/**
 * Build sparse CSR overlaps using the same clipped intersection stream as the
 * tree, and verify both area margins before any RHS is formed.
 */
export type RestrictionOverlapInput = {
	readonly forest: SupportForest;
	readonly patches: readonly SupportPatchInput[];
	readonly excludedFragmentIds?: readonly string[];
	readonly excludedPatchIds?: readonly string[];
	readonly areaTolerance?: number;
	readonly allowUncoveredPatches?: boolean;
};

export function buildRestrictionOverlap(input: RestrictionOverlapInput): RestrictionOverlapResult {
	return drainSteps(restrictionOverlapSteps(input));
}

/** The same build, paused after every fragment and patch row. */
export function* restrictionOverlapSteps(
	input: RestrictionOverlapInput,
): Generator<void, RestrictionOverlapResult, void> {
	const { forest, patches } = input;
	const frame = forest.context.frame;
	const excludedFragments = new Set(input.excludedFragmentIds ?? []);
	const excludedPatches = new Set(input.excludedPatchIds ?? []);
	const issues: ValidationIssue[] = [];
	const includedFragments = forest.fragments
		.filter((fragment) => fragment.isLeaf && !excludedFragments.has(fragment.fragmentId))
		.sort((a, b) => compareCodeUnits(a.fragmentId, b.fragmentId));
	const includedPatches = patches
		.filter((patch) => !patch.excluded && !excludedPatches.has(patch.patchId))
		.sort((a, b) => compareCodeUnits(a.patchId, b.patchId));
	const patchAreas = new Map<string, number>();
	for (const patch of includedPatches) {
		if (
			!Array.isArray(patch.polygon) ||
			patch.polygon.length < 3 ||
			!patch.polygon.every(isFinitePoint)
		) {
			issues.push({
				path: `$.patches.${patch.patchId}`,
				code: 'invalid-patch-polygon',
				message: 'Patch polygon is malformed.',
			});
			continue;
		}
		const area = polygonArea(patch.polygon) * frame.worldAreaJacobian;
		if (!(area > 0)) {
			issues.push({
				path: `$.patches.${patch.patchId}`,
				code: 'nonpositive-patch-area',
				message: 'Patch polygon has zero area.',
			});
			continue;
		}
		if (
			patch.coveredAreaM2 !== undefined &&
			!(Number.isFinite(patch.coveredAreaM2) && patch.coveredAreaM2 > 0)
		)
			issues.push({
				path: `$.patches.${patch.patchId}`,
				code: 'invalid-covered-area',
				message: 'Patch covered area must be positive.',
			});
		patchAreas.set(patch.patchId, patch.coveredAreaM2 ?? area);
	}
	if (issues.length > 0) {
		return {
			ok: false,
			reason: 'invalid-restriction-input',
			message: 'Restriction input has invalid patches.',
			issues: Object.freeze(issues),
		};
	}
	const entries: RestrictionOverlapEntry[] = [];
	const columnAreaByFragment = new Map<string, number>();
	const rowAreaByPatch = new Map<string, number>();
	const patchUncertaintyM2 = new Map<string, number>();
	for (const patch of includedPatches) {
		rowAreaByPatch.set(patch.patchId, 0);
		patchUncertaintyM2.set(patch.patchId, 0);
	}
	for (const fragment of includedFragments) {
		columnAreaByFragment.set(fragment.fragmentId, 0);
	}
	const clips = includedPatches.map((patch) => ({
		patch,
		box: chartBox(patch.polygon),
		triangles: triangulateSupportPolygon(patch.polygon),
	}));
	yield;
	for (const fragment of includedFragments) {
		yield;
		const box = chartBox(fragment.triangles.flat());
		for (const { patch, box: patchBox, triangles } of clips) {
			if (
				patchBox.uMin > box.uMax + OVERLAP_BOX_SLACK ||
				patchBox.uMax < box.uMin - OVERLAP_BOX_SLACK ||
				patchBox.vMin > box.vMax + OVERLAP_BOX_SLACK ||
				patchBox.vMax < box.vMin - OVERLAP_BOX_SLACK
			)
				continue;
			const polygons = intersectConvexPolygons(fragment.triangles, triangles);
			if (polygons.length === 0) continue;
			const areaChart = polygons.reduce((sum, polygon) => sum + polygonArea(polygon), 0);
			const areaM2 = areaChart * frame.worldAreaJacobian;
			if (!(areaM2 > 0)) continue;
			entries.push(
				freezeContract({
					fragmentId: fragment.fragmentId,
					patchId: patch.patchId,
					areaM2,
					polygons,
				}),
			);
			columnAreaByFragment.set(
				fragment.fragmentId,
				(columnAreaByFragment.get(fragment.fragmentId) ?? 0) + areaM2,
			);
			rowAreaByPatch.set(patch.patchId, (rowAreaByPatch.get(patch.patchId) ?? 0) + areaM2);
			if (fragment.uncertainAreaM2 > 0 && fragment.areaM2 > 0)
				patchUncertaintyM2.set(
					patch.patchId,
					(patchUncertaintyM2.get(patch.patchId) ?? 0) +
						0.5 * fragment.uncertainAreaM2 * Math.min(1, areaM2 / fragment.areaM2),
				);
		}
	}
	const tolerance = input.areaTolerance ?? 1e-9;
	const patchErrors: Record<string, number> = {};
	const fragmentErrors: Record<string, number> = {};
	let marginsOk = true;
	for (const fragment of includedFragments) {
		const total = columnAreaByFragment.get(fragment.fragmentId) ?? 0;
		const expected = fragment.areaM2;
		const tol = tolerance * Math.max(1, expected) + 0.5 * fragment.uncertainAreaM2 + 1e-15;
		const error = Math.abs(total - expected);
		fragmentErrors[fragment.fragmentId] = error;
		if (!(error <= tol)) {
			marginsOk = false;
			issues.push({
				path: `$.margins.fragments.${fragment.fragmentId}`,
				code: 'fragment-margin-violation',
				message: `Q support margin differs by ${error} m² (expected ${expected}, got ${total}).`,
			});
		}
	}
	for (const patch of includedPatches) {
		const total = rowAreaByPatch.get(patch.patchId) ?? 0;
		const expected = patchAreas.get(patch.patchId)!;
		const tol =
			tolerance * Math.max(1, expected) + (patchUncertaintyM2.get(patch.patchId) ?? 0) + 1e-15;
		const error = Math.abs(total - expected);
		patchErrors[patch.patchId] = error;
		const uncoveredAllowed = input.allowUncoveredPatches === true && total <= expected;
		if (!(error <= tol) && !uncoveredAllowed) {
			marginsOk = false;
			issues.push({
				path: `$.margins.patches.${patch.patchId}`,
				code: 'patch-margin-violation',
				message: `D1 patch margin differs by ${error} m² (expected ${expected}, got ${total}).`,
			});
		}
	}
	if (!marginsOk) {
		return {
			ok: false,
			reason: 'restriction-margin-violation',
			message: 'Restriction area margins do not reconcile; refusing to renormalize.',
			issues: Object.freeze(issues),
		};
	}
	yield;
	entries.sort(
		(a, b) =>
			compareCodeUnits(a.patchId, b.patchId) || compareCodeUnits(a.fragmentId, b.fragmentId),
	);
	yield;
	const rowOffsets: number[] = [0];
	const columnIndices: number[] = [];
	const areasM2: number[] = [];
	const fragmentIndex = new Map(
		includedFragments.map((fragment, index) => [fragment.fragmentId, index]),
	);
	const grouped = new Map<string, RestrictionOverlapEntry[]>();
	for (const entry of entries) {
		const list = grouped.get(entry.patchId) ?? [];
		list.push(entry);
		grouped.set(entry.patchId, list);
	}
	for (const patch of includedPatches) {
		const list = grouped.get(patch.patchId) ?? [];
		const sorted = [...list].sort((a, b) => compareCodeUnits(a.fragmentId, b.fragmentId));
		for (const entry of sorted) {
			columnIndices.push(fragmentIndex.get(entry.fragmentId)!);
			areasM2.push(entry.areaM2);
		}
		rowOffsets.push(columnIndices.length);
		yield;
	}
	return freezeContract({
		ok: true,
		entries,
		csr: {
			patchIds: includedPatches.map((patch) => patch.patchId),
			fragmentIds: includedFragments.map((fragment) => fragment.fragmentId),
			rowOffsets,
			columnIndices,
			areasM2,
		},
		margins: { patchErrors, fragmentErrors },
	});
}

/** Triangle midpoint quadrature: exact for constants and linear functions. */
function integrateTriangleMidpoints(tri: Triangle2, fn: (point: Point2) => number): number {
	const area =
		Math.abs(
			(tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) -
				(tri[1][1] - tri[0][1]) * (tri[2][0] - tri[0][0]),
		) / 2;
	if (!(area > 0)) return 0;
	const midpoints: Point2[] = [
		[(tri[0][0] + tri[1][0]) / 2, (tri[0][1] + tri[1][1]) / 2],
		[(tri[1][0] + tri[2][0]) / 2, (tri[1][1] + tri[2][1]) / 2],
		[(tri[2][0] + tri[0][0]) / 2, (tri[2][1] + tri[0][1]) / 2],
	];
	let sum = 0;
	for (const point of midpoints) sum += fn(point);
	return (area * sum) / 3;
}

export type RestrictionRhsResult =
	| {
			readonly ok: true;
			readonly patches: readonly {
				readonly patchId: string;
				readonly coveredAreaM2: number;
				readonly incidentChannel: number;
				readonly exitanceChannel: number;
			}[];
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

/**
 * Product-integration RHS for scalar Lambert transfer. The destination response
 * is evaluated once per destination patch with its frame/span; the incident
 * channel stays separate. Rectances are integrated over exact intersections.
 */
export function integrateRestrictionRhs(input: RestrictionRhsInput): RestrictionRhsResult {
	return drainSteps(restrictionRhsSteps(input));
}

export type RestrictionRhsInput = {
	readonly forest: SupportForest;
	readonly patches: readonly SupportPatchInput[];
	readonly overlap: Extract<RestrictionOverlapResult, { ok: true }>;
	readonly sourceIncident: Readonly<Record<string, number>>;
	readonly response: (patchId: string, pointChart: Point2, fragmentId?: string) => number;
};

/** The same integration, paused after every destination patch. */
export function* restrictionRhsSteps(
	input: RestrictionRhsInput,
): Generator<void, RestrictionRhsResult, void> {
	const { overlap } = input;
	const frame = input.forest.context.frame;
	const issues: ValidationIssue[] = [];
	const sourceIds = new Set(input.overlap.csr.fragmentIds);
	for (const fragmentId of sourceIds) {
		const incident = input.sourceIncident[fragmentId];
		if (incident === undefined || !Number.isFinite(incident)) {
			issues.push({
				path: `$.sourceIncident.${fragmentId}`,
				code: 'missing-incident',
				message: `Missing finite incident channel for ${fragmentId}.`,
			});
		}
	}
	if (issues.length > 0)
		return {
			ok: false,
			reason: 'invalid-rhs-input',
			message: 'RHS input is missing incident values.',
			issues: Object.freeze(issues),
		};
	const byPatch = new Map<string, RestrictionOverlapEntry[]>();
	for (const entry of overlap.entries) {
		const list = byPatch.get(entry.patchId) ?? [];
		list.push(entry);
		byPatch.set(entry.patchId, list);
	}
	const patchById = new Map(input.patches.map((patch) => [patch.patchId, patch]));
	const results: {
		readonly patchId: string;
		readonly coveredAreaM2: number;
		readonly incidentChannel: number;
		readonly exitanceChannel: number;
	}[] = [];
	const jac = frame.worldAreaJacobian;
	yield;
	for (const patchId of overlap.csr.patchIds) {
		yield;
		const patch = patchById.get(patchId);
		if (!patch) {
			return {
				ok: false,
				reason: 'missing-patch',
				message: `Overlap references unknown patch ${patchId}.`,
			};
		}
		const coveredAreaM2 = patch.coveredAreaM2 ?? polygonArea(patch.polygon) * jac;
		if (!(coveredAreaM2 > 0))
			return {
				ok: false,
				reason: 'nonpositive-patch-area',
				message: 'Patch covered area must be positive.',
			};
		const entries = byPatch.get(patchId) ?? [];
		let incidentSum = 0;
		let exitanceSum = 0;
		for (const entry of entries) {
			const incident = input.sourceIncident[entry.fragmentId]!;
			let weightedExitance = 0;
			for (const polygon of entry.polygons) {
				const triangles = convexPolygonToTriangles(polygon);
				for (const tri of triangles) {
					weightedExitance += integrateTriangleMidpoints(tri, (point) =>
						input.response(patchId, point, entry.fragmentId),
					);
				}
			}
			const exitanceIntegral = weightedExitance * jac;
			incidentSum += entry.areaM2 * incident;
			exitanceSum += exitanceIntegral * incident;
		}
		const incidentChannel = incidentSum / coveredAreaM2;
		const exitanceChannel = exitanceSum / coveredAreaM2;
		if (
			!Number.isFinite(incidentChannel) ||
			!Number.isFinite(exitanceChannel) ||
			exitanceChannel < 0 ||
			(incidentChannel < 0 && input.sourceIncident[entries[0]?.fragmentId ?? ''] === undefined)
		) {
			return {
				ok: false,
				reason: 'invalid-rhs-result',
				message: `RHS channel for patch ${patchId} is nonfinite or unphysically negative.`,
			};
		}
		results.push(
			freezeContract({
				patchId,
				coveredAreaM2,
				incidentChannel,
				exitanceChannel,
			}),
		);
	}
	return { ok: true, patches: Object.freeze(results) };
}

/* ------------------------------------------------------------------ */
/* Blind box discovery contrast selector (pure, no reference inputs).  */
/* ------------------------------------------------------------------ */

export type DiscoveryObservation = {
	readonly u: number;
	readonly v: number;
	readonly weight: number;
	readonly rootId: string;
};

export type BoxContrastInput = {
	readonly areaM2: number;
	/** Child area fractions a_j, sum to 1. */
	readonly childFractions: readonly number[];
	readonly rootsA: number;
	readonly rootsB: number;
	readonly childSumsA: readonly number[];
	readonly childSumsB: readonly number[];
	/** Sum over roots of (sum of all scores for that root in this box)^2. */
	readonly rootSquaresA: number;
	readonly rootSquaresB: number;
};

export type BoxContrastEvaluation =
	| {
			readonly status: 'vote';
			readonly vote: true;
			readonly e: number;
			readonly J: number;
			readonly G: number;
			readonly pooled: boolean;
			readonly sliverConcentrated: boolean;
	  }
	| {
			readonly status: 'no-vote' | 'insufficient';
			readonly vote: false;
			readonly reason: string;
			readonly e: number;
			readonly J: number;
			readonly G: number;
			readonly pooled: boolean;
			readonly sliverConcentrated: boolean;
	  };

const CONTRAST_ESS_MIN = 64;
const CONTRAST_J_MIN = 0.085;
const CONTRAST_EJ_MIN = 20;
const SLIVER_MIN_FRACTION = 1 / 64;

/**
 * Pool sliver child quadrants (positive fraction < 1/64) into the nearest
 * positive sibling with fraction >= 1/64 by centroid distance and q-order.
 */
export function poolSliverQuadrants(
	childFractions: readonly number[],
	childSumsA: readonly number[],
	childSumsB: readonly number[],
): {
	readonly fractions: readonly number[];
	readonly sumsA: readonly number[];
	readonly sumsB: readonly number[];
	readonly pooled: boolean;
	readonly sliverConcentrated: boolean;
} {
	const n = childFractions.length;
	const fractions = [...childFractions];
	const sumsA = [...childSumsA];
	const sumsB = [...childSumsB];
	const centroid = (index: number): [number, number] => {
		// 2x2 child order: index = (yIndex * 2 + xIndex) in q0..q3 convention (x is fast).
		const xIndex = index % 2;
		const yIndex = Math.floor(index / 2);
		return [xIndex + 0.5, yIndex + 0.5];
	};
	let pooled = false;
	let sliverConcentrated = false;
	for (let j = 0; j < n; j++) {
		const fraction = fractions[j]!;
		if (!(fraction > 0 && fraction < SLIVER_MIN_FRACTION)) continue;
		let best = -1;
		let bestDistance = Number.POSITIVE_INFINITY;
		for (let k = 0; k < n; k++) {
			if (k === j) continue;
			const candidate = fractions[k]!;
			if (!(candidate >= SLIVER_MIN_FRACTION)) continue;
			const [ux, uy] = centroid(j);
			const [vx, vy] = centroid(k);
			const dist = Math.hypot(ux - vx, uy - vy);
			if (dist < bestDistance - 1e-12 || (Math.abs(dist - bestDistance) <= 1e-12 && k < best)) {
				best = k;
				bestDistance = dist;
			}
		}
		if (best < 0) {
			// No sibling large enough: retain parent score and flag the concentrated sliver.
			sliverConcentrated = true;
			continue;
		}
		pooled = true;
		fractions[best] = fractions[best]! + fraction;
		sumsA[best] = sumsA[best]! + sumsA[j]!;
		sumsB[best] = sumsB[best]! + sumsB[j]!;
		fractions[j] = 0;
		sumsA[j] = 0;
		sumsB[j] = 0;
	}
	return {
		fractions: Object.freeze(fractions),
		sumsA: Object.freeze(sumsA),
		sumsB: Object.freeze(sumsB),
		pooled,
		sliverConcentrated,
	};
}

/**
 * Evaluate one box contrast using the WS6-correct vote rule:
 * e = min_k M_k^2/H_k; J = sum_j (X_Aj/M_A - a_j)(X_Bj/M_B - a_j)/a_j;
 * G = J (M_A/n_A)(M_B/n_B)/A; vote iff e>=64 and J>=0.085 and eJ>=20.
 */
export function evaluateBoxContrast(input: BoxContrastInput): BoxContrastEvaluation {
	const n = input.childFractions.length;
	if (n < 2 || input.childSumsA.length !== n || input.childSumsB.length !== n)
		return {
			status: 'insufficient',
			vote: false,
			reason: 'dimension-mismatch',
			e: 0,
			J: 0,
			G: 0,
			pooled: false,
			sliverConcentrated: false,
		};
	if (!(input.areaM2 > 0) || !Number.isFinite(input.areaM2))
		return {
			status: 'insufficient',
			vote: false,
			reason: 'invalid-area',
			e: 0,
			J: 0,
			G: 0,
			pooled: false,
			sliverConcentrated: false,
		};
	const sumFractions = input.childFractions.reduce((sum, value) => sum + value, 0);
	if (
		!(sumFractions > 0) ||
		!input.childFractions.every((value) => value >= 0 && Number.isFinite(value))
	)
		return {
			status: 'insufficient',
			vote: false,
			reason: 'invalid-child-fractions',
			e: 0,
			J: 0,
			G: 0,
			pooled: false,
			sliverConcentrated: false,
		};
	const normalizedFractions = input.childFractions.map((value) => value / sumFractions);
	const pooledResult = poolSliverQuadrants(normalizedFractions, input.childSumsA, input.childSumsB);
	const fractions = pooledResult.fractions;
	const sumsA = pooledResult.sumsA;
	const sumsB = pooledResult.sumsB;
	const M_A = compensatedSum(sumsA);
	const M_B = compensatedSum(sumsB);
	if (!(M_A > 0) || !(M_B > 0) || !(input.rootSquaresA > 0) || !(input.rootSquaresB > 0))
		return {
			status: 'insufficient',
			vote: false,
			reason: 'zero-denominator',
			e: 0,
			J: 0,
			G: 0,
			pooled: pooledResult.pooled,
			sliverConcentrated: pooledResult.sliverConcentrated,
		};
	const eA = (M_A * M_A) / input.rootSquaresA;
	const eB = (M_B * M_B) / input.rootSquaresB;
	const e = Math.min(eA, eB);
	let J = 0;
	for (let j = 0; j < n; j++) {
		const a = fractions[j]!;
		if (!(a > 0)) continue;
		J += ((sumsA[j]! / M_A - a) * (sumsB[j]! / M_B - a)) / a;
	}
	if (!Number.isFinite(J) || !Number.isFinite(e))
		return {
			status: 'insufficient',
			vote: false,
			reason: 'nonfinite-contrast',
			e: 0,
			J: 0,
			G: 0,
			pooled: pooledResult.pooled,
			sliverConcentrated: pooledResult.sliverConcentrated,
		};
	const G = (J * (M_A / input.rootsA) * (M_B / input.rootsB)) / input.areaM2;
	if (!(input.rootsA > 0) || !(input.rootsB > 0))
		return {
			status: 'insufficient',
			vote: false,
			reason: 'zero-roots',
			e,
			J,
			G: 0,
			pooled: pooledResult.pooled,
			sliverConcentrated: pooledResult.sliverConcentrated,
		};
	const vote = e >= CONTRAST_ESS_MIN && J >= CONTRAST_J_MIN && e * J >= CONTRAST_EJ_MIN;
	return {
		status: vote ? 'vote' : pooledResult.sliverConcentrated ? 'insufficient' : 'no-vote',
		vote,
		...(vote ? {} : { reason: vote ? '' : 'threshold-not-met' }),
		e,
		J,
		G,
		pooled: pooledResult.pooled,
		sliverConcentrated: pooledResult.sliverConcentrated,
	} as BoxContrastEvaluation;
}

export type DiscoveryBox = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly areaM2: number;
};

export type DiscoveryVote = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly areaM2: number;
	readonly e: number;
	readonly J: number;
	readonly G: number;
	readonly priority: number;
};

function quantizedPointKey(point: Point2): string {
	return `${point[0].toPrecision(15)},${point[1].toPrecision(15)}`;
}

/**
 * Blind box discovery selector over independent A/B observation streams.
 * The selector uses only weighted points and unknown-probe boxes; no reference,
 * centre, width or source argument enters it.
 */
export function selectDiscoveryVotes(input: DiscoveryVoteInput): readonly DiscoveryVote[] {
	return drainSteps(discoveryVoteSteps(input));
}

export type DiscoveryVoteInput = {
	readonly sideM: number;
	readonly baseResolution: number;
	readonly probeLevels: readonly number[];
	readonly streamsA: readonly DiscoveryObservation[];
	readonly streamsB: readonly DiscoveryObservation[];
	readonly rootsA: number;
	readonly rootsB: number;
	readonly childFractions?: (box: DiscoveryBox) => readonly number[];
};

/** The same selection, paused inside every observation and box scan. */
export function* discoveryVoteSteps(
	input: DiscoveryVoteInput,
): Generator<void, readonly DiscoveryVote[], void> {
	const { sideM, baseResolution } = input;
	const votes: DiscoveryVote[] = [];
	const levels = [...new Set(input.probeLevels)].sort((a, b) => a - b);
	for (const n of levels) {
		if (!Number.isInteger(n) || n < baseResolution || sideM <= 0) continue;
		// Map box -> child quadrant index (2x2 in q0..q3 order: u + 2v).
		type BoxEntry = {
			box: DiscoveryBox;
			childSums: number[];
			rootTotals: Map<string, number>;
		};
		const perStream: Map<string, BoxEntry>[] = [];
		for (const stream of [input.streamsA, input.streamsB]) {
			const boxes = new Map<string, BoxEntry>();
			const pitch = sideM / n;
			let scanned = 0;
			for (const observation of stream) {
				if (++scanned % 512 === 0) yield;
				const { u, v, weight, rootId } = observation;
				if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(weight)) continue;
				if (!(weight > 0)) continue;
				if (u < 0 || u >= sideM || v < 0 || v >= sideM) continue;
				const i = Math.floor((u * n) / sideM);
				const j = Math.floor((v * n) / sideM);
				if (i < 0 || i >= n || j < 0 || j >= n) continue;
				const key = `${i},${j}`;
				let entry = boxes.get(key);
				if (!entry) {
					entry = {
						box: { level: n, i, j, areaM2: pitch * pitch },
						childSums: new Array<number>(4).fill(0),
						rootTotals: new Map(),
					};
					boxes.set(key, entry);
				}
				const localU = (u - i * pitch) / pitch;
				const localV = (v - j * pitch) / pitch;
				const qx = Math.min(1, Math.max(0, Math.floor(localU * 2)));
				const qy = Math.min(1, Math.max(0, Math.floor(localV * 2)));
				const digit = qx + 2 * qy;
				entry.childSums[digit] = entry.childSums[digit]! + weight;
				entry.rootTotals.set(rootId, (entry.rootTotals.get(rootId) ?? 0) + weight);
			}
			perStream.push(boxes);
		}
		const allKeys = new Set<string>([...perStream[0]!.keys(), ...perStream[1]!.keys()]);
		let boxed = 0;
		for (const key of [...allKeys].sort(compareCodeUnits)) {
			if (++boxed % 32 === 0) yield;
			const a = perStream[0]!.get(key);
			const b = perStream[1]!.get(key);
			if (!a || !b) continue;
			const rootSquaresA = [...a.rootTotals.values()].reduce(
				(sum, value) => sum + value * value,
				0,
			);
			const rootSquaresB = [...b.rootTotals.values()].reduce(
				(sum, value) => sum + value * value,
				0,
			);
			const fractions = input.childFractions
				? input.childFractions(a.box)
				: [0.25, 0.25, 0.25, 0.25];
			const evaluation = evaluateBoxContrast({
				areaM2: a.box.areaM2,
				childFractions: fractions,
				rootsA: input.rootsA,
				rootsB: input.rootsB,
				childSumsA: a.childSums,
				childSumsB: b.childSums,
				rootSquaresA,
				rootSquaresB,
			});
			if (!evaluation.vote) continue;
			votes.push(
				freezeContract({
					level: a.box.level,
					i: a.box.i,
					j: a.box.j,
					areaM2: a.box.areaM2,
					e: evaluation.e,
					J: evaluation.J,
					G: evaluation.G,
					priority: Math.max(0, evaluation.G),
				}),
			);
		}
	}
	return Object.freeze(votes);
}

export type RefinementRequestBox = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly priority: number;
};

/**
 * Convert strong votes into clipped split requests: each strong box requests
 * splits on its 4x4 subtiles and a two-subtile halo per side (indices -2..5),
 * with each request propagated to ancestors by maximum priority.
 */
export function buildRefinementRequestSet(
	votes: readonly DiscoveryVote[],
	options: {
		readonly baseResolution: number;
		readonly maxLevel: number;
		readonly reachableBoxes?: readonly {
			readonly level: number;
			readonly i: number;
			readonly j: number;
		}[];
	},
): readonly RefinementRequestBox[] {
	const reachable = options.reachableBoxes
		? new Set(options.reachableBoxes.map((box) => `${box.level}:${box.i}:${box.j}`))
		: null;
	const requests = new Map<string, RefinementRequestBox>();
	const propagate = (level: number, i: number, j: number, priority: number): void => {
		if (level < options.baseResolution) return;
		if (level > options.maxLevel) return;
		const key = `${level}:${i}:${j}`;
		const existing = requests.get(key);
		if (existing && existing.priority >= priority) return;
		requests.set(key, { level, i, j, priority });
		if (level === options.baseResolution) return;
		// Map this child box to its parent (halving indices) preserving maximum priority.
		propagate(level / 2, Math.floor(i / 2), Math.floor(j / 2), priority);
	};
	for (const vote of votes) {
		const n = vote.level;
		const childPitch = 4 * n; // 4x4 subtiles per strong box.
		const benefit =
			Number.isFinite(vote.priority) && vote.priority >= 0 ? vote.priority : Math.max(0, vote.G);
		if (n * 4 > options.maxLevel) continue;
		// Strong box itself requests its subtiles.
		for (let j = -2; j < 6; j++) {
			for (let i = -2; i < 6; i++) {
				const targetI = 4 * vote.i + i;
				const targetJ = 4 * vote.j + j;
				if (i < 0 || i >= 4 || j < 0 || j >= 4) {
					// Halo indices -2..-1 and 4..5: requested subtiles extend outside strong box.
				}
				if (targetI < 0 || targetI >= childPitch || targetJ < 0 || targetJ >= childPitch) continue;
				const childKey = `${childPitch}:${targetI}:${targetJ}`;
				if (reachable && !reachable.has(childKey)) continue;
				// Per-subtile and ancestor requests carry the same benefit/64 priority.
				propagate(childPitch, targetI, targetJ, benefit / 64);
				// Also propagate the strong box itself so its children can be split.
				propagate(n, vote.i, vote.j, benefit / 64);
			}
		}
	}
	return Object.freeze(
		[...requests.values()]
			.map((request) => freezeContract(request))
			.sort((a, b) => b.priority - a.priority || a.level - b.level || a.j - b.j || a.i - b.i),
	);
}

/** Map intrinsic barycentrics back to chart coordinates for folded projections. */
export function mapIntrinsicBarycentricToChart(
	intrinsic: NonNullable<SupportFaceInput['intrinsicFrame']>,
	barycentric: readonly [number, number, number],
):
	| {
			readonly ok: true;
			readonly pointChart: Point2;
			readonly activeRange: number;
			readonly group: number;
			readonly triangleIndex: number;
	  }
	| SupportForestRefusal {
	if (
		!Array.isArray(barycentric) ||
		barycentric.length !== 3 ||
		!barycentric.every((value) => Number.isFinite(value) && value >= 0) ||
		Math.abs(barycentric[0] + barycentric[1] + barycentric[2] - 1) > 1e-9
	)
		return {
			ok: false,
			reason: 'invalid-barycentric',
			message: 'Barycentrics must be finite, nonnegative and sum to one.',
		};
	const [a, b, c] = intrinsic.triangle;
	const pointChart: Point2 = [
		barycentric[0] * a[0] + barycentric[1] * b[0] + barycentric[2] * c[0],
		barycentric[0] * a[1] + barycentric[1] * b[1] + barycentric[2] * c[1],
	];
	if (!Number.isFinite(pointChart[0]) || !Number.isFinite(pointChart[1]))
		return {
			ok: false,
			reason: 'nonfinite-intrinsic-point',
			message: 'Intrinsic mapping produced a nonfinite chart point.',
		};
	return {
		ok: true,
		pointChart,
		activeRange: intrinsic.activeRange,
		group: intrinsic.group,
		triangleIndex: intrinsic.triangleIndex,
	};
}

/* ------------------------------------------------------------------ */
/* Index-facing helpers (registration lives in support-index.ts).      */
/* ------------------------------------------------------------------ */

export type ValidationLike = { readonly ok: boolean; readonly issues: readonly ValidationIssue[] };
