/**
 * G4 Stage 6b · WS6-correct immutable support index.
 *
 * One domain leaf exists per terminal support fragment with
 * `measureLeafId = cellId`. The index is registered behind an opaque handle,
 * binds the whole partition generation, validates disjoint positive-area
 * coverage and original triangle ownership, and resolves a real V1 hit in
 * O(tree depth) tile descent (never an all-leaf scan). Outer-boundary ties use
 * lower-inclusive half-open edges via `resolveHalfOpenScoreTie`; coincident
 * shared-edge ties break by canonical piece identity.
 */
import {
	polygonArea,
	polygonContainsPointHalfOpen,
	type ChartRect2,
	type Point2,
	type Polygon2,
	type Triangle2,
} from './chart-geometry';
import { encodeCanonicalTuple, freezeContract, type ValidationIssue } from './contract';
import { drainSteps } from '../optics/cooperative';
import {
	WS6_SUPPORT_FOREST_VERSION,
	mapIntrinsicBarycentricToChart,
	type SupportFaceInput,
	type SupportForest,
	type SupportFragment,
	type SupportPieceRef,
	tileRectFor,
} from './receiver-support-forest';
import {
	resolveHalfOpenScoreTie,
	type SurfaceAddress,
	type SurfaceSide,
	type ScoreTieInterval,
} from './surface-address';

export const WS6_SUPPORT_INDEX_VERSION = 'g4-ws6-support-index/v1' as const;

export type SupportIndexLeaf = {
	readonly measureLeafId: string;
	readonly cellId: string;
	readonly fragmentId: string;
	readonly partitionGeneration: string;
	readonly domainKey: string;
	readonly occurrencePath: string;
	readonly meshRevision: string;
	readonly side: SurfaceSide;
	readonly component: string;
	readonly chartId: string;
	readonly barrierGroup: string;
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly rootI: number;
	readonly rootJ: number;
	readonly childPath: readonly number[];
	readonly rect: ChartRect2;
	readonly triangles: readonly Triangle2[];
	readonly areaM2: number;
	readonly uncertainAreaM2: number;
	readonly centroidChart: Point2;
	readonly pieces: readonly SupportPieceRef[];
	readonly intrinsicFrame?: SupportFaceInput['intrinsicFrame'];
};

export type SupportIndexRefusal = {
	readonly ok: false;
	readonly reason: string;
	readonly message: string;
	readonly issues?: readonly ValidationIssue[];
};

/** The one surface chart an index covers; every leaf shares it. */
export type SupportIndexContext = {
	readonly domainKey: string;
	readonly occurrencePath: string;
	readonly meshRevision: string;
	readonly side: SurfaceSide;
	readonly component: string;
	readonly chartId: string;
};

export type SupportIndex = {
	readonly contract: typeof WS6_SUPPORT_INDEX_VERSION;
	readonly context: SupportIndexContext;
	readonly partitionGeneration: string;
	readonly leafCount: number;
	listLeaves(): readonly SupportIndexLeaf[];
	getLeaf(measureLeafId: string): SupportIndexLeaf | null;
	resolvePoint(query: SupportIndexQuery): SupportIndexResolution;
	resolveSurfaceAddress(
		address: unknown,
		options?: { readonly expectedPartitionGeneration?: string },
	): SupportIndexResolution;
};

export type SupportIndexQuery = {
	readonly pointChart: Point2;
	readonly expectedPartitionGeneration?: string;
	readonly domainKey?: string;
	readonly occurrencePath?: string;
	readonly meshRevision?: string;
	readonly side?: SurfaceSide;
	readonly component?: string;
	readonly pieceId?: string;
	readonly triangleIndex?: number;
	readonly activeRange?: number;
	readonly group?: number;
};

export type SupportIndexResolution =
	| {
			readonly ok: true;
			readonly leaf: SupportIndexLeaf;
			readonly measureLeafId: string;
			readonly cellId: string;
			readonly coverage: 'interior' | 'half-open-edge' | 'outer-boundary';
			readonly ownerTie: boolean;
	  }
	| {
			readonly ok: false;
			readonly reason:
				| 'invalid-query'
				| 'stale-partition-generation'
				| 'context-mismatch'
				| 'outside-domain-support'
				| 'owner-mismatch'
				| 'invalid-surface-address';
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

export type SupportIndexBuildResult =
	| { readonly ok: true; readonly index: SupportIndex }
	| SupportIndexRefusal;

type TileNode = {
	readonly level: number;
	readonly i: number;
	readonly j: number;
	readonly rect: ChartRect2;
	readonly internal: boolean;
	readonly leafIds: readonly string[];
};

type BoundaryEdge = {
	readonly leafId: string;
	readonly a: Point2;
	readonly b: Point2;
	readonly pieceKey: string;
};

/** One tile of the lookup tree: the leaves it holds and the children to search below it. */
type SearchTile = {
	readonly rect: ChartRect2;
	readonly leaves: readonly SupportIndexLeaf[];
	/** `containmentBox` of each leaf, four numbers apiece. */
	readonly boxes: Float64Array;
	readonly children: SearchTile[];
};

type IndexRuntime = {
	/** Only the identity of the source forest; its fragments are not kept. */
	readonly forest: Pick<SupportForest, 'context' | 'partitionGeneration'>;
	readonly leaves: readonly SupportIndexLeaf[];
	readonly leafById: ReadonlyMap<string, SupportIndexLeaf>;
	/** Base tiles by `nodeKey(0, i, j)`. */
	readonly roots: ReadonlyMap<string, SearchTile>;
	readonly boundaryEdges: readonly BoundaryEdge[];
	readonly outerBoundaryByLeaf: ReadonlyMap<string, readonly BoundaryEdge[]>;
};

const REGISTERED_INDEXES = new WeakMap<SupportIndex, IndexRuntime | null>();
const BOUND_INDEX_PARTITIONS = new WeakMap<SupportIndex, Set<string>>();
const EDGE_TOL = 1e-9;

function nodeKey(level: number, i: number, j: number): string {
	return `${level}:${i}:${j}`;
}

export function isRegisteredSupportIndex(value: unknown): value is SupportIndex {
	return (
		typeof value === 'object' && value !== null && REGISTERED_INDEXES.has(value as SupportIndex)
	);
}

function triangulatedArea(triangles: readonly Triangle2[]): number {
	let sum = 0;
	for (const tri of triangles) {
		const area =
			Math.abs(
				(tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) -
					(tri[1][1] - tri[0][1]) * (tri[2][0] - tri[0][0]),
			) / 2;
		if (Number.isFinite(area) && area > 0) sum += area;
	}
	return sum;
}

function orient(a: Point2, b: Point2, c: Point2): number {
	return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function convexClipPolygon(subject: Polygon2, clip: Polygon2): Point2[] {
	let output: Point2[] = subject.filter(
		(point) => Number.isFinite(point[0]) && Number.isFinite(point[1]),
	);
	if (output.length < 3) return [];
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

type Box2 = readonly [uMin: number, uMax: number, vMin: number, vMax: number];

function boxOf([a, b, c]: Triangle2): Box2 {
	return [
		Math.min(a[0], b[0], c[0]),
		Math.max(a[0], b[0], c[0]),
		Math.min(a[1], b[1], c[1]),
		Math.max(a[1], b[1], c[1]),
	];
}

function unionBox(boxes: readonly Box2[]): Box2 {
	let [uMin, uMax, vMin, vMax]: Box2 = [Infinity, -Infinity, Infinity, -Infinity];
	for (const box of boxes) {
		uMin = Math.min(uMin, box[0]);
		uMax = Math.max(uMax, box[1]);
		vMin = Math.min(vMin, box[2]);
		vMax = Math.max(vMax, box[3]);
	}
	return [uMin, uMax, vMin, vMax];
}

/** Whether two boxes share positive area; triangles in boxes that only touch cannot overlap. */
function boxesMeet(a: Box2, b: Box2): boolean {
	return a[0] < b[1] && b[0] < a[1] && a[2] < b[3] && b[2] < a[3];
}

function triangleIntersectionArea(a: Triangle2, b: Triangle2): number {
	const clipped = convexClipPolygon(a, b);
	if (clipped.length < 3) return 0;
	// The clipper's absolute edge tolerance puts every point inside a hair-thin
	// triangle, so bound the result by what an intersection can be.
	return Math.min(polygonArea(clipped), polygonArea(a), polygonArea(b));
}

function boundaryEdgesOfFragment(
	fragment: SupportFragment,
): { readonly a: Point2; readonly b: Point2; readonly pieceKey: string }[] {
	const counts = new Map<string, { count: number; a: Point2; b: Point2 }>();
	const keyOf = (point: Point2): string =>
		`${point[0].toPrecision(15)},${point[1].toPrecision(15)}`;
	for (const tri of fragment.triangles) {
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
	const piece = fragment.pieces[0];
	const pieceKey = piece
		? encodeCanonicalTuple([piece.pieceId, piece.pieceIndex, piece.triangleIndex])
		: fragment.fragmentId;
	const edges: { a: Point2; b: Point2; pieceKey: string }[] = [];
	for (const entry of counts.values()) {
		if (entry.count !== 1) continue;
		if (Math.hypot(entry.a[0] - entry.b[0], entry.a[1] - entry.b[1]) <= EDGE_TOL) continue;
		const ordered =
			entry.a[0] < entry.b[0] || (entry.a[0] === entry.b[0] && entry.a[1] <= entry.b[1])
				? [entry.a, entry.b]
				: [entry.b, entry.a];
		edges.push({ a: ordered[0]!, b: ordered[1]!, pieceKey });
	}
	return edges;
}

type IndexSourceValidation = {
	readonly issues: readonly ValidationIssue[];
	readonly leaves: readonly SupportIndexLeaf[];
	readonly nodes: Map<string, TileNode>;
	readonly boundaryEdges: readonly BoundaryEdge[];
	readonly outerBoundaryByLeaf: Map<string, readonly BoundaryEdge[]>;
};

function* validateIndexSourceSteps(
	forest: SupportForest,
): Generator<void, IndexSourceValidation, void> {
	const issues: ValidationIssue[] = [];
	const context = forest.context;
	const leaves: SupportIndexLeaf[] = [];
	const leafFragments = forest.fragments.filter((fragment) => fragment.isLeaf);
	// Validate fragment positivity and triangles.
	const fragmentById = new Map(forest.fragments.map((fragment) => [fragment.fragmentId, fragment]));
	for (const fragment of forest.fragments) {
		if (!(fragment.areaM2 > 0) || !Number.isFinite(fragment.areaM2))
			issues.push({
				path: `$.fragments.${fragment.fragmentId}.areaM2`,
				code: 'nonpositive-fragment-area',
				message: `Fragment ${fragment.fragmentId} has nonpositive area.`,
			});
		const triArea = triangulatedArea(fragment.triangles);
		if (
			Math.abs(triArea * context.frame.worldAreaJacobian - fragment.areaM2) >
			1e-9 * Math.max(1, fragment.areaM2)
		)
			issues.push({
				path: `$.fragments.${fragment.fragmentId}`,
				code: 'fragment-area-mismatch',
				message: `Fragment ${fragment.fragmentId} triangles do not sum to its area.`,
			});
		for (const tri of fragment.triangles) {
			for (const point of tri) {
				const [u, v] = point;
				if (
					u < fragment.rect.uMin - 1e-8 ||
					u > fragment.rect.uMax + 1e-8 ||
					v < fragment.rect.vMin - 1e-8 ||
					v > fragment.rect.vMax + 1e-8
				)
					issues.push({
						path: `$.fragments.${fragment.fragmentId}.triangles`,
						code: 'fragment-outside-tile',
						message: `Fragment ${fragment.fragmentId} geometry leaves its tile rect.`,
					});
			}
		}
		if (fragment.isLeaf) {
			if (!(fragment.areaM2 > 0) || !(fragment.triangles.length > 0))
				issues.push({
					path: `$.fragments.${fragment.fragmentId}`,
					code: 'empty-leaf-fragment',
					message: 'Every supported leaf must have positive area.',
				});
			const tileRect = tileRectFor(context, {
				level: fragment.level,
				i: fragment.i,
				j: fragment.j,
			});
			if (!tileRect.ok) {
				issues.push({
					path: `$.fragments.${fragment.fragmentId}`,
					code: 'invalid-tile-address',
					message: tileRect.message,
				});
			} else if (
				fragment.rect.uMin !== tileRect.rect.uMin ||
				fragment.rect.uMax !== tileRect.rect.uMax ||
				fragment.rect.vMin !== tileRect.rect.vMin ||
				fragment.rect.vMax !== tileRect.rect.vMax
			)
				issues.push({
					path: `$.fragments.${fragment.fragmentId}.rect`,
					code: 'fragment-rect-mismatch',
					message: 'Leaf fragment rect disagrees with its tile address.',
				});
			const leaf: SupportIndexLeaf = {
				measureLeafId: fragment.fragmentId,
				cellId: fragment.fragmentId,
				fragmentId: fragment.fragmentId,
				partitionGeneration: fragment.partitionGeneration,
				domainKey: context.domainKey,
				occurrencePath: context.occurrencePath,
				meshRevision: context.meshRevision,
				side: context.side,
				component: context.component,
				chartId: context.chartId,
				barrierGroup: fragment.barrierGroup,
				level: fragment.level,
				i: fragment.i,
				j: fragment.j,
				rootI: fragment.rootI,
				rootJ: fragment.rootJ,
				childPath: fragment.childPath,
				rect: fragment.rect,
				triangles: fragment.triangles,
				areaM2: fragment.areaM2,
				uncertainAreaM2: fragment.uncertainAreaM2,
				centroidChart: fragment.centroidChart,
				pieces: fragment.pieces,
				...(fragment.intrinsicFrame ? { intrinsicFrame: fragment.intrinsicFrame } : {}),
			};
			// A forest fragment is frozen throughout, so its geometry is shared.
			leaves.push(Object.isFrozen(fragment) ? Object.freeze(leaf) : freezeContract(leaf));
		}
		yield;
	}
	// Disjoint positive-area polygons inside a tile (interior overlap forbidden).
	const leavesByTile = new Map<string, SupportFragment[]>();
	for (const fragment of leafFragments) {
		const key = `${fragment.level}:${fragment.i}:${fragment.j}`;
		const list = leavesByTile.get(key) ?? [];
		list.push(fragment);
		leavesByTile.set(key, list);
	}
	for (const [key, fragments] of leavesByTile) {
		if (fragments.length < 2) continue;
		const boxes = fragments.map((fragment) => fragment.triangles.map(boxOf));
		const extents = boxes.map(unionBox);
		yield;
		for (let a = 0; a < fragments.length; a++) {
			for (let b = a + 1; b < fragments.length; b++) {
				if (!boxesMeet(extents[a]!, extents[b]!)) continue;
				const fa = fragments[a]!;
				const fb = fragments[b]!;
				let overlap = 0;
				for (let i = 0; i < fa.triangles.length; i++) {
					if (!boxesMeet(boxes[a]![i]!, extents[b]!)) continue;
					for (let j = 0; j < fb.triangles.length; j++)
						if (boxesMeet(boxes[a]![i]!, boxes[b]![j]!))
							overlap += triangleIntersectionArea(fa.triangles[i]!, fb.triangles[j]!);
				}
				overlap *= context.frame.worldAreaJacobian;
				const tol =
					1e-9 * Math.max(1, fa.areaM2 + fb.areaM2) +
					0.5 * (fa.uncertainAreaM2 + fb.uncertainAreaM2);
				if (overlap > tol)
					issues.push({
						path: `$.tiles.${key}`,
						code: 'overlapping-tile-fragments',
						message: `Leaf fragments ${fa.fragmentId} and ${fb.fragmentId} overlap by ${overlap} m².`,
					});
			}
			yield;
		}
	}
	// Every internal fragment's child-leaf descendant area reconciles with its own area.
	for (const fragment of forest.fragments) {
		if (fragment.isLeaf) continue;
		const leafDescendants: SupportFragment[] = [];
		const collect = (id: string): void => {
			const child = fragmentById.get(id);
			if (!child) return;
			if (child.isLeaf) leafDescendants.push(child);
			else for (const childId of child.childIds) collect(childId);
		};
		for (const childId of fragment.childIds) collect(childId);
		const sumArea = leafDescendants.reduce((sum, leaf) => sum + leaf.areaM2, 0);
		const tol =
			0.5 * fragment.uncertainAreaM2 +
			leafDescendants.reduce((sum, leaf) => sum + 0.5 * leaf.uncertainAreaM2, 0) +
			64 * Number.EPSILON * Math.max(1, fragment.areaM2, sumArea) +
			1e-12;
		if (Math.abs(sumArea - fragment.areaM2) > tol)
			issues.push({
				path: `$.fragments.${fragment.fragmentId}`,
				code: 'tile-partition-area-mismatch',
				message: `Leaf descendants of ${fragment.fragmentId} do not partition its area (${sumArea} vs ${fragment.areaM2}).`,
			});
	}
	// Original triangle ownership: base piece area equals sum of leaf areas with that piece.
	const rootFragments = forest.fragments.filter((fragment) => fragment.parentFragmentId === null);
	const rootAreaByPiece = new Map<string, number>();
	const leafAreaByPiece = new Map<string, number>();
	const pieceKeyOf = (piece: SupportPieceRef): string =>
		encodeCanonicalTuple([piece.pieceId, piece.pieceIndex, piece.triangleIndex]);
	for (const root of rootFragments) {
		const uniqueKeys = new Set(root.pieces.map(pieceKeyOf));
		if (uniqueKeys.size === 0)
			issues.push({
				path: `$.fragments.${root.fragmentId}.pieces`,
				code: 'missing-piece-ownership',
				message: 'Root fragment has no original triangle ownership.',
			});
		const share = root.areaM2 / Math.max(1, uniqueKeys.size);
		for (const key of uniqueKeys) rootAreaByPiece.set(key, (rootAreaByPiece.get(key) ?? 0) + share);
		yield;
	}
	for (const leaf of leafFragments) {
		if (leaf.pieces.length === 0)
			issues.push({
				path: `$.fragments.${leaf.fragmentId}.pieces`,
				code: 'missing-piece-ownership',
				message: 'Leaf fragment has no original triangle ownership.',
			});
		const uniqueKeys = new Set(leaf.pieces.map(pieceKeyOf));
		const share = leaf.areaM2 / Math.max(1, uniqueKeys.size);
		for (const key of uniqueKeys) leafAreaByPiece.set(key, (leafAreaByPiece.get(key) ?? 0) + share);
		yield;
	}
	const allPieceKeys = new Set([...rootAreaByPiece.keys(), ...leafAreaByPiece.keys()]);
	for (const key of allPieceKeys) {
		const rootArea = rootAreaByPiece.get(key) ?? 0;
		const leafArea = leafAreaByPiece.get(key) ?? 0;
		if (Math.abs(rootArea - leafArea) > 1e-8 * Math.max(1, rootArea, leafArea))
			issues.push({
				path: `$.pieces.${key}`,
				code: 'piece-area-mismatch',
				message: `Original piece area is not preserved by terminal leaves (${rootArea} vs ${leafArea}).`,
			});
	}
	// Tile node map: every fragment tile plus its ancestors.
	const nodeMap = new Map<
		string,
		{ level: number; i: number; j: number; internal: boolean; leafIds: Set<string> }
	>();
	const ensureNode = (level: number, i: number, j: number) => {
		const key = nodeKey(level, i, j);
		let node = nodeMap.get(key);
		if (!node) {
			node = { level, i, j, internal: false, leafIds: new Set() };
			nodeMap.set(key, node);
		}
		return node;
	};
	for (const fragment of forest.fragments) {
		const node = ensureNode(fragment.level, fragment.i, fragment.j);
		if (!fragment.isLeaf) node.internal = true;
		else node.leafIds.add(fragment.fragmentId);
		let level = fragment.level;
		let i = fragment.i;
		let j = fragment.j;
		while (level > 0) {
			const parentNode = ensureNode(level - 1, Math.floor(i / 2), Math.floor(j / 2));
			parentNode.internal = true;
			level -= 1;
			i = Math.floor(i / 2);
			j = Math.floor(j / 2);
		}
		yield;
	}
	const nodes = new Map<string, TileNode>();
	for (const [key, node] of nodeMap) {
		const rect = tileRectFor(context, { level: node.level, i: node.i, j: node.j });
		const rectValue: ChartRect2 = rect.ok ? rect.rect : { uMin: 0, uMax: 0, vMin: 0, vMax: 0 };
		if (!rect.ok)
			issues.push({
				path: `$.tiles.${key}`,
				code: 'invalid-tile-address',
				message: rect.message,
			});
		nodes.set(key, {
			level: node.level,
			i: node.i,
			j: node.j,
			rect: rectValue,
			internal: node.internal,
			leafIds: Object.freeze([...node.leafIds].sort()),
		});
		yield;
	}
	// Outer boundary edges: expose leaf boundary edges; outer ownership is
	// decided lazily from boundary edges with half-open intervals.
	const boundaryEdges: BoundaryEdge[] = [];
	const outerBoundaryByLeaf = new Map<string, BoundaryEdge[]>();
	for (const leaf of leafFragments) {
		const edges = boundaryEdgesOfFragment(leaf);
		for (const edge of edges) {
			const boundary: BoundaryEdge = {
				leafId: leaf.fragmentId,
				a: edge.a,
				b: edge.b,
				pieceKey: edge.pieceKey,
			};
			boundaryEdges.push(boundary);
			const list = outerBoundaryByLeaf.get(leaf.fragmentId) ?? [];
			list.push(boundary);
			outerBoundaryByLeaf.set(leaf.fragmentId, list);
		}
		yield;
	}
	return { issues, leaves, nodes, boundaryEdges, outerBoundaryByLeaf };
}

/**
 * Build and register an immutable support index. Existing rectangle-only
 * domain validation is untouched; this adaptive branch certifies disjoint
 * positive-area coverage, exact tile partition and original triangle ownership.
 */
export function createSupportIndex(forest: SupportForest): SupportIndexBuildResult {
	return drainSteps(createSupportIndexSteps(forest));
}

/** `createSupportIndex` with a pause point after every fragment and tile. */
export function* createSupportIndexSteps(
	forest: SupportForest,
): Generator<void, SupportIndexBuildResult, void> {
	if (!forest || forest.contract !== WS6_SUPPORT_FOREST_VERSION)
		return {
			ok: false,
			reason: 'invalid-forest',
			message: 'Support index requires a WS6 support forest.',
		};
	if (forest.fragments.length === 0)
		return { ok: false, reason: 'empty-forest', message: 'Support forest has no fragments.' };
	const validation = yield* validateIndexSourceSteps(forest);
	if (validation.issues.length > 0)
		return {
			ok: false,
			reason: 'support-index-validation-failed',
			message: validation.issues[0]!.message,
			issues: Object.freeze(validation.issues),
		};
	const leaves = Object.freeze(validation.leaves);
	const leafById = new Map(leaves.map((leaf) => [leaf.measureLeafId, leaf]));
	const sortedBoundary = Object.freeze(
		[...validation.boundaryEdges].sort((a, b) =>
			a.pieceKey !== b.pieceKey
				? a.pieceKey < b.pieceKey
					? -1
					: 1
				: a.leafId < b.leafId
					? -1
					: a.leafId > b.leafId
						? 1
						: 0,
		),
	);
	const tiles = new Map<string, SearchTile>();
	for (const [key, node] of validation.nodes) {
		const held = node.leafIds.map((id) => leafById.get(id)!);
		tiles.set(key, {
			rect: node.rect,
			leaves: held,
			boxes: Float64Array.from(held.flatMap(containmentBox)),
			children: [],
		});
		yield;
	}
	const roots = new Map<string, SearchTile>();
	let linked = 0;
	for (const [key, node] of validation.nodes) {
		if (++linked % 256 === 0) yield;
		const tile = tiles.get(key)!;
		if (node.level === 0) roots.set(key, tile);
		if (!node.internal || node.level >= forest.maxDepth) continue;
		for (const digit of [0, 1, 2, 3]) {
			const child = tiles.get(
				nodeKey(node.level + 1, 2 * node.i + (digit & 1), 2 * node.j + ((digit >> 1) & 1)),
			);
			if (child) tile.children.push(child);
		}
	}
	const runtime: IndexRuntime = {
		forest: { context: forest.context, partitionGeneration: forest.partitionGeneration },
		leaves,
		leafById,
		roots,
		boundaryEdges: sortedBoundary,
		outerBoundaryByLeaf: validation.outerBoundaryByLeaf,
	};
	const handle: SupportIndex = Object.freeze({
		contract: WS6_SUPPORT_INDEX_VERSION,
		context: forest.context,
		partitionGeneration: forest.partitionGeneration,
		leafCount: leaves.length,
		listLeaves: () => leaves,
		getLeaf: (measureLeafId: string) => leafById.get(measureLeafId) ?? null,
		resolvePoint: (query: SupportIndexQuery) => resolvePoint(runtime, query),
		resolveSurfaceAddress: (address: unknown, options) => {
			if (!address || typeof address !== 'object')
				return {
					ok: false,
					reason: 'invalid-surface-address',
					message: 'Surface address must be an object.',
				};
			const addr = address as Partial<SurfaceAddress>;
			if (
				!addr.chart ||
				(addr.chart.kind !== 's1-chart' && addr.chart.kind !== 'triangle-barycentric')
			)
				return {
					ok: false,
					reason: 'invalid-surface-address',
					message: 'Support index requires an s1-chart or triangle-barycentric surface address.',
				};
			let pointChart: Point2;
			const barycentricAddress = addr.chart.kind === 'triangle-barycentric';
			if (addr.chart.kind === 's1-chart') {
				pointChart = [addr.chart.u, addr.chart.v];
			} else {
				const barycentric = addr.chart.barycentric;
				if (
					!Array.isArray(barycentric) ||
					barycentric.length !== 3 ||
					!barycentric.every((value) => Number.isFinite(value) && value >= 0) ||
					Math.abs(barycentric[0] + barycentric[1] + barycentric[2] - 1) > 1e-9
				)
					return {
						ok: false,
						reason: 'invalid-surface-address',
						message:
							'Triangle-barycentric address requires finite nonnegative barycentrics summing to one.',
					};
				const activeRange = addr.activeRange;
				const group = addr.group;
				const triangle = addr.triangle;
				if (
					!Number.isInteger(activeRange) ||
					!Number.isInteger(group) ||
					!Number.isInteger(triangle)
				)
					return {
						ok: false,
						reason: 'invalid-surface-address',
						message:
							'Triangle-barycentric address requires integer activeRange, group and triangle.',
					};
				const expectedChartId = `triangle-barycentric:${activeRange}:${group}:${triangle}`;
				if (runtime.forest.context.chartId !== expectedChartId)
					return {
						ok: false,
						reason: 'context-mismatch',
						message: 'Triangle-barycentric address chart disagrees with this support index.',
					};
				const frame = runtime.leaves.find(
					(leaf) =>
						leaf.intrinsicFrame &&
						leaf.intrinsicFrame.activeRange === activeRange &&
						leaf.intrinsicFrame.group === group &&
						leaf.intrinsicFrame.triangleIndex === triangle,
				)?.intrinsicFrame;
				if (frame) {
					const mapped = mapIntrinsicBarycentricToChart(
						frame,
						barycentric as [number, number, number],
					);
					if (!mapped.ok)
						return {
							ok: false,
							reason: 'invalid-surface-address',
							message: mapped.message,
						};
					pointChart = mapped.pointChart;
				} else {
					// Barycentric chart coordinates without an intrinsic frame use (b0, b1).
					pointChart = [barycentric[0]!, barycentric[1]!];
				}
			}
			return resolvePoint(runtime, {
				pointChart,
				...(options?.expectedPartitionGeneration
					? { expectedPartitionGeneration: options.expectedPartitionGeneration }
					: {}),
				...(addr.occurrencePath !== undefined ? { occurrencePath: addr.occurrencePath } : {}),
				...(addr.meshRevision !== undefined ? { meshRevision: addr.meshRevision } : {}),
				...(addr.side !== undefined ? { side: addr.side } : {}),
				...(addr.component !== undefined ? { component: addr.component } : {}),
				...(barycentricAddress && addr.activeRange !== undefined
					? { activeRange: addr.activeRange }
					: {}),
				...(barycentricAddress && addr.group !== undefined ? { group: addr.group } : {}),
				...(barycentricAddress && addr.triangle !== undefined
					? { triangleIndex: addr.triangle }
					: {}),
			});
		},
	});
	REGISTERED_INDEXES.set(handle, runtime);
	return { ok: true, index: handle };
}

function rectContainsClosed(rect: ChartRect2, point: Point2, tol = 1e-8): boolean {
	return (
		point[0] >= rect.uMin - tol &&
		point[0] <= rect.uMax + tol &&
		point[1] >= rect.vMin - tol &&
		point[1] <= rect.vMax + tol
	);
}

function pointInTriangleClosed(point: Point2, tri: Triangle2, tol = 1e-9): boolean {
	const o1 = orient(tri[0], tri[1], point);
	const o2 = orient(tri[1], tri[2], point);
	const o3 = orient(tri[2], tri[0], point);
	const hasNeg = o1 < -tol || o2 < -tol || o3 < -tol;
	const hasPos = o1 > tol || o2 > tol || o3 > tol;
	return !(hasNeg && hasPos);
}

function pointOnSegment(point: Point2, a: Point2, b: Point2, tol = EDGE_TOL): boolean {
	const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
	if (len <= 1e-14) return false;
	const cross = Math.abs((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]));
	if (cross / len > tol) return false;
	const dot = (point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1]);
	return dot >= -tol && dot <= len * len + tol;
}

/**
 * The box outside which `leafContainsInteriorOrHalfOpen` cannot accept a point. Its loosest test
 * admits orientations down to -1e-9, so barycentric weights down to -1e-9 / |2A|, which lie
 * within 2e-9 / |2A| box extents of the triangle. The margin is twice that.
 */
function containmentBox(leaf: SupportIndexLeaf): Box2 {
	return unionBox(
		leaf.triangles.map((tri) => {
			const [uMin, uMax, vMin, vMax] = boxOf(tri);
			const margin = 4e-9 / Math.abs(orient(tri[0], tri[1], tri[2]));
			if (!Number.isFinite(margin)) return [-Infinity, Infinity, -Infinity, Infinity];
			const du = margin * (uMax - uMin) + 1e-12;
			const dv = margin * (vMax - vMin) + 1e-12;
			return [uMin - du, uMax + du, vMin - dv, vMax + dv];
		}),
	);
}

function leafContainsInteriorOrHalfOpen(
	leaf: SupportIndexLeaf,
	point: Point2,
): 'interior' | 'half-open-edge' | null {
	for (const tri of leaf.triangles) {
		const o1 = orient(tri[0], tri[1], point);
		const o2 = orient(tri[1], tri[2], point);
		const o3 = orient(tri[2], tri[0], point);
		const scale = Math.max(
			1,
			Math.hypot(tri[1][0] - tri[0][0], tri[1][1] - tri[0][1]) *
				Math.hypot(tri[2][0] - tri[0][0], tri[2][1] - tri[0][1]),
		);
		const tol = 1e-10 * scale;
		if (Math.abs(o1) > tol && Math.abs(o2) > tol && Math.abs(o3) > tol) {
			if (!((o1 > 0 && o2 > 0 && o3 > 0) || (o1 < 0 && o2 < 0 && o3 < 0))) continue;
		} else if (!pointInTriangleClosed(point, tri, 1e-9)) {
			continue;
		}
		if (polygonContainsPointHalfOpen(tri, point)) return 'half-open-edge';
	}
	// Half-open may exclude a boundary point owned by a neighbouring triangle in
	// the same leaf: accept closed boundary as half-open-edge only when the point
	// is not an upper-excluded outer corner handled by the boundary tie path.
	for (const tri of leaf.triangles) {
		if (!pointInTriangleClosed(point, tri, 1e-9)) continue;
		const strictlyInside =
			orient(tri[0], tri[1], point) > 1e-10 &&
			orient(tri[1], tri[2], point) > 1e-10 &&
			orient(tri[2], tri[0], point) > 1e-10;
		if (strictlyInside) return 'interior';
	}
	return null;
}

function pointOnFragmentBoundary(runtime: IndexRuntime, leafId: string, point: Point2): boolean {
	const edges = runtime.outerBoundaryByLeaf.get(leafId);
	if (!edges) return false;
	for (const edge of edges) {
		if (pointOnSegment(point, edge.a, edge.b)) return true;
	}
	return false;
}

function pieceMatchesQuery(leaf: SupportIndexLeaf, query: SupportIndexQuery): boolean {
	for (const piece of leaf.pieces) {
		if (query.pieceId !== undefined && piece.pieceId !== query.pieceId) continue;
		if (query.triangleIndex !== undefined && piece.triangleIndex !== query.triangleIndex) continue;
		if (
			query.activeRange !== undefined &&
			piece.activeRange !== undefined &&
			piece.activeRange !== query.activeRange
		)
			continue;
		if (query.group !== undefined && piece.group !== undefined && piece.group !== query.group)
			continue;
		return true;
	}
	return false;
}

function contextMatches(leaf: SupportIndexLeaf, query: SupportIndexQuery): boolean {
	if (query.domainKey !== undefined && leaf.domainKey !== query.domainKey) return false;
	if (query.occurrencePath !== undefined && leaf.occurrencePath !== query.occurrencePath)
		return false;
	if (query.meshRevision !== undefined && leaf.meshRevision !== query.meshRevision) return false;
	if (query.side !== undefined && leaf.side !== query.side) return false;
	if (query.component !== undefined && leaf.component !== query.component) return false;
	return true;
}

function canonicalPieceOfLeaf(leaf: SupportIndexLeaf): string {
	const piece = leaf.pieces[0];
	return piece
		? encodeCanonicalTuple([piece.pieceId, piece.pieceIndex, piece.triangleIndex])
		: leaf.measureLeafId;
}

function resolveBoundaryEdgeOwnership(
	runtime: IndexRuntime,
	point: Point2,
	candidates: readonly SupportIndexLeaf[],
): {
	readonly leaf: SupportIndexLeaf;
	readonly ownerTie: boolean;
} | null {
	if (candidates.length === 0) return null;
	const candidateIds = new Set(candidates.map((leaf) => leaf.measureLeafId));
	// Group collinear candidate edges by their integer/absolute supporting line.
	const groups = new Map<
		string,
		{
			readonly axis: 'u' | 'v' | 'd';
			readonly intervals: { leafId: string; pieceKey: string; start: number; end: number }[];
			readonly coordinate: number;
		}
	>();
	for (const edge of runtime.boundaryEdges) {
		if (!candidateIds.has(edge.leafId)) continue;
		if (!pointOnSegment(point, edge.a, edge.b)) continue;
		const dx = edge.b[0] - edge.a[0];
		const dy = edge.b[1] - edge.a[1];
		const len = Math.hypot(dx, dy);
		if (!(len > 1e-14)) continue;
		let axis: 'u' | 'v' | 'd';
		let lineKey: string;
		let start: number;
		let end: number;
		let coordinate: number;
		if (Math.abs(dy) <= 1e-10) {
			axis = 'u';
			lineKey = `u:${edge.a[1].toPrecision(15)}`;
			start = Math.min(edge.a[0], edge.b[0]);
			end = Math.max(edge.a[0], edge.b[0]);
			coordinate = point[0];
		} else if (Math.abs(dx) <= 1e-10) {
			axis = 'v';
			lineKey = `v:${edge.a[0].toPrecision(15)}`;
			start = Math.min(edge.a[1], edge.b[1]);
			end = Math.max(edge.a[1], edge.b[1]);
			coordinate = point[1];
		} else {
			axis = 'd';
			// Canonical directed line from lexicographically smaller endpoint.
			const dxN = dx / len;
			const dyN = dy / len;
			lineKey = `d:${dxN.toPrecision(12)},${dyN.toPrecision(12)},${(edge.a[0] * dyN - edge.a[1] * dxN).toPrecision(12)}`;
			start = 0;
			end = len;
			coordinate = (point[0] - edge.a[0]) * dxN + (point[1] - edge.a[1]) * dyN;
		}
		const group = groups.get(lineKey) ?? {
			axis,
			intervals: [],
			coordinate,
		};
		group.intervals.push({ leafId: edge.leafId, pieceKey: edge.pieceKey, start, end });
		groups.set(lineKey, group);
	}
	if (groups.size === 0) return null;
	const ownerIds = new Set<string>();
	let tieCount = 0;
	for (const [domainKey, group] of groups) {
		// Half-open lower-inclusive edges; canonical piece ID breaks coincident ties.
		const sorted = [...group.intervals].sort((a, b) => {
			if (a.pieceKey !== b.pieceKey) return a.pieceKey < b.pieceKey ? -1 : 1;
			return a.leafId < b.leafId ? -1 : a.leafId > b.leafId ? 1 : 0;
		});
		const tieIntervals: ScoreTieInterval[] = sorted.map((interval) => ({
			leafId: interval.leafId,
			domainKey,
			start: interval.start,
			end: interval.end,
		}));
		const resolved = resolveHalfOpenScoreTie(tieIntervals, group.coordinate, domainKey);
		if (!resolved.ok || !resolved.value) continue;
		const owning = sorted.filter(
			(interval) =>
				group.coordinate >= interval.start &&
				group.coordinate < interval.end &&
				interval.leafId === resolved.value!.leafId,
		);
		if (owning.length > 1) tieCount += 1;
		ownerIds.add(resolved.value.leafId);
	}
	if (ownerIds.size === 0) return null;
	const chosenId = [...ownerIds].sort((a, b) => {
		const pieceA = canonicalPieceOfLeaf(runtime.leafById.get(a)!);
		const pieceB = canonicalPieceOfLeaf(runtime.leafById.get(b)!);
		if (pieceA !== pieceB) return pieceA < pieceB ? -1 : 1;
		return a < b ? -1 : a > b ? 1 : 0;
	})[0]!;
	return {
		leaf: runtime.leafById.get(chosenId)!,
		ownerTie: ownerIds.size > 1 || tieCount > 0,
	};
}

/**
 * Leaves of one base tile whose own tile can hold the point; with `holding`, only those whose
 * box can. A mixed tile can hold leaf fragments beside an internal fragment tree, so its leaves
 * count at every level. A point on a tile edge follows every child that touches it.
 */
function leavesAround(
	runtime: IndexRuntime,
	rootI: number,
	rootJ: number,
	point: Point2,
	holding: boolean,
): SupportIndexLeaf[] {
	const root = runtime.roots.get(nodeKey(0, rootI, rootJ));
	if (!root) return [];
	const found: SupportIndexLeaf[] = [];
	const frontier: SearchTile[] = [root];
	for (let at = 0; at < frontier.length; at++) {
		const tile = frontier[at]!;
		const { leaves, boxes } = tile;
		for (let i = 0, b = 0; i < leaves.length; i++, b += 4)
			if (
				!holding ||
				(point[0] >= boxes[b]! &&
					point[0] <= boxes[b + 1]! &&
					point[1] >= boxes[b + 2]! &&
					point[1] <= boxes[b + 3]!)
			)
				found.push(leaves[i]!);
		for (const child of tile.children)
			if (rectContainsClosed(child.rect, point, 1e-9)) frontier.push(child);
	}
	return found;
}

function resolvePoint(runtime: IndexRuntime, query: SupportIndexQuery): SupportIndexResolution {
	if (!query || !Array.isArray(query.pointChart) || query.pointChart.length !== 2)
		return {
			ok: false,
			reason: 'invalid-query',
			message: 'Support index query requires a finite chart point.',
		};
	const point: Point2 = [query.pointChart[0], query.pointChart[1]];
	if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]))
		return {
			ok: false,
			reason: 'invalid-query',
			message: 'Support index query point must be finite.',
		};
	if (
		query.expectedPartitionGeneration !== undefined &&
		query.expectedPartitionGeneration !== runtime.forest.partitionGeneration
	)
		return {
			ok: false,
			reason: 'stale-partition-generation',
			message: `Expected partition generation ${query.expectedPartitionGeneration}, got ${runtime.forest.partitionGeneration}.`,
		};
	const context = runtime.forest.context;
	const matchesContext =
		(query.domainKey === undefined || query.domainKey === context.domainKey) &&
		(query.occurrencePath === undefined || query.occurrencePath === context.occurrencePath) &&
		(query.meshRevision === undefined || query.meshRevision === context.meshRevision) &&
		(query.side === undefined || query.side === context.side) &&
		(query.component === undefined || query.component === context.component);
	if (!matchesContext)
		return {
			ok: false,
			reason: 'context-mismatch',
			message: 'Query context does not match this support index.',
		};
	// Descend from the base tile. Ambiguous boundaries expand to both children.
	const pitch = context.basePitchM;
	const rootI = Math.floor(point[0] / pitch);
	const rootJ = Math.floor(point[1] / pitch);
	if (!Number.isSafeInteger(rootI) || !Number.isSafeInteger(rootJ))
		return {
			ok: false,
			reason: 'outside-domain-support',
			message: 'Point lies outside safe tile indices.',
		};
	// Prefer strict interior ownership; else half-open polygon ownership.
	const interior: {
		readonly leaf: SupportIndexLeaf;
		readonly kind: 'interior' | 'half-open-edge';
	}[] = [];
	for (const leaf of leavesAround(runtime, rootI, rootJ, point, true)) {
		if (!contextMatches(leaf, query)) continue;
		const kind = leafContainsInteriorOrHalfOpen(leaf, point);
		if (kind) interior.push({ leaf, kind });
	}
	if (interior.length > 0) {
		if (interior.length > 1)
			interior.sort((a, b) => {
				const pieceA = a.leaf.pieces[0]?.pieceId ?? a.leaf.measureLeafId;
				const pieceB = b.leaf.pieces[0]?.pieceId ?? b.leaf.measureLeafId;
				if (pieceA !== pieceB) return pieceA < pieceB ? -1 : 1;
				return a.leaf.measureLeafId < b.leaf.measureLeafId
					? -1
					: a.leaf.measureLeafId > b.leaf.measureLeafId
						? 1
						: 0;
			});
		// A genuinely interior point has one owner; a boundary point may match
		// several half-open polygons, resolved by canonical piece ID.
		const chosen = interior[0]!;
		if (!pieceMatchesQuery(chosen.leaf, query))
			return {
				ok: false,
				reason: 'owner-mismatch',
				message: 'Actual hit owner does not match the resolved leaf piece.',
			};
		return {
			ok: true,
			leaf: chosen.leaf,
			measureLeafId: chosen.leaf.measureLeafId,
			cellId: chosen.leaf.cellId,
			coverage: chosen.kind,
			ownerTie: interior.length > 1,
		};
	}
	// Boundary fallback: lower-inclusive half-open outer edges. Also consider
	// leaves in this base tile and the eight around it.
	const expandedCandidates = new Map<string, SupportIndexLeaf>();
	for (const [di, dj] of [
		[0, 0],
		[1, 0],
		[-1, 0],
		[0, 1],
		[0, -1],
		[1, 1],
		[-1, -1],
		[1, -1],
		[-1, 1],
	] as const) {
		for (const leaf of leavesAround(runtime, rootI + di, rootJ + dj, point, false))
			if (contextMatches(leaf, query)) expandedCandidates.set(leaf.measureLeafId, leaf);
	}
	const boundaryCandidates = [...expandedCandidates.values()].filter((leaf) =>
		pointOnFragmentBoundary(runtime, leaf.measureLeafId, point),
	);
	const boundaryOwner = resolveBoundaryEdgeOwnership(runtime, point, boundaryCandidates);
	if (boundaryOwner) {
		if (!pieceMatchesQuery(boundaryOwner.leaf, query))
			return {
				ok: false,
				reason: 'owner-mismatch',
				message: 'Actual hit owner does not match the resolved boundary leaf.',
			};
		return {
			ok: true,
			leaf: boundaryOwner.leaf,
			measureLeafId: boundaryOwner.leaf.measureLeafId,
			cellId: boundaryOwner.leaf.cellId,
			coverage: 'outer-boundary',
			ownerTie: boundaryOwner.ownerTie,
		};
	}
	return {
		ok: false,
		reason: 'outside-domain-support',
		message: 'Point lies outside certified support coverage.',
	};
}

/** Aggregate terminal leaves back to their physical patch/piece key. */
export function aggregateSupportLeavesByPiece(index: SupportIndex): readonly {
	readonly pieceKey: string;
	readonly pieceId: string;
	readonly pieceIndex: number;
	readonly triangleIndex: number;
	readonly measureLeafIds: readonly string[];
	readonly areaM2: number;
}[] {
	const groups = new Map<
		string,
		{
			pieceId: string;
			pieceIndex: number;
			triangleIndex: number;
			measureLeafIds: string[];
			areaM2: number;
		}
	>();
	for (const leaf of index.listLeaves()) {
		if (leaf.pieces.length === 0) continue;
		const unique = new Map<string, SupportPieceRef>();
		for (const piece of leaf.pieces) {
			const key = encodeCanonicalTuple([piece.pieceId, piece.pieceIndex, piece.triangleIndex]);
			if (!unique.has(key)) unique.set(key, piece);
		}
		const share = leaf.areaM2 / unique.size;
		for (const [key, piece] of unique) {
			const group = groups.get(key) ?? {
				pieceId: piece.pieceId,
				pieceIndex: piece.pieceIndex,
				triangleIndex: piece.triangleIndex,
				measureLeafIds: [],
				areaM2: 0,
			};
			group.measureLeafIds.push(leaf.measureLeafId);
			group.areaM2 += share;
			groups.set(key, group);
		}
	}
	return Object.freeze(
		[...groups.entries()]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([pieceKey, group]) =>
				freezeContract({
					pieceKey,
					...group,
					measureLeafIds: Object.freeze([...group.measureLeafIds].sort()),
				}),
			),
	);
}

/** Registered runtime access for tests and integration diagnostics. */
export function getRegisteredSupportIndexRuntime(index: SupportIndex): {
	readonly partitionGeneration: string;
	readonly leafCount: number;
} | null {
	if (!REGISTERED_INDEXES.has(index)) return null;
	return { partitionGeneration: index.partitionGeneration, leafCount: index.leafCount };
}

/** Admit an index built by `regular-support.ts`, which keeps no explicit forest. */
export function registerRegularSupportIndex(index: SupportIndex): void {
	REGISTERED_INDEXES.set(index, null);
}

/** What an explicit index keeps in memory beside its forest. */
export function supportIndexRetained(index: SupportIndex): readonly unknown[] {
	const runtime = REGISTERED_INDEXES.get(index);
	return runtime ? [runtime.leaves, runtime.boundaryEdges] : [];
}

/**
 * Bind a registered support index to the partition generation of the mesh or
 * domain it was built for. Standalone indexes keep their forest hash; mesh
 * creation binds the mesh's accepted partition generation so domain attachment
 * can verify the real partition identity. A chart that an edit leaves as it was
 * keeps its index, which then serves the partitions of both meshes.
 */
export function bindSupportIndexPartition(
	index: SupportIndex,
	partitionGeneration: string,
): boolean {
	if (!isRegisteredSupportIndex(index)) return false;
	if (typeof partitionGeneration !== 'string' || partitionGeneration.length === 0) return false;
	const bound = BOUND_INDEX_PARTITIONS.get(index);
	if (bound) bound.add(partitionGeneration);
	else BOUND_INDEX_PARTITIONS.set(index, new Set([partitionGeneration]));
	return true;
}

/** Whether an index serves a partition: one that it was bound to, or a standalone index its own. */
export function servesPartition(index: SupportIndex, partitionGeneration: string): boolean {
	const bound = BOUND_INDEX_PARTITIONS.get(index);
	return bound ? bound.has(partitionGeneration) : index.partitionGeneration === partitionGeneration;
}
