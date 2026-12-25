/**
 * G4 · second-moment linear algebra witness and sampling-law-aware covariance of the mean.
 *
 * Independent comparison format: full symmetric `d × d` matrix or its upper
 * triangle by rows ordered by the actual channel list. For `0 <= i <= j < d`,
 * the zero-based slot is `i * d - i * (i - 1) / 2 + (j - i)`. With `d = 4` the
 * diagonal slots are `0, 4, 7, 9`. Every diagonal entry is nonnegative even
 * for signed channels. Packed production storage codecs remain deferred until
 * a tested encoder/decoder passes this round-trip witness.
 */
import {
	freezeContract,
	issue,
	isFiniteNumber,
	isNonNegativeInteger,
	isPositiveInteger,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export function upperTriangleLength(dimension: number): number {
	if (!isPositiveInteger(dimension))
		throw new Error('Matrix dimension must be a positive safe integer.');
	return (dimension * (dimension + 1)) / 2;
}

/** Zero-based row-major upper-triangle slot for `0 <= i <= j < d`. */
export function upperTriangleIndex(i: number, j: number, dimension: number): number {
	if (!isPositiveInteger(dimension))
		throw new Error('Matrix dimension must be a positive safe integer.');
	if (!isNonNegativeInteger(i) || !isNonNegativeInteger(j) || i >= dimension || j >= dimension)
		throw new Error(`Indices (${i}, ${j}) out of bounds for dimension ${dimension}.`);
	const row = i <= j ? i : j;
	const col = i <= j ? j : i;
	return row * dimension - (row * (row - 1)) / 2 + (col - row);
}

export function upperTriangleDiagonalIndices(dimension: number): readonly number[] {
	if (!isPositiveInteger(dimension))
		throw new Error('Matrix dimension must be a positive safe integer.');
	const indices: number[] = [];
	for (let i = 0; i < dimension; i++) indices.push(upperTriangleIndex(i, i, dimension));
	return Object.freeze(indices);
}

/** Outer product `x x^T` stored as row-major upper triangle. */
export function outerProductUpperTriangle(vector: readonly number[]): readonly number[] {
	if (!Array.isArray(vector) || vector.length === 0 || !vector.every(isFiniteNumber))
		throw new Error('Outer product requires a nonempty finite vector.');
	const d = vector.length;
	const out = new Array<number>(upperTriangleLength(d));
	let slot = 0;
	for (let i = 0; i < d; i++) {
		const xi = vector[i]!;
		for (let j = i; j < d; j++) {
			const prod = xi * vector[j]!;
			if (!Number.isFinite(prod))
				throw new Error(`Outer product overflowed finite range at (${i}, ${j}).`);
			out[slot++] = prod;
		}
	}
	return Object.freeze(out);
}

/** Non-throwing checked outer product `x x^T` for atomic commit preparation. */
export function checkedOuterProductUpperTriangle(
	vector: readonly number[],
): ValidationResult<readonly number[]> {
	if (!Array.isArray(vector) || vector.length === 0 || !vector.every(isFiniteNumber))
		return {
			ok: false,
			issues: [issue('$', 'invalid-vector', 'Outer product requires a nonempty finite vector.')],
		};
	const d = vector.length;
	const out = new Array<number>(upperTriangleLength(d));
	let slot = 0;
	for (let i = 0; i < d; i++) {
		const xi = vector[i]!;
		for (let j = i; j < d; j++) {
			const prod = xi * vector[j]!;
			if (!Number.isFinite(prod))
				return {
					ok: false,
					issues: [
						issue(
							`$[${i}][${j}]`,
							'numerical-overflow',
							`Second-moment outer product overflowed finite range at (${i}, ${j}).`,
						),
					],
				};
			out[slot++] = prod;
		}
	}
	return { ok: true, value: Object.freeze(out) };
}

/** Expand row-major upper triangle into a symmetric `d × d` matrix. */
export function expandUpperTriangleToFullMatrix(
	upper: readonly number[],
	dimension: number,
): readonly (readonly number[])[] {
	const expected = upperTriangleLength(dimension);
	if (!Array.isArray(upper) || upper.length !== expected || !upper.every(isFiniteNumber))
		throw new Error(
			`Upper triangle requires ${expected} finite entries for dimension ${dimension}.`,
		);
	const matrix: number[][] = Array.from({ length: dimension }, () => new Array<number>(dimension));
	for (let i = 0; i < dimension; i++) {
		for (let j = i; j < dimension; j++) {
			const value = upper[upperTriangleIndex(i, j, dimension)]!;
			matrix[i]![j] = value;
			matrix[j]![i] = value;
		}
	}
	return freezeContract(matrix);
}

/** Pack a full symmetric `d × d` matrix into row-major upper triangle. */
export function packFullMatrixToUpperTriangle(
	matrix: readonly (readonly number[])[],
	symmetryTolerance = 1e-12,
): ValidationResult<readonly number[]> {
	if (!Array.isArray(matrix) || matrix.length === 0)
		return { ok: false, issues: [issue('$', 'empty-matrix', 'Matrix must be nonempty.')] };
	const d = matrix.length;
	const issues: ValidationIssue[] = [];
	for (let i = 0; i < d; i++) {
		const row = matrix[i];
		if (!Array.isArray(row) || row.length !== d || !row.every(isFiniteNumber))
			issues.push(
				issue(`$[${i}]`, 'invalid-matrix-row', `Row ${i} must contain ${d} finite numbers.`),
			);
	}
	if (issues.length) return { ok: false, issues };
	const upper = new Array<number>(upperTriangleLength(d));
	let slot = 0;
	for (let i = 0; i < d; i++) {
		for (let j = i; j < d; j++) {
			const a = matrix[i]![j]!;
			const b = matrix[j]![i]!;
			if (Math.abs(a - b) > symmetryTolerance)
				issues.push(
					issue(
						`$[${i}][${j}]`,
						'asymmetric-matrix',
						`Matrix entry (${i},${j})=${a} disagrees with (${j},${i})=${b}.`,
					),
				);
			upper[slot++] = a;
		}
	}
	if (issues.length) return { ok: false, issues };
	return { ok: true, value: Object.freeze(upper) };
}

/** Compute the bilinear quadratic form `v^T M v` from row-major upper triangle `M`. */
export function quadraticFormUpperTriangle(
	upper: readonly number[],
	v: readonly number[],
	dimension: number,
): number {
	const expected = upperTriangleLength(dimension);
	if (!Array.isArray(upper) || upper.length !== expected || !upper.every(isFiniteNumber))
		throw new Error(`Upper triangle requires ${expected} finite entries.`);
	if (!Array.isArray(v) || v.length !== dimension || !v.every(isFiniteNumber))
		throw new Error(`Vector v requires ${dimension} finite entries.`);
	let sum = 0;
	for (let i = 0; i < dimension; i++) {
		const vi = v[i]!;
		sum += upper[upperTriangleIndex(i, i, dimension)]! * vi * vi;
		for (let j = i + 1; j < dimension; j++) {
			sum += 2 * upper[upperTriangleIndex(i, j, dimension)]! * vi * v[j]!;
		}
	}
	return sum;
}

/**
 * Validate a second-moment upper triangle against finite bounds, nonnegative
 * diagonal squares and `v^T M v >= -tolerance` on basis/sum/diff/custom probes.
 */
export function validateSecondMomentWitness(
	upper: unknown,
	dimension: number,
	probeVectors: readonly (readonly number[])[] = [],
	tolerance = 1e-12,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPositiveInteger(dimension)) {
		issues.push(issue('$.dimension', 'invalid-dimension', 'Dimension must be a positive integer.'));
		return issues;
	}
	const expected = upperTriangleLength(dimension);
	if (!Array.isArray(upper) || upper.length !== expected || !upper.every(isFiniteNumber)) {
		issues.push(
			issue(
				'$.upper',
				'invalid-upper-triangle',
				`Expected ${expected} finite upper-triangle entries.`,
			),
		);
		return issues;
	}
	for (let i = 0; i < dimension; i++) {
		const diag = upper[upperTriangleIndex(i, i, dimension)]!;
		if (diag < -tolerance)
			issues.push(
				issue(
					`$.upper[${upperTriangleIndex(i, i, dimension)}]`,
					'negative-second-moment-diagonal',
					`Diagonal second moment (${i},${i})=${diag} must be nonnegative even for signed channels.`,
				),
			);
	}
	const probes: (readonly number[])[] = [...probeVectors];
	for (let i = 0; i < dimension; i++) {
		for (let j = i + 1; j < dimension; j++) {
			const plus = new Array<number>(dimension).fill(0);
			plus[i] = 1;
			plus[j] = 1;
			const minus = new Array<number>(dimension).fill(0);
			minus[i] = 1;
			minus[j] = -1;
			probes.push(plus, minus);
		}
	}
	probes.forEach((v, idx) => {
		if (!Array.isArray(v) || v.length !== dimension || !v.every(isFiniteNumber)) {
			issues.push(
				issue(`$.probes[${idx}]`, 'invalid-probe-vector', 'Probe vector must match dimension.'),
			);
			return;
		}
		const q = quadraticFormUpperTriangle(upper, v, dimension);
		if (!Number.isFinite(q) || q < -tolerance)
			issues.push(
				issue(
					`$.probes[${idx}]`,
					'non-psd-second-moment',
					`Quadratic form v^T M v = ${q} violated positive semidefiniteness.`,
				),
			);
	});
	return issues;
}

export type UncertaintyEstimatorKind = 'within-replicate-iid' | 'independent-replicates';

export type UncertaintyWithholdReason =
	| 'not-requested'
	| 'insufficient-samples'
	| 'invalid-inputs'
	| 'non-iid-sampling-law'
	| 'heterogeneous-sampling-laws'
	| 'unequal-replicate-counts'
	| 'mismatched-rqmc-prefixes'
	| 'unsupported-sampling-design';

export type IidMeanCovarianceResult =
	| {
			readonly ok: true;
			readonly count: number;
			readonly upperTriangle: readonly number[];
			readonly fullMatrix: readonly (readonly number[])[];
	  }
	| {
			readonly ok: false;
			readonly reason: 'insufficient-samples' | 'invalid-inputs';
			readonly message: string;
	  };

export type MeanCovarianceResult =
	| {
			readonly ok: true;
			readonly estimator: UncertaintyEstimatorKind;
			readonly samplingLawKind: 'iid' | 'rqmc-prefix';
			readonly count: number;
			readonly upperTriangle: readonly number[];
			readonly fullMatrix: readonly (readonly number[])[];
	  }
	| {
			readonly ok: false;
			readonly reason: UncertaintyWithholdReason;
			readonly message: string;
	  };

/**
 * Unbiased IID covariance of the sample mean: `(Σ X X^T - F F^T / N) / (N (N - 1))`.
 *
 * Refuses `N < 2`: no independent variance can be minted from 0 or 1 launch.
 */
export function iidMeanCovariance(
	sumX: readonly number[],
	sumXXUpper: readonly number[],
	count: number,
): IidMeanCovarianceResult {
	if (!isNonNegativeInteger(count))
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'Sample count must be a nonnegative safe integer.',
		};
	if (count < 2)
		return {
			ok: false,
			reason: 'insufficient-samples',
			message: `IID covariance of the mean requires at least 2 independent launches (got ${count}).`,
		};
	if (!Array.isArray(sumX) || sumX.length === 0 || !sumX.every(isFiniteNumber))
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'sumX must be a nonempty finite vector.',
		};
	const d = sumX.length;
	if (
		!Array.isArray(sumXXUpper) ||
		sumXXUpper.length !== upperTriangleLength(d) ||
		!sumXXUpper.every(isFiniteNumber)
	)
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'sumXXUpper length disagrees with sumX dimension.',
		};
	const denom = count * (count - 1);
	if (!Number.isFinite(denom) || denom <= 0)
		return { ok: false, reason: 'invalid-inputs', message: 'Denominator overflowed finite range.' };
	const covUpper = new Array<number>(sumXXUpper.length);
	let slot = 0;
	for (let i = 0; i < d; i++) {
		for (let j = i; j < d; j++) {
			const meanProd = (sumX[i]! / count) * sumX[j]!;
			const centered = sumXXUpper[slot]! - meanProd;
			const value = i === j && centered < 0 && centered > -1e-14 ? 0 : centered / denom;
			if (!Number.isFinite(value))
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: 'Covariance arithmetic overflowed finite range.',
				};
			covUpper[slot++] = value;
		}
	}
	return freezeContract({
		ok: true,
		count,
		upperTriangle: covUpper,
		fullMatrix: expandUpperTriangleToFullMatrix(covUpper, d),
	});
}

/**
 * Unbiased covariance of the grand mean across `R >= 2` independent,
 * identically distributed balanced replicate means `Y_1, ..., Y_R`:
 * `Σ_r (Y_r - Ȳ)(Y_r - Ȳ)^T / (R (R - 1))`.
 */
export function replicateMeanCovariance(
	replicateMeans: readonly (readonly number[])[],
): IidMeanCovarianceResult {
	if (!Array.isArray(replicateMeans))
		return { ok: false, reason: 'invalid-inputs', message: 'Replicate means array is required.' };
	const rCount = replicateMeans.length;
	if (rCount < 2)
		return {
			ok: false,
			reason: 'insufficient-samples',
			message: `Replicate-level covariance requires at least 2 independent replicates (got ${rCount}).`,
		};
	const first = replicateMeans[0];
	if (!Array.isArray(first) || first.length === 0)
		return { ok: false, reason: 'invalid-inputs', message: 'Replicate means must be nonempty.' };
	const d = first.length;
	const grandMean = new Array<number>(d).fill(0);
	for (let r = 0; r < rCount; r++) {
		const vec = replicateMeans[r];
		if (!Array.isArray(vec) || vec.length !== d || !vec.every(isFiniteNumber))
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: `Replicate mean at index ${r} must contain ${d} finite numbers.`,
			};
		for (let i = 0; i < d; i++) grandMean[i] = grandMean[i]! + vec[i]! / rCount;
	}
	if (!grandMean.every(isFiniteNumber))
		return { ok: false, reason: 'invalid-inputs', message: 'Grand mean overflowed finite range.' };
	const denom = rCount * (rCount - 1);
	const covUpper = new Array<number>(upperTriangleLength(d)).fill(0);
	for (let r = 0; r < rCount; r++) {
		const vec = replicateMeans[r]!;
		let slot = 0;
		for (let i = 0; i < d; i++) {
			const di = vec[i]! - grandMean[i]!;
			for (let j = i; j < d; j++) {
				const dj = vec[j]! - grandMean[j]!;
				const next = covUpper[slot]! + (di * dj) / denom;
				if (!Number.isFinite(next))
					return {
						ok: false,
						reason: 'invalid-inputs',
						message: 'Replicate covariance overflowed finite range.',
					};
				covUpper[slot++] = next;
			}
		}
	}
	return freezeContract({
		ok: true,
		count: rCount,
		upperTriangle: covUpper,
		fullMatrix: expandUpperTriangleToFullMatrix(covUpper, d),
	});
}
