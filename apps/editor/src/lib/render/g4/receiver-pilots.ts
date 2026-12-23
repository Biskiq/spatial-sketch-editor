/**
 * G4 Stage 2b · independent discovery/refinement pilots and noise-corrected
 * refinement evidence.
 *
 * Pilot observations are never reported estimation samples. Discovery pilot
 * statistics probe below the current leaf size so a narrow off-centre spot is
 * visible even when the coarse leaf mean is smooth. Refinement candidates use
 * fresh independent split A/B pilots; noise subtraction or independent A/B
 * products remove the leading noise floor before any priority clipping.
 */
import {
	compareCodeUnits,
	encodeCanonicalTuple,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	type ValidationIssue,
} from './contract';
import { polygonContainsPointHalfOpen, type Point2, type Polygon2 } from './chart-geometry';
import type { ReceiverCell } from './receiver-coverage';

export type PilotPurpose = 'discovery' | 'split-a' | 'split-b' | 'training' | 'validation';

export type PilotIdentity = {
	readonly purpose: PilotPurpose;
	readonly sourceId: string;
	readonly measurementEpoch: string;
	readonly designEpoch: string;
	readonly randomizationId: string;
};

export type EstimationIdentity = {
	readonly measurementEpoch: string;
	readonly designEpoch: string;
	readonly randomizationIds: readonly string[];
};

export function validatePilotIndependence(
	pilots: readonly PilotIdentity[],
	estimation: EstimationIdentity,
): { readonly ok: boolean; readonly issues: readonly ValidationIssue[] } {
	const issues: ValidationIssue[] = [];
	if (!isNonEmptyString(estimation.measurementEpoch))
		issues.push(
			issue('$.estimation.measurementEpoch', 'invalid-epoch', 'Measurement epoch is required.'),
		);
	if (!isNonEmptyString(estimation.designEpoch))
		issues.push(issue('$.estimation.designEpoch', 'invalid-epoch', 'Design epoch is required.'));
	const estimationRandomizations = new Set(estimation.randomizationIds);
	pilots.forEach((pilot, index) => {
		const base = `$.pilots[${index}]`;
		const validPurposes: readonly PilotPurpose[] = [
			'discovery',
			'split-a',
			'split-b',
			'training',
			'validation',
		];
		if (!validPurposes.includes(pilot.purpose))
			issues.push(
				issue(`${base}.purpose`, 'non-pilot-purpose', 'Pilot purpose must be a pilot role.'),
			);
		if (!isNonEmptyString(pilot.sourceId))
			issues.push(issue(`${base}.sourceId`, 'invalid-source', 'Source id is required.'));
		if (!isNonEmptyString(pilot.measurementEpoch))
			issues.push(
				issue(`${base}.measurementEpoch`, 'invalid-epoch', 'Pilot measurement epoch is required.'),
			);
		else if (pilot.measurementEpoch === estimation.measurementEpoch)
			issues.push(
				issue(
					`${base}.measurementEpoch`,
					'shared-measurement-epoch',
					'Pilot measurement epoch must differ from reported estimation epoch.',
				),
			);
		if (!isNonEmptyString(pilot.designEpoch))
			issues.push(issue(`${base}.designEpoch`, 'invalid-epoch', 'Pilot design epoch is required.'));
		else if (pilot.designEpoch === estimation.designEpoch)
			issues.push(
				issue(
					`${base}.designEpoch`,
					'shared-design-epoch',
					'Pilot design epoch must differ from reported estimation design epoch.',
				),
			);
		if (!isNonEmptyString(pilot.randomizationId))
			issues.push(
				issue(
					`${base}.randomizationId`,
					'invalid-randomization',
					'Pilot randomization id is required.',
				),
			);
		else if (estimationRandomizations.has(pilot.randomizationId))
			issues.push(
				issue(
					`${base}.randomizationId`,
					'shared-randomization',
					'Pilot randomization id is shared with reported estimation.',
				),
			);
	});
	return { ok: issues.length === 0, issues };
}

export type PilotObservation = {
	readonly cellId: string;
	readonly pointChart: Point2;
	readonly weight: number;
	readonly rootId?: string;
};

export type DiscoveryPilotCellSummary = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly mass: number;
	readonly absMass: number;
	readonly positiveObservationCount: number;
	/** Distinct rootId count in this cell (an observation without rootId gets its own synthetic root). */
	readonly roots: number;
	readonly rootSquaredSum: number;
	readonly firstMomentLocalM: Point2;
	readonly secondMomentLocalM2: {
		readonly xx: number;
		readonly xy: number;
		readonly yy: number;
		readonly trace: number;
	};
	readonly probeBins: number;
	readonly occupiedProbeBins: number;
	readonly occupancyFraction: number;
	readonly peakBinMass: number;
	readonly peakBinFraction: number;
	readonly concentrationIndex: number;
	readonly incidence: 'focused' | 'rough' | 'sparse';
};

export type DiscoveryPilotSummary = {
	readonly totalMass: number;
	/** Accepted observations (not distinct rootIds); per-cell distinct rootId counts are in `cells[].roots`. */
	readonly totalRoots: number;
	readonly rejectedObservations: number;
	readonly totalProbeBins: number;
	readonly occupiedProbeBins: number;
	readonly cells: readonly DiscoveryPilotCellSummary[];
};

export type DiscoveryPilotCellInput = Pick<
	ReceiverCell,
	'cellId' | 'coveredAreaM2' | 'bounds' | 'centroidChart' | 'chartAreaScaleM2'
> & {
	/** Exact covered subregions when the cell is masked; null/undefined means full bounds. */
	readonly coveragePolygons?: readonly Polygon2[] | null;
};

function observationSupportIssue(
	observation: PilotObservation,
	cellById: ReadonlyMap<string, DiscoveryPilotCellInput>,
	index: number,
): ValidationIssue | null {
	const base = `$.observations[${index}]`;
	if (!observation || typeof observation !== 'object')
		return issue(base, 'invalid-pilot-observation', 'Pilot observation must be an object.');
	if (!isNonEmptyString(observation.cellId))
		return issue(`${base}.cellId`, 'invalid-pilot-cell', 'Pilot observation needs a cell id.');
	const cell = cellById.get(observation.cellId);
	if (!cell)
		return issue(
			`${base}.cellId`,
			'unknown-pilot-cell',
			'Observation cell is not in the pilot domain.',
		);
	if (!isNonNegativeFinite(observation.weight) || observation.weight <= 0)
		return issue(
			`${base}.weight`,
			'invalid-pilot-weight',
			'Pilot weight must be finite and positive for a root observation.',
		);
	if (
		!Array.isArray(observation.pointChart) ||
		observation.pointChart.length !== 2 ||
		!observation.pointChart.every(isFiniteNumber)
	)
		return issue(`${base}.pointChart`, 'invalid-pilot-point', 'Pilot chart point must be finite.');
	const [u, v] = observation.pointChart;
	if (u < cell.bounds.uMin || u > cell.bounds.uMax || v < cell.bounds.vMin || v > cell.bounds.vMax)
		return issue(
			`${base}.pointChart`,
			'outside-pilot-cell-support',
			'Pilot chart point lies outside the owning receiver cell bounds.',
		);
	if (
		Array.isArray(cell.coveragePolygons) &&
		!cell.coveragePolygons.some((polygon) =>
			polygonContainsPointHalfOpen(polygon, observation.pointChart),
		)
	)
		return issue(
			`${base}.pointChart`,
			'outside-pilot-cell-support',
			'Pilot chart point lies outside the owning receiver cell coverage.',
		);
	return null;
}

export function accumulateDiscoveryPilot(
	cells: readonly DiscoveryPilotCellInput[],
	observations: readonly PilotObservation[],
	options: {
		readonly probeDivisions?: number;
		readonly focusPeakFraction?: number;
		readonly roughOccupancyFraction?: number;
	} = {},
): DiscoveryPilotSummary {
	const divisions = Math.max(1, Math.floor(options.probeDivisions ?? 4));
	const focusThreshold = options.focusPeakFraction ?? 0.5;
	const roughThreshold = options.roughOccupancyFraction ?? 0.4;
	const cellById = new Map(cells.map((cell) => [cell.cellId, cell]));
	const byCell = new Map<string, PilotObservation[]>();
	let totalRoots = 0;
	let rejectedObservations = 0;
	for (let index = 0; index < observations.length; index++) {
		const observation = observations[index]!;
		if (observationSupportIssue(observation, cellById, index) !== null) {
			rejectedObservations++;
			continue;
		}
		const list = byCell.get(observation.cellId) ?? [];
		list.push(observation);
		byCell.set(observation.cellId, list);
		totalRoots++;
	}
	const summaries: DiscoveryPilotCellSummary[] = [];
	let totalMass = 0;
	let totalBins = 0;
	let totalOccupiedBins = 0;
	for (const cell of cells) {
		const cellObservations = byCell.get(cell.cellId) ?? [];
		const scale = Math.sqrt(cell.chartAreaScaleM2);
		const width = (cell.bounds.uMax - cell.bounds.uMin) / divisions;
		const height = (cell.bounds.vMax - cell.bounds.vMin) / divisions;
		const binMass = new Array<number>(divisions * divisions).fill(0);
		const rootMass = new Map<string, number>();
		let mass = 0;
		let absMass = 0;
		let positiveCount = 0;
		let sumU = 0;
		let sumV = 0;
		for (let index = 0; index < cellObservations.length; index++) {
			const observation = cellObservations[index]!;
			const weight = observation.weight;
			mass += weight;
			absMass += Math.abs(weight);
			if (weight > 0) positiveCount++;
			sumU += (observation.pointChart[0] - cell.centroidChart[0]) * scale * weight;
			sumV += (observation.pointChart[1] - cell.centroidChart[1]) * scale * weight;
			const binU = Math.max(
				0,
				Math.min(
					divisions - 1,
					Math.floor((observation.pointChart[0] - cell.bounds.uMin) / Math.max(width, 1e-30)),
				),
			);
			const binV = Math.max(
				0,
				Math.min(
					divisions - 1,
					Math.floor((observation.pointChart[1] - cell.bounds.vMin) / Math.max(height, 1e-30)),
				),
			);
			binMass[binV * divisions + binU] = binMass[binV * divisions + binU]! + weight;
			const rootKey =
				observation.rootId ?? encodeCanonicalTuple(['g4-pilot-root', cell.cellId, index]);
			rootMass.set(rootKey, (rootMass.get(rootKey) ?? 0) + weight);
		}
		const firstU = mass > 0 ? sumU / mass : 0;
		const firstV = mass > 0 ? sumV / mass : 0;
		let sumXX = 0;
		let sumXY = 0;
		let sumYY = 0;
		for (const observation of cellObservations) {
			const x = (observation.pointChart[0] - cell.centroidChart[0]) * scale - firstU;
			const y = (observation.pointChart[1] - cell.centroidChart[1]) * scale - firstV;
			const weight = observation.weight;
			sumXX += x * x * weight;
			sumXY += x * y * weight;
			sumYY += y * y * weight;
		}
		const xx = mass > 0 ? sumXX / mass : 0;
		const xy = mass > 0 ? sumXY / mass : 0;
		const yy = mass > 0 ? sumYY / mass : 0;
		let occupied = 0;
		let peak = 0;
		let sumSquares = 0;
		for (const value of binMass) {
			if (value > 0) occupied++;
			if (value > peak) peak = value;
			sumSquares += value * value;
		}
		let rootSquaredSum = 0;
		for (const value of rootMass.values()) rootSquaredSum += value * value;
		const occupancyFraction = binMass.length > 0 ? occupied / binMass.length : 0;
		const peakBinFraction = mass > 0 ? peak / mass : 0;
		const concentrationIndex = mass > 0 ? sumSquares / (mass * mass) : 0;
		const incidence: DiscoveryPilotCellSummary['incidence'] =
			peakBinFraction >= focusThreshold
				? 'focused'
				: occupancyFraction >= roughThreshold
					? 'rough'
					: 'sparse';
		summaries.push(
			freezeContract({
				cellId: cell.cellId,
				areaM2: cell.coveredAreaM2,
				mass,
				absMass,
				positiveObservationCount: positiveCount,
				roots: rootMass.size,
				rootSquaredSum,
				firstMomentLocalM: [firstU, firstV],
				secondMomentLocalM2: { xx, xy, yy, trace: xx + yy },
				probeBins: binMass.length,
				occupiedProbeBins: occupied,
				occupancyFraction,
				peakBinMass: peak,
				peakBinFraction,
				concentrationIndex,
				incidence,
			}),
		);
		totalMass += mass;
		totalBins += binMass.length;
		totalOccupiedBins += occupied;
	}
	return freezeContract({
		totalMass,
		totalRoots,
		rejectedObservations,
		totalProbeBins: totalBins,
		occupiedProbeBins: totalOccupiedBins,
		cells: summaries,
	});
}

export type DiscoveryPilotDomain = {
	readonly domainKey: string;
	readonly areaM2: number;
	readonly remote?: boolean;
	readonly minimumRoots?: number;
	readonly weight?: number;
};

export type DiscoveryPilotAllocation =
	| {
			readonly ok: true;
			readonly totalRoots: number;
			readonly remoteQuotaFraction: number;
			readonly remoteQuotaRoots: number;
			readonly remoteReservedRoots: number;
			readonly fullSupportEmission: true;
			readonly purpose: 'discovery';
			readonly domains: readonly {
				readonly domainKey: string;
				readonly roots: number;
				readonly remote: boolean;
				readonly fullSupport: true;
			}[];
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function apportion(
	total: number,
	keys: readonly string[],
	weights: readonly number[],
): Map<string, number> {
	const result = new Map<string, number>();
	if (keys.length === 0) return result;
	const safeWeights = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
	const sum = safeWeights.reduce((acc, weight) => acc + weight, 0);
	const effective = sum > 0 ? safeWeights : keys.map(() => 1);
	const effectiveSum = sum > 0 ? sum : keys.length;
	const exact = keys.map((_, index) => (total * effective[index]!) / effectiveSum);
	const floors = exact.map((value) => Math.floor(value + 1e-12));
	let remainder = total - floors.reduce((acc, value) => acc + value, 0);
	const order = keys
		.map((_, index) => ({ index, frac: exact[index]! - floors[index]!, key: keys[index]! }))
		.sort((a, b) => b.frac - a.frac || compareCodeUnits(a.key, b.key));
	for (const item of order) {
		result.set(keys[item.index]!, floors[item.index]!);
	}
	let cursor = 0;
	while (remainder > 0 && order.length > 0) {
		const item = order[cursor % order.length]!;
		result.set(item.key, (result.get(item.key) ?? 0) + 1);
		remainder--;
		cursor++;
	}
	while (remainder < 0 && order.length > 0) {
		const item = [...order].reverse()[cursor % order.length]!;
		const current = result.get(item.key) ?? 0;
		if (current > 0) {
			result.set(item.key, current - 1);
			remainder++;
		}
		cursor++;
		if (cursor > total + order.length * 4) break;
	}
	return result;
}

export function allocateDiscoveryPilot(
	domains: readonly DiscoveryPilotDomain[],
	options: {
		readonly totalRoots: number;
		readonly remoteQuotaFraction?: number;
		readonly fullSupportEmission?: true;
	},
): DiscoveryPilotAllocation {
	if (!isNonNegativeInteger(options.totalRoots) || options.totalRoots <= 0)
		return {
			ok: false,
			reason: 'invalid-total-roots',
			message: 'Discovery roots must be positive.',
		};
	if (!Array.isArray(domains) || domains.length === 0)
		return { ok: false, reason: 'empty-domains', message: 'Discovery allocation needs domains.' };
	const keys = domains.map((domain) => domain.domainKey);
	const sortedKeys = [...keys].sort(compareCodeUnits);
	if (new Set(keys).size !== keys.length)
		return {
			ok: false,
			reason: 'duplicate-domain',
			message: 'Discovery domain keys must be unique.',
		};
	const sortedDomains = sortedKeys.map(
		(key) => domains.find((domain) => domain.domainKey === key)!,
	);
	for (const domain of sortedDomains) {
		if (
			!isNonEmptyString(domain.domainKey) ||
			!(domain.areaM2 > 0) ||
			!isFiniteNumber(domain.areaM2)
		)
			return {
				ok: false,
				reason: 'invalid-domain',
				message: 'Discovery domains need a positive finite area and nonempty key.',
			};
	}
	const minimums = sortedDomains.map((domain) => Math.max(0, Math.floor(domain.minimumRoots ?? 0)));
	const minimumTotal = minimums.reduce((acc, value) => acc + value, 0);
	if (minimumTotal > options.totalRoots)
		return {
			ok: false,
			reason: 'insufficient-roots-for-minimum',
			message: 'Total discovery roots are below the declared domain minimums.',
		};
	const fraction = options.remoteQuotaFraction ?? 0.1;
	if (!(fraction >= 0 && fraction <= 1) || !isFiniteNumber(fraction))
		return {
			ok: false,
			reason: 'invalid-remote-quota',
			message: 'Remote quota fraction must be finite in [0, 1].',
		};
	const weights = sortedDomains.map((domain) => domain.weight ?? domain.areaM2);
	const allocated = new Map<string, number>();
	for (const [index, domain] of sortedDomains.entries())
		allocated.set(domain.domainKey, minimums[index]!);
	let remaining = options.totalRoots - minimumTotal;
	const remoteIndices = sortedDomains
		.map((domain, index) => ({ domain, index }))
		.filter((entry) => entry.domain.remote === true);
	const remoteQuotaRoots = remoteIndices.length > 0 ? Math.ceil(options.totalRoots * fraction) : 0;
	let remoteReservedRoots = remoteIndices.reduce(
		(acc, entry) => acc + (allocated.get(entry.domain.domainKey) ?? 0),
		0,
	);
	if (remoteIndices.length > 0 && remaining > 0 && remoteQuotaRoots > remoteReservedRoots) {
		const need = Math.min(remaining, remoteQuotaRoots - remoteReservedRoots);
		const extra = apportion(
			need,
			remoteIndices.map((entry) => entry.domain.domainKey),
			remoteIndices.map((entry) => weights[entry.index]!),
		);
		for (const entry of remoteIndices)
			allocated.set(
				entry.domain.domainKey,
				(allocated.get(entry.domain.domainKey) ?? 0) + (extra.get(entry.domain.domainKey) ?? 0),
			);
		remaining -= need;
	}
	if (remaining > 0) {
		const extra = apportion(remaining, sortedKeys, weights);
		for (const key of sortedKeys)
			allocated.set(key, (allocated.get(key) ?? 0) + (extra.get(key) ?? 0));
	}
	remoteReservedRoots = remoteIndices.reduce(
		(acc, entry) => acc + (allocated.get(entry.domain.domainKey) ?? 0),
		0,
	);
	return freezeContract({
		ok: true,
		totalRoots: options.totalRoots,
		remoteQuotaFraction: fraction,
		remoteQuotaRoots,
		remoteReservedRoots,
		fullSupportEmission: true as const,
		purpose: 'discovery' as const,
		domains: sortedDomains.map((domain) => ({
			domainKey: domain.domainKey,
			roots: allocated.get(domain.domainKey) ?? 0,
			remote: domain.remote === true,
			fullSupport: true as const,
		})),
	});
}

export type PilotDensityEstimate = {
	readonly density: number;
	readonly variance: number;
	readonly roots: number;
};

export type PilotChildSample = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly estimate: PilotDensityEstimate;
	readonly covarianceWithParent: number;
	/** Local metric coordinates on a common support for curvature fits. */
	readonly metricPoint: Point2;
};

export type PilotSplitHalf = {
	readonly parent: PilotDensityEstimate;
	readonly parentDensity?: number;
	readonly children: readonly PilotChildSample[];
	readonly boundaryStencil?: boolean;
};

export type RefinementPilotCandidateInput = {
	readonly candidateId: string;
	readonly parentAreaM2: number;
	readonly splitA: PilotSplitHalf;
	readonly splitB: PilotSplitHalf;
};

export type QuadraticFitDiagnostics = {
	readonly fitOk: boolean;
	readonly regularized: boolean;
	readonly regularizedReasons: readonly string[];
	readonly conditionEstimate: number;
	readonly laplacianRaw: number;
	readonly hessian: readonly [number, number, number];
	readonly parentDensity: number;
	/** Noise variance of the fitted Laplacian under weighted independent child noise. */
	readonly laplacianNoiseVariance: number;
	/** Upper-triangle covariance of fitted Hessian noise for [hxx, hxy, hyy]: [xx, xy, xz, yy, yz, zz]. */
	readonly hessianNoiseVarianceCovariance: readonly [
		number,
		number,
		number,
		number,
		number,
		number,
	];
};

export type ChildContrastDiagnostic = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly contrastA: number;
	readonly contrastB: number;
	readonly varianceContrastA: number;
	readonly varianceContrastB: number;
	readonly contrastNoiseCorrectedA: number;
	readonly contrastNoiseCorrectedB: number;
};

export type RefinementPilotCandidate = {
	readonly candidateId: string;
	readonly parentAreaM2: number;
	readonly commonSupport: boolean;
	readonly regularized: boolean;
	readonly regularizationReasons: readonly string[];
	readonly children: readonly ChildContrastDiagnostic[];
	readonly contrastScoreRawA: number;
	readonly contrastScoreRawB: number;
	readonly noiseCorrectedScoreRaw: number;
	readonly crossContrastScoreRaw: number;
	/** Nonnegative priority; clipping applies only here. */
	readonly contrastPriority: number;
	readonly contrastNoiseFloor: number;
	readonly laplacianProductRaw: number;
	readonly hessianInnerProductRaw: number;
	readonly laplacianScoreRaw: number;
	readonly hessianScoreRaw: number;
	readonly curvaturePriority: number;
	readonly curvatureNoiseFloor: number;
	readonly estimatedErrorSaved: number;
	readonly fitA: QuadraticFitDiagnostics;
	readonly fitB: QuadraticFitDiagnostics;
};

type Matrix6 = number[][];

function solveLinearSystem(
	matrix: Matrix6,
	rhs: readonly number[],
): {
	readonly ok: boolean;
	readonly solution: number[];
	readonly conditionEstimate: number;
} {
	const n = 6;
	const a: Matrix6 = matrix.map((row) => [...row]);
	const b = [...rhs];
	const scale =
		a.reduce((sum, row) => sum + row.reduce((inner, value) => inner + Math.abs(value), 0), 0) /
		(n * n);
	if (!(scale > 0) || !Number.isFinite(scale))
		return {
			ok: false,
			solution: new Array<number>(n).fill(0),
			conditionEstimate: Number.POSITIVE_INFINITY,
		};
	let maxPivot = 0;
	let minPivot = Number.POSITIVE_INFINITY;
	for (let col = 0; col < n; col++) {
		let pivotRow = col;
		let pivotAbs = Math.abs(a[col]![col]!);
		for (let row = col + 1; row < n; row++) {
			const candidate = Math.abs(a[row]![col]!);
			if (candidate > pivotAbs) {
				pivotAbs = candidate;
				pivotRow = row;
			}
		}
		if (!(pivotAbs > 1e-14 * scale) || !Number.isFinite(pivotAbs))
			return {
				ok: false,
				solution: new Array<number>(n).fill(0),
				conditionEstimate: Number.POSITIVE_INFINITY,
			};
		if (pivotRow !== col) {
			const tmpRow = a[col]!;
			a[col] = a[pivotRow]!;
			a[pivotRow] = tmpRow;
			const tmp = b[col]!;
			b[col] = b[pivotRow]!;
			b[pivotRow] = tmp;
		}
		maxPivot = Math.max(maxPivot, pivotAbs);
		minPivot = Math.min(minPivot, pivotAbs);
		for (let row = col + 1; row < n; row++) {
			const factor = a[row]![col]! / a[col]![col]!;
			if (factor === 0) continue;
			for (let k = col; k < n; k++) a[row]![k] = a[row]![k]! - factor * a[col]![k]!;
			b[row] = b[row]! - factor * b[col]!;
		}
	}
	const x = new Array<number>(n).fill(0);
	for (let row = n - 1; row >= 0; row--) {
		let sum = b[row]!;
		for (let col = row + 1; col < n; col++) sum -= a[row]![col]! * x[col]!;
		x[row] = sum / a[row]![row]!;
		if (!Number.isFinite(x[row]!))
			return {
				ok: false,
				solution: new Array<number>(n).fill(0),
				conditionEstimate: Number.POSITIVE_INFINITY,
			};
	}
	return { ok: true, solution: x, conditionEstimate: maxPivot / Math.max(minPivot, 1e-300) };
}

const ZERO_HESSIAN_COVARIANCE: readonly [number, number, number, number, number, number] = [
	0, 0, 0, 0, 0, 0,
];

function invertMatrix6(matrix: Matrix6): Matrix6 | null {
	const n = 6;
	const aug = matrix.map((row, r) => [
		...row,
		...Array.from({ length: n }, (_, c) => (r === c ? 1 : 0)),
	]);
	let maxPivot = 0;
	let minPivot = Number.POSITIVE_INFINITY;
	for (let col = 0; col < n; col++) {
		let pivotRow = col;
		let pivotAbs = Math.abs(aug[col]![col]!);
		for (let row = col + 1; row < n; row++) {
			const candidate = Math.abs(aug[row]![col]!);
			if (candidate > pivotAbs) {
				pivotAbs = candidate;
				pivotRow = row;
			}
		}
		if (!(pivotAbs > 1e-14) || !Number.isFinite(pivotAbs)) return null;
		if (pivotRow !== col) {
			const tmp = aug[col]!;
			aug[col] = aug[pivotRow]!;
			aug[pivotRow] = tmp;
		}
		maxPivot = Math.max(maxPivot, pivotAbs);
		minPivot = Math.min(minPivot, pivotAbs);
		const pivot = aug[col]![col]!;
		for (let k = 0; k < 2 * n; k++) aug[col]![k] = aug[col]![k]! / pivot;
		for (let row = 0; row < n; row++) {
			if (row === col) continue;
			const factor = aug[row]![col]!;
			if (factor === 0) continue;
			for (let k = 0; k < 2 * n; k++) aug[row]![k] = aug[row]![k]! - factor * aug[col]![k]!;
		}
	}
	if (maxPivot / Math.max(minPivot, 1e-300) > 1e14) return null;
	return aug.map((row) => row.slice(n));
}

function fitNoiseFromNormal(
	normal: Matrix6,
	lengthScale: number,
): {
	readonly laplacianNoiseVariance: number;
	readonly hessianNoiseVarianceCovariance: readonly [
		number,
		number,
		number,
		number,
		number,
		number,
	];
} {
	const inverse = invertMatrix6(normal);
	if (!inverse) {
		return {
			laplacianNoiseVariance: 0,
			hessianNoiseVarianceCovariance: ZERO_HESSIAN_COVARIANCE,
		};
	}
	// Hessian = [2c_xx, c_xy, 2c_yy] / L^2 from quadratic coefficients indices 3,4,5.
	const w = [
		2 / (lengthScale * lengthScale),
		1 / (lengthScale * lengthScale),
		2 / (lengthScale * lengthScale),
	];
	const coeffCov = (i: number, j: number): number => inverse[i]![j] ?? 0;
	const c = (i: number, j: number) => w[i]! * coeffCov(3 + i, 3 + j) * w[j]!;
	// Vector order is [hxx, hxy, hyy].
	const hxx = c(0, 0);
	const hxyVariance = c(1, 1);
	const hyy = c(2, 2);
	const covHxxHxy = c(0, 1);
	const covHxxHyy = c(0, 2);
	const covHxyHyy = c(1, 2);
	// Laplacian = hxx + hyy.
	const laplacianNoiseVariance = Math.max(0, hxx + hyy + 2 * covHxxHyy);
	return {
		laplacianNoiseVariance,
		hessianNoiseVarianceCovariance: [
			Math.max(0, hxx),
			covHxxHxy,
			covHxxHyy,
			Math.max(0, hxyVariance),
			covHxyHyy,
			Math.max(0, hyy),
		],
	};
}

function fitMetricQuadratic(
	children: readonly PilotChildSample[],
	parent: PilotDensityEstimate,
	parentAreaM2: number,
	options: {
		readonly boundaryStencil?: boolean;
		readonly minRoots: number;
		readonly ridge: number;
		readonly maxCondition: number;
		readonly sliverThreshold: number;
	},
): QuadraticFitDiagnostics {
	const reasons: string[] = [];
	const parentDensity = parent.density;
	const parentVariance = parent.variance;
	if (children.length < 6)
		return {
			fitOk: false,
			regularized: true,
			regularizedReasons: ['insufficient-support'],
			conditionEstimate: Number.POSITIVE_INFINITY,
			laplacianRaw: 0,
			hessian: [0, 0, 0],
			parentDensity,
			laplacianNoiseVariance: 0,
			hessianNoiseVarianceCovariance: ZERO_HESSIAN_COVARIANCE,
		};
	const minRoots = children.reduce(
		(min, child) => Math.min(min, child.estimate.roots),
		Number.POSITIVE_INFINITY,
	);
	let meanX = 0;
	let meanY = 0;
	for (const child of children) {
		meanX += child.metricPoint[0];
		meanY += child.metricPoint[1];
	}
	meanX /= children.length;
	meanY /= children.length;
	let covXX = 0;
	let covXY = 0;
	let covYY = 0;
	for (const child of children) {
		const dx = child.metricPoint[0] - meanX;
		const dy = child.metricPoint[1] - meanY;
		covXX += dx * dx;
		covXY += dx * dy;
		covYY += dy * dy;
	}
	covXX /= children.length;
	covXY /= children.length;
	covYY /= children.length;
	const trace = covXX + covYY;
	const determinant = covXX * covYY - covXY * covXY;
	if (!(trace > 1e-12) || determinant / Math.max(trace * trace, 1e-30) < options.sliverThreshold)
		reasons.push('sliver-or-singular-stencil');
	const lengthScale = Math.max(Math.sqrt(parentAreaM2), Math.sqrt(Math.max(trace, 1e-30)), 1e-9);
	const weights: number[] = [];
	for (const child of children) {
		const variance = Math.max(child.estimate.variance, 1e-15);
		const parentWeight = Math.max(parentVariance, 1e-15);
		weights.push(1 / Math.max(variance + parentWeight * 1e-6, 1e-15));
	}
	const normal: Matrix6 = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
	const rhs = new Array<number>(6).fill(0);
	for (let index = 0; index < children.length; index++) {
		const child = children[index]!;
		const x = (child.metricPoint[0] - meanX) / lengthScale;
		const y = (child.metricPoint[1] - meanY) / lengthScale;
		const phi = [1, x, y, x * x, x * y, y * y];
		const response = child.estimate.density - parentDensity;
		const weight = weights[index]!;
		for (let row = 0; row < 6; row++) {
			rhs[row] = rhs[row]! + weight * phi[row]! * response;
			for (let col = 0; col < 6; col++) {
				normal[row]![col] = normal[row]![col]! + weight * phi[row]! * phi[col]!;
			}
		}
	}
	const traceNormal = normal.reduce((sum, row, index) => sum + row[index]!, 0) / 6;
	const ridgeScale = options.ridge + (options.boundaryStencil ? 1e-2 : 0);
	for (let i = 0; i < 6; i++)
		normal[i]![i] = normal[i]![i]! + ridgeScale * Math.max(traceNormal, 1e-30);
	const solved = solveLinearSystem(normal, rhs);
	if (!solved.ok || solved.conditionEstimate > options.maxCondition) {
		reasons.push(!solved.ok ? 'singular-fit' : 'ill-conditioned-fit');
		return {
			fitOk: false,
			regularized: true,
			regularizedReasons: reasons,
			conditionEstimate: solved.conditionEstimate,
			laplacianRaw: 0,
			hessian: [0, 0, 0],
			parentDensity,
			laplacianNoiseVariance: 0,
			hessianNoiseVarianceCovariance: ZERO_HESSIAN_COVARIANCE,
		};
	}
	if (minRoots < options.minRoots) reasons.push('low-count');
	if (options.boundaryStencil) reasons.push('boundary-stencil');
	const c3 = solved.solution[3]!;
	const c4 = solved.solution[4]!;
	const c5 = solved.solution[5]!;
	const hxx = (2 * c3) / (lengthScale * lengthScale);
	const hxy = c4 / (lengthScale * lengthScale);
	const hyy = (2 * c5) / (lengthScale * lengthScale);
	const regularized = reasons.length > 0;
	if (regularized && reasons.includes('low-count')) {
		return {
			fitOk: false,
			regularized: true,
			regularizedReasons: reasons,
			conditionEstimate: solved.conditionEstimate,
			laplacianRaw: 0,
			hessian: [0, 0, 0],
			parentDensity,
			laplacianNoiseVariance: 0,
			hessianNoiseVarianceCovariance: ZERO_HESSIAN_COVARIANCE,
		};
	}
	const noise = fitNoiseFromNormal(normal, lengthScale);
	return {
		fitOk: true,
		regularized,
		regularizedReasons: reasons,
		conditionEstimate: solved.conditionEstimate,
		laplacianRaw: hxx + hyy,
		hessian: [hxx, hxy, hyy],
		parentDensity,
		laplacianNoiseVariance: noise.laplacianNoiseVariance,
		hessianNoiseVarianceCovariance: noise.hessianNoiseVarianceCovariance,
	};
}

function hessianInnerProductNoiseVariance(
	covA: readonly [number, number, number, number, number, number],
	covB: readonly [number, number, number, number, number, number],
): number {
	// Upper triangle order: [hxx, hxy, hxz, hyy, hyz, hzz] for the 3-vector
	// [hxx, hxy, hyy] with inner product weights [1, 2, 1].
	const full = (
		cov: readonly [number, number, number, number, number, number],
		i: number,
		j: number,
	): number => {
		if (i === j) return cov[i === 0 ? 0 : i === 1 ? 3 : 5]!;
		const lo = Math.min(i, j);
		const hi = Math.max(i, j);
		const index = lo === 0 && hi === 1 ? 1 : lo === 0 && hi === 2 ? 2 : 4;
		return cov[index]!;
	};
	const weights = [1, 2, 1];
	let variance = 0;
	for (let i = 0; i < 3; i++) {
		for (let j = 0; j < 3; j++) {
			variance += weights[i]! * weights[j]! * full(covA, i, j) * full(covB, i, j);
		}
	}
	return Math.max(0, variance);
}

export function detectRefinementCandidates(
	candidates: readonly RefinementPilotCandidateInput[],
	options: {
		readonly minRoots?: number;
		readonly curvatureRidge?: number;
		readonly maxCondition?: number;
		readonly sliverThreshold?: number;
	} = {},
): readonly RefinementPilotCandidate[] {
	const minRoots = options.minRoots ?? 4;
	const ridge = options.curvatureRidge ?? 1e-10;
	const maxCondition = options.maxCondition ?? 1e8;
	const sliverThreshold = options.sliverThreshold ?? 1e-5;
	const results: RefinementPilotCandidate[] = [];
	for (const candidate of candidates) {
		const parentAreaM2 = candidate.parentAreaM2;
		const childrenA = new Map(candidate.splitA.children.map((child) => [child.cellId, child]));
		const childrenB = new Map(candidate.splitB.children.map((child) => [child.cellId, child]));
		const commonIds = [...childrenA.keys()]
			.filter((id) => childrenB.has(id))
			.sort(compareCodeUnits);
		let commonSupport = commonIds.length === childrenA.size && commonIds.length === childrenB.size;
		const commonChildrenA: PilotChildSample[] = [];
		const commonChildrenB: PilotChildSample[] = [];
		for (const id of commonIds) {
			const a = childrenA.get(id)!;
			const b = childrenB.get(id)!;
			if (
				Math.abs(a.metricPoint[0] - b.metricPoint[0]) > 1e-9 ||
				Math.abs(a.metricPoint[1] - b.metricPoint[1]) > 1e-9 ||
				Math.abs(a.areaM2 - b.areaM2) > 1e-12
			) {
				commonSupport = false;
				continue;
			}
			commonChildrenA.push(a);
			commonChildrenB.push(b);
		}
		const diagnostics: ChildContrastDiagnostic[] = [];
		let contrastScoreRawA = 0;
		let contrastScoreRawB = 0;
		let crossContrastScoreRaw = 0;
		let contrastCrossVariance = 0;
		let contrastCorrectedVariance = 0;
		for (let index = 0; index < commonIds.length; index++) {
			const a = commonChildrenA[index];
			const b = commonChildrenB[index];
			if (!a || !b) continue;
			const dA = a.estimate.density - candidate.splitA.parent.density;
			const dB = b.estimate.density - candidate.splitB.parent.density;
			const varA = Math.max(
				0,
				a.estimate.variance + candidate.splitA.parent.variance - 2 * a.covarianceWithParent,
			);
			const varB = Math.max(
				0,
				b.estimate.variance + candidate.splitB.parent.variance - 2 * b.covarianceWithParent,
			);
			contrastScoreRawA += a.areaM2 * (dA * dA - varA);
			contrastScoreRawB += b.areaM2 * (dB * dB - varB);
			crossContrastScoreRaw += a.areaM2 * dA * dB;
			contrastCrossVariance += a.areaM2 * a.areaM2 * varA * varB;
			contrastCorrectedVariance += 0.5 * a.areaM2 * a.areaM2 * (varA * varA + varB * varB);
			diagnostics.push({
				cellId: a.cellId,
				areaM2: a.areaM2,
				contrastA: dA,
				contrastB: dB,
				varianceContrastA: varA,
				varianceContrastB: varB,
				contrastNoiseCorrectedA: dA * dA - varA,
				contrastNoiseCorrectedB: dB * dB - varB,
			});
		}
		const noiseCorrectedScoreRaw = 0.5 * (contrastScoreRawA + contrastScoreRawB);
		const fitA = fitMetricQuadratic(commonChildrenA, candidate.splitA.parent, parentAreaM2, {
			boundaryStencil: candidate.splitA.boundaryStencil,
			minRoots,
			ridge,
			maxCondition,
			sliverThreshold,
		});
		const fitB = fitMetricQuadratic(commonChildrenB, candidate.splitB.parent, parentAreaM2, {
			boundaryStencil: candidate.splitB.boundaryStencil,
			minRoots,
			ridge,
			maxCondition,
			sliverThreshold,
		});
		const reasons = new Set<string>([...fitA.regularizedReasons, ...fitB.regularizedReasons]);
		if (!commonSupport) reasons.add('incompatible-support');
		const hA: [number, number, number] = [fitA.hessian[0], fitA.hessian[1], fitA.hessian[2]];
		const hB: [number, number, number] = [fitB.hessian[0], fitB.hessian[1], fitB.hessian[2]];
		const hessianInnerProductRaw =
			fitA.fitOk && fitB.fitOk ? hA[0] * hB[0] + 2 * hA[1] * hB[1] + hA[2] * hB[2] : 0;
		const laplacianProductRaw =
			fitA.fitOk && fitB.fitOk ? fitA.laplacianRaw * fitB.laplacianRaw : 0;
		const hessianScoreRaw = parentAreaM2 * hessianInnerProductRaw;
		const laplacianScoreRaw = parentAreaM2 * laplacianProductRaw;
		const lowCount = [...commonChildrenA, ...commonChildrenB].some(
			(child) => child.estimate.roots < minRoots,
		);
		if (!commonSupport || commonIds.length === 0 || lowCount) {
			reasons.add(lowCount ? 'low-count' : 'incompatible-support');
		}
		const reliability = !commonSupport || lowCount ? 0 : 1;
		const contrastNoiseFloor =
			reliability === 0
				? 0
				: 3 *
					Math.max(
						Math.sqrt(Math.max(0, contrastCrossVariance)),
						Math.sqrt(Math.max(0, contrastCorrectedVariance)),
					);
		// `hessianScoreRaw` and `laplacianScoreRaw` carry parentAreaM2, so the
		// product noise variance carries parentAreaM2^2, matching how
		// `contrastCrossVariance` scales by areaM2^2.
		const hessianProductVariance =
			fitA.fitOk && fitB.fitOk
				? parentAreaM2 *
					parentAreaM2 *
					hessianInnerProductNoiseVariance(
						fitA.hessianNoiseVarianceCovariance,
						fitB.hessianNoiseVarianceCovariance,
					)
				: 0;
		const laplacianProductVariance =
			fitA.fitOk && fitB.fitOk
				? parentAreaM2 * parentAreaM2 * fitA.laplacianNoiseVariance * fitB.laplacianNoiseVariance
				: 0;
		const curvatureNoiseFloor =
			reliability === 0
				? 0
				: 3 *
					Math.max(
						Math.sqrt(Math.max(0, hessianProductVariance)),
						Math.sqrt(Math.max(0, laplacianProductVariance)),
					);
		const contrastPriority =
			reliability === 0
				? 0
				: Math.max(0, Math.min(crossContrastScoreRaw, noiseCorrectedScoreRaw) - contrastNoiseFloor);
		const curvaturePriority =
			reliability === 0
				? 0
				: Math.max(
						0,
						Math.max(hessianScoreRaw - 3 * Math.sqrt(Math.max(0, hessianProductVariance)), 0),
						Math.max(laplacianScoreRaw - 3 * Math.sqrt(Math.max(0, laplacianProductVariance)), 0),
					);
		results.push(
			freezeContract({
				candidateId: candidate.candidateId,
				parentAreaM2,
				commonSupport,
				regularized: reasons.size > 0,
				regularizationReasons: [...reasons].sort(compareCodeUnits),
				children: diagnostics,
				contrastScoreRawA,
				contrastScoreRawB,
				noiseCorrectedScoreRaw,
				crossContrastScoreRaw,
				contrastPriority,
				contrastNoiseFloor,
				laplacianProductRaw,
				hessianInnerProductRaw,
				laplacianScoreRaw,
				hessianScoreRaw,
				curvaturePriority,
				curvatureNoiseFloor,
				estimatedErrorSaved: contrastPriority + curvaturePriority,
				fitA,
				fitB,
			}),
		);
	}
	return Object.freeze(results);
}

export function validatePilotObservationSupport(
	observations: readonly PilotObservation[],
	cells: readonly DiscoveryPilotCellInput[],
): readonly ValidationIssue[] {
	const cellById = new Map(cells.map((cell) => [cell.cellId, cell]));
	const issues: ValidationIssue[] = [];
	observations.forEach((observation, index) => {
		const problem = observationSupportIssue(observation, cellById, index);
		if (problem) issues.push(problem);
	});
	return issues;
}
