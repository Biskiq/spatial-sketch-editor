/**
 * G4 Stage 6b WS8 · coupled wavelengths on one forward path.
 *
 * Wavelengths are the 800 midpoints, 0.5 nm apart, on which the dual projection is
 * defined. Over them an RGB spectrum projects back to itself to rounding error, and
 * every basis value comes from a table. A path carries `N` of them, one per equal
 * stratum of 380–780 nm and exactly one stratum apart, from a single uniform draw.
 * Each is uniform over its stratum, so the mean of the lanes over the PDF `1/400 nm`
 * is an unbiased estimate of the wavelength sum. Everything on a path except the
 * index of a dispersive solid is independent of wavelength once discrete choices
 * use the RGB working weights, so all lanes share one path.
 *
 * One wavelength per path would add 4–9 times the squared mean to every root's
 * variance. Eight strata add under 0.3%.
 *
 * At the first dispersive solid the lanes part, and each goes on alone with its share of
 * the mean. They keep the path's random numbers, so they land side by side and their
 * colours still cancel, except where the glass really spreads them. Keeping one of them at
 * `N` times its share is unbiased too, but then every deposit has one saturated colour.
 */
import type { Rgb } from '../diffuse/types';
import type { SolidMedium } from '../optics/types';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, LAMBDA_PDF, basis, projection } from '../transport/spectrum';
import {
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveInteger,
	issue,
	type ValidationIssue,
} from './contract';
import type { SpectralMeasureTag } from './incident-quantity';

/** Lanes per production path. */
export const SPECTRAL_BUNDLE_LANES = 8;

/** Wavelength nodes: the midpoints the dual projection integrates over. */
export const WAVELENGTH_NODES = 800;
const NODE_NM = (LAMBDA_MAX_NM - LAMBDA_MIN_NM) / WAVELENGTH_NODES;
export const nodeWavelength = (node: number): number => LAMBDA_MIN_NM + (node + 0.5) * NODE_NM;

let tables: {
	readonly basis: Float64Array;
	readonly dual: Float64Array;
} | null = null;
/** `basis(λ)` and `projection(λ)` at every node, three values each. */
export function wavelengthTables(): {
	readonly basis: Float64Array;
	readonly dual: Float64Array;
} {
	if (tables) return tables;
	const built = {
		basis: new Float64Array(WAVELENGTH_NODES * 3),
		dual: new Float64Array(WAVELENGTH_NODES * 3),
	};
	for (let node = 0; node < WAVELENGTH_NODES; node++) {
		built.basis.set(basis(nodeWavelength(node)), node * 3);
		built.dual.set(projection(nodeWavelength(node)), node * 3);
	}
	return (tables = built);
}

/**
 * Bands of stored light, for an eye path that carries one wavelength through dispersive
 * glass. A row keeps the light of each band already projected, so the bands add up to the
 * row's RGB moment. All that is lost is where inside its band a wavelength lay. The RGB
 * basis is constant outside 480–510 and 570–600 nm, so only there are the bands narrow.
 */
const BAND_EDGES_NM = [
	380, 430, 480, 487.5, 495, 502.5, 510, 570, 577.5, 585, 592.5, 600, 780,
] as const;
export const WAVELENGTH_BANDS = BAND_EDGES_NM.length - 1;

/** Band of each wavelength node. */
export const NODE_BAND: Uint8Array = Uint8Array.from({ length: WAVELENGTH_NODES }, (_, node) =>
	wavelengthBand(nodeWavelength(node)),
);

export function wavelengthBand(wavelengthNm: number): number {
	let band = 0;
	while (band < WAVELENGTH_BANDS - 1 && wavelengthNm >= BAND_EDGES_NM[band + 1]!) band++;
	return band;
}

/** Probability that a wavelength drawn uniformly over the range falls in `band`. */
export const bandProbability = (band: number): number =>
	(BAND_EDGES_NM[band + 1]! - BAND_EDGES_NM[band]!) * LAMBDA_PDF;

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
	/** Node of the first weight; the others follow one stratum apart. */
	readonly firstNode: number;
	/** `laneCount` weights, or a single lane's after a dispersive solid. */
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
	if (!isPositiveInteger(value.laneCount) || WAVELENGTH_NODES % value.laneCount !== 0)
		issues.push(
			issue(
				`${path}.laneCount`,
				'invalid-lane-count',
				'The lane count must divide the 800 wavelength nodes.',
			),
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
	const { laneCount, firstNode, weights } = value;
	if (!isPositiveInteger(laneCount) || WAVELENGTH_NODES % laneCount !== 0) {
		add('.laneCount', 'invalid-lane-count', 'The lane count must divide the 800 wavelength nodes.');
		return;
	}
	if (!Array.isArray(weights) || (weights.length !== laneCount && weights.length !== 1)) {
		add('.weights', 'incomplete-spectral-bundle', 'A bundle keeps every lane or only one.');
		return;
	}
	if (!weights.every(isNonNegativeFinite))
		add('.weights', 'invalid-extensive-weight', 'Lane weights must be finite and nonnegative.');
	const nodes = weights.length === laneCount ? WAVELENGTH_NODES / laneCount : WAVELENGTH_NODES;
	if (!isNonNegativeInteger(firstNode) || firstNode >= nodes)
		add('.firstNode', 'wavelength-outside-stratum-range', 'Lane 0 lies outside its stratum.');
}

/** Node step between consecutive weights. */
export const spectralBundleStride = (payload: SpectralBundlePayload): number =>
	WAVELENGTH_NODES / payload.laneCount;

/** Total extensive power of one bundled deposit. */
export function spectralBundlePower(payload: SpectralBundlePayload): number {
	let total = 0;
	for (const weight of payload.weights) total += weight;
	return total;
}

/** The lanes of one bundled deposit as wavelength and extensive weight. */
export function spectralBundleLanes(payload: SpectralBundlePayload): readonly {
	readonly wavelengthNm: number;
	readonly extensiveWeight: number;
}[] {
	const stride = spectralBundleStride(payload);
	return payload.weights.map((extensiveWeight, j) => ({
		wavelengthNm: nodeWavelength(payload.firstNode + j * stride),
		extensiveWeight,
	}));
}

/** Signed Rec.709 projection of one bundled deposit; negative lanes are kept. */
export function projectSpectralBundle(payload: SpectralBundlePayload): Rgb {
	const out: Rgb = [0, 0, 0];
	const { dual } = wavelengthTables();
	const stride = spectralBundleStride(payload) * 3;
	for (let j = 0, at = payload.firstNode * 3; j < payload.weights.length; j++, at += stride) {
		const weight = payload.weights[j]!;
		out[0] += weight * dual[at]!;
		out[1] += weight * dual[at + 1]!;
		out[2] += weight * dual[at + 2]!;
	}
	return out;
}

export const dispersive = (medium: SolidMedium): boolean =>
	medium.refraction.kind === 'cauchy' && medium.refraction.b > 0;

/** The lanes one path carries: unweighted conditional integrands at fixed wavelengths. */
export class SpectralLanes {
	readonly laneCount: number;
	#heroNode: number;
	readonly #basis = wavelengthTables().basis;
	#node: number;
	readonly #stride: number;
	#weights: number[];

	/** `u` is the path's only wavelength draw. */
	constructor(laneCount: number, u: number) {
		this.laneCount = laneCount;
		this.#heroNode = Math.min(WAVELENGTH_NODES - 1, Math.floor(u * WAVELENGTH_NODES));
		this.#stride = WAVELENGTH_NODES / laneCount;
		this.#node = this.#heroNode % this.#stride;
		this.#weights = new Array<number>(laneCount).fill(1);
	}

	clone(): SpectralLanes {
		const copy = new SpectralLanes(this.laneCount, (this.#heroNode + 0.5) / WAVELENGTH_NODES);
		copy.#node = this.#node;
		copy.#weights = [...this.#weights];
		return copy;
	}

	/** The wavelength of a path that carries only one. */
	get heroNm(): number {
		return nodeWavelength(this.#heroNode);
	}

	/** Mean conditional integrand: over the joint PDF this is the path's expected power. */
	get mean(): number {
		let sum = 0;
		for (const weight of this.#weights) sum += weight;
		return sum / this.#weights.length;
	}

	#upsample(rgb: readonly [number, number, number], lane: number): number {
		const at = (this.#node + lane * this.#stride) * 3;
		const b = this.#basis;
		return rgb[0] * b[at]! + rgb[1] * b[at + 1]! + rgb[2] * b[at + 2]!;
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
			const at = (this.#node + j * this.#stride) * 3;
			total += weight;
			for (let c = 0; c < 3; c++) out[c]! += weight * this.#basis[at + c]!;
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

	/** Every lane on its own, with its share of the mean. */
	part(): SpectralLanes[] {
		return this.#weights.map((weight, j) => {
			const node = this.#node + j * this.#stride;
			const lane = new SpectralLanes(this.laneCount, (node + 0.5) / WAVELENGTH_NODES);
			lane.#node = node;
			lane.#weights = [weight / this.#weights.length];
			return lane;
		});
	}

	/** Keep the hero alone. */
	collapse(): void {
		if (this.#weights.length === 1) return;
		this.#weights = [this.#weights[(this.#heroNode - this.#node) / this.#stride]!];
		this.#node = this.#heroNode;
	}

	payload(spectralBasisId: string, measureTag: SpectralMeasureTag): SpectralBundlePayload {
		const norm = 1 / (this.#weights.length * LAMBDA_PDF);
		return {
			kind: 'spectral-bundle',
			spectralBasisId,
			measureTag,
			laneCount: this.laneCount,
			firstNode: this.#node,
			weights: this.#weights.map((weight) => weight * norm),
		};
	}
}
