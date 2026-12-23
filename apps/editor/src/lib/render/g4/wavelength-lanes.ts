/**
 * G4 Stage 6b WS8 · coupled wavelengths on one forward path.
 *
 * A path carries `N` wavelengths, one per equal stratum of 380–780 nm, spaced
 * exactly one stratum apart from a single uniform draw. Each is marginally
 * uniform over its stratum, so the mean of the lanes over the joint PDF is an
 * unbiased estimate of the wavelength integral. Everything on a path except the
 * index of a dispersive solid is independent of wavelength once discrete choices
 * use the RGB working weights, so all lanes share one path.
 *
 * One wavelength per path would add 4–9 times the squared mean to every root's
 * variance. Eight strata add under 0.3%.
 *
 * At the first dispersive solid the lanes would part. The path keeps the hero
 * only, at `N` times its share of the mean. The hero is uniform over the lanes and
 * independent of every earlier choice, so the estimate stays unbiased; its
 * wavelength is `min + u·(max − min)`, exactly the single-wavelength law.
 */
import type { Rgb } from '../diffuse/types';
import type { SolidMedium } from '../optics/types';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, LAMBDA_PDF, basis, projection } from '../transport/spectrum';
import {
	isNonEmptyString,
	isNonNegativeFinite,
	isPositiveInteger,
	isFiniteNumber,
	issue,
	type ValidationIssue,
} from './contract';
import type { SpectralMeasureTag } from './incident-quantity';

/** Lanes per production path. */
export const SPECTRAL_BUNDLE_LANES = 8;

/** The wavelength law a plan declares for bundled paths. */
export type SpectralBundleSpec = {
	readonly kind: 'hero-wavelength-bundle';
	readonly minNm: number;
	readonly maxNm: number;
	readonly laneCount: number;
};

/** One incident deposit of a bundled path; `weights` are extensive and already divided by the PDF. */
export type SpectralBundlePayload = {
	readonly kind: 'spectral-bundle';
	readonly spectralBasisId: string;
	readonly measureTag: SpectralMeasureTag;
	/** Strata the path was launched with. */
	readonly laneCount: number;
	readonly firstWavelengthNm: number;
	readonly spacingNm: number;
	/** `laneCount` weights, or the hero's alone after a dispersive solid. */
	readonly weights: readonly number[];
};

export const spectralBundleSpec = (laneCount = SPECTRAL_BUNDLE_LANES): SpectralBundleSpec =>
	Object.freeze({
		kind: 'hero-wavelength-bundle',
		minNm: LAMBDA_MIN_NM,
		maxNm: LAMBDA_MAX_NM,
		laneCount,
	});

export function validateSpectralBundleSpec(
	value: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	if (value.minNm !== LAMBDA_MIN_NM || value.maxNm !== LAMBDA_MAX_NM)
		issues.push(
			issue(path, 'invalid-wavelength-range', 'A wavelength bundle covers the whole 380–780 nm.'),
		);
	if (!isPositiveInteger(value.laneCount) || value.laneCount > 64)
		issues.push(
			issue(`${path}.laneCount`, 'invalid-lane-count', 'A wavelength bundle holds 1–64 lanes.'),
		);
}

export function validateSpectralBundlePayload(
	value: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	const add = (at: string, code: string, message: string) =>
		issues.push(issue(`${path}${at}`, code, message));
	if (!isNonEmptyString(value.spectralBasisId))
		add('.spectralBasisId', 'invalid-spectral-basis', 'spectralBasisId is required.');
	if (
		value.measureTag !== 'radiometric-extensive' &&
		value.measureTag !== 'photometric-extensive' &&
		value.measureTag !== 'relative-extensive'
	)
		add('.measureTag', 'invalid-measure-tag', 'measureTag must be an extensive measure.');
	const { laneCount, firstWavelengthNm: first, spacingNm: spacing, weights } = value;
	if (!isPositiveInteger(laneCount)) {
		add('.laneCount', 'invalid-lane-count', 'A wavelength bundle holds at least one lane.');
		return;
	}
	if (!Array.isArray(weights) || (weights.length !== laneCount && weights.length !== 1)) {
		add('.weights', 'incomplete-spectral-bundle', 'A bundle keeps every lane or only its hero.');
		return;
	}
	if (!weights.every(isNonNegativeFinite))
		add('.weights', 'invalid-extensive-weight', 'Lane weights must be finite and nonnegative.');
	const stratum = (LAMBDA_MAX_NM - LAMBDA_MIN_NM) / laneCount;
	const whole = weights.length === laneCount;
	if (spacing !== (whole ? stratum : 0))
		add('.spacingNm', 'invalid-lane-spacing', 'Lanes lie exactly one stratum apart.');
	if (
		!isFiniteNumber(first) ||
		first < LAMBDA_MIN_NM ||
		first > (whole ? LAMBDA_MIN_NM + stratum : LAMBDA_MAX_NM)
	)
		add('.firstWavelengthNm', 'wavelength-outside-stratum-range', 'Lane 0 lies outside its stratum.');
}

/** Total extensive power of one bundled deposit. */
export function spectralBundlePower(payload: SpectralBundlePayload): number {
	let total = 0;
	for (const weight of payload.weights) total += weight;
	return total;
}

/** The lanes of one bundled deposit as wavelength and extensive weight. */
export function spectralBundleLanes(
	payload: SpectralBundlePayload,
): readonly { readonly wavelengthNm: number; readonly extensiveWeight: number }[] {
	return payload.weights.map((extensiveWeight, j) => ({
		wavelengthNm: payload.firstWavelengthNm + j * payload.spacingNm,
		extensiveWeight,
	}));
}

/** Signed Rec.709 projection of one bundled deposit; negative lanes are kept. */
export function projectSpectralBundle(payload: SpectralBundlePayload): Rgb {
	const out: Rgb = [0, 0, 0];
	for (let j = 0; j < payload.weights.length; j++) {
		const weight = payload.weights[j]!;
		if (weight === 0) continue;
		const dual = projection(payload.firstWavelengthNm + j * payload.spacingNm);
		out[0] += weight * dual[0];
		out[1] += weight * dual[1];
		out[2] += weight * dual[2];
	}
	return out;
}

const dispersive = (medium: SolidMedium): boolean =>
	medium.refraction.kind === 'cauchy' && medium.refraction.b > 0;

/** The lanes one path carries: unweighted conditional integrands at fixed wavelengths. */
export class SpectralLanes {
	readonly laneCount: number;
	readonly heroNm: number;
	readonly #hero: number;
	#firstNm: number;
	#spacingNm: number;
	#weights: number[];
	/** `basis(λ)` of each lane: an RGB working value upsamples by one dot product. */
	#basis: Rgb[];

	/** `u` is the path's only wavelength draw. */
	constructor(laneCount: number, u: number) {
		const t = Math.min(u, 1 - Number.EPSILON) * laneCount;
		this.laneCount = laneCount;
		this.#hero = Math.floor(t);
		this.heroNm = LAMBDA_MIN_NM + u * (LAMBDA_MAX_NM - LAMBDA_MIN_NM);
		this.#spacingNm = (LAMBDA_MAX_NM - LAMBDA_MIN_NM) / laneCount;
		this.#firstNm = LAMBDA_MIN_NM + (t - this.#hero) * this.#spacingNm;
		this.#weights = new Array<number>(laneCount).fill(1);
		this.#basis = this.#weights.map((_, j) => basis(this.#firstNm + j * this.#spacingNm));
	}

	/** Mean conditional integrand: over the joint PDF this is the path's expected power. */
	get mean(): number {
		let sum = 0;
		for (const weight of this.#weights) sum += weight;
		return sum / this.#weights.length;
	}

	#upsample(rgb: readonly [number, number, number], lane: number): number {
		const b = this.#basis[lane]!;
		return rgb[0] * b[0] + rgb[1] * b[1] + rgb[2] * b[2];
	}

	/** Multiply every lane by an RGB working value. */
	scale(rgb: readonly [number, number, number]): void {
		const grey = rgb[0] === rgb[1] && rgb[1] === rgb[2];
		for (let j = 0; j < this.#weights.length; j++)
			this.#weights[j]! *= Math.max(0, grey ? rgb[0] : this.#upsample(rgb, j));
	}

	/** Beer absorption over `distance` metres of `medium`. */
	absorb(medium: SolidMedium, distance: number): void {
		const exponent = distance / medium.distance;
		for (let j = 0; j < this.#weights.length; j++) {
			const t = this.#upsample(medium.transmittance, j);
			this.#weights[j]! *= t >= 1 ? 1 : t <= 0 ? (distance > 0 ? 0 : 1) : Math.pow(t, exponent);
		}
	}

	/** Power-weighted share of each basis function; an RGB albedo dotted with it is exact. */
	spread(): Rgb {
		const out: Rgb = [0, 0, 0];
		let total = 0;
		for (let j = 0; j < this.#weights.length; j++) {
			const weight = this.#weights[j]!;
			const b = this.#basis[j]!;
			total += weight;
			for (let c = 0; c < 3; c++) out[c]! += weight * b[c]!;
		}
		return total > 0 ? [out[0] / total, out[1] / total, out[2] / total] : [0, 0, 0];
	}

	/** Whether refraction between these solids would part the lanes. */
	partsAt(medium: SolidMedium, stack: readonly { readonly medium: SolidMedium }[]): boolean {
		return (
			this.#weights.length > 1 &&
			(dispersive(medium) || stack.some((entry) => dispersive(entry.medium)))
		);
	}

	/** Keep the hero alone. */
	collapse(): void {
		if (this.#weights.length === 1) return;
		this.#weights = [this.#weights[this.#hero]!];
		this.#basis = [this.#basis[this.#hero]!];
		this.#firstNm = this.heroNm;
		this.#spacingNm = 0;
	}

	payload(spectralBasisId: string, measureTag: SpectralMeasureTag): SpectralBundlePayload {
		const norm = 1 / (this.#weights.length * LAMBDA_PDF);
		return {
			kind: 'spectral-bundle',
			spectralBasisId,
			measureTag,
			laneCount: this.laneCount,
			firstWavelengthNm: this.#firstNm,
			spacingNm: this.#spacingNm,
			weights: this.#weights.map((weight) => weight * norm),
		};
	}
}
