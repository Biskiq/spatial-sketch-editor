/**
 * G4 · Stage 4a bounded angular representations for directional receivers.
 *
 * Two representations are compared against the exact-event reference:
 * - positive directional bins over equal solid-angle polar bins and uniform
 *   azimuth bins, storing per-term, per-bin spectral/dual moments;
 * - a joint low-rank Nyström basis whose seed functions depend on incident
 *   direction and wavelength, preserving directional-spectral correlation.
 *
 * Both store moments per term and output channel. Error is bounded by the
 * integral of the kernel approximation error against positive flux, using
 * absolute dual weights for signed spectral channels.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, projection } from '../transport/spectrum';
import { evaluateSurfaceSplit, lobes } from '../transport/surface';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPositiveInteger,
	issue,
	type ValidationIssue,
} from './contract';
import {
	resolveDiffuseKernel,
	responseDescriptorKey,
	validateResponseDirection,
	validateResponseEvents,
	type DiffuseKernel,
	type DiffuseKernelTermId,
	type Dir,
	type ResponseIncidentEvent,
	type ResponseResult,
	type Rgb,
} from './response-eval';
import type { ResponseDescriptor } from './response-types';

export type DirectionalBinSpec = {
	readonly azimuthBins: number;
	readonly polarBins: number;
};

export type DirectionalBinRepresentation = {
	readonly kind: 'directional-bins';
	readonly descriptorKey: string;
	readonly azimuthBins: number;
	readonly polarBins: number;
	readonly termIds: readonly DiffuseKernelTermId[];
	/** moments[termIndex][binIndex][channel] */
	readonly moments: readonly (readonly (readonly number[])[])[];
	readonly incidentPower: number;
};

export type LowRankRepresentation = {
	readonly kind: 'low-rank-joint';
	readonly descriptorKey: string;
	readonly rank: number;
	readonly termIds: readonly DiffuseKernelTermId[];
	readonly seeds: readonly Dir[];
	/** inverse[termIndex][row][column] */
	readonly inverse: readonly (readonly (readonly number[])[])[];
	/** moments[termIndex][seedIndex][channel] */
	readonly moments: readonly (readonly (readonly number[])[])[];
	readonly incidentPower: number;
};

export type BoundedResponseRepresentation = DirectionalBinRepresentation | LowRankRepresentation;

export type RepresentationBytes = {
	readonly payloadBytes: number;
	readonly metadataBytes: number;
	readonly totalBytes: number;
};

export type HeldOutViewError = {
	readonly view: Dir;
	readonly exact: Rgb;
	readonly approximate: Rgb;
	readonly absoluteError: Rgb;
	readonly relativeL2: number;
	readonly absoluteErrorBound: number;
	readonly l1ErrorBound: number;
	readonly boundHolds: boolean;
};

export type CompressionMetrics = {
	readonly normalizedRms: number;
	readonly p95Relative: number;
	readonly sentinelRelative: number;
	readonly maxAbsoluteError: number;
	readonly maxRelativeError: number;
	readonly maxAbsoluteErrorBound: number;
	readonly maxNormalizedErrorBound: number;
	readonly boundHolds: boolean;
	readonly minResponse: number;
	readonly views: readonly HeldOutViewError[];
};

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Relative eigenvalue cutoff for the truncated symmetric seed pseudo-inverse. */
export const LOW_RANK_MODE_TOLERANCE = 1e-3;

export function directionToBin(
	direction: Dir,
	spec: DirectionalBinSpec,
): { readonly azimuthIndex: number; readonly polarIndex: number; readonly binIndex: number } {
	const mu = Math.min(1, Math.max(0, direction[2]));
	const polarIndex = Math.min(spec.polarBins - 1, Math.floor(mu * spec.polarBins));
	let phi = Math.atan2(direction[1], direction[0]);
	if (phi < 0) phi += 2 * Math.PI;
	const azimuthIndex = Math.min(
		spec.azimuthBins - 1,
		Math.floor((phi / (2 * Math.PI)) * spec.azimuthBins),
	);
	return {
		azimuthIndex,
		polarIndex,
		binIndex: polarIndex * spec.azimuthBins + azimuthIndex,
	};
}

export function binCenterDirection(spec: DirectionalBinSpec, binIndex: number): Dir {
	const azimuthIndex = binIndex % spec.azimuthBins;
	const polarIndex = Math.floor(binIndex / spec.azimuthBins);
	const mu = (polarIndex + 0.5) / spec.polarBins;
	const phi = ((azimuthIndex + 0.5) / spec.azimuthBins) * 2 * Math.PI;
	const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), mu];
}

function validateBinSpec(spec: DirectionalBinSpec, path: string): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPositiveInteger(spec.azimuthBins))
		issues.push(
			issue(
				`${path}.azimuthBins`,
				'invalid-azimuth-bins',
				'Azimuth bins must be a positive integer.',
			),
		);
	if (!isPositiveInteger(spec.polarBins))
		issues.push(
			issue(`${path}.polarBins`, 'invalid-polar-bins', 'Polar bins must be a positive integer.'),
		);
	return issues;
}

function assertEvents(
	descriptor: ResponseDescriptor,
	events: unknown,
): readonly ResponseIncidentEvent[] {
	const issues = validateResponseEvents(descriptor, events);
	if (issues.length) throw new G4ContractError('ResponseIncidentEvents', issues);
	return events as readonly ResponseIncidentEvent[];
}

export function createDirectionalBinRepresentation(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	spec: DirectionalBinSpec,
): DirectionalBinRepresentation {
	const issues = validateBinSpec(spec, '$.spec');
	if (descriptor.angularBasis.kind !== 'directional-bins') {
		issues.push(
			issue(
				'$.descriptor.angularBasis',
				'descriptor-no-bounded-basis',
				'Descriptor must declare a directional-bin angular basis.',
			),
		);
	} else if (
		descriptor.angularBasis.azimuthBins !== spec.azimuthBins ||
		descriptor.angularBasis.polarBins !== spec.polarBins
	) {
		issues.push(
			issue(
				'$.spec',
				'representation-basis-mismatch',
				'Bin counts must match the descriptor angular basis.',
			),
		);
	}
	if (issues.length) throw new G4ContractError('DirectionalBinRepresentation', issues);
	const validEvents = assertEvents(descriptor, events);
	const kernel = resolveDiffuseKernel(descriptor);
	const binCount = spec.azimuthBins * spec.polarBins;
	const moments = kernel.terms.map(() => Array.from({ length: binCount }, () => [0, 0, 0]));
	let incidentPower = 0;
	for (const event of validEvents) {
		incidentPower += event.power;
		const { binIndex } = directionToBin(event.direction, spec);
		for (let t = 0; t < kernel.terms.length; t++) {
			const term = kernel.terms[t]!;
			const bin = moments[t]![binIndex]!;
			if (event.kind === 'rgb') {
				for (let c = 0; c < 3; c++) {
					bin[c]! += term.rgbFactor[c]! * event.linearRgb[c]!;
				}
			} else {
				const dual = projection(event.wavelengthNm);
				const factor = term.spectralFactor(event.wavelengthNm);
				for (let c = 0; c < 3; c++) {
					bin[c]! += factor * dual[c]! * event.measure;
				}
			}
		}
	}
	return freezeContract<DirectionalBinRepresentation>({
		kind: 'directional-bins',
		descriptorKey: responseDescriptorKey(descriptor),
		azimuthBins: spec.azimuthBins,
		polarBins: spec.polarBins,
		termIds: kernel.terms.map((term) => term.id),
		moments,
		incidentPower,
	});
}

/** Deterministic Fibonacci hemisphere seeds, uniform in projected solid angle. */
export function hemisphereSeeds(rank: number): readonly Dir[] {
	const seeds: Dir[] = [];
	for (let index = 0; index < rank; index++) {
		const mu = (index + 0.5) / rank;
		const phi = index * GOLDEN_ANGLE;
		const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
		seeds.push([sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), mu]);
	}
	return seeds;
}

function symmetricPseudoInverse(matrix: readonly (readonly number[])[]): number[][] {
	const n = matrix.length;
	const a = matrix.map((row) => row.slice());
	const v: number[][] = Array.from({ length: n }, (_, i) =>
		Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
	);
	for (let sweep = 0; sweep < 64; sweep++) {
		let off = 0;
		for (let p = 0; p < n; p++) {
			for (let q = p + 1; q < n; q++) off += a[p]![q]! * a[p]![q]!;
		}
		if (off <= 1e-26) break;
		for (let p = 0; p < n - 1; p++) {
			for (let q = p + 1; q < n; q++) {
				const apq = a[p]![q]!;
				if (Math.abs(apq) <= 1e-18) continue;
				const tau = (a[q]![q]! - a[p]![p]!) / (2 * apq);
				const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.sqrt(tau * tau + 1));
				const c = 1 / Math.sqrt(t * t + 1);
				const s = t * c;
				for (let k = 0; k < n; k++) {
					const akp = a[k]![p]!;
					const akq = a[k]![q]!;
					a[k]![p] = c * akp - s * akq;
					a[k]![q] = s * akp + c * akq;
				}
				for (let k = 0; k < n; k++) {
					const apk = a[p]![k]!;
					const aqk = a[q]![k]!;
					a[p]![k] = c * apk - s * aqk;
					a[q]![k] = s * apk + c * aqk;
				}
				for (let k = 0; k < n; k++) {
					const vkp = v[k]![p]!;
					const vkq = v[k]![q]!;
					v[k]![p] = c * vkp - s * vkq;
					v[k]![q] = s * vkp + c * vkq;
				}
			}
		}
	}
	const eigenvalues = a.map((row, index) => row[index]!);
	const maxAbs = Math.max(0, ...eigenvalues.map((value) => Math.abs(value)));
	const tolerance = Math.max(1e-12, maxAbs * LOW_RANK_MODE_TOLERANCE);
	const inverse = Array.from({ length: n }, () => new Array<number>(n).fill(0));
	for (let k = 0; k < n; k++) {
		const lambda = eigenvalues[k]!;
		if (Math.abs(lambda) <= tolerance) continue;
		const invLambda = 1 / lambda;
		for (let i = 0; i < n; i++) {
			for (let j = 0; j < n; j++) {
				inverse[i]![j]! += v[i]![k]! * v[j]![k]! * invLambda;
			}
		}
	}
	return inverse;
}

export function createLowRankRepresentation(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	options: { readonly rank: number; readonly seeds?: readonly Dir[] },
): LowRankRepresentation {
	const issues: ValidationIssue[] = [];
	const rankValid = isPositiveInteger(options.rank);
	if (!rankValid) issues.push(issue('$.rank', 'invalid-rank', 'Rank must be a positive integer.'));
	const seeds = options.seeds ?? (rankValid ? hemisphereSeeds(options.rank) : []);
	if (rankValid && seeds.length !== options.rank)
		issues.push(issue('$.seeds', 'seed-count-mismatch', 'Seed count must equal rank.'));
	for (let index = 0; index < seeds.length; index++) {
		issues.push(...validateResponseDirection(seeds[index], `$.seeds[${index}]`));
	}
	if (descriptor.angularBasis.kind !== 'low-rank-joint') {
		issues.push(
			issue(
				'$.descriptor.angularBasis',
				'descriptor-no-bounded-basis',
				'Descriptor must declare a joint low-rank angular basis.',
			),
		);
	} else if (descriptor.angularBasis.rank !== options.rank) {
		issues.push(
			issue(
				'$.rank',
				'representation-basis-mismatch',
				'Rank must match the descriptor angular basis.',
			),
		);
	}
	if (issues.length) throw new G4ContractError('LowRankRepresentation', issues);
	const validEvents = assertEvents(descriptor, events);
	const kernel = resolveDiffuseKernel(descriptor);
	const rank = options.rank;
	const inverse = kernel.terms.map((term) => {
		const seedMatrix = Array.from({ length: rank }, (_, s) =>
			Array.from({ length: rank }, (_, r) => {
				const a = term.angular(seeds[s]!, seeds[r]!);
				const b = term.angular(seeds[r]!, seeds[s]!);
				return 0.5 * (a + b);
			}),
		);
		return symmetricPseudoInverse(seedMatrix);
	});
	const moments = kernel.terms.map(() => Array.from({ length: rank }, () => [0, 0, 0]));
	let incidentPower = 0;
	for (const event of validEvents) {
		incidentPower += event.power;
		for (let t = 0; t < kernel.terms.length; t++) {
			const term = kernel.terms[t]!;
			for (let r = 0; r < rank; r++) {
				const slice = term.angular(event.direction, seeds[r]!);
				const moment = moments[t]![r]!;
				if (event.kind === 'rgb') {
					for (let c = 0; c < 3; c++) {
						moment[c]! += term.rgbFactor[c]! * event.linearRgb[c]! * slice;
					}
				} else {
					const dual = projection(event.wavelengthNm);
					const factor = term.spectralFactor(event.wavelengthNm);
					for (let c = 0; c < 3; c++) {
						moment[c]! += factor * dual[c]! * event.measure * slice;
					}
				}
			}
		}
	}
	return freezeContract<LowRankRepresentation>({
		kind: 'low-rank-joint',
		descriptorKey: responseDescriptorKey(descriptor),
		rank,
		termIds: kernel.terms.map((term) => term.id),
		seeds,
		inverse,
		moments,
		incidentPower,
	});
}

function validateMomentsArray(
	value: unknown,
	termCount: number,
	outer: number,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(value) || value.length !== termCount) {
		issues.push(issue(path, 'invalid-moments', 'Moments must have one entry per term.'));
		return;
	}
	for (let t = 0; t < termCount; t++) {
		const termMoments = value[t];
		if (!Array.isArray(termMoments) || termMoments.length !== outer) {
			issues.push(
				issue(`${path}[${t}]`, 'invalid-moments', 'Term moments have the wrong outer length.'),
			);
			continue;
		}
		for (let i = 0; i < outer; i++) {
			const entry = termMoments[i];
			if (
				!Array.isArray(entry) ||
				entry.length !== 3 ||
				!entry.every((component) => isFiniteNumber(component))
			) {
				issues.push(
					issue(
						`${path}[${t}][${i}]`,
						'invalid-moments',
						'Moment entries must be three finite numbers.',
					),
				);
			}
		}
	}
}

function assertRepresentationMatches(
	descriptor: ResponseDescriptor,
	representation: BoundedResponseRepresentation,
): DiffuseKernel {
	const kernel = resolveDiffuseKernel(descriptor);
	const issues: ValidationIssue[] = [];
	if (representation.descriptorKey !== responseDescriptorKey(descriptor)) {
		issues.push(
			issue(
				'$.descriptorKey',
				'representation-descriptor-mismatch',
				'Representation belongs to a different material, frame, spectral model or query.',
			),
		);
	}
	const basis = descriptor.angularBasis;
	if (basis.kind === 'directional-bins') {
		if (representation.kind !== 'directional-bins') {
			issues.push(
				issue(
					'$.kind',
					'representation-basis-mismatch',
					'Representation kind must match the descriptor directional-bin basis.',
				),
			);
		} else if (
			representation.azimuthBins !== basis.azimuthBins ||
			representation.polarBins !== basis.polarBins
		) {
			issues.push(
				issue(
					'$.parameters',
					'representation-basis-mismatch',
					'Bin counts must match the descriptor angular basis.',
				),
			);
		}
	} else if (basis.kind === 'low-rank-joint') {
		if (representation.kind !== 'low-rank-joint') {
			issues.push(
				issue(
					'$.kind',
					'representation-basis-mismatch',
					'Representation kind must match the descriptor joint low-rank basis.',
				),
			);
		} else if (representation.rank !== basis.rank) {
			issues.push(
				issue(
					'$.parameters',
					'representation-basis-mismatch',
					'Rank must match the descriptor angular basis.',
				),
			);
		}
	} else {
		issues.push(
			issue(
				'$.kind',
				'descriptor-no-bounded-basis',
				'Descriptor does not declare a bounded angular basis.',
			),
		);
	}
	const expectedIds = kernel.terms.map((term) => term.id);
	if (
		representation.termIds.length !== expectedIds.length ||
		representation.termIds.some((id, index) => id !== expectedIds[index])
	) {
		issues.push(
			issue(
				'$.termIds',
				'representation-term-mismatch',
				'Representation terms do not match the descriptor.',
			),
		);
	}
	if (!isNonNegativeFinite(representation.incidentPower)) {
		issues.push(
			issue('$.incidentPower', 'invalid-power', 'Incident power must be finite and nonnegative.'),
		);
	}
	if (representation.kind === 'directional-bins') {
		issues.push(...validateBinSpec(representation, '$'));
		if (
			isPositiveInteger(representation.azimuthBins) &&
			isPositiveInteger(representation.polarBins)
		) {
			validateMomentsArray(
				representation.moments,
				kernel.terms.length,
				representation.azimuthBins * representation.polarBins,
				'$.moments',
				issues,
			);
		}
	} else {
		if (!isPositiveInteger(representation.rank))
			issues.push(issue('$.rank', 'invalid-rank', 'Rank must be a positive integer.'));
		if (!Array.isArray(representation.seeds) || representation.seeds.length !== representation.rank)
			issues.push(issue('$.seeds', 'seed-count-mismatch', 'Seed count must equal rank.'));
		else {
			for (let index = 0; index < representation.seeds.length; index++) {
				issues.push(...validateResponseDirection(representation.seeds[index], `$.seeds[${index}]`));
			}
		}
		if (
			!Array.isArray(representation.inverse) ||
			representation.inverse.length !== kernel.terms.length
		) {
			issues.push(issue('$.inverse', 'invalid-inverse', 'Inverse must have one entry per term.'));
		} else {
			for (let t = 0; t < kernel.terms.length; t++) {
				const matrix = representation.inverse[t];
				if (!Array.isArray(matrix) || matrix.length !== representation.rank) {
					issues.push(
						issue(`$.inverse[${t}]`, 'invalid-inverse', 'Inverse matrix has the wrong size.'),
					);
					continue;
				}
				for (let r = 0; r < representation.rank; r++) {
					const row = matrix[r];
					if (
						!Array.isArray(row) ||
						row.length !== representation.rank ||
						!row.every((entry) => isFiniteNumber(entry))
					) {
						issues.push(
							issue(`$.inverse[${t}][${r}]`, 'invalid-inverse', 'Inverse entries must be finite.'),
						);
					}
				}
			}
		}
		if (isPositiveInteger(representation.rank)) {
			validateMomentsArray(
				representation.moments,
				kernel.terms.length,
				representation.rank,
				'$.moments',
				issues,
			);
		}
	}
	if (issues.length) throw new G4ContractError('BoundedResponseRepresentation', issues);
	return kernel;
}

function lowRankViewWeights(
	term: DiffuseKernel['terms'][number],
	representation: LowRankRepresentation,
	termIndex: number,
	wo: Dir,
): number[] {
	const { seeds, inverse, rank } = representation;
	const ko = seeds.map((seed) => term.angular(seed, wo));
	return Array.from({ length: rank }, (_, r) => {
		let sum = 0;
		for (let s = 0; s < rank; s++) sum += inverse[termIndex]![r]![s]! * ko[s]!;
		return sum;
	});
}

function approximateTermAngular(
	term: DiffuseKernel['terms'][number],
	representation: BoundedResponseRepresentation,
	termIndex: number,
	wi: Dir,
	wo: Dir,
): number {
	if (representation.kind === 'directional-bins') {
		const { binIndex } = directionToBin(wi, representation);
		const center = binCenterDirection(representation, binIndex);
		return term.angular(center, wo);
	}
	const v = lowRankViewWeights(term, representation, termIndex, wo);
	let approx = 0;
	for (let r = 0; r < representation.rank; r++) {
		approx += term.angular(wi, representation.seeds[r]!) * v[r]!;
	}
	return approx;
}

function approximateAngularTerms(
	kernel: DiffuseKernel,
	representation: BoundedResponseRepresentation,
	wi: Dir,
	wo: Dir,
): number[] {
	return kernel.terms.map((term, termIndex) =>
		approximateTermAngular(term, representation, termIndex, wi, wo),
	);
}

function evaluateBoundedWithKernel(
	kernel: DiffuseKernel,
	representation: BoundedResponseRepresentation,
	wo: Dir,
): ResponseResult {
	const rgb: [number, number, number] = [0, 0, 0];
	if (representation.kind === 'directional-bins') {
		const binCount = representation.azimuthBins * representation.polarBins;
		for (let binIndex = 0; binIndex < binCount; binIndex++) {
			const center = binCenterDirection(representation, binIndex);
			for (let t = 0; t < kernel.terms.length; t++) {
				const angular = kernel.terms[t]!.angular(center, wo);
				const moment = representation.moments[t]![binIndex]!;
				rgb[0] += angular * moment[0]!;
				rgb[1] += angular * moment[1]!;
				rgb[2] += angular * moment[2]!;
			}
		}
	} else {
		for (let t = 0; t < kernel.terms.length; t++) {
			const v = lowRankViewWeights(kernel.terms[t]!, representation, t, wo);
			for (let r = 0; r < representation.rank; r++) {
				const moment = representation.moments[t]![r]!;
				rgb[0] += v[r]! * moment[0]!;
				rgb[1] += v[r]! * moment[1]!;
				rgb[2] += v[r]! * moment[2]!;
			}
		}
	}
	return { rgb: [rgb[0], rgb[1], rgb[2]], incidentPower: representation.incidentPower };
}

export function evaluateBoundedRepresentation(
	descriptor: ResponseDescriptor,
	representation: BoundedResponseRepresentation,
	wo: Dir,
): ResponseResult {
	const directionIssues = validateResponseDirection(wo, '$.wo');
	if (directionIssues.length) throw new G4ContractError('ResponseIncidentEvents', directionIssues);
	const kernel = assertRepresentationMatches(descriptor, representation);
	return evaluateBoundedWithKernel(kernel, representation, wo);
}

export function evaluateApproximateKernelRgb(
	descriptor: ResponseDescriptor,
	representation: BoundedResponseRepresentation,
	wi: Dir,
	wo: Dir,
): Rgb {
	const issues = [
		...validateResponseDirection(wi, '$.wi'),
		...validateResponseDirection(wo, '$.wo'),
	];
	if (issues.length) throw new G4ContractError('ResponseIncidentEvents', issues);
	const kernel = assertRepresentationMatches(descriptor, representation);
	const angular = approximateAngularTerms(kernel, representation, wi, wo);
	const out: [number, number, number] = [0, 0, 0];
	for (let t = 0; t < kernel.terms.length; t++) {
		const factor = kernel.terms[t]!.rgbFactor;
		out[0] += factor[0] * angular[t]!;
		out[1] += factor[1] * angular[t]!;
		out[2] += factor[2] * angular[t]!;
	}
	return [out[0], out[1], out[2]];
}

export function evaluateApproximateKernelSpectral(
	descriptor: ResponseDescriptor,
	representation: BoundedResponseRepresentation,
	wi: Dir,
	wo: Dir,
	lambdaNm: number,
): Rgb {
	const issues = [
		...validateResponseDirection(wi, '$.wi'),
		...validateResponseDirection(wo, '$.wo'),
	];
	if (!isFiniteNumber(lambdaNm) || lambdaNm < LAMBDA_MIN_NM || lambdaNm > LAMBDA_MAX_NM) {
		issues.push(
			issue(
				'$.lambdaNm',
				'wavelength-out-of-range',
				'Wavelength must lie in the pinned 380–780 nm domain.',
			),
		);
	}
	if (issues.length) throw new G4ContractError('ResponseIncidentEvents', issues);
	const kernel = assertRepresentationMatches(descriptor, representation);
	const angular = approximateAngularTerms(kernel, representation, wi, wo);
	const dual = projection(lambdaNm);
	const out: [number, number, number] = [0, 0, 0];
	for (let t = 0; t < kernel.terms.length; t++) {
		const factor = kernel.terms[t]!.spectralFactor(lambdaNm);
		for (let c = 0; c < 3; c++) out[c]! += factor * dual[c]! * angular[t]!;
	}
	return [out[0], out[1], out[2]];
}

export function estimateRepresentationBytes(
	representation: BoundedResponseRepresentation,
): RepresentationBytes {
	const termCount = representation.termIds.length;
	if (representation.kind === 'directional-bins') {
		const binCount = representation.azimuthBins * representation.polarBins;
		const payloadBytes = (termCount * binCount * 3 + 1) * 8;
		const metadataBytes = 64 + termCount * 8;
		return { payloadBytes, metadataBytes, totalBytes: payloadBytes + metadataBytes };
	}
	const payloadBytes = (termCount * representation.rank * 3 + 1) * 8;
	const metadataBytes =
		64 +
		termCount * 8 +
		representation.rank * 3 * 8 +
		termCount * representation.rank * representation.rank * 8;
	return { payloadBytes, metadataBytes, totalBytes: payloadBytes + metadataBytes };
}

export function representationKernelCallsPerQuery(
	representation: BoundedResponseRepresentation,
): number {
	const termCount = representation.termIds.length;
	if (representation.kind === 'directional-bins') {
		return termCount * representation.azimuthBins * representation.polarBins;
	}
	return termCount * representation.rank;
}

function norm3(value: Rgb): number {
	return Math.hypot(value[0], value[1], value[2]);
}

function percentile(values: readonly number[], fraction: number): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const position = fraction * (sorted.length - 1);
	const lower = Math.floor(position);
	const upper = Math.ceil(position);
	const weight = position - lower;
	return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

/**
 * Compare a bounded representation with the exact-event reference on held-out
 * views. The error bound integrates the per-event kernel error against positive
 * flux, using absolute dual weights for signed spectral channels.
 */
export function computeCompressionMetrics(
	descriptor: ResponseDescriptor,
	representation: BoundedResponseRepresentation,
	events: readonly ResponseIncidentEvent[],
	views: readonly Dir[],
	options: { readonly sentinelIndex?: number } = {},
): CompressionMetrics {
	const issues = validateResponseEvents(descriptor, events);
	for (let index = 0; index < views.length; index++) {
		issues.push(...validateResponseDirection(views[index], `$.views[${index}]`));
	}
	if (views.length === 0)
		issues.push(issue('$.views', 'empty-views', 'At least one held-out view is required.'));
	if (issues.length) throw new G4ContractError('CompressionMetrics', issues);
	const kernel = assertRepresentationMatches(descriptor, representation);
	const viewErrors: HeldOutViewError[] = [];
	let squaredErrorSum = 0;
	let squaredReferenceSum = 0;
	let maxAbsoluteError = 0;
	let maxRelativeError = 0;
	let maxAbsoluteErrorBound = 0;
	let maxNormalizedErrorBound = 0;
	let boundHolds = true;
	let minResponse = Number.POSITIVE_INFINITY;
	for (const view of views) {
		const lobe = descriptor.spectral.kind === 'rgb' ? lobes(descriptor.shading, view, false) : null;
		const exactRgb: [number, number, number] = [0, 0, 0];
		const boundChannels: [number, number, number] = [0, 0, 0];
		for (const event of events) {
			const approxAngular = approximateAngularTerms(kernel, representation, event.direction, view);
			if (event.kind === 'rgb') {
				const { diffuse } = evaluateSurfaceSplit(lobe!, view, event.direction);
				exactRgb[0] += diffuse[0] * event.linearRgb[0];
				exactRgb[1] += diffuse[1] * event.linearRgb[1];
				exactRgb[2] += diffuse[2] * event.linearRgb[2];
				for (let c = 0; c < 3; c++) {
					let approxKernel = 0;
					for (let t = 0; t < kernel.terms.length; t++) {
						approxKernel += kernel.terms[t]!.rgbFactor[c]! * approxAngular[t]!;
					}
					boundChannels[c]! += event.linearRgb[c]! * Math.abs(diffuse[c]! - approxKernel);
				}
			} else {
				const scalar = kernel.exactSpectralScalar(event.direction, view, event.wavelengthNm);
				const dual = projection(event.wavelengthNm);
				exactRgb[0] += scalar * dual[0] * event.measure;
				exactRgb[1] += scalar * dual[1] * event.measure;
				exactRgb[2] += scalar * dual[2] * event.measure;
				let approxScalar = 0;
				for (let t = 0; t < kernel.terms.length; t++) {
					approxScalar += kernel.terms[t]!.spectralFactor(event.wavelengthNm) * approxAngular[t]!;
				}
				for (let c = 0; c < 3; c++) {
					boundChannels[c]! += event.measure * Math.abs(dual[c]!) * Math.abs(scalar - approxScalar);
				}
			}
		}
		const approximate = evaluateBoundedWithKernel(kernel, representation, view);
		const error: [number, number, number] = [
			approximate.rgb[0] - exactRgb[0],
			approximate.rgb[1] - exactRgb[1],
			approximate.rgb[2] - exactRgb[2],
		];
		const errorNorm = norm3(error);
		const referenceNorm = norm3([exactRgb[0], exactRgb[1], exactRgb[2]]);
		const relativeL2 = errorNorm / Math.max(referenceNorm, 1e-12);
		const absoluteErrorBound = Math.max(...boundChannels);
		const l1ErrorBound = boundChannels[0]! + boundChannels[1]! + boundChannels[2]!;
		const viewMaxAbsoluteError = Math.max(...error.map((value) => Math.abs(value)));
		const viewBoundHolds = error.every((e, c) => Math.abs(e) <= boundChannels[c]! + 1e-12);
		boundHolds = boundHolds && viewBoundHolds;
		maxAbsoluteError = Math.max(maxAbsoluteError, viewMaxAbsoluteError);
		maxRelativeError = Math.max(maxRelativeError, relativeL2);
		maxAbsoluteErrorBound = Math.max(maxAbsoluteErrorBound, absoluteErrorBound);
		maxNormalizedErrorBound = Math.max(
			maxNormalizedErrorBound,
			absoluteErrorBound / Math.max(referenceNorm, 1e-12),
		);
		squaredErrorSum += errorNorm * errorNorm;
		squaredReferenceSum += referenceNorm * referenceNorm;
		minResponse = Math.min(minResponse, approximate.rgb[0], approximate.rgb[1], approximate.rgb[2]);
		viewErrors.push({
			view,
			exact: [exactRgb[0], exactRgb[1], exactRgb[2]],
			approximate: approximate.rgb,
			absoluteError: [Math.abs(error[0]), Math.abs(error[1]), Math.abs(error[2])],
			relativeL2,
			absoluteErrorBound,
			l1ErrorBound,
			boundHolds: viewBoundHolds,
		});
	}
	const sentinelIndex = Math.min(views.length - 1, Math.max(0, options.sentinelIndex ?? 0));
	const normalizedRms =
		squaredReferenceSum > 0
			? Math.sqrt(squaredErrorSum / views.length) / Math.sqrt(squaredReferenceSum / views.length)
			: Math.sqrt(squaredErrorSum / views.length) > 0
				? Number.POSITIVE_INFINITY
				: 0;
	return {
		normalizedRms,
		p95Relative: percentile(
			viewErrors.map((entry) => entry.relativeL2),
			0.95,
		),
		sentinelRelative: viewErrors[sentinelIndex]!.relativeL2,
		maxAbsoluteError,
		maxRelativeError,
		maxAbsoluteErrorBound,
		maxNormalizedErrorBound,
		boundHolds,
		minResponse,
		views: viewErrors,
	};
}

/**
 * Stage 4c field-family-aware representation policy. RGB fields are smooth
 * enough for the joint low-rank-24 Charlie basis; narrowband/spectral-line
 * fields are represented by the 40x20 directional bins where Stage 4a proved
 * low-rank-24 fails the RMS/max gates. Validation is fail-closed.
 */
export type FieldFamily = 'rgb' | 'spectral-line' | 'coupled-spectral';

export type FieldRepresentationPolicy = {
	readonly fieldFamily: FieldFamily;
	readonly kind: 'low-rank-joint' | 'directional-bins';
	readonly rank?: number;
	readonly spec?: DirectionalBinSpec;
	readonly reason: string;
};

export function fieldFamilyOf(descriptor: ResponseDescriptor): FieldFamily {
	if (descriptor.spectral.kind === 'rgb') return 'rgb';
	if (descriptor.spectral.kind === 'monochromatic') return 'spectral-line';
	return 'coupled-spectral';
}

export function representationPolicyFor(descriptor: ResponseDescriptor): FieldRepresentationPolicy {
	const fieldFamily = fieldFamilyOf(descriptor);
	if (
		descriptor.family === 'lambert-uncoupled' ||
		descriptor.family === 'coupled-dielectric-diffuse'
	) {
		return {
			fieldFamily,
			kind: 'low-rank-joint',
			rank: 1,
			reason: 'separable-exact-lowrank-1',
		};
	}
	if (fieldFamily === 'rgb') {
		return {
			fieldFamily,
			kind: 'low-rank-joint',
			rank: 24,
			reason: 'rgb-field-lowrank-24',
		};
	}
	return {
		fieldFamily,
		kind: 'directional-bins',
		spec: { azimuthBins: 40, polarBins: 20 },
		reason: 'spectral-field-bins-40x20',
	};
}

function policyIssues(
	descriptor: ResponseDescriptor,
	policy: FieldRepresentationPolicy,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const basis = descriptor.angularBasis;
	if (policy.kind === 'low-rank-joint') {
		if (basis.kind !== 'low-rank-joint') {
			issues.push(
				issue(
					'$.descriptor.angularBasis',
					'field-representation-mismatch',
					`${policy.reason}: descriptor angular basis must be low-rank-joint for the ${policy.fieldFamily} field family.`,
				),
			);
		} else if (basis.rank !== policy.rank) {
			issues.push(
				issue(
					'$.descriptor.angularBasis.rank',
					'field-representation-mismatch',
					`${policy.reason}: descriptor rank must be ${policy.rank}.`,
				),
			);
		}
	} else {
		if (basis.kind !== 'directional-bins') {
			issues.push(
				issue(
					'$.descriptor.angularBasis',
					'field-representation-mismatch',
					`${policy.reason}: descriptor angular basis must be directional-bins for spectral fields.`,
				),
			);
		} else if (
			basis.azimuthBins !== policy.spec!.azimuthBins ||
			basis.polarBins !== policy.spec!.polarBins
		) {
			issues.push(
				issue(
					'$.descriptor.angularBasis',
					'field-representation-mismatch',
					`${policy.reason}: descriptor bins must be ${policy.spec!.azimuthBins}x${policy.spec!.polarBins}.`,
				),
			);
		}
	}
	return issues;
}

export type FieldMatchedRepresentation = {
	readonly policy: FieldRepresentationPolicy;
	readonly representation: BoundedResponseRepresentation;
};

/**
 * Select and build the field-family-matched representation, rejecting a
 * descriptor whose declared basis belongs to the other field family.
 */
export function createFieldMatchedRepresentation(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	options: { readonly fieldFamily?: FieldFamily } = {},
): FieldMatchedRepresentation {
	const policy = representationPolicyFor(descriptor);
	const issues = policyIssues(descriptor, policy);
	if (options.fieldFamily !== undefined && options.fieldFamily !== policy.fieldFamily) {
		issues.push(
			issue(
				'$.fieldFamily',
				'field-family-mismatch',
				`Requested field family ${options.fieldFamily} does not match descriptor field family ${policy.fieldFamily}.`,
			),
		);
	}
	if (issues.length) throw new G4ContractError('FieldMatchedRepresentation', issues);
	const representation =
		policy.kind === 'low-rank-joint'
			? createLowRankRepresentation(descriptor, events, { rank: policy.rank! })
			: createDirectionalBinRepresentation(descriptor, events, policy.spec!);
	return freezeContract<FieldMatchedRepresentation>({ policy, representation });
}

export type FieldMatchedQualification = {
	readonly policy: FieldRepresentationPolicy;
	readonly metrics: CompressionMetrics;
	readonly maxRelativeErrorGate: number;
	readonly passed: boolean;
};

/**
 * Enforce the error bound fail-closed: the per-view error bound must hold and
 * the normalized/p95/sentinel/max relative errors must stay inside the
 * descriptor gate (default 0.1).
 */
export function validateFieldMatchedRepresentation(
	descriptor: ResponseDescriptor,
	representation: BoundedResponseRepresentation,
	events: readonly ResponseIncidentEvent[],
	views: readonly Dir[],
	options: { readonly sentinelIndex?: number } = {},
): FieldMatchedQualification {
	const policy = representationPolicyFor(descriptor);
	const issues = policyIssues(descriptor, policy);
	const kindMismatch =
		policy.kind === 'low-rank-joint'
			? representation.kind !== 'low-rank-joint' || representation.rank !== policy.rank
			: representation.kind !== 'directional-bins' ||
				representation.azimuthBins !== policy.spec!.azimuthBins ||
				representation.polarBins !== policy.spec!.polarBins;
	if (kindMismatch) {
		issues.push(
			issue(
				'$.representation',
				'field-representation-mismatch',
				`Representation kind does not match the ${policy.fieldFamily} field policy (${policy.reason}).`,
			),
		);
	}
	if (issues.length) throw new G4ContractError('FieldMatchedRepresentation', issues);
	const metrics = computeCompressionMetrics(descriptor, representation, events, views, options);
	const gate = descriptor.compression.maxRelativeError;
	const passed =
		metrics.boundHolds &&
		metrics.normalizedRms <= gate &&
		metrics.p95Relative <= gate &&
		metrics.sentinelRelative <= gate &&
		metrics.maxRelativeError <= gate;
	if (!passed) {
		throw new G4ContractError('FieldMatchedRepresentation', [
			issue(
				'$.metrics',
				'representation-error-bound-exceeded',
				`Field-matched representation exceeded its error bound (boundHolds=${metrics.boundHolds}, normalizedRms=${metrics.normalizedRms}, p95=${metrics.p95Relative}, sentinel=${metrics.sentinelRelative}, max=${metrics.maxRelativeError}, gate=${gate}).`,
			),
		]);
	}
	return freezeContract<FieldMatchedQualification>({
		policy,
		metrics,
		maxRelativeErrorGate: gate,
		passed,
	});
}
