/**
 * G4 Stage 2b · conservative footprint/RHS integration and fine/coarse transfer.
 *
 * One reconstructed field is integrated over display footprints and RHS
 * response patches with overlap areas A_jC:
 *   P_j(v) = Σ_C A_jC v_C / A_j.
 * Both area margins are checked. Masked coverage uses exact triple polygon
 * intersections; bounded-quadrature cells carry conservative overlap
 * intervals and area uncertainty instead of silently assuming zero error.
 * Products are restricted per cell before footprint averaging, so
 * `Σ A_jC (f_C g_C) / A_j` is never replaced by a product of averages.
 * Footprints span chart seams only through matched pieces, avoiding a
 * nearest-patch bounce step; a nearest-cell control is retained as an
 * explicit non-conservative comparison. Fine/coarse transfer uses the same
 * overlap map for restriction and conservative prolongation.
 */
import { compareCodeUnits, freezeContract } from './contract';
import {
	clipPolygonByConvex,
	intersectPolygonsArea,
	isSimplePolygon,
	polygonArea,
	polygonBox,
	polygonContainsPointHalfOpen,
	separatedBoxes,
	triangulatePolygon,
	type Point2,
	type Polygon2,
} from './chart-geometry';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
import { receiverCellCoverageInfo } from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import type { SliceClock } from '../optics/cooperative';
import type { SurfaceSide } from './surface-address';

const AREA_REL_TOL = 1e-9;
const AREA_ABS_TOL = 1e-11;

function areaTolerance(area: number): number {
	return Math.max(AREA_ABS_TOL, AREA_REL_TOL * Math.max(1, area));
}

function isPositiveFinite(value: number): boolean {
	return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteVector(value: unknown): value is readonly number[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
	);
}

function zeroVector(dimension: number): number[] {
	return new Array<number>(dimension).fill(0);
}

export type FootprintOwnership = {
	readonly domainKey?: string;
	readonly occurrencePath?: string;
	readonly side?: SurfaceSide;
	readonly component?: string;
	readonly barrierGroup?: string;
};

export type FootprintPiece = {
	readonly chartKey: string;
	readonly chartAreaScaleM2: number;
	readonly polygon: Polygon2;
	readonly ownership?: FootprintOwnership;
};

export type ReceiverFootprint = {
	readonly footprintId: string;
	readonly pieces: readonly FootprintPiece[];
	readonly declaredAreaM2?: number;
};

export type FootprintIntegrationOptions = {
	/** Accept footprints that extend beyond receiver coverage; uncovered area contributes zero. */
	readonly allowUncoveredArea?: boolean;
	/** Accept footprints that intentionally overlap each other on receiver cells. */
	readonly allowFootprintOverlap?: boolean;
	/** Require footprints to tile every receiver cell exactly (column margin equality). */
	readonly requireFullCellCoverage?: boolean;
	/** Optional hard limit on total overlap area uncertainty for bounded quadrature cells. */
	readonly maxAreaUncertaintyM2?: number;
	/** Allow provisional fields (default false: integration requires a complete publication). */
	readonly allowProvisional?: boolean;
};

export type FootprintFieldContribution = {
	readonly cellId: string;
	readonly overlapAreaM2: number;
	readonly overlapAreaLowerM2: number;
	readonly overlapAreaUpperM2: number;
	readonly overlapAreaErrorBoundM2: number;
	readonly weight: number;
};

export type FootprintFieldResult = {
	readonly footprintId: string;
	readonly areaM2: number;
	readonly coveredAreaM2: number;
	readonly uncoveredAreaM2: number;
	readonly areaUncertaintyM2: number;
	readonly rowAreaMarginErrorM2: number;
	readonly contributions: readonly FootprintFieldContribution[];
	readonly value: readonly number[];
	readonly integratedFlux: readonly number[];
};

export type FootprintIntegrationDiagnostics = {
	readonly maxRowAreaMarginErrorM2: number;
	readonly maxColumnOverflowM2: number;
	readonly maxColumnUndercoverageM2: number;
	readonly totalAreaUncertaintyM2: number;
	readonly fieldTotalFlux: readonly number[];
	readonly footprintTotalFlux: readonly number[];
	readonly totalFluxRelativeError: readonly number[] | null;
};

export type FootprintIntegrationResult = {
	readonly contract: 'g4-footprint-integration/v1';
	readonly dimension: number;
	readonly fieldStatus: 'measured' | 'provisional';
	readonly footprints: readonly FootprintFieldResult[];
	readonly cellCoveredAreaM2: Readonly<Record<string, number>>;
	readonly diagnostics: FootprintIntegrationDiagnostics;
};

export type FootprintIntegrationOutcome =
	| { readonly ok: true; readonly result: FootprintIntegrationResult }
	| { readonly ok: false; readonly reason: string; readonly message: string };

type InternalContribution = {
	readonly cellId: string;
	overlapAreaM2: number;
	overlapAreaLowerM2: number;
	overlapAreaUpperM2: number;
	overlapAreaErrorBoundM2: number;
};

type InternalFootprint = {
	readonly footprintId: string;
	readonly areaM2: number;
	readonly contributions: readonly InternalContribution[];
	readonly coveredAreaM2: number;
	readonly areaUncertaintyM2: number;
	readonly rowAreaMarginSignedM2: number;
};

type InternalOverlapResult =
	| {
			readonly ok: true;
			readonly footprints: readonly InternalFootprint[];
			readonly cellCoveredAreaM2: Readonly<Record<string, number>>;
			readonly maxColumnOverflowM2: number;
			readonly maxColumnUndercoverageM2: number;
			readonly totalAreaUncertaintyM2: number;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

type NormalizedFootprint = {
	readonly footprintId: string;
	readonly areaM2: number;
	readonly pieces: readonly {
		readonly chartKey: string;
		readonly chartAreaScaleM2: number;
		readonly polygon: Polygon2;
		readonly ownership?: FootprintOwnership;
		readonly areaM2: number;
	}[];
};

function fail(
	reason: string,
	message: string,
): { readonly ok: false; readonly reason: string; readonly message: string } {
	return { ok: false, reason, message };
}

function validateFootprints(
	footprints: readonly ReceiverFootprint[],
):
	| { readonly ok: true; readonly list: readonly NormalizedFootprint[] }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	if (!Array.isArray(footprints) || footprints.length === 0)
		return fail('empty-footprints', 'Integration requires at least one footprint.');
	const seenIds = new Set<string>();
	const list: NormalizedFootprint[] = [];
	for (const footprint of [...footprints].sort((a, b) =>
		compareCodeUnits(a.footprintId, b.footprintId),
	)) {
		if (typeof footprint.footprintId !== 'string' || footprint.footprintId.length === 0)
			return fail('invalid-footprint', 'Footprint id must be nonempty.');
		if (seenIds.has(footprint.footprintId))
			return fail('duplicate-footprint', `Duplicate footprint ${footprint.footprintId}.`);
		seenIds.add(footprint.footprintId);
		if (!Array.isArray(footprint.pieces) || footprint.pieces.length === 0)
			return fail('empty-footprint-pieces', `Footprint ${footprint.footprintId} needs pieces.`);
		const pieces: {
			chartKey: string;
			chartAreaScaleM2: number;
			polygon: Polygon2;
			ownership?: FootprintOwnership;
			areaM2: number;
		}[] = [];
		let area = 0;
		for (const piece of footprint.pieces) {
			if (typeof piece.chartKey !== 'string' || piece.chartKey.length === 0)
				return fail(
					'invalid-footprint-piece',
					`Footprint ${footprint.footprintId} piece needs a chart key.`,
				);
			if (!isPositiveFinite(piece.chartAreaScaleM2))
				return fail(
					'invalid-chart-scale',
					`Footprint ${footprint.footprintId} piece needs a positive chart area scale.`,
				);
			if (!piece.polygon || piece.polygon.length < 3)
				return fail(
					'invalid-footprint-piece',
					`Footprint ${footprint.footprintId} piece polygon is missing.`,
				);
			if (!isSimplePolygon(piece.polygon))
				return fail(
					'invalid-footprint-piece',
					`Footprint ${footprint.footprintId} piece polygon must be simple.`,
				);
			const chartArea = polygonArea(piece.polygon);
			if (!(chartArea > 0))
				return fail(
					'empty-footprint-piece',
					`Footprint ${footprint.footprintId} piece has zero area.`,
				);
			const pieceArea = chartArea * piece.chartAreaScaleM2;
			pieces.push({
				chartKey: piece.chartKey,
				chartAreaScaleM2: piece.chartAreaScaleM2,
				polygon: piece.polygon,
				...(piece.ownership ? { ownership: piece.ownership } : {}),
				areaM2: pieceArea,
			});
			area += pieceArea;
		}
		for (let i = 0; i < pieces.length; i++) {
			for (let j = i + 1; j < pieces.length; j++) {
				if (pieces[i]!.chartKey !== pieces[j]!.chartKey) continue;
				const overlap = intersectPolygonsArea(pieces[i]!.polygon, pieces[j]!.polygon);
				const minChart = Math.min(polygonArea(pieces[i]!.polygon), polygonArea(pieces[j]!.polygon));
				if (overlap > areaTolerance(minChart))
					return fail(
						'overlapping-footprint-pieces',
						`Footprint ${footprint.footprintId} has overlapping pieces in chart ${pieces[i]!.chartKey}.`,
					);
			}
		}
		if (footprint.declaredAreaM2 !== undefined) {
			if (
				!isPositiveFinite(footprint.declaredAreaM2) ||
				Math.abs(footprint.declaredAreaM2 - area) > areaTolerance(area)
			)
				return fail(
					'footprint-declared-area-mismatch',
					`Footprint ${footprint.footprintId} declared area ${footprint.declaredAreaM2} disagrees with piece area ${area}.`,
				);
		}
		list.push({ footprintId: footprint.footprintId, areaM2: area, pieces });
	}
	return { ok: true, list };
}

function ownershipMatches(cell: ReceiverCell, ownership: FootprintOwnership | undefined): boolean {
	if (!ownership) return true;
	if (ownership.domainKey !== undefined && ownership.domainKey !== cell.domainKey) return false;
	if (ownership.occurrencePath !== undefined && ownership.occurrencePath !== cell.occurrencePath)
		return false;
	if (ownership.side !== undefined && ownership.side !== cell.side) return false;
	if (ownership.component !== undefined && ownership.component !== cell.component) return false;
	if (ownership.barrierGroup !== undefined && ownership.barrierGroup !== cell.barrierGroup)
		return false;
	return true;
}

function triangleMaskIntersectionArea(
	subject: Polygon2,
	clip: Polygon2,
	masks: readonly Polygon2[],
): number {
	const subjectTriangles = triangulatePolygon(subject);
	const clipTriangles = triangulatePolygon(clip);
	const maskTriangles = masks.map((mask) => triangulatePolygon(mask));
	let total = 0;
	for (const ta of subjectTriangles) {
		for (const tb of clipTriangles) {
			const pair = clipPolygonByConvex(ta, tb);
			if (pair.length < 3) continue;
			for (const triangles of maskTriangles) {
				for (const tm of triangles) {
					const triple = clipPolygonByConvex(pair, tm);
					if (triple.length >= 3) total += polygonArea(triple);
				}
			}
		}
	}
	return total;
}

function computeOverlapForPiece(
	piece: {
		readonly chartKey: string;
		readonly chartAreaScaleM2: number;
		readonly polygon: Polygon2;
	},
	cell: ReceiverCell,
	mesh: ReceiverMesh,
):
	| {
			readonly ok: true;
			readonly overlapAreaM2: number;
			readonly lowerM2: number;
			readonly upperM2: number;
			readonly errorBoundM2: number;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	if (piece.chartKey !== cell.chartKey) {
		return {
			ok: true,
			overlapAreaM2: 0,
			lowerM2: 0,
			upperM2: 0,
			errorBoundM2: 0,
		};
	}
	if (
		Math.abs(piece.chartAreaScaleM2 - cell.chartAreaScaleM2) >
		1e-9 * Math.max(1, piece.chartAreaScaleM2, cell.chartAreaScaleM2)
	)
		return fail(
			'chart-scale-mismatch',
			`Footprint chart scale ${piece.chartAreaScaleM2} disagrees with cell ${cell.cellId} scale ${cell.chartAreaScaleM2}.`,
		);
	const coverage = receiverCellCoverageInfo(mesh, cell.cellId);
	const scale = cell.chartAreaScaleM2;
	if (coverage && coverage.coveragePolygons && coverage.coveragePolygons.length > 0) {
		const chartArea = triangleMaskIntersectionArea(
			piece.polygon,
			cell.polygon,
			coverage.coveragePolygons,
		);
		const worldArea = chartArea * scale;
		return {
			ok: true,
			overlapAreaM2: worldArea,
			lowerM2: worldArea,
			upperM2: worldArea,
			errorBoundM2: 0,
		};
	}
	if (coverage && coverage.coverageMethod === 'bounded-quadrature') {
		const intersection = Math.max(
			0,
			Math.min(
				polygonArea(cell.polygon) * scale,
				intersectPolygonsArea(piece.polygon, cell.polygon) * scale,
			),
		);
		const geometric = coverage.geometricAreaM2;
		const covered = coverage.coveredAreaM2;
		const error = Math.max(0, coverage.coverageErrorM2);
		if (!(geometric > 0) || intersection <= 0)
			return { ok: true, overlapAreaM2: 0, lowerM2: 0, upperM2: 0, errorBoundM2: 0 };
		const lowerCovered = Math.max(0, covered - error);
		const upperCovered = Math.min(geometric, covered + error);
		const estimate = (intersection / geometric) * covered;
		const lower = Math.max(0, Math.min(intersection, lowerCovered - (geometric - intersection)));
		const upper = Math.max(lower, Math.min(intersection, upperCovered));
		const point = Math.max(lower, Math.min(upper, estimate));
		return {
			ok: true,
			overlapAreaM2: point,
			lowerM2: lower,
			upperM2: upper,
			errorBoundM2: Math.max(point - lower, upper - point),
		};
	}
	const area = intersectPolygonsArea(piece.polygon, cell.polygon) * scale;
	return {
		ok: true,
		overlapAreaM2: area,
		lowerM2: area,
		upperM2: area,
		errorBoundM2: 0,
	};
}

const sameChartScale = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, a, b);

function collectFootprintOverlaps(input: {
	readonly mesh: ReceiverMesh;
	readonly leaves: readonly ReceiverCell[];
	readonly footprints: readonly NormalizedFootprint[];
	readonly options: FootprintIntegrationOptions;
}): InternalOverlapResult {
	const { mesh, leaves, footprints, options } = input;
	const columnSums = new Map<string, number>();
	const columnErrors = new Map<string, number>();
	const leafById = new Map<string, ReceiverCell>();
	for (const leaf of leaves) {
		columnSums.set(leaf.cellId, 0);
		columnErrors.set(leaf.cellId, 0);
		leafById.set(leaf.cellId, leaf);
	}
	const internalFootprints: InternalFootprint[] = [];
	let totalAreaUncertaintyM2 = 0;
	for (const footprint of footprints) {
		const byCell = new Map<string, InternalContribution>();
		for (const cell of leaves) {
			for (const piece of footprint.pieces) {
				if (piece.chartKey !== cell.chartKey) continue;
				if (!ownershipMatches(cell, piece.ownership)) continue;
				// Stage 6a · exact rejection: strictly separated chart boxes clip to
				// nothing in every overlap branch, so the pair contributes no entry.
				// A scale disagreement still reaches the refusing overlap below.
				if (
					separatedBoxes(polygonBox(piece.polygon), polygonBox(cell.polygon)) &&
					sameChartScale(piece.chartAreaScaleM2, cell.chartAreaScaleM2)
				)
					continue;
				const overlap = computeOverlapForPiece(piece, cell, mesh);
				if (!overlap.ok) return overlap;
				if (overlap.overlapAreaM2 <= 0 && overlap.errorBoundM2 <= 0) continue;
				const existing = byCell.get(cell.cellId);
				if (existing) {
					existing.overlapAreaM2 += overlap.overlapAreaM2;
					existing.overlapAreaLowerM2 += overlap.lowerM2;
					existing.overlapAreaUpperM2 += overlap.upperM2;
					existing.overlapAreaErrorBoundM2 += overlap.errorBoundM2;
				} else {
					byCell.set(cell.cellId, {
						cellId: cell.cellId,
						overlapAreaM2: overlap.overlapAreaM2,
						overlapAreaLowerM2: overlap.lowerM2,
						overlapAreaUpperM2: overlap.upperM2,
						overlapAreaErrorBoundM2: overlap.errorBoundM2,
					});
				}
			}
		}
		const contributions = [...byCell.values()].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
		const componentIds = new Set<string>();
		for (const entry of contributions) {
			const leaf = leafById.get(entry.cellId);
			if (leaf) componentIds.add(leaf.connectedComponentId);
		}
		if (componentIds.size > 1)
			return fail(
				'footprint-spans-components',
				`Footprint ${footprint.footprintId} spans disconnected receiver components.`,
			);
		const covered = contributions.reduce((sum, entry) => sum + entry.overlapAreaM2, 0);
		const uncertainty = contributions.reduce(
			(sum, entry) => sum + entry.overlapAreaErrorBoundM2,
			0,
		);
		const tolerance = areaTolerance(footprint.areaM2);
		const margin = covered - footprint.areaM2;
		if (margin > tolerance + uncertainty)
			return fail(
				'footprint-overlap-exceeds-area',
				`Footprint ${footprint.footprintId} overlap area ${covered} exceeds footprint area ${footprint.areaM2}.`,
			);
		if (margin < -(tolerance + uncertainty) && options.allowUncoveredArea !== true)
			return fail(
				'footprint-coverage-mismatch',
				`Footprint ${footprint.footprintId} covers ${covered} of ${footprint.areaM2} m² (uncovered ${footprint.areaM2 - covered}).`,
			);
		totalAreaUncertaintyM2 += uncertainty;
		internalFootprints.push({
			footprintId: footprint.footprintId,
			areaM2: footprint.areaM2,
			contributions,
			coveredAreaM2: covered,
			areaUncertaintyM2: uncertainty,
			rowAreaMarginSignedM2: margin,
		});
		for (const entry of contributions) {
			columnSums.set(entry.cellId, (columnSums.get(entry.cellId) ?? 0) + entry.overlapAreaM2);
			columnErrors.set(
				entry.cellId,
				(columnErrors.get(entry.cellId) ?? 0) + entry.overlapAreaErrorBoundM2,
			);
		}
	}
	if (
		options.maxAreaUncertaintyM2 !== undefined &&
		totalAreaUncertaintyM2 > options.maxAreaUncertaintyM2
	)
		return fail(
			'area-uncertainty-exceeds-limit',
			`Total footprint overlap area uncertainty ${totalAreaUncertaintyM2} exceeds limit ${options.maxAreaUncertaintyM2}.`,
		);
	const cellCoveredAreaM2: Record<string, number> = {};
	let maxColumnOverflowM2 = 0;
	let maxColumnUndercoverageM2 = 0;
	for (const cell of leaves) {
		const sum = columnSums.get(cell.cellId) ?? 0;
		const error = columnErrors.get(cell.cellId) ?? 0;
		const overflow = Math.max(0, sum - cell.coveredAreaM2);
		const undercoverage = Math.max(0, cell.coveredAreaM2 - sum);
		maxColumnOverflowM2 = Math.max(maxColumnOverflowM2, overflow);
		maxColumnUndercoverageM2 = Math.max(maxColumnUndercoverageM2, undercoverage);
		const tolerance = areaTolerance(cell.coveredAreaM2);
		if (overflow > tolerance + error && options.allowFootprintOverlap !== true)
			return fail(
				'column-area-margin-overflow',
				`Footprint overlaps exceed cell ${cell.cellId} covered area by ${overflow} m².`,
			);
		if (
			options.requireFullCellCoverage === true &&
			Math.abs(sum - cell.coveredAreaM2) > tolerance + error
		)
			return fail(
				'column-area-undercoverage',
				`Footprints cover ${sum} of cell ${cell.cellId} area ${cell.coveredAreaM2} m².`,
			);
		cellCoveredAreaM2[cell.cellId] = sum;
	}
	return {
		ok: true,
		footprints: internalFootprints,
		cellCoveredAreaM2,
		maxColumnOverflowM2,
		maxColumnUndercoverageM2,
		totalAreaUncertaintyM2,
	};
}

function validateFieldForMesh(input: {
	readonly mesh: ReceiverMesh;
	readonly field: ReconstructedReceiverField;
	readonly options: FootprintIntegrationOptions;
}):
	| {
			readonly ok: true;
			readonly leaves: readonly ReceiverCell[];
			readonly dimension: number;
			readonly valuesByCell: ReadonlyMap<string, readonly number[]>;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	const { mesh, field, options } = input;
	if (field.status !== 'measured' && field.status !== 'provisional')
		return fail(
			'invalid-field-status',
			'Reconstructed field status must be measured or provisional.',
		);
	if (field.status === 'provisional' && options.allowProvisional !== true)
		return fail(
			'provisional-field-not-permitted',
			'Reconstructed field is provisional; allowProvisional is required.',
		);
	if (!Number.isInteger(field.dimension) || field.dimension <= 0)
		return fail('invalid-field-dimension', 'Reconstructed field dimension must be positive.');
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	if (leaves.length === 0)
		return fail('empty-mesh', 'Footprint integration requires receiver cells.');
	const fieldIds = new Set(field.cellIds);
	if (fieldIds.size !== leaves.length || field.cellIds.length !== leaves.length)
		return fail(
			'field-mesh-cell-count',
			'Reconstructed field cell count disagrees with receiver leaves.',
		);
	const valuesByCell = new Map<string, readonly number[]>();
	for (const leaf of leaves) {
		if (!fieldIds.has(leaf.cellId))
			return fail(
				'field-missing-cell',
				`Reconstructed field is missing receiver cell ${leaf.cellId}.`,
			);
		const cell = field.cells[leaf.cellId];
		if (!cell)
			return fail(
				'field-missing-cell',
				`Reconstructed field is missing receiver cell ${leaf.cellId}.`,
			);
		if (
			Math.abs(cell.coveredAreaM2 - leaf.coveredAreaM2) >
			areaTolerance(Math.max(cell.coveredAreaM2, leaf.coveredAreaM2))
		)
			return fail(
				'field-covered-area-mismatch',
				`Reconstructed cell ${leaf.cellId} area disagrees with receiver mesh.`,
			);
		if (!isFiniteVector(cell.combinedValues) || cell.combinedValues.length !== field.dimension)
			return fail('invalid-field-value', `Reconstructed cell ${leaf.cellId} values are invalid.`);
		valuesByCell.set(leaf.cellId, cell.combinedValues);
	}
	return { ok: true, leaves, dimension: field.dimension, valuesByCell };
}

function computeTotalFlux(
	leaves: readonly ReceiverCell[],
	valuesByCell: ReadonlyMap<string, readonly number[]>,
	dimension: number,
): number[] {
	const total = zeroVector(dimension);
	for (const leaf of leaves) {
		const values = valuesByCell.get(leaf.cellId)!;
		for (let channel = 0; channel < dimension; channel++)
			total[channel] = total[channel]! + leaf.coveredAreaM2 * values[channel]!;
	}
	return total;
}

function relativeErrors(numerator: readonly number[], denominator: readonly number[]): number[] {
	return numerator.map((value, channel) => {
		const denom = denominator[channel]!;
		return Math.abs(value - denom) / Math.max(1e-30, Math.abs(denom));
	});
}

export function integrateReconstructedFieldFootprints(input: {
	readonly mesh: ReceiverMesh;
	readonly field: ReconstructedReceiverField;
	readonly footprints: readonly ReceiverFootprint[];
	readonly options?: FootprintIntegrationOptions;
}): FootprintIntegrationOutcome {
	const options = input.options ?? {};
	const footprintRes = validateFootprints(input.footprints);
	if (!footprintRes.ok) return footprintRes;
	const fieldRes = validateFieldForMesh({
		mesh: input.mesh,
		field: input.field,
		options,
	});
	if (!fieldRes.ok) return fieldRes;
	const overlapRes = collectFootprintOverlaps({
		mesh: input.mesh,
		leaves: fieldRes.leaves,
		footprints: footprintRes.list,
		options,
	});
	if (!overlapRes.ok) return overlapRes;
	const dimension = fieldRes.dimension;
	const footprints: FootprintFieldResult[] = [];
	const footprintTotalFlux = zeroVector(dimension);
	for (const footprint of overlapRes.footprints) {
		const integratedFlux = zeroVector(dimension);
		const contributions: FootprintFieldContribution[] = [];
		for (const contribution of footprint.contributions) {
			const values = fieldRes.valuesByCell.get(contribution.cellId)!;
			for (let channel = 0; channel < dimension; channel++)
				integratedFlux[channel] =
					integratedFlux[channel]! + contribution.overlapAreaM2 * values[channel]!;
			contributions.push({
				cellId: contribution.cellId,
				overlapAreaM2: contribution.overlapAreaM2,
				overlapAreaLowerM2: contribution.overlapAreaLowerM2,
				overlapAreaUpperM2: contribution.overlapAreaUpperM2,
				overlapAreaErrorBoundM2: contribution.overlapAreaErrorBoundM2,
				weight: contribution.overlapAreaM2 / footprint.areaM2,
			});
		}
		const value = integratedFlux.map((flux) => flux / footprint.areaM2);
		for (let channel = 0; channel < dimension; channel++)
			footprintTotalFlux[channel] = footprintTotalFlux[channel]! + integratedFlux[channel]!;
		footprints.push({
			footprintId: footprint.footprintId,
			areaM2: footprint.areaM2,
			coveredAreaM2: footprint.coveredAreaM2,
			uncoveredAreaM2: Math.max(0, footprint.areaM2 - footprint.coveredAreaM2),
			areaUncertaintyM2: footprint.areaUncertaintyM2,
			rowAreaMarginErrorM2: Math.abs(footprint.rowAreaMarginSignedM2),
			contributions,
			value,
			integratedFlux,
		});
	}
	const fieldTotalFlux = computeTotalFlux(fieldRes.leaves, fieldRes.valuesByCell, dimension);
	const fullCoverageConservation =
		options.requireFullCellCoverage === true && options.allowFootprintOverlap !== true;
	const maxRowAreaMarginErrorM2 = footprints.reduce(
		(max, footprint) => Math.max(max, footprint.rowAreaMarginErrorM2),
		0,
	);
	return {
		ok: true,
		result: freezeContract({
			contract: 'g4-footprint-integration/v1' as const,
			dimension,
			fieldStatus: input.field.status,
			footprints,
			cellCoveredAreaM2: overlapRes.cellCoveredAreaM2,
			diagnostics: {
				maxRowAreaMarginErrorM2,
				maxColumnOverflowM2: overlapRes.maxColumnOverflowM2,
				maxColumnUndercoverageM2: overlapRes.maxColumnUndercoverageM2,
				totalAreaUncertaintyM2: overlapRes.totalAreaUncertaintyM2,
				fieldTotalFlux,
				footprintTotalFlux,
				totalFluxRelativeError: fullCoverageConservation
					? relativeErrors(footprintTotalFlux, fieldTotalFlux)
					: null,
			},
		}),
	};
}

export type RhsFootprintProductResult = {
	readonly footprintId: string;
	readonly areaM2: number;
	readonly coveredAreaM2: number;
	readonly areaUncertaintyM2: number;
	readonly contributions: readonly FootprintFieldContribution[];
	readonly fieldMean: readonly number[];
	readonly responseMean: readonly number[];
	readonly meanProduct: readonly number[];
	readonly productOfAverages: readonly number[];
	readonly restrictionDifference: readonly number[];
	readonly integratedProduct: readonly number[];
};

export type RhsFootprintProductIntegrationResult = {
	readonly contract: 'g4-rhs-product-integration/v1';
	readonly dimension: number;
	readonly fieldStatus: 'measured' | 'provisional';
	readonly footprints: readonly RhsFootprintProductResult[];
	readonly cellCoveredAreaM2: Readonly<Record<string, number>>;
	readonly diagnostics: FootprintIntegrationDiagnostics & {
		readonly fieldTotalProductFlux: readonly number[];
		readonly footprintTotalProductFlux: readonly number[];
		readonly productFluxRelativeError: readonly number[] | null;
	};
};

export type RhsFootprintProductOutcome =
	| { readonly ok: true; readonly result: RhsFootprintProductIntegrationResult }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * RHS product integration of the one reconstructed field. The response vector
 * is supplied per receiver cell; elementwise products are formed per cell and
 * then area-weighted, never from a product of separately averaged fields.
 */
export function integrateReconstructedRhsProducts(input: {
	readonly mesh: ReceiverMesh;
	readonly field: ReconstructedReceiverField;
	readonly footprints: readonly ReceiverFootprint[];
	readonly responseByCell: Readonly<Record<string, readonly number[]>>;
	readonly options?: FootprintIntegrationOptions;
}): RhsFootprintProductOutcome {
	const options = input.options ?? {};
	const footprintRes = validateFootprints(input.footprints);
	if (!footprintRes.ok) return footprintRes;
	const fieldRes = validateFieldForMesh({
		mesh: input.mesh,
		field: input.field,
		options,
	});
	if (!fieldRes.ok) return fieldRes;
	const dimension = fieldRes.dimension;
	const responseByCell = new Map<string, readonly number[]>();
	for (const leaf of fieldRes.leaves) {
		const response = input.responseByCell[leaf.cellId];
		if (!isFiniteVector(response) || response.length !== dimension)
			return fail(
				'invalid-rhs-response',
				`RHS response for cell ${leaf.cellId} must be a finite ${dimension}-vector.`,
			);
		responseByCell.set(leaf.cellId, response);
	}
	const overlapRes = collectFootprintOverlaps({
		mesh: input.mesh,
		leaves: fieldRes.leaves,
		footprints: footprintRes.list,
		options,
	});
	if (!overlapRes.ok) return overlapRes;
	const footprints: RhsFootprintProductResult[] = [];
	const footprintTotalProductFlux = zeroVector(dimension);
	for (const footprint of overlapRes.footprints) {
		const fieldMean = zeroVector(dimension);
		const responseMean = zeroVector(dimension);
		const meanProduct = zeroVector(dimension);
		const integratedProduct = zeroVector(dimension);
		const contributions: FootprintFieldContribution[] = [];
		for (const contribution of footprint.contributions) {
			const fieldValues = fieldRes.valuesByCell.get(contribution.cellId)!;
			const responseValues = responseByCell.get(contribution.cellId)!;
			const weight = contribution.overlapAreaM2 / footprint.areaM2;
			for (let channel = 0; channel < dimension; channel++) {
				const f = fieldValues[channel]!;
				const g = responseValues[channel]!;
				fieldMean[channel] = fieldMean[channel]! + weight * f;
				responseMean[channel] = responseMean[channel]! + weight * g;
				meanProduct[channel] = meanProduct[channel]! + weight * f * g;
				integratedProduct[channel] =
					integratedProduct[channel]! + contribution.overlapAreaM2 * f * g;
			}
			contributions.push({
				cellId: contribution.cellId,
				overlapAreaM2: contribution.overlapAreaM2,
				overlapAreaLowerM2: contribution.overlapAreaLowerM2,
				overlapAreaUpperM2: contribution.overlapAreaUpperM2,
				overlapAreaErrorBoundM2: contribution.overlapAreaErrorBoundM2,
				weight,
			});
		}
		const productOfAverages = fieldMean.map((value, channel) => value * responseMean[channel]!);
		const restrictionDifference = meanProduct.map(
			(value, channel) => value - productOfAverages[channel]!,
		);
		for (let channel = 0; channel < dimension; channel++)
			footprintTotalProductFlux[channel] =
				footprintTotalProductFlux[channel]! + integratedProduct[channel]!;
		footprints.push({
			footprintId: footprint.footprintId,
			areaM2: footprint.areaM2,
			coveredAreaM2: footprint.coveredAreaM2,
			areaUncertaintyM2: footprint.areaUncertaintyM2,
			contributions,
			fieldMean,
			responseMean,
			meanProduct,
			productOfAverages,
			restrictionDifference,
			integratedProduct,
		});
	}
	const fieldTotalFlux = computeTotalFlux(fieldRes.leaves, fieldRes.valuesByCell, dimension);
	const fieldProductMap = new Map<string, readonly number[]>();
	for (const leaf of fieldRes.leaves) {
		const fieldValues = fieldRes.valuesByCell.get(leaf.cellId)!;
		const responseValues = responseByCell.get(leaf.cellId)!;
		fieldProductMap.set(
			leaf.cellId,
			fieldValues.map((value, channel) => value * responseValues[channel]!),
		);
	}
	const fieldTotalProductFlux = computeTotalFlux(fieldRes.leaves, fieldProductMap, dimension);
	const footprintFieldTotalFlux = zeroVector(dimension);
	for (const footprint of footprints) {
		for (let channel = 0; channel < dimension; channel++)
			footprintFieldTotalFlux[channel] =
				footprintFieldTotalFlux[channel]! + footprint.areaM2 * footprint.fieldMean[channel]!;
	}
	const fullCoverageConservation =
		options.requireFullCellCoverage === true && options.allowFootprintOverlap !== true;
	const maxRowAreaMarginErrorM2 = footprints.reduce(
		(max, footprint) => Math.max(max, Math.abs(footprint.coveredAreaM2 - footprint.areaM2)),
		0,
	);
	return {
		ok: true,
		result: freezeContract({
			contract: 'g4-rhs-product-integration/v1' as const,
			dimension,
			fieldStatus: input.field.status,
			footprints,
			cellCoveredAreaM2: overlapRes.cellCoveredAreaM2,
			diagnostics: {
				maxRowAreaMarginErrorM2,
				maxColumnOverflowM2: overlapRes.maxColumnOverflowM2,
				maxColumnUndercoverageM2: overlapRes.maxColumnUndercoverageM2,
				totalAreaUncertaintyM2: overlapRes.totalAreaUncertaintyM2,
				fieldTotalFlux,
				footprintTotalFlux: footprintFieldTotalFlux,
				totalFluxRelativeError: fullCoverageConservation
					? relativeErrors(footprintFieldTotalFlux, fieldTotalFlux)
					: null,
				fieldTotalProductFlux,
				footprintTotalProductFlux,
				productFluxRelativeError: fullCoverageConservation
					? relativeErrors(footprintTotalProductFlux, fieldTotalProductFlux)
					: null,
			},
		}),
	};
}

function cancelledIntegration(): {
	readonly ok: false;
	readonly reason: string;
	readonly message: string;
} {
	return fail('cancelled', 'Cooperative footprint integration cancelled.');
}

async function validateFootprintsCooperative(
	footprints: readonly ReceiverFootprint[],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<
	| { readonly ok: true; readonly list: readonly NormalizedFootprint[] }
	| { readonly ok: false; readonly reason: string; readonly message: string }
> {
	if (!Array.isArray(footprints) || footprints.length === 0)
		return fail('empty-footprints', 'Integration requires at least one footprint.');
	const seenIds = new Set<string>();
	const list: NormalizedFootprint[] = [];
	const sorted = [...footprints].sort((a, b) => compareCodeUnits(a.footprintId, b.footprintId));
	for (let fi = 0; fi < sorted.length; fi++) {
		if (fi > 0 && (fi % 32 === 0 || clock.shouldYield()) && !(await clock.checkpoint(shouldStop)))
			return cancelledIntegration();
		const footprint = sorted[fi]!;
		if (typeof footprint.footprintId !== 'string' || footprint.footprintId.length === 0)
			return fail('invalid-footprint', 'Footprint id must be nonempty.');
		if (seenIds.has(footprint.footprintId))
			return fail('duplicate-footprint', `Duplicate footprint ${footprint.footprintId}.`);
		seenIds.add(footprint.footprintId);
		if (!Array.isArray(footprint.pieces) || footprint.pieces.length === 0)
			return fail('empty-footprint-pieces', `Footprint ${footprint.footprintId} needs pieces.`);
		const pieces: {
			chartKey: string;
			chartAreaScaleM2: number;
			polygon: Polygon2;
			ownership?: FootprintOwnership;
			areaM2: number;
		}[] = [];
		let area = 0;
		for (const piece of footprint.pieces) {
			if (typeof piece.chartKey !== 'string' || piece.chartKey.length === 0)
				return fail(
					'invalid-footprint-piece',
					`Footprint ${footprint.footprintId} piece needs a chart key.`,
				);
			if (!isPositiveFinite(piece.chartAreaScaleM2))
				return fail(
					'invalid-chart-scale',
					`Footprint ${footprint.footprintId} piece needs a positive chart area scale.`,
				);
			if (!piece.polygon || piece.polygon.length < 3)
				return fail(
					'invalid-footprint-piece',
					`Footprint ${footprint.footprintId} piece polygon is missing.`,
				);
			if (!isSimplePolygon(piece.polygon))
				return fail(
					'invalid-footprint-piece',
					`Footprint ${footprint.footprintId} piece polygon must be simple.`,
				);
			const chartArea = polygonArea(piece.polygon);
			if (!(chartArea > 0))
				return fail(
					'empty-footprint-piece',
					`Footprint ${footprint.footprintId} piece has zero area.`,
				);
			const pieceArea = chartArea * piece.chartAreaScaleM2;
			pieces.push({
				chartKey: piece.chartKey,
				chartAreaScaleM2: piece.chartAreaScaleM2,
				polygon: piece.polygon,
				...(piece.ownership ? { ownership: piece.ownership } : {}),
				areaM2: pieceArea,
			});
			area += pieceArea;
		}
		for (let i = 0; i < pieces.length; i++) {
			for (let j = i + 1; j < pieces.length; j++) {
				if (pieces[i]!.chartKey !== pieces[j]!.chartKey) continue;
				const overlap = intersectPolygonsArea(pieces[i]!.polygon, pieces[j]!.polygon);
				const minChart = Math.min(polygonArea(pieces[i]!.polygon), polygonArea(pieces[j]!.polygon));
				if (overlap > areaTolerance(minChart))
					return fail(
						'overlapping-footprint-pieces',
						`Footprint ${footprint.footprintId} has overlapping pieces in chart ${pieces[i]!.chartKey}.`,
					);
			}
		}
		if (footprint.declaredAreaM2 !== undefined) {
			if (
				!isPositiveFinite(footprint.declaredAreaM2) ||
				Math.abs(footprint.declaredAreaM2 - area) > areaTolerance(area)
			)
				return fail(
					'footprint-declared-area-mismatch',
					`Footprint ${footprint.footprintId} declared area ${footprint.declaredAreaM2} disagrees with piece area ${area}.`,
				);
		}
		list.push({ footprintId: footprint.footprintId, areaM2: area, pieces });
	}
	return { ok: true, list };
}

async function collectFootprintOverlapsCooperative(
	input: {
		readonly mesh: ReceiverMesh;
		readonly leaves: readonly ReceiverCell[];
		readonly footprints: readonly NormalizedFootprint[];
		readonly options: FootprintIntegrationOptions;
	},
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<InternalOverlapResult> {
	const { mesh, leaves, footprints, options } = input;
	const columnSums = new Map<string, number>();
	const columnErrors = new Map<string, number>();
	const leafById = new Map<string, ReceiverCell>();
	for (let i = 0; i < leaves.length; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop)))
			return cancelledIntegration();
		const leaf = leaves[i]!;
		columnSums.set(leaf.cellId, 0);
		columnErrors.set(leaf.cellId, 0);
		leafById.set(leaf.cellId, leaf);
	}
	const leavesByChart = new Map<string, ReceiverCell[]>();
	for (const leaf of leaves) {
		const group = leavesByChart.get(leaf.chartKey);
		if (group) group.push(leaf);
		else leavesByChart.set(leaf.chartKey, [leaf]);
	}
	const internalFootprints: InternalFootprint[] = [];
	let totalAreaUncertaintyM2 = 0;
	for (let fi = 0; fi < footprints.length; fi++) {
		if (fi > 0 && (fi % 8 === 0 || clock.shouldYield()) && !(await clock.checkpoint(shouldStop)))
			return cancelledIntegration();
		const footprint = footprints[fi]!;
		const byCell = new Map<string, InternalContribution>();
		for (const piece of footprint.pieces) {
			const chartLeaves = leavesByChart.get(piece.chartKey);
			if (!chartLeaves) continue;
			const pieceBox = polygonBox(piece.polygon);
			for (let li = 0; li < chartLeaves.length; li++) {
				if (
					li > 0 &&
					li % 256 === 0 &&
					clock.shouldYield() &&
					!(await clock.checkpoint(shouldStop))
				)
					return cancelledIntegration();
				const cell = chartLeaves[li]!;
				if (!ownershipMatches(cell, piece.ownership)) continue;
				if (
					separatedBoxes(pieceBox, polygonBox(cell.polygon)) &&
					sameChartScale(piece.chartAreaScaleM2, cell.chartAreaScaleM2)
				)
					continue;
				const overlap = computeOverlapForPiece(piece, cell, mesh);
				if (!overlap.ok) return overlap;
				if (overlap.overlapAreaM2 <= 0 && overlap.errorBoundM2 <= 0) continue;
				const existing = byCell.get(cell.cellId);
				if (existing) {
					existing.overlapAreaM2 += overlap.overlapAreaM2;
					existing.overlapAreaLowerM2 += overlap.lowerM2;
					existing.overlapAreaUpperM2 += overlap.upperM2;
					existing.overlapAreaErrorBoundM2 += overlap.errorBoundM2;
				} else {
					byCell.set(cell.cellId, {
						cellId: cell.cellId,
						overlapAreaM2: overlap.overlapAreaM2,
						overlapAreaLowerM2: overlap.lowerM2,
						overlapAreaUpperM2: overlap.upperM2,
						overlapAreaErrorBoundM2: overlap.errorBoundM2,
					});
				}
			}
		}
		const contributions = [...byCell.values()].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
		const componentIds = new Set<string>();
		for (const entry of contributions) {
			const leaf = leafById.get(entry.cellId);
			if (leaf) componentIds.add(leaf.connectedComponentId);
		}
		if (componentIds.size > 1)
			return fail(
				'footprint-spans-components',
				`Footprint ${footprint.footprintId} spans disconnected receiver components.`,
			);
		const covered = contributions.reduce((sum, entry) => sum + entry.overlapAreaM2, 0);
		const uncertainty = contributions.reduce(
			(sum, entry) => sum + entry.overlapAreaErrorBoundM2,
			0,
		);
		const tolerance = areaTolerance(footprint.areaM2);
		const margin = covered - footprint.areaM2;
		if (margin > tolerance + uncertainty)
			return fail(
				'footprint-overlap-exceeds-area',
				`Footprint ${footprint.footprintId} overlap area ${covered} exceeds footprint area ${footprint.areaM2}.`,
			);
		if (margin < -(tolerance + uncertainty) && options.allowUncoveredArea !== true)
			return fail(
				'footprint-coverage-mismatch',
				`Footprint ${footprint.footprintId} covers ${covered} of ${footprint.areaM2} m² (uncovered ${footprint.areaM2 - covered}).`,
			);
		totalAreaUncertaintyM2 += uncertainty;
		internalFootprints.push({
			footprintId: footprint.footprintId,
			areaM2: footprint.areaM2,
			contributions,
			coveredAreaM2: covered,
			areaUncertaintyM2: uncertainty,
			rowAreaMarginSignedM2: margin,
		});
		for (const entry of contributions) {
			columnSums.set(entry.cellId, (columnSums.get(entry.cellId) ?? 0) + entry.overlapAreaM2);
			columnErrors.set(
				entry.cellId,
				(columnErrors.get(entry.cellId) ?? 0) + entry.overlapAreaErrorBoundM2,
			);
		}
	}
	if (
		options.maxAreaUncertaintyM2 !== undefined &&
		totalAreaUncertaintyM2 > options.maxAreaUncertaintyM2
	)
		return fail(
			'area-uncertainty-exceeds-limit',
			`Total footprint overlap area uncertainty ${totalAreaUncertaintyM2} exceeds limit ${options.maxAreaUncertaintyM2}.`,
		);
	const cellCoveredAreaM2: Record<string, number> = {};
	let maxColumnOverflowM2 = 0;
	let maxColumnUndercoverageM2 = 0;
	for (let i = 0; i < leaves.length; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop)))
			return cancelledIntegration();
		const cell = leaves[i]!;
		const sum = columnSums.get(cell.cellId) ?? 0;
		const error = columnErrors.get(cell.cellId) ?? 0;
		const overflow = Math.max(0, sum - cell.coveredAreaM2);
		const undercoverage = Math.max(0, cell.coveredAreaM2 - sum);
		maxColumnOverflowM2 = Math.max(maxColumnOverflowM2, overflow);
		maxColumnUndercoverageM2 = Math.max(maxColumnUndercoverageM2, undercoverage);
		const tolerance = areaTolerance(cell.coveredAreaM2);
		if (overflow > tolerance + error && options.allowFootprintOverlap !== true)
			return fail(
				'column-area-margin-overflow',
				`Footprint overlaps exceed cell ${cell.cellId} covered area by ${overflow} m².`,
			);
		if (
			options.requireFullCellCoverage === true &&
			Math.abs(sum - cell.coveredAreaM2) > tolerance + error
		)
			return fail(
				'column-area-undercoverage',
				`Footprints cover ${sum} of cell ${cell.cellId} area ${cell.coveredAreaM2} m².`,
			);
		cellCoveredAreaM2[cell.cellId] = sum;
	}
	return {
		ok: true,
		footprints: internalFootprints,
		cellCoveredAreaM2,
		maxColumnOverflowM2,
		maxColumnUndercoverageM2,
		totalAreaUncertaintyM2,
	};
}

/**
 * WS5/C20 cooperative RHS product integration. Cursor-slices footprint
 * validation, overlap collection (indexed by chartKey with identical results),
 * and product accumulation across `clock` checkpoints.
 */
export async function integrateReconstructedRhsProductsCooperative(
	input: Parameters<typeof integrateReconstructedRhsProducts>[0],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<RhsFootprintProductOutcome> {
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) return cancelledIntegration();
	const options = input.options ?? {};
	const footprintRes = await validateFootprintsCooperative(input.footprints, clock, shouldStop);
	if (!footprintRes.ok) return footprintRes;
	const fieldRes = validateFieldForMesh({
		mesh: input.mesh,
		field: input.field,
		options,
	});
	if (!fieldRes.ok) return fieldRes;
	const dimension = fieldRes.dimension;
	const responseByCell = new Map<string, readonly number[]>();
	for (let i = 0; i < fieldRes.leaves.length; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop)))
			return cancelledIntegration();
		const leaf = fieldRes.leaves[i]!;
		const response = input.responseByCell[leaf.cellId];
		if (!isFiniteVector(response) || response.length !== dimension)
			return fail(
				'invalid-rhs-response',
				`RHS response for cell ${leaf.cellId} must be a finite ${dimension}-vector.`,
			);
		responseByCell.set(leaf.cellId, response);
	}
	const overlapRes = await collectFootprintOverlapsCooperative(
		{
			mesh: input.mesh,
			leaves: fieldRes.leaves,
			footprints: footprintRes.list,
			options,
		},
		clock,
		shouldStop,
	);
	if (!overlapRes.ok) return overlapRes;
	const footprints: RhsFootprintProductResult[] = [];
	const footprintTotalProductFlux = zeroVector(dimension);
	for (let fi = 0; fi < overlapRes.footprints.length; fi++) {
		if (fi > 0 && (fi % 64 === 0 || clock.shouldYield()) && !(await clock.checkpoint(shouldStop)))
			return cancelledIntegration();
		const footprint = overlapRes.footprints[fi]!;
		const fieldMean = zeroVector(dimension);
		const responseMean = zeroVector(dimension);
		const meanProduct = zeroVector(dimension);
		const integratedProduct = zeroVector(dimension);
		const contributions: FootprintFieldContribution[] = [];
		for (const contribution of footprint.contributions) {
			const fieldValues = fieldRes.valuesByCell.get(contribution.cellId)!;
			const responseValues = responseByCell.get(contribution.cellId)!;
			const weight = contribution.overlapAreaM2 / footprint.areaM2;
			for (let channel = 0; channel < dimension; channel++) {
				const f = fieldValues[channel]!;
				const g = responseValues[channel]!;
				fieldMean[channel] = fieldMean[channel]! + weight * f;
				responseMean[channel] = responseMean[channel]! + weight * g;
				meanProduct[channel] = meanProduct[channel]! + weight * f * g;
				integratedProduct[channel] =
					integratedProduct[channel]! + contribution.overlapAreaM2 * f * g;
			}
			contributions.push({
				cellId: contribution.cellId,
				overlapAreaM2: contribution.overlapAreaM2,
				overlapAreaLowerM2: contribution.overlapAreaLowerM2,
				overlapAreaUpperM2: contribution.overlapAreaUpperM2,
				overlapAreaErrorBoundM2: contribution.overlapAreaErrorBoundM2,
				weight,
			});
		}
		const productOfAverages = fieldMean.map((value, channel) => value * responseMean[channel]!);
		const restrictionDifference = meanProduct.map(
			(value, channel) => value - productOfAverages[channel]!,
		);
		for (let channel = 0; channel < dimension; channel++)
			footprintTotalProductFlux[channel] =
				footprintTotalProductFlux[channel]! + integratedProduct[channel]!;
		footprints.push({
			footprintId: footprint.footprintId,
			areaM2: footprint.areaM2,
			coveredAreaM2: footprint.coveredAreaM2,
			areaUncertaintyM2: footprint.areaUncertaintyM2,
			contributions,
			fieldMean,
			responseMean,
			meanProduct,
			productOfAverages,
			restrictionDifference,
			integratedProduct,
		});
	}
	if (!(await clock.checkpoint(shouldStop))) return cancelledIntegration();
	const fieldTotalFlux = computeTotalFlux(fieldRes.leaves, fieldRes.valuesByCell, dimension);
	const fieldProductMap = new Map<string, readonly number[]>();
	for (let i = 0; i < fieldRes.leaves.length; i++) {
		if (i > 0 && i % 256 === 0 && !(await clock.checkpoint(shouldStop)))
			return cancelledIntegration();
		const leaf = fieldRes.leaves[i]!;
		const fieldValues = fieldRes.valuesByCell.get(leaf.cellId)!;
		const responseValues = responseByCell.get(leaf.cellId)!;
		fieldProductMap.set(
			leaf.cellId,
			fieldValues.map((value, channel) => value * responseValues[channel]!),
		);
	}
	const fieldTotalProductFlux = computeTotalFlux(fieldRes.leaves, fieldProductMap, dimension);
	const footprintFieldTotalFlux = zeroVector(dimension);
	for (const footprint of footprints) {
		for (let channel = 0; channel < dimension; channel++)
			footprintFieldTotalFlux[channel] =
				footprintFieldTotalFlux[channel]! + footprint.areaM2 * footprint.fieldMean[channel]!;
	}
	const fullCoverageConservation =
		options.requireFullCellCoverage === true && options.allowFootprintOverlap !== true;
	const maxRowAreaMarginErrorM2 = footprints.reduce(
		(max, footprint) => Math.max(max, Math.abs(footprint.coveredAreaM2 - footprint.areaM2)),
		0,
	);
	return {
		ok: true,
		result: freezeContract({
			contract: 'g4-rhs-product-integration/v1' as const,
			dimension,
			fieldStatus: input.field.status,
			footprints,
			cellCoveredAreaM2: overlapRes.cellCoveredAreaM2,
			diagnostics: {
				maxRowAreaMarginErrorM2,
				maxColumnOverflowM2: overlapRes.maxColumnOverflowM2,
				maxColumnUndercoverageM2: overlapRes.maxColumnUndercoverageM2,
				totalAreaUncertaintyM2: overlapRes.totalAreaUncertaintyM2,
				fieldTotalFlux,
				footprintTotalFlux: footprintFieldTotalFlux,
				totalFluxRelativeError: fullCoverageConservation
					? relativeErrors(footprintFieldTotalFlux, fieldTotalFlux)
					: null,
				fieldTotalProductFlux,
				footprintTotalProductFlux,
				productFluxRelativeError: fullCoverageConservation
					? relativeErrors(footprintTotalProductFlux, fieldTotalProductFlux)
					: null,
			},
		}),
	};
}

export type TransferCell = {
	readonly cellId: string;
	readonly polygon: Polygon2;
	readonly chartKey: string;
	readonly chartAreaScaleM2: number;
	readonly areaM2?: number;
	readonly connectedComponentId: string;
};

export type PartitionOverlapEntry = {
	readonly sourceCellId: string;
	readonly targetCellId: string;
	readonly overlapAreaM2: number;
};

export type PartitionOverlapMap = {
	readonly contract: 'g4-partition-overlap-map/v1';
	readonly entries: readonly PartitionOverlapEntry[];
	readonly sourceAreasM2: Readonly<Record<string, number>>;
	readonly targetAreasM2: Readonly<Record<string, number>>;
	readonly maxSourceMarginErrorM2: number;
	readonly maxTargetMarginErrorM2: number;
};

export type PartitionOverlapOutcome =
	| { readonly ok: true; readonly map: PartitionOverlapMap }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function normalizedCellArea(
	cell: TransferCell,
	label: string,
	allowMasked = false,
):
	| { readonly areaM2: number }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	if (typeof cell.cellId !== 'string' || cell.cellId.length === 0)
		return fail('invalid-cell', `${label} cell id must be nonempty.`);
	if (!isPositiveFinite(cell.chartAreaScaleM2))
		return fail(
			'invalid-chart-scale',
			`${label} cell ${cell.cellId} needs a positive chart area scale.`,
		);
	if (typeof cell.chartKey !== 'string' || cell.chartKey.length === 0)
		return fail('invalid-chart-key', `${label} cell ${cell.cellId} needs a chart key.`);
	if (!cell.polygon || polygonArea(cell.polygon) <= 0)
		return fail('invalid-polygon', `${label} cell ${cell.cellId} needs a positive area polygon.`);
	const polygonWorldArea = polygonArea(cell.polygon) * cell.chartAreaScaleM2;
	const areaM2 = cell.areaM2 ?? polygonWorldArea;
	if (!isPositiveFinite(areaM2))
		return fail('invalid-cell-area', `${label} cell ${cell.cellId} needs positive finite area.`);
	if (Math.abs(areaM2 - polygonWorldArea) > areaTolerance(areaM2)) {
		if (!allowMasked)
			return fail(
				'masked-cell-requires-explicit-overlap',
				`${label} cell ${cell.cellId} area differs from its polygon area; masked transfer requires an explicit overlap map.`,
			);
		if (areaM2 > polygonWorldArea + areaTolerance(polygonWorldArea))
			return fail(
				'invalid-cell-area',
				`${label} cell ${cell.cellId} masked area exceeds its polygon world area.`,
			);
	}
	return { areaM2 };
}

function validateTransferCells(
	cells: readonly TransferCell[],
	label: string,
	options: { readonly allowMasked?: boolean } = {},
):
	| {
			readonly ok: true;
			readonly cellsById: Map<string, TransferCell>;
			readonly areas: Map<string, number>;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	if (!Array.isArray(cells) || cells.length === 0)
		return fail('empty-cells', `${label} cells are required.`);
	const cellsById = new Map<string, TransferCell>();
	const areas = new Map<string, number>();
	for (const cell of cells) {
		if (cellsById.has(cell.cellId))
			return fail('duplicate-cell', `Duplicate ${label} cell ${cell.cellId}.`);
		if (typeof cell.connectedComponentId !== 'string' || cell.connectedComponentId.length === 0)
			return fail('invalid-component', `${label} cell ${cell.cellId} needs a component id.`);
		const areaRes = normalizedCellArea(cell, label, options.allowMasked === true);
		if ('ok' in areaRes) return areaRes;
		cellsById.set(cell.cellId, cell);
		areas.set(cell.cellId, areaRes.areaM2);
	}
	return { ok: true, cellsById, areas };
}

export function buildPartitionOverlapMap(input: {
	readonly sourceCells: readonly TransferCell[];
	readonly targetCells: readonly TransferCell[];
}): PartitionOverlapOutcome {
	const sourceRes = validateTransferCells(input.sourceCells, 'Source');
	if (!sourceRes.ok) return sourceRes;
	const targetRes = validateTransferCells(input.targetCells, 'Target');
	if (!targetRes.ok) return targetRes;
	const entries: PartitionOverlapEntry[] = [];
	for (const source of [...sourceRes.cellsById.values()].sort((a, b) =>
		compareCodeUnits(a.cellId, b.cellId),
	)) {
		for (const target of [...targetRes.cellsById.values()].sort((a, b) =>
			compareCodeUnits(a.cellId, b.cellId),
		)) {
			if (source.chartKey !== target.chartKey) continue;
			if (source.connectedComponentId !== target.connectedComponentId) continue;
			if (
				Math.abs(source.chartAreaScaleM2 - target.chartAreaScaleM2) >
				1e-9 * Math.max(1, source.chartAreaScaleM2, target.chartAreaScaleM2)
			)
				return fail(
					'chart-scale-mismatch',
					`Source ${source.cellId} and target ${target.cellId} disagree on chart area scale.`,
				);
			const overlapChart = intersectPolygonsArea(source.polygon, target.polygon);
			const overlapWorld = overlapChart * source.chartAreaScaleM2;
			if (
				overlapWorld <=
				areaTolerance(
					Math.min(sourceRes.areas.get(source.cellId)!, targetRes.areas.get(target.cellId)!),
				)
			)
				continue;
			const minArea = Math.min(
				sourceRes.areas.get(source.cellId)!,
				targetRes.areas.get(target.cellId)!,
			);
			if (overlapWorld > minArea + areaTolerance(minArea))
				return fail(
					'overlap-exceeds-cell-area',
					'Overlap area exceeds a source or target cell area.',
				);
			entries.push({
				sourceCellId: source.cellId,
				targetCellId: target.cellId,
				overlapAreaM2: overlapWorld,
			});
		}
	}
	entries.sort(
		(a, b) =>
			compareCodeUnits(a.targetCellId, b.targetCellId) ||
			compareCodeUnits(a.sourceCellId, b.sourceCellId),
	);
	const sourceSums = new Map<string, number>();
	const targetSums = new Map<string, number>();
	for (const entry of entries) {
		targetSums.set(
			entry.targetCellId,
			(targetSums.get(entry.targetCellId) ?? 0) + entry.overlapAreaM2,
		);
		sourceSums.set(
			entry.sourceCellId,
			(sourceSums.get(entry.sourceCellId) ?? 0) + entry.overlapAreaM2,
		);
	}
	let maxSourceMarginErrorM2 = 0;
	let maxTargetMarginErrorM2 = 0;
	for (const [cellId, area] of sourceRes.areas) {
		const sum = sourceSums.get(cellId) ?? 0;
		const error = Math.abs(sum - area);
		maxSourceMarginErrorM2 = Math.max(maxSourceMarginErrorM2, error);
		if (error > areaTolerance(area))
			return fail(
				'source-area-margin',
				`Source cell ${cellId} is not partitioned by targets (overlap sum ${sum}, area ${area}).`,
			);
	}
	for (const [cellId, area] of targetRes.areas) {
		const sum = targetSums.get(cellId) ?? 0;
		const error = Math.abs(sum - area);
		maxTargetMarginErrorM2 = Math.max(maxTargetMarginErrorM2, error);
		if (error > areaTolerance(area))
			return fail(
				'target-area-margin',
				`Target cell ${cellId} is not covered by sources (overlap sum ${sum}, area ${area}).`,
			);
	}
	const sourceAreasM2: Record<string, number> = {};
	for (const [id, area] of sourceRes.areas) sourceAreasM2[id] = area;
	const targetAreasM2: Record<string, number> = {};
	for (const [id, area] of targetRes.areas) targetAreasM2[id] = area;
	return {
		ok: true,
		map: freezeContract({
			contract: 'g4-partition-overlap-map/v1' as const,
			entries,
			sourceAreasM2,
			targetAreasM2,
			maxSourceMarginErrorM2,
			maxTargetMarginErrorM2,
		}),
	};
}

function validateProvidedOverlapMap(input: {
	readonly sourceCells: readonly TransferCell[];
	readonly targetCells: readonly TransferCell[];
	readonly overlapMap: PartitionOverlapMap;
}):
	| {
			readonly ok: true;
			readonly map: PartitionOverlapMap;
			readonly sourceAreas: Map<string, number>;
			readonly targetAreas: Map<string, number>;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	if (
		input.overlapMap.contract !== 'g4-partition-overlap-map/v1' ||
		!Array.isArray(input.overlapMap.entries)
	)
		return fail('invalid-overlap-map', 'Explicit overlap map has an invalid contract or entries.');
	const sourceRes = validateTransferCells(input.sourceCells, 'Source', { allowMasked: true });
	if (!sourceRes.ok) return sourceRes;
	const targetRes = validateTransferCells(input.targetCells, 'Target', { allowMasked: true });
	if (!targetRes.ok) return targetRes;
	const sourceSums = new Map<string, number>();
	const targetSums = new Map<string, number>();
	const seenPairs = new Set<string>();
	for (const entry of input.overlapMap.entries) {
		if (!entry || typeof entry !== 'object')
			return fail('invalid-overlap-entry', 'Explicit overlap map entries must be objects.');
		if (typeof entry.sourceCellId !== 'string' || typeof entry.targetCellId !== 'string')
			return fail('invalid-overlap-entry', 'Overlap map entries need source and target cell ids.');
		const pairKey = `${entry.sourceCellId}\u0000${entry.targetCellId}`;
		if (seenPairs.has(pairKey))
			return fail(
				'duplicate-overlap-entry',
				'Explicit overlap map contains a duplicate cell pair.',
			);
		seenPairs.add(pairKey);
		const source = sourceRes.cellsById.get(entry.sourceCellId);
		const target = targetRes.cellsById.get(entry.targetCellId);
		if (!source || !target)
			return fail(
				'unknown-overlap-cell',
				'Overlap map references an unknown source or target cell.',
			);
		if (!Number.isFinite(entry.overlapAreaM2) || entry.overlapAreaM2 < 0)
			return fail('invalid-overlap-area', 'Overlap areas must be finite and nonnegative.');
		if (source.connectedComponentId !== target.connectedComponentId)
			return fail('forbidden-component-transfer', 'Overlap map crosses connected components.');
		if (source.chartKey !== target.chartKey)
			return fail('forbidden-chart-transfer', 'Overlap map crosses charts.');
		const minArea = Math.min(
			sourceRes.areas.get(source.cellId)!,
			targetRes.areas.get(target.cellId)!,
		);
		if (entry.overlapAreaM2 > minArea + areaTolerance(minArea))
			return fail('overlap-exceeds-cell-area', 'Overlap area exceeds a cell area.');
		targetSums.set(
			entry.targetCellId,
			(targetSums.get(entry.targetCellId) ?? 0) + entry.overlapAreaM2,
		);
		sourceSums.set(
			entry.sourceCellId,
			(sourceSums.get(entry.sourceCellId) ?? 0) + entry.overlapAreaM2,
		);
	}
	let maxSourceMarginErrorM2 = 0;
	for (const [cellId, area] of sourceRes.areas) {
		const error = Math.abs((sourceSums.get(cellId) ?? 0) - area);
		maxSourceMarginErrorM2 = Math.max(maxSourceMarginErrorM2, error);
		if (error > areaTolerance(area))
			return fail('source-area-margin', `Overlap map does not match source cell ${cellId} area.`);
	}
	let maxTargetMarginErrorM2 = 0;
	for (const [cellId, area] of targetRes.areas) {
		const error = Math.abs((targetSums.get(cellId) ?? 0) - area);
		maxTargetMarginErrorM2 = Math.max(maxTargetMarginErrorM2, error);
		if (error > areaTolerance(area))
			return fail('target-area-margin', `Overlap map does not match target cell ${cellId} area.`);
	}
	if (
		!input.overlapMap.sourceAreasM2 ||
		typeof input.overlapMap.sourceAreasM2 !== 'object' ||
		!input.overlapMap.targetAreasM2 ||
		typeof input.overlapMap.targetAreasM2 !== 'object'
	)
		return fail(
			'invalid-overlap-map',
			'Explicit overlap map needs source and target area records.',
		);
	for (const [cellId, area] of sourceRes.areas) {
		const reported = input.overlapMap.sourceAreasM2[cellId];
		if (typeof reported !== 'number' || Math.abs(reported - area) > areaTolerance(area))
			return fail(
				'overlap-map-area-mismatch',
				`Overlap map source area for ${cellId} disagrees with the source cell.`,
			);
	}
	for (const [cellId, area] of targetRes.areas) {
		const reported = input.overlapMap.targetAreasM2[cellId];
		if (typeof reported !== 'number' || Math.abs(reported - area) > areaTolerance(area))
			return fail(
				'overlap-map-area-mismatch',
				`Overlap map target area for ${cellId} disagrees with the target cell.`,
			);
	}
	const validatedEntries = input.overlapMap.entries.map((entry) => ({
		sourceCellId: entry.sourceCellId,
		targetCellId: entry.targetCellId,
		overlapAreaM2: entry.overlapAreaM2,
	}));
	const sourceAreasM2: Record<string, number> = {};
	for (const [id, area] of sourceRes.areas) sourceAreasM2[id] = area;
	const targetAreasM2: Record<string, number> = {};
	for (const [id, area] of targetRes.areas) targetAreasM2[id] = area;
	return {
		ok: true,
		map: freezeContract({
			contract: 'g4-partition-overlap-map/v1' as const,
			entries: validatedEntries,
			sourceAreasM2,
			targetAreasM2,
			maxSourceMarginErrorM2,
			maxTargetMarginErrorM2,
		}),
		sourceAreas: sourceRes.areas,
		targetAreas: targetRes.areas,
	};
}

export type ConservativeTransferResult = {
	readonly contract: 'g4-conservative-transfer/v1';
	readonly dimension: number;
	readonly targetValuesByCell: Readonly<Record<string, readonly number[]>>;
	readonly sourceIntegratedFlux: readonly number[];
	readonly targetIntegratedFlux: readonly number[];
	readonly conservationRelativeError: readonly number[];
	readonly maxSourceMarginErrorM2: number;
	readonly maxTargetMarginErrorM2: number;
	readonly minTargetValue: number;
	readonly overlapMap: PartitionOverlapMap;
};

export type ConservativeTransferOutcome =
	| { readonly ok: true; readonly result: ConservativeTransferResult }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * Both restriction (fine→coarse) and appropriate conservative prolongation
 * (coarse→fine with no fictitious detail) use
 * `v_t = Σ_s A_ts v_s / A_t` with both area margins checked.
 */
export function transferConservativeField(input: {
	readonly sourceCells: readonly TransferCell[];
	readonly targetCells: readonly TransferCell[];
	readonly sourceValuesByCell: Readonly<Record<string, readonly number[]>>;
	readonly overlapMap?: PartitionOverlapMap;
	readonly dimension?: number;
}): ConservativeTransferOutcome {
	let overlapMap: PartitionOverlapMap;
	let sourceAreasMap: Map<string, number>;
	let targetAreasMap: Map<string, number>;
	if (input.overlapMap) {
		const mapRes = validateProvidedOverlapMap({
			sourceCells: input.sourceCells,
			targetCells: input.targetCells,
			overlapMap: input.overlapMap,
		});
		if (!mapRes.ok) return mapRes;
		overlapMap = mapRes.map;
		sourceAreasMap = mapRes.sourceAreas;
		targetAreasMap = mapRes.targetAreas;
	} else {
		const mapRes = buildPartitionOverlapMap({
			sourceCells: input.sourceCells,
			targetCells: input.targetCells,
		});
		if (!mapRes.ok) return mapRes;
		overlapMap = mapRes.map;
		sourceAreasMap = new Map(Object.entries(overlapMap.sourceAreasM2));
		targetAreasMap = new Map(Object.entries(overlapMap.targetAreasM2));
	}
	let dimension = input.dimension ?? 0;
	for (const cell of input.sourceCells) {
		const values = input.sourceValuesByCell[cell.cellId];
		if (!isFiniteVector(values))
			return fail(
				'invalid-source-value',
				`Source cell ${cell.cellId} needs finite channel values.`,
			);
		if (dimension === 0) dimension = values.length;
		else if (dimension !== values.length)
			return fail('dimension-mismatch', 'Source values must share one dimension.');
	}
	if (!Number.isInteger(dimension) || dimension <= 0)
		return fail('invalid-dimension', 'Transfer dimension must be positive.');
	for (const cell of input.sourceCells) {
		const values = input.sourceValuesByCell[cell.cellId]!;
		if (values.length !== dimension)
			return fail('dimension-mismatch', 'Source value dimension mismatch.');
	}
	const targetValues: Record<string, readonly number[]> = {};
	const targetIntegrated = zeroVector(dimension);
	const sourceIntegrated = zeroVector(dimension);
	for (const cell of input.sourceCells) {
		const values = input.sourceValuesByCell[cell.cellId]!;
		const area = sourceAreasMap.get(cell.cellId)!;
		for (let channel = 0; channel < dimension; channel++)
			sourceIntegrated[channel] = sourceIntegrated[channel]! + area * values[channel]!;
	}
	for (const cell of input.targetCells) targetValues[cell.cellId] = zeroVector(dimension);
	for (const entry of overlapMap.entries) {
		const sourceValues = input.sourceValuesByCell[entry.sourceCellId]!;
		const current = targetValues[entry.targetCellId]! as number[];
		for (let channel = 0; channel < dimension; channel++)
			current[channel] = current[channel]! + entry.overlapAreaM2 * sourceValues[channel]!;
	}
	let minTargetValue = Number.POSITIVE_INFINITY;
	for (const cell of input.targetCells) {
		const area = targetAreasMap.get(cell.cellId)!;
		const values = (targetValues[cell.cellId]! as number[]).map((value) => value / area);
		targetValues[cell.cellId] = Object.freeze(values);
		for (const value of values) minTargetValue = Math.min(minTargetValue, value);
		for (let channel = 0; channel < dimension; channel++)
			targetIntegrated[channel] = targetIntegrated[channel]! + area * values[channel]!;
	}
	const conservationRelativeError = relativeErrors(targetIntegrated, sourceIntegrated);
	return {
		ok: true,
		result: freezeContract({
			contract: 'g4-conservative-transfer/v1' as const,
			dimension,
			targetValuesByCell: targetValues,
			sourceIntegratedFlux: sourceIntegrated,
			targetIntegratedFlux: targetIntegrated,
			conservationRelativeError,
			maxSourceMarginErrorM2: overlapMap.maxSourceMarginErrorM2,
			maxTargetMarginErrorM2: overlapMap.maxTargetMarginErrorM2,
			minTargetValue: Number.isFinite(minTargetValue) ? minTargetValue : 0,
			overlapMap,
		}),
	};
}

/**
 * Explicit non-conservative seam-step control: samples the owning cell at a
 * point with no footprint averaging. Retained only for negative comparisons.
 */
export function evaluateNearestCellControl(input: {
	readonly cells: readonly TransferCell[];
	readonly pointChart: Point2;
	readonly valuesByCell: Readonly<Record<string, readonly number[]>>;
}): {
	readonly cellId: string | null;
	readonly value: readonly number[] | null;
	readonly label: 'nonconservative-nearest-cell-control';
} {
	const sorted = [...input.cells].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	for (const cell of sorted) {
		if (polygonContainsPointHalfOpen(cell.polygon, input.pointChart)) {
			const value = input.valuesByCell[cell.cellId] ?? null;
			return { cellId: cell.cellId, value, label: 'nonconservative-nearest-cell-control' };
		}
	}
	let best: TransferCell | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const cell of sorted) {
		let cx = 0;
		let cy = 0;
		for (const point of cell.polygon) {
			cx += point[0];
			cy += point[1];
		}
		cx /= Math.max(1, cell.polygon.length);
		cy /= Math.max(1, cell.polygon.length);
		const distance = Math.hypot(input.pointChart[0] - cx, input.pointChart[1] - cy);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = cell;
		}
	}
	const cellId = best?.cellId ?? null;
	return {
		cellId,
		value: cellId && input.valuesByCell[cellId] ? input.valuesByCell[cellId]! : null,
		label: 'nonconservative-nearest-cell-control',
	};
}
