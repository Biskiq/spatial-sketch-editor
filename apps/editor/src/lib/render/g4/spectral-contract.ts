/**
 * G4 Stage 6b WS8 · canonical spectral basis and response contract.
 *
 * This module is the single authoritative representation shared by WS6-correct
 * and the production G4 pipeline. It composes the accepted Stage 4b/4c
 * primitives (`basis-layout`, `units`, `spectral-sampling`, `response-span`,
 * `spectral-moments`, `spectral-projection`, `spectral-eye-suffix`) without
 * introducing a second spectral schema.
 *
 * Invariants:
 *  - Ordered linear lanes: exactly three `signed-dual` lanes in order r, g, b.
 *    Every lane is signed linear, unit W (source radiometric power), with an
 *    explicit positive absolute bound. No lane is clamped.
 *  - Wavelength sampling: full-domain conditional wavelength law on 380–780 nm
 *    with unconditional PDF integrating to one and joint PDF normalization one.
 *    Heavy/stratified plans carry their per-stratum PDF and selection sums.
 *  - Receiver response: validated `ResponseDescriptor` plus frozen response
 *    span identity (`RESPONSE_SPAN_MATRIX`) and frame validity.
 *  - Observer projection/source ranking: linear CIE 1931 2° luminance on the
 *    dual lanes for ranking; one labelled Rec.709 E2 display projection only
 *    at owner-visible output.
 *  - Gain reuse: relative gain multipliers are proportional on every lane;
 *    frozen-field reuse requires equal basis, response-span and replay keys.
 *  - Replay/suffix identity: canonical keys over basis, sampling law,
 *    quadrature, suffix response and replay manifest; any change invalidates.
 *  - Packed storage: covariance is full D×D and packed upper-triangle length
 *    D(D+1)/2; raw moment bytes are 8(L+domains)(D + D(D+1)/2) per
 *    source/replicate.
 */
import { SPECTRAL_BUNDLE_LANES } from './wavelength-lanes';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, LAMBDA_PDF, projection } from '../transport/spectrum';
import {
	basisLayoutKey,
	createBasisLayout,
	validateBasisLayout,
	validateBasisUnitsCompatibility,
	type BasisLayout,
} from './basis-layout';
import {
	G4_SPECTRAL_VERSION,
	G4_UNITS_VERSION,
	G4ContractError,
	encodeCanonicalTuple,
	freezeContract,
	isFiniteNumber,
	isPlainObject,
	isPositiveFinite,
	isPositiveInteger,
	issue,
	type ValidationIssue,
} from './contract';
import {
	readResponseDescriptor,
	validateResponseDescriptor,
	type ResponseDescriptor,
	type ResponseFamily,
	type ResponseFrame,
	type ResponseSpanQuery,
} from './response';
import { responseDescriptorKey } from './response-eval';
import { RESPONSE_SPAN_MATRIX, responseSpanRow } from './response-span';
import { OBSERVER_Y_WEIGHTS, REC709_Y_WEIGHTS, type SpectralRgb } from './spectral-moments';
import {
	projectDisplayNonNegative,
	type NonNegativeDisplayProjection,
} from './spectral-projection';
import {
	validateSpectralWavelengthPlan,
	wavelengthPlanSummary,
	type SpectralImportanceProposal,
	type SpectralStratum,
	type WavelengthPlanSummary,
} from './spectral-sampling';
import {
	sourceUnitsKey,
	spectralModelKey,
	validateFieldUnits,
	validateSourceUnits,
	type FieldUnits,
	type SourceUnits,
	type SpectralModel,
} from './units';

export const SPECTRAL_CONTRACT_VERSION = 'g4-spectral-contract/v1' as const;
export const SPECTRAL_BASIS_ID = 'g3-dual-rec709-v1' as const;
export const SPECTRAL_MEASURE_TAG = 'radiometric-extensive' as const;
export const SPECTRAL_LANE_IDS = ['r', 'g', 'b'] as const;
export type SpectralLaneId = (typeof SPECTRAL_LANE_IDS)[number];

const SPECTRAL_FIELD_UNITS = {
	unitsVersion: G4_UNITS_VERSION,
	measure: 'incident-density',
	unit: 'W/m2',
} as const;

function dualWeightBounds(): readonly [number, number, number] {
	const bounds = [0, 0, 0];
	const step = 0.05;
	for (let wavelength = LAMBDA_MIN_NM; wavelength <= LAMBDA_MAX_NM; wavelength += step) {
		const w = projection(wavelength);
		for (let k = 0; k < 3; k++) bounds[k] = Math.max(bounds[k]!, Math.abs(w[k]!));
	}
	const margin = 1 + 1e-6;
	return [bounds[0]! * margin, bounds[1]! * margin, bounds[2]! * margin];
}

/**
 * Upper bound of |w_k(λ)| over the pinned domain. A single incident sample of
 * extensive power P projects to at most P·max|w_k| in lane k; a density field
 * over receiver area A is bounded by P·max|w_k|/A.
 */
export const SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS: readonly [number, number, number] = freezeContract(
	dualWeightBounds(),
);

const DEFAULT_REFERENCE_POWER_W = 1;
const DEFAULT_REFERENCE_AREA_M2 = 1;

export type SpectralLane = {
	readonly id: SpectralLaneId;
	readonly index: 0 | 1 | 2;
	readonly kind: 'signed-dual';
	readonly signed: true;
	readonly unit: 'W';
	readonly label: string;
	/** Explicit positive per-lane |value| upper bound in lane unit (see boundSource). */
	readonly absoluteBound: number;
};

export type SpectralBasisContract = {
	readonly version: typeof SPECTRAL_CONTRACT_VERSION;
	readonly kind: 'linear-spectral-basis';
	readonly basisId: typeof SPECTRAL_BASIS_ID;
	readonly spectralModel: SpectralModel;
	readonly layout: BasisLayout;
	readonly layoutKey: string;
	readonly dimension: 3;
	readonly lanes: readonly SpectralLane[];
	readonly units: SourceUnits;
	readonly sourceUnitsKey: string;
	readonly fieldUnits: FieldUnits;
	readonly measureTag: typeof SPECTRAL_MEASURE_TAG;
	readonly normalization: {
		readonly kind: 'signed-linear-dual';
		readonly jointPdf: number;
		readonly extensiveWeightLaw: 'conditional-integrand-divided-by-pdf';
		readonly clamped: false;
	};
	readonly bounds: {
		readonly laneAbsoluteBounds: readonly number[];
		readonly boundSource: 'source-power-times-dual-weight-over-area';
		readonly referencePowerW: number;
		readonly referenceAreaM2: number;
	};
	readonly key: string;
};

export function spectralSourceUnits(
	args: {
		readonly quadrature?: 'shared-nodes' | 'coupled-lanes';
		readonly spectrumScale?: number;
		readonly powerConversion?: number;
	} = {},
): SourceUnits {
	return {
		kind: 'radiometric',
		powerUnit: 'W',
		spectrumScale: args.spectrumScale ?? 1,
		powerConversion: args.powerConversion ?? 1,
		spectral: {
			kind: 'coupled-spectral',
			observer: 'cie-1931-2deg',
			basisVersion: 1,
			minNm: LAMBDA_MIN_NM,
			maxNm: LAMBDA_MAX_NM,
			quadrature: args.quadrature ?? 'coupled-lanes',
			modelVersion: G4_SPECTRAL_VERSION,
		},
	};
}

export function spectralFieldUnits(units: SourceUnits = spectralSourceUnits()): FieldUnits {
	return {
		...SPECTRAL_FIELD_UNITS,
		source: units,
	};
}

export function spectralLaneAbsoluteBounds(args: {
	readonly sourcePowerW: number;
	readonly receiverAreaM2: number;
}): readonly [number, number, number] {
	const issues: ValidationIssue[] = [];
	if (!isPositiveFinite(args.sourcePowerW)) {
		issues.push(
			issue('$.sourcePowerW', 'invalid-source-power', 'Source power must be positive and finite.'),
		);
	}
	if (!isPositiveFinite(args.receiverAreaM2)) {
		issues.push(
			issue(
				'$.receiverAreaM2',
				'invalid-receiver-area',
				'Receiver area must be positive and finite.',
			),
		);
	}
	if (issues.length) throw new G4ContractError('SpectralAbsoluteBounds', issues);
	const scale = args.sourcePowerW / args.receiverAreaM2;
	return [
		SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS[0] * scale,
		SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS[1] * scale,
		SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS[2] * scale,
	];
}

export function createSpectralBasisContract(
	args: {
		readonly quadrature?: 'shared-nodes' | 'coupled-lanes';
		readonly spectrumScale?: number;
		readonly powerConversion?: number;
		readonly laneAbsoluteBounds?: readonly [number, number, number];
		readonly referencePowerW?: number;
		readonly referenceAreaM2?: number;
	} = {},
): SpectralBasisContract {
	const units = spectralSourceUnits({
		...(args.quadrature ? { quadrature: args.quadrature } : {}),
		...(args.spectrumScale !== undefined ? { spectrumScale: args.spectrumScale } : {}),
		...(args.powerConversion !== undefined ? { powerConversion: args.powerConversion } : {}),
	});
	const referencePowerW = args.referencePowerW ?? DEFAULT_REFERENCE_POWER_W;
	const referenceAreaM2 = args.referenceAreaM2 ?? DEFAULT_REFERENCE_AREA_M2;
	const bounds =
		args.laneAbsoluteBounds ??
		spectralLaneAbsoluteBounds({
			sourcePowerW: referencePowerW,
			receiverAreaM2: referenceAreaM2,
		});
	if (
		!Array.isArray(bounds) ||
		bounds.length !== 3 ||
		!bounds.every((value) => isPositiveFinite(value))
	) {
		throw new G4ContractError('SpectralBasisContract', [
			issue(
				'$.laneAbsoluteBounds',
				'invalid-lane-absolute-bounds',
				'Each spectral lane requires a positive finite absolute bound.',
			),
		]);
	}
	const labels = ['red-dual', 'green-dual', 'blue-dual'];
	const lanes: SpectralLane[] = SPECTRAL_LANE_IDS.map((id, index) => ({
		id,
		index: index as 0 | 1 | 2,
		kind: 'signed-dual' as const,
		signed: true as const,
		unit: 'W' as const,
		label: labels[index]!,
		absoluteBound: bounds[index]!,
	}));
	const layout = createBasisLayout({
		layoutVersion: 1,
		dimension: 3,
		channels: lanes.map((lane) => ({
			id: lane.id,
			kind: lane.kind,
			signed: lane.signed,
			unit: lane.unit,
			label: lane.label,
		})),
	});
	const body = {
		version: SPECTRAL_CONTRACT_VERSION,
		kind: 'linear-spectral-basis' as const,
		basisId: SPECTRAL_BASIS_ID,
		spectralModel: units.spectral,
		layout,
		layoutKey: basisLayoutKey(layout),
		dimension: 3 as const,
		lanes,
		units,
		sourceUnitsKey: sourceUnitsKey(units),
		fieldUnits: spectralFieldUnits(units),
		measureTag: SPECTRAL_MEASURE_TAG,
		normalization: {
			kind: 'signed-linear-dual' as const,
			jointPdf: LAMBDA_PDF,
			extensiveWeightLaw: 'conditional-integrand-divided-by-pdf' as const,
			clamped: false as const,
		},
		bounds: {
			laneAbsoluteBounds: [bounds[0], bounds[1], bounds[2]] as const,
			boundSource: 'source-power-times-dual-weight-over-area' as const,
			referencePowerW,
			referenceAreaM2,
		},
	};
	const key = encodeCanonicalTuple(['g4-spectral-basis/v1', body]);
	const candidate: SpectralBasisContract = freezeContract({ ...body, key });
	const issues = validateSpectralBasisContract(candidate);
	if (issues.length) throw new G4ContractError('SpectralBasisContract', issues);
	return candidate;
}

export const DEFAULT_SPECTRAL_BASIS: SpectralBasisContract = createSpectralBasisContract();

export function validateSpectralBasisContract(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const add = (relative: string, code: string, message: string) =>
		issues.push(issue(`${path}${relative}`, code, message));
	if (!isPlainObject(value)) {
		add('', 'missing-spectral-basis-contract', 'Spectral basis contract must be an object.');
		return issues;
	}
	if (value.version !== SPECTRAL_CONTRACT_VERSION)
		add(
			'.version',
			'unsupported-spectral-contract-version',
			'Unsupported spectral contract version.',
		);
	if (value.kind !== 'linear-spectral-basis')
		add('.kind', 'invalid-spectral-basis-kind', 'Expected a linear spectral basis contract.');
	if (value.basisId !== SPECTRAL_BASIS_ID)
		add('.basisId', 'unknown-spectral-basis-id', `Basis id must be ${SPECTRAL_BASIS_ID}.`);
	if (value.measureTag !== SPECTRAL_MEASURE_TAG)
		add('.measureTag', 'invalid-measure-tag', `Measure tag must be ${SPECTRAL_MEASURE_TAG}.`);
	if (value.dimension !== 3)
		add('.dimension', 'invalid-spectral-dimension', 'Spectral-first basis has dimension 3.');
	const lanes = value.lanes;
	if (!Array.isArray(lanes) || lanes.length !== 3) {
		add('.lanes', 'invalid-spectral-lanes', 'Exactly three ordered spectral lanes are required.');
	} else {
		for (let index = 0; index < lanes.length; index++) {
			const lane = lanes[index];
			const base = `.lanes[${index}]`;
			if (!isPlainObject(lane)) {
				add(base, 'invalid-spectral-lane', 'Lane must be an object.');
				continue;
			}
			if (lane.id !== SPECTRAL_LANE_IDS[index])
				add(
					`${base}.id`,
					'lane-order-mismatch',
					`Lane ${index} must be ${SPECTRAL_LANE_IDS[index]}.`,
				);
			if (lane.index !== index)
				add(`${base}.index`, 'lane-index-mismatch', 'Lane index must match its position.');
			if (lane.kind !== 'signed-dual')
				add(`${base}.kind`, 'invalid-lane-kind', 'Every spectral-first lane is signed-dual.');
			if (lane.signed !== true)
				add(`${base}.signed`, 'signed-lane-required', 'Every signed-dual lane allows sign.');
			if (lane.unit !== 'W')
				add(`${base}.unit`, 'invalid-lane-unit', 'Signed-dual lanes use source radiometric watts.');
			if (typeof lane.label !== 'string' || lane.label.length === 0)
				add(`${base}.label`, 'invalid-lane-label', 'Lane label is required.');
			if (!isPositiveFinite(lane.absoluteBound))
				add(
					`${base}.absoluteBound`,
					'invalid-lane-bound',
					'Lane absolute bound must be positive and finite.',
				);
		}
	}
	const layoutIssues = validateBasisLayout(value.layout, `${path}.layout`);
	issues.push(...layoutIssues);
	if (isPlainObject(value.layout) && Array.isArray(lanes)) {
		try {
			const expected = createBasisLayout(value.layout as unknown as BasisLayout);
			if (basisLayoutKey(expected) !== value.layoutKey)
				add('.layoutKey', 'layout-key-mismatch', 'Basis layout key disagrees with layout.');
		} catch {
			// Layout validation already reported the concrete issues.
		}
	}
	const unitsIssues = validateSourceUnits(value.units, `${path}.units`);
	issues.push(...unitsIssues);
	const fieldIssues = validateFieldUnits(value.fieldUnits, `${path}.fieldUnits`);
	issues.push(...fieldIssues);
	if (isPlainObject(value.units)) {
		const units = value.units as unknown as SourceUnits;
		if (units.kind !== 'radiometric' || units.powerUnit !== 'W')
			add('.units', 'invalid-spectral-source-units', 'Spectral-first uses radiometric watts.');
		if (units.spectral?.kind !== 'coupled-spectral')
			add(
				'.units.spectral',
				'spectral-model-required',
				'Spectral-first requires coupled-spectral units.',
			);
		else {
			if (units.spectral.observer !== 'cie-1931-2deg')
				add('.units.spectral.observer', 'unsupported-observer', 'Observer must be cie-1931-2deg.');
			if (
				units.spectral.basisVersion !== 1 ||
				units.spectral.minNm !== LAMBDA_MIN_NM ||
				units.spectral.maxNm !== LAMBDA_MAX_NM
			)
				add(
					'.units.spectral',
					'spectral-domain-mismatch',
					'Spectral basis must pin 380–780 nm basis version 1.',
				);
		}
		if (value.sourceUnitsKey !== sourceUnitsKey(units))
			add('.sourceUnitsKey', 'source-units-key-mismatch', 'Source units key disagrees with units.');
		if (
			value.spectralModel &&
			spectralModelKey(value.spectralModel as SpectralModel) !== spectralModelKey(units.spectral)
		)
			add('.spectralModel', 'spectral-model-key-mismatch', 'Spectral model disagrees with units.');
		if (Array.isArray(lanes) && isPlainObject(value.layout)) {
			const compat = validateBasisUnitsCompatibility(value.layout as unknown as BasisLayout, units);
			for (const entry of compat)
				issues.push(
					issue(`${path}${entry.path.replace(/^\$\.basisLayout/, '')}`, entry.code, entry.message),
				);
		}
	}
	const normalization = value.normalization;
	if (!isPlainObject(normalization)) {
		add('.normalization', 'missing-normalization', 'Spectral normalization is required.');
	} else {
		if (normalization.kind !== 'signed-linear-dual')
			add(
				'.normalization.kind',
				'invalid-normalization',
				'Normalization must be signed-linear-dual.',
			);
		if (normalization.jointPdf !== LAMBDA_PDF)
			add(
				'.normalization.jointPdf',
				'invalid-joint-pdf',
				'Joint wavelength PDF must equal LAMBDA_PDF.',
			);
		if (normalization.extensiveWeightLaw !== 'conditional-integrand-divided-by-pdf')
			add(
				'.normalization.extensiveWeightLaw',
				'invalid-weight-law',
				'Weight law must divide the conditional integrand by the PDF.',
			);
		if (normalization.clamped !== false)
			add(
				'.normalization.clamped',
				'linear-channel-clamp-forbidden',
				'Linear spectral lanes are never clamped.',
			);
	}
	const bounds = value.bounds;
	if (!isPlainObject(bounds)) {
		add('.bounds', 'missing-absolute-bounds', 'Absolute bounds are required.');
	} else {
		if (bounds.boundSource !== 'source-power-times-dual-weight-over-area')
			add(
				'.bounds.boundSource',
				'invalid-bound-source',
				'Bounds must derive from source power, dual weight and area.',
			);
		if (!isPositiveFinite(bounds.referencePowerW) || !isPositiveFinite(bounds.referenceAreaM2))
			add(
				'.bounds',
				'invalid-bound-reference',
				'Bound reference power and area must be positive and finite.',
			);
		const laneBounds = bounds.laneAbsoluteBounds;
		if (
			!Array.isArray(laneBounds) ||
			laneBounds.length !== 3 ||
			!laneBounds.every((bound) => isPositiveFinite(bound))
		)
			add(
				'.bounds.laneAbsoluteBounds',
				'invalid-lane-absolute-bounds',
				'Three positive finite lane bounds are required.',
			);
		else if (
			isPositiveFinite(bounds.referencePowerW) &&
			isPositiveFinite(bounds.referenceAreaM2) &&
			Array.isArray(lanes)
		) {
			const expected = spectralLaneAbsoluteBounds({
				sourcePowerW: bounds.referencePowerW,
				receiverAreaM2: bounds.referenceAreaM2,
			});
			for (let k = 0; k < 3; k++) {
				const laneBound = Array.isArray(lanes[k]) ? undefined : lanes[k]?.absoluteBound;
				if (laneBound !== laneBounds[k])
					add(
						`.bounds.laneAbsoluteBounds[${k}]`,
						'lane-bound-mismatch',
						'Lane bound disagrees with lane entry.',
					);
				if (Math.abs(laneBounds[k] - expected[k]) > 1e-6 * Math.max(1, expected[k]))
					add(
						`.bounds.laneAbsoluteBounds[${k}]`,
						'lane-bound-inconsistent',
						'Lane bound disagrees with dual weight bound.',
					);
			}
		}
	}
	if (typeof value.key !== 'string' || value.key.length === 0) {
		add('.key', 'missing-contract-key', 'Spectral basis key is required.');
	} else {
		const { key, ...body } = value;
		if (encodeCanonicalTuple(['g4-spectral-basis/v1', body]) !== key)
			add('.key', 'contract-key-mismatch', 'Contract key disagrees with contract content.');
	}
	return issues;
}

export function readSpectralBasisContract(
	value: unknown,
	path = '$',
):
	| { readonly ok: true; readonly value: SpectralBasisContract }
	| { readonly ok: false; readonly issues: ValidationIssue[] } {
	const issues = validateSpectralBasisContract(value, path);
	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as SpectralBasisContract };
}

export type SpectralSamplingContract = {
	readonly version: typeof SPECTRAL_CONTRACT_VERSION;
	readonly kind: 'wavelength-sampling';
	readonly law: 'full-domain-sampling';
	/** Wavelengths one path carries, one per equal stratum; each keeps the marginal law above. */
	readonly coupledLanes: number;
	readonly domain: { readonly minNm: 380; readonly maxNm: 780 };
	readonly proposal: {
		readonly kind: 'uniform' | 'uniform-floor-mixture';
		readonly unconditionalPdfMin: number;
		readonly unconditionalPdfMax: number;
		readonly jointPdfNormalization: 1;
		readonly normalizationResidual: number;
		readonly proposalModel?: SpectralImportanceProposal;
		readonly strata?: readonly SpectralStratum[];
		readonly summary?: WavelengthPlanSummary;
	};
	readonly weightLaw: {
		readonly kind: 'extensive-weight';
		readonly formula: 'conditionalIntegrand / pdf';
		readonly homogeneousInSourceRadiometry: true;
	};
	readonly conditionalLaw: {
		readonly independence: 'wavelength-conditional-on-root';
		readonly achromaticProposalPerRoot: true;
	};
	readonly key: string;
};

export function createSpectralSamplingContract(
	args: {
		readonly proposal?: SpectralImportanceProposal;
		readonly strata?: readonly SpectralStratum[];
	} = {},
): SpectralSamplingContract {
	let proposal: SpectralSamplingContract['proposal'];
	if (args.proposal && args.strata) {
		const issues = validateSpectralWavelengthPlan(args.proposal, args.strata);
		if (issues.length) throw new G4ContractError('SpectralSamplingContract', issues);
		const summary = wavelengthPlanSummary(args.proposal, args.strata);
		proposal = {
			kind: 'uniform-floor-mixture',
			unconditionalPdfMin: summary.pdfMin,
			unconditionalPdfMax: summary.pdfMax,
			jointPdfNormalization: 1,
			normalizationResidual: summary.normalizationResidual,
			proposalModel: args.proposal,
			strata: args.strata,
			summary,
		};
	} else if (args.proposal || args.strata) {
		throw new G4ContractError('SpectralSamplingContract', [
			issue(
				'$.strata',
				'incomplete-wavelength-plan',
				'An importance proposal requires both the proposal and its strata.',
			),
		]);
	} else {
		const uniformPdf = 1 / (LAMBDA_MAX_NM - LAMBDA_MIN_NM);
		if (Math.abs(uniformPdf - LAMBDA_PDF) > 1e-15) {
			throw new G4ContractError('SpectralSamplingContract', [
				issue('$.pdf', 'invalid-uniform-pdf', 'Uniform wavelength PDF disagrees with LAMBDA_PDF.'),
			]);
		}
		proposal = {
			kind: 'uniform',
			unconditionalPdfMin: uniformPdf,
			unconditionalPdfMax: uniformPdf,
			jointPdfNormalization: 1,
			normalizationResidual: 0,
		};
	}
	const body = {
		version: SPECTRAL_CONTRACT_VERSION,
		kind: 'wavelength-sampling' as const,
		law: 'full-domain-sampling' as const,
		coupledLanes: args.proposal ? 1 : SPECTRAL_BUNDLE_LANES,
		domain: { minNm: LAMBDA_MIN_NM, maxNm: LAMBDA_MAX_NM } as const,
		proposal,
		weightLaw: {
			kind: 'extensive-weight' as const,
			formula: 'conditionalIntegrand / pdf' as const,
			homogeneousInSourceRadiometry: true as const,
		},
		conditionalLaw: {
			independence: 'wavelength-conditional-on-root' as const,
			achromaticProposalPerRoot: true as const,
		},
	};
	const key = encodeCanonicalTuple(['g4-spectral-sampling/v1', body]);
	return freezeContract({ ...body, key });
}

export const DEFAULT_SPECTRAL_SAMPLING: SpectralSamplingContract = createSpectralSamplingContract();

export const DEFAULT_SPECTRAL_PRODUCTION_CONTRACT = freezeContract({
	basisId: SPECTRAL_BASIS_ID,
	basisKey: DEFAULT_SPECTRAL_BASIS.key,
	layoutKey: DEFAULT_SPECTRAL_BASIS.layoutKey,
	samplingKey: DEFAULT_SPECTRAL_SAMPLING.key,
	dimension: DEFAULT_SPECTRAL_BASIS.dimension,
	measureTag: SPECTRAL_MEASURE_TAG,
} as const);

export function validateSpectralSamplingContract(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const add = (relative: string, code: string, message: string) =>
		issues.push(issue(`${path}${relative}`, code, message));
	if (!isPlainObject(value)) {
		add('', 'missing-spectral-sampling-contract', 'Spectral sampling contract must be an object.');
		return issues;
	}
	if (value.version !== SPECTRAL_CONTRACT_VERSION)
		add(
			'.version',
			'unsupported-spectral-contract-version',
			'Unsupported spectral contract version.',
		);
	if (value.kind !== 'wavelength-sampling')
		add('.kind', 'invalid-sampling-kind', 'Expected a wavelength sampling contract.');
	if (value.coupledLanes !== 1 && value.coupledLanes !== SPECTRAL_BUNDLE_LANES)
		add('.coupledLanes', 'invalid-coupled-lanes', 'Production paths carry one wavelength bundle.');
	if (value.law !== 'full-domain-sampling')
		add('.law', 'invalid-wavelength-law', 'Spectral wavelength law must be full-domain-sampling.');
	if (
		!isPlainObject(value.domain) ||
		value.domain.minNm !== LAMBDA_MIN_NM ||
		value.domain.maxNm !== LAMBDA_MAX_NM
	)
		add('.domain', 'spectral-domain-mismatch', 'Wavelength domain must be 380–780 nm.');
	const proposal = value.proposal;
	if (!isPlainObject(proposal)) {
		add('.proposal', 'missing-pdf-normalization', 'Wavelength PDF normalization is required.');
	} else {
		if (proposal.kind !== 'uniform' && proposal.kind !== 'uniform-floor-mixture')
			add(
				'.proposal.kind',
				'invalid-proposal-kind',
				'Proposal is uniform or uniform-floor-mixture.',
			);
		if (proposal.jointPdfNormalization !== 1)
			add(
				'.proposal.jointPdfNormalization',
				'joint-pdf-not-normalized',
				'Joint PDF normalization must equal one.',
			);
		if (!isFiniteNumber(proposal.unconditionalPdfMin) || proposal.unconditionalPdfMin <= 0)
			add(
				'.proposal.unconditionalPdfMin',
				'pdf-not-positive',
				'Unconditional PDF must stay strictly positive.',
			);
		if (!isFiniteNumber(proposal.unconditionalPdfMax) || proposal.unconditionalPdfMax <= 0)
			add(
				'.proposal.unconditionalPdfMax',
				'pdf-not-positive',
				'Unconditional PDF must stay strictly positive.',
			);
		if (
			!isFiniteNumber(proposal.normalizationResidual) ||
			Math.abs(proposal.normalizationResidual) > 1e-9
		)
			add(
				'.proposal.normalizationResidual',
				'pdf-normalization-residual',
				'Wavelength PDF must integrate to one.',
			);
		if (proposal.kind === 'uniform') {
			if (
				proposal.unconditionalPdfMin !== LAMBDA_PDF ||
				proposal.unconditionalPdfMax !== LAMBDA_PDF
			)
				add('.proposal', 'invalid-uniform-pdf', 'Uniform wavelength PDF must equal LAMBDA_PDF.');
		} else if (proposal.proposalModel && proposal.strata) {
			const planIssues = validateSpectralWavelengthPlan(
				proposal.proposalModel,
				proposal.strata,
				`${path}.proposal`,
			);
			issues.push(...planIssues);
		} else {
			add('.proposal.strata', 'missing-strata', 'A mixture proposal requires its strata.');
		}
	}
	if (!isPlainObject(value.weightLaw)) {
		add('.weightLaw', 'missing-weight-law', 'Extensive weight law is required.');
	} else {
		if (
			value.weightLaw.kind !== 'extensive-weight' ||
			value.weightLaw.formula !== 'conditionalIntegrand / pdf'
		)
			add(
				'.weightLaw',
				'invalid-weight-law',
				'Weight law must be conditional integrand divided by PDF.',
			);
		if (value.weightLaw.homogeneousInSourceRadiometry !== true)
			add(
				'.weightLaw',
				'nonhomogeneous-weight-law',
				'Weight law must stay homogeneous in source radiometry.',
			);
	}
	if (
		!isPlainObject(value.conditionalLaw) ||
		value.conditionalLaw.independence !== 'wavelength-conditional-on-root' ||
		value.conditionalLaw.achromaticProposalPerRoot !== true
	)
		add(
			'.conditionalLaw',
			'invalid-conditional-law',
			'Wavelength is conditional on the root with one achromatic proposal.',
		);
	if (typeof value.key !== 'string' || value.key.length === 0) {
		add('.key', 'missing-contract-key', 'Spectral sampling key is required.');
	} else {
		const { key, ...body } = value;
		if (encodeCanonicalTuple(['g4-spectral-sampling/v1', body]) !== key)
			add('.key', 'contract-key-mismatch', 'Sampling key disagrees with content.');
	}
	return issues;
}

export function spectralResponseDescriptorKey(descriptor: ResponseDescriptor): string {
	// One authoritative response identity: reuse the Stage 4a/4c descriptor key
	// instead of maintaining a second, drifting tuple schema.
	return responseDescriptorKey(descriptor);
}

export function spectralResponseSpanKey(
	query: ResponseSpanQuery,
	descriptor: ResponseDescriptor,
): string {
	return encodeCanonicalTuple([
		'g4-response-span/v1',
		query,
		spectralResponseDescriptorKey(descriptor),
	]);
}

export type SpectralResponseContract = {
	readonly version: typeof SPECTRAL_CONTRACT_VERSION;
	readonly kind: 'receiver-response';
	readonly descriptor: ResponseDescriptor;
	readonly descriptorKey: string;
	readonly family: ResponseFamily;
	readonly query: ResponseSpanQuery;
	readonly spanKey: string;
	readonly span: {
		readonly requiredMoments: readonly string[];
		readonly alternativeRequiredMoments?: readonly (readonly string[])[];
		readonly canChange: readonly string[];
		readonly invalidates: readonly string[];
		readonly approval: string;
	};
	readonly frame: ResponseFrame;
	readonly frameValid: boolean;
	readonly responseValid: boolean;
	readonly basisCompatibility: { readonly ok: boolean; readonly issues: readonly string[] };
	readonly key: string;
};

function responseBasisCompatibility(descriptor: ResponseDescriptor): {
	readonly ok: boolean;
	readonly issues: readonly string[];
} {
	const issues: string[] = [];
	const model = descriptor.spectral;
	if (model.kind === 'rgb') {
		issues.push('rgb-descriptor-is-comparison-control');
	} else if (model.kind === 'monochromatic') {
		issues.push('monochromatic-descriptor-not-coupled-spectral');
	} else {
		if (model.observer !== 'cie-1931-2deg') issues.push('unsupported-observer');
		if (model.basisVersion !== 1) issues.push('unsupported-basis-version');
		if (model.minNm !== LAMBDA_MIN_NM || model.maxNm !== LAMBDA_MAX_NM)
			issues.push('spectral-range-mismatch');
		if (model.quadrature !== 'shared-nodes' && model.quadrature !== 'coupled-lanes')
			issues.push('unsupported-quadrature');
	}
	return { ok: issues.length === 0, issues };
}

export function createSpectralResponseContract(
	descriptor: ResponseDescriptor,
): SpectralResponseContract {
	const parsed = readResponseDescriptor(descriptor);
	if (!parsed.ok) throw new G4ContractError('SpectralResponseContract', parsed.issues);
	const row = responseSpanRow(descriptor.query);
	if (!row)
		throw new G4ContractError('SpectralResponseContract', [
			issue(
				'$.query',
				'unknown-response-span',
				`Unknown response span query ${String(descriptor.query)}.`,
			),
		]);
	const compatibility = responseBasisCompatibility(descriptor);
	const descriptorKey = spectralResponseDescriptorKey(descriptor);
	const spanKey = spectralResponseSpanKey(descriptor.query, descriptor);
	const body = {
		version: SPECTRAL_CONTRACT_VERSION,
		kind: 'receiver-response' as const,
		descriptor,
		descriptorKey,
		family: descriptor.family,
		query: descriptor.query,
		spanKey,
		span: {
			requiredMoments: [...row.requiredMoments],
			...(row.alternativeRequiredMoments
				? { alternativeRequiredMoments: row.alternativeRequiredMoments.map((set) => [...set]) }
				: {}),
			canChange: [...row.canChange],
			invalidates: [...row.invalidates],
			approval: row.approval,
		},
		frame: descriptor.frame,
		frameValid:
			(descriptor.frame.parity === 1 || descriptor.frame.parity === -1) &&
			typeof descriptor.frame.frameGeneration === 'string' &&
			descriptor.frame.frameGeneration.length > 0,
		responseValid: validateResponseDescriptor(descriptor).length === 0,
		basisCompatibility: compatibility,
	};
	const key = encodeCanonicalTuple(['g4-spectral-response/v1', body]);
	return freezeContract({ ...body, key });
}

export function validateSpectralResponseContract(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		return [
			issue(
				path,
				'missing-spectral-response-contract',
				'Spectral response contract must be an object.',
			),
		];
	}
	if (value.version !== SPECTRAL_CONTRACT_VERSION)
		issues.push(
			issue(
				`${path}.version`,
				'unsupported-spectral-contract-version',
				'Unsupported contract version.',
			),
		);
	if (value.kind !== 'receiver-response')
		issues.push(
			issue(`${path}.kind`, 'invalid-response-kind', 'Expected receiver-response contract.'),
		);
	const descriptorIssues = validateResponseDescriptor(value.descriptor, `${path}.descriptor`);
	issues.push(...descriptorIssues);
	const descriptorValue = isPlainObject(value.descriptor) ? value.descriptor : null;
	if (descriptorValue && typeof descriptorValue.query === 'string') {
		const row = RESPONSE_SPAN_MATRIX.find((entry) => entry.query === descriptorValue.query);
		if (!row)
			issues.push(
				issue(`${path}.descriptor.query`, 'unknown-response-span', 'Unknown response span query.'),
			);
		else if (
			value.spanKey !==
			spectralResponseSpanKey(row.query, descriptorValue as unknown as ResponseDescriptor)
		)
			issues.push(
				issue(
					`${path}.spanKey`,
					'response-span-key-mismatch',
					'Response span key disagrees with descriptor.',
				),
			);
	}
	if (value.frameValid !== true)
		issues.push(
			issue(`${path}.frameValid`, 'invalid-response-frame', 'Response frame is invalid.'),
		);
	if (value.responseValid !== true)
		issues.push(
			issue(
				`${path}.responseValid`,
				'invalid-response-descriptor',
				'Response descriptor is invalid.',
			),
		);
	if (isPlainObject(value.basisCompatibility) && value.basisCompatibility.ok !== true)
		issues.push(
			issue(
				`${path}.basisCompatibility`,
				'response-basis-mismatch',
				'Response descriptor is not coupled-spectral.',
			),
		);
	if (typeof value.key !== 'string' || value.key.length === 0) {
		issues.push(issue(`${path}.key`, 'missing-contract-key', 'Response contract key is required.'));
	} else {
		const { key, ...body } = value;
		if (encodeCanonicalTuple(['g4-spectral-response/v1', body]) !== key)
			issues.push(
				issue(`${path}.key`, 'contract-key-mismatch', 'Response key disagrees with content.'),
			);
	}
	return issues;
}

export const SPECTRAL_PROJECTION_POLICY = freezeContract({
	linearComposition: true,
	observer: 'cie-1931-2deg',
	observerRankingRow: OBSERVER_Y_WEIGHTS,
	displayMetric: 'rec709-display',
	displayLuminanceRow: REC709_Y_WEIGHTS,
	singleFinalDisplayProjection: true,
	clampLinearChannels: false,
} as const);

export function spectralObserverLuminance(dual: readonly number[]): number {
	return (
		OBSERVER_Y_WEIGHTS[0] * (dual[0] ?? 0) +
		OBSERVER_Y_WEIGHTS[1] * (dual[1] ?? 0) +
		OBSERVER_Y_WEIGHTS[2] * (dual[2] ?? 0)
	);
}

export function spectralDisplayLuminance(dual: readonly number[]): number {
	return (
		REC709_Y_WEIGHTS[0] * (dual[0] ?? 0) +
		REC709_Y_WEIGHTS[1] * (dual[1] ?? 0) +
		REC709_Y_WEIGHTS[2] * (dual[2] ?? 0)
	);
}

export type SpectralSourceRankEntry = {
	readonly sourceId: string;
	readonly dual: readonly number[];
	readonly gain?: number;
};

/**
 * Linear observer source ranking for WS6 top-K membership: descending captured
 * flux observer luminance, tie by source ID code units. Ranking is linear in
 * the lanes for nonnegative gains.
 */
export function rankSpectralSources(
	entries: readonly SpectralSourceRankEntry[],
): readonly { readonly sourceId: string; readonly yObserver: number; readonly rank: number }[] {
	const scored = entries.map((entry) => {
		const gain = entry.gain ?? 1;
		if (!isFiniteNumber(gain) || gain < 0)
			throw new G4ContractError('SpectralSourceRanking', [
				issue('$.entries', 'invalid-source-gain', 'Source gain must be finite and nonnegative.'),
			]);
		if (!entry.dual || entry.dual.length !== 3 || !entry.dual.every(isFiniteNumber))
			throw new G4ContractError('SpectralSourceRanking', [
				issue(
					'$.entries',
					'invalid-source-lanes',
					'Source spectral lanes must be three finite numbers.',
				),
			]);
		return { sourceId: entry.sourceId, yObserver: gain * spectralObserverLuminance(entry.dual) };
	});
	scored.sort((a, b) =>
		b.yObserver !== a.yObserver
			? b.yObserver - a.yObserver
			: a.sourceId < b.sourceId
				? -1
				: a.sourceId > b.sourceId
					? 1
					: 0,
	);
	return scored.map((entry, rank) => ({ ...entry, rank }));
}

export function projectSpectralDisplay(dual: readonly number[]): NonNegativeDisplayProjection {
	if (!dual || dual.length !== 3 || !dual.every(isFiniteNumber))
		throw new G4ContractError('SpectralDisplayProjection', [
			issue('$.dual', 'invalid-signed-dual', 'Display projection requires three finite lanes.'),
		]);
	return projectDisplayNonNegative({ dual: [dual[0], dual[1], dual[2]] }, 'rec709-display');
}

export type SpectralGainProportionality = {
	readonly ok: boolean;
	readonly factor: number;
	readonly maxAbsError: number;
	readonly maxRelativeError: number;
};

/**
 * Verify `scaled = factor · base` on every lane within tolerance. Zero factor
 * requires exact zero lanes; a hidden positive-base channel remains sampled.
 */
export function checkSpectralGainProportionality(args: {
	readonly base: readonly number[];
	readonly scaled: readonly number[];
	readonly factor: number;
	readonly absoluteTolerance?: number;
	readonly relativeTolerance?: number;
}): SpectralGainProportionality {
	if (!isFiniteNumber(args.factor) || args.factor < 0)
		throw new G4ContractError('SpectralGainProportionality', [
			issue('$.factor', 'invalid-gain', 'Gain factor must be finite and nonnegative.'),
		]);
	if (
		args.base.length !== args.scaled.length ||
		args.base.some((value) => !isFiniteNumber(value)) ||
		args.scaled.some((value) => !isFiniteNumber(value))
	)
		throw new G4ContractError('SpectralGainProportionality', [
			issue(
				'$.base',
				'invalid-lane-vector',
				'Base and scaled lanes must be finite and equal length.',
			),
		]);
	const absTol = args.absoluteTolerance ?? 1e-12;
	const relTol = args.relativeTolerance ?? 1e-9;
	let maxAbsError = 0;
	let maxRelativeError = 0;
	for (let k = 0; k < args.base.length; k++) {
		const expected = args.factor * args.base[k]!;
		const error = Math.abs(args.scaled[k]! - expected);
		maxAbsError = Math.max(maxAbsError, error);
		maxRelativeError = Math.max(
			maxRelativeError,
			error / Math.max(Math.abs(expected), Math.abs(args.scaled[k]!), 1e-30),
		);
	}
	if (args.factor === 0) {
		const exactZero = args.scaled.every((value) => value === 0);
		return freezeContract({
			ok: exactZero,
			factor: 0,
			maxAbsError: args.scaled.reduce((max, value) => Math.max(max, Math.abs(value)), 0),
			maxRelativeError: args.scaled.some((value) => value !== 0) ? 1 : 0,
		});
	}
	return freezeContract({
		ok: maxAbsError <= absTol || maxRelativeError <= relTol,
		factor: args.factor,
		maxAbsError,
		maxRelativeError,
	});
}

export type SpectralFrozenReuseCheck = {
	readonly ok: boolean;
	readonly reasons: readonly string[];
	readonly factor: number;
};

/**
 * WS6 frozen-field reuse gate. Gains multiply linear lanes only; basis,
 * response-span and replay identity must be identical, and a changed stored
 * gain is a transport change (weights 1; relative gain edits replay).
 */
export function checkSpectralFrozenReuse(args: {
	readonly previous: {
		readonly basisKey: string;
		readonly responseSpanKey?: string | null;
		readonly replayKey?: string | null;
		readonly storedGain: number;
	};
	readonly next: {
		readonly basisKey: string;
		readonly responseSpanKey?: string | null;
		readonly replayKey?: string | null;
		readonly storedGain: number;
		readonly gain: number;
	};
}): SpectralFrozenReuseCheck {
	const reasons: string[] = [];
	if (args.previous.basisKey !== args.next.basisKey) reasons.push('basis-changed');
	if ((args.previous.responseSpanKey ?? null) !== (args.next.responseSpanKey ?? null))
		reasons.push('response-span-changed');
	if ((args.previous.replayKey ?? null) !== (args.next.replayKey ?? null))
		reasons.push('replay-identity-changed');
	if (args.previous.storedGain !== args.next.storedGain) reasons.push('stored-gain-changed');
	if (
		!isPositiveFinite(args.previous.storedGain) ||
		!isFiniteNumber(args.next.gain) ||
		args.next.gain < 0
	)
		reasons.push('invalid-gain');
	const factor =
		reasons.includes('invalid-gain') || args.previous.storedGain <= 0
			? 0
			: args.next.gain / args.previous.storedGain;
	if (!isFiniteNumber(factor)) reasons.push('non-finite-gain-factor');
	return freezeContract({
		ok: reasons.length === 0,
		reasons: [...new Set(reasons)].sort(),
		factor: reasons.includes('non-finite-gain-factor') ? 0 : factor,
	});
}

export function packedCovarianceLength(dimension: number): number {
	if (!isPositiveInteger(dimension))
		throw new G4ContractError('SpectralCovariance', [
			issue('$.dimension', 'invalid-dimension', 'Covariance dimension must be a positive integer.'),
		]);
	return (dimension * (dimension + 1)) / 2;
}

export function packCovarianceUpper(full: readonly (readonly number[])[]): readonly number[] {
	const dimension = full.length;
	const upper: number[] = [];
	for (let i = 0; i < dimension; i++) {
		if (full[i]!.length !== dimension)
			throw new G4ContractError('SpectralCovariance', [
				issue('$.full', 'invalid-covariance-shape', 'Covariance matrix must be square.'),
			]);
		for (let j = i; j < dimension; j++) {
			const value = full[i]![j]!;
			if (!isFiniteNumber(value))
				throw new G4ContractError('SpectralCovariance', [
					issue('$.full', 'non-finite-covariance', 'Covariance entries must be finite.'),
				]);
		}
	}
	// Validate symmetry and finiteness before packing.
	for (let i = 0; i < dimension; i++) {
		for (let j = 0; j < dimension; j++) {
			const value = full[i]![j]!;
			if (!isFiniteNumber(value))
				throw new G4ContractError('SpectralCovariance', [
					issue('$.full', 'non-finite-covariance', 'Covariance entries must be finite.'),
				]);
			if (j >= i) upper.push(value);
			else if (Math.abs(value - full[j]![i]!) > 1e-12 * Math.max(1, Math.abs(value)))
				throw new G4ContractError('SpectralCovariance', [
					issue('$.full', 'asymmetric-covariance', 'Covariance matrix must be symmetric.'),
				]);
		}
	}
	return freezeContract(upper);
}

export function unpackCovarianceUpper(
	upper: readonly number[],
	dimension: number,
): readonly (readonly number[])[] {
	if (upper.length !== packedCovarianceLength(dimension))
		throw new G4ContractError('SpectralCovariance', [
			issue('$.upper', 'invalid-packed-length', 'Packed covariance length must equal D(D+1)/2.'),
		]);
	const full: number[][] = Array.from({ length: dimension }, () =>
		new Array<number>(dimension).fill(0),
	);
	let cursor = 0;
	for (let i = 0; i < dimension; i++) {
		for (let j = i; j < dimension; j++) {
			const value = upper[cursor++]!;
			if (!isFiniteNumber(value))
				throw new G4ContractError('SpectralCovariance', [
					issue('$.upper', 'non-finite-covariance', 'Covariance entries must be finite.'),
				]);
			full[i]![j] = value;
			full[j]![i] = value;
		}
	}
	return freezeContract(full.map((row) => freezeContract(row)));
}

export type SpectralStorageSizing = {
	readonly dimension: number;
	readonly meanEntriesPerLeaf: number;
	readonly covarianceUpperEntriesPerLeaf: number;
	readonly rawBytesPerSourceReplicate: number;
	readonly rawMomentBytes: number;
	readonly packedCovarianceLength: number;
};

/**
 * WS6 packed storage sizing for the actual spectral dimension D:
 * per source and replicate raw FP64 bytes are `8 (L + domains)(D + D(D+1)/2)`.
 */
export function spectralStorageSizing(args: {
	readonly dimension: number;
	readonly leaves: number;
	readonly domains: number;
	readonly sources: number;
	readonly replicates: number;
}): SpectralStorageSizing {
	const issues: ValidationIssue[] = [];
	if (!isPositiveInteger(args.dimension))
		issues.push(issue('$.dimension', 'invalid-dimension', 'Dimension must be a positive integer.'));
	for (const key of ['leaves', 'domains', 'sources', 'replicates'] as const) {
		if (!Number.isInteger(args[key]) || args[key] < 0)
			issues.push(issue(`$.${key}`, 'invalid-count', `${key} must be a nonnegative integer.`));
	}
	if (issues.length) throw new G4ContractError('SpectralStorageSizing', issues);
	const d = args.dimension;
	const upper = packedCovarianceLength(d);
	const meanEntries = d;
	const covarianceEntries = upper;
	const valuesPerBlock = meanEntries + covarianceEntries;
	const rawBytesPerSourceReplicate = 8 * (args.leaves + args.domains) * valuesPerBlock;
	return freezeContract({
		dimension: d,
		meanEntriesPerLeaf: meanEntries,
		covarianceUpperEntriesPerLeaf: covarianceEntries,
		rawBytesPerSourceReplicate,
		rawMomentBytes: rawBytesPerSourceReplicate * args.sources * args.replicates,
		packedCovarianceLength: upper,
	});
}

export const SPECTRAL_REPLAY_INVALIDATION_CAUSES = freezeContract([
	'basis-changed',
	'sampling-law-changed',
	'stratification-changed',
	'quadrature-changed',
	'suffix-response-changed',
	'replay-manifest-changed',
	'response-span-changed',
	'material-generation-changed',
	'frame-changed',
	'stored-gain-changed',
	'geometry-changed',
	'coverage-changed',
	'proposal-epoch-changed',
] as const);

export type SpectralReplayIdentity = {
	readonly version: typeof SPECTRAL_CONTRACT_VERSION;
	readonly kind: 'spectral-replay-identity';
	readonly basisKey: string;
	readonly samplingKey: string;
	readonly domain: { readonly minNm: 380; readonly maxNm: 780 };
	readonly conditionalLaw: 'wavelength-conditional-on-root';
	readonly quadrature: {
		readonly quadratureId: string;
		readonly replayManifestKey: string;
		readonly suffixKey: string;
		readonly nodeCount: number | null;
	};
	readonly responseSpanKey: string | null;
	readonly materialGeneration?: string | null;
	readonly frameGeneration?: string | null;
	readonly storedGain?: number;
	readonly geometryKey?: string | null;
	readonly coverageKey?: string | null;
	readonly proposalEpoch?: string | null;
	readonly key: string;
};

export function spectralSuffixKey(args: {
	readonly quadratureId: string;
	readonly replayManifestKey: string;
	readonly nodeCount?: number;
	readonly responseSpanKey?: string | null;
}): string {
	return encodeCanonicalTuple([
		'g4-spectral-suffix/v1',
		args.quadratureId,
		args.replayManifestKey,
		args.nodeCount ?? null,
		args.responseSpanKey ?? null,
	]);
}

export function createSpectralReplayIdentity(args: {
	readonly basis: SpectralBasisContract;
	readonly sampling: SpectralSamplingContract;
	readonly quadratureId: string;
	readonly replayManifestKey: string;
	readonly nodeCount?: number;
	readonly responseSpanKey?: string | null;
	readonly materialGeneration?: string | null;
	readonly frameGeneration?: string | null;
	readonly storedGain?: number;
	readonly geometryKey?: string | null;
	readonly coverageKey?: string | null;
	readonly proposalEpoch?: string | null;
}): SpectralReplayIdentity {
	const issues: ValidationIssue[] = [];
	if (typeof args.quadratureId !== 'string' || args.quadratureId.length === 0)
		issues.push(issue('$.quadratureId', 'invalid-quadrature-id', 'Quadrature id is required.'));
	if (typeof args.replayManifestKey !== 'string' || args.replayManifestKey.length === 0)
		issues.push(
			issue(
				'$.replayManifestKey',
				'invalid-replay-manifest-key',
				'Replay manifest key is required.',
			),
		);
	if (issues.length) throw new G4ContractError('SpectralReplayIdentity', issues);
	const suffixKey = spectralSuffixKey({
		quadratureId: args.quadratureId,
		replayManifestKey: args.replayManifestKey,
		...(args.nodeCount !== undefined ? { nodeCount: args.nodeCount } : {}),
		responseSpanKey: args.responseSpanKey ?? null,
	});
	const body = {
		version: SPECTRAL_CONTRACT_VERSION,
		kind: 'spectral-replay-identity' as const,
		basisKey: args.basis.key,
		samplingKey: args.sampling.key,
		domain: { minNm: LAMBDA_MIN_NM, maxNm: LAMBDA_MAX_NM } as const,
		conditionalLaw: 'wavelength-conditional-on-root' as const,
		quadrature: {
			quadratureId: args.quadratureId,
			replayManifestKey: args.replayManifestKey,
			suffixKey,
			nodeCount: args.nodeCount ?? null,
		},
		responseSpanKey: args.responseSpanKey ?? null,
		...(args.materialGeneration !== undefined
			? { materialGeneration: args.materialGeneration }
			: {}),
		...(args.frameGeneration !== undefined ? { frameGeneration: args.frameGeneration } : {}),
		...(args.storedGain !== undefined ? { storedGain: args.storedGain } : {}),
		...(args.geometryKey !== undefined ? { geometryKey: args.geometryKey } : {}),
		...(args.coverageKey !== undefined ? { coverageKey: args.coverageKey } : {}),
		...(args.proposalEpoch !== undefined ? { proposalEpoch: args.proposalEpoch } : {}),
	};
	const key = encodeCanonicalTuple(['g4-spectral-replay/v1', body]);
	return freezeContract({ ...body, key });
}

export function spectralReplayMatches(
	previous: SpectralReplayIdentity,
	next: SpectralReplayIdentity,
): { readonly same: boolean; readonly reasons: readonly string[] } {
	const reasons: string[] = [];
	if (previous.basisKey !== next.basisKey) reasons.push('basis-changed');
	if (previous.samplingKey !== next.samplingKey) reasons.push('sampling-law-changed');
	if (previous.quadrature.quadratureId !== next.quadrature.quadratureId)
		reasons.push('quadrature-changed');
	if (previous.quadrature.replayManifestKey !== next.quadrature.replayManifestKey)
		reasons.push('replay-manifest-changed');
	if (previous.quadrature.suffixKey !== next.quadrature.suffixKey)
		reasons.push('suffix-response-changed');
	if ((previous.responseSpanKey ?? null) !== (next.responseSpanKey ?? null))
		reasons.push('response-span-changed');
	if ((previous.materialGeneration ?? null) !== (next.materialGeneration ?? null))
		reasons.push('material-generation-changed');
	if ((previous.frameGeneration ?? null) !== (next.frameGeneration ?? null))
		reasons.push('frame-changed');
	if ((previous.storedGain ?? null) !== (next.storedGain ?? null))
		reasons.push('stored-gain-changed');
	if ((previous.geometryKey ?? null) !== (next.geometryKey ?? null))
		reasons.push('geometry-changed');
	if ((previous.coverageKey ?? null) !== (next.coverageKey ?? null))
		reasons.push('coverage-changed');
	if ((previous.proposalEpoch ?? null) !== (next.proposalEpoch ?? null))
		reasons.push('proposal-epoch-changed');
	return { same: reasons.length === 0, reasons: [...new Set(reasons)].sort() };
}

export type SpectralProductionContract = {
	readonly version: typeof SPECTRAL_CONTRACT_VERSION;
	readonly kind: 'spectral-production-contract';
	readonly basis: SpectralBasisContract;
	readonly sampling: SpectralSamplingContract;
	readonly response: SpectralResponseContract | null;
	readonly replay: SpectralReplayIdentity | null;
	readonly observerProjection: typeof SPECTRAL_PROJECTION_POLICY;
	readonly storage: {
		readonly dimension: number;
		readonly packedCovarianceLength: number;
		readonly rawBytesPerSourceReplicate: number;
	};
	readonly invalidations: typeof SPECTRAL_REPLAY_INVALIDATION_CAUSES;
	readonly key: string;
};

/**
 * One bundled descriptor for WS6 and production wiring. `response` and `replay`
 * are optional because a plan may be built before a caster is admitted; when
 * present they are validated against the same basis.
 */
export function createSpectralProductionContract(
	args: {
		readonly basis?: SpectralBasisContract;
		readonly sampling?: SpectralSamplingContract;
		readonly responseDescriptor?: ResponseDescriptor;
		readonly replay?: Omit<
			Parameters<typeof createSpectralReplayIdentity>[0],
			'basis' | 'sampling' | 'responseSpanKey'
		>;
	} = {},
): SpectralProductionContract {
	const basis = args.basis ?? DEFAULT_SPECTRAL_BASIS;
	const sampling = args.sampling ?? DEFAULT_SPECTRAL_SAMPLING;
	const basisIssues = validateSpectralBasisContract(basis);
	if (basisIssues.length) throw new G4ContractError('SpectralProductionContract', basisIssues);
	const samplingIssues = validateSpectralSamplingContract(sampling);
	if (samplingIssues.length)
		throw new G4ContractError('SpectralProductionContract', samplingIssues);
	const response = args.responseDescriptor
		? createSpectralResponseContract(args.responseDescriptor)
		: null;
	if (response && !response.basisCompatibility.ok) {
		throw new G4ContractError('SpectralProductionContract', [
			issue(
				'$.responseDescriptor.spectral',
				'response-basis-mismatch',
				`Response descriptor is not compatible with the spectral basis: ${response.basisCompatibility.issues.join(', ')}.`,
			),
		]);
	}
	const replay = args.replay
		? createSpectralReplayIdentity({
				...args.replay,
				basis,
				sampling,
				...(response ? { responseSpanKey: response.spanKey } : {}),
			})
		: null;
	const sizing = spectralStorageSizing({
		dimension: basis.dimension,
		leaves: 1,
		domains: 0,
		sources: 1,
		replicates: 1,
	});
	const body = {
		version: SPECTRAL_CONTRACT_VERSION,
		kind: 'spectral-production-contract' as const,
		basis,
		sampling,
		response,
		replay,
		observerProjection: SPECTRAL_PROJECTION_POLICY,
		storage: {
			dimension: basis.dimension,
			packedCovarianceLength: sizing.packedCovarianceLength,
			rawBytesPerSourceReplicate: sizing.rawBytesPerSourceReplicate,
		},
		invalidations: SPECTRAL_REPLAY_INVALIDATION_CAUSES,
	};
	const key = encodeCanonicalTuple(['g4-spectral-production/v1', body]);
	return freezeContract({ ...body, key });
}

export function spectralContractKey(contract: SpectralProductionContract): string {
	return contract.key;
}

export type { SpectralRgb };
