/**
 * G4 Stage 6b WS8 · support of a mostly regular receiver chart.
 *
 * The WS6 support forest cuts every receiver cell along a tile grid and keeps the
 * fragments. That matters where coverage is irregular: contact cuts, authored
 * edges, alpha cutouts. A fully covered rectangle is its own support, so this
 * keeps such cells as they are, with a small grid that finds them, and an
 * explicit index over only the irregular cells and the cells they touch.
 *
 * Results match the explicit forest. A point well inside a regular cell has one
 * owner. A point near an irregular cell is settled by the kept index. A point
 * within `EDGE_SLACK` of a regular edge is settled by an explicit index built for
 * the few cells it touches, so ties break by the same rules. Only beside a corner,
 * within nanometres of it and on an edge, may the owner differ: there the explicit
 * index's choice depends on how it triangulated each fragment, and any cell that
 * touches the corner is a valid owner.
 */
import { createChartBoxIndex } from './chart-box-index';
import { polygonArea, rectArea, type ChartBox } from './chart-geometry';
import type { ReceiverCell } from './receiver-coverage';
import {
	createSupportForest,
	createSupportForestSteps,
	type RestrictionFragment,
	type SupportFaceInput,
	type SupportForestContext,
} from './receiver-support-forest';
import {
	createSupportIndex,
	createSupportIndexSteps,
	registerRegularSupportIndex,
	WS6_SUPPORT_INDEX_VERSION,
	type SupportIndex,
	type SupportIndexLeaf,
	type SupportIndexQuery,
	type SupportIndexResolution,
} from './support-index';
import { encodeCanonicalTuple } from './contract';
import type { SurfaceAddress } from './surface-address';

/** Wider than every tolerance of the explicit index, in chart units. */
const EDGE_SLACK = 1e-7;

/** A whole, certainly covered rectangle on a planar chart. */
export function isRegularCell(cell: ReceiverCell, hasCoverageSource: boolean): boolean {
	const { bounds, polygon } = cell;
	if (
		hasCoverageSource ||
		cell.chart.kind !== 's1-chart' ||
		cell.coverageMethod !== 'exact-clip' ||
		cell.coverageErrorM2 !== 0 ||
		cell.supportErrorM2 !== 0 ||
		polygon.length !== 4
	)
		return false;
	for (const [u, v] of polygon)
		if ((u !== bounds.uMin && u !== bounds.uMax) || (v !== bounds.vMin && v !== bounds.vMax))
			return false;
	const area = rectArea(bounds);
	return (
		area > 0 &&
		Math.abs(polygonArea(polygon) - area) <= 1e-9 * area &&
		Math.abs(cell.coveredAreaM2 - area * cell.chartAreaScaleM2) <= 1e-9 * cell.coveredAreaM2
	);
}

const faceOf = (cell: ReceiverCell): SupportFaceInput => ({
	pieceId: cell.cellId,
	triangleIndex: 0,
	pieceIndex: 0,
	polygon: cell.polygon,
	barrierGroup: cell.barrierGroup,
});

const boxOfCell = ({ bounds }: ReceiverCell): ChartBox => ({
	minU: bounds.uMin,
	maxU: bounds.uMax,
	minV: bounds.vMin,
	maxV: bounds.vMax,
});

/** Fragments to restrict onto patches, and the receiver cell of each. */
export type SupportRestriction = {
	readonly fragments: readonly RestrictionFragment[];
	readonly cellIdOf: ReadonlyMap<string, string>;
};

/** The leaves of an explicit index as restriction fragments, for the cells `keep` accepts. */
export function explicitRestriction(
	index: SupportIndex,
	keep: (cellId: string) => boolean = () => true,
): SupportRestriction {
	const fragments: RestrictionFragment[] = [];
	const cellIdOf = new Map<string, string>();
	for (const leaf of index.listLeaves()) {
		const cellId = leaf.pieces[0]!.pieceId;
		if (!keep(cellId)) continue;
		cellIdOf.set(leaf.measureLeafId, cellId);
		fragments.push({
			fragmentId: leaf.measureLeafId,
			isLeaf: true,
			triangles: leaf.triangles,
			areaM2: leaf.areaM2,
			uncertainAreaM2: leaf.uncertainAreaM2,
		});
	}
	return { fragments, cellIdOf };
}

export type RegularSupport = {
	readonly index: SupportIndex;
	restriction(): SupportRestriction;
	/** The explicit index over the irregular cells and what they touch. */
	readonly irregular: SupportIndex | null;
	/** Memory of the grid; the irregular part is counted by its owner. */
	readonly gridBytes: number;
};

/** Index a chart, or null when two of its cells overlap or its irregular part is refused. */
export function* regularSupportSteps(
	context: SupportForestContext,
	cells: readonly ReceiverCell[],
	meshPartition: string,
	hasCoverageSource: (cell: ReceiverCell) => boolean = () => false,
	irregularFaces: (cell: ReceiverCell) => readonly SupportFaceInput[] | null = () => null,
): Generator<void, RegularSupport | null, void> {
	const grid = createChartBoxIndex(cells.map(boxOfCell));
	yield;
	const isIrregular = new Uint8Array(cells.length);
	const explicitCells = new Set<number>();
	for (let i = 0; i < cells.length; i++) {
		if (i % 256 === 255) yield;
		const a = cells[i]!.bounds;
		const near = grid.query(boxOfCell(cells[i]!), EDGE_SLACK);
		for (const j of near) {
			if (j <= i) continue;
			const b = cells[j]!.bounds;
			const overlap =
				Math.max(0, Math.min(a.uMax, b.uMax) - Math.max(a.uMin, b.uMin)) *
				Math.max(0, Math.min(a.vMax, b.vMax) - Math.max(a.vMin, b.vMin));
			if (overlap * context.frame.worldAreaJacobian > 1e-9) return null;
		}
		if (isRegularCell(cells[i]!, hasCoverageSource(cells[i]!))) continue;
		isIrregular[i] = 1;
		for (const j of near) explicitCells.add(j);
	}
	let irregular: RegularSupport['irregular'] = null;
	if (explicitCells.size > 0) {
		const faces: SupportFaceInput[] = [];
		for (const at of explicitCells) {
			const built = isIrregular[at] ? irregularFaces(cells[at]!) : [faceOf(cells[at]!)];
			if (!built) return null;
			faces.push(...built);
			yield;
		}
		const forest = yield* createSupportForestSteps(context, faces);
		if (!forest.ok) return null;
		const built = yield* createSupportIndexSteps(forest.forest);
		if (!built.ok) return null;
		irregular = built.index;
	}
	const partitionGeneration = encodeCanonicalTuple([
		'g4-regular-support/v1',
		meshPartition,
		cells[0]!.chartKey,
		context.barrierGroup,
	]);
	const pitch = context.basePitchM;
	const leafOf = (cell: ReceiverCell): SupportIndexLeaf => {
		const { uMin, uMax, vMin, vMax } = cell.bounds;
		const i = Math.floor(uMin / pitch);
		const j = Math.floor(vMin / pitch);
		return Object.freeze({
			measureLeafId: cell.cellId,
			cellId: cell.cellId,
			fragmentId: cell.cellId,
			partitionGeneration,
			domainKey: context.domainKey,
			occurrencePath: context.occurrencePath,
			meshRevision: context.meshRevision,
			side: context.side,
			component: context.component,
			chartId: context.chartId,
			barrierGroup: context.barrierGroup,
			level: 0,
			i,
			j,
			rootI: i,
			rootJ: j,
			childPath: [],
			rect: cell.bounds,
			triangles: [
				[
					[uMin, vMin],
					[uMax, vMin],
					[uMax, vMax],
				],
				[
					[uMin, vMin],
					[uMax, vMax],
					[uMin, vMax],
				],
			],
			areaM2: cell.coveredAreaM2,
			uncertainAreaM2: 0,
			centroidChart: cell.centroidChart,
			pieces: [{ pieceId: cell.cellId, triangleIndex: 0, pieceIndex: 0 }],
		} satisfies SupportIndexLeaf);
	};
	const refuse = (
		reason: Extract<SupportIndexResolution, { ok: false }>['reason'],
		message: string,
	): SupportIndexResolution => ({ ok: false, reason, message });

	const resolvePoint = (query: SupportIndexQuery): SupportIndexResolution => {
		const point = query?.pointChart;
		if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite))
			return refuse('invalid-query', 'Support index query requires a finite chart point.');
		if (
			query.expectedPartitionGeneration !== undefined &&
			query.expectedPartitionGeneration !== partitionGeneration
		)
			return refuse(
				'stale-partition-generation',
				`Expected partition generation ${query.expectedPartitionGeneration}, got ${partitionGeneration}.`,
			);
		for (const field of [
			'domainKey',
			'occurrencePath',
			'meshRevision',
			'side',
			'component',
		] as const)
			if (query[field] !== undefined && query[field] !== context[field])
				return refuse('context-mismatch', 'Query context does not match this support index.');
		const [u, v] = point as [number, number];
		const near = grid.query({ minU: u, maxU: u, minV: v, maxV: v }, EDGE_SLACK);
		if (near.length === 0)
			return refuse('outside-domain-support', 'Point lies outside certified support coverage.');
		if (near.some((at) => isIrregular[at])) {
			const { expectedPartitionGeneration: _checked, ...rest } = query;
			return irregular!.resolvePoint(rest);
		}
		const cell = cells[near[0]!]!;
		const { uMin, uMax, vMin, vMax } = cell.bounds;
		if (
			near.length === 1 &&
			u > uMin + EDGE_SLACK &&
			u < uMax - EDGE_SLACK &&
			v > vMin + EDGE_SLACK &&
			v < vMax - EDGE_SLACK
		) {
			if (
				(query.pieceId !== undefined && query.pieceId !== cell.cellId) ||
				(query.triangleIndex !== undefined && query.triangleIndex !== 0)
			)
				return refuse('owner-mismatch', 'Actual hit owner does not match the resolved leaf piece.');
			return {
				ok: true,
				leaf: leafOf(cell),
				measureLeafId: cell.cellId,
				cellId: cell.cellId,
				coverage: 'half-open-edge',
				ownerTie: false,
			};
		}
		return resolveAtEdge(near, query);
	};

	/** The explicit index over the cells at this edge or corner. */
	const resolveAtEdge = (
		near: readonly number[],
		query: SupportIndexQuery,
	): SupportIndexResolution => {
		const forest = createSupportForest(
			context,
			near.map((at) => faceOf(cells[at]!)),
		);
		if (!forest.ok) return refuse('outside-domain-support', forest.message);
		const index = createSupportIndex(forest.forest);
		if (!index.ok) return refuse('outside-domain-support', index.message);
		const { expectedPartitionGeneration: _checked, ...rest } = query;
		const resolved = index.index.resolvePoint(rest);
		if (!resolved.ok) return resolved;
		const owner = near.find((at) => cells[at]!.cellId === resolved.leaf.pieces[0]!.pieceId)!;
		const cell = cells[owner]!;
		return { ...resolved, leaf: leafOf(cell), measureLeafId: cell.cellId, cellId: cell.cellId };
	};

	const listLeaves = (): readonly SupportIndexLeaf[] => [
		...cells.filter((_, at) => !isIrregular[at]).map(leafOf),
		...(irregular?.listLeaves() ?? []).filter((leaf) => isIrregularId(leaf.pieces[0]!.pieceId)),
	];
	const irregularIds = new Set(cells.filter((_, at) => isIrregular[at]).map((cell) => cell.cellId));
	const isIrregularId = (cellId: string) => irregularIds.has(cellId);
	let leavesById: ReadonlyMap<string, SupportIndexLeaf> | null = null;
	const index: SupportIndex = Object.freeze({
		contract: WS6_SUPPORT_INDEX_VERSION,
		context,
		partitionGeneration,
		leafCount:
			irregularIds.size === 0
				? cells.length
				: cells.length -
					irregularIds.size +
					explicitRestriction(irregular!, isIrregularId).fragments.length,
		listLeaves,
		getLeaf: (measureLeafId: string) => {
			leavesById ??= new Map(listLeaves().map((leaf) => [leaf.measureLeafId, leaf]));
			return leavesById.get(measureLeafId) ?? null;
		},
		resolvePoint,
		resolveSurfaceAddress: (
			address: unknown,
			options?: { readonly expectedPartitionGeneration?: string },
		) => {
			const at = address as Partial<SurfaceAddress> | null;
			if (!at || typeof at !== 'object' || !at.chart)
				return refuse('invalid-surface-address', 'Surface address must be an object with a chart.');
			if (at.chart.kind !== 's1-chart')
				return refuse(
					'context-mismatch',
					'Triangle-barycentric address chart disagrees with this support index.',
				);
			return resolvePoint({
				pointChart: [at.chart.u, at.chart.v],
				...(options?.expectedPartitionGeneration
					? { expectedPartitionGeneration: options.expectedPartitionGeneration }
					: {}),
				...(at.occurrencePath !== undefined ? { occurrencePath: at.occurrencePath } : {}),
				...(at.meshRevision !== undefined ? { meshRevision: at.meshRevision } : {}),
				...(at.side !== undefined ? { side: at.side } : {}),
				...(at.component !== undefined ? { component: at.component } : {}),
			});
		},
	});
	registerRegularSupportIndex(index);
	const restriction = (): SupportRestriction => {
		const own = irregular
			? explicitRestriction(irregular, isIrregularId)
			: { fragments: [], cellIdOf: new Map<string, string>() };
		const cellIdOf = new Map(own.cellIdOf);
		const fragments = [...own.fragments];
		for (let at = 0; at < cells.length; at++) {
			if (isIrregular[at]) continue;
			const cell = cells[at]!;
			cellIdOf.set(cell.cellId, cell.cellId);
			fragments.push({
				fragmentId: cell.cellId,
				isLeaf: true,
				triangles: [cell.polygon],
				areaM2: cell.coveredAreaM2,
				uncertainAreaM2: 0,
			});
		}
		return { fragments, cellIdOf };
	};
	return {
		index,
		restriction,
		irregular,
		gridBytes:
			grid.bytes + isIrregular.byteLength + 8 * cells.length + 64 * irregularIds.size + 1024,
	};
}
