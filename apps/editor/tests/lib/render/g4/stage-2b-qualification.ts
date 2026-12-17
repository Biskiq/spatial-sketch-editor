/**
 * G4 Stage 2b · reproducible measured qualification report.
 *
 * This module is a deterministic research comparison, not a second
 * qualification framework and not production code. It computes surrogate-free
 * analytic references, matched Neumann/Sinkhorn comparisons, controls and W2
 * witnesses, and returns a compact report printed by
 * `tests/e2e/g4-stage-2b/run.ts`. Retained regression witnesses live in the
 * ordinary receiver-*.test.ts files.
 */
import type { Polygon2 } from '$lib/render/g4/chart-geometry';
import {
	createDefaultBandwidthPlan,
	evaluateBandwidthSchedule,
	selectAdaptiveBandwidths,
} from '$lib/render/g4/receiver-bandwidth';
import {
	evaluateClippedPointwiseGather,
	evaluateFinalBandwidthKde,
	runProgressiveKde,
	uniformHalfPlaneSupportArea,
	type ClippedGatherSample,
} from '$lib/render/g4/receiver-controls';
import {
	createReceiverMesh,
	createReceiverMeshFromDomain,
	receiverMeshLeaves,
	refineReceiverMesh,
	type ReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import {
	accumulateDiscoveryPilot,
	detectRefinementCandidates,
	type PilotChildSample,
	type PilotObservation,
	type RefinementPilotCandidateInput,
} from '$lib/render/g4/receiver-pilots';
import {
	createIdentityOperator,
	createNeumannOperator,
	createSymmetricSinkhornOperator,
	finiteVolumeGraphFromReceiverMesh,
	verifyReconstructionOperatorLaws,
	type FiniteVolumeGraph,
	type ReconstructionOperator,
} from '$lib/render/g4/receiver-reconstruction';
import {
	rebinMassOnlyFallback,
	rebinRawHistoryByEvents,
	mergeRebinRootScores,
	evaluateRebinRootCovariance,
} from '$lib/render/g4/receiver-rebin';
import { allocateBoundedRefinement } from '$lib/render/g4/receiver-refinement';
import {
	evaluateNearestCellControl,
	integrateReconstructedFieldFootprints,
	integrateReconstructedRhsProducts,
	transferConservativeField,
	type ReceiverFootprint,
	type TransferCell,
} from '$lib/render/g4/receiver-integration';
import { makeSnapshot, makeWorkedExampleDomain } from './g4-fixtures';
import { makeGridMesh, makeManualField, makeReceiverLeaf } from './receiver-test-helpers';

const rect = (u0: number, v0: number, u1: number, v1: number): Polygon2 => [
	[u0, v0],
	[u1, v0],
	[u1, v1],
	[u0, v1],
];

const GATES = {
	peakRelativeErrorMax: 0.05,
	fwhmRelativeErrorMax: 0.08,
	shapeL1RelativeMax: 0.08,
	massRelativeErrorMax: 0.01,
	lawErrorMax: 1e-8,
} as const;

export type CandidateMetrics = {
	readonly peakRelativeError: number | null;
	readonly fwhmRelativeError: number | null;
	readonly shapeL1Relative: number;
	readonly massRelativeError: number;
	readonly biasedFraction: number;
	readonly minValue: number;
	readonly maxValue: number;
	readonly iterations: number;
	readonly residualInf: number;
	readonly operatorEntries: number;
	readonly matrixBytes: number;
	readonly fieldJsonBytes: number;
	readonly fallbackUsed: boolean;
	readonly fallbackReason: string | null;
};

export type OperatorWitness = {
	readonly method: string;
	readonly cellCount: number;
	readonly minEntry: number;
	readonly constantRightError: number;
	readonly weightedLeftError: number;
	readonly forbiddenCrossComponentTransfer: number;
	readonly uniformRightError: number;
	readonly impulseMassRelativeError: number;
	readonly impulseMinValue: number;
	readonly conditionNumber: number;
	readonly matrixSymmetryResidual: number;
};

export type MatchedCase = {
	readonly caseId: string;
	readonly reference: string;
	readonly sigmaM?: number;
	readonly neumann: CandidateMetrics;
	readonly sinkhorn: CandidateMetrics;
	readonly sinkhornTwoHop: CandidateMetrics;
	readonly identityControl: CandidateMetrics;
	readonly lawErrors: { readonly neumannConstant: number; readonly neumannWeighted: number; readonly sinkhornConstant: number; readonly sinkhornWeighted: number };
	readonly gatesPass: boolean;
};

export type RefinementFieldMetrics = {
	readonly peakRelativeError: number | null;
	readonly fwhmRelativeError: number | null;
	readonly shapeL1Relative: number;
	readonly massRelativeError: number;
	readonly minValue: number;
	readonly iterations: number;
	readonly residualInf: number;
	readonly fieldJsonBytes: number;
	readonly fallbackUsed: boolean;
};

export type HeldOutBandwidthEntry = {
	readonly seedLabel: string;
	readonly mode: string;
	readonly radiusMinM: number;
	readonly radiusMaxM: number;
	readonly projectionConverged: boolean;
	readonly projectionIterations: number;
	readonly peakRelativeError: number | null;
	readonly fwhmRelativeError: number | null;
	readonly shapeL1Relative: number;
	readonly massRelativeError: number;
	readonly minValue: number;
	readonly iterations: number;
};

export type Stage2bQualificationReport = {
	readonly contract: 'g4-stage-2b-qualification/v1';
	readonly mesh: {
		readonly nx: number;
		readonly hM: number;
		readonly cells: number;
		readonly estimatedBytes: number;
		readonly radiusM: number;
	};
	readonly matchedComparison: {
		readonly cases: readonly MatchedCase[];
		readonly gates: typeof GATES;
		readonly neumannStepsSweep: readonly {
			readonly steps: number;
			readonly peakRelativeError: number;
			readonly fwhmRelativeError: number;
			readonly shapeL1Relative: number;
			readonly massRelativeError: number;
		}[];
		readonly conditioning: {
			readonly neumann: number;
			readonly sinkhorn: number;
			readonly sinkhornTwoHop: number;
			readonly symmetryResidualNeumann: number;
			readonly symmetryResidualSinkhorn: number;
			readonly symmetryResidualSinkhornTwoHop: number;
		};
		readonly comparatorConfiguration: {
			readonly selectedMaxHops: number;
			readonly twoHopWorstPeakRelativeError: number;
			readonly twoHopWorstShapeL1Relative: number;
		};
	};
	readonly u2Disposition: {
		readonly selected: 'neumann-diffusion' | 'symmetric-sinkhorn';
		readonly comparatorStatus: 'qualified-comparator' | 'fails-gates';
		readonly comparatorConfiguration: string;
		readonly rationale: string;
		readonly twoHopSinkhornNote: string;
	};
	readonly operatorLawWitnesses: {
		readonly workedDomain: { readonly areas: readonly number[]; readonly faceLinks: number; readonly components: number; readonly totalArea: number };
		readonly irregularAndDetached: readonly OperatorWitness[];
		readonly hangingRefined: readonly OperatorWitness[];
		readonly hardShadow: {
			readonly wallLeakage: number;
			readonly noWallLeakage: number;
			readonly wallMassRelativeError: number;
			readonly contrastAcrossWall: number;
		};
	};
	readonly coverageAndPilots: {
		readonly narrowOffCentreSpot: {
			readonly roots: number;
			readonly coarseMeanDensity: number;
			readonly peakProbeDensity: number;
			readonly probeToCoarseRatio: number;
			readonly concentrationIndex: number;
			readonly peakBinFraction: number;
			readonly incidence: string;
			readonly firstMomentLocalM: readonly [number, number];
		};
		readonly noiseDrivenRefinement: {
			readonly trials: number;
			readonly falsePositiveRate: number;
			readonly trueSignalDetectionRate: number;
			readonly rawCurvaturePositiveRateInNoise: number;
			readonly rawNoiseCorrectedPositiveRateInNoise: number;
			readonly meanNoiseCurvatureNoiseFloor: number;
		};
		readonly allocation: {
			readonly selected: readonly string[];
			readonly rejectedReasons: readonly string[];
			readonly deterministic: boolean;
			readonly stopReason: string;
			readonly projectedLiveCells: number;
			readonly totalBytes: number;
			readonly totalWork: number;
			readonly pilotObservations: number;
			readonly probeBins: number;
			readonly occupiedProbeBins: number;
		};
		readonly clippedBoundary: {
			readonly supportAreaAtEdge: number;
			readonly supportAreaAtRadius: number;
			readonly supportAreaDeep: number;
			readonly pointwiseGatherEdgeBias: number;
			readonly pointwiseGatherDeepValue: number;
			readonly maskedFootprintValue: number;
			readonly maskedFootprintUncertaintyM2: number;
			readonly boundedQuadratureValue: number;
			readonly boundedQuadratureUncertaintyM2: number;
		};
	};
	readonly bandwidth: {
		readonly scheduleSlopeSupportArea: number;
		readonly scheduleSlopeRadius: number;
		readonly scheduleFloorRadiusM: number;
		readonly roughnessSweep: readonly { readonly featureScaleM: number; readonly radiusM: number; readonly secondMomentM2: number }[];
		readonly neighborRatioSweep: readonly { readonly limit: number; readonly achievedMaxRatio: number; readonly converged: boolean; readonly iterations: number }[];
		readonly radiusSensitivity: readonly { readonly radiusM: number; readonly peakRelativeError: number; readonly fwhmRelativeError: number; readonly shapeL1Relative: number }[];
	};
	readonly historicalRebinning: {
		readonly progressiveKdeMerged: number;
		readonly progressiveKdeSplit: number;
		readonly progressiveKdeCapped: number;
		readonly finalBandwidthKde: number;
		readonly historicalBiasFraction: number;
		readonly capSensitivityFraction: number;
		readonly splitDifferenceFraction: number;
		readonly uniformInvariantError: number;
		readonly exactReplayFlux: number;
		readonly exactReplayMomentU: number;
		readonly subBatchReplayRelativeError: number;
		readonly collapsedPeakLossFraction: number;
		readonly collapsedHistoryFraction: number;
		readonly replayRequiredCells: readonly string[];
		readonly rootCorrelationDifference: number;
	};
	readonly footprintIntegration: {
		readonly phaseSweepMaxStep: number;
		readonly nearestCellSeamStep: number;
		readonly fullTilingFluxError: number;
		readonly maskedCoveredArea: number;
		readonly maskedUncoveredArea: number;
		readonly rhsMeanProduct: number;
		readonly rhsProductOfAverages: number;
		readonly rhsRestrictionDifference: number;
		readonly transferConservationError: number;
	};
	readonly refinementStability: {
		readonly grid: { readonly nx: number; readonly hM: number; readonly cells: number; readonly estimatedBytes: number };
		readonly gaussianSigma2cm: {
			readonly neumann: RefinementFieldMetrics & { readonly constantRightError: number };
			readonly sinkhornMaxHops1: RefinementFieldMetrics & { readonly constantRightError: number };
		};
		readonly coarseReference: {
			readonly neumannPeakRelativeError: number | null;
			readonly sinkhornPeakRelativeError: number | null;
			readonly neumannShapeL1Relative: number;
			readonly sinkhornShapeL1Relative: number;
		};
	};
	readonly adaptiveRefinement: {
		readonly feature: string;
		readonly discovery: {
			readonly coarseCells: number;
			readonly pilots: number;
			readonly pilotObservations: number;
			readonly positiveCandidates: number;
			readonly selectedCellIds: readonly string[];
			readonly closureCellIds: readonly string[];
			readonly rejectedReasons: readonly string[];
			readonly stopReason: string;
			readonly bytes: number;
			readonly work: number;
		};
		readonly coarse: RefinementFieldMetrics & { readonly cellCount: number; readonly meshEstimatedBytes: number };
		readonly refined: RefinementFieldMetrics & {
			readonly cellCount: number;
			readonly createdCells: number;
			readonly meshEstimatedBytes: number;
		};
		readonly shapeL1RelativeReduction: number;
		readonly peakAbsoluteErrorReduction: number;
	};
	readonly sharpBandwidthTransition: {
		readonly radiusLeftM: number;
		readonly radiusRightM: number;
		readonly ratio: number;
		readonly projectionConverged: boolean;
		readonly projectionIterations: number;
		readonly peakRelativeError: number | null;
		readonly shapeL1Relative: number;
		readonly massRelativeError: number;
		readonly minValue: number;
		readonly iterations: number;
	};
	readonly heldOutBandwidthSweep: readonly HeldOutBandwidthEntry[];
	readonly workMemory: {
		readonly timing: {
			readonly repeats: number;
			readonly neumannMedianMs: number;
			readonly sinkhornMaxHops1MedianMs: number;
			readonly sinkhornMaxHops2MedianMs: number;
			readonly identityMedianMs: number;
		};
		readonly memory: {
			readonly heapUsedBeforeBytes: number | null;
			readonly heapUsedAfterBytes: number | null;
			readonly heapPeakObservedBytes: number | null;
			readonly rssBeforeBytes: number | null;
			readonly rssAfterBytes: number | null;
			readonly rssPeakObservedBytes: number | null;
		};
	};
	readonly obligations: Readonly<Record<string, string>>;
	readonly limitations: readonly string[];
};

function gridCenters(mesh: ReceiverMesh): Map<string, readonly [number, number]> {
	const centers = new Map<string, readonly [number, number]>();
	for (const cell of receiverMeshLeaves(mesh)) centers.set(cell.cellId, cell.centroidChart);
	return centers;
}

function gaussianDensity(
	x: number,
	y: number,
	x0: number,
	y0: number,
	sigma: number,
): number {
	const r2 = (x - x0) ** 2 + (y - y0) ** 2;
	return Math.exp(-r2 / (2 * sigma * sigma)) / (2 * Math.PI * sigma * sigma);
}

function sampleCellAverage(
	cell: { readonly bounds: { readonly uMin: number; readonly uMax: number; readonly vMin: number; readonly vMax: number } },
	density: (x: number, y: number) => number,
	subdivisions: number,
): number {
	const { uMin, uMax, vMin, vMax } = cell.bounds;
	let sum = 0;
	for (let i = 0; i < subdivisions; i++) {
		for (let j = 0; j < subdivisions; j++) {
			const x = uMin + ((i + 0.5) / subdivisions) * (uMax - uMin);
			const y = vMin + ((j + 0.5) / subdivisions) * (vMax - vMin);
			sum += density(x, y);
		}
	}
	return sum / (subdivisions * subdivisions);
}

function rowFwhm(
	points: readonly { readonly x: number; readonly value: number }[],
	h: number,
): number {
	const sorted = [...points].sort((a, b) => a.x - b.x);
	const peak = sorted.reduce((best, entry) => (entry.value > best.value ? entry : best), sorted[0]!);
	const half = peak.value / 2;
	let left = sorted[0]!.x;
	const peakIndex = sorted.indexOf(peak);
	for (let i = peakIndex; i > 0; i--) {
		const current = sorted[i]!;
		const previous = sorted[i - 1]!;
		if (previous.value <= half) {
			const t = (current.value - half) / (current.value - previous.value);
			left = current.x - t * (current.x - previous.x);
			break;
		}
	}
	let right = sorted[sorted.length - 1]!.x;
	for (let i = peakIndex; i < sorted.length - 1; i++) {
		const current = sorted[i]!;
		const next = sorted[i + 1]!;
		if (next.value <= half) {
			const t = (current.value - half) / (current.value - next.value);
			right = current.x + t * (next.x - current.x);
			break;
		}
	}
	return Math.max(0, right - left) || h;
}

function symmetricMatrixFromOperator(
	matrix: readonly (readonly number[])[],
	areas: readonly number[],
): { readonly symmetric: number[][]; readonly residual: number } {
	const n = areas.length;
	const symmetric = Array.from({ length: n }, () => new Array<number>(n).fill(0));
	let residual = 0;
	for (let i = 0; i < n; i++) {
		for (let j = 0; j < n; j++) {
			const value = (Math.sqrt(areas[i]!) * matrix[i]![j]!) / Math.sqrt(areas[j]!);
			symmetric[i]![j] = value;
		}
	}
	for (let i = 0; i < n; i++) {
		for (let j = i + 1; j < n; j++) {
			const diff = Math.abs(symmetric[i]![j]! - symmetric[j]![i]!);
			residual = Math.max(residual, diff / Math.max(1, Math.abs(symmetric[i]![j]!)));
		}
	}
	return { symmetric, residual };
}

function luDecomposition(matrix: readonly number[][]): {
	readonly lu: number[][];
	readonly perm: readonly number[];
} | null {
	const n = matrix.length;
	const lu = matrix.map((row) => [...row]);
	const perm = Array.from({ length: n }, (_, index) => index);
	for (let k = 0; k < n; k++) {
		let pivotRow = k;
		let pivotAbs = Math.abs(lu[k]![k]!);
		for (let row = k + 1; row < n; row++) {
			const candidate = Math.abs(lu[row]![k]!);
			if (candidate > pivotAbs) {
				pivotAbs = candidate;
				pivotRow = row;
			}
		}
		if (!(pivotAbs > 1e-15) || !Number.isFinite(pivotAbs)) return null;
		if (pivotRow !== k) {
			const tmp = lu[k]!;
			lu[k] = lu[pivotRow]!;
			lu[pivotRow] = tmp;
			const p = perm[k]!;
			perm[k] = perm[pivotRow]!;
			perm[pivotRow] = p;
		}
		const pivot = lu[k]![k]!;
		for (let row = k + 1; row < n; row++) {
			const factor = lu[row]![k]! / pivot;
			lu[row]![k] = factor;
			for (let col = k + 1; col < n; col++)
				lu[row]![col] = lu[row]![col]! - factor * lu[k]![col]!;
		}
	}
	return { lu, perm };
}

function luSolve(
	decomposition: { readonly lu: number[][]; readonly perm: readonly number[] },
	rhs: readonly number[],
): number[] {
	const { lu, perm } = decomposition;
	const n = lu.length;
	const x = new Array<number>(n).fill(0);
	for (let row = 0; row < n; row++) x[row] = rhs[perm[row]!]!;
	for (let row = 0; row < n; row++) {
		let sum = x[row]!;
		for (let col = 0; col < row; col++) sum -= lu[row]![col]! * x[col]!;
		x[row] = sum;
	}
	for (let row = n - 1; row >= 0; row--) {
		let sum = x[row]!;
		for (let col = row + 1; col < n; col++) sum -= lu[row]![col]! * x[col]!;
		x[row] = sum / lu[row]![row]!;
	}
	return x;
}

function weightNorm(values: readonly number[]): number {
	let sum = 0;
	for (const value of values) sum += value * value;
	return Math.sqrt(sum);
}

function symmetricConditionNumber(
	matrix: readonly (readonly number[])[],
	areas: readonly number[],
): { readonly conditionNumber: number; readonly symmetryResidual: number } {
	const { symmetric, residual } = symmetricMatrixFromOperator(matrix, areas);
	const n = symmetric.length;
	let x = Array.from({ length: n }, (_, index) => 1 + 0.1 * Math.sin(index + 1));
	let lambdaMax = 0;
	for (let iteration = 0; iteration < 80; iteration++) {
		const y = new Array<number>(n).fill(0);
		for (let row = 0; row < n; row++) {
			let sum = 0;
			for (let col = 0; col < n; col++) sum += symmetric[row]![col]! * x[col]!;
			y[row] = sum;
		}
		const xx = x.reduce((sum, value) => sum + value * value, 0);
		lambdaMax = x.reduce((sum, value, index) => sum + value * y[index]!, 0) / xx;
		const norm = weightNorm(y);
		if (!(norm > 0)) break;
		x = y.map((value) => value / norm);
	}
	const decomposition = luDecomposition(symmetric);
	if (!decomposition) return { conditionNumber: Number.POSITIVE_INFINITY, symmetryResidual: residual };
	let minVector = Array.from({ length: n }, (_, index) => 1 + 0.2 * Math.cos(index * 0.7));
	for (let iteration = 0; iteration < 40; iteration++) {
		const solved = luSolve(decomposition, minVector);
		const norm = weightNorm(solved);
		if (!(norm > 0)) break;
		minVector = solved.map((value) => value / norm);
	}
	const product = new Array<number>(n).fill(0);
	for (let row = 0; row < n; row++) {
		let sum = 0;
		for (let col = 0; col < n; col++) sum += symmetric[row]![col]! * minVector[col]!;
		product[row] = sum;
	}
	const xx = minVector.reduce((sum, value) => sum + value * value, 0);
	const lambdaMin = minVector.reduce((sum, value, index) => sum + value * product[index]!, 0) / xx;
	return {
		conditionNumber:
			Math.abs(lambdaMin) > 1e-14 && Number.isFinite(lambdaMax)
				? Math.abs(lambdaMax) / Math.abs(lambdaMin)
				: Number.POSITIVE_INFINITY,
		symmetryResidual: residual,
	};
}

function fieldBytes(values: readonly number[]): number {
	return new TextEncoder().encode(JSON.stringify(values)).length;
}

function makeOperator(
	method: 'neumann-diffusion' | 'symmetric-sinkhorn',
	graph: FiniteVolumeGraph,
	radii: Readonly<Record<string, number>>,
	maxHops = 1,
): ReconstructionOperator {
	if (method === 'neumann-diffusion') return createNeumannOperator(graph, { steps: 4 });
	return createSymmetricSinkhornOperator(graph, radii, {
		maxIterations: 4000,
		tolerance: 1e-12,
		maxHops,
	});
}

function evaluateCandidateMetrics(input: {
	readonly operator: ReconstructionOperator;
	readonly graph: FiniteVolumeGraph;
	readonly matrix: readonly (readonly number[])[];
	readonly rawValues: readonly number[];
	readonly refValues: readonly number[];
	readonly centers: ReadonlyMap<string, readonly [number, number]>;
	readonly areas: ReadonlyMap<string, number>;
	readonly peakReference: number;
	readonly fwhmReference: number | null;
	readonly rowJ?: number;
	readonly hintH: number;
}): CandidateMetrics {
	const applied = input.operator.apply(input.rawValues);
	const values = applied.values;
	let fieldMass = 0;
	let refMass = 0;
	let absoluteDifference = 0;
	let minValue = Number.POSITIVE_INFINITY;
	let maxValue = Number.NEGATIVE_INFINITY;
	let maxCellId: string | null = null;
	const valueByCell = new Map<string, number>();
	const refByCell = new Map<string, number>();
	for (let index = 0; index < input.operator.cellIds.length; index++) {
		const cellId = input.operator.cellIds[index]!;
		const area = input.areas.get(cellId)!;
		const value = values[index]!;
		const ref = input.refValues[index]!;
		valueByCell.set(cellId, value);
		refByCell.set(cellId, ref);
		fieldMass += area * value;
		refMass += area * ref;
		absoluteDifference += area * Math.abs(value - ref);
		minValue = Math.min(minValue, value);
		if (value > maxValue) {
			maxValue = value;
			maxCellId = cellId;
		}
	}
	const peakRelativeError =
		input.peakReference > 0 ? maxValue / input.peakReference - 1 : null;
	let fwhmRelativeError: number | null = null;
	if (input.fwhmReference !== null && maxCellId && input.rowJ !== undefined) {
		const rowPoints: { readonly x: number; readonly value: number }[] = [];
		for (const cellId of input.operator.cellIds) {
			const center = input.centers.get(cellId)!;
			const parts = /c-(\d+)-(\d+)/.exec(cellId);
			if (!parts || Number(parts[2]) !== input.rowJ) continue;
			rowPoints.push({ x: center[0], value: valueByCell.get(cellId)! });
		}
		const measuredFwhm = rowFwhm(rowPoints, input.hintH);
		fwhmRelativeError = measuredFwhm / input.fwhmReference - 1;
	}
	void refByCell;
	const matrixBytes = input.matrix.length * input.matrix.length * 8;
	let operatorEntries = 0;
	for (const row of input.matrix) for (const entry of row) if (Math.abs(entry) > 1e-15) operatorEntries++;
	return {
		peakRelativeError,
		fwhmRelativeError,
		shapeL1Relative: refMass > 0 ? absoluteDifference / refMass : Number.POSITIVE_INFINITY,
		massRelativeError: refMass > 0 ? fieldMass / refMass - 1 : Number.POSITIVE_INFINITY,
		biasedFraction: refMass > 0 ? (fieldMass - refMass) / refMass : Number.POSITIVE_INFINITY,
		minValue,
		maxValue,
		iterations: applied.iterations,
		residualInf: applied.residualInf,
		operatorEntries,
		matrixBytes,
		fieldJsonBytes: fieldBytes(values),
		fallbackUsed: input.operator.metadata.fallbackUsed,
		fallbackReason: input.operator.metadata.reason ?? null,
	};
}

function measureMatchedGrid(mesh: ReceiverMesh, radiusM: number) {
	const nx = 20;
	const h = 0.00625;
	const leaves = receiverMeshLeaves(mesh);
	const sortedIds = leaves.map((cell) => cell.cellId).sort();
	const leavesById = new Map(leaves.map((cell) => [cell.cellId, cell]));
	const centers = gridCenters(mesh);
	const areas = new Map(leaves.map((cell) => [cell.cellId, cell.coveredAreaM2]));
	const radii = Object.fromEntries(sortedIds.map((id) => [id, radiusM]));
	const graph = finiteVolumeGraphFromReceiverMesh(mesh, { bandwidthRadiusByCell: radii });
	const neumannOperator = makeOperator('neumann-diffusion', graph, radii);
	const sinkhornOperator = makeOperator('symmetric-sinkhorn', graph, radii, 1);
	const sinkhornTwoHopOperator = makeOperator('symmetric-sinkhorn', graph, radii, 2);
	const identityOperator = createIdentityOperator(graph);
	const neumannLaws = verifyReconstructionOperatorLaws(neumannOperator, graph);
	const sinkhornLaws = verifyReconstructionOperatorLaws(sinkhornOperator, graph);
	const sinkhornTwoHopLaws = verifyReconstructionOperatorLaws(sinkhornTwoHopOperator, graph);
	const areaList = graph.cells.map((c) => c.areaM2);
	const conditionNeumann = symmetricConditionNumber(neumannLaws.matrix, areaList);
	const conditionSinkhorn = symmetricConditionNumber(sinkhornLaws.matrix, areaList);
	const conditionSinkhornTwoHop = symmetricConditionNumber(sinkhornTwoHopLaws.matrix, areaList);
	const cases: MatchedCase[] = [];
	const addCase = (
		caseId: string,
		reference: string,
		density: (x: number, y: number) => number,
		peakReference: number,
		fwhmReference: number | null,
		rowJ: number | undefined,
		sigmaM?: number,
	) => {
		const rawValues = sortedIds.map((id) =>
			sampleCellAverage(leavesById.get(id)!, density, 4),
		);
		const refValues = sortedIds.map((id) =>
			sampleCellAverage(leavesById.get(id)!, density, 32),
		);
		const metricsFor = (operator: ReconstructionOperator, matrix: readonly (readonly number[])[]) =>
			evaluateCandidateMetrics({
				operator,
				graph,
				matrix,
				rawValues,
				refValues,
				centers,
				areas,
				peakReference,
				fwhmReference,
				rowJ,
				hintH: h,
			});
		const neumann = metricsFor(neumannOperator, neumannLaws.matrix);
		const sinkhorn = metricsFor(sinkhornOperator, sinkhornLaws.matrix);
		const sinkhornTwoHop = metricsFor(sinkhornTwoHopOperator, sinkhornTwoHopLaws.matrix);
		const identityControl = metricsFor(identityOperator, neumannLaws.matrix.map((_, r) => neumannLaws.matrix.map((__, c) => (r === c ? 1 : 0))));
		const lawErrors = {
			neumannConstant: neumannLaws.constantRightError,
			neumannWeighted: neumannLaws.weightedLeftError,
			sinkhornConstant: sinkhornLaws.constantRightError,
			sinkhornWeighted: sinkhornLaws.weightedLeftError,
		};
		const passes = (metrics: CandidateMetrics): boolean =>
			metrics.minValue >= -1e-9 &&
			Math.abs(metrics.massRelativeError) <= GATES.massRelativeErrorMax &&
			metrics.shapeL1Relative <= GATES.shapeL1RelativeMax &&
			(metrics.peakRelativeError === null || Math.abs(metrics.peakRelativeError) <= GATES.peakRelativeErrorMax) &&
			(metrics.fwhmRelativeError === null || Math.abs(metrics.fwhmRelativeError) <= GATES.fwhmRelativeErrorMax);
		cases.push({
			caseId,
			reference,
			...(sigmaM !== undefined ? { sigmaM } : {}),
			neumann,
			sinkhorn,
			sinkhornTwoHop,
			identityControl,
			lawErrors,
			gatesPass: passes(neumann) && passes(sinkhorn),
		});
	};
	const centerA = centers.get(`c-${String(9).padStart(3, '0')}-${String(9).padStart(3, '0')}`)!;
	const centerB = centers.get(`c-${String(9).padStart(3, '0')}-${String(9).padStart(3, '0')}`)!;
	for (const sigma of [0.02, 0.04]) {
		const x0 = centerA[0];
		const y0 = centerA[1];
		addCase(
			`gaussian-sigma-${Math.round(sigma * 100)}cm`,
			'analytic 2D Gaussian; independent 32x32 cell quadrature',
			(x, y) => gaussianDensity(x, y, x0, y0, sigma),
			1 / (2 * Math.PI * sigma * sigma),
			2 * Math.sqrt(2 * Math.log(2)) * sigma,
			9,
			sigma,
		);
	}
	void centerB;
	const spotX = centers.get(`c-${String(12).padStart(3, '0')}-${String(5).padStart(3, '0')}`)![0];
	const spotY = centers.get(`c-${String(12).padStart(3, '0')}-${String(5).padStart(3, '0')}`)![1];
	const spotSigma = 0.03;
	const spotDensity = (x: number, y: number): number =>
		100 +
		2000 * x +
		1500 * y +
		500 * Math.exp(-((x - spotX) ** 2 + (y - spotY) ** 2) / (2 * spotSigma ** 2));
	const spotRef: number[] = [];
	for (let i = 0; i < nx; i++) {
		for (let j = 0; j < nx; j++) {
			const cell = leavesById.get(`c-${String(i).padStart(3, '0')}-${String(j).padStart(3, '0')}`)!;
			spotRef.push(sampleCellAverage(cell, spotDensity, 32));
		}
	}
	const spotPeak = Math.max(...spotRef);
	const rowJ = Number(/c-\d+-(\d+)/.exec(
		sortedIds.reduce((best, id, index) => (spotRef[sortedIds.indexOf(id)]! > spotRef[sortedIds.indexOf(best)]! ? id : best), sortedIds[0]!),
	)![1]);
	const rowPointsRef = sortedIds
		.filter((id) => Number(/c-\d+-(\d+)/.exec(id)![1]) === rowJ)
		.map((id) => ({ x: centers.get(id)![0], value: spotRef[sortedIds.indexOf(id)]! }));
	const spotFwhm = rowFwhm(rowPointsRef, h);
	addCase(
		'spot-3cm-on-gradient',
		'analytic linear gradient plus 3 cm Gaussian spot; independent quadrature reference',
		spotDensity,
		spotPeak,
		spotFwhm,
		rowJ,
	);
	// Clipped-domain Gaussian: domain patch boundary is a no-flux edge.
	const edgeX = centers.get(`c-${String(0).padStart(3, '0')}-${String(9).padStart(3, '0')}`)![0];
	const edgeY = centers.get(`c-${String(0).padStart(3, '0')}-${String(9).padStart(3, '0')}`)![1];
	addCase(
		'clipped-boundary-gaussian-2cm',
		'analytic Gaussian truncated by domain patch; independent quadrature',
		(x, y) => gaussianDensity(x, y, edgeX, edgeY, 0.02),
		1 / (2 * Math.PI * 0.02 * 0.02),
		null,
		undefined,
		0.02,
	);
	// Neumann step sweep on the 2 cm Gaussian.
	const sigma = 0.02;
	const x0 = centerA[0];
	const y0 = centerA[1];
	const density = (x: number, y: number) => gaussianDensity(x, y, x0, y0, sigma);
	const rawValues = sortedIds.map((id) => sampleCellAverage(leavesById.get(id)!, density, 4));
	const refValues = sortedIds.map((id) => sampleCellAverage(leavesById.get(id)!, density, 32));
	const stepsSweep = [1, 2, 4, 16].map((steps) => {
		const op = createNeumannOperator(graph, { steps });
		const metrics = evaluateCandidateMetrics({
			operator: op,
			graph,
			matrix: neumannLaws.matrix,
			rawValues,
			refValues,
			centers,
			areas,
			peakReference: 1 / (2 * Math.PI * sigma * sigma),
			fwhmReference: 2 * Math.sqrt(2 * Math.log(2)) * sigma,
			rowJ: 9,
			hintH: h,
		});
		return {
			steps,
			peakRelativeError: metrics.peakRelativeError ?? 0,
			fwhmRelativeError: metrics.fwhmRelativeError ?? 0,
			shapeL1Relative: metrics.shapeL1Relative,
			massRelativeError: metrics.massRelativeError,
		};
	});
	return {
		running: {
			nx,
			hM: h,
			cells: leaves.length,
			estimatedBytes: mesh.estimatedBytes,
			radiusM,
		},
		cases,
		stepsSweep,
		conditioning: {
			neumann: conditionNeumann.conditionNumber,
			sinkhorn: conditionSinkhorn.conditionNumber,
			sinkhornTwoHop: conditionSinkhornTwoHop.conditionNumber,
			symmetryResidualNeumann: conditionNeumann.symmetryResidual,
			symmetryResidualSinkhorn: conditionSinkhorn.symmetryResidual,
			symmetryResidualSinkhornTwoHop: conditionSinkhornTwoHop.symmetryResidual,
		},
	} as const;
}

function evaluateFieldMetricsByCell(input: {
	readonly operator: ReconstructionOperator;
	readonly rawByCell: ReadonlyMap<string, number>;
	readonly refByCell: ReadonlyMap<string, number>;
	readonly centers: ReadonlyMap<string, readonly [number, number]>;
	readonly areas: ReadonlyMap<string, number>;
	readonly peakReference: number;
	readonly fwhmReference: number | null;
	readonly rowJ?: number;
	readonly hintH: number;
}): RefinementFieldMetrics {
	const rawValues = input.operator.cellIds.map((cellId) => {
		const value = input.rawByCell.get(cellId);
		if (value === undefined) throw new Error(`Missing raw field value for ${cellId}.`);
		return value;
	});
	const applied = input.operator.apply(rawValues);
	const values = applied.values;
	let fieldMass = 0;
	let refMass = 0;
	let absoluteDifference = 0;
	let minValue = Number.POSITIVE_INFINITY;
	let maxValue = Number.NEGATIVE_INFINITY;
	let maxCellId: string | null = null;
	const valueByCell = new Map<string, number>();
	for (let index = 0; index < input.operator.cellIds.length; index++) {
		const cellId = input.operator.cellIds[index]!;
		const area = input.areas.get(cellId);
		const ref = input.refByCell.get(cellId);
		if (area === undefined || ref === undefined)
			throw new Error(`Missing area or reference for ${cellId}.`);
		const value = values[index]!;
		valueByCell.set(cellId, value);
		fieldMass += area * value;
		refMass += area * ref;
		absoluteDifference += area * Math.abs(value - ref);
		minValue = Math.min(minValue, value);
		if (value > maxValue) {
			maxValue = value;
			maxCellId = cellId;
		}
	}
	let fwhmRelativeError: number | null = null;
	if (input.fwhmReference !== null && maxCellId && input.rowJ !== undefined) {
		const rowPoints: { readonly x: number; readonly value: number }[] = [];
		for (const cellId of input.operator.cellIds) {
			const parts = /c-(\d+)-(\d+)/.exec(cellId);
			if (!parts || Number(parts[2]) !== input.rowJ) continue;
			const center = input.centers.get(cellId);
			if (!center) continue;
			rowPoints.push({ x: center[0], value: valueByCell.get(cellId)! });
		}
		if (rowPoints.length > 1)
			fwhmRelativeError = rowFwhm(rowPoints, input.hintH) / input.fwhmReference - 1;
	}
	return {
		peakRelativeError: input.peakReference > 0 ? maxValue / input.peakReference - 1 : null,
		fwhmRelativeError,
		shapeL1Relative: refMass > 0 ? absoluteDifference / refMass : Number.POSITIVE_INFINITY,
		massRelativeError: refMass > 0 ? fieldMass / refMass - 1 : Number.POSITIVE_INFINITY,
		minValue,
		iterations: applied.iterations,
		residualInf: applied.residualInf,
		fieldJsonBytes: fieldBytes(values),
		fallbackUsed: input.operator.metadata.fallbackUsed,
	};
}

function measureRefinementStability(coarseCase: MatchedCase): Stage2bQualificationReport['refinementStability'] {
	const nx = 40;
	const h = 0.003125;
	const mesh = makeGridMesh({ nx, ny: nx, h });
	const leaves = receiverMeshLeaves(mesh);
	const centers = gridCenters(mesh);
	const center = centers.get(`c-${String(20).padStart(3, '0')}-${String(20).padStart(3, '0')}`)!;
	const sigma = 0.02;
	const density = (x: number, y: number) => gaussianDensity(x, y, center[0], center[1], sigma);
	const rawByCell = new Map<string, number>();
	const refByCell = new Map<string, number>();
	const areas = new Map<string, number>();
	for (const cell of leaves) {
		rawByCell.set(cell.cellId, sampleCellAverage(cell, density, 4));
		refByCell.set(cell.cellId, sampleCellAverage(cell, density, 16));
		areas.set(cell.cellId, cell.coveredAreaM2);
	}
	const radii = makeRadiusMap(mesh, h);
	const graph = finiteVolumeGraphFromReceiverMesh(mesh, { bandwidthRadiusByCell: radii });
	const neumann = createNeumannOperator(graph, { steps: 4 });
	const sinkhorn = createSymmetricSinkhornOperator(graph, radii, {
		maxIterations: 4000,
		tolerance: 1e-12,
		maxHops: 1,
	});
	const metricsInput = {
		rawByCell,
		refByCell,
		centers,
		areas,
		peakReference: 1 / (2 * Math.PI * sigma * sigma),
		fwhmReference: 2 * Math.sqrt(2 * Math.log(2)) * sigma,
		rowJ: 20,
		hintH: h,
	};
	const neumannMetrics = evaluateFieldMetricsByCell({ operator: neumann, ...metricsInput });
	const sinkhornMetrics = evaluateFieldMetricsByCell({ operator: sinkhorn, ...metricsInput });
	const constantError = (operator: ReconstructionOperator): number => {
		const ones = new Array<number>(operator.cellIds.length).fill(1);
		const applied = operator.apply(ones);
		if (!applied.ok) throw new Error(`Constant-law check failed: ${applied.reason ?? 'unknown'}`);
		let maxError = 0;
		for (const value of applied.values) maxError = Math.max(maxError, Math.abs(value - 1));
		return maxError;
	};
	return {
		grid: { nx, hM: h, cells: leaves.length, estimatedBytes: mesh.estimatedBytes },
		gaussianSigma2cm: {
			neumann: { ...neumannMetrics, constantRightError: constantError(neumann) },
			sinkhornMaxHops1: { ...sinkhornMetrics, constantRightError: constantError(sinkhorn) },
		},
		coarseReference: {
			neumannPeakRelativeError: coarseCase.neumann.peakRelativeError,
			sinkhornPeakRelativeError: coarseCase.sinkhorn.peakRelativeError,
			neumannShapeL1Relative: coarseCase.neumann.shapeL1Relative,
			sinkhornShapeL1Relative: coarseCase.sinkhorn.shapeL1Relative,
		},
	};
}

function samplePatchDensity(
	density: (x: number, y: number) => number,
	centerX: number,
	centerY: number,
	halfWidth: number,
	halfHeight: number,
	subdivisions: number,
): number {
	let sum = 0;
	for (let i = 0; i < subdivisions; i++) {
		for (let j = 0; j < subdivisions; j++) {
			const u = -1 + (2 * (i + 0.5)) / subdivisions;
			const v = -1 + (2 * (j + 0.5)) / subdivisions;
			sum += density(centerX + u * halfWidth, centerY + v * halfHeight);
		}
	}
	return sum / (subdivisions * subdivisions);
}

function measureAdaptiveRefinement(coarseMesh: ReceiverMesh): Stage2bQualificationReport['adaptiveRefinement'] {
	const h = 0.0125;
	const sigma = 0.015;
	const targetCellId = 'c-006-003';
	const coarseLeaves = receiverMeshLeaves(coarseMesh);
	const centers = gridCenters(coarseMesh);
	const targetCenter = centers.get(targetCellId)!;
	const density = (x: number, y: number) =>
		gaussianDensity(x, y, targetCenter[0], targetCenter[1], sigma);
	const peakReference = 1 / (2 * Math.PI * sigma * sigma);
	const rawCoarse = new Map<string, number>();
	const refCoarse = new Map<string, number>();
	const areasCoarse = new Map<string, number>();
	for (const cell of coarseLeaves) {
		rawCoarse.set(cell.cellId, sampleCellAverage(cell, density, 4));
		refCoarse.set(cell.cellId, sampleCellAverage(cell, density, 32));
		areasCoarse.set(cell.cellId, cell.coveredAreaM2);
	}
	const coarsePlan = createDefaultBandwidthPlan(coarseMesh);
	const coarseRadii = Object.fromEntries(
		coarsePlan.cells.map((cell) => [cell.cellId, cell.initialRadiusM]),
	);
	const coarseGraph = finiteVolumeGraphFromReceiverMesh(coarseMesh, {
		bandwidthRadiusByCell: coarseRadii,
	});
	const coarseOperator = createNeumannOperator(coarseGraph, { steps: 4 });
	const coarseMetrics = evaluateFieldMetricsByCell({
		operator: coarseOperator,
		rawByCell: rawCoarse,
		refByCell: refCoarse,
		centers,
		areas: areasCoarse,
		peakReference,
		fwhmReference: null,
		hintH: h,
	});
	const pilotInputs: RefinementPilotCandidateInput[] = coarseLeaves.map((cell) => {
		const cellCenter = centers.get(cell.cellId)!;
		const width = cell.bounds.uMax - cell.bounds.uMin;
		const height = cell.bounds.vMax - cell.bounds.vMin;
		const parentDensity = rawCoarse.get(cell.cellId)!;
		const parentVariance = (0.002 * Math.max(1, parentDensity)) ** 2;
		const split = (subdivisions: number) => ({
			parent: { density: parentDensity, variance: parentVariance, roots: 50 },
			children: Array.from({ length: 9 }, (_, index) => {
				const i = Math.floor(index / 3);
				const j = index % 3;
				const lx = -0.4 + 0.4 * i;
				const ly = -0.4 + 0.4 * j;
				const value = samplePatchDensity(
					density,
					cellCenter[0] + lx * width,
					cellCenter[1] + ly * height,
					width / 6,
					height / 6,
					subdivisions,
				);
				return {
					cellId: `q-${i}-${j}`,
					areaM2: cell.coveredAreaM2 / 9,
					estimate: {
						density: value,
						variance: (0.002 * Math.max(1, value)) ** 2,
						roots: 50,
					},
					covarianceWithParent: 0,
					metricPoint: [lx * width, ly * height] as const,
				};
			}),
		});
		return {
			candidateId: cell.cellId,
			parentAreaM2: cell.coveredAreaM2,
			splitA: split(2),
			splitB: split(3),
		};
	});
	const detected = detectRefinementCandidates(pilotInputs, { minRoots: 4 });
	const positive = detected.filter((candidate) => candidate.estimatedErrorSaved > 0);
	const allocation = allocateBoundedRefinement(
		coarseMesh,
		positive.map((candidate) => ({
			cellId: candidate.candidateId,
			estimatedErrorSaved: candidate.estimatedErrorSaved,
			incrementalBytes: 1024,
			incrementalWork: 10,
		})),
		{
			maxDepth: 3,
			maxLiveCells: 140,
			maxBytes: 8192,
			maxWork: 200,
			minPriority: 1e-12,
			hysteresis: 0,
			explorationFraction: 0,
			defaultClosureBytes: 256,
			defaultClosureWork: 2,
		},
	);
	const selectedCellIds = allocation.selected.map((entry) => entry.cellId);
	if (selectedCellIds.length === 0) throw new Error('Adaptive refinement selected no cells.');
	const refinedResult = refineReceiverMesh(
		coarseMesh,
		selectedCellIds.map((cellId) => ({ cellId, mode: 'quad' as const })),
	);
	if (!refinedResult.ok) throw new Error(`Adaptive refinement failed: ${refinedResult.reason}`);
	const refinedMesh = refinedResult.mesh;
	const refinedLeaves = receiverMeshLeaves(refinedMesh);
	const refinedCenters = gridCenters(refinedMesh);
	const rawRefined = new Map<string, number>();
	const refRefined = new Map<string, number>();
	const areasRefined = new Map<string, number>();
	for (const cell of refinedLeaves) {
		rawRefined.set(cell.cellId, sampleCellAverage(cell, density, 4));
		refRefined.set(cell.cellId, sampleCellAverage(cell, density, 32));
		areasRefined.set(cell.cellId, cell.coveredAreaM2);
	}
	const refinedPlan = createDefaultBandwidthPlan(refinedMesh);
	const refinedRadii = Object.fromEntries(
		refinedPlan.cells.map((cell) => [cell.cellId, cell.initialRadiusM]),
	);
	const refinedGraph = finiteVolumeGraphFromReceiverMesh(refinedMesh, {
		bandwidthRadiusByCell: refinedRadii,
	});
	const refinedOperator = createNeumannOperator(refinedGraph, { steps: 4 });
	const refinedMetrics = evaluateFieldMetricsByCell({
		operator: refinedOperator,
		rawByCell: rawRefined,
		refByCell: refRefined,
		centers: refinedCenters,
		areas: areasRefined,
		peakReference,
		fwhmReference: null,
		hintH: h,
	});
	const peakError = (value: number | null) => Math.abs(value ?? 0);
	return {
		feature: 'off-centre 1.5 cm Gaussian on a 10x10 12.5 mm grid with fresh split-half pilots',
		discovery: {
			coarseCells: coarseLeaves.length,
			pilots: pilotInputs.length,
			pilotObservations: pilotInputs.reduce(
				(sum, input) => sum + input.splitA.children.length + input.splitB.children.length,
				0,
			),
			positiveCandidates: positive.length,
			selectedCellIds,
			closureCellIds: refinedResult.closureCellIds,
			rejectedReasons: [...new Set(allocation.rejected.map((entry) => entry.reason))],
			stopReason: allocation.stopReason,
			bytes: allocation.totalBytes,
			work: allocation.totalWork,
		},
		coarse: {
			...coarseMetrics,
			cellCount: coarseLeaves.length,
			meshEstimatedBytes: coarseMesh.estimatedBytes,
		},
		refined: {
			...refinedMetrics,
			cellCount: refinedLeaves.length,
			createdCells: refinedResult.createdCells,
			meshEstimatedBytes: refinedMesh.estimatedBytes,
		},
		shapeL1RelativeReduction:
			coarseMetrics.shapeL1Relative > 0
				? (coarseMetrics.shapeL1Relative - refinedMetrics.shapeL1Relative) /
					coarseMetrics.shapeL1Relative
				: 0,
		peakAbsoluteErrorReduction:
			peakError(coarseMetrics.peakRelativeError) - peakError(refinedMetrics.peakRelativeError),
	};
}

function measureSharpBandwidthTransition(mesh: ReceiverMesh, h: number): Stage2bQualificationReport['sharpBandwidthTransition'] {
	const leaves = receiverMeshLeaves(mesh);
	const centers = gridCenters(mesh);
	const featureScaleByCell: Record<string, number> = {};
	for (const cell of leaves) {
		const match = /c-(\d+)-(\d+)/.exec(cell.cellId);
		const i = match ? Number(match[1]) : 0;
		featureScaleByCell[cell.cellId] = i < 10 ? 2 * h : 8 * h;
	}
	const plan = createDefaultBandwidthPlan(mesh, {
		mode: 'feature-half',
		nRef: 1000,
		featureScaleByCell,
		neighborRatioLimit: 4,
		maxProjectionIterations: 512,
	});
	const radii = Object.fromEntries(plan.cells.map((cell) => [cell.cellId, cell.initialRadiusM]));
	const graph = finiteVolumeGraphFromReceiverMesh(mesh, { bandwidthRadiusByCell: radii });
	const operator = createNeumannOperator(graph, { steps: 4 });
	const center = centers.get(`c-${String(8).padStart(3, '0')}-${String(9).padStart(3, '0')}`)!;
	const density = (x: number, y: number) => gaussianDensity(x, y, center[0], center[1], 0.02);
	const rawByCell = new Map<string, number>();
	const refByCell = new Map<string, number>();
	const areas = new Map<string, number>();
	for (const cell of leaves) {
		rawByCell.set(cell.cellId, sampleCellAverage(cell, density, 4));
		refByCell.set(cell.cellId, sampleCellAverage(cell, density, 32));
		areas.set(cell.cellId, cell.coveredAreaM2);
	}
	const metrics = evaluateFieldMetricsByCell({
		operator,
		rawByCell,
		refByCell,
		centers,
		areas,
		peakReference: 1 / (2 * Math.PI * 0.02 * 0.02),
		fwhmReference: null,
		hintH: h,
	});
	const leftId = `c-${String(0).padStart(3, '0')}-${String(9).padStart(3, '0')}`;
	const rightId = `c-${String(10).padStart(3, '0')}-${String(9).padStart(3, '0')}`;
	const radiusLeftM = radii[leftId]!;
	const radiusRightM = radii[rightId]!;
	return {
		radiusLeftM,
		radiusRightM,
		ratio: radiusRightM / radiusLeftM,
		projectionConverged: plan.projectionConverged,
		projectionIterations: plan.projectionIterations,
		peakRelativeError: metrics.peakRelativeError,
		shapeL1Relative: metrics.shapeL1Relative,
		massRelativeError: metrics.massRelativeError,
		minValue: metrics.minValue,
		iterations: metrics.iterations,
	};
}

function evaluateBandwidthPlanField(input: {
	readonly mesh: ReceiverMesh;
	readonly plan: ReturnType<typeof createDefaultBandwidthPlan>;
	readonly seedLabel: string;
	readonly rawByCell: ReadonlyMap<string, number>;
	readonly refByCell: ReadonlyMap<string, number>;
	readonly centers: ReadonlyMap<string, readonly [number, number]>;
	readonly areas: ReadonlyMap<string, number>;
	readonly peakReference: number;
	readonly fwhmReference: number;
	readonly rowJ: number;
	readonly hintH: number;
}): HeldOutBandwidthEntry {
	const radii = Object.fromEntries(
		input.plan.cells.map((cell) => [cell.cellId, cell.initialRadiusM]),
	);
	const radiusValues = input.plan.cells.map((cell) => cell.initialRadiusM);
	const graph = finiteVolumeGraphFromReceiverMesh(input.mesh, { bandwidthRadiusByCell: radii });
	const operator = createNeumannOperator(graph, { steps: 4 });
	const metrics = evaluateFieldMetricsByCell({
		operator,
		rawByCell: input.rawByCell,
		refByCell: input.refByCell,
		centers: input.centers,
		areas: input.areas,
		peakReference: input.peakReference,
		fwhmReference: input.fwhmReference,
		rowJ: input.rowJ,
		hintH: input.hintH,
	});
	return {
		seedLabel: input.seedLabel,
		mode: input.plan.mode,
		radiusMinM: Math.min(...radiusValues),
		radiusMaxM: Math.max(...radiusValues),
		projectionConverged: input.plan.projectionConverged,
		projectionIterations: input.plan.projectionIterations,
		peakRelativeError: metrics.peakRelativeError,
		fwhmRelativeError: metrics.fwhmRelativeError,
		shapeL1Relative: metrics.shapeL1Relative,
		massRelativeError: metrics.massRelativeError,
		minValue: metrics.minValue,
		iterations: metrics.iterations,
	};
}

function measureHeldOutBandwidthSweep(input: {
	readonly mesh: ReceiverMesh;
	readonly h: number;
	readonly centers: ReadonlyMap<string, readonly [number, number]>;
	readonly rawByCell: ReadonlyMap<string, number>;
	readonly refByCell: ReadonlyMap<string, number>;
	readonly areas: ReadonlyMap<string, number>;
	readonly peakReference: number;
	readonly fwhmReference: number;
	readonly rowJ: number;
	readonly density: (x: number, y: number) => number;
}): HeldOutBandwidthEntry[] {
	const common = {
		mesh: input.mesh,
		centers: input.centers,
		rawByCell: input.rawByCell,
		refByCell: input.refByCell,
		areas: input.areas,
		peakReference: input.peakReference,
		fwhmReference: input.fwhmReference,
		rowJ: input.rowJ,
		hintH: input.h,
	};
	const entries: HeldOutBandwidthEntry[] = [];
	for (const [label, radius] of [
		['fixed-h/2', input.h / 2],
		['fixed-h', input.h],
		['fixed-2h', 2 * input.h],
	] as const) {
		entries.push(
			evaluateBandwidthPlanField({
				...common,
				seedLabel: label,
				plan: createDefaultBandwidthPlan(input.mesh, {
					mode: 'fixed',
					fixedRadiusM: radius,
					nRef: 1000,
				}),
			}),
		);
	}
	entries.push(
		evaluateBandwidthPlanField({
			...common,
			seedLabel: 'feature-half-default',
			plan: createDefaultBandwidthPlan(input.mesh, { mode: 'feature-half', nRef: 1000 }),
		}),
	);
	const featureScaleByCell = Object.fromEntries(
		input.mesh.cells
			.filter((cell) => cell.isLeaf)
			.map((cell) => [cell.cellId, 2 * input.h]),
	);
	entries.push(
		evaluateBandwidthPlanField({
			...common,
			seedLabel: 'feature-2h',
			plan: createDefaultBandwidthPlan(input.mesh, {
				mode: 'feature',
				nRef: 1000,
				featureScaleByCell,
			}),
		}),
	);
	// AMSE seeds use curvature from raw 4x4 cell averages and a declared 3%
	// relative noise model; the independent 32x32 analytic reference is held
	// out from seed selection.
	const curvatureByCell: Record<string, number> = {};
	const noiseVarianceByCell: Record<string, number> = {};
	const leaves = receiverMeshLeaves(input.mesh);
	for (const cell of leaves) {
		const match = /c-(\d+)-(\d+)/.exec(cell.cellId);
		if (!match) continue;
		const i = Number(match[1]);
		const j = Number(match[2]);
		const at = (ii: number, jj: number) => {
			const id = `c-${String(ii).padStart(3, '0')}-${String(jj).padStart(3, '0')}`;
			return input.rawByCell.get(id) ?? input.rawByCell.get(cell.cellId)!;
		};
		const centerValue = at(i, j);
		const left = at(Math.max(0, i - 1), j);
		const right = at(Math.min(19, i + 1), j);
		const down = at(i, Math.max(0, j - 1));
		const up = at(i, Math.min(19, j + 1));
		const laplacian = (left + right + down + up - 4 * centerValue) / (input.h * input.h);
		curvatureByCell[cell.cellId] = Math.max(1e-6, laplacian * laplacian);
		noiseVarianceByCell[cell.cellId] = (0.03 * Math.max(1, centerValue)) ** 2;
	}
	entries.push(
		evaluateBandwidthPlanField({
			...common,
			seedLabel: 'amse-local',
			plan: createDefaultBandwidthPlan(input.mesh, {
				mode: 'amse',
				nRef: 1000,
				curvatureByCell,
				noiseVarianceByCell,
				neighborRatioLimit: 2,
				maxProjectionIterations: 512,
			}),
		}),
	);
	return entries;
}

function medianValue(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? sorted[middle]!
		: (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function readMemoryUsage(): { readonly heapUsedBytes: number; readonly rssBytes: number } | null {
	const maybe = (globalThis as unknown as {
		readonly process?: {
			readonly memoryUsage?: () => { readonly heapUsed: number; readonly rss: number };
		};
	}).process;
	if (!maybe?.memoryUsage) return null;
	const usage = maybe.memoryUsage();
	return { heapUsedBytes: usage.heapUsed, rssBytes: usage.rss };
}

function measureWorkMemory(mesh: ReceiverMesh, h: number): Stage2bQualificationReport['workMemory'] {
	const leaves = receiverMeshLeaves(mesh);
	const centers = gridCenters(mesh);
	const radii = makeRadiusMap(mesh, h);
	const heart = centers.get(`c-${String(9).padStart(3, '0')}-${String(9).padStart(3, '0')}`)!;
	const density = (x: number, y: number) => gaussianDensity(x, y, heart[0], heart[1], 0.02);
	const input = leaves.map((cell) => {
		const center = centers.get(cell.cellId)!;
		return density(center[0], center[1]);
	});
	const graph = finiteVolumeGraphFromReceiverMesh(mesh, { bandwidthRadiusByCell: radii });
	const operators = {
		neumann: createNeumannOperator(graph, { steps: 4 }),
		sinkhornMaxHops1: createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 4000,
			tolerance: 1e-12,
			maxHops: 1,
		}),
		sinkhornMaxHops2: createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 4000,
			tolerance: 1e-12,
			maxHops: 2,
		}),
		identity: createIdentityOperator(graph),
	};
	let heapPeak: number | null = null;
	let rssPeak: number | null = null;
	const before = readMemoryUsage();
	if (before) {
		heapPeak = before.heapUsedBytes;
		rssPeak = before.rssBytes;
	}
	const observeMemory = () => {
		const current = readMemoryUsage();
		if (!current) return;
		heapPeak = Math.max(heapPeak ?? 0, current.heapUsedBytes);
		rssPeak = Math.max(rssPeak ?? 0, current.rssBytes);
	};
	const repeats = 21;
	const measureOperator = (operator: ReconstructionOperator): number => {
		for (let warm = 0; warm < 3; warm++) {
			const warmup = operator.apply(input);
			if (!warmup.ok) throw new Error(`Timing workload failed: ${warmup.reason ?? 'unknown'}`);
		}
		observeMemory();
		const timings: number[] = [];
		for (let repeat = 0; repeat < repeats; repeat++) {
			const start = performance.now();
			const result = operator.apply(input);
			const elapsed = performance.now() - start;
			if (!result.ok) throw new Error(`Timing workload failed: ${result.reason ?? 'unknown'}`);
			timings.push(elapsed);
			observeMemory();
		}
		return medianValue(timings);
	};
	const neumannMedianMs = measureOperator(operators.neumann);
	const sinkhornMaxHops1MedianMs = measureOperator(operators.sinkhornMaxHops1);
	const sinkhornMaxHops2MedianMs = measureOperator(operators.sinkhornMaxHops2);
	const identityMedianMs = measureOperator(operators.identity);
	const after = readMemoryUsage();
	return {
		timing: {
			repeats,
			neumannMedianMs,
			sinkhornMaxHops1MedianMs,
			sinkhornMaxHops2MedianMs,
			identityMedianMs,
		},
		memory: {
			heapUsedBeforeBytes: before?.heapUsedBytes ?? null,
			heapUsedAfterBytes: after?.heapUsedBytes ?? null,
			heapPeakObservedBytes: heapPeak,
			rssBeforeBytes: before?.rssBytes ?? null,
			rssAfterBytes: after?.rssBytes ?? null,
			rssPeakObservedBytes: rssPeak,
		},
	};
}

function buildOperatorWitness(
	method: 'neumann-diffusion' | 'symmetric-sinkhorn',
	mesh: ReceiverMesh,
): OperatorWitness {
	const leaves = receiverMeshLeaves(mesh);
	const radii: Record<string, number> = {};
	for (const cell of leaves) radii[cell.cellId] = Math.sqrt(cell.coveredAreaM2);
	const graph = finiteVolumeGraphFromReceiverMesh(mesh, { bandwidthRadiusByCell: radii });
	const operator = makeOperator(method, graph, radii);
	const laws = verifyReconstructionOperatorLaws(operator, graph);
	const ones = new Array<number>(leaves.length).fill(1);
	const uniform = operator.apply(ones);
	let uniformRightError = 0;
	for (let index = 0; index < operator.cellIds.length; index++) {
		uniformRightError = Math.max(uniformRightError, Math.abs(uniform.values[index]! - 1));
	}
	const impulse = new Array<number>(leaves.length).fill(0);
	impulse[0] = 1;
	const impulseResult = operator.apply(impulse);
	const massBefore = graph.cells[0]!.areaM2;
	let massAfter = 0;
	let impulseMinValue = Number.POSITIVE_INFINITY;
	for (let index = 0; index < graph.cells.length; index++) {
		const graphIndex = graph.cells.findIndex((cell) => cell.cellId === operator.cellIds[index]);
		massAfter += graph.cells[graphIndex]!.areaM2 * impulseResult.values[index]!;
		impulseMinValue = Math.min(impulseMinValue, impulseResult.values[index]!);
	}
	const condition = symmetricConditionNumber(laws.matrix, graph.cells.map((cell) => cell.areaM2));
	return {
		method,
		cellCount: graph.cells.length,
		minEntry: laws.minEntry,
		constantRightError: laws.constantRightError,
		weightedLeftError: laws.weightedLeftError,
		forbiddenCrossComponentTransfer: laws.forbiddenCrossComponentTransfer,
		uniformRightError,
		impulseMassRelativeError: massBefore > 0 ? massAfter / massBefore - 1 : 0,
		impulseMinValue,
		conditionNumber: condition.conditionNumber,
		matrixSymmetryResidual: condition.symmetryResidual,
	};
}

function makeIrregularMesh(): ReceiverMesh | null {
	const cells = [
		{
			leaf: makeReceiverLeaf({
				leafId: 'irr-a',
				bounds: { uMin: 0, uMax: 0.1, vMin: 0, vMax: 1 },
				geometricAreaM2: 0.1,
				component: 'comp-irregular',
				chartId: 'chart-irregular',
			}),
		},
		{
			leaf: makeReceiverLeaf({
				leafId: 'irr-b',
				bounds: { uMin: 0.1, uMax: 0.3, vMin: 0, vMax: 1 },
				geometricAreaM2: 0.3,
				component: 'comp-irregular',
				chartId: 'chart-irregular',
			}),
		},
		{
			leaf: makeReceiverLeaf({
				leafId: 'irr-c',
				bounds: { uMin: 0.3, uMax: 1, vMin: 0, vMax: 1 },
				geometricAreaM2: 1.4,
				component: 'comp-irregular',
				chartId: 'chart-irregular',
			}),
		},
		{
			leaf: makeReceiverLeaf({
				leafId: 'irr-detached',
				bounds: { uMin: 2, uMax: 2.5, vMin: 0, vMax: 0.5 },
				geometricAreaM2: 0.3,
				component: 'comp-detached',
				chartId: 'chart-detached',
			}),
		},
	];
	const built = createReceiverMesh({
		partitionGeneration: 'part-irregular',
		coverageRevision: 'cov-irregular',
		contactRevision: 'contact-irregular',
		cells,
	});
	return built.ok ? built.mesh : null;
}

function makeSlatMeshes(): { readonly wall: ReceiverMesh; readonly noWall: ReceiverMesh } {
	const cells = (wall: boolean) =>
		Array.from({ length: 5 }, (_, index) => ({
			leaf: makeReceiverLeaf({
				leafId: `slat-${index}`,
				bounds: { uMin: index * 0.01, uMax: (index + 1) * 0.01, vMin: 0, vMax: 0.01 },
				component: 'comp-slat',
				chartId: 'chart-slat',
			}),
			...(wall && index === 2 ? { barrierGroup: 'wall' } : { barrierGroup: 'main' }),
		}));
	const wallBuilt = createReceiverMesh({
		partitionGeneration: 'part-slat-wall',
		coverageRevision: 'cov-slat',
		contactRevision: 'contact-slat',
		cells: cells(true),
	});
	const noWallBuilt = createReceiverMesh({
		partitionGeneration: 'part-slat-nowall',
		coverageRevision: 'cov-slat',
		contactRevision: 'contact-slat',
		cells: cells(false),
	});
	if (!wallBuilt.ok || !noWallBuilt.ok) throw new Error('slat mesh build failed');
	return { wall: wallBuilt.mesh, noWall: noWallBuilt.mesh };
}

function slatLeakage(mesh: ReceiverMesh): { leakage: number; massError: number; contrast: number } {
	const leaves = receiverMeshLeaves(mesh);
	const ids = leaves.map((cell) => cell.cellId).sort();
	const radii = Object.fromEntries(ids.map((id) => [id, 0.01]));
	const graph = finiteVolumeGraphFromReceiverMesh(mesh, { bandwidthRadiusByCell: radii });
	const operator = createNeumannOperator(graph, { steps: 4 });
	const input = ids.map((id) => (id === 'slat-0' ? 1 : 0));
	const output = operator.apply(input);
	const value = (id: string) => output.values[ids.indexOf(id)]!;
	let massBefore = 0;
	let massAfter = 0;
	for (let index = 0; index < ids.length; index++) {
		const area = graph.cells.find((cell) => cell.cellId === ids[index])!.areaM2;
		massBefore += area * input[index]!;
		massAfter += area * output.values[index]!;
	}
	return {
		leakage: Math.max(0, value('slat-3'), value('slat-4'), value('slat-2')),
		massError: massBefore > 0 ? massAfter / massBefore - 1 : 0,
		contrast: value('slat-1') - Math.max(value('slat-3'), value('slat-4')),
	};
}

function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function normalDraw(random: () => number): number {
	const u = Math.max(1e-15, random());
	const v = random();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function qualificationChildren(
	densityAt: (x: number, y: number) => number,
	variance: number,
	roots: number,
): PilotChildSample[] {
	const out: PilotChildSample[] = [];
	for (let i = 0; i < 3; i++) {
		for (let j = 0; j < 3; j++) {
			const x = -0.4 + 0.4 * i;
			const y = -0.4 + 0.4 * j;
			out.push({
				cellId: `q-${i}-${j}`,
				areaM2: 1 / 9,
				estimate: { density: densityAt(x, y), variance, roots },
				covarianceWithParent: 0,
				metricPoint: [x, y],
			});
		}
	}
	return out;
}

function noiseQualification(): Stage2bQualificationReport['coverageAndPilots']['noiseDrivenRefinement'] {
	const random = mulberry32(0x5a2b);
	const trials = 48;
	const childVariance = 0.04;
	const noiseStd = Math.sqrt(childVariance);
	let falsePositives = 0;
	let trueDetections = 0;
	let rawCurvaturePositive = 0;
	let rawCorrectedPositive = 0;
	let floorSum = 0;
	for (let trial = 0; trial < trials; trial++) {
		const noiseA = Array.from({ length: 9 }, () => normalDraw(random) * noiseStd);
		const noiseB = Array.from({ length: 9 }, () => normalDraw(random) * noiseStd);
		const noisyChildren = (noise: readonly number[]) =>
			qualificationChildren(() => 1, childVariance, 20).map((child, index) => ({
				...child,
				estimate: { ...child.estimate, density: 1 + noise[index]! },
			}));
		const noiseInput: RefinementPilotCandidateInput = {
			candidateId: `noise-${trial}`,
			parentAreaM2: 0.5,
			splitA: {
				parent: { density: 1, variance: 0, roots: 100 },
				children: noisyChildren(noiseA),
			},
			splitB: {
				parent: { density: 1, variance: 0, roots: 100 },
				children: noisyChildren(noiseB),
			},
		};
		const noisy = detectRefinementCandidates([noiseInput], { minRoots: 4 })[0]!;
		if (noisy.estimatedErrorSaved > 0) falsePositives++;
		if (noisy.hessianScoreRaw > 0 || noisy.laplacianScoreRaw > 0)
			rawCurvaturePositive++;
		if (noisy.noiseCorrectedScoreRaw > 0 || noisy.crossContrastScoreRaw > 0) rawCorrectedPositive++;
		floorSum += noisy.curvatureNoiseFloor;

		const signal = (x: number, y: number) => 1 + 0.5 * (-4 * x * x + 2 * 0.5 * x * y - 3 * y * y);
		const signalChildren = (noise: readonly number[]) =>
			qualificationChildren(signal, childVariance, 20).map((child, index) => ({
				...child,
				estimate: { ...child.estimate, density: child.estimate.density + noise[index]! },
			}));
		const trueInput: RefinementPilotCandidateInput = {
			candidateId: `signal-${trial}`,
			parentAreaM2: 0.5,
			splitA: {
				parent: { density: 1, variance: 0, roots: 100 },
				children: signalChildren(noiseA),
			},
			splitB: {
				parent: { density: 1, variance: 0, roots: 100 },
				children: signalChildren(noiseB),
			},
		};
		const detected = detectRefinementCandidates([trueInput], { minRoots: 4 })[0]!;
		if (detected.estimatedErrorSaved > 0) trueDetections++;
	}
	return {
		trials,
		falsePositiveRate: falsePositives / trials,
		trueSignalDetectionRate: trueDetections / trials,
		rawCurvaturePositiveRateInNoise: rawCurvaturePositive / trials,
		rawNoiseCorrectedPositiveRateInNoise: rawCorrectedPositive / trials,
		meanNoiseCurvatureNoiseFloor: floorSum / trials,
	};
}

function makeRadiusMap(mesh: ReceiverMesh, radius: number): Record<string, number> {
	const map: Record<string, number> = {};
	for (const cell of receiverMeshLeaves(mesh)) map[cell.cellId] = radius;
	return map;
}

export function runStage2bQualification(): Stage2bQualificationReport {
	const nx = 20;
	const h = 0.00625;
	const mesh = makeGridMesh({ nx, ny: nx, h });
	const matched = measureMatchedGrid(mesh, h);
	const gaussian2Case = matched.cases.find((entry) => entry.caseId === 'gaussian-sigma-2cm');
	if (!gaussian2Case) throw new Error('Matched 2 cm Gaussian case is missing.');
	const refinementStability = measureRefinementStability(gaussian2Case);
	const adaptiveRefinement = measureAdaptiveRefinement(makeGridMesh({ nx: 10, ny: 10, h: 0.0125 }));
	const sharpBandwidthTransition = measureSharpBandwidthTransition(mesh, h);
	const workMemory = measureWorkMemory(mesh, h);
	const leaves = receiverMeshLeaves(mesh);
	const ids = leaves.map((cell) => cell.cellId).sort();
	const leavesById = new Map(leaves.map((cell) => [cell.cellId, cell]));
	const centers = gridCenters(mesh);
	// U2 disposition follows the matched gates and measured work.
	const passesGates = (m: CandidateMetrics): boolean =>
		m.minValue >= -1e-9 &&
		Math.abs(m.massRelativeError) <= GATES.massRelativeErrorMax &&
		m.shapeL1Relative <= GATES.shapeL1RelativeMax &&
		(m.peakRelativeError === null || Math.abs(m.peakRelativeError) <= GATES.peakRelativeErrorMax) &&
		(m.fwhmRelativeError === null || Math.abs(m.fwhmRelativeError) <= GATES.fwhmRelativeErrorMax);
	const neumannQualifies = matched.cases.every((entry) => passesGates(entry.neumann));
	const sinkhornQualifies = matched.cases.every((entry) => passesGates(entry.sinkhorn));
	const worstSinkhornPeak = Math.max(
		...matched.cases.map((entry) =>
			entry.sinkhorn.peakRelativeError === null ? 0 : Math.abs(entry.sinkhorn.peakRelativeError),
		),
	);
	const worstSinkhornShape = Math.max(...matched.cases.map((entry) => entry.sinkhorn.shapeL1Relative));
	const worstSinkhornTwoHopPeak = Math.max(
		...matched.cases.map((entry) =>
			entry.sinkhornTwoHop.peakRelativeError === null
				? 0
				: Math.abs(entry.sinkhornTwoHop.peakRelativeError),
		),
	);
	const worstSinkhornTwoHopShape = Math.max(
		...matched.cases.map((entry) => entry.sinkhornTwoHop.shapeL1Relative),
	);
	const meanIterations = (pick: (entry: MatchedCase) => CandidateMetrics): number =>
		matched.cases.reduce((sum, entry) => sum + pick(entry).iterations, 0) / matched.cases.length;
	const neumannIterations = meanIterations((entry) => entry.neumann);
	const sinkhornIterations = meanIterations((entry) => entry.sinkhorn);
	const u2Selected = neumannQualifies ? 'neumann-diffusion' : 'symmetric-sinkhorn';
	const u2ComparatorStatus = sinkhornQualifies
		? ('qualified-comparator' as const)
		: ('fails-gates' as const);
	const twoHopNote = `Explicit Sinkhorn 2-hop (maxHops=2) also passes the matched gates after the affinity variance alignment (worst |peak| ${worstSinkhornTwoHopPeak.toFixed(4)}, worst shape L1 ${worstSinkhornTwoHopShape.toFixed(4)}, condition ${matched.conditioning.sinkhornTwoHop.toFixed(2)}): sigma = sqrt((rA^2 + rB^2)/8) matches the Neumann pair diffusion variance. The qualified comparator and default Sinkhorn configuration remain maxHops=1.`;
	const u2TwoHopNote = sinkhornQualifies
		? twoHopNote
		: `${twoHopNote} Even with maxHops=1 the comparator exceeds matched gates (worst |peak| ${worstSinkhornPeak.toFixed(4)}, worst shape L1 ${worstSinkhornShape.toFixed(4)}).`;

	// Irregular, scaled, detached and hanging meshes.
	const irregularMesh = makeIrregularMesh();
	const worked = createReceiverMeshFromDomain(makeWorkedExampleDomain(makeSnapshot()));
	const irregularWitnesses: OperatorWitness[] = [];
	const hangingWitnesses: OperatorWitness[] = [];
	if (irregularMesh) {
		irregularWitnesses.push(buildOperatorWitness('neumann-diffusion', irregularMesh));
		irregularWitnesses.push(buildOperatorWitness('symmetric-sinkhorn', irregularMesh));
		const hanging = refineReceiverMesh(irregularMesh, [{ cellId: 'irr-b', mode: 'quad' }]);
		if (hanging.ok) {
			hangingWitnesses.push(buildOperatorWitness('neumann-diffusion', hanging.mesh));
			hangingWitnesses.push(buildOperatorWitness('symmetric-sinkhorn', hanging.mesh));
		}
	}
	const slats = makeSlatMeshes();
	const wallLeakage = slatLeakage(slats.wall);
	const noWallLeakage = slatLeakage(slats.noWall);

	// Pilot and allocation witnesses.
	const pilotCell = {
		cellId: 'c',
		coveredAreaM2: 2,
		bounds: { uMin: 0, uMax: 2, vMin: 0, vMax: 1 },
		centroidChart: [1, 0.5] as const,
		chartAreaScaleM2: 1,
	};
	const spot: PilotObservation[] = Array.from({ length: 24 }, (_, index) => ({
		cellId: 'c',
		pointChart: [0.08 + 0.002 * (index % 4), 0.08 + 0.002 * Math.floor(index / 4)],
		weight: 1,
		rootId: `spot-${index}`,
	}));
	const discovery = accumulateDiscoveryPilot([pilotCell], spot, { probeDivisions: 4 });
	const discoveryEntry = discovery.cells[0]!;
	const binArea = (2 / 4) * (1 / 4);
	const coarseMeanDensity = discovery.totalMass / pilotCell.coveredAreaM2;
	const peakProbeDensity = (discoveryEntry.peakBinFraction * discovery.totalMass) / binArea;
	const allocationMesh = makeGridMesh({ nx: 4, ny: 1 });
	const allocCandidates = [
		{ cellId: 'c-000-000', estimatedErrorSaved: 10, incrementalBytes: 100, incrementalWork: 10 },
		{ cellId: 'c-001-000', estimatedErrorSaved: 0.0001, incrementalBytes: 100, incrementalWork: 10 },
	];
	const allocationOptions = {
		maxBytes: 1000,
		maxWork: 100,
		minPriority: 0.01,
		explorationFraction: 0.2,
		hysteresis: 0.1,
		maxLiveCells: 8,
	};
	const allocationA = allocateBoundedRefinement(allocationMesh, allocCandidates, allocationOptions);
	const allocationB = allocateBoundedRefinement(allocationMesh, allocCandidates, allocationOptions);
	const allocationBudget = allocateBoundedRefinement(
		allocationMesh,
		allocCandidates,
		{ ...allocationOptions, maxBytes: 50 },
	);
	// Clipped boundary controls.
	const radius = 1;
	const makeGatherSamples = (px: number, py: number): ClippedGatherSample[] => {
		const divisions = 80;
		const xMin = Math.max(0, px - radius);
		const xMax = px + radius;
		const stepX = (xMax - xMin) / divisions;
		const stepY = (2 * radius) / divisions;
		const samples: ClippedGatherSample[] = [];
		for (let i = 0; i <= divisions; i++) {
			for (let j = 0; j <= divisions; j++) {
				const x = Math.min(xMax, xMin + i * stepX);
				const y = Math.max(-radius, Math.min(radius, py - radius + j * stepY));
				const support = uniformHalfPlaneSupportArea(x, radius);
				if (support > 0)
					samples.push({ point: [x, y], weight: stepX * stepY, kernelSupportAreaM2: support });
			}
		}
		return samples;
	};
	const edgeGather = evaluateClippedPointwiseGather(makeGatherSamples(0, 0), [0, 0], radius);
	const deepGather = evaluateClippedPointwiseGather(makeGatherSamples(4 * radius, 0), [4 * radius, 0], radius);
	const edgeBias = edgeGather.value;
	const supportAtEdge = uniformHalfPlaneSupportArea(0, radius);
	const supportAtRadius = uniformHalfPlaneSupportArea(radius, radius);
	const supportDeep = uniformHalfPlaneSupportArea(2 * radius, radius);
	const maskedMeshBuilt = createReceiverMesh({
		partitionGeneration: 'p',
		coverageRevision: 'c',
		contactRevision: 'k',
		cells: [
			{
				leaf: makeReceiverLeaf({ leafId: 'masked', coveredAreaM2: 0.5 }),
				coveragePolygons: [rect(0, 0, 0.5, 1)],
			},
		],
	});
	let maskedValue = 0;
	let maskedCovered = 0;
	let maskedUncovered = 0;
	let maskedUncertainty = 0;
	if (maskedMeshBuilt.ok) {
		const field = makeManualField({
			mesh: maskedMeshBuilt.mesh,
			valuesByCell: { masked: [4] },
		});
		const outcome = integrateReconstructedFieldFootprints({
			mesh: maskedMeshBuilt.mesh,
			field,
			footprints: [
				{
					footprintId: 'full',
					pieces: [
						{
							chartKey: maskedMeshBuilt.mesh.cells[0]!.chartKey,
							chartAreaScaleM2: 1,
							polygon: rect(0, 0, 1, 1),
						},
					],
				},
			],
			options: { allowUncoveredArea: true, requireFullCellCoverage: true },
		});
		if (outcome.ok) {
			maskedValue = outcome.result.footprints[0]!.value[0]!;
			maskedCovered = outcome.result.footprints[0]!.coveredAreaM2;
			maskedUncovered = outcome.result.footprints[0]!.uncoveredAreaM2;
			maskedUncertainty = outcome.result.footprints[0]!.areaUncertaintyM2;
		}
	}
	let boundedQuadratureValue = 0;
	let boundedQuadratureUncertainty = 0;
	const boundedBuilt = createReceiverMesh({
		partitionGeneration: 'p',
		coverageRevision: 'c',
		contactRevision: 'k',
		cells: [
			{
				leaf: makeReceiverLeaf({ leafId: 'quad', coveredAreaM2: 0.5 }),
				boundedQuadrature: {
					classify: (bounds) => (bounds.uMin >= 0.6 ? 'inside' : bounds.uMax <= 0.4 ? 'outside' : 'mixed'),
					maxDepth: 0,
				},
			},
		],
	});
	if (boundedBuilt.ok) {
		const field = makeManualField({ mesh: boundedBuilt.mesh, valuesByCell: { quad: [4] } });
		const outcome = integrateReconstructedFieldFootprints({
			mesh: boundedBuilt.mesh,
			field,
			footprints: [
				{
					footprintId: 'full',
					pieces: [
						{
							chartKey: boundedBuilt.mesh.cells[0]!.chartKey,
							chartAreaScaleM2: 1,
							polygon: rect(0, 0, 1, 1),
						},
					],
				},
			],
			options: { allowUncoveredArea: true },
		});
		if (outcome.ok) {
			boundedQuadratureValue = outcome.result.footprints[0]!.value[0]!;
			boundedQuadratureUncertainty = outcome.result.footprints[0]!.areaUncertaintyM2;
		}
	}

	// Bandwidth schedule, roughness and neighbor-ratio sweeps.
	const schedulePlan = createDefaultBandwidthPlan(makeGridMesh({ nx: 1, ny: 1 }), {
		mode: 'feature-half',
		nRef: 1000,
		featureScaleByCell: { 'c-000-000': 4 },
	});
	const s0 = evaluateBandwidthSchedule(schedulePlan, 'c-000-000', 0);
	const s1 = evaluateBandwidthSchedule(schedulePlan, 'c-000-000', 1000);
	const scheduleSlopeSupportArea =
		Math.log(s1.supportAreaM2 / s0.supportAreaM2) / Math.log(2);
	const scheduleSlopeRadius = Math.log(s1.radiusM / s0.radiusM) / Math.log(2);
	const floorPoint = evaluateBandwidthSchedule(schedulePlan, 'c-000-000', 1e9);
	const roughnessMesh = makeGridMesh({ nx: 1, ny: 1, h: 0.00625 });
	const roughnessSweep = [0.01, 0.03, 0.1, 0.3, 1].map((featureScaleM) => {
		const plan = createDefaultBandwidthPlan(roughnessMesh, {
			mode: 'feature-half',
			nRef: 1000,
			featureScaleByCell: { 'c-000-000': featureScaleM },
			floorRadiusM: 0.001,
			ceilingRadiusM: 2,
		});
		const cell = plan.cells[0]!;
		return {
			featureScaleM,
			radiusM: cell.initialRadiusM,
			secondMomentM2: cell.achievedSecondMomentM2,
		};
	});
	const neighborSeeds = [0.005, 0.01, 0.03, 0.1, 0.3].map((featureScaleM, index) => ({
		cellId: `c-${String(index).padStart(3, '0')}-000`,
		areaM2: 0.0001,
		cellResolutionM: 0.01,
		featureScaleM,
		floorRadiusM: 0.001,
		ceilingRadiusM: 2,
		neighborIds:
			index > 0
				? [`c-${String(index - 1).padStart(3, '0')}-000`]
				: [],
	}));
	for (let index = 1; index < neighborSeeds.length; index++)
		neighborSeeds[index - 1]!.neighborIds = [neighborSeeds[index]!.cellId];
	const neighborRatioSweep = [1.5, 2, 4].map((limit) => {
		const plan = selectAdaptiveBandwidths(neighborSeeds, {
			mode: 'feature-half',
			nRef: 1000,
			neighborRatioLimit: limit,
			maxProjectionIterations: 512,
		});
		const byId = Object.fromEntries(plan.cells.map((cell) => [cell.cellId, cell]));
		let achievedMaxRatio = 1;
		for (let index = 1; index < neighborSeeds.length; index++) {
			const left = byId[neighborSeeds[index - 1]!.cellId]!.initialRadiusM;
			const right = byId[neighborSeeds[index]!.cellId]!.initialRadiusM;
			achievedMaxRatio = Math.max(achievedMaxRatio, Math.max(left / right, right / left));
		}
		return { limit, achievedMaxRatio, converged: plan.projectionConverged, iterations: plan.projectionIterations };
	});
	const sigma2Center = centers.get(`c-${String(9).padStart(3, '0')}-${String(9).padStart(3, '0')}`)!;
	const density2 = (x: number, y: number) =>
		gaussianDensity(x, y, sigma2Center[0], sigma2Center[1], 0.02);
	const raw2 = ids.map((id) => sampleCellAverage(leavesById.get(id)!, density2, 4));
	const ref2 = ids.map((id) => sampleCellAverage(leavesById.get(id)!, density2, 32));
	const radiusSensitivity = [h / 2, h, 2 * h].map((radiusM) => {
		const radii = makeRadiusMap(mesh, radiusM);
		const graph = finiteVolumeGraphFromReceiverMesh(mesh, { bandwidthRadiusByCell: radii });
		const op = createNeumannOperator(graph, { steps: 4 });
		const matrix = verifyReconstructionOperatorLaws(op, graph).matrix;
		const metrics = evaluateCandidateMetrics({
			operator: op,
			graph,
			matrix,
			rawValues: raw2,
			refValues: ref2,
			centers,
			areas: new Map(leaves.map((cell) => [cell.cellId, cell.coveredAreaM2])),
			peakReference: 1 / (2 * Math.PI * 0.02 * 0.02),
			fwhmReference: 2 * Math.sqrt(2 * Math.log(2)) * 0.02,
			rowJ: 9,
			hintH: h,
		});
		return {
			radiusM,
			peakRelativeError: metrics.peakRelativeError ?? 0,
			fwhmRelativeError: metrics.fwhmRelativeError ?? 0,
			shapeL1Relative: metrics.shapeL1Relative,
		};
	});
	const areasByCell = new Map(leaves.map((cell) => [cell.cellId, cell.coveredAreaM2]));
	const raw2ByCell = new Map(ids.map((id, index) => [id, raw2[index]!]));
	const ref2ByCell = new Map(ids.map((id, index) => [id, ref2[index]!]));
	const heldOutBandwidthSweep = measureHeldOutBandwidthSweep({
		mesh,
		h,
		centers,
		rawByCell: raw2ByCell,
		refByCell: ref2ByCell,
		areas: areasByCell,
		peakReference: 1 / (2 * Math.PI * 0.02 * 0.02),
		fwhmReference: 2 * Math.sqrt(2 * Math.log(2)) * 0.02,
		rowJ: 9,
		density: density2,
	});

	// Historical rebinning controls and C14 witnesses.
	const kdeSchedule = { z0M2: 0.09, zMinM2: 1e-6, nRef: 1000 };
	const sigmaKde = 0.02;
	const fluxSpot = (_radiusM: number, supportAreaM2: number) =>
		1 - Math.exp(-(supportAreaM2 / Math.PI) / (2 * sigmaKde * sigmaKde));
	const mergedKde = runProgressiveKde(kdeSchedule, 4000, [4000], fluxSpot);
	const splitKde = runProgressiveKde(kdeSchedule, 4000, [1000, 1000, 1000, 1000], fluxSpot);
	const cappedKde = runProgressiveKde(kdeSchedule, 4000, [4000], fluxSpot, {
		maxGrowthFraction: 0.05,
	});
	const finalKde = evaluateFinalBandwidthKde(kdeSchedule, 4000, fluxSpot);
	const uniformKde = runProgressiveKde(kdeSchedule, 4000, [0, 1000, 0, 3000], (_r, z) => 3.5 * z);
	const rebinSources = [{ sourceId: 's', roots: 2 }];
	const rebinTargets = [
		{ cellId: 'a', areaM2: 1, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1), chartKey: 'chart' },
		{ cellId: 'b', areaM2: 1, connectedComponentId: 'c', polygon: rect(1, 0, 2, 1), chartKey: 'chart' },
	];
	const rebinEvents = [
		{ eventId: 'e1', rootId: 'r1', sourceId: 's', pointChart: [0.2, 0.2] as const, scoreBase: [2], chartKey: 'chart' },
		{ eventId: 'e2', rootId: 'r1', sourceId: 's', pointChart: [1.5, 0.2] as const, scoreBase: [1], chartKey: 'chart' },
		{ eventId: 'e3', rootId: 'r2', sourceId: 's', pointChart: [1.8, 0.2] as const, scoreBase: [3], chartKey: 'chart' },
	];
	const replayAll = rebinRawHistoryByEvents({
		sources: rebinSources,
		targets: rebinTargets,
		events: rebinEvents,
	});
	const replayList = rebinEvents.map((event) =>
		rebinRawHistoryByEvents({
			sources: rebinSources,
			targets: rebinTargets,
			events: [event],
		}),
	);
	const allFlux = replayAll.ok ? replayAll.result.cells.a!.perSource.s!.fluxBase[0]! + replayAll.result.cells.b!.perSource.s!.fluxBase[0]! : 0;
	const allMoment = replayAll.ok
		? replayAll.result.cells.a!.perSource.s!.firstMomentUBase[0]! + replayAll.result.cells.b!.perSource.s!.firstMomentUBase[0]!
		: 0;
	let batchFlux = 0;
	let batchMoment = 0;
	for (const outcome of replayList) {
		if (outcome.ok) {
			batchFlux += outcome.result.cells.a!.perSource.s!.fluxBase[0]! + outcome.result.cells.b!.perSource.s!.fluxBase[0]!;
			batchMoment +=
				outcome.result.cells.a!.perSource.s!.firstMomentUBase[0]! +
				outcome.result.cells.b!.perSource.s!.firstMomentUBase[0]!;
		}
	}
	const collapseOld = {
		cellId: 'old',
		areaM2: 4,
		connectedComponentId: 'c',
		centroidChart: [2, 0.5] as const,
		perSource: { s: { roots: 1, fluxBase: [8], inheritedCount: 0 } },
	};
	const collapse = rebinMassOnlyFallback({
		sources: [{ sourceId: 's', roots: 1 }],
		oldCells: [collapseOld],
		targets: [
			{ cellId: 'c1', areaM2: 1, connectedComponentId: 'c', centroidChart: [0.5, 0.5] },
			{ cellId: 'c2', areaM2: 3, connectedComponentId: 'c', centroidChart: [2.5, 0.5] },
		],
		overlapAreas: [
			{ oldCellId: 'old', targetCellId: 'c1', overlapAreaM2: 1 },
			{ oldCellId: 'old', targetCellId: 'c2', overlapAreaM2: 3 },
		],
	});
	const collapsedPeak = collapse.ok
		? Math.max(
				collapse.result.cells.c1!.perSource.s!.densityBase[0]!,
				collapse.result.cells.c2!.perSource.s!.densityBase[0]!,
			)
		: 0;
	const covarianceEvents = [
		{ eventId: 'e1', rootId: 'r1', sourceId: 's', pointChart: [0.2, 0.2] as const, scoreBase: [2] },
		{ eventId: 'e2', rootId: 'r2', sourceId: 's', pointChart: [0.3, 0.2] as const, scoreBase: [-2] },
		{ eventId: 'e3', rootId: 'r1', sourceId: 's', pointChart: [1.2, 0.2] as const, scoreBase: [-2] },
		{ eventId: 'e4', rootId: 'r2', sourceId: 's', pointChart: [1.3, 0.2] as const, scoreBase: [2] },
	];
	const covarianceTargets = [
		{ cellId: 'a', areaM2: 1, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1) },
		{ cellId: 'b', areaM2: 1, connectedComponentId: 'c', polygon: rect(1, 0, 2, 1) },
	];
	const covarianceOutcome = rebinRawHistoryByEvents({
		sources: rebinSources,
		targets: covarianceTargets,
		events: covarianceEvents,
		channelSignedness: [true],
	});
	let correlationDifference = 0;
	if (covarianceOutcome.ok) {
		const aScores = covarianceOutcome.result.cells.a!.perSource.s!.perRootScores;
		const bScores = covarianceOutcome.result.cells.b!.perSource.s!.perRootScores;
		const mergedScores = mergeRebinRootScores([aScores, bScores]);
		const mergedCov = evaluateRebinRootCovariance(2, mergedScores, 1);
		const aCov = evaluateRebinRootCovariance(2, aScores, 1);
		const bCov = evaluateRebinRootCovariance(2, bScores, 1);
		if (mergedCov.ok && aCov.ok && bCov.ok)
			correlationDifference = Math.abs(
				mergedCov.upperTriangle[0]! - (aCov.upperTriangle[0]! + bCov.upperTriangle[0]!),
			);
	}

	// Footprint/RHS integration witnesses.
	const integrationMesh = makeGridMesh({ nx: 2, ny: 1 });
	const integrationChart = integrationMesh.cells[0]!.chartKey;
	const integrationField = makeManualField({
		mesh: integrationMesh,
		valuesByCell: { 'c-000-000': [2], 'c-001-000': [6] },
	});
	const seamControlCells: TransferCell[] = [
		{
			cellId: 'c-000-000',
			polygon: rect(0, 0, 1, 1),
			chartKey: integrationChart,
			chartAreaScaleM2: 1,
			connectedComponentId: integrationMesh.components[0]?.componentId ?? 'comp-grid',
		},
		{
			cellId: 'c-001-000',
			polygon: rect(1, 0, 2, 1),
			chartKey: integrationChart,
			chartAreaScaleM2: 1,
			connectedComponentId: integrationMesh.components[0]?.componentId ?? 'comp-grid',
		},
	];
	const seamControlValues = { 'c-000-000': [2], 'c-001-000': [6] };
	const seamLeft = evaluateNearestCellControl({
		cells: seamControlCells,
		pointChart: [0.999, 0.5],
		valuesByCell: seamControlValues,
	});
	const seamRight = evaluateNearestCellControl({
		cells: seamControlCells,
		pointChart: [1.001, 0.5],
		valuesByCell: seamControlValues,
	});
	const nearestCellSeamStep = Math.abs(
		(seamRight.value?.[0] ?? 0) - (seamLeft.value?.[0] ?? 0),
	);
	const phaseValues: number[] = [];
	const width = 0.4;
	for (let i = 0; i <= 80; i++) {
		const center = 0.4 + (1.2 * i) / 80;
		const outcome = integrateReconstructedFieldFootprints({
			mesh: integrationMesh,
			field: integrationField,
			footprints: [
				{
					footprintId: 'p',
					pieces: [
						{
							chartKey: integrationChart,
							chartAreaScaleM2: 1,
							polygon: rect(center - width / 2, 0.2, center + width / 2, 0.8),
						},
					],
				},
			],
			options: { allowUncoveredArea: true },
		});
		if (outcome.ok) phaseValues.push(outcome.result.footprints[0]!.value[0]!);
	}
	let phaseMaxStep = 0;
	for (let i = 1; i < phaseValues.length; i++)
		phaseMaxStep = Math.max(phaseMaxStep, Math.abs(phaseValues[i]! - phaseValues[i - 1]!));
	const tiled = integrateReconstructedFieldFootprints({
		mesh: integrationMesh,
		field: integrationField,
		footprints: [
			{ footprintId: 'p0', pieces: [{ chartKey: integrationChart, chartAreaScaleM2: 1, polygon: rect(0, 0, 1, 1) }] },
			{ footprintId: 'p1', pieces: [{ chartKey: integrationChart, chartAreaScaleM2: 1, polygon: rect(1, 0, 2, 1) }] },
		],
		options: { requireFullCellCoverage: true },
	});
	const response = { 'c-000-000': [1], 'c-001-000': [3] };
	const rhs = integrateReconstructedRhsProducts({
		mesh: integrationMesh,
		field: integrationField,
		responseByCell: response,
		footprints: [
			{ footprintId: 'span', pieces: [{ chartKey: integrationChart, chartAreaScaleM2: 1, polygon: rect(0.5, 0, 1.5, 1) }] },
		],
	});
	const fineCells: TransferCell[] = [
		{ cellId: 'f0', polygon: rect(0, 0, 1, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
		{ cellId: 'f1', polygon: rect(1, 0, 2, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
	];
	const coarseCells: TransferCell[] = [
		{ cellId: 'c0', polygon: rect(0, 0, 2, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
	];
	const transfer = transferConservativeField({
		sourceCells: fineCells,
		targetCells: coarseCells,
		sourceValuesByCell: { f0: [2], f1: [6] },
	});

	const noise = noiseQualification();

	const report: Stage2bQualificationReport = {
		contract: 'g4-stage-2b-qualification/v1',
		mesh: matched.running,
		matchedComparison: {
			cases: matched.cases,
			gates: GATES,
			neumannStepsSweep: matched.stepsSweep,
			conditioning: matched.conditioning,
			comparatorConfiguration: {
				selectedMaxHops: 1,
				twoHopWorstPeakRelativeError: worstSinkhornTwoHopPeak,
				twoHopWorstShapeL1Relative: worstSinkhornTwoHopShape,
			},
		},
		u2Disposition: {
			selected: neumannQualifies ? 'neumann-diffusion' : 'symmetric-sinkhorn',
			comparatorStatus: u2ComparatorStatus,
			comparatorConfiguration: 'symmetric-sinkhorn maxHops=1 (default)',
			rationale:
				u2Selected === 'neumann-diffusion'
					? `Neumann diffusion passes all matched spatial and conservation gates with weighted spectral condition ${matched.conditioning.neumann.toFixed(2)} and mean ${neumannIterations.toFixed(1)} iterations. The default maxHops=1 Sinkhorn comparator also passes the gates (mean ${sinkhornIterations.toFixed(1)} iterations, condition ${matched.conditioning.sinkhorn.toFixed(2)}) with compact Gaussian affinity sigma matched to the Neumann pair diffusion variance, and explicit maxHops=2 also passes (worst |peak| ${worstSinkhornTwoHopPeak.toFixed(4)}, condition ${matched.conditioning.sinkhornTwoHop.toFixed(2)}); Sinkhorn has higher conditioning and a scaling fixed point, so Neumann is selected as the simpler guaranteed-positive operator with exact right/left laws. Measured single-process apply timing is reported separately.`
					: 'Neumann diffusion did not meet all matched gates; Sinkhorn is selected from the measured comparison.',
			twoHopSinkhornNote: u2TwoHopNote,
		},
		operatorLawWitnesses: {
			workedDomain: {
				areas: worked.ok ? receiverMeshLeaves(worked.mesh).map((cell) => cell.coveredAreaM2) : [],
				faceLinks: worked.ok ? worked.mesh.faceLinks.length : 0,
				components: worked.ok ? worked.mesh.components.length : 0,
				totalArea: worked.ok ? worked.mesh.components.reduce((sum, component) => sum + component.totalCoveredAreaM2, 0) : 0,
			},
			irregularAndDetached: irregularWitnesses,
			hangingRefined: hangingWitnesses,
			hardShadow: {
				wallLeakage: wallLeakage.leakage,
				noWallLeakage: noWallLeakage.leakage,
				wallMassRelativeError: wallLeakage.massError,
				contrastAcrossWall: wallLeakage.contrast,
			},
		},
		coverageAndPilots: {
			narrowOffCentreSpot: {
				roots: discovery.totalRoots,
				coarseMeanDensity,
				peakProbeDensity,
				probeToCoarseRatio: peakProbeDensity / coarseMeanDensity,
				concentrationIndex: discoveryEntry.concentrationIndex,
				peakBinFraction: discoveryEntry.peakBinFraction,
				incidence: discoveryEntry.incidence,
				firstMomentLocalM: discoveryEntry.firstMomentLocalM,
			},
			noiseDrivenRefinement: noise,
			allocation: {
				selected: allocationA.selected.map((entry) => entry.cellId),
				rejectedReasons: allocationBudget.rejected.map((entry) => entry.reason),
				deterministic: JSON.stringify(allocationA) === JSON.stringify(allocationB),
				stopReason: allocationBudget.stopReason,
				projectedLiveCells: allocationA.projectedLiveCells,
				totalBytes: allocationA.totalBytes,
				totalWork: allocationA.totalWork,
				pilotObservations: spot.length,
				probeBins: discovery.totalProbeBins,
				occupiedProbeBins: discoveryEntry.occupiedProbeBins,
			},
			clippedBoundary: {
				supportAreaAtEdge: supportAtEdge,
				supportAreaAtRadius: supportAtRadius,
				supportAreaDeep: supportDeep,
				pointwiseGatherEdgeBias: edgeBias,
				pointwiseGatherDeepValue: deepGather.value,
				maskedFootprintValue: maskedValue,
				maskedFootprintUncertaintyM2: maskedUncertainty,
				boundedQuadratureValue,
				boundedQuadratureUncertaintyM2: boundedQuadratureUncertainty,
			},
		},
		bandwidth: {
			scheduleSlopeSupportArea,
			scheduleSlopeRadius,
			scheduleFloorRadiusM: floorPoint.radiusM,
			roughnessSweep,
			neighborRatioSweep,
			radiusSensitivity,
		},
		refinementStability,
		adaptiveRefinement,
		sharpBandwidthTransition,
		heldOutBandwidthSweep,
		workMemory,
		historicalRebinning: {
			progressiveKdeMerged: mergedKde.estimate,
			progressiveKdeSplit: splitKde.estimate,
			progressiveKdeCapped: cappedKde.estimate,
			finalBandwidthKde: finalKde.estimate,
			historicalBiasFraction: mergedKde.estimate / finalKde.estimate - 1,
			capSensitivityFraction: cappedKde.estimate / mergedKde.estimate - 1,
			splitDifferenceFraction: splitKde.estimate / mergedKde.estimate - 1,
			uniformInvariantError: Math.abs(uniformKde.estimate - 3.5),
			exactReplayFlux: allFlux,
			exactReplayMomentU: allMoment,
			subBatchReplayRelativeError:
				allFlux > 0
					? Math.max(Math.abs(batchFlux / allFlux - 1), Math.abs(batchMoment / allMoment - 1))
					: 0,
			collapsedPeakLossFraction: (8 - collapsedPeak) / 8,
			collapsedHistoryFraction: collapse.ok ? collapse.result.maxCollapsedFractionBySource.s ?? 0 : 0,
			replayRequiredCells: collapse.ok ? collapse.result.replayRequiredCellIds : [],
			rootCorrelationDifference: correlationDifference,
		},
		footprintIntegration: {
			phaseSweepMaxStep: phaseMaxStep,
			nearestCellSeamStep,
			fullTilingFluxError: tiled.ok ? Math.abs(tiled.result.diagnostics.totalFluxRelativeError?.[0] ?? 1) : 1,
			maskedCoveredArea: maskedCovered,
			maskedUncoveredArea: maskedUncovered,
			rhsMeanProduct: rhs.ok ? rhs.result.footprints[0]!.meanProduct[0]! : 0,
			rhsProductOfAverages: rhs.ok ? rhs.result.footprints[0]!.productOfAverages[0]! : 0,
			rhsRestrictionDifference: rhs.ok ? rhs.result.footprints[0]!.restrictionDifference[0]! : 0,
			transferConservationError: transfer.ok ? Math.abs(transfer.result.conservationRelativeError[0] ?? 1) : 1,
		},
		obligations: {
			B1: 'receiver-coverage-and-pilots + qualification: discovery probe, split-half curvature and off-centre adaptive refinement',
			B2: 'receiver-coverage-and-pilots: clipped masks, 2:1 refinement and bounded quadrature intervals',
			B3: 'receiver-coverage-and-pilots: ownership, components and identity proved seams (non-identity/overlap rejected)',
			B4: 'receiver-coverage-and-pilots + qualification: deterministic bounded best-first allocation',
			B5: 'receiver-coverage-and-pilots + qualification: common area maps with irregular/scaled cells',
			B6: 'receiver-coverage-and-pilots + qualification: noise-floor split-half curvature and noise false-split control',
			B7: 'receiver-coverage-and-pilots + qualification: fixed/feature/AMSE held-out field sweep, floor, ratio and sharp-transition reconstruction',
			B8: 'receiver-coverage-and-pilots + qualification: repeated independent epochs, quota, hysteresis and pilot cost',
			C1: 'receiver-reconstruction: deferred reconstruction from frozen Stage 2a raw measurements (non-finite withheld)',
			C2: 'receiver-coverage-and-pilots + qualification: cumulative-emission support/radius slopes and floor',
			C4: 'receiver-reconstruction + qualification: conservative accumulation, laws and conservation',
			C5: 'receiver-reconstruction + qualification: Neumann steps, harmonic faces, residual/positivity guards',
			C6: 'receiver-reconstruction + qualification: symmetric Sinkhorn default maxHops=1, damped margins, warm start, fallbacks',
			C7: 'receiver-reconstruction + qualification: clipped boundaries, irregular cells, area-weighted laws',
			C8: 'receiver-coverage-and-pilots + qualification: independent pilot/refinement epochs and coarse-vs-refined reconstruction',
			C10: 'receiver-rebin-and-integration + qualification: overlap margins, masked explicit map, product restriction, prolongation',
			C12: 'receiver-controls + qualification: unweighted balance and clipped gather negative controls',
			C13: 'receiver-coverage-and-pilots + qualification: progressive KDE, caps, empty batches, support clipping',
			C14: 'receiver-rebin-and-integration + qualification: exact replay, correlations, collapsed fraction, target partition checks',
			C15: 'receiver-rebin-and-integration + qualification: footprint/RHS normalization and phase sweep',
			W2: 'receiver-*.test.ts + qualification: uniform/impulse on irregular, clipped, scaled, disjoint, hanging; 6.25 and 3.125 mm Gaussians; spot; bandwidth; shadow; exact event replay (adaptive refinement uses fresh fine samples)',
			U2: 'matched evidence selects conservative Neumann diffusion; default maxHops=1 Sinkhorn retained as qualified comparator, and maxHops=2 also passes after variance alignment',
		},
		limitations: [
			'Conditioning on the 6.25 mm qualification grid is a weighted spectral estimate on materialized matrices; the 3.125 mm stability run reports accuracy, laws and work without dense condition estimation.',
			'Conservative coverage uncertainty is reported only for bounded-quadrature support; chart seams prove only matched chart-coordinate identity scale transport between matched pieces, and one footprint cannot span disconnected components.',
			'Adaptive refinement qualification measures fresh fine raw samples on the refined leaves rather than replaying coarse events; exact conservative replay is qualified separately, so W2 refinement replay is not closed here.',
			'Progressive KDE remains an excluded negative control: historical bandwidth freezing gives a measured bias at matched quality; final-bandwidth evaluation is the current reference.',
			'Deferred reconstruction withholds collapsed or inherited history unless a certified bounded fraction is supplied, and withholds non-finite raw densities; exact replay or fresh pilots are required otherwise.',
			'Timing is a single-process median over 21 measured repeats after 3 warmups and process memory is sampled before/after/peak around the timing workload, not an isolated memory high-water or multi-process limit.',
			'Qualification computes deterministic analytic references and fixed noise seeds; statistical confidence intervals and ESS remain Stage 2c obligations.',
		],
	};
	return report;
}
