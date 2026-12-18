/**
 * G4 Stage 4c · pure integration seams for wet-film admission, field-matched
 * angular policy, spectral-first display projection and covariance transforms.
 *
 * The Stage 4a/4b modules remain the owners of the exact kernels, quadrature
 * and covariance math. This module adds only the Stage 4c admission and
 * projection glue and never clamps signed linear spectral channels.
 */
import type { Rgb } from '../diffuse/types';
import type { SurfaceShading, WetFilmShading } from '../optics/types';
import { freezeContract } from './contract';
import { responseFamilyCompatibilityIssues, supportsWetFilmDescriptor } from './response-eval';
import { C2_WET_FILM_MODEL_VALUES, type ResponseDescriptor } from './response-types';
import { transformCovarianceUpper } from './sampling-inference';
import {
	projectDisplayNonNegative,
	type NonNegativeDisplayProjection,
} from './spectral-projection';

/** Build the exact C2 wet-film shading metadata (full coverage only). */
export function createWetFilmShading(args: {
	readonly porous: boolean;
	readonly coverage?: number;
}): WetFilmShading {
	return {
		coverage: args.coverage ?? 1,
		porous: args.porous,
		...C2_WET_FILM_MODEL_VALUES,
	};
}

/**
 * Attach optional C2 wet-film metadata to a shading without mutating the dry
 * input. Every property of the dry shading is kept as is; only `wetFilm` is
 * added, so dry materials stay bit-identical.
 */
export function withWetFilm(
	shading: SurfaceShading,
	args: { readonly porous: boolean; readonly coverage?: number },
): SurfaceShading {
	return { ...shading, wetFilm: createWetFilmShading(args) };
}

export type WetFilmDescriptorAdmission = {
	readonly admitted: boolean;
	readonly dryDescriptor: boolean;
	readonly state: 'dry' | 'porous' | 'nonporous';
	readonly reason: string | null;
	readonly reasons: readonly string[];
};

/**
 * Fail-closed wet-film descriptor admission. A dry descriptor never claims
 * wet representability; invalid wetness/porosity/coverage or dry layers under
 * wet film are rejected with the Stage 4a compatibility issue codes.
 */
export function admitWetFilmDescriptor(descriptor: ResponseDescriptor): WetFilmDescriptorAdmission {
	const wet = descriptor.shading.wetFilm;
	if (wet === undefined) {
		return {
			admitted: false,
			dryDescriptor: true,
			state: 'dry',
			reason: 'dry-descriptor-not-wet',
			reasons: ['dry-descriptor-not-wet'],
		};
	}
	const state = wet.porous === true ? 'porous' : 'nonporous';
	const issues = responseFamilyCompatibilityIssues(descriptor.family, descriptor.shading);
	const reasons = issues.map((entry) => entry.code);
	if (!supportsWetFilmDescriptor(descriptor) && reasons.length === 0)
		reasons.push('partial-wet-coverage-requires-bridge');
	if (reasons.length > 0 || !supportsWetFilmDescriptor(descriptor)) {
		return {
			admitted: false,
			dryDescriptor: false,
			state,
			reason: reasons[0] ?? 'wet-film-not-representable',
			reasons: [...new Set(reasons)],
		};
	}
	return {
		admitted: true,
		dryDescriptor: false,
		state,
		reason: null,
		reasons: [],
	};
}

export type SpectralFirstDisplayOutput = {
	readonly linearChannels: Rgb;
	readonly projection: NonNegativeDisplayProjection;
	readonly displayRgb: Rgb | null;
	readonly labels: readonly string[];
};

/**
 * The single E2 display projection for owner-visible output of signed linear
 * spectral-first channels. The linear triple is passed through untouched.
 */
export function spectralFirstDisplayOutput(linearCombined: Rgb): SpectralFirstDisplayOutput {
	const linearChannels: Rgb = [linearCombined[0], linearCombined[1], linearCombined[2]];
	const projection = projectDisplayNonNegative({ dual: linearChannels }, 'rec709-display');
	const signed = linearChannels.some((value) => value < 0);
	const labels = ['linear-spectral-first', 'display-projection-e2'];
	if (signed) labels.push('signed-negative-lobe-preserved');
	if (projection.status !== 'feasible') labels.push('display-projection-withheld');
	return freezeContract<SpectralFirstDisplayOutput>({
		linearChannels,
		projection,
		displayRgb:
			projection.status === 'feasible'
				? [projection.projectedRgb[0], projection.projectedRgb[1], projection.projectedRgb[2]]
				: null,
		labels,
	});
}

export type GainTransformCovarianceReport =
	| {
			readonly ok: true;
			readonly upperTriangle: readonly number[];
			readonly fullMatrix: readonly (readonly number[])[];
			readonly maxParityError: number;
			readonly parityWithinTolerance: boolean;
	  }
	| {
			readonly ok: false;
			readonly issues: readonly { readonly path: string; readonly code: string }[];
	  };

/**
 * Exact `G Σ Gᵀ` transform via Stage 5a `transformCovarianceUpper`, checked
 * against an independent dense matrix product (parity tolerance 1e-12).
 */
export function transformCovarianceWithParity(
	upper: readonly number[],
	dimension: number,
	transform: readonly (readonly number[])[],
): GainTransformCovarianceReport {
	const transformed = transformCovarianceUpper(upper, dimension, transform);
	if (!transformed.ok) {
		return {
			ok: false,
			issues: transformed.issues.map((entry) => ({ path: entry.path, code: entry.code })),
		};
	}
	const covariance: number[][] = Array.from({ length: dimension }, () =>
		new Array<number>(dimension).fill(0),
	);
	let cursor = 0;
	for (let i = 0; i < dimension; i += 1) {
		for (let j = i; j < dimension; j += 1) {
			const value = upper[cursor++]!;
			covariance[i]![j] = value;
			covariance[j]![i] = value;
		}
	}
	const dense: number[][] = Array.from({ length: dimension }, () =>
		new Array<number>(dimension).fill(0),
	);
	for (let i = 0; i < dimension; i += 1) {
		for (let j = 0; j < dimension; j += 1) {
			let sum = 0;
			for (let a = 0; a < dimension; a += 1) {
				for (let b = 0; b < dimension; b += 1) {
					sum += transform[i]![a]! * covariance[a]![b]! * transform[j]![b]!;
				}
			}
			dense[i]![j] = sum;
		}
	}
	let maxParityError = 0;
	for (let i = 0; i < dimension; i += 1) {
		for (let j = 0; j < dimension; j += 1) {
			maxParityError = Math.max(
				maxParityError,
				Math.abs(transformed.value.fullMatrix[i]![j]! - dense[i]![j]!),
			);
		}
	}
	return {
		ok: true,
		upperTriangle: transformed.value.upperTriangle,
		fullMatrix: transformed.value.fullMatrix,
		maxParityError,
		parityWithinTolerance: maxParityError <= 1e-12,
	};
}

/** `g Σ gᵀ` for one linear gain/contrast row and a full covariance matrix. */
export function quadraticCovariance(
	fullMatrix: readonly (readonly number[])[],
	gainRow: readonly number[],
): number {
	const n = fullMatrix.length;
	let sum = 0;
	for (let a = 0; a < n; a += 1) {
		for (let b = 0; b < n; b += 1) sum += gainRow[a]! * fullMatrix[a]![b]! * gainRow[b]!;
	}
	return sum;
}

/** Naive diagonal variance `Σ g_i² Σ_ii` (ignores off-diagonal covariance). */
export function diagonalVariance(
	fullMatrix: readonly (readonly number[])[],
	gainRow: readonly number[],
): number {
	let sum = 0;
	for (let index = 0; index < fullMatrix.length; index += 1) {
		sum += gainRow[index]! * gainRow[index]! * fullMatrix[index]![index]!;
	}
	return sum;
}
