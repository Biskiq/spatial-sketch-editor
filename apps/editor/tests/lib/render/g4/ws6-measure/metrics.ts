/**
 * G4 Stage 6b · WS6-measure spatial metrics, resolution envelope (B5, B6)
 * and exact five-term error decomposition (B1).
 *
 * Every spatial gate is evaluated against the consumed continuous field (B5),
 * never against a target that moves with cell size h. Cell-average metrics are
 * retained explicitly as diagnostics only.
 */
import {
	bandwidthRadiusMapForRoots,
	createDefaultBandwidthPlan,
} from '$lib/render/g4/receiver-bandwidth';
import type { ReceiverCell, ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import {
	createNeumannOperator,
	finiteVolumeGraphFromReceiverMesh,
	type FiniteVolumeGraph,
} from '$lib/render/g4/receiver-reconstruction';
import type { ContinuousField2D } from './references';

export const WS6_METRICS_VERSION = 'g4-ws6-metrics/1' as const;

// ─── Spatial gate thresholds (G4 programme qualification contract) ───────────

export const SPATIAL_GATES = Object.freeze({
	footprintFluxRelMax: 0.1,
	peakRelMax: 0.05,
	fwhmRelMax: 0.08,
	shapeL1RelMax: 0.08,
	broadPatchRelSeMax: 0.01,
	broadFootprintRelSeMax: 0.03,
	/**
	 * Resolution envelope (B6): a smooth feature of width sigma is under-resolved
	 * on cells of edge h whenever h / sigma exceeds the limit where even an ideal
	 * zero-noise, unsmoothed cell-average projection cannot meet the 5% worst-phase
	 * peak gate. At corner alignment (phi = (0, 0)) a 2D Gaussian averaged over
	 * [0, h]^2 loses > 5% of its peak once h / sigma > ~0.42, so
	 * sigma_res(h) = 2.4 * h. This is a necessary condition only: the production
	 * settled Neumann schedule (sigma_smooth = 0.25 h) and the continuous-L1 gate
	 * impose the tighter, fixture-specific bound reported by the U2 phase sweep.
	 */
	underResolvedRatioHOverSigma: 1 / 2.4,
});

export function isUnderResolved(hM: number, featureSigmaM: number): boolean {
	return hM / featureSigmaM > SPATIAL_GATES.underResolvedRatioHOverSigma;
}

export function resolutionEnvelopeSigmaM(hM: number): number {
	return hM / SPATIAL_GATES.underResolvedRatioHOverSigma;
}

// ─── Production bandwidth parity ──────────────────────────────────────────────

/**
 * Root count standing for the settled production schedule. `evaluateBandwidthSchedule`
 * maps non-finite roots to 0, so a large finite count is used: at 1e12 roots the
 * schedule radius h·(1 + N/1000)^(-1/6) is far below the 0.5·h floor, so every cell
 * sits on its floor (sigma_smooth = r/2 = 0.25 h). The floor binds from N ≈ 63,000.
 */
export const PRODUCTION_SETTLED_ROOTS = 1e12;

/** Single production update: R = 8 replicates x 4,096 roots (sigma_smooth ≈ 0.278 h). */
export const PRODUCTION_SINGLE_UPDATE_ROOTS = 32_768;

/**
 * Per-cell bandwidth radii exactly as `reconstructReceiverFieldFromRaw` evaluates them:
 * `createDefaultBandwidthPlan(mesh)` scheduled at the source's cumulative root count.
 */
export function productionBandwidthRadiusByCell(
	mesh: ReceiverMesh,
	roots: number,
): Record<string, number> {
	return bandwidthRadiusMapForRoots(createDefaultBandwidthPlan(mesh), roots);
}

/**
 * Finite-volume graph carrying the production bandwidth schedule at `roots`. Every
 * WS6-measure evaluation of the production Neumann operator goes through this helper;
 * `finiteVolumeGraphFromReceiverMesh(mesh)` without radii defaults to r = sqrt(area)
 * (sigma_smooth = 0.5 h), which is not the production operator at any root count.
 */
export function productionNeumannGraph(mesh: ReceiverMesh, roots: number): FiniteVolumeGraph {
	return finiteVolumeGraphFromReceiverMesh(mesh, {
		bandwidthRadiusByCell: productionBandwidthRadiusByCell(mesh, roots),
	});
}

/** Achieved smoothing sigma / h of the production schedule at `roots` on a uniform cell. */
export function productionSmoothingSigmaOverH(roots: number): number {
	const scheduled = (1 + Math.max(0, roots) / 1000) ** (-1 / 6);
	return 0.5 * Math.max(0.5, Math.min(8, scheduled));
}

// ─── Quadrature helpers for continuous consumed-field evaluation (B5) ────────

const GL6_X = [
	-0.9324695142031521, -0.6612093864662645, -0.2386191860831969, 0.2386191860831969,
	0.6612093864662645, 0.9324695142031521,
] as const;
const GL6_W = [
	0.1713244923791704, 0.3607615730481386, 0.467913934572691, 0.467913934572691,
	0.3607615730481386, 0.1713244923791704,
] as const;

export type ContinuousFieldMetrics = {
	/** Consumed continuous field area-weighted normalized L1 vs f_ref(u,v) (B5 primary). */
	readonly continuousL1: number;
	/** Diagnostic-only cell-average normalized L1 vs cellAvg(f_ref) (B5 diagnostic). */
	readonly cellAverageL1Diagnostic: number;
	/** Peak value of the reconstructed field. */
	readonly peakValue: number;
	/** Continuous reference peak value. */
	readonly refPeakValue: number;
	/** Signed relative peak error: (peak - refPeak) / refPeak. */
	readonly peakRelError: number;
	/**
	 * Estimated FWHM (meters): mean of the axis-aligned row and column half-maximum
	 * widths through the peak cell, linearly interpolated between cell centroids.
	 * Axis-aligned slices only (no radial or diagonal fit); no lower clamp is applied,
	 * so a feature narrower than one cell reports its interpolated width and is
	 * flagged by `fwhmUnderResolved`.
	 */
	readonly fwhmM: number | null;
	/** True when the estimated FWHM is below 2 h of the peak cell (fewer than ~2 cells across). */
	readonly fwhmUnderResolved: boolean;
	/** Reference FWHM (meters), if defined. */
	readonly refFwhmM: number | null;
	/** Signed relative FWHM error, if defined. */
	readonly fwhmRelError: number | null;
	/** Integrated flux over the full receiver domain. */
	readonly totalFlux: number;
	/** Reference integrated flux over the domain. */
	readonly refTotalFlux: number;
	/** Signed relative flux error. */
	readonly fluxRelError: number;
	/** Centroid [u, v] of reconstructed field. */
	readonly centroid: readonly [number, number];
	/** Centroid [u, v] of reference field. */
	readonly refCentroid: readonly [number, number];
	/** Euclidean centroid error in meters. */
	readonly centroidErrorM: number;
	/** Maximum density in dark cells (where ref cell avg < 1e-4 * refPeak). */
	readonly darkMaxDensity: number;
	/** Dark maximum relative to refPeak. */
	readonly darkMaxRelPeak: number;
	/** Minimum cell density (positivity check). */
	readonly minDensity: number;
};

/**
 * Evaluate continuous consumed-field metrics (B5) for a piecewise-constant leaf field
 * against a continuous ground-truth function `refField(u, v)`.
 *
 * For discontinuous step fields (e.g. Cabinet mirror rectangle), pass `quadratureMode: 'midpoint'`
 * with `midpointSubdivisions = 16` so cell-straddling discontinuities are integrated accurately.
 */
export function evaluateContinuousFieldMetrics(options: {
	readonly leaves: readonly ReceiverCell[];
	readonly valuesByCellId: ReadonlyMap<string, number>;
	readonly refField: ContinuousField2D;
	readonly refPeakValue: number;
	readonly refFwhmM?: number | null;
	readonly refCentroid: readonly [number, number];
	readonly refTotalFlux: number;
	readonly quadratureMode?: 'gauss6' | 'midpoint';
	readonly midpointSubdivisions?: number;
	readonly exactCellAverages?: ReadonlyMap<string, number>;
}): ContinuousFieldMetrics {
	const {
		leaves,
		valuesByCellId,
		refField,
		refPeakValue,
		refCentroid,
		refTotalFlux,
		quadratureMode = 'gauss6',
		midpointSubdivisions = 12,
	} = options;

	let contL1Num = 0;
	let contL1Den = 0;
	let cellL1Num = 0;
	let cellL1Den = 0;
	let totalFlux = 0;
	let cxNum = 0;
	let cyNum = 0;
	let peakValue = Number.NEGATIVE_INFINITY;
	let minDensity = Number.POSITIVE_INFINITY;
	let darkMaxDensity = 0;
	const darkThreshold = 1e-4 * refPeakValue;

	let peakCell: ReceiverCell | null = null;

	for (const cell of leaves) {
		const val = valuesByCellId.get(cell.cellId) ?? 0;
		const area = cell.coveredAreaM2;
		totalFlux += area * val;
		cxNum += area * val * cell.centroidChart[0];
		cyNum += area * val * cell.centroidChart[1];
		if (val > peakValue) {
			peakValue = val;
			peakCell = cell;
		}
		if (val < minDensity) minDensity = val;

		const { uMin, uMax, vMin, vMax } = cell.bounds;
		const geomArea = (uMax - uMin) * (vMax - vMin);
		const areaScale = geomArea > 0 ? area / geomArea : 1;

		let cellContDiff = 0;
		let cellContRef = 0;
		let cellRefAvg = 0;

		if (quadratureMode === 'gauss6') {
			const uMid = 0.5 * (uMin + uMax);
			const uHalf = 0.5 * (uMax - uMin);
			const vMid = 0.5 * (vMin + vMax);
			const vHalf = 0.5 * (vMax - vMin);
			for (let i = 0; i < 6; i++) {
				const u = uMid + uHalf * GL6_X[i]!;
				const wi = GL6_W[i]!;
				for (let j = 0; j < 6; j++) {
					const v = vMid + vHalf * GL6_X[j]!;
					const w = wi * GL6_W[j]! * 0.25;
					const rv = refField(u, v);
					cellContDiff += w * Math.abs(val - rv);
					cellContRef += w * Math.abs(rv);
					cellRefAvg += w * rv;
				}
			}
		} else {
			const n = midpointSubdivisions;
			const du = (uMax - uMin) / n;
			const dv = (vMax - vMin) / n;
			const invN2 = 1 / (n * n);
			for (let i = 0; i < n; i++) {
				const u = uMin + (i + 0.5) * du;
				for (let j = 0; j < n; j++) {
					const v = vMin + (j + 0.5) * dv;
					const rv = refField(u, v);
					cellContDiff += Math.abs(val - rv) * invN2;
					cellContRef += Math.abs(rv) * invN2;
					cellRefAvg += rv * invN2;
				}
			}
		}

		const trueCellAvg = options.exactCellAverages?.get(cell.cellId) ?? cellRefAvg;
		contL1Num += geomArea * areaScale * cellContDiff;
		contL1Den += geomArea * areaScale * cellContRef;
		cellL1Num += area * Math.abs(val - trueCellAvg);
		cellL1Den += area * Math.abs(trueCellAvg);
		if (trueCellAvg < darkThreshold && val > darkMaxDensity) {
			darkMaxDensity = val;
		}
	}

	const centroid: readonly [number, number] =
		totalFlux > 0 ? [cxNum / totalFlux, cyNum / totalFlux] : [0, 0];
	const centroidErrorM = Math.hypot(
		centroid[0] - refCentroid[0],
		centroid[1] - refCentroid[1],
	);

	// FWHM via row & column through peakCell (matches Stage 2b convention)
	let fwhmM: number | null = null;
	if (options.refFwhmM !== undefined && options.refFwhmM !== null && peakCell && peakValue > 0) {
		fwhmM = estimateMeshFwhm(leaves, valuesByCellId, peakCell, peakValue);
	}
	const fwhmUnderResolved =
		fwhmM !== null && peakCell !== null && fwhmM < 2 * Math.sqrt(peakCell.coveredAreaM2);

	const peakRelError = refPeakValue > 0 ? (peakValue - refPeakValue) / refPeakValue : 0;
	const fwhmRelError =
		fwhmM !== null && options.refFwhmM && options.refFwhmM > 0
			? (fwhmM - options.refFwhmM) / options.refFwhmM
			: null;
	const fluxRelError = refTotalFlux > 0 ? (totalFlux - refTotalFlux) / refTotalFlux : 0;

	return {
		continuousL1: contL1Den > 0 ? contL1Num / contL1Den : 0,
		cellAverageL1Diagnostic: cellL1Den > 0 ? cellL1Num / cellL1Den : 0,
		peakValue,
		refPeakValue,
		peakRelError,
		fwhmM,
		fwhmUnderResolved,
		refFwhmM: options.refFwhmM ?? null,
		fwhmRelError,
		totalFlux,
		refTotalFlux,
		fluxRelError,
		centroid,
		refCentroid,
		centroidErrorM,
		darkMaxDensity,
		darkMaxRelPeak: refPeakValue > 0 ? darkMaxDensity / refPeakValue : 0,
		minDensity,
	};
}

function estimateMeshFwhm(
	leaves: readonly ReceiverCell[],
	valuesByCellId: ReadonlyMap<string, number>,
	peakCell: ReceiverCell,
	peakValue: number,
): number {
	const half = 0.5 * peakValue;
	const h = Math.sqrt(peakCell.coveredAreaM2);
	const py = peakCell.centroidChart[1];
	const px = peakCell.centroidChart[0];
	const tol = 0.55 * h;

	const rowPts = leaves
		.filter((c) => Math.abs(c.centroidChart[1] - py) <= tol)
		.map((c) => ({ pos: c.centroidChart[0], val: valuesByCellId.get(c.cellId) ?? 0 }))
		.sort((a, b) => a.pos - b.pos);
	const colPts = leaves
		.filter((c) => Math.abs(c.centroidChart[0] - px) <= tol)
		.map((c) => ({ pos: c.centroidChart[1], val: valuesByCellId.get(c.cellId) ?? 0 }))
		.sort((a, b) => a.pos - b.pos);

	const sliceWidth = (pts: readonly { pos: number; val: number }[]): number => {
		if (pts.length < 2) return h;
		let peakIdx = 0;
		for (let i = 1; i < pts.length; i++) if (pts[i]!.val > pts[peakIdx]!.val) peakIdx = i;
		let left = pts[0]!.pos;
		for (let i = peakIdx; i > 0; i--) {
			const cur = pts[i]!;
			const prev = pts[i - 1]!;
			if (prev.val <= half) {
				const t = cur.val > prev.val ? (cur.val - half) / (cur.val - prev.val) : 0;
				left = cur.pos - t * (cur.pos - prev.pos);
				break;
			}
		}
		let right = pts[pts.length - 1]!.pos;
		for (let i = peakIdx; i < pts.length - 1; i++) {
			const cur = pts[i]!;
			const next = pts[i + 1]!;
			if (next.val <= half) {
				const t = cur.val > next.val ? (cur.val - half) / (cur.val - next.val) : 0;
				right = cur.pos + t * (next.pos - cur.pos);
				break;
			}
		}
		// No lower clamp: a sub-cell feature reports its interpolated width and is
		// flagged by the caller as under-resolved (FWHM < 2 h).
		return Math.max(0, right - left);
	};

	return 0.5 * (sliceWidth(rowPts) + sliceWidth(colPts));
}

// ─── Fixed Mesh-Independent Display-Kernel Comparison (B5) ──────────────────

export type DisplayKernelMetrics = {
	readonly displaySigmaM: number;
	readonly displayL1: number;
	readonly displayPeakRelError: number;
};

/** erf with |error| < 1.2e-7 (Numerical Recipes erfc Chebyshev fit). */
function erfPrecise(x: number): number {
	const z = Math.abs(x);
	const t = 1 / (1 + 0.5 * z);
	const erfc =
		t *
		Math.exp(
			-z * z -
				1.26551223 +
				t *
					(1.00002368 +
						t *
							(0.37409196 +
								t *
									(0.09678418 +
										t *
											(-0.18628806 +
												t *
													(0.27886807 +
														t *
															(-1.13520398 +
																t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
		);
	return x >= 0 ? 1 - erfc : erfc - 1;
}

/** Mass of a 1D unit Gaussian N(x, sigma^2) on [a, b]. */
function gaussianIntervalMass(a: number, b: number, x: number, sigma: number): number {
	const s = Math.SQRT2 * sigma;
	return 0.5 * (erfPrecise((b - x) / s) - erfPrecise((a - x) / s));
}

/**
 * Evaluate both the reconstructed piecewise-constant field and the continuous reference
 * convolved with a fixed mesh-independent Gaussian display kernel `sigmaDispM` (B5),
 * on a fixed grid independent of mesh cell size h.
 *
 * The production side integrates the kernel exactly against each rectangular cell
 * (separable erf masses over the cell bounds, scaled by covered/geometric area), so the
 * evaluation has no cutoff holes at any h: cells tile the chart and every cell within
 * 5 sigma contributes its exact kernel mass. Both sides are normalized by their
 * integrated kernel mass, so a uniform field gives zero display error at every h.
 * The reference side uses a 0.25 sigma midpoint rule over +-5 sigma.
 */
export function evaluateDisplayKernelMetrics(options: {
	readonly leaves: readonly ReceiverCell[];
	readonly valuesByCellId: ReadonlyMap<string, number>;
	readonly refField: ContinuousField2D;
	readonly evalOrigin: readonly [number, number];
	readonly evalHalfM: number;
	readonly evalGridN: number;
	readonly displaySigmaM: number;
}): DisplayKernelMetrics {
	const { leaves, valuesByCellId, refField, evalOrigin, evalHalfM, evalGridN, displaySigmaM } =
		options;
	const support = 5 * displaySigmaM;
	const step = (2 * evalHalfM) / evalGridN;

	let l1Num = 0;
	let l1Den = 0;
	let prodPeak = 0;
	let refPeak = 0;

	const activeLeaves = leaves.filter((c) => {
		const { uMin, uMax, vMin, vMax } = c.bounds;
		return (
			uMax >= evalOrigin[0] - evalHalfM - support &&
			uMin <= evalOrigin[0] + evalHalfM + support &&
			vMax >= evalOrigin[1] - evalHalfM - support &&
			vMin <= evalOrigin[1] + evalHalfM + support
		);
	});

	const kRad = 20;
	const kStep = support / kRad;
	const kOffsets: { du: number; dv: number; w: number }[] = [];
	let kWeightSum = 0;
	const inv2s2 = 1 / (2 * displaySigmaM * displaySigmaM);
	for (let di = -kRad; di <= kRad; di++) {
		for (let dj = -kRad; dj <= kRad; dj++) {
			const du = di * kStep;
			const dv = dj * kStep;
			const w = Math.exp(-(du * du + dv * dv) * inv2s2);
			kOffsets.push({ du, dv, w });
			kWeightSum += w;
		}
	}
	for (const k of kOffsets) k.w /= kWeightSum;

	for (let iy = 0; iy < evalGridN; iy++) {
		const y = evalOrigin[1] - evalHalfM + (iy + 0.5) * step;
		for (let ix = 0; ix < evalGridN; ix++) {
			const x = evalOrigin[0] - evalHalfM + (ix + 0.5) * step;
			let prodNum = 0;
			let prodDen = 0;
			for (const cell of activeLeaves) {
				const { uMin, uMax, vMin, vMax } = cell.bounds;
				if (uMax < x - support || uMin > x + support || vMax < y - support || vMin > y + support)
					continue;
				const geomArea = (uMax - uMin) * (vMax - vMin);
				const areaScale = geomArea > 0 ? cell.coveredAreaM2 / geomArea : 1;
				const w =
					areaScale *
					gaussianIntervalMass(uMin, uMax, x, displaySigmaM) *
					gaussianIntervalMass(vMin, vMax, y, displaySigmaM);
				if (!(w > 0)) continue;
				prodNum += w * (valuesByCellId.get(cell.cellId) ?? 0);
				prodDen += w;
			}
			const prodVal = prodDen > 0 ? prodNum / prodDen : 0;

			let refVal = 0;
			for (const k of kOffsets) refVal += k.w * refField(x + k.du, y + k.dv);

			l1Num += Math.abs(prodVal - refVal);
			l1Den += Math.abs(refVal);
			if (prodVal > prodPeak) prodPeak = prodVal;
			if (refVal > refPeak) refPeak = refVal;
		}
	}

	return {
		displaySigmaM,
		displayL1: l1Den > 0 ? l1Num / l1Den : 0,
		displayPeakRelError: refPeak > 0 ? (prodPeak - refPeak) / refPeak : 0,
	};
}

// ─── Exact Five-Term Error Decomposition (B1) ───────────────────────────────

export type FiveTermDecomposition = {
	/**
	 * Exact telescoping identity on the continuous consumed field:
	 *   (R_CG q_hat - f_ref) === eps_solver + eps_sampling + eps_kernel + eps_coverage + eps_projection
	 *
	 * Each L1 component is normalized by ||f_ref||_{1,A}.
	 */
	readonly totalContinuousL1: number;
	readonly solverL1: number;
	readonly samplingL1: number;
	readonly kernelL1: number;
	readonly coverageL1: number;
	readonly projectionL1: number;
	/**
	 * Sum of individual term L1 norms. The five L1 norms are NOT an orthogonal or additive
	 * variance decomposition: by the triangle inequality their sum only upper-bounds
	 * `totalContinuousL1`, and pointwise signed cancellation (e.g. negative kernel bias
	 * against positive sampling noise in one cell) is invisible in the individual norms.
	 * Only the signed pointwise identity (`telescopingResidualL1`) and the signed peak
	 * decomposition are exact.
	 */
	readonly sumOfTermL1s: number;
	/** Exact pointwise/cell-level algebraic telescoping residual (must be ~1e-15). */
	readonly telescopingResidualL1: number;
	/**
	 * Signed peak-error telescoping decomposition (sums identically to totalPeakRelError):
	 *   (peak_prod - peak_ref) / peak_ref
	 *   = solverPeak + samplingPeak + kernelPeak + coveragePeak + projectionPeak
	 */
	readonly totalPeakRelError: number;
	readonly solverPeakRel: number;
	readonly samplingPeakRel: number;
	readonly kernelPeakRel: number;
	readonly coveragePeakRel: number;
	readonly projectionPeakRel: number;
	readonly peakTelescopingResidual: number;
	/** Dominant error mechanism by L1 norm. */
	readonly dominantTermByL1: 'solver' | 'sampling' | 'kernel' | 'coverage' | 'projection';
};

/**
 * Compute the exact B1 five-term error decomposition with paired operators on
 * shared fields so no systematic term is ever charged twice.
 *
 * The Neumann operator carries the production bandwidth schedule evaluated at
 * `bandwidthRoots` (`createDefaultBandwidthPlan` + `bandwidthRadiusMapForRoots`), i.e. the
 * same operator `reconstructReceiverFieldFromRaw` applies to a source with that many roots.
 */
export function computeFiveTermDecomposition(options: {
	readonly mesh: ReceiverMesh;
	/** Raw unsmoothed finite-root cell densities (q_hat). */
	readonly rawFiniteRootByCellId: ReadonlyMap<string, number>;
	/** Converged/analytic cell averages on the actual V1/clipped/tessellated mesh (q_bar_V1). */
	readonly convergedV1CellAvgByCellId: ReadonlyMap<string, number>;
	/** Exact analytic cell averages on the true continuous support (q_bar_exact). */
	readonly exactAnalyticCellAvgByCellId: ReadonlyMap<string, number>;
	/** Continuous ground truth f_ref(u, v). */
	readonly refField: ContinuousField2D;
	readonly refPeakValue: number;
	readonly quadratureMode?: 'gauss6' | 'midpoint';
	readonly midpointSubdivisions?: number;
	/** Optional override: use identity instead of Neumann (for identity-fallback analysis). */
	readonly method?: 'neumann-diffusion' | 'identity';
	/**
	 * Cumulative source root count at which the production bandwidth schedule is evaluated
	 * (use `PRODUCTION_SETTLED_ROOTS` for the settled 0.25 h floor).
	 */
	readonly bandwidthRoots: number;
	readonly neumannSteps?: number;
}): FiveTermDecomposition {
	const {
		mesh,
		rawFiniteRootByCellId,
		convergedV1CellAvgByCellId,
		exactAnalyticCellAvgByCellId,
		refField,
		refPeakValue,
		quadratureMode = 'gauss6',
		midpointSubdivisions = 12,
		method = 'neumann-diffusion',
		neumannSteps = 4,
		bandwidthRoots,
	} = options;

	const graph = productionNeumannGraph(mesh, bandwidthRoots);
	const cellIds = graph.cells.map((c) => c.cellId);
	const leavesById = new Map(mesh.cells.filter((c) => c.isLeaf).map((c) => [c.cellId, c]));
	const orderedLeaves = cellIds.map((id) => leavesById.get(id)!);

	const qHat = cellIds.map((id) => rawFiniteRootByCellId.get(id) ?? 0);
	const qV1 = cellIds.map((id) => convergedV1CellAvgByCellId.get(id) ?? 0);
	const qExact = cellIds.map((id) => exactAnalyticCellAvgByCellId.get(id) ?? 0);

	let fCG: readonly number[];
	let fExactSolve: readonly number[];
	let fKernelOnV1: readonly number[];

	if (method === 'identity') {
		fCG = qHat;
		fExactSolve = qHat;
		fKernelOnV1 = qV1;
	} else {
		// Production CG tolerance (1e-12) vs ultra-tight exact solve (1e-15)
		const opProd = createNeumannOperator(graph, {
			steps: neumannSteps,
			relativeTolerance: 1e-12,
			absoluteTolerance: 1e-15,
			maxIterations: 2000,
		});
		const opExact = createNeumannOperator(graph, {
			steps: neumannSteps,
			relativeTolerance: 1e-15,
			absoluteTolerance: 1e-16,
			maxIterations: 4000,
		});
		const rCG = opProd.apply(qHat);
		const rExact = opExact.apply(qHat);
		const rKernel = opExact.apply(qV1);
		if (!rCG.ok || !rExact.ok || !rKernel.ok) {
			throw new Error(
				`Neumann operator failed in five-term decomposition: cg=${rCG.reason ?? 'ok'}, exact=${rExact.reason ?? 'ok'}, kernel=${rKernel.reason ?? 'ok'}`,
			);
		}
		fCG = rCG.values;
		fExactSolve = rExact.values;
		fKernelOnV1 = rKernel.values;
	}

	// Compute continuous L1 norms on shared cells
	let refL1Den = 0;
	let totalL1Num = 0;
	let solverL1Num = 0;
	let samplingL1Num = 0;
	let kernelL1Num = 0;
	let coverageL1Num = 0;
	let projectionL1Num = 0;
	let telescopeCheckNum = 0;

	for (let idx = 0; idx < orderedLeaves.length; idx++) {
		const cell = orderedLeaves[idx]!;
		const area = cell.coveredAreaM2;
		const eSolver = fCG[idx]! - fExactSolve[idx]!;
		const eSampling = fExactSolve[idx]! - fKernelOnV1[idx]!;
		const eKernel = fKernelOnV1[idx]! - qV1[idx]!;
		const eCoverage = qV1[idx]! - qExact[idx]!;

		solverL1Num += area * Math.abs(eSolver);
		samplingL1Num += area * Math.abs(eSampling);
		kernelL1Num += area * Math.abs(eKernel);
		coverageL1Num += area * Math.abs(eCoverage);

		const { uMin, uMax, vMin, vMax } = cell.bounds;
		const geomArea = (uMax - uMin) * (vMax - vMin);
		const areaScale = geomArea > 0 ? area / geomArea : 1;

		let cellTotalDiff = 0;
		let cellProjDiff = 0;
		let cellRefAbs = 0;
		let cellTeleErr = 0;

		const prodVal = fCG[idx]!;
		const exactAvg = qExact[idx]!;
		const cellTermsSum = eSolver + eSampling + eKernel + eCoverage;

		if (quadratureMode === 'gauss6') {
			const uMid = 0.5 * (uMin + uMax);
			const uHalf = 0.5 * (uMax - uMin);
			const vMid = 0.5 * (vMin + vMax);
			const vHalf = 0.5 * (vMax - vMin);
			for (let i = 0; i < 6; i++) {
				const u = uMid + uHalf * GL6_X[i]!;
				const wi = GL6_W[i]!;
				for (let j = 0; j < 6; j++) {
					const v = vMid + vHalf * GL6_X[j]!;
					const w = wi * GL6_W[j]! * 0.25;
					const rv = refField(u, v);
					const eProj = exactAvg - rv;
					cellTotalDiff += w * Math.abs(prodVal - rv);
					cellProjDiff += w * Math.abs(eProj);
					cellRefAbs += w * Math.abs(rv);
					cellTeleErr += w * Math.abs(prodVal - rv - (cellTermsSum + eProj));
				}
			}
		} else {
			const n = midpointSubdivisions;
			const du = (uMax - uMin) / n;
			const dv = (vMax - vMin) / n;
			const invN2 = 1 / (n * n);
			for (let i = 0; i < n; i++) {
				const u = uMin + (i + 0.5) * du;
				for (let j = 0; j < n; j++) {
					const v = vMin + (j + 0.5) * dv;
					const rv = refField(u, v);
					const eProj = exactAvg - rv;
					cellTotalDiff += Math.abs(prodVal - rv) * invN2;
					cellProjDiff += Math.abs(eProj) * invN2;
					cellRefAbs += Math.abs(rv) * invN2;
					cellTeleErr += Math.abs(prodVal - rv - (cellTermsSum + eProj)) * invN2;
				}
			}
		}

		const wArea = geomArea * areaScale;
		totalL1Num += wArea * cellTotalDiff;
		projectionL1Num += wArea * cellProjDiff;
		refL1Den += wArea * cellRefAbs;
		telescopeCheckNum += wArea * cellTeleErr;
	}

	const norm = refL1Den > 0 ? refL1Den : 1;
	const solverL1 = solverL1Num / norm;
	const samplingL1 = samplingL1Num / norm;
	const kernelL1 = kernelL1Num / norm;
	const coverageL1 = coverageL1Num / norm;
	const projectionL1 = projectionL1Num / norm;
	const totalContinuousL1 = totalL1Num / norm;

	// Exact signed peak-error telescoping decomposition
	const maxOf = (arr: readonly number[]) =>
		arr.reduce((m, v) => (v > m ? v : m), Number.NEGATIVE_INFINITY);
	const pCG = maxOf(fCG);
	const pExactSolve = maxOf(fExactSolve);
	const pKernelV1 = maxOf(fKernelOnV1);
	const pV1 = maxOf(qV1);
	const pExactAvg = maxOf(qExact);
	const invPeak = refPeakValue > 0 ? 1 / refPeakValue : 0;

	const solverPeakRel = (pCG - pExactSolve) * invPeak;
	const samplingPeakRel = (pExactSolve - pKernelV1) * invPeak;
	const kernelPeakRel = (pKernelV1 - pV1) * invPeak;
	const coveragePeakRel = (pV1 - pExactAvg) * invPeak;
	const projectionPeakRel = (pExactAvg - refPeakValue) * invPeak;
	const totalPeakRelError = (pCG - refPeakValue) * invPeak;
	const peakTelescopingResidual = Math.abs(
		totalPeakRelError -
			(solverPeakRel + samplingPeakRel + kernelPeakRel + coveragePeakRel + projectionPeakRel),
	);

	const terms: readonly (readonly ['solver' | 'sampling' | 'kernel' | 'coverage' | 'projection', number])[] = [
		['solver', solverL1],
		['sampling', samplingL1],
		['kernel', kernelL1],
		['coverage', coverageL1],
		['projection', projectionL1],
	];
	let dominantTermByL1: 'solver' | 'sampling' | 'kernel' | 'coverage' | 'projection' = 'sampling';
	let bestVal = -1;
	for (const [name, val] of terms) {
		if (val > bestVal) {
			bestVal = val;
			dominantTermByL1 = name;
		}
	}

	return {
		totalContinuousL1,
		solverL1,
		samplingL1,
		kernelL1,
		coverageL1,
		projectionL1,
		sumOfTermL1s: solverL1 + samplingL1 + kernelL1 + coverageL1 + projectionL1,
		telescopingResidualL1: telescopeCheckNum / norm,
		totalPeakRelError,
		solverPeakRel,
		samplingPeakRel,
		kernelPeakRel,
		coveragePeakRel,
		projectionPeakRel,
		peakTelescopingResidual,
		dominantTermByL1,
	};
}
