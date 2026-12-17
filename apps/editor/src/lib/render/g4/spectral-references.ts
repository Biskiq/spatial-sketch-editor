/**
 * G4 Stage 4b · independent analytical and quadrature spectral references (E7).
 *
 * Composite 16-point Gauss–Legendre quadrature aligns panel boundaries with the
 * exact C1 smoothstep knots of the pinned partition-of-unity basis
 * `[380, 480, 510, 570, 600, 780]` nm. Cauchy and Schott N-BK7 Sellmeier
 * refraction provide independent dispersive ordering witnesses.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, cie1931, projection } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isPositiveFinite,
	issue,
	type ValidationIssue,
} from './contract';
import { OBSERVER_Y_WEIGHTS, REC709_Y_WEIGHTS, type SpectralRgb } from './spectral-moments';

export const BASIS_KNOTS_NM = [380, 480, 510, 570, 600, 780] as const;
const BASIS_PANEL_KNOTS: readonly number[] = BASIS_KNOTS_NM;

type GaussLegendreRule = {
	readonly count: number;
	readonly nodes: readonly number[];
	readonly weights: readonly number[];
};

function gaussLegendreRule(order: number): GaussLegendreRule {
	const nodes = new Array<number>(order);
	const weights = new Array<number>(order);
	const half = Math.ceil(order / 2);
	for (let index = 0; index < half; index++) {
		let x = Math.cos((Math.PI * (index + 0.75)) / (order + 0.5));
		let derivative = 0;
		for (let iteration = 0; iteration < 50; iteration++) {
			let p0 = 1;
			let p1 = x;
			for (let degree = 2; degree <= order; degree++) {
				const p2 = ((2 * degree - 1) * x * p1 - (degree - 1) * p0) / degree;
				p0 = p1;
				p1 = p2;
			}
			const p = p1;
			derivative = (order * (x * p - p0)) / (x * x - 1);
			const step = p / derivative;
			x -= step;
			if (Math.abs(step) <= 1e-15) break;
		}
		const weight = 2 / ((1 - x * x) * derivative * derivative);
		nodes[index] = -x;
		nodes[order - 1 - index] = x;
		weights[index] = weight;
		weights[order - 1 - index] = weight;
	}
	return freezeContract({ count: order, nodes, weights });
}

const RULE_16 = gaussLegendreRule(16);

export type GaussLegendreOptions = {
	readonly maxPanelNm?: number;
	readonly knots?: readonly number[];
};

/** Composite 16-point Gauss–Legendre integral over the pinned domain. */
export function compositeGaussLegendre(
	evaluator: (wavelengthNm: number) => number,
	options: GaussLegendreOptions = {},
): number {
	const maxPanelNm = options.maxPanelNm ?? 1;
	const knots = options.knots ?? BASIS_PANEL_KNOTS;
	const issues: ValidationIssue[] = [];
	if (!isPositiveFinite(maxPanelNm)) {
		issues.push(
			issue('$.maxPanelNm', 'invalid-panel-width', 'Panel width must be positive and finite.'),
		);
	}
	if (
		!Array.isArray(knots) ||
		knots.length < 2 ||
		!knots.every((value) => isFiniteNumber(value)) ||
		knots[0] !== LAMBDA_MIN_NM ||
		knots[knots.length - 1] !== LAMBDA_MAX_NM ||
		knots.some((value, index) => index > 0 && value <= knots[index - 1]!)
	) {
		issues.push(
			issue(
				'$.knots',
				'invalid-quadrature-knots',
				'Quadrature knots must be strictly increasing from 380 to 780 nm.',
			),
		);
	}
	if (issues.length) throw new G4ContractError('GaussLegendreReference', issues);
	let total = 0;
	for (let panelIndex = 0; panelIndex < knots.length - 1; panelIndex++) {
		const start = knots[panelIndex]!;
		const end = knots[panelIndex + 1]!;
		const panels = Math.max(1, Math.ceil((end - start) / maxPanelNm));
		const panelWidth = (end - start) / panels;
		for (let panel = 0; panel < panels; panel++) {
			const left = start + panel * panelWidth;
			const right = left + panelWidth;
			const center = 0.5 * (left + right);
			const half = 0.5 * (right - left);
			for (let node = 0; node < RULE_16.count; node++) {
				const wavelengthNm = center + half * RULE_16.nodes[node]!;
				const value = evaluator(wavelengthNm);
				if (!isFiniteNumber(value)) {
					throw new G4ContractError('GaussLegendreReference', [
						issue(
							'$.evaluator',
							'non-finite-spectrum-value',
							`Spectrum value at ${wavelengthNm} nm must be finite.`,
						),
					]);
				}
				total += value * RULE_16.weights[node]! * half;
			}
		}
	}
	return total;
}

/** Exact analytic integral used as observer normalization: ∫ ȳ(λ) dλ. */
function integrateCieY(): number {
	return compositeGaussLegendre((wavelengthNm) => cie1931(wavelengthNm)[1], {
		maxPanelNm: 0.5,
	});
}

let cachedCieYIntegral: number | null = null;
function cieYIntegral(): number {
	if (cachedCieYIntegral === null) cachedCieYIntegral = integrateCieY();
	return cachedCieYIntegral;
}

export type IndependentSpectralReference = {
	readonly kind: 'independent-spectral-reference';
	readonly radiometricPower: number;
	readonly rgb: SpectralRgb;
	readonly yObserver: number;
	readonly yObserverFromDualRow: number;
	readonly yRec709: number;
	readonly yRec709FromProjectedDual: number;
	readonly observerResidual: number;
	readonly displayResidual: number;
	readonly quadrature: 'composite-gauss-legendre-16';
	readonly maxPanelNm: number;
};

/**
 * Independent reference: integrates raw CIE ȳ for observer luminance, the
 * independent power integral, and the pinned dual integrand `f(λ) w(λ)` at
 * high-resolution composite Gauss–Legendre nodes. No moment accumulator or
 * basis interpolation is used.
 */
export function independentSpectralReference(
	evaluator: (wavelengthNm: number) => number,
	options: GaussLegendreOptions = {},
): IndependentSpectralReference {
	const maxPanelNm = options.maxPanelNm ?? 1;
	const radiometricPower = compositeGaussLegendre(evaluator, options);
	const yObserverIntegral = compositeGaussLegendre(
		(wavelengthNm) => evaluator(wavelengthNm) * cie1931(wavelengthNm)[1],
		options,
	);
	const rgbIntegral: [number, number, number] = [
		compositeGaussLegendre(
			(wavelengthNm) => evaluator(wavelengthNm) * projection(wavelengthNm)[0]!,
			options,
		),
		compositeGaussLegendre(
			(wavelengthNm) => evaluator(wavelengthNm) * projection(wavelengthNm)[1]!,
			options,
		),
		compositeGaussLegendre(
			(wavelengthNm) => evaluator(wavelengthNm) * projection(wavelengthNm)[2]!,
			options,
		),
	];
	// Direct Rec.709 display-luminance integrand, independent of the
	// channel-by-channel dual projection dot product below.
	const displayIntegral = compositeGaussLegendre((wavelengthNm) => {
		const w = projection(wavelengthNm);
		return (
			evaluator(wavelengthNm) *
			(REC709_Y_WEIGHTS[0] * w[0]! + REC709_Y_WEIGHTS[1] * w[1]! + REC709_Y_WEIGHTS[2] * w[2]!)
		);
	}, options);
	const normalizedYObserver = yObserverIntegral / cieYIntegral();
	const fromDualRow =
		REC709_Y_WEIGHTS[0] * rgbIntegral[0] +
		REC709_Y_WEIGHTS[1] * rgbIntegral[1] +
		REC709_Y_WEIGHTS[2] * rgbIntegral[2];
	const fromProjectedDual =
		OBSERVER_Y_WEIGHTS[0] * rgbIntegral[0] +
		OBSERVER_Y_WEIGHTS[1] * rgbIntegral[1] +
		OBSERVER_Y_WEIGHTS[2] * rgbIntegral[2];
	return freezeContract<IndependentSpectralReference>({
		kind: 'independent-spectral-reference',
		radiometricPower,
		rgb: [rgbIntegral[0], rgbIntegral[1], rgbIntegral[2]],
		yObserver: normalizedYObserver,
		yObserverFromDualRow: fromProjectedDual,
		yRec709: displayIntegral,
		yRec709FromProjectedDual: fromDualRow,
		observerResidual: fromProjectedDual - normalizedYObserver,
		displayResidual: fromDualRow - displayIntegral,
		quadrature: 'composite-gauss-legendre-16',
		maxPanelNm,
	});
}

export type CauchyDispersion = {
	readonly A: number;
	readonly B: number;
	readonly C?: number;
};

/** Cauchy normal dispersion `n(λ) = A + B/λ² + C/λ⁴` with λ in nm. */
export function cauchyRefractiveIndex(
	wavelengthNm: number,
	dispersion: CauchyDispersion = { A: 1.5046, B: 4200 },
): number {
	const issues: ValidationIssue[] = [];
	if (
		!isFiniteNumber(wavelengthNm) ||
		wavelengthNm < LAMBDA_MIN_NM ||
		wavelengthNm > LAMBDA_MAX_NM
	) {
		issues.push(
			issue(
				'$.wavelengthNm',
				'wavelength-out-of-range',
				'Wavelength must lie in the pinned 380–780 nm domain.',
			),
		);
	}
	if (!isPositiveFinite(dispersion.A)) {
		issues.push(
			issue('$.dispersion.A', 'invalid-cauchy-constant', 'A must be positive and finite.'),
		);
	}
	if (!isFiniteNumber(dispersion.B) || dispersion.B < 0) {
		issues.push(
			issue('$.dispersion.B', 'invalid-cauchy-constant', 'B must be finite and nonnegative.'),
		);
	}
	if (dispersion.C !== undefined && (!isFiniteNumber(dispersion.C) || dispersion.C < 0)) {
		issues.push(
			issue('$.dispersion.C', 'invalid-cauchy-constant', 'C must be finite and nonnegative.'),
		);
	}
	if (issues.length) throw new G4ContractError('CauchyDispersion', issues);
	const lambda2 = wavelengthNm * wavelengthNm;
	const lambda4 = lambda2 * lambda2;
	const value = dispersion.A + dispersion.B / lambda2 + (dispersion.C ?? 0) / lambda4;
	if (!isPositiveFinite(value)) {
		throw new G4ContractError('CauchyDispersion', [
			issue(
				'$.dispersion',
				'non-physical-refractive-index',
				'Refractive index must stay positive.',
			),
		]);
	}
	return value;
}

export const BK7_SELLMEIER = freezeContract({
	B: [1.03961212, 0.231792344, 1.01046945],
	C: [0.00600069867, 0.0200179144, 103.560653],
});

/** Schott N-BK7 Sellmeier refractive index over 380–780 nm. */
export function sellmeierBk7RefractiveIndex(wavelengthNm: number): number {
	if (
		!isFiniteNumber(wavelengthNm) ||
		wavelengthNm < LAMBDA_MIN_NM ||
		wavelengthNm > LAMBDA_MAX_NM
	) {
		throw new G4ContractError('SellmeierDispersion', [
			issue(
				'$.wavelengthNm',
				'wavelength-out-of-range',
				'Wavelength must lie in the pinned 380–780 nm domain.',
			),
		]);
	}
	const lambdaUm = wavelengthNm / 1000;
	const lambda2 = lambdaUm * lambdaUm;
	let n2 = 1;
	for (let index = 0; index < 3; index++) {
		const denominator = lambda2 - BK7_SELLMEIER.C[index]!;
		n2 += (BK7_SELLMEIER.B[index]! * lambda2) / denominator;
	}
	if (!isPositiveFinite(n2)) {
		throw new G4ContractError('SellmeierDispersion', [
			issue('$.wavelengthNm', 'non-physical-refractive-index', 'Sellmeier n² must stay positive.'),
		]);
	}
	return Math.sqrt(n2);
}

export type PrismTrace = {
	readonly kind: 'prism-trace';
	readonly wavelengthNm: number;
	readonly refractiveIndex: number;
	readonly incidenceRad: number;
	readonly refractionInsideRad: number;
	readonly secondFaceInsideRad: number;
	readonly status: 'transmit' | 'tir-second-face';
	readonly exitAngleRad: number | null;
	readonly deviationRad: number | null;
};

export type PrismTraceOptions = {
	readonly incidenceRad?: number;
	readonly apexAngleRad?: number;
	readonly index?: (wavelengthNm: number) => number;
};

/** 2D Snell trace through an equilateral-style prism. */
export function tracePrism(wavelengthNm: number, options: PrismTraceOptions = {}): PrismTrace {
	const incidenceRad = options.incidenceRad ?? (50 * Math.PI) / 180;
	const apexAngleRad = options.apexAngleRad ?? Math.PI / 3;
	const index = options.index ?? sellmeierBk7RefractiveIndex;
	const issues: ValidationIssue[] = [];
	if (
		!isFiniteNumber(wavelengthNm) ||
		wavelengthNm < LAMBDA_MIN_NM ||
		wavelengthNm > LAMBDA_MAX_NM
	) {
		issues.push(
			issue(
				'$.wavelengthNm',
				'wavelength-out-of-range',
				'Wavelength must lie in the pinned 380–780 nm domain.',
			),
		);
	}
	if (!isFiniteNumber(incidenceRad) || incidenceRad <= 0 || incidenceRad >= Math.PI / 2) {
		issues.push(
			issue(
				'$.incidenceRad',
				'invalid-prism-angle',
				'Incidence angle must lie strictly inside (0, π/2).',
			),
		);
	}
	if (!isFiniteNumber(apexAngleRad) || apexAngleRad <= 0 || apexAngleRad >= Math.PI) {
		issues.push(issue('$.apexAngleRad', 'invalid-prism-angle', 'Apex angle must lie in (0, π).'));
	}
	if (issues.length) throw new G4ContractError('PrismTrace', issues);
	const n = index(wavelengthNm);
	if (!isFiniteNumber(n) || n < 1) {
		throw new G4ContractError('PrismTrace', [
			issue(
				'$.index',
				'invalid-refractive-index',
				'Refractive index must be finite and at least one.',
			),
		]);
	}
	const sinInside = Math.sin(incidenceRad) / n;
	if (Math.abs(sinInside) > 1) {
		throw new G4ContractError('PrismTrace', [
			issue('$.index', 'entry-tir', 'First prism face cannot transmit this incidence.'),
		]);
	}
	const refractionInside = Math.asin(sinInside);
	const secondFaceInside = apexAngleRad - refractionInside;
	if (secondFaceInside <= 0 || secondFaceInside >= Math.PI / 2) {
		throw new G4ContractError('PrismTrace', [
			issue(
				'$.apexAngleRad',
				'prism-geometry-unsupported',
				'Ray does not meet the second face inside the supported geometry.',
			),
		]);
	}
	const sinExit = n * Math.sin(secondFaceInside);
	if (sinExit >= 1) {
		return freezeContract<PrismTrace>({
			kind: 'prism-trace',
			wavelengthNm,
			refractiveIndex: n,
			incidenceRad,
			refractionInsideRad: refractionInside,
			secondFaceInsideRad: secondFaceInside,
			status: 'tir-second-face',
			exitAngleRad: null,
			deviationRad: null,
		});
	}
	const exitAngleRad = Math.asin(sinExit);
	const deviationRad = incidenceRad + exitAngleRad - apexAngleRad;
	return freezeContract<PrismTrace>({
		kind: 'prism-trace',
		wavelengthNm,
		refractiveIndex: n,
		incidenceRad,
		refractionInsideRad: refractionInside,
		secondFaceInsideRad: secondFaceInside,
		status: 'transmit',
		exitAngleRad,
		deviationRad,
	});
}

export type PrismDispersionSweep = {
	readonly kind: 'prism-dispersion-sweep';
	readonly traces: readonly PrismTrace[];
	readonly allTransmitted: boolean;
	readonly monotonicNoInversion: boolean;
	readonly adjacencyViolations: number;
	readonly maxInversionRad: number;
	readonly redToVioletDeviationSpreadRad: number;
	readonly note: string;
};

export type PrismSweepOptions = PrismTraceOptions;

/**
 * Verify prism dispersion ordering. Wavelengths must be strictly increasing;
 * normal dispersion makes deviation strictly decrease from violet to red, so
 * the red→violet order has strictly increasing deviation with no inversion.
 */
export function sweepPrismDispersion(
	wavelengthsNm: readonly number[],
	options: PrismSweepOptions = {},
): PrismDispersionSweep {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(wavelengthsNm) || wavelengthsNm.length < 2) {
		issues.push(
			issue(
				'$.wavelengthsNm',
				'invalid-dispersion-sweep',
				'At least two wavelengths are required.',
			),
		);
	} else {
		for (let index = 0; index < wavelengthsNm.length; index++) {
			const wavelength = wavelengthsNm[index];
			if (!isFiniteNumber(wavelength) || wavelength < LAMBDA_MIN_NM || wavelength > LAMBDA_MAX_NM) {
				issues.push(
					issue(
						`$.wavelengthsNm[${index}]`,
						'wavelength-out-of-range',
						'Wavelength must lie in 380–780 nm.',
					),
				);
			}
			if (index > 0 && wavelength <= wavelengthsNm[index - 1]!) {
				issues.push(
					issue(
						`$.wavelengthsNm[${index}]`,
						'non-increasing-wavelengths',
						'Wavelengths must be strictly increasing.',
					),
				);
			}
		}
	}
	if (issues.length) throw new G4ContractError('PrismDispersionSweep', issues);
	const traces = wavelengthsNm.map((wavelength) => tracePrism(wavelength, options));
	const allTransmitted = traces.every((trace) => trace.status === 'transmit');
	let adjacencyViolations = 0;
	let maxInversionRad = 0;
	if (allTransmitted) {
		for (let index = 1; index < traces.length; index++) {
			const shorter = traces[index - 1]!.deviationRad!;
			const longer = traces[index]!.deviationRad!;
			const delta = longer - shorter;
			if (delta >= 0) {
				adjacencyViolations++;
				maxInversionRad = Math.max(maxInversionRad, delta);
			}
		}
	}
	const red = traces[traces.length - 1]!;
	const violet = traces[0]!;
	const spread =
		allTransmitted && red.deviationRad !== null && violet.deviationRad !== null
			? violet.deviationRad - red.deviationRad
			: 0;
	return freezeContract<PrismDispersionSweep>({
		kind: 'prism-dispersion-sweep',
		traces,
		allTransmitted,
		monotonicNoInversion: allTransmitted && adjacencyViolations === 0,
		adjacencyViolations,
		maxInversionRad,
		redToVioletDeviationSpreadRad: spread,
		note: 'Normal dispersion: deviation strictly increases from red to violet with no inversion.',
	});
}

/** Planck blackbody spectral radiance shape, arbitrary scale. */
export function planckSpectralRadiance(wavelengthNm: number, temperatureK = 6500): number {
	const issues: ValidationIssue[] = [];
	if (
		!isFiniteNumber(wavelengthNm) ||
		wavelengthNm < LAMBDA_MIN_NM ||
		wavelengthNm > LAMBDA_MAX_NM
	) {
		issues.push(
			issue('$.wavelengthNm', 'wavelength-out-of-range', 'Wavelength must lie in 380–780 nm.'),
		);
	}
	if (!isPositiveFinite(temperatureK)) {
		issues.push(
			issue('$.temperatureK', 'invalid-temperature', 'Temperature must be positive and finite.'),
		);
	}
	if (issues.length) throw new G4ContractError('PlanckSpectrum', issues);
	const lambdaM = wavelengthNm * 1e-9;
	const c2 = 1.438776877e-2;
	return 1 / (lambdaM ** 5 * (Math.exp(c2 / (lambdaM * temperatureK)) - 1));
}

/** D65-like smooth daylight shape normalized to one at 560 nm. */
export function daylightLikeSpectrum(wavelengthNm: number): number {
	const reference = planckSpectralRadiance(560, 6500);
	return planckSpectralRadiance(wavelengthNm, 6500) / reference;
}
