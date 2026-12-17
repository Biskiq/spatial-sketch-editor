/**
 * G4 Stage 4b · spectral first-bounce material response (E6).
 *
 * Evaluates the actual spectral product `R(λ) · L_i(λ)` before projection to
 * RGB. Lambert consumes Stage 4a's `spectralBasisDual` and `spectralBasis`
 * moments; coupled dielectric and Charlie U terms use Stage 4a's exact
 * spectral evaluator at each event, then project once. The post-projection
 * control multiplies `RGB(R) ⊙ RGB(L_i)` channelwise and exposes the spectral
 * product error on metamer, narrowband and coloured-illumination pairs.
 */
import { projection } from '../transport/spectrum';
import {
	G4ContractError,
	encodeCanonicalTuple,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	issue,
	type ValidationIssue,
} from './contract';
import { readResponseDescriptor, type ResponseDescriptor } from './response';
import {
	evaluateExactResponse,
	evaluateRgbKernel,
	resolveDiffuseKernel,
	validateResponseEvents,
	type ResponseIncidentEvent,
	type Rgb,
} from './response-eval';
import type { SeparableResponseMoments } from './response-eval';

const PI = Math.PI;

type SpectralLambertMoments = Extract<
	SeparableResponseMoments,
	{ readonly family: 'lambert-uncoupled'; readonly spectralKind: 'spectral' }
>;

export type LambertSpectralFirstResult = {
	readonly kind: 'lambert-spectral-first-response';
	readonly albedo: Rgb;
	readonly incidentPower: number;
	readonly incidentDual: Rgb;
	readonly incidentBasis: Rgb;
	readonly incidentBasisDual: readonly [Rgb, Rgb, Rgb];
	readonly spectralFirstRgb: Rgb;
	readonly postProjectionRgb: Rgb;
	readonly signedDifference: Rgb;
	readonly maxAbsDifference: number;
	readonly relativeError: number;
	readonly signedDualPreserved: true;
};

function validateAlbedo(albedo: unknown, path = '$.albedo'): ValidationIssue[] {
	if (
		!Array.isArray(albedo) ||
		albedo.length !== 3 ||
		!albedo.every((value) => isNonNegativeFinite(value))
	) {
		return [issue(path, 'invalid-albedo', 'Reflectance must be three finite nonnegative numbers.')];
	}
	return [];
}

function validateLambertMoments(moments: unknown): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof moments !== 'object' || moments === null) {
		return [issue('$.moments', 'invalid-lambert-moments', 'Spectrometer moments are required.')];
	}
	const candidate = moments as Record<string, unknown>;
	if (candidate.kind !== 'separable-moments') {
		issues.push(
			issue('$.moments.kind', 'invalid-lambert-moments', 'Expected separable response moments.'),
		);
	}
	if (candidate.family !== 'lambert-uncoupled' || candidate.spectralKind !== 'spectral') {
		issues.push(
			issue(
				'$.moments.family',
				'lambert-moments-required',
				'Spectral Lambert first response requires spectral Lambert moments.',
			),
		);
	}
	if (!isNonNegativeFinite(candidate.incidentPower)) {
		issues.push(
			issue(
				'$.moments.incidentPower',
				'invalid-incident-power',
				'Incident power must be finite and nonnegative.',
			),
		);
	}
	const basis = candidate.spectralBasis;
	if (
		!Array.isArray(basis) ||
		basis.length !== 3 ||
		!basis.every((value) => isNonNegativeFinite(value))
	) {
		issues.push(
			issue(
				'$.moments.spectralBasis',
				'invalid-spectral-basis',
				'Spectral basis moments must be three nonnegative numbers.',
			),
		);
	}
	const basisDual = candidate.spectralBasisDual;
	if (
		!Array.isArray(basisDual) ||
		basisDual.length !== 3 ||
		!basisDual.every(
			(row) =>
				Array.isArray(row) && row.length === 3 && row.every((value) => isFiniteNumber(value)),
		)
	) {
		issues.push(
			issue(
				'$.moments.spectralBasisDual',
				'invalid-spectral-basis-dual',
				'Spectral basis dual moments must be a 3×3 finite matrix.',
			),
		);
	}
	return issues;
}

function maxAbsDiff(a: Rgb, b: Rgb): number {
	return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

function maxAbs(value: Rgb): number {
	return Math.max(Math.abs(value[0]), Math.abs(value[1]), Math.abs(value[2]));
}

/**
 * Spectral-first Lambert response from Stage 4a moments versus post-projection
 * RGB multiplication. The spectral product uses the nine `b_j w_k` moments;
 * `spectralBasis` is consumed and reported with consistency checks.
 */
export function evaluateLambertSpectralFirst(
	moments: SpectralLambertMoments,
	albedo: Rgb,
): LambertSpectralFirstResult {
	const issues = [...validateLambertMoments(moments), ...validateAlbedo(albedo)];
	if (issues.length) throw new G4ContractError('LambertSpectralFirstResponse', issues);
	const spectralFirst: [number, number, number] = [0, 0, 0];
	const incidentDual: [number, number, number] = [0, 0, 0];
	for (let k = 0; k < 3; k++) {
		let sum = 0;
		for (let j = 0; j < 3; j++) {
			sum += albedo[j]! * moments.spectralBasisDual[j]![k]!;
			incidentDual[k]! += moments.spectralBasisDual[j]![k]!;
		}
		spectralFirst[k] = sum / PI;
	}
	const postProjection: [number, number, number] = [
		(albedo[0] * incidentDual[0]) / PI,
		(albedo[1] * incidentDual[1]) / PI,
		(albedo[2] * incidentDual[2]) / PI,
	];
	const spectralRgb: Rgb = [spectralFirst[0], spectralFirst[1], spectralFirst[2]];
	const postRgb: Rgb = [postProjection[0], postProjection[1], postProjection[2]];
	const difference: Rgb = [
		spectralRgb[0] - postRgb[0],
		spectralRgb[1] - postRgb[1],
		spectralRgb[2] - postRgb[2],
	];
	const differenceMax = maxAbsDiff(spectralRgb, postRgb);
	const basisConsistency =
		Math.abs(
			moments.spectralBasis[0] +
				moments.spectralBasis[1] +
				moments.spectralBasis[2] -
				moments.incidentPower,
		) <=
		1e-9 * Math.max(1, moments.incidentPower);
	if (!basisConsistency) {
		throw new G4ContractError('LambertSpectralFirstResponse', [
			issue(
				'$.moments.spectralBasis',
				'inconsistent-spectral-basis-moments',
				'Spectral basis moments must sum to incident power.',
			),
		]);
	}
	return freezeContract<LambertSpectralFirstResult>({
		kind: 'lambert-spectral-first-response',
		albedo: [albedo[0], albedo[1], albedo[2]],
		incidentPower: moments.incidentPower,
		incidentDual: [incidentDual[0], incidentDual[1], incidentDual[2]],
		incidentBasis: [moments.spectralBasis[0], moments.spectralBasis[1], moments.spectralBasis[2]],
		incidentBasisDual: [
			[
				moments.spectralBasisDual[0][0],
				moments.spectralBasisDual[0][1],
				moments.spectralBasisDual[0][2],
			],
			[
				moments.spectralBasisDual[1][0],
				moments.spectralBasisDual[1][1],
				moments.spectralBasisDual[1][2],
			],
			[
				moments.spectralBasisDual[2][0],
				moments.spectralBasisDual[2][1],
				moments.spectralBasisDual[2][2],
			],
		],
		spectralFirstRgb: spectralRgb,
		postProjectionRgb: postRgb,
		signedDifference: difference,
		maxAbsDifference: differenceMax,
		relativeError: differenceMax / Math.max(maxAbs(spectralRgb), 1e-12),
		signedDualPreserved: true,
	});
}

export type USpectralFirstResult = {
	readonly kind: 'u-spectral-first-response';
	readonly family: ResponseDescriptor['family'];
	readonly eventCount: number;
	readonly incidentPower: number;
	readonly incidentDual: Rgb;
	readonly spectralFirstRgb: Rgb;
	readonly postProjectionRgb: Rgb;
	readonly signedDifference: Rgb;
	readonly maxAbsDifference: number;
	readonly relativeError: number;
	readonly stage4aExactResidual: number;
	readonly dualProjectionCount: 1;
};

function descriptorMaterialKey(descriptor: ResponseDescriptor): string {
	return encodeCanonicalTuple([
		descriptor.family,
		descriptor.class,
		descriptor.side,
		descriptor.frame,
		descriptor.shading,
		descriptor.terms,
	]);
}

function assertDescriptorPair(
	spectralDescriptor: ResponseDescriptor,
	rgbDescriptor: ResponseDescriptor,
): void {
	const issues: ValidationIssue[] = [];
	const spectralIssues = readResponseDescriptor(spectralDescriptor);
	if (!spectralIssues.ok) issues.push(...spectralIssues.issues);
	const rgbIssues = readResponseDescriptor(rgbDescriptor);
	if (!rgbIssues.ok) issues.push(...rgbIssues.issues);
	if (issues.length) throw new G4ContractError('USpectralFirstResponse', issues);
	if (spectralDescriptor.spectral.kind === 'rgb') {
		issues.push(
			issue(
				'$.spectralDescriptor.spectral.kind',
				'rgb-descriptor-not-spectral',
				'Spectral-first descriptor must use a spectral model.',
			),
		);
	}
	if (rgbDescriptor.spectral.kind !== 'rgb') {
		issues.push(
			issue(
				'$.rgbDescriptor.spectral.kind',
				'rgb-descriptor-required',
				'Post-projection control descriptor must use the RGB model.',
			),
		);
	}
	if (descriptorMaterialKey(spectralDescriptor) !== descriptorMaterialKey(rgbDescriptor)) {
		issues.push(
			issue(
				'$.rgbDescriptor',
				'descriptor-material-mismatch',
				'Both descriptors must resolve the same material, family, frame and terms.',
			),
		);
	}
	if (issues.length) throw new G4ContractError('USpectralFirstResponse', issues);
}

/**
 * Coupled/Charlie U-term first-bounce response. The exact spectral factor
 * `f(wi, wo, λ)` multiplies the incident measure at each wavelength and is
 * projected once; the control multiplies projected incident RGB by the RGB
 * kernel factor channelwise.
 */
export function evaluateSpectralFirstU(
	spectralDescriptor: ResponseDescriptor,
	rgbDescriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	wo: readonly [number, number, number],
): USpectralFirstResult {
	assertDescriptorPair(spectralDescriptor, rgbDescriptor);
	const eventIssues = validateResponseEvents(spectralDescriptor, events);
	if (eventIssues.length) throw new G4ContractError('USpectralFirstResponse', eventIssues);
	const spectralKernel = resolveDiffuseKernel(spectralDescriptor);
	const rgbKernel = resolveDiffuseKernel(rgbDescriptor);
	const spectralFirst: [number, number, number] = [0, 0, 0];
	const postProjection: [number, number, number] = [0, 0, 0];
	const incidentDual: [number, number, number] = [0, 0, 0];
	let incidentPower = 0;
	for (const event of events) {
		if (event.kind !== 'spectral') continue;
		incidentPower += event.power;
		const w = projection(event.wavelengthNm);
		const scalar = spectralKernel.exactSpectralScalar(event.direction, wo, event.wavelengthNm);
		const rgbFactor = evaluateRgbKernel(rgbKernel, event.direction, wo);
		for (let c = 0; c < 3; c++) {
			const projectedIncident = event.measure * w[c]!;
			spectralFirst[c]! += projectedIncident * scalar;
			postProjection[c]! += projectedIncident * rgbFactor[c]!;
			incidentDual[c]! += projectedIncident;
		}
	}
	const spectralRgb: Rgb = [spectralFirst[0], spectralFirst[1], spectralFirst[2]];
	const postRgb: Rgb = [postProjection[0], postProjection[1], postProjection[2]];
	const difference: Rgb = [
		spectralRgb[0] - postRgb[0],
		spectralRgb[1] - postRgb[1],
		spectralRgb[2] - postRgb[2],
	];
	const exactStage4a = evaluateExactResponse(spectralDescriptor, events, wo).rgb;
	const stage4aResidual = maxAbsDiff(spectralRgb, exactStage4a);
	if (stage4aResidual > 1e-9) {
		throw new G4ContractError('USpectralFirstResponse', [
			issue(
				'$.events',
				'spectral-first-reference-mismatch',
				'Explicit spectral-first product disagrees with Stage 4a exact response.',
			),
		]);
	}
	const differenceMax = maxAbsDiff(spectralRgb, postRgb);
	return freezeContract<USpectralFirstResult>({
		kind: 'u-spectral-first-response',
		family: spectralDescriptor.family,
		eventCount: events.length,
		incidentPower,
		incidentDual: [incidentDual[0], incidentDual[1], incidentDual[2]],
		spectralFirstRgb: spectralRgb,
		postProjectionRgb: postRgb,
		signedDifference: difference,
		maxAbsDifference: differenceMax,
		relativeError: differenceMax / Math.max(maxAbs(spectralRgb), 1e-12),
		stage4aExactResidual: stage4aResidual,
		dualProjectionCount: 1,
	});
}
