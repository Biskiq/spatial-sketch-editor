/**
 * G4 Stage 2b · adaptive receiver coverage, sparse refinement and conservative
 * surface topology.
 *
 * A receiver cell owns an actual covered surface area derived from clipped
 * chart footprints or a bounded conservative coverage quadrature. Refinement
 * keeps parent coverage, connected components, chart/ownership attribution and
 * explicit seam proofs. Graph links never cross opposed sides, different
 * components, different barrier groups, unresolved coverage or unproved chart
 * seams.
 */
import {
	encodeCanonicalTuple,
	freezeContract,
	sealContract,
	issue,
	isFiniteNumber,
	type ValidationIssue,
} from './contract';
import {
	chartRectPolygon,
	clipPolygonByConvex,
	clipPolygonToRect,
	freezePolygon,
	intersectPolygonsArea,
	isSimplePolygon,
	polygonArea,
	polygonCentroid,
	polygonSignedArea,
	rectArea,
	roundingArea,
	polygonOutline,
	sharedOutlineFragments,
	type PolygonOutline,
	triangulatePolygon,
	type ChartBox,
	type ChartRect2,
	type Point2,
	type Polygon2,
} from './chart-geometry';
import {
	createSupportForestSteps,
	WS6_MAX_SUPPORT_DEPTH,
	type SupportFaceInput,
	type SupportForestContext,
} from './receiver-support-forest';
import {
	explicitRestriction,
	isRegularCell,
	regularSupportSteps,
	type SupportRestriction,
} from './regular-support';
import {
	bindSupportIndexPartition,
	supportIndexRetained,
	createSupportIndexSteps,
	type SupportIndex,
} from './support-index';
import {
	getRegisteredDomainSnapshot,
	isRegisteredAcceptedDomain,
	type AcceptedDomain,
	type DomainLeaf,
	type LeafChartDomain,
} from './domain';
import { chartKeyOfLeaf, DOMAIN_STEP_LEAVES, freezeDomainLeaf } from './domain-validation';
import { createChartBoxIndex } from './chart-box-index';
import { digestCanonicalTablesSteps } from './measure-stage';
import { packedStorage } from './packed-views';
import {
	attachPackedLinks,
	createLinkPacker,
	packedLinkBytes,
	packedLinksOf,
	type PackedFaceLinks,
	receiverNeighbors,
} from './receiver-links';
import {
	drainSteps,
	runCooperativeSteps,
	sortedSteps,
	type SliceClock,
} from '../optics/cooperative';
import type { SurfaceSide } from './surface-address';

export type ReceiverBounds = ChartRect2;
export type CoverageQuadrantClass = 'inside' | 'outside' | 'mixed';

export type CoverageQuadratureSpec = {
	/** Conservative classifier: `mixed` must contain every uncertain boundary subrect. */
	readonly classify: (rect: ReceiverBounds) => CoverageQuadrantClass;
	readonly maxDepth?: number;
};

export type ReceiverLeafSpec = {
	readonly leaf: DomainLeaf;
	/** Optional shared chart key; avoids re-encoding an identical chart identity per leaf. */
	readonly chartKey?: string;
	/** World m² per chart-coordinate area. Defaults to leaf geometric area / bounds area. */
	readonly chartAreaScaleM2?: number;
	/** Cell footprint in leaf chart coordinates. Defaults to the leaf bounds rectangle. */
	readonly polygon?: Polygon2;
	/** Covered subregions in leaf chart coordinates; clipped exactly against cell footprints. */
	readonly coveragePolygons?: readonly Polygon2[];
	/** Conservative bounded quadrature used when exact clipping is unavailable. */
	readonly boundedQuadrature?: CoverageQuadratureSpec;
	/** Optional hard barrier/media grouping; cells only diffuse across equal groups. */
	readonly barrierGroup?: string;
};

export type ReceiverSeamProof = {
	readonly chartKeyA: string;
	readonly chartKeyB: string;
	readonly continuousSupport: true;
	readonly frameTransport: 'identity';
};

export type ReceiverMeshBuildInput = {
	readonly partitionGeneration: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	readonly cells: readonly ReceiverLeafSpec[];
	readonly provedSeams?: readonly ReceiverSeamProof[];
};

export type ReceiverCell = {
	readonly cellId: string;
	readonly measureLeafId: string;
	readonly baseCellId: string;
	readonly domainKey: string;
	readonly occurrencePath: string;
	readonly meshRevision: string;
	readonly side: SurfaceSide;
	readonly component: string;
	readonly chart: LeafChartDomain;
	readonly chartKey: string;
	readonly barrierGroup: string;
	readonly bounds: ReceiverBounds;
	readonly polygon: Polygon2;
	readonly chartAreaScaleM2: number;
	readonly geometricAreaM2: number;
	readonly coveredAreaM2: number;
	readonly supportErrorM2: number;
	readonly coverageErrorM2: number;
	readonly coverageMethod: 'exact-clip' | 'bounded-quadrature';
	readonly coverageStatus: 'supported';
	readonly parentCellId: string | null;
	readonly childCellIds: readonly string[];
	readonly depth: number;
	readonly isLeaf: boolean;
	readonly centroidChart: Point2;
	readonly connectedComponentId: string;
	readonly boundary: boolean;
};

/**
 * The D1 patch a leaf tiles. Keys are recorded for the leaves the geometry was built with;
 * a leaf split later tiles the patch of the leaf it came from.
 */
export function leafPatchKeyOf(
	keys: Readonly<Record<string, string>>,
	leaf: Pick<ReceiverCell, 'cellId' | 'baseCellId'>,
): string | undefined {
	return keys[leaf.cellId] ?? keys[leaf.baseCellId];
}

export type ReceiverFaceFragment = {
	readonly lengthM: number;
	readonly startChart: Point2;
	readonly endChart: Point2;
	readonly midpointChart: Point2;
};

export type ReceiverFaceLink = {
	readonly linkId: string;
	readonly cellA: string;
	readonly cellB: string;
	readonly sharedEdgeLengthM: number;
	readonly centerToFaceA: number;
	readonly centerToFaceB: number;
	readonly centroidDistanceM: number;
	readonly fragments: readonly ReceiverFaceFragment[];
	readonly acrossProvedSeam: boolean;
};

export type ReceiverComponent = {
	readonly componentId: string;
	readonly cellIds: readonly string[];
	readonly chartKeys: readonly string[];
	readonly totalCoveredAreaM2: number;
};

export type ReceiverMesh = {
	readonly contract: 'g4-receiver-mesh/v1';
	readonly partitionGeneration: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	readonly cells: readonly ReceiverCell[];
	readonly leafIds: readonly string[];
	readonly faceLinks: readonly ReceiverFaceLink[];
	readonly components: readonly ReceiverComponent[];
	readonly neighbors: Readonly<Record<string, readonly string[]>>;
	readonly areaErrorM2: number;
	readonly excludedLeafIds: readonly string[];
	readonly maxDepth: number;
	readonly leafCount: number;
	readonly estimatedBytes: number;
};

export type ReceiverMeshBuildResult =
	| { readonly ok: true; readonly mesh: ReceiverMesh; readonly warnings: readonly string[] }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

export type ReceiverRefineRequest = {
	readonly cellId: string;
	readonly mode?: 'quad' | 'binary-u' | 'binary-v';
};

export type ReceiverRefineOptions = {
	readonly maxDepth?: number;
	readonly maxLiveCells?: number;
	readonly maxWork?: number;
};

export type ReceiverRefineResult =
	| {
			readonly ok: true;
			readonly mesh: ReceiverMesh;
			readonly splitCellIds: readonly string[];
			readonly closureCellIds: readonly string[];
			readonly rejected: readonly { readonly cellId: string; readonly reason: string }[];
			readonly work: number;
			readonly createdCells: number;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type ReceiverDomainMeshOptions = {
	readonly coverageByLeaf?: Readonly<
		Record<
			string,
			{
				readonly chartAreaScaleM2?: number;
				readonly polygon?: Polygon2;
				readonly coveragePolygons?: readonly Polygon2[];
				readonly boundedQuadrature?: CoverageQuadratureSpec;
				readonly barrierGroup?: string;
			}
		>
	>;
	readonly provedSeams?: readonly ReceiverSeamProof[];
};

export type CoverageSource =
	| { readonly kind: 'full-cell'; readonly chartAreaScaleM2: number }
	| {
			readonly kind: 'polygons';
			readonly chartAreaScaleM2: number;
			readonly polygons: readonly Polygon2[];
	  }
	| {
			readonly kind: 'quadrature';
			readonly chartAreaScaleM2: number;
			readonly classify: (rect: ReceiverBounds) => CoverageQuadrantClass;
			readonly maxDepth: number;
	  };

type MeshRuntime = {
	readonly cells: readonly ReceiverCell[];
	/** Built lazily: only refinement and coverage queries need a by-id index. */
	cellById: ReadonlyMap<string, ReceiverCell> | null;
	/** Only non-full-cell coverage sources need retained per-base-cell detail. */
	readonly sourceByBaseCellId: ReadonlyMap<string, CoverageSource>;
	readonly provedSeams: ReadonlyMap<string, ReceiverSeamProof>;
	readonly charts: ReadonlyMap<string, ReceiverChart>;
};

/**
 * The leaves of one chart, by ascending id. A mesh takes the chart of an earlier one when every cell
 * and what covers it is the same, so whatever follows from a chart alone is made once: links, bytes,
 * support, and what others keep by this object.
 */
export type ReceiverChart = {
	readonly cells: readonly ReceiverCell[];
	readonly sources: readonly (CoverageSource | undefined)[];
	readonly bytes: number;
	/** Its lookup support, once a mesh needed it. */
	support: ChartSupport | null;
};

type ChartSupport = {
	readonly parts: readonly {
		readonly key: string;
		readonly entry: ReceiverMeshSupportEntry | null;
		readonly diagnostic: ReceiverMeshSupportDiagnostic | null;
	}[];
	readonly bytes: number;
};

const REGISTERED_MESHES = new WeakMap<ReceiverMesh, MeshRuntime>();

/**
 * Meshes whose charts the next one may take, the last one first. They live as long as their owners
 * keep them; a mesh that nobody kept is only not found.
 */
const recentMeshes: WeakRef<ReceiverMesh>[] = [];
const RECENT_MESHES = 6;

/** The charts of a mesh, by chart key. */
export const receiverCharts = (mesh: ReceiverMesh): ReadonlyMap<string, ReceiverChart> =>
	REGISTERED_MESHES.get(mesh)?.charts ?? new Map();

/** Diagnostics recorded while building a mesh's WS6 support registration. */
export type ReceiverMeshSupportDiagnostic = {
	readonly chartKey: string;
	readonly barrierGroup: string;
	readonly reason: string;
	readonly message: string;
};

export type ReceiverMeshSupportEntry = {
	readonly chartKey: string;
	readonly barrierGroup: string;
	readonly context: SupportForestContext;
	readonly cells: readonly ReceiverCell[];
	readonly index: SupportIndex;
	/** The support as fragments to restrict onto patches. */
	restriction(): SupportRestriction;
};

/** WS6-correct support forest and index registered for one receiver mesh. */
export type ReceiverMeshSupportRegistration = {
	readonly entries: readonly ReceiverMeshSupportEntry[];
	readonly indexes: readonly SupportIndex[];
	readonly diagnostics: readonly ReceiverMeshSupportDiagnostic[];
	/** Memory kept beside the mesh. */
	readonly bytes: number;
};

const REGISTERED_MESH_SUPPORT = new WeakMap<ReceiverMesh, ReceiverMeshSupportRegistration>();
const AREA_TOLERANCE_REL = 1e-9;
const AREA_TOLERANCE_ABS = 1e-10;
const MAX_QUADRATURE_DEPTH_DEFAULT = 7;
const EMPTY_CHILD_IDS: readonly string[] = Object.freeze([]);

function runtimeCellById(runtime: MeshRuntime, cellId: string): ReceiverCell | undefined {
	let byId = runtime.cellById;
	if (!byId) {
		const map = new Map<string, ReceiverCell>();
		for (const cell of runtime.cells) map.set(cell.cellId, cell);
		byId = map;
		runtime.cellById = map;
	}
	return byId.get(cellId);
}

function coverageSourceForCell(runtime: MeshRuntime, cell: ReceiverCell): CoverageSource {
	return (
		runtime.sourceByBaseCellId.get(cell.baseCellId) ?? {
			kind: 'full-cell',
			chartAreaScaleM2: cell.chartAreaScaleM2,
		}
	);
}

/** Canonical shared chart points; final mesh freezing freezes each point once. */
class PointPool {
	private readonly rows = new Map<number, Map<number, Point2>>();

	register(point: Point2): Point2 {
		let row = this.rows.get(point[0]);
		if (!row) {
			row = new Map();
			this.rows.set(point[0], row);
		}
		const existing = row.get(point[1]);
		if (existing) return existing;
		row.set(point[1], point);
		return point;
	}

	intern(u: number, v: number): Point2 {
		let row = this.rows.get(u);
		if (!row) {
			row = new Map();
			this.rows.set(u, row);
		}
		let point = row.get(v);
		if (!point) {
			point = [u, v];
			row.set(v, point);
		}
		return point;
	}
}

// Calibrated V8 heap-shape costs, validated against heap-snapshot node sizes on
// the Stage 6b measurement host: plain object header 24 B plus 8 B per slot;
// JSArray 32 B plus 16 B backing header plus 8 B per element; latin1 string
// header 22 B; non-Smi numbers box into 16 B HeapNumbers; >1024-key records use
// a property dictionary (~40 B extra per key). Shared objects/strings count once.
const ACCOUNT_OBJECT_BASE_BYTES = 24;
const ACCOUNT_SLOT_BYTES = 8;
const ACCOUNT_ARRAY_BASE_BYTES = 48;
const ACCOUNT_STRING_BASE_BYTES = 22;
const ACCOUNT_HEAP_NUMBER_BYTES = 16;
const ACCOUNT_DICTIONARY_PROPERTY_BYTES = 40;
/** A typed array with its buffer, or a packed view with its closures. */
const ACCOUNT_VIEW_BASE_BYTES = 192;
const ACCOUNT_SMI_LIMIT = 0x3fffffff;

function meshStringBytes(value: string): number {
	// V8 stores latin1 strings one byte per character; other strings are two bytes.
	return ACCOUNT_STRING_BASE_BYTES + value.length + (/[^\x00-\xff]/.test(value) ? value.length : 0);
}

function isSmiNumber(value: number): boolean {
	return Number.isInteger(value) && Math.abs(value) <= ACCOUNT_SMI_LIMIT;
}

/**
 * Accounted structural bytes of a plain owned data graph (retained V8 shapes).
 *
 * Counts each reachable object/array once, its slots and backing, each
 * non-Smi heap number, and each distinct string value once. The model is
 * calibrated to measured heap-snapshot node sizes on the WS5 host and replaces
 * the former fixed 320-byte cell model, which understated the retained graph
 * by about an order of magnitude. It excludes WeakMap runtime entries,
 * allocator fragmentation and GC headroom; the WS5 inventory probe reports
 * observed physical amplification separately.
 */
export function plainDataAccountedBytes(value: unknown): number {
	const known = isObject(value) ? ACCOUNTED_GRAPHS.get(value) : undefined;
	return known ?? drainSteps(plainDataAccountedSteps(value));
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/** Bytes of finished graphs counted ahead of the synchronous step that charges them. */
const ACCOUNTED_GRAPHS = new WeakMap<object, number>();

/** Count finished graphs in small steps, so that charging them later costs nothing. */
export function* accountFinishedGraphsSteps(
	...graphs: readonly object[]
): Generator<void, void, void> {
	for (const graph of graphs)
		if (!ACCOUNTED_GRAPHS.has(graph))
			ACCOUNTED_GRAPHS.set(graph, yield* plainDataAccountedSteps(graph));
}

/** Objects and strings already counted by an earlier walk. */
export type AccountedSeen = {
	readonly objects: WeakSet<object>;
	readonly strings: Set<string>;
};

/** Items counted between two pauses. */
const ACCOUNT_STEP_ITEMS = 256;

/** `plainDataAccountedBytes` in steps. Anything already in `seen` adds no bytes. */
export function* plainDataAccountedSteps(
	value: unknown,
	seen: AccountedSeen = { objects: new WeakSet(), strings: new Set() },
): Generator<void, number, void> {
	const stack: unknown[] = [value];
	let bytes = 0;
	let items = 0;
	while (stack.length > 0) {
		if (++items % ACCOUNT_STEP_ITEMS === 0) yield;
		const item = stack.pop();
		if (item === null || item === undefined) continue;
		if (typeof item === 'string') {
			if (seen.strings.has(item)) continue;
			seen.strings.add(item);
			bytes += meshStringBytes(item);
			continue;
		}
		if (typeof item === 'number') {
			if (!isSmiNumber(item)) bytes += ACCOUNT_HEAP_NUMBER_BYTES;
			continue;
		}
		if (typeof item !== 'object') continue;
		if (seen.objects.has(item)) continue;
		seen.objects.add(item);
		if (ArrayBuffer.isView(item)) {
			bytes += ACCOUNT_VIEW_BASE_BYTES + item.byteLength;
			continue;
		}
		const storage = packedStorage(item);
		if (storage) {
			bytes += ACCOUNT_VIEW_BASE_BYTES;
			stack.push(...storage);
			continue;
		}
		if (Array.isArray(item)) {
			bytes += ACCOUNT_ARRAY_BASE_BYTES + item.length * ACCOUNT_SLOT_BYTES;
			for (let i = item.length - 1; i >= 0; i--) stack.push(item[i]);
			continue;
		}
		const record = item as Record<string, unknown>;
		const keys = Object.keys(record);
		bytes +=
			ACCOUNT_OBJECT_BASE_BYTES +
			keys.length * ACCOUNT_SLOT_BYTES +
			(keys.length > 1024 ? keys.length * ACCOUNT_DICTIONARY_PROPERTY_BYTES : 0);
		// A mesh hides its packed links from enumeration.
		if (record.contract === 'g4-receiver-mesh/v1') bytes += packedLinkBytes(item as ReceiverMesh);
		for (let i = keys.length - 1; i >= 0; i--) stack.push(record[keys[i]!]);
	}
	return bytes;
}

/** Cooperative variant of `plainDataAccountedBytes` that yields on `clock` budgets. */
export async function plainDataAccountedBytesCooperative(
	value: unknown,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<number | null> {
	const counted = await runCooperativeSteps(plainDataAccountedSteps(value), clock, shouldStop);
	return counted ? counted.value : null;
}

/**
 * Cells of an earlier mesh have corner points and a chart of their own beside those of new cells. What
 * a mesh is charged must not tell which cells it took over: equal points of a chart are counted once,
 * and the chart with every cell, which is the most that there can be.
 */
function countedAlike(cells: readonly ReceiverCell[]): unknown {
	const points = new PointPool();
	return cells.map((cell) => ({
		...cell,
		chart: { ...cell.chart },
		polygon: cell.polygon.map((point) => points.register(point)),
	}));
}

/** Accounted structural bytes of one receiver mesh (retained V8 object graph). */
export function receiverMeshAccountedBytes(mesh: ReceiverMesh): number {
	return plainDataAccountedBytes(mesh);
}

export function isRegisteredReceiverMesh(value: unknown): value is ReceiverMesh {
	return (
		typeof value === 'object' && value !== null && REGISTERED_MESHES.has(value as ReceiverMesh)
	);
}

function areaTolerance(reference: number): number {
	return Math.max(AREA_TOLERANCE_ABS, AREA_TOLERANCE_REL * Math.max(1, Math.abs(reference)));
}

function isSupportedLeaf(leaf: DomainLeaf): boolean {
	return leaf.coverageStatus === 'supported' && leaf.coveredAreaM2 > 0;
}

function defaultBarrierGroup(leaf: DomainLeaf): string {
	return encodeCanonicalTuple([
		'g4-receiver-barrier/v1',
		leaf.domainKey,
		leaf.occurrencePath,
		leaf.side,
		leaf.component,
	]);
}

function normalizeSeamKey(chartKeyA: string, chartKeyB: string): string {
	return chartKeyA <= chartKeyB
		? encodeCanonicalTuple(['g4-seam', chartKeyA, chartKeyB])
		: encodeCanonicalTuple(['g4-seam', chartKeyB, chartKeyA]);
}

function validateSeamProofs(proofs: readonly ReceiverSeamProof[]):
	| { readonly ok: true; readonly map: Map<string, ReceiverSeamProof> }
	| {
			readonly ok: false;
			readonly issues: readonly ValidationIssue[];
	  } {
	const issues: ValidationIssue[] = [];
	const map = new Map<string, ReceiverSeamProof>();
	proofs.forEach((proof, index) => {
		const base = `$.provedSeams[${index}]`;
		if (typeof proof.chartKeyA !== 'string' || proof.chartKeyA.length === 0)
			issues.push(issue(`${base}.chartKeyA`, 'invalid-chart-key', 'Chart key A is required.'));
		if (typeof proof.chartKeyB !== 'string' || proof.chartKeyB.length === 0)
			issues.push(issue(`${base}.chartKeyB`, 'invalid-chart-key', 'Chart key B is required.'));
		if (proof.chartKeyA === proof.chartKeyB)
			issues.push(
				issue(base, 'same-chart-seam', 'A seam proof applies only across different charts.'),
			);
		if (proof.continuousSupport !== true)
			issues.push(
				issue(
					`${base}.continuousSupport`,
					'unproved-seam-continuity',
					'Chart seams require proved continuous support.',
				),
			);
		if (proof.frameTransport !== 'identity')
			issues.push(
				issue(
					`${base}.frameTransport`,
					'invalid-frame-transport',
					'Chart seams require proved identity frame transport with matched chart scale.',
				),
			);
		if (issues.length === 0) {
			const key = normalizeSeamKey(proof.chartKeyA, proof.chartKeyB);
			if (map.has(key))
				issues.push(issue(base, 'duplicate-seam-proof', 'Duplicate chart seam proof.'));
			else map.set(key, proof);
		}
	});
	return issues.length > 0 ? { ok: false, issues } : { ok: true, map };
}

/** Tell the covered pieces of a rectangle. One of which only a part is covered counts half. */
function classifyQuadrature(
	rect: ReceiverBounds,
	spec: {
		readonly classify: (rect: ReceiverBounds) => CoverageQuadrantClass;
		readonly maxDepth: number;
	},
	depth: number,
	covered: (rect: ReceiverBounds, share: 1 | 0.5) => void,
): void {
	const classification = spec.classify(rect);
	if (classification === 'outside') return;
	if (classification === 'inside' || depth >= spec.maxDepth) {
		covered(rect, classification === 'inside' ? 1 : 0.5);
		return;
	}
	const uMid = (rect.uMin + rect.uMax) / 2;
	const vMid = (rect.vMin + rect.vMax) / 2;
	const children: ReceiverBounds[] = [
		{ uMin: rect.uMin, uMax: uMid, vMin: rect.vMin, vMax: vMid },
		{ uMin: uMid, uMax: rect.uMax, vMin: rect.vMin, vMax: vMid },
		{ uMin: rect.uMin, uMax: uMid, vMin: vMid, vMax: rect.vMax },
		{ uMin: uMid, uMax: rect.uMax, vMin: vMid, vMax: rect.vMax },
	];
	for (const child of children) classifyQuadrature(child, spec, depth + 1, covered);
}

type AreaMeasurement = {
	readonly coveredAreaM2: number;
	readonly geometricAreaM2: number;
	readonly coverageErrorM2: number;
	readonly lowerAreaM2: number;
	readonly upperAreaM2: number;
	readonly method: 'exact-clip' | 'bounded-quadrature';
};

function measureCellArea(
	polygon: Polygon2,
	bounds: ReceiverBounds,
	source: CoverageSource,
): AreaMeasurement {
	const footprintChartArea = polygonArea(polygon);
	const geometricAreaM2 = footprintChartArea * source.chartAreaScaleM2;
	if (source.kind === 'full-cell') {
		return {
			coveredAreaM2: geometricAreaM2,
			geometricAreaM2,
			coverageErrorM2: 0,
			lowerAreaM2: geometricAreaM2,
			upperAreaM2: geometricAreaM2,
			method: 'exact-clip',
		};
	}
	if (source.kind === 'polygons') {
		let coveredChartArea = 0;
		for (const clipped of source.polygons)
			coveredChartArea += intersectPolygonsArea(polygon, clipped);
		const coveredAreaM2 = Math.min(geometricAreaM2, coveredChartArea * source.chartAreaScaleM2);
		return {
			coveredAreaM2,
			geometricAreaM2,
			coverageErrorM2: 0,
			lowerAreaM2: coveredAreaM2,
			upperAreaM2: coveredAreaM2,
			method: 'exact-clip',
		};
	}
	const accum = { insideChartArea: 0, unresolvedChartArea: 0 };
	classifyQuadrature(bounds, source, 0, (rect, share) => {
		if (share === 1) accum.insideChartArea += rectArea(rect);
		else accum.unresolvedChartArea += rectArea(rect);
	});
	const coveredAreaM2 =
		(accum.insideChartArea + 0.5 * accum.unresolvedChartArea) * source.chartAreaScaleM2;
	const error = 0.5 * accum.unresolvedChartArea * source.chartAreaScaleM2;
	return {
		coveredAreaM2: Math.min(geometricAreaM2, coveredAreaM2),
		geometricAreaM2,
		coverageErrorM2: Math.abs(error),
		lowerAreaM2: accum.insideChartArea * source.chartAreaScaleM2,
		upperAreaM2: Math.min(
			geometricAreaM2,
			(accum.insideChartArea + accum.unresolvedChartArea) * source.chartAreaScaleM2,
		),
		method: 'bounded-quadrature',
	};
}

function prepareCoverageSource(
	spec: ReceiverLeafSpec,
	leaf: DomainLeaf,
):
	| {
			readonly ok: true;
			readonly source: CoverageSource;
			readonly polygon: Polygon2;
			readonly boundsArea: number;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
	  } {
	const bounds = leaf.bounds;
	const boundsArea = rectArea(bounds);
	if (!(boundsArea > 0))
		return {
			ok: false,
			reason: 'invalid-leaf-bounds',
			message: `Leaf ${leaf.leafId} has empty bounds.`,
		};
	const chartAreaScaleM2 = spec.chartAreaScaleM2 ?? leaf.geometricAreaM2 / boundsArea;
	if (!(isFiniteNumber(chartAreaScaleM2) && chartAreaScaleM2 > 0))
		return {
			ok: false,
			reason: 'invalid-chart-area-scale',
			message: `Leaf ${leaf.leafId} needs a positive finite chart area scale.`,
		};
	if (spec.polygon !== undefined && !isSimplePolygon(spec.polygon))
		return {
			ok: false,
			reason: 'invalid-cell-polygon',
			message: `Leaf ${leaf.leafId} cell footprint polygon must be simple.`,
		};
	if (spec.coveragePolygons !== undefined) {
		for (const polygon of spec.coveragePolygons) {
			if (!isSimplePolygon(polygon))
				return {
					ok: false,
					reason: 'invalid-coverage-polygon',
					message: `Leaf ${leaf.leafId} coverage polygon must be simple.`,
				};
		}
	}
	let source: CoverageSource;
	if (spec.boundedQuadrature) {
		const maxDepth = spec.boundedQuadrature.maxDepth ?? MAX_QUADRATURE_DEPTH_DEFAULT;
		if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 16)
			return {
				ok: false,
				reason: 'invalid-quadrature-depth',
				message: `Leaf ${leaf.leafId} quadrature depth must be an integer in 0..16.`,
			};
		source = {
			kind: 'quadrature',
			chartAreaScaleM2,
			classify: spec.boundedQuadrature.classify,
			maxDepth,
		};
	} else if (spec.coveragePolygons) {
		const polygons = spec.coveragePolygons
			.map((poly) => freezePolygon(clipPolygonToRect(poly, bounds)))
			.filter((poly) => polygonArea(poly) > 0);
		if (polygons.length === 0)
			return {
				ok: false,
				reason: 'empty-coverage-polygons',
				message: `Leaf ${leaf.leafId} coveragePolygons contain no positive area inside bounds.`,
			};
		for (let i = 0; i < polygons.length; i++) {
			for (let j = i + 1; j < polygons.length; j++) {
				const overlap = intersectPolygonsArea(polygons[i]!, polygons[j]!);
				if (overlap > areaTolerance(Math.min(polygonArea(polygons[i]!), polygonArea(polygons[j]!))))
					return {
						ok: false,
						reason: 'overlapping-coverage-polygons',
						message: `Leaf ${leaf.leafId} coveragePolygons must be disjoint.`,
					};
			}
		}
		source = { kind: 'polygons', chartAreaScaleM2, polygons };
	} else {
		source = { kind: 'full-cell', chartAreaScaleM2 };
	}
	// The default footprint is the bounds rectangle itself: skip clipping and
	// its temporary copies. A caller-supplied footprint is still clipped exactly.
	const clippedPolygon =
		spec.polygon === undefined ? chartRectPolygon(bounds) : clipPolygonToRect(spec.polygon, bounds);
	if (spec.polygon !== undefined && polygonArea(clippedPolygon) <= 0)
		return {
			ok: false,
			reason: 'empty-cell-footprint',
			message: `Leaf ${leaf.leafId} cell footprint has no positive area inside bounds.`,
		};
	// The cell footprint stays a private mutable polygon until the mesh is
	// canonicalized and frozen once by buildMeshFromCells.
	const polygon = clippedPolygon;
	if (
		source.kind === 'quadrature' &&
		Math.abs(polygonArea(polygon) - boundsArea) > areaTolerance(boundsArea)
	)
		return {
			ok: false,
			reason: 'quadrature-requires-rectangular-footprint',
			message: `Leaf ${leaf.leafId} bounded coverage quadrature requires a rectangular cell footprint matching its bounds.`,
		};
	const area = measureCellArea(polygon, bounds, source);
	const tolerance = Math.max(areaTolerance(leaf.coveredAreaM2), area.coverageErrorM2);
	if (
		leaf.coveredAreaM2 < area.lowerAreaM2 - tolerance ||
		leaf.coveredAreaM2 > area.upperAreaM2 + tolerance
	)
		return {
			ok: false,
			reason: 'coverage-area-disagreement',
			message: `Leaf ${leaf.leafId} accepted covered area ${leaf.coveredAreaM2} disagrees with measured covered area ${area.coveredAreaM2} (interval ${area.lowerAreaM2}..${area.upperAreaM2}, error bound ${area.coverageErrorM2}).`,
		};
	if (area.method === 'exact-clip') {
		const exactTolerance = areaTolerance(leaf.coveredAreaM2);
		if (Math.abs(area.coveredAreaM2 - leaf.coveredAreaM2) > exactTolerance)
			return {
				ok: false,
				reason: 'coverage-area-disagreement',
				message: `Leaf ${leaf.leafId} accepted covered area ${leaf.coveredAreaM2} disagrees with clipped footprint area ${area.coveredAreaM2}.`,
			};
	}
	return { ok: true, source, polygon, boundsArea };
}

async function prepareCoverageSourceCooperative(
	spec: ReceiverLeafSpec,
	leaf: DomainLeaf,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<ReturnType<typeof prepareCoverageSource> | null> {
	if (!spec.coveragePolygons || spec.coveragePolygons.length <= 16) {
		return prepareCoverageSource(spec, leaf);
	}
	const bounds = leaf.bounds;
	const boundsArea = rectArea(bounds);
	if (!(boundsArea > 0))
		return {
			ok: false,
			reason: 'invalid-leaf-bounds',
			message: `Leaf ${leaf.leafId} has empty bounds.`,
		};
	const chartAreaScaleM2 = spec.chartAreaScaleM2 ?? leaf.geometricAreaM2 / boundsArea;
	if (!(isFiniteNumber(chartAreaScaleM2) && chartAreaScaleM2 > 0))
		return {
			ok: false,
			reason: 'invalid-chart-area-scale',
			message: `Leaf ${leaf.leafId} needs a positive finite chart area scale.`,
		};
	if (spec.polygon !== undefined && !isSimplePolygon(spec.polygon))
		return {
			ok: false,
			reason: 'invalid-cell-polygon',
			message: `Leaf ${leaf.leafId} cell footprint polygon must be simple.`,
		};
	for (let i = 0; i < spec.coveragePolygons.length; i++) {
		if (i > 0 && i % 32 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		if (!isSimplePolygon(spec.coveragePolygons[i]!))
			return {
				ok: false,
				reason: 'invalid-coverage-polygon',
				message: `Leaf ${leaf.leafId} coverage polygon must be simple.`,
			};
	}
	const polygons: Polygon2[] = [];
	for (let i = 0; i < spec.coveragePolygons.length; i++) {
		if (i > 0 && i % 32 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const poly = freezePolygon(clipPolygonToRect(spec.coveragePolygons[i]!, bounds));
		if (polygonArea(poly) > 0) polygons.push(poly);
	}
	if (polygons.length === 0)
		return {
			ok: false,
			reason: 'empty-coverage-polygons',
			message: `Leaf ${leaf.leafId} coveragePolygons contain no positive area inside bounds.`,
		};
	let pairOps = 0;
	for (let i = 0; i < polygons.length; i++) {
		for (let j = i + 1; j < polygons.length; j++) {
			pairOps += 1;
			if (pairOps % 128 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			const overlap = intersectPolygonsArea(polygons[i]!, polygons[j]!);
			if (overlap > areaTolerance(Math.min(polygonArea(polygons[i]!), polygonArea(polygons[j]!))))
				return {
					ok: false,
					reason: 'overlapping-coverage-polygons',
					message: `Leaf ${leaf.leafId} coveragePolygons must be disjoint.`,
				};
		}
	}
	const source: CoverageSource = { kind: 'polygons', chartAreaScaleM2, polygons };
	const clippedPolygon =
		spec.polygon === undefined ? chartRectPolygon(bounds) : clipPolygonToRect(spec.polygon, bounds);
	if (spec.polygon !== undefined && polygonArea(clippedPolygon) <= 0)
		return {
			ok: false,
			reason: 'empty-cell-footprint',
			message: `Leaf ${leaf.leafId} cell footprint has no positive area inside bounds.`,
		};
	const area = measureCellArea(clippedPolygon, bounds, source);
	const tolerance = Math.max(areaTolerance(leaf.coveredAreaM2), area.coverageErrorM2);
	if (
		leaf.coveredAreaM2 < area.lowerAreaM2 - tolerance ||
		leaf.coveredAreaM2 > area.upperAreaM2 + tolerance
	)
		return {
			ok: false,
			reason: 'coverage-area-disagreement',
			message: `Leaf ${leaf.leafId} accepted covered area ${leaf.coveredAreaM2} disagrees with measured covered area ${area.coveredAreaM2} (interval ${area.lowerAreaM2}..${area.upperAreaM2}, error bound ${area.coverageErrorM2}).`,
		};
	if (area.method === 'exact-clip') {
		const exactTolerance = areaTolerance(leaf.coveredAreaM2);
		if (Math.abs(area.coveredAreaM2 - leaf.coveredAreaM2) > exactTolerance)
			return {
				ok: false,
				reason: 'coverage-area-disagreement',
				message: `Leaf ${leaf.leafId} accepted covered area ${leaf.coveredAreaM2} disagrees with clipped footprint area ${area.coveredAreaM2}.`,
			};
	}
	return { ok: true, source, polygon: clippedPolygon, boundsArea };
}

type MeshBuildMeta = {
	readonly partitionGeneration: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	readonly excludedLeafIds: readonly string[];
	readonly provedSeamMap: ReadonlyMap<string, ReceiverSeamProof>;
	readonly sourceByBaseCellId: ReadonlyMap<string, CoverageSource>;
};

const sameNumbers = (a: readonly number[], b: readonly number[]) =>
	a.length === b.length && a.every((value, i) => value === b[i]);
const samePolygon = (a: Polygon2, b: Polygon2) =>
	a.length === b.length && a.every(([u, v], i) => u === b[i]![0] && v === b[i]![1]);

function sameSource(a: CoverageSource | undefined, b: CoverageSource | undefined): boolean {
	if (a === b) return true;
	return (
		a?.kind === 'polygons' &&
		b?.kind === 'polygons' &&
		a.chartAreaScaleM2 === b.chartAreaScaleM2 &&
		a.polygons.length === b.polygons.length &&
		a.polygons.every((polygon, i) => samePolygon(polygon, b.polygons[i]!))
	);
}

/** Whether two leaves are one: all that is known of a cell before it is linked to others. */
function sameLeaf(a: ReceiverCell, b: ReceiverCell): boolean {
	if (a === b) return true;
	return (
		a.cellId === b.cellId &&
		a.coveredAreaM2 === b.coveredAreaM2 &&
		a.geometricAreaM2 === b.geometricAreaM2 &&
		a.chartAreaScaleM2 === b.chartAreaScaleM2 &&
		a.supportErrorM2 === b.supportErrorM2 &&
		a.coverageErrorM2 === b.coverageErrorM2 &&
		a.bounds.uMin === b.bounds.uMin &&
		a.bounds.uMax === b.bounds.uMax &&
		a.bounds.vMin === b.bounds.vMin &&
		a.bounds.vMax === b.bounds.vMax &&
		samePolygon(a.polygon, b.polygon) &&
		sameNumbers(a.centroidChart, b.centroidChart) &&
		a.meshRevision === b.meshRevision &&
		a.barrierGroup === b.barrierGroup &&
		a.coverageMethod === b.coverageMethod &&
		a.depth === b.depth &&
		a.measureLeafId === b.measureLeafId &&
		a.baseCellId === b.baseCellId &&
		a.parentCellId === b.parentCellId &&
		a.chartKey === b.chartKey &&
		a.domainKey === b.domainKey &&
		a.occurrencePath === b.occurrencePath &&
		a.side === b.side &&
		a.component === b.component &&
		a.coverageStatus === b.coverageStatus &&
		supportChartId(a.chart) === supportChartId(b.chart) &&
		a.chart.kind === b.chart.kind
	);
}

/** What a new mesh takes of an earlier one in one chart. */
type EarlierChart = {
	readonly links: PackedFaceLinks;
	readonly chart: ReceiverChart;
	/** Per new leaf of the chart, the same leaf there, or -1. */
	readonly at: Int32Array;
	readonly same: number;
};

/** The earlier chart that shares the most leaves. A chart joined to another by a seam has none. */
function earlierChart(
	key: string,
	cells: readonly ReceiverCell[],
	sources: readonly (CoverageSource | undefined)[],
	recent: readonly { readonly runtime: MeshRuntime; readonly links: PackedFaceLinks }[],
): EarlierChart | null {
	let best: EarlierChart | null = null;
	const tried = new Set<ReceiverChart>();
	for (const { runtime, links } of recent) {
		const chart = runtime.charts.get(key);
		if (!chart || tried.has(chart) || runtime.provedSeams.size > 0) continue;
		tried.add(chart);
		const at = new Int32Array(cells.length).fill(-1);
		let same = 0;
		for (let i = 0, k = 0; i < cells.length && k < chart.cells.length; ) {
			const [mine, other] = [cells[i]!, chart.cells[k]!];
			if (mine.cellId < other.cellId) i++;
			else if (mine.cellId > other.cellId) k++;
			else {
				if (sameLeaf(mine, other) && sameSource(sources[i], chart.sources[k])) {
					at[i] = k;
					same++;
				}
				i++;
				k++;
			}
		}
		if (same > (best?.same ?? 0)) best = { links, chart, at, same };
		if (same === cells.length && same === chart.cells.length) break;
	}
	return best;
}

/**
 * Link, group and freeze cells into a registered mesh. Cells that an earlier mesh has are taken from
 * it, and links are looked for only around the others. The mesh is the one that would be built alone,
 * bit for bit.
 */
function* meshFromCellsSteps(
	baseCells: readonly ReceiverCell[],
	meta: MeshBuildMeta,
	areaErrorBase: number,
): Generator<void, ReceiverMesh, void> {
	// Work on leaf positions in id order: comparing positions compares ids.
	const leafCells = baseCells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	yield;
	const byChart = new Map<string, number[]>();
	for (let i = 0; i < leafCells.length; i++) {
		const key = leafCells[i]!.chartKey;
		const group = byChart.get(key);
		if (group) group.push(i);
		else byChart.set(key, [i]);
	}
	yield;
	/** What stands for a cell that was given, when that is another object. */
	const standIn = new Map<ReceiverCell, ReceiverCell>();
	const sourceOf = (cell: ReceiverCell) => meta.sourceByBaseCellId.get(cell.baseCellId);
	const earlier = new Map<string, EarlierChart>();
	if (meta.provedSeamMap.size === 0) {
		const recent = recentMeshes.flatMap((ref) => {
			const mesh = ref.deref();
			const links = mesh && packedLinksOf(mesh);
			return links ? [{ runtime: REGISTERED_MESHES.get(mesh)!, links }] : [];
		});
		for (const [key, group] of byChart) {
			yield;
			const cells = group.map((leaf) => leafCells[leaf]!);
			const found = earlierChart(key, cells, cells.map(sourceOf), recent);
			if (!found) continue;
			earlier.set(key, found);
			for (let i = 0; i < group.length; i++) {
				const own = found.chart.cells[found.at[i]!];
				if (!own || own === cells[i]) continue;
				standIn.set(cells[i]!, own);
				leafCells[group[i]!] = own;
			}
		}
	}
	const points = new PointPool();
	for (let i = 0; i < baseCells.length; i++) {
		if (i % 256 === 255) yield;
		const { polygon } = standIn.get(baseCells[i]!) ?? baseCells[i]!;
		if (Object.isFrozen(polygon)) {
			// Cells of a previous mesh: register their points so that children reuse them.
			for (const point of polygon) points.register(point);
		} else {
			const owned = polygon as Point2[];
			for (let k = 0; k < owned.length; k++) owned[k] = points.intern(owned[k]![0], owned[k]![1]);
		}
	}
	yield;
	const packer = createLinkPacker(leafCells);
	const sharedChartLength = new Float64Array(leafCells.length);
	const parent = Uint32Array.from(leafCells.keys());
	const find = (leaf: number): number => {
		let root = leaf;
		while (parent[root] !== root) root = parent[root]!;
		while (parent[leaf] !== root) [leaf, parent[leaf]] = [parent[leaf]!, root];
		return root;
	};
	const connects = (a: ReceiverCell, b: ReceiverCell): boolean =>
		a.barrierGroup === b.barrierGroup &&
		a.occurrencePath === b.occurrencePath &&
		a.side === b.side &&
		a.component === b.component &&
		a.domainKey === b.domainKey;
	const outlines: PolygonOutline[] = [];
	const outlineOf = (leaf: number) => (outlines[leaf] ??= polygonOutline(leafCells[leaf]!.polygon));
	const linkIfShared = (ia: number, ib: number, acrossSeam: boolean): void => {
		const a = leafCells[ia]!;
		const b = leafCells[ib]!;
		if (acrossSeam) {
			const scaleTolerance = 1e-9 * Math.max(1, a.chartAreaScaleM2, b.chartAreaScaleM2);
			if (Math.abs(a.chartAreaScaleM2 - b.chartAreaScaleM2) > scaleTolerance) return;
			if (
				intersectPolygonsArea(a.polygon, b.polygon) *
					Math.max(a.chartAreaScaleM2, b.chartAreaScaleM2) >
				1e-10
			)
				return;
		}
		const edges = sharedOutlineFragments(outlineOf(ia), outlineOf(ib));
		const totalChart = edges.reduce((sum, edge) => sum + edge.lengthChart, 0);
		if (!(totalChart > 1e-10)) return;
		packer.add(ia, ib, edges, acrossSeam);
		sharedChartLength[ia]! += totalChart;
		sharedChartLength[ib]! += totalChart;
		join(ia, ib);
	};
	const join = (ia: number, ib: number): void => {
		const ra = find(ia);
		const rb = find(ib);
		parent[Math.max(ra, rb)] = Math.min(ra, rb);
	};
	let visited = 0;
	/** Leaves whose links or outline may differ from those of the earlier mesh. */
	const open = new Uint8Array(leafCells.length).fill(1);
	yield* settleKeptLinks({ byChart, earlier, leafCells, open, copy: packer.copy, join });
	for (const group of byChart.values()) {
		if (group.every((leaf) => !open[leaf])) continue;
		const sorted = [...group].sort(
			(a, b) => leafCells[a]!.bounds.uMin - leafCells[b]!.bounds.uMin || a - b,
		);
		const boxes = sorted.map((leaf) => {
			const { uMin, uMax, vMin, vMax } = leafCells[leaf]!.bounds;
			return { minU: uMin, maxU: uMax, minV: vMin, maxV: vMax };
		});
		const grid = createChartBoxIndex(boxes);
		for (let i = 0; i < sorted.length; i++) {
			if (++visited % 16 === 0) yield;
			for (const j of grid.query(boxes[i]!, 1e-9))
				if (
					j > i &&
					(open[sorted[i]!] || open[sorted[j]!]) &&
					connects(leafCells[sorted[i]!]!, leafCells[sorted[j]!]!)
				)
					linkIfShared(sorted[i]!, sorted[j]!, false);
		}
	}
	// Proved chart seams across different charts.
	const seamPairs = new Set<number>();
	for (const proof of meta.provedSeamMap.values())
		for (const a of byChart.get(proof.chartKeyA) ?? []) {
			yield;
			for (const b of byChart.get(proof.chartKeyB) ?? []) {
				const pair = Math.min(a, b) * leafCells.length + Math.max(a, b);
				if (a === b || seamPairs.has(pair) || !connects(leafCells[a]!, leafCells[b]!)) continue;
				seamPairs.add(pair);
				linkIfShared(a, b, true);
			}
		}
	const links = yield* packer.finish();
	const membersByRoot = new Map<number, number[]>();
	for (let i = 0; i < leafCells.length; i++) {
		if (i % 512 === 511) yield;
		const root = find(i);
		const members = membersByRoot.get(root);
		if (members) members.push(i);
		else membersByRoot.set(root, [i]);
	}
	const componentIdOf = new Map<number, string>();
	const components: ReceiverComponent[] = [];
	for (const [root, members] of membersByRoot) {
		if (components.length % 64 === 63) yield;
		const cells = members.map((leaf) => leafCells[leaf]!);
		const componentId = encodeCanonicalTuple(['g4-receiver-component/v1', cells[0]!.cellId]);
		componentIdOf.set(root, componentId);
		components.push(
			Object.freeze({
				componentId,
				cellIds: Object.freeze(cells.map((cell) => cell.cellId)),
				chartKeys: Object.freeze([...new Set(cells.map((cell) => cell.chartKey))].sort()),
				totalCoveredAreaM2: cells.reduce((sum, cell) => sum + cell.coveredAreaM2, 0),
			}),
		);
	}
	components.sort((a, b) => (a.componentId < b.componentId ? -1 : 1));
	yield;
	// Freshly built cells are owned and updated in place. Immutable cells of an
	// earlier mesh are replaced only when a value changed.
	for (let i = 0; i < leafCells.length; i++) {
		if (i % 256 === 255) yield;
		const cell = leafCells[i]!;
		const connectedComponentId = componentIdOf.get(find(i))!;
		const boundary = open[i]
			? sharedChartLength[i]! < polygonPerimeter(cell.polygon) - 1e-8
			: cell.boundary;
		if (!Object.isFrozen(cell)) Object.assign(cell, { connectedComponentId, boundary });
		else if (cell.connectedComponentId !== connectedComponentId || cell.boundary !== boundary) {
			leafCells[i] = { ...cell, connectedComponentId, boundary };
			standIn.set(cell, leafCells[i]!);
		}
	}
	const current = (cell: ReceiverCell): ReceiverCell => {
		const own = standIn.get(cell);
		return own ? (standIn.get(own) ?? own) : cell;
	};
	const cells = standIn.size ? baseCells.map(current) : [...baseCells];
	yield;
	const charts = new Map<string, ReceiverChart>();
	for (const [key, group] of byChart) {
		yield;
		const own = group.map((leaf) => leafCells[leaf]!);
		const kept = earlier.get(key)?.chart;
		if (kept?.cells.length === own.length && own.every((cell, i) => cell === kept.cells[i])) {
			charts.set(key, kept);
			continue;
		}
		charts.set(key, {
			cells: Object.freeze(own),
			sources: own.map(sourceOf),
			bytes: yield* plainDataAccountedSteps(countedAlike(own)),
			support: null,
		});
	}
	const leaves = cells.filter((cell) => cell.isLeaf);
	const draft = {
		contract: 'g4-receiver-mesh/v1' as const,
		partitionGeneration: meta.partitionGeneration,
		coverageRevision: meta.coverageRevision,
		contactRevision: meta.contactRevision,
		cells,
		leafIds: leafCells.map((cell) => cell.cellId),
		components,
		areaErrorM2: areaErrorBase + leaves.reduce((sum, cell) => sum + cell.coverageErrorM2, 0),
		excludedLeafIds: meta.excludedLeafIds,
		maxDepth: leaves.reduce((max, cell) => Math.max(max, cell.depth), 0),
		leafCount: leafCells.length,
		estimatedBytes: 0,
	};
	yield;
	// Charts are counted one by one, and their cells once; ids are those of the cells.
	draft.estimatedBytes =
		links.bytes +
		(yield* plainDataAccountedSteps({
			...draft,
			cells: countedAlike(cells.filter((cell) => !cell.isLeaf)),
			leafIds: [],
			components: components.map((part) => ({ ...part, cellIds: [], chartKeys: [] })),
		})) +
		[...charts.values()].reduce((sum, chart) => sum + chart.bytes, 0) +
		// The three lists of the leaves, and the chart names of the components.
		ACCOUNT_SLOT_BYTES *
			(3 * leafCells.length + components.reduce((n, part) => n + part.chartKeys.length, 0));
	// Freeze in small steps so that large meshes never hold up a frame.
	for (let i = 0; i < cells.length; i++) {
		if (i % 64 === 63) yield;
		if (!Object.isFrozen(cells[i])) sealContract(cells[i]);
	}
	Object.freeze(draft.cells);
	Object.freeze(draft.leafIds);
	Object.freeze(draft.components);
	Object.freeze(draft.excludedLeafIds);
	const mesh = attachPackedLinks(draft, links);
	REGISTERED_MESHES.set(mesh, {
		cells: mesh.cells,
		cellById: null,
		sourceByBaseCellId: new Map(meta.sourceByBaseCellId),
		provedSeams: meta.provedSeamMap,
		charts,
	});
	const known = recentMeshes.filter((ref) => ref.deref());
	recentMeshes.splice(0, Infinity, new WeakRef(mesh), ...known.slice(0, RECENT_MESHES - 1));
	return mesh;
}

/**
 * Takes over the links between cells that stay among cells that stay, and closes those cells. Open
 * stay the new ones, their neighbours, and the neighbours that a cell of the earlier mesh lost.
 */
function* settleKeptLinks(input: {
	readonly byChart: ReadonlyMap<string, readonly number[]>;
	readonly earlier: ReadonlyMap<string, EarlierChart>;
	readonly leafCells: readonly ReceiverCell[];
	readonly open: Uint8Array;
	readonly copy: (links: PackedFaceLinks, k: number, a: number, b: number) => void;
	readonly join: (a: number, b: number) => void;
}): Generator<void, void, void> {
	const { byChart, earlier, leafCells, open } = input;
	/** Per earlier mesh, the new position of each of its leaves; -1 where it has none here. */
	const stays = new Map<PackedFaceLinks, Int32Array>();
	const reads = new Map<PackedFaceLinks, Uint8Array>();
	for (const [key, { links, chart, at, same }] of earlier) {
		yield;
		const group = byChart.get(key)!;
		let to = stays.get(links);
		if (!to) {
			stays.set(links, (to = new Int32Array(links.leaves.length).fill(-1)));
			reads.set(links, new Uint8Array(links.leaves.length));
		}
		const read = reads.get(links)!;
		const place = new Uint32Array(chart.cells.length);
		// Both lists ascend by id, so one walk finds the chart's leaves among those of the mesh.
		for (let k = 0, from = 0; k < chart.cells.length; k++) {
			const { cellId } = chart.cells[k]!;
			let end = links.leaves.length;
			while (from < end) {
				const middle = (from + end) >> 1;
				if (links.leaves[middle]!.cellId < cellId) from = middle + 1;
				else end = middle;
			}
			read[from] = 1;
			to[from] = -1;
			place[k] = from;
		}
		for (let i = 0; i < group.length; i++) {
			if (at[i]! < 0) continue;
			to[place[at[i]!]!] = group[i]!;
			open[group[i]!] = 0;
		}
		if (same === group.length) continue;
		// A new cell may touch any cell beside it.
		const boxes = group.map((leaf) => chartBoxOf(leafCells[leaf]!));
		const grid = createChartBoxIndex(boxes);
		for (let i = 0; i < group.length; i++) {
			if (at[i]! >= 0) continue;
			for (const j of grid.query(boxes[i]!, 1e-9)) open[group[j]!] = 1;
		}
	}
	for (const [links, to] of stays) {
		const read = reads.get(links)!;
		for (let k = 0; k < links.cellA.length; k++) {
			if (k % 8192 === 8191) yield;
			const [a, b] = [links.cellA[k]!, links.cellB[k]!];
			if (!read[a]) continue;
			if (to[a]! < 0 !== to[b]! < 0) open[Math.max(to[a]!, to[b]!)] = 1;
		}
	}
	for (const [links, to] of stays)
		for (let k = 0; k < links.cellA.length; k++) {
			if (k % 8192 === 8191) yield;
			const [a, b] = [to[links.cellA[k]!]!, to[links.cellB[k]!]!];
			if (a < 0 || b < 0 || open[a] || open[b]) continue;
			input.copy(links, k, a, b);
			input.join(a, b);
		}
}

const chartBoxOf = ({ bounds }: ReceiverCell): ChartBox => ({
	minU: bounds.uMin,
	maxU: bounds.uMax,
	minV: bounds.vMin,
	maxV: bounds.vMax,
});

function supportChartId(chart: LeafChartDomain): string {
	if (chart.kind === 's1-chart') return chart.chartId;
	return `triangle-barycentric:${chart.activeRange}:${chart.group}:${chart.triangle}`;
}

function ensureCcwPolygon(polygon: Polygon2): Point2[] {
	const points = polygon.map((point) => [point[0], point[1]] as Point2);
	return polygonSignedArea(points) < 0 ? points.reverse() : points;
}

/** Exact intersection pieces of one simple polygon with one or more coverage masks. */
function clipCoveragePolygonsToFootprint(
	footprint: Polygon2,
	polygons: readonly Polygon2[],
): Polygon2[] {
	const footprintTris = triangulatePolygon(ensureCcwPolygon(footprint));
	if (footprintTris.length === 0) return [];
	const clipped: Polygon2[] = [];
	for (const polygon of polygons) {
		const coverageTris = triangulatePolygon(ensureCcwPolygon(polygon));
		for (const coverageTri of coverageTris) {
			for (const footprintTri of footprintTris) {
				const piece = clipPolygonByConvex(coverageTri, footprintTri);
				if (piece.length < 3) continue;
				const area = polygonArea(piece);
				// Keep every positive clipped area; never floor tiny polygons away.
				if (!(area > 0) || !Number.isFinite(area)) continue;
				clipped.push(piece.map((point) => [point[0], point[1]] as Point2));
			}
		}
	}
	return clipped;
}

/**
 * Clipping leaves slivers along shared edges, with no more area than rounding makes. They carry no
 * support, and a single one would otherwise cost its chart the support index.
 */
const isRoundingSliver = (polygon: Polygon2) => polygonArea(polygon) <= roundingArea(polygon);

type SupportFaceBuild =
	| { readonly ok: true; readonly faces: readonly SupportFaceInput[] }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function supportFacesForCell(
	cell: ReceiverCell,
	source: CoverageSource | undefined,
): SupportFaceBuild {
	if (cell.coverageMethod === 'bounded-quadrature' || source?.kind === 'quadrature') {
		if (!source || source.kind !== 'quadrature')
			return {
				ok: false,
				reason: 'quadrature-support-unavailable',
				message: `Cell ${cell.cellId} is bounded quadrature without a retained classifier.`,
			};
		const scale = source.chartAreaScaleM2;
		const maxDepth = Math.max(0, Math.min(16, source.maxDepth));
		const insideRects: { uMin: number; uMax: number; vMin: number; vMax: number }[] = [];
		const uncertainRects: { uMin: number; uMax: number; vMin: number; vMax: number }[] = [];
		const stack: { rect: ReceiverBounds; depth: number }[] = [{ rect: cell.bounds, depth: 0 }];
		let visited = 0;
		while (stack.length > 0 && visited < 100_000) {
			const entry = stack.pop()!;
			visited += 1;
			const classification = source.classify(entry.rect);
			if (classification === 'inside') {
				insideRects.push(entry.rect);
				continue;
			}
			if (classification === 'outside') continue;
			const areaChart = rectArea(entry.rect);
			if (entry.depth >= maxDepth || areaChart * scale <= 1e-12) {
				uncertainRects.push(entry.rect);
				continue;
			}
			const uMid = (entry.rect.uMin + entry.rect.uMax) / 2;
			const vMid = (entry.rect.vMin + entry.rect.vMax) / 2;
			stack.push(
				{
					rect: { uMin: entry.rect.uMin, uMax: uMid, vMin: entry.rect.vMin, vMax: vMid },
					depth: entry.depth + 1,
				},
				{
					rect: { uMin: uMid, uMax: entry.rect.uMax, vMin: entry.rect.vMin, vMax: vMid },
					depth: entry.depth + 1,
				},
				{
					rect: { uMin: entry.rect.uMin, uMax: uMid, vMin: vMid, vMax: entry.rect.vMax },
					depth: entry.depth + 1,
				},
				{
					rect: { uMin: uMid, uMax: entry.rect.uMax, vMin: vMid, vMax: entry.rect.vMax },
					depth: entry.depth + 1,
				},
			);
		}
		const faces: SupportFaceInput[] = [];
		let faceIndex = 0;
		let measuredAreaM2 = 0;
		for (const rect of insideRects) {
			const polygon: Polygon2 = [
				[rect.uMin, rect.vMin],
				[rect.uMax, rect.vMin],
				[rect.uMax, rect.vMax],
				[rect.uMin, rect.vMax],
			];
			measuredAreaM2 += rectArea(rect) * scale;
			faces.push({
				pieceId: cell.cellId,
				triangleIndex: faceIndex,
				pieceIndex: faceIndex,
				polygon,
				barrierGroup: cell.barrierGroup,
			});
			faceIndex += 1;
		}
		for (const rect of uncertainRects) {
			const areaChart = rectArea(rect);
			// Carry certified inside area plus half the unresolved area in the
			// support polygon; the full unresolved area stays in uncertainty.
			const halfScale = Math.sqrt(0.5);
			const cf = (rect.uMin + rect.uMax) / 2;
			const cv = (rect.vMin + rect.vMax) / 2;
			const hw = ((rect.uMax - rect.uMin) / 2) * halfScale;
			const hh = ((rect.vMax - rect.vMin) / 2) * halfScale;
			const polygon: Polygon2 = [
				[cf - hw, cv - hh],
				[cf + hw, cv - hh],
				[cf + hw, cv + hh],
				[cf - hw, cv + hh],
			];
			measuredAreaM2 += 0.5 * areaChart * scale;
			faces.push({
				pieceId: cell.cellId,
				triangleIndex: faceIndex,
				pieceIndex: faceIndex,
				polygon,
				barrierGroup: cell.barrierGroup,
				uncertainAreaM2: areaChart * scale,
			});
			faceIndex += 1;
		}
		if (faces.length === 0)
			return {
				ok: false,
				reason: 'empty-support-intersection',
				message: `Cell ${cell.cellId} bounded quadrature certified no positive support.`,
			};
		const tolerance = Math.max(
			1e-9,
			1e-6 * Math.max(1, cell.coveredAreaM2),
			cell.coverageErrorM2 + cell.supportErrorM2,
		);
		if (!(Math.abs(measuredAreaM2 - cell.coveredAreaM2) <= tolerance))
			return {
				ok: false,
				reason: 'support-area-mismatch',
				message: `Cell ${cell.cellId} bounded quadrature support measures ${measuredAreaM2} m2, expected ${cell.coveredAreaM2} m2.`,
			};
		return { ok: true, faces };
	}
	let polygons: Polygon2[];
	if (source === undefined || source.kind === 'full-cell') {
		polygons = [cell.polygon.map((point) => [point[0], point[1]] as Point2)];
	} else if (source.kind === 'polygons') {
		polygons = clipCoveragePolygonsToFootprint(cell.polygon, source.polygons).filter(
			(polygon) => !isRoundingSliver(polygon),
		);
		if (polygons.length === 0)
			return {
				ok: false,
				reason: 'empty-support-intersection',
				message: `Cell ${cell.cellId} coverage polygons do not intersect its footprint.`,
			};
	} else {
		return {
			ok: false,
			reason: 'quadrature-support-unavailable',
			message: `Cell ${cell.cellId} uses bounded coverage quadrature.`,
		};
	}
	let chartArea = 0;
	for (const polygon of polygons) chartArea += polygonArea(polygon);
	const measuredAreaM2 = chartArea * cell.chartAreaScaleM2;
	const tolerance = Math.max(1e-9, 1e-6 * Math.max(1, cell.coveredAreaM2));
	if (!(Math.abs(measuredAreaM2 - cell.coveredAreaM2) <= tolerance))
		return {
			ok: false,
			reason: 'support-area-mismatch',
			message: `Cell ${cell.cellId} support polygons measure ${measuredAreaM2} m2, expected ${cell.coveredAreaM2} m2.`,
		};
	return {
		ok: true,
		faces: polygons.map((polygon, index) => ({
			pieceId: cell.cellId,
			triangleIndex: index,
			pieceIndex: index,
			polygon,
			barrierGroup: cell.barrierGroup,
		})),
	};
}

/**
 * Build the mesh's support registration on the slice clock; false when
 * cancelled. A mesh's support is built on first use, so the intermediate meshes
 * of a refinement never pay for it; call this before the first synchronous read.
 */
export async function prepareReceiverMeshSupportCooperative(
	mesh: ReceiverMesh,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<boolean> {
	const runtime = REGISTERED_MESHES.get(mesh);
	if (!runtime || REGISTERED_MESH_SUPPORT.has(mesh)) return true;
	const steps = receiverMeshSupportSteps(mesh, runtime.charts);
	while (!steps.next().done) {
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return false;
	}
	return clock.checkpoint(shouldStop);
}

/**
 * Lookup-tile width in median cells. Cells are cut at tile edges, so tiles one
 * cell wide split most cells into four or more fragments. The width changes how
 * a point is found, never which cell owns it.
 */
const SUPPORT_TILE_CELLS = 4;

function* receiverMeshSupportSteps(
	mesh: ReceiverMesh,
	charts: ReadonlyMap<string, ReceiverChart>,
): Generator<void, void, void> {
	const parts: ChartSupport['parts'][number][] = [];
	let bytes = 0;
	for (const chart of charts.values()) {
		chart.support ??= yield* chartSupportSteps(chart, mesh.partitionGeneration);
		parts.push(...chart.support.parts);
		bytes += chart.support.bytes;
	}
	parts.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	const entries = parts.flatMap(({ entry }) => entry ?? []);
	for (const { index } of entries) bindSupportIndexPartition(index, mesh.partitionGeneration);
	const registration: ReceiverMeshSupportRegistration = Object.freeze({
		entries: Object.freeze(entries),
		indexes: Object.freeze(entries.map((entry) => entry.index)),
		diagnostics: Object.freeze(parts.flatMap(({ diagnostic }) => diagnostic ?? [])),
		bytes,
	});
	REGISTERED_MESH_SUPPORT.set(mesh, registration);
}

/** Names a chart by its cells and what covers them. Only a classifier has no name but its mesh. */
function* chartNameSteps(
	{ cells, sources }: ReceiverChart,
	partitionGeneration: string,
): Generator<void, string, void> {
	const classified = sources.some((source) => source?.kind === 'quadrature');
	const cuts = sources.flatMap((source) => (source?.kind === 'polygons' ? [source.polygons] : []));
	const cut = sources.map((source) => (source?.kind === 'polygons' ? 1 : 0));
	/** What cells share, once each. */
	const owners = new Map<string, number>();
	const ownerOf = cells.map(({ meshRevision, barrierGroup }) => {
		const owner = encodeCanonicalTuple([meshRevision, barrierGroup]);
		if (!owners.has(owner)) owners.set(owner, owners.size);
		return owners.get(owner)!;
	});
	yield;
	const digest = yield* digestCanonicalTablesSteps(
		[
			'g4-receiver-chart/v1',
			cells[0]!.chartKey,
			classified ? partitionGeneration : null,
			[...owners.keys()],
		],
		[
			{
				count: cells.length,
				row: (i) => {
					const cell = cells[i]!;
					const { uMin, uMax, vMin, vMax } = cell.bounds;
					return [
						cell.cellId,
						ownerOf[i]!,
						cut[i]!,
						cell.chartAreaScaleM2,
						cell.coveredAreaM2,
						cell.coverageErrorM2,
						cell.supportErrorM2,
						uMin,
						uMax,
						vMin,
						vMax,
						...cell.polygon.flat(),
					];
				},
			},
			...cuts.map((polygons) => ({
				count: polygons.length,
				row: (i: number) => polygons[i]!.flat(),
			})),
		],
	);
	return `g4-receiver-chart:${digest}`;
}

/** The support of one chart, one index per barrier group. It depends on nothing outside the chart. */
function* chartSupportSteps(
	chart: ReceiverChart,
	partitionGeneration: string,
): Generator<void, ChartSupport, void> {
	const name = yield* chartNameSteps(chart, partitionGeneration);
	const sourceByBaseCellId = new Map(
		chart.cells.flatMap((cell, i) => {
			const source = chart.sources[i];
			return source ? [[cell.baseCellId, source] as const] : [];
		}),
	);
	const parts: ChartSupport['parts'][number][] = [];
	let bytes = 0;
	const keys = new Map<string, string>();
	const groups = new Map<string, ReceiverCell[]>();
	for (const cell of chart.cells) {
		const group = `${cell.chartAreaScaleM2} ${cell.barrierGroup}`;
		let key = keys.get(group);
		if (key === undefined) {
			key = encodeCanonicalTuple([
				'g4-support-group/v1',
				cell.chartKey,
				cell.barrierGroup,
				cell.chartAreaScaleM2,
			]);
			keys.set(group, key);
			groups.set(key, []);
		}
		groups.get(key)!.push(cell);
	}
	yield;
	for (const [key, cells] of groups) {
		const first = cells[0]!;
		const diagnostic = (reason: string, message: string): void => {
			parts.push({
				key,
				entry: null,
				diagnostic: Object.freeze({
					chartKey: first.chartKey,
					barrierGroup: first.barrierGroup,
					reason,
					message,
				}),
			});
		};
		const add = (entry: ReceiverMeshSupportEntry) =>
			parts.push({ key, entry: Object.freeze(entry), diagnostic: null });
		const scale = first.chartAreaScaleM2;
		const uniformScale = cells.every(
			(cell) => Math.abs(cell.chartAreaScaleM2 - scale) <= 1e-9 * Math.max(1, scale),
		);
		if (!uniformScale) {
			diagnostic(
				'nonuniform-chart-scale',
				`Chart ${first.chartKey} mixes chart area scales; WS6 support requires one metric frame.`,
			);
			continue;
		}
		const pitches = cells
			.map((cell) => Math.sqrt(rectArea(cell.bounds)))
			.filter((value) => Number.isFinite(value) && value > 0)
			.sort((a, b) => a - b);
		if (pitches.length === 0) {
			diagnostic('invalid-support-pitch', `Chart ${first.chartKey} has no positive leaf extent.`);
			continue;
		}
		let maxExtent = 0;
		for (const cell of cells) {
			const extent = Math.max(
				cell.bounds.uMax - cell.bounds.uMin,
				cell.bounds.vMax - cell.bounds.vMin,
			);
			if (Number.isFinite(extent) && extent > maxExtent) maxExtent = extent;
		}
		const medianPitch = pitches[Math.floor(pitches.length / 2)]!;
		const basePitchM = Math.max(
			SUPPORT_TILE_CELLS * medianPitch,
			maxExtent > 0 ? maxExtent / 64 : 0,
		);
		if (!(basePitchM > 0) || !Number.isFinite(basePitchM)) {
			diagnostic('invalid-support-pitch', `Chart ${first.chartKey} support pitch is invalid.`);
			continue;
		}
		const context = {
			geometryKey: name,
			supportRevision: 'g4-chart-support/v1',
			domainKey: first.domainKey,
			occurrencePath: first.occurrencePath,
			meshRevision: first.meshRevision,
			side: first.side,
			component: first.component,
			chartId: supportChartId(first.chart),
			barrierGroup: first.barrierGroup,
			basePitchM,
			gridMode: 'general' as const,
			maxDepth: WS6_MAX_SUPPORT_DEPTH,
			frame: {
				lengthScaleM: Math.sqrt(scale),
				worldAreaJacobian: scale,
			},
		};
		const hasSource = (cell: ReceiverCell) => sourceByBaseCellId.has(cell.baseCellId);
		const countExplicit = (index: SupportIndex) =>
			plainDataAccountedSteps(supportIndexRetained(index));
		if (cells.some((cell) => isRegularCell(cell, hasSource(cell)))) {
			const regular = yield* regularSupportSteps(context, cells, name, hasSource, (cell) => {
				const built = supportFacesForCell(cell, sourceByBaseCellId.get(cell.baseCellId));
				return built.ok ? built.faces : null;
			});
			if (regular) {
				bytes += regular.gridBytes;
				if (regular.irregular) bytes += yield* countExplicit(regular.irregular);
				add({
					chartKey: first.chartKey,
					barrierGroup: first.barrierGroup,
					context,
					cells,
					index: regular.index,
					restriction: regular.restriction,
				});
				continue;
			}
		}
		const faces: SupportFaceInput[] = [];
		let failed = false;
		for (const cell of cells) {
			const built = supportFacesForCell(cell, sourceByBaseCellId.get(cell.baseCellId));
			if (!built.ok) {
				diagnostic(built.reason, built.message);
				failed = true;
				break;
			}
			faces.push(...built.faces);
			yield;
		}
		if (failed || faces.length === 0) continue;
		const forestResult = yield* createSupportForestSteps(context, faces);
		if (!forestResult.ok) {
			diagnostic(forestResult.reason, forestResult.message);
			continue;
		}
		const indexResult = yield* createSupportIndexSteps(forestResult.forest);
		if (!indexResult.ok) {
			diagnostic(indexResult.reason, indexResult.message);
			continue;
		}
		bytes += yield* countExplicit(indexResult.index);
		add({
			chartKey: first.chartKey,
			barrierGroup: first.barrierGroup,
			context: forestResult.forest.context,
			cells,
			index: indexResult.index,
			restriction: () => explicitRestriction(indexResult.index),
		});
	}
	return { parts, bytes };
}

/**
 * WS6-correct support registration, built on first use, or null for a
 * legacy/unregistered mesh. Mesh fields, IDs, areas and byte accounting are
 * unchanged; support lives behind this WeakMap registration.
 */
export function getRegisteredReceiverMeshSupport(
	mesh: ReceiverMesh,
): ReceiverMeshSupportRegistration | null {
	const runtime = REGISTERED_MESHES.get(mesh);
	if (!runtime) return null;
	if (!REGISTERED_MESH_SUPPORT.has(mesh))
		drainSteps(receiverMeshSupportSteps(mesh, runtime.charts));
	return REGISTERED_MESH_SUPPORT.get(mesh) ?? null;
}

export function getReceiverMeshSupportEntries(
	mesh: ReceiverMesh,
	chartKey: string,
): readonly ReceiverMeshSupportEntry[] {
	const registration = getRegisteredReceiverMeshSupport(mesh);
	if (!registration) return Object.freeze([]);
	return Object.freeze(registration.entries.filter((entry) => entry.chartKey === chartKey));
}

export function getReceiverMeshSupportIndex(
	mesh: ReceiverMesh,
	chartKey?: string,
): SupportIndex | null {
	const registration = getRegisteredReceiverMeshSupport(mesh);
	if (!registration) return null;
	if (chartKey === undefined) return registration.indexes[0] ?? null;
	return registration.entries.find((entry) => entry.chartKey === chartKey)?.index ?? null;
}

function polygonPerimeter(polygon: Polygon2): number {
	let total = 0;
	for (let i = 0; i < polygon.length; i++) {
		const a = polygon[i]!;
		const b = polygon[(i + 1) % polygon.length]!;
		total += Math.hypot(b[0] - a[0], b[1] - a[1]);
	}
	return total;
}

function makeBaseCell(
	spec: ReceiverLeafSpec,
	leaf: DomainLeaf,
	source: CoverageSource,
	polygon: Polygon2,
	chart: LeafChartDomain,
): ReceiverCell | null {
	const chartKey = spec.chartKey ?? chartKeyOfLeaf(leaf);
	const barrierGroup = spec.barrierGroup ?? defaultBarrierGroup(leaf);
	const area = measureCellArea(polygon, leaf.bounds, source);
	if (!(area.coveredAreaM2 > 0)) return null;
	return {
		cellId: leaf.leafId,
		measureLeafId: leaf.leafId,
		baseCellId: leaf.leafId,
		domainKey: leaf.domainKey,
		occurrencePath: leaf.occurrencePath,
		meshRevision: leaf.meshRevision,
		side: leaf.side,
		component: leaf.component,
		chart,
		chartKey,
		barrierGroup,
		bounds: { ...leaf.bounds },
		polygon,
		chartAreaScaleM2: source.chartAreaScaleM2,
		geometricAreaM2: area.geometricAreaM2,
		coveredAreaM2: area.coveredAreaM2,
		supportErrorM2: leaf.supportErrorM2,
		coverageErrorM2: area.coverageErrorM2,
		coverageMethod: area.method,
		coverageStatus: 'supported',
		parentCellId: null,
		childCellIds: EMPTY_CHILD_IDS,
		depth: 0,
		isLeaf: true,
		centroidChart: polygonCentroid(polygon),
		connectedComponentId: '',
		boundary: true,
	};
}

export function createReceiverMesh(input: ReceiverMeshBuildInput): ReceiverMeshBuildResult {
	if (!input || !Array.isArray(input.cells) || input.cells.length === 0)
		return {
			ok: false,
			reason: 'empty-input',
			message: 'Receiver mesh build requires at least one coverage cell spec.',
		};
	const seamCheck = validateSeamProofs(input.provedSeams ?? []);
	if (!seamCheck.ok)
		return {
			ok: false,
			reason: 'invalid-proved-seams',
			message: 'Receiver mesh proved seams are invalid.',
			issues: seamCheck.issues,
		};
	const baseCells: ReceiverCell[] = new Array(input.cells.length);
	let baseCellCount = 0;
	const sourceByBaseCellId = new Map<string, CoverageSource>();
	const chartClones = new WeakMap<object, LeafChartDomain>();
	const excludedLeafIds: string[] = [];
	const warnings: string[] = [];
	const seenLeafIds = new Set<string>();
	const chartKeySignatures = new Map<
		string,
		{
			readonly domainKey: string;
			readonly occurrencePath: string;
			readonly side: DomainLeaf['side'];
			readonly component: string;
			readonly chart: LeafChartDomain;
		}
	>();
	const sameChartKeyInputs = (
		cached: {
			readonly domainKey: string;
			readonly occurrencePath: string;
			readonly side: DomainLeaf['side'];
			readonly component: string;
			readonly chart: LeafChartDomain;
		},
		leaf: DomainLeaf,
	): boolean => {
		if (
			cached.domainKey !== leaf.domainKey ||
			cached.occurrencePath !== leaf.occurrencePath ||
			cached.side !== leaf.side ||
			cached.component !== leaf.component ||
			cached.chart.kind !== leaf.chart.kind
		)
			return false;
		if (cached.chart.kind === 's1-chart' && leaf.chart.kind === 's1-chart')
			return cached.chart.chartId === leaf.chart.chartId;
		if (cached.chart.kind === 'triangle-barycentric' && leaf.chart.kind === 'triangle-barycentric')
			return (
				cached.chart.activeRange === leaf.chart.activeRange &&
				cached.chart.group === leaf.chart.group &&
				cached.chart.triangle === leaf.chart.triangle
			);
		return false;
	};
	for (const spec of input.cells) {
		const leaf = spec.leaf;
		if (seenLeafIds.has(leaf.leafId))
			return {
				ok: false,
				reason: 'duplicate-leaf-id',
				message: `Duplicate receiver leaf id ${leaf.leafId}.`,
			};
		seenLeafIds.add(leaf.leafId);
		if (spec.chartKey !== undefined) {
			const cached = chartKeySignatures.get(spec.chartKey);
			if (cached) {
				if (!sameChartKeyInputs(cached, leaf))
					return {
						ok: false,
						reason: 'chart-key-mismatch',
						message: `Leaf ${leaf.leafId} chartKey does not match its chart identity.`,
					};
			} else if (spec.chartKey !== chartKeyOfLeaf(leaf)) {
				return {
					ok: false,
					reason: 'chart-key-mismatch',
					message: `Leaf ${leaf.leafId} chartKey does not match its chart identity.`,
				};
			} else {
				chartKeySignatures.set(spec.chartKey, {
					domainKey: leaf.domainKey,
					occurrencePath: leaf.occurrencePath,
					side: leaf.side,
					component: leaf.component,
					chart: leaf.chart,
				});
			}
		}
		if (!isSupportedLeaf(leaf)) {
			excludedLeafIds.push(leaf.leafId);
			continue;
		}
		const prepared = prepareCoverageSource(spec, leaf);
		if (!prepared.ok) return { ok: false, reason: prepared.reason, message: prepared.message };
		const cachedChart = chartClones.get(leaf.chart);
		const chart = cachedChart ?? freezeContract(leaf.chart);
		if (cachedChart === undefined) chartClones.set(leaf.chart, chart);
		const cell = makeBaseCell(spec, leaf, prepared.source, prepared.polygon, chart);
		if (!cell) {
			excludedLeafIds.push(leaf.leafId);
			continue;
		}
		baseCells[baseCellCount++] = cell;
		if (prepared.source.kind !== 'full-cell') sourceByBaseCellId.set(leaf.leafId, prepared.source);
	}
	baseCells.length = baseCellCount;
	if (baseCells.length === 0)
		return {
			ok: false,
			reason: 'empty-mesh',
			message: 'No supported positive-area receiver cells remain after coverage reconciliation.',
		};
	const mesh = drainSteps(
		meshFromCellsSteps(
			baseCells,
			{
				partitionGeneration: input.partitionGeneration,
				coverageRevision: input.coverageRevision,
				contactRevision: input.contactRevision,
				excludedLeafIds: Object.freeze(excludedLeafIds.sort()),
				provedSeamMap: seamCheck.map,
				sourceByBaseCellId,
			},
			0,
		),
	);
	return { ok: true, mesh, warnings: Object.freeze(warnings) };
}

function cancelledMeshBuild(): ReceiverMeshBuildResult {
	return {
		ok: false,
		reason: 'cancelled',
		message: 'Cooperative receiver mesh build cancelled.',
	};
}

/**
 * WS5/C20 cooperative receiver mesh build. Slices base-cell preparation,
 * chart-sweep face-link construction, union-find component grouping and
 * finalization across `clock` checkpoints while returning a byte-identical
 * `ReceiverMesh` to `createReceiverMesh`.
 */
export async function createReceiverMeshCooperative(
	input: ReceiverMeshBuildInput,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<ReceiverMeshBuildResult> {
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) return cancelledMeshBuild();
	if (!input || !Array.isArray(input.cells) || input.cells.length === 0)
		return {
			ok: false,
			reason: 'empty-input',
			message: 'Receiver mesh build requires at least one coverage cell spec.',
		};
	const seamCheck = validateSeamProofs(input.provedSeams ?? []);
	if (!seamCheck.ok)
		return {
			ok: false,
			reason: 'invalid-proved-seams',
			message: 'Receiver mesh proved seams are invalid.',
			issues: seamCheck.issues,
		};
	const baseCells: ReceiverCell[] = new Array(input.cells.length);
	let baseCellCount = 0;
	const sourceByBaseCellId = new Map<string, CoverageSource>();
	const chartClones = new WeakMap<object, LeafChartDomain>();
	const excludedLeafIds: string[] = [];
	const warnings: string[] = [];
	const seenLeafIds = new Set<string>();
	const chartKeySignatures = new Map<
		string,
		{
			readonly domainKey: string;
			readonly occurrencePath: string;
			readonly side: DomainLeaf['side'];
			readonly component: string;
			readonly chart: LeafChartDomain;
		}
	>();
	const sameChartKeyInputs = (
		cached: {
			readonly domainKey: string;
			readonly occurrencePath: string;
			readonly side: DomainLeaf['side'];
			readonly component: string;
			readonly chart: LeafChartDomain;
		},
		leaf: DomainLeaf,
	): boolean => {
		if (
			cached.domainKey !== leaf.domainKey ||
			cached.occurrencePath !== leaf.occurrencePath ||
			cached.side !== leaf.side ||
			cached.component !== leaf.component ||
			cached.chart.kind !== leaf.chart.kind
		)
			return false;
		if (cached.chart.kind === 's1-chart' && leaf.chart.kind === 's1-chart')
			return cached.chart.chartId === leaf.chart.chartId;
		if (cached.chart.kind === 'triangle-barycentric' && leaf.chart.kind === 'triangle-barycentric')
			return (
				cached.chart.activeRange === leaf.chart.activeRange &&
				cached.chart.group === leaf.chart.group &&
				cached.chart.triangle === leaf.chart.triangle
			);
		return false;
	};
	for (let i = 0; i < input.cells.length; i++) {
		if (i > 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return cancelledMeshBuild();
		const spec = input.cells[i]!;
		const leaf = spec.leaf;
		if (seenLeafIds.has(leaf.leafId))
			return {
				ok: false,
				reason: 'duplicate-leaf-id',
				message: `Duplicate receiver leaf id ${leaf.leafId}.`,
			};
		seenLeafIds.add(leaf.leafId);
		if (spec.chartKey !== undefined) {
			const cached = chartKeySignatures.get(spec.chartKey);
			if (cached) {
				if (!sameChartKeyInputs(cached, leaf))
					return {
						ok: false,
						reason: 'chart-key-mismatch',
						message: `Leaf ${leaf.leafId} chartKey does not match its chart identity.`,
					};
			} else if (spec.chartKey !== chartKeyOfLeaf(leaf)) {
				return {
					ok: false,
					reason: 'chart-key-mismatch',
					message: `Leaf ${leaf.leafId} chartKey does not match its chart identity.`,
				};
			} else {
				chartKeySignatures.set(spec.chartKey, {
					domainKey: leaf.domainKey,
					occurrencePath: leaf.occurrencePath,
					side: leaf.side,
					component: leaf.component,
					chart: leaf.chart,
				});
			}
		}
		if (!isSupportedLeaf(leaf)) {
			excludedLeafIds.push(leaf.leafId);
			continue;
		}
		const prepared = await prepareCoverageSourceCooperative(spec, leaf, clock, shouldStop);
		if (prepared === null) return cancelledMeshBuild();
		if (!prepared.ok) return { ok: false, reason: prepared.reason, message: prepared.message };
		const cachedChart = chartClones.get(leaf.chart);
		const chart = cachedChart ?? freezeContract(leaf.chart);
		if (cachedChart === undefined) chartClones.set(leaf.chart, chart);
		const cell = makeBaseCell(spec, leaf, prepared.source, prepared.polygon, chart);
		if (!cell) {
			excludedLeafIds.push(leaf.leafId);
			continue;
		}
		baseCells[baseCellCount++] = cell;
		if (prepared.source.kind !== 'full-cell') sourceByBaseCellId.set(leaf.leafId, prepared.source);
	}
	baseCells.length = baseCellCount;
	if (baseCells.length === 0)
		return {
			ok: false,
			reason: 'empty-mesh',
			message: 'No supported positive-area receiver cells remain after coverage reconciliation.',
		};
	const built = await runCooperativeSteps(
		meshFromCellsSteps(
			baseCells,
			{
				partitionGeneration: input.partitionGeneration,
				coverageRevision: input.coverageRevision,
				contactRevision: input.contactRevision,
				excludedLeafIds: Object.freeze(excludedLeafIds.sort()),
				provedSeamMap: seamCheck.map,
				sourceByBaseCellId,
			},
			0,
		),
		clock,
		shouldStop,
	);
	if (!built) return cancelledMeshBuild();
	return { ok: true, mesh: built.value, warnings: Object.freeze(warnings) };
}

export function createReceiverMeshFromDomain(
	domain: AcceptedDomain,
	options: ReceiverDomainMeshOptions = {},
): ReceiverMeshBuildResult {
	if (!isRegisteredAcceptedDomain(domain))
		return {
			ok: false,
			reason: 'unregistered-domain',
			message: 'Receiver mesh requires a registered AcceptedDomain.',
		};
	const snapshot = getRegisteredDomainSnapshot(domain)!;
	const leaves = domain.listLeaves();
	const specs: ReceiverLeafSpec[] = leaves.map((leaf) => {
		const extra = options.coverageByLeaf?.[leaf.leafId];
		return {
			leaf,
			...(extra?.chartAreaScaleM2 !== undefined
				? { chartAreaScaleM2: extra.chartAreaScaleM2 }
				: {}),
			...(extra?.polygon ? { polygon: extra.polygon } : {}),
			...(extra?.coveragePolygons ? { coveragePolygons: extra.coveragePolygons } : {}),
			...(extra?.boundedQuadrature ? { boundedQuadrature: extra.boundedQuadrature } : {}),
			...(extra?.barrierGroup ? { barrierGroup: extra.barrierGroup } : {}),
		};
	});
	return createReceiverMesh({
		partitionGeneration: domain.partitionGeneration,
		coverageRevision: snapshot.coverage.revision,
		contactRevision: snapshot.coverage.contactRevision,
		cells: specs,
		...(options.provedSeams ? { provedSeams: options.provedSeams } : {}),
	});
}

function childLayout(
	bounds: ReceiverBounds,
	mode: 'quad' | 'binary-u' | 'binary-v',
): readonly { readonly suffix: string; readonly bounds: ReceiverBounds }[] {
	const uMid = (bounds.uMin + bounds.uMax) / 2;
	const vMid = (bounds.vMin + bounds.vMax) / 2;
	if (mode === 'binary-u')
		return [
			{ suffix: 'u0', bounds: { ...bounds, uMax: uMid } },
			{ suffix: 'u1', bounds: { ...bounds, uMin: uMid } },
		];
	if (mode === 'binary-v')
		return [
			{ suffix: 'v0', bounds: { ...bounds, vMax: vMid } },
			{ suffix: 'v1', bounds: { ...bounds, vMin: vMid } },
		];
	return [
		{ suffix: 'q0', bounds: { uMin: bounds.uMin, uMax: uMid, vMin: bounds.vMin, vMax: vMid } },
		{ suffix: 'q1', bounds: { uMin: uMid, uMax: bounds.uMax, vMin: bounds.vMin, vMax: vMid } },
		{ suffix: 'q2', bounds: { uMin: bounds.uMin, uMax: uMid, vMin: vMid, vMax: bounds.vMax } },
		{ suffix: 'q3', bounds: { uMin: uMid, uMax: bounds.uMax, vMin: vMid, vMax: bounds.vMax } },
	];
}

/** Less than this is no surface, as in the clipper. */
const LEAST_AREA_M2 = 1e-12;

function splitCell(
	cell: ReceiverCell,
	mode: 'quad' | 'binary-u' | 'binary-v',
	source: CoverageSource,
): { readonly children: ReceiverCell[]; readonly areaReconciliationErrorM2: number } {
	const children: ReceiverCell[] = [];
	const layout = childLayout(cell.bounds, mode);
	const parentChartArea = polygonArea(cell.polygon);
	for (const entry of layout) {
		const clipped = clipPolygonToRect(cell.polygon, entry.bounds);
		const chartArea = polygonArea(clipped);
		if (!(chartArea > 1e-14)) continue;
		const polygon = clipped;
		const area = measureCellArea(polygon, entry.bounds, source);
		// Clipping along a slant leaves areas made of rounding error, which no patch overlaps.
		if (!(area.coveredAreaM2 > LEAST_AREA_M2)) continue;
		const areaShare = parentChartArea > 0 ? chartArea / parentChartArea : 0;
		const childId = `${cell.cellId}:${entry.suffix}`;
		children.push({
			cellId: childId,
			measureLeafId: cell.measureLeafId,
			baseCellId: cell.baseCellId,
			domainKey: cell.domainKey,
			occurrencePath: cell.occurrencePath,
			meshRevision: cell.meshRevision,
			side: cell.side,
			component: cell.component,
			chart: cell.chart,
			chartKey: cell.chartKey,
			barrierGroup: cell.barrierGroup,
			bounds: entry.bounds,
			polygon,
			chartAreaScaleM2: cell.chartAreaScaleM2,
			geometricAreaM2: area.geometricAreaM2,
			coveredAreaM2: area.coveredAreaM2,
			supportErrorM2: cell.supportErrorM2 * areaShare,
			coverageErrorM2: area.coverageErrorM2,
			coverageMethod: area.method,
			coverageStatus: 'supported',
			parentCellId: cell.cellId,
			childCellIds: EMPTY_CHILD_IDS,
			depth: cell.depth + 1,
			isLeaf: true,
			centroidChart: polygonCentroid(polygon),
			connectedComponentId: '',
			boundary: true,
		});
	}
	const coveredSum = children.reduce((sum, child) => sum + child.coveredAreaM2, 0);
	const allowed =
		cell.coverageErrorM2 + children.reduce((sum, child) => sum + child.coverageErrorM2, 0);
	const diff = Math.abs(cell.coveredAreaM2 - coveredSum);
	const areaReconciliationErrorM2 = Math.max(0, diff - allowed);
	return { children, areaReconciliationErrorM2 };
}

function refinedPartitionGeneration(parent: string, splitIds: readonly string[]): string {
	let ha = 0x811c9dc5;
	let hb = 0x9e3779b9;
	const feed = (value: string): void => {
		for (let i = 0; i < value.length; i++) {
			const code = value.charCodeAt(i);
			ha = Math.imul(ha ^ code, 0x01000193) >>> 0;
			hb = Math.imul(hb ^ code, 0x85ebca6b) >>> 0;
		}
	};
	feed(parent);
	feed('\u0000');
	for (const id of splitIds) {
		feed(id);
		feed('\u0000');
	}
	return `g4-receiver-partition/v1:${ha.toString(16).padStart(8, '0')}${hb.toString(16).padStart(8, '0')}`;
}

type RefinedMeshBuild = {
	readonly cells: readonly ReceiverCell[];
	readonly meta: MeshBuildMeta;
	readonly areaErrorM2: number;
	readonly finish: (mesh: ReceiverMesh) => ReceiverRefineResult;
};

export function refineReceiverMesh(
	mesh: ReceiverMesh,
	requests: readonly ReceiverRefineRequest[],
	options: ReceiverRefineOptions = {},
): ReceiverRefineResult {
	const planned = drainSteps(refineReceiverMeshSteps(mesh, requests, options));
	if ('ok' in planned) return planned;
	return planned.finish(
		drainSteps(meshFromCellsSteps(planned.cells, planned.meta, planned.areaErrorM2)),
	);
}

/** The same refinement on the slice clock; `null` when cancelled. */
export async function refineReceiverMeshCooperative(
	mesh: ReceiverMesh,
	requests: readonly ReceiverRefineRequest[],
	options: ReceiverRefineOptions,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<ReceiverRefineResult | null> {
	const planned = await runCooperativeSteps(
		refineReceiverMeshSteps(mesh, requests, options),
		clock,
		shouldStop,
	);
	if (!planned) return null;
	if ('ok' in planned.value) return planned.value;
	const { cells, meta, areaErrorM2 } = planned.value;
	const built = await runCooperativeSteps(
		meshFromCellsSteps(cells, meta, areaErrorM2),
		clock,
		shouldStop,
	);
	return built ? planned.value.finish(built.value) : null;
}

function* refineReceiverMeshSteps(
	mesh: ReceiverMesh,
	requests: readonly ReceiverRefineRequest[],
	options: ReceiverRefineOptions,
): Generator<void, ReceiverRefineResult | RefinedMeshBuild, void> {
	const runtime = REGISTERED_MESHES.get(mesh);
	if (!runtime)
		return {
			ok: false,
			reason: 'unregistered-mesh',
			message: 'Receiver mesh refinement requires a mesh created by createReceiverMesh.',
		};
	const maxDepth = options.maxDepth ?? Math.max(mesh.maxDepth + 8, 12);
	const maxLiveCells = options.maxLiveCells ?? Number.MAX_SAFE_INTEGER;
	const maxWork = options.maxWork ?? Number.MAX_SAFE_INTEGER;
	const leaves = new Map<string, ReceiverCell>();
	for (const cell of mesh.cells) if (cell.isLeaf) leaves.set(cell.cellId, cell);
	yield;
	const neighborsOf = receiverNeighbors(mesh);
	const splitModeByCell = new Map<string, 'quad' | 'binary-u' | 'binary-v'>();
	const rejected: { cellId: string; reason: string }[] = [];
	let plannedWork = 0;
	const childCountForMode = (mode: 'quad' | 'binary-u' | 'binary-v'): number =>
		mode === 'quad' ? 4 : 2;
	yield;
	for (const request of requests) {
		yield;
		const cell = leaves.get(request.cellId);
		if (!cell) {
			rejected.push({ cellId: request.cellId, reason: 'not-a-leaf' });
			continue;
		}
		if (splitModeByCell.has(cell.cellId)) continue;
		const mode = request.mode ?? 'quad';
		if (cell.depth + 1 > maxDepth) {
			rejected.push({ cellId: cell.cellId, reason: 'max-depth' });
			continue;
		}
		// 2:1 closure: any coarser neighbour must also split.
		const closure = new Set<string>([cell.cellId]);
		const closureMode = new Map<string, 'quad' | 'binary-u' | 'binary-v'>([[cell.cellId, mode]]);
		const queue: string[] = [cell.cellId];
		let closureValid = true;
		let closureReason = '';
		while (queue.length > 0 && closureValid) {
			const currentId = queue.shift()!;
			const current = leaves.get(currentId);
			if (!current) continue;
			for (const neighborId of neighborsOf(currentId)) {
				const neighbor = leaves.get(neighborId);
				if (!neighbor) continue;
				if (splitModeByCell.has(neighborId) || closure.has(neighborId)) continue;
				if (neighbor.depth >= current.depth) continue;
				if (neighbor.depth + 1 > maxDepth) {
					closureValid = false;
					closureReason = 'max-depth';
					break;
				}
				closure.add(neighborId);
				closureMode.set(neighborId, closureMode.get(currentId) ?? 'quad');
				queue.push(neighborId);
			}
		}
		if (!closureValid) {
			rejected.push({ cellId: cell.cellId, reason: closureReason });
			continue;
		}
		let addedWork = 0;
		for (const id of closure) addedWork += childCountForMode(closureMode.get(id) ?? mode);
		let liveAfter = leaves.size;
		for (const existingId of splitModeByCell.keys()) {
			if (leaves.has(existingId))
				liveAfter = liveAfter - 1 + childCountForMode(splitModeByCell.get(existingId)!);
		}
		for (const id of closure) {
			if (!splitModeByCell.has(id))
				liveAfter = liveAfter - 1 + childCountForMode(closureMode.get(id)!);
		}
		if (plannedWork + addedWork > maxWork) {
			rejected.push({ cellId: cell.cellId, reason: 'max-work' });
			continue;
		}
		if (liveAfter > maxLiveCells) {
			rejected.push({ cellId: cell.cellId, reason: 'max-live-cells' });
			continue;
		}
		for (const id of closure) splitModeByCell.set(id, closureMode.get(id)!);
		plannedWork += addedWork;
	}
	if (splitModeByCell.size === 0) {
		return {
			ok: true,
			mesh,
			splitCellIds: [],
			closureCellIds: [],
			rejected: Object.freeze(rejected),
			work: 0,
			createdCells: 0,
		};
	}
	const originalSplit = new Set(requests.map((request) => request.cellId));
	const cellsById = new Map<string, ReceiverCell>();
	for (const cell of mesh.cells) cellsById.set(cell.cellId, cell);
	const created: ReceiverCell[] = [];
	let areaReconciliationErrorM2 = 0;
	const splitIds = [...splitModeByCell.keys()].sort();
	yield;
	for (const cellId of splitIds) {
		yield;
		const parent = leaves.get(cellId);
		if (!parent) continue;
		const mode = splitModeByCell.get(cellId)!;
		const source = coverageSourceForCell(runtime, parent);
		const { children, areaReconciliationErrorM2: reconciliation } = splitCell(parent, mode, source);
		areaReconciliationErrorM2 += reconciliation;
		const updatedParent: ReceiverCell = {
			...parent,
			isLeaf: false,
			childCellIds: children.map((child) => child.cellId),
		};
		cellsById.set(parent.cellId, updatedParent);
		for (const child of children) {
			cellsById.set(child.cellId, child);
			created.push(child);
		}
	}
	yield;
	// Deterministic cell order, whatever the refinement order was.
	const allCells = yield* sortedSteps([...cellsById.values()], (a, b) =>
		a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0,
	);
	yield;
	const nextPartitionGeneration = refinedPartitionGeneration(mesh.partitionGeneration, splitIds);
	const closureCellIds = splitIds.filter((id) => !originalSplit.has(id));
	return {
		cells: allCells,
		meta: {
			partitionGeneration: nextPartitionGeneration,
			coverageRevision: mesh.coverageRevision,
			contactRevision: mesh.contactRevision,
			excludedLeafIds: mesh.excludedLeafIds,
			provedSeamMap: runtime.provedSeams,
			sourceByBaseCellId: runtime.sourceByBaseCellId,
		},
		areaErrorM2: areaReconciliationErrorM2,
		finish: (refined) => ({
			ok: true,
			mesh: refined,
			splitCellIds: Object.freeze(splitIds),
			closureCellIds: Object.freeze(closureCellIds),
			rejected: Object.freeze(rejected),
			work: plannedWork,
			createdCells: created.length,
		}),
	};
}

/** `domainLeafOf` of each of these, in small steps. */
export function* domainLeavesOfSteps(
	cells: readonly ReceiverCell[],
): Generator<void, DomainLeaf[], void> {
	const leaves: DomainLeaf[] = [];
	for (const cell of cells) {
		leaves.push(domainLeafOf(cell));
		if (leaves.length % DOMAIN_STEP_LEAVES === 0) yield;
	}
	return leaves;
}

const DOMAIN_LEAVES = new WeakMap<ReceiverCell, DomainLeaf>();

/** A cell as the domain knows it. The same cell always gives the same leaf, checked once. */
export function domainLeafOf(cell: ReceiverCell): DomainLeaf {
	let leaf = DOMAIN_LEAVES.get(cell);
	if (!leaf) {
		leaf = freezeDomainLeaf({
			leafId: cell.cellId,
			domainKey: cell.domainKey,
			occurrencePath: cell.occurrencePath,
			meshRevision: cell.meshRevision,
			side: cell.side,
			component: cell.component,
			chart: cell.chart,
			bounds: cell.bounds,
			geometricAreaM2: cell.geometricAreaM2,
			coveredAreaM2: cell.coveredAreaM2,
			supportErrorM2: cell.supportErrorM2,
			coverageStatus: cell.coverageStatus,
		});
		DOMAIN_LEAVES.set(cell, leaf);
	}
	return leaf;
}

export function receiverMeshLeaves(mesh: ReceiverMesh): readonly ReceiverCell[] {
	return mesh.cells.filter((cell) => cell.isLeaf);
}

export function receiverCellById(mesh: ReceiverMesh, cellId: string): ReceiverCell | null {
	return mesh.cells.find((cell) => cell.cellId === cellId) ?? null;
}

export function receiverMeshTotalCoveredArea(mesh: ReceiverMesh, componentId?: string): number {
	let total = 0;
	for (const cell of mesh.cells) {
		if (!cell.isLeaf) continue;
		if (componentId !== undefined && cell.connectedComponentId !== componentId) continue;
		total += cell.coveredAreaM2;
	}
	return total;
}

export function receiverCellContainsPoint(cell: ReceiverCell, u: number, v: number): boolean {
	if (
		u < cell.bounds.uMin ||
		u >= cell.bounds.uMax ||
		v < cell.bounds.vMin ||
		v >= cell.bounds.vMax
	)
		return false;
	let inside = false;
	const poly = cell.polygon;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const a = poly[j]!;
		const b = poly[i]!;
		const intersects =
			a[1] > v !== b[1] > v && u < ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0];
		if (intersects) inside = !inside;
	}
	return inside;
}

export type ReceiverCellCoverageInfo = {
	readonly coverageMethod: 'exact-clip' | 'bounded-quadrature';
	readonly coveragePolygons: readonly Polygon2[] | null;
	readonly coverageFraction: number;
	readonly coverageErrorM2: number;
	readonly geometricAreaM2: number;
	readonly coveredAreaM2: number;
};

/** Exact coverage mask, or bounded-quadrature metadata, for integration overlap maps. */
export function receiverCellCoverageInfo(
	mesh: ReceiverMesh,
	cellId: string,
): ReceiverCellCoverageInfo | null {
	const runtime = REGISTERED_MESHES.get(mesh);
	if (!runtime) return null;
	const cell = runtimeCellById(runtime, cellId);
	if (!cell) return null;
	const source = runtime.sourceByBaseCellId.get(cell.baseCellId);
	if (!source)
		return freezeContract({
			coverageMethod: 'exact-clip' as const,
			coveragePolygons: null,
			coverageFraction: 1,
			coverageErrorM2: cell.coverageErrorM2,
			geometricAreaM2: cell.geometricAreaM2,
			coveredAreaM2: cell.coveredAreaM2,
		});
	if (source.kind === 'polygons')
		return freezeContract({
			coverageMethod: 'exact-clip' as const,
			coveragePolygons: source.polygons,
			coverageFraction: cell.geometricAreaM2 > 0 ? cell.coveredAreaM2 / cell.geometricAreaM2 : 0,
			coverageErrorM2: 0,
			geometricAreaM2: cell.geometricAreaM2,
			coveredAreaM2: cell.coveredAreaM2,
		});
	if (source.kind === 'quadrature')
		return freezeContract({
			coverageMethod: 'bounded-quadrature' as const,
			coveragePolygons: null,
			coverageFraction: cell.geometricAreaM2 > 0 ? cell.coveredAreaM2 / cell.geometricAreaM2 : 0,
			coverageErrorM2: cell.coverageErrorM2,
			geometricAreaM2: cell.geometricAreaM2,
			coveredAreaM2: cell.coveredAreaM2,
		});
	return freezeContract({
		coverageMethod: 'exact-clip' as const,
		coveragePolygons: null,
		coverageFraction: 1,
		coverageErrorM2: cell.coverageErrorM2,
		geometricAreaM2: cell.geometricAreaM2,
		coveredAreaM2: cell.coveredAreaM2,
	});
}

/** A triangle of a cell that carries surface, and how much of its area does. */
export type CoveredTriangle = {
	readonly corners: readonly [Point2, Point2, Point2];
	readonly chartArea: number;
};

/** The part of a cell that is surface. A cell can be cut by an edge, a contact or an alpha mask. */
export function receiverCellCoveredTriangles(
	mesh: ReceiverMesh,
	cell: ReceiverCell,
): readonly CoveredTriangle[] {
	const triangles: CoveredTriangle[] = [];
	const fan = (polygon: Polygon2, share: number) => {
		for (let i = 1; i + 1 < polygon.length; i++) {
			const corners = [polygon[0]!, polygon[i]!, polygon[i + 1]!] as const;
			const [o, a, b] = corners;
			const twice = Math.abs((a[0] - o[0]) * (b[1] - o[1]) - (b[0] - o[0]) * (a[1] - o[1]));
			triangles.push({ corners, chartArea: (share * twice) / 2 });
		}
	};
	const source = REGISTERED_MESHES.get(mesh)?.sourceByBaseCellId.get(cell.baseCellId);
	if (source?.kind === 'polygons') {
		for (const piece of clipCoveragePolygonsToFootprint(cell.polygon, source.polygons))
			fan(piece, 1);
	} else if (source?.kind === 'quadrature') {
		classifyQuadrature(cell.bounds, source, 0, (rect, share) => fan(chartRectPolygon(rect), share));
	} else fan(cell.polygon, 1);
	return triangles;
}

export function receiverLeafChartKey(leaf: DomainLeaf): string {
	return chartKeyOfLeaf(leaf);
}
