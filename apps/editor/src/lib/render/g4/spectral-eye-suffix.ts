/**
 * G4 Stage 4b · dispersive eye suffix common-node quadrature join and replay
 * (E14).
 *
 * Incoming spectral samples and the dispersive suffix response share one
 * common wavelength domain and node set. The product is evaluated at the same
 * node before a single final dual projection at the eye. The naive control
 * projects both sides to RGB at the boundary and multiplies RGB channelwise,
 * exposing colour and dispersion-order error.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, projection } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPositiveFinite,
	isPositiveInteger,
	isPlainObject,
	issue,
	type ValidationIssue,
} from './contract';
import type { SpectralRgb } from './spectral-moments';

const WIDTH_NM = LAMBDA_MAX_NM - LAMBDA_MIN_NM;
const DOMAIN_TOLERANCE = 1e-9;

export type EyeSpectralDomain = {
	readonly minNm: number;
	readonly maxNm: number;
};

export type EyeQuadratureNode = {
	readonly nodeKey: string;
	readonly wavelengthNm: number;
	readonly integrationWeightNm: number;
	readonly selectionProbability: number;
};

export type DispersiveEyeQuadrature = {
	readonly kind: 'dispersive-eye-suffix-quadrature';
	readonly quadratureId: string;
	readonly replayManifestKey: string;
	readonly domain: EyeSpectralDomain;
	readonly nodes: readonly EyeQuadratureNode[];
};

export type CommonNodeSpectralField = {
	readonly kind: 'common-node-spectral-field';
	readonly domain: EyeSpectralDomain;
	readonly nodes: readonly {
		readonly nodeKey: string;
		readonly wavelengthNm: number;
		readonly measure: number;
	}[];
};

export type CommonNodeSuffixResponse = {
	readonly kind: 'common-node-suffix-response';
	readonly domain: EyeSpectralDomain;
	readonly nodes: readonly {
		readonly nodeKey: string;
		readonly wavelengthNm: number;
		readonly response: number;
	}[];
};

export type DispersiveEyeSuffixJoin = {
	readonly kind: 'dispersive-eye-suffix-join';
	readonly method: 'common-node-quadrature';
	readonly quadratureId: string;
	readonly replayManifestKey: string;
	readonly domain: EyeSpectralDomain;
	readonly nodeCount: number;
	readonly rgb: SpectralRgb;
	readonly incidentPower: number;
	readonly transmittedPower: number;
	readonly dualProjectionCount: 1;
	readonly projectedBeforeSuffix: false;
	readonly clamped: false;
};

export type DispersiveEyeSuffixReplay = {
	readonly kind: 'dispersive-eye-suffix-replay';
	readonly quadratureId: string;
	readonly replayManifestKey: string;
	readonly selectedNodeKey: string;
	readonly selectedWavelengthNm: number;
	readonly selectionProbability: number;
	readonly estimatorWeight: number;
	readonly incoming: number;
	readonly suffix: number;
	readonly rgb: SpectralRgb;
	readonly dualProjectionCount: 1;
	readonly projectedBeforeSuffix: false;
	readonly clamped: false;
};

export type DispersiveEyeSuffixRgbBoundary = {
	readonly kind: 'dispersive-eye-suffix-rgb-boundary';
	readonly method: 'rgb-boundary-handoff';
	readonly quadratureId: string;
	readonly incomingRgb: SpectralRgb;
	readonly suffixRgb: SpectralRgb;
	readonly rgb: SpectralRgb;
	readonly dualProjectionCount: 2;
	readonly projectedBeforeSuffix: true;
	readonly projectedAfterSuffix: true;
	readonly clamped: false;
};

export type EyeSuffixComparison = {
	readonly kind: 'dispersive-eye-suffix-comparison';
	readonly joinedRgb: SpectralRgb;
	readonly rgbBoundaryRgb: SpectralRgb;
	readonly signedDifference: SpectralRgb;
	readonly maxAbsDifference: number;
	readonly relativeError: number;
	readonly joinedRadiometricPower: number;
	readonly rgbBoundaryLuminanceRatio: number;
	readonly note: string;
};

export type EyeSuffixPrismOrder = {
	readonly kind: 'eye-suffix-prism-order';
	readonly hueErrorMaxDeg: number;
	readonly hueErrorMeanDeg: number;
	readonly circularOrderInversions: number;
	readonly circularOrderPairs: number;
	readonly prismOrderPreserved: boolean;
};

export type EyeSuffixPrismOrderWitness = {
	readonly jointRgb: SpectralRgb;
	readonly boundaryRgb: SpectralRgb;
	readonly wavelengthNm: number;
};

function add(issues: ValidationIssue[], path: string, code: string, message: string): void {
	issues.push(issue(path, code, message));
}

function domainMatches(a: EyeSpectralDomain, b: EyeSpectralDomain): boolean {
	return (
		Math.abs(a.minNm - b.minNm) <= DOMAIN_TOLERANCE &&
		Math.abs(a.maxNm - b.maxNm) <= DOMAIN_TOLERANCE
	);
}

function validateDomain(domain: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(domain)) {
		add(issues, path, 'invalid-spectral-domain', 'Spectral domain must be an object.');
		return;
	}
	if (domain.minNm !== LAMBDA_MIN_NM || domain.maxNm !== LAMBDA_MAX_NM) {
		add(
			issues,
			path,
			'spectral-domain-mismatch',
			'Dispersive eye suffix requires the pinned 380–780 nm domain.',
		);
	}
}

/** Validate an EyeDispersiveReplayInput payload (quadrature plus common-node pair). */
export function validateDispersiveEyeReplayInput(value: unknown): ValidationIssue[] {
	if (!isPlainObject(value)) {
		return [
			issue(
				'$',
				'invalid-dispersive-replay-input',
				'Dispersive replay input must contain quadrature, incoming and suffix.',
			),
		];
	}
	const quadratureIssues = validateDispersiveEyeQuadrature(value.quadrature);
	if (quadratureIssues.length) return quadratureIssues;
	try {
		validateFieldAndSuffix(
			value.quadrature as DispersiveEyeQuadrature,
			value.incoming,
			value.suffix,
		);
	} catch (error) {
		if (error instanceof G4ContractError) return [...error.issues];
		throw error;
	}
	return [];
}

export function validateDispersiveEyeQuadrature(value: unknown): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		add(issues, '$.quadrature', 'invalid-eye-quadrature', 'Quadrature must be an object.');
		return issues;
	}
	if (value.kind !== 'dispersive-eye-suffix-quadrature') {
		add(issues, '$.quadrature.kind', 'invalid-eye-quadrature', 'Unknown quadrature kind.');
	}
	if (typeof value.quadratureId !== 'string' || value.quadratureId.length === 0) {
		add(issues, '$.quadrature.quadratureId', 'invalid-quadrature-id', 'Quadrature id is required.');
	}
	if (typeof value.replayManifestKey !== 'string' || value.replayManifestKey.length === 0) {
		add(
			issues,
			'$.quadrature.replayManifestKey',
			'invalid-replay-key',
			'Replay manifest key is required.',
		);
	}
	validateDomain(value.domain, '$.quadrature.domain', issues);
	if (!Array.isArray(value.nodes) || value.nodes.length === 0 || value.nodes.length > 4096) {
		add(issues, '$.quadrature.nodes', 'invalid-quadrature-nodes', 'Quadrature needs 1–4096 nodes.');
		return issues;
	}
	const seenKeys = new Set<string>();
	let weightSum = 0;
	let probabilitySum = 0;
	for (let index = 0; index < value.nodes.length; index++) {
		const node = value.nodes[index];
		const path = `$.quadrature.nodes[${index}]`;
		if (!isPlainObject(node)) {
			add(issues, path, 'invalid-quadrature-node', 'Node must be an object.');
			continue;
		}
		if (typeof node.nodeKey !== 'string' || node.nodeKey.length === 0) {
			add(issues, `${path}.nodeKey`, 'invalid-node-key', 'Node key must be nonempty.');
		} else if (seenKeys.has(node.nodeKey)) {
			add(issues, `${path}.nodeKey`, 'duplicate-node-key', `Duplicate node key "${node.nodeKey}".`);
		} else {
			seenKeys.add(node.nodeKey);
		}
		if (
			!isFiniteNumber(node.wavelengthNm) ||
			node.wavelengthNm < LAMBDA_MIN_NM ||
			node.wavelengthNm > LAMBDA_MAX_NM
		) {
			add(
				issues,
				`${path}.wavelengthNm`,
				'wavelength-out-of-range',
				'Node wavelength must lie in 380–780 nm.',
			);
		}
		if (index > 0) {
			const previous = value.nodes[index - 1];
			if (
				isPlainObject(previous) &&
				isFiniteNumber(previous.wavelengthNm) &&
				isFiniteNumber(node.wavelengthNm) &&
				node.wavelengthNm <= previous.wavelengthNm
			) {
				add(
					issues,
					`${path}.wavelengthNm`,
					'non-increasing-wavelengths',
					'Quadrature nodes must be strictly increasing in wavelength.',
				);
			}
		}
		if (!isPositiveFinite(node.integrationWeightNm)) {
			add(
				issues,
				`${path}.integrationWeightNm`,
				'invalid-integration-weight',
				'Integration weight must be positive and finite.',
			);
		} else {
			weightSum += node.integrationWeightNm;
		}
		if (!isPositiveFinite(node.selectionProbability) || node.selectionProbability > 1) {
			add(
				issues,
				`${path}.selectionProbability`,
				'invalid-selection-probability',
				'Selection probability must lie in (0, 1].',
			);
		} else {
			probabilitySum += node.selectionProbability;
		}
	}
	if (Math.abs(weightSum - WIDTH_NM) > 1e-6) {
		add(
			issues,
			'$.quadrature.nodes',
			'integration-weight-normalization',
			'Integration weights must sum to 400 nm.',
		);
	}
	if (Math.abs(probabilitySum - 1) > 1e-9) {
		add(
			issues,
			'$.quadrature.nodes',
			'selection-probability-normalization',
			'Selection probabilities must sum to one.',
		);
	}
	return issues;
}

export function createDispersiveEyeQuadrature(args: {
	readonly quadratureId: string;
	readonly replayManifestKey: string;
	readonly nodes: readonly EyeQuadratureNode[];
}): DispersiveEyeQuadrature {
	const candidate: DispersiveEyeQuadrature = {
		kind: 'dispersive-eye-suffix-quadrature',
		quadratureId: args.quadratureId,
		replayManifestKey: args.replayManifestKey,
		domain: { minNm: LAMBDA_MIN_NM, maxNm: LAMBDA_MAX_NM },
		nodes: args.nodes.map((node) => ({ ...node })),
	};
	const issues = validateDispersiveEyeQuadrature(candidate);
	if (issues.length) throw new G4ContractError('DispersiveEyeQuadrature', issues);
	return freezeContract(candidate);
}

/** Deterministic uniform shared-node quadrature over 380–780 nm. */
export function createUniformEyeQuadrature(
	nodeCount = 32,
	quadratureId = 'stage-4b-uniform-eye',
): DispersiveEyeQuadrature {
	if (!isPositiveInteger(nodeCount) || nodeCount > 4096) {
		throw new G4ContractError('DispersiveEyeQuadrature', [
			issue('$.nodeCount', 'invalid-node-count', 'Node count must be a positive integer.'),
		]);
	}
	const width = WIDTH_NM / nodeCount;
	const nodes: EyeQuadratureNode[] = [];
	for (let index = 0; index < nodeCount; index++) {
		nodes.push({
			nodeKey: `eye-node-${String(index).padStart(4, '0')}`,
			wavelengthNm: LAMBDA_MIN_NM + (index + 0.5) * width,
			integrationWeightNm: width,
			selectionProbability: 1 / nodeCount,
		});
	}
	return createDispersiveEyeQuadrature({
		quadratureId,
		replayManifestKey: `replay-${quadratureId}`,
		nodes,
	});
}

function validateFieldAndSuffix(
	quadrature: DispersiveEyeQuadrature,
	incoming: unknown,
	suffix: unknown,
): void {
	const issues = validateDispersiveEyeQuadrature(quadrature);
	const quadratureById = new Map(quadrature.nodes.map((node) => [node.nodeKey, node]));
	const checkNodes = (
		value: unknown,
		kind: 'common-node-spectral-field' | 'common-node-suffix-response',
		path: string,
		valueKey: 'measure' | 'response',
	): void => {
		if (!isPlainObject(value)) {
			add(issues, path, 'invalid-common-node-input', `${kind} must be an object.`);
			return;
		}
		if (value.kind !== kind) {
			add(issues, `${path}.kind`, 'invalid-common-node-input', `Expected ${kind}.`);
		}
		if (isPlainObject(value.domain)) {
			const domain = value.domain as unknown as EyeSpectralDomain;
			if (!domainMatches(domain, quadrature.domain)) {
				add(
					issues,
					`${path}.domain`,
					'spectral-domain-mismatch',
					'Incoming field and suffix must share the quadrature spectral domain.',
				);
			}
		} else {
			add(issues, `${path}.domain`, 'invalid-spectral-domain', 'Spectral domain is required.');
		}
		if (!Array.isArray(value.nodes)) {
			add(issues, `${path}.nodes`, 'invalid-common-node-input', 'Nodes must be an array.');
			return;
		}
		if (value.nodes.length !== quadrature.nodes.length) {
			add(
				issues,
				`${path}.nodes`,
				'node-set-mismatch',
				'Common-node input must contain exactly the quadrature nodes.',
			);
		}
		const seen = new Set<string>();
		for (let index = 0; index < value.nodes.length; index++) {
			const node = value.nodes[index];
			const nodePath = `${path}.nodes[${index}]`;
			if (!isPlainObject(node)) {
				add(issues, nodePath, 'invalid-common-node', 'Node must be an object.');
				continue;
			}
			const expected =
				typeof node.nodeKey === 'string' ? quadratureById.get(node.nodeKey) : undefined;
			if (!expected) {
				add(
					issues,
					`${nodePath}.nodeKey`,
					'node-set-mismatch',
					'Node key does not belong to the shared quadrature.',
				);
			} else if (seen.has(node.nodeKey as string)) {
				add(issues, `${nodePath}.nodeKey`, 'duplicate-node-key', 'Duplicate node key.');
			} else {
				seen.add(node.nodeKey as string);
			}
			if (
				!isFiniteNumber(node.wavelengthNm) ||
				node.wavelengthNm < LAMBDA_MIN_NM ||
				node.wavelengthNm > LAMBDA_MAX_NM
			) {
				add(
					issues,
					`${nodePath}.wavelengthNm`,
					'wavelength-out-of-range',
					'Node wavelength must lie in 380–780 nm.',
				);
			} else if (
				expected &&
				Math.abs(node.wavelengthNm - expected.wavelengthNm) > DOMAIN_TOLERANCE
			) {
				add(
					issues,
					`${nodePath}.wavelengthNm`,
					'node-wavelength-mismatch',
					'Common-node wavelength must match the shared quadrature node.',
				);
			}
			if (valueKey === 'measure') {
				if (!isNonNegativeFinite(node.measure)) {
					add(
						issues,
						`${nodePath}.measure`,
						'invalid-spectral-measure',
						'Incident spectral measure must be finite and nonnegative.',
					);
				}
			} else if (!isNonNegativeFinite(node.response)) {
				add(
					issues,
					`${nodePath}.response`,
					'invalid-suffix-response',
					'Suffix response must be finite and nonnegative.',
				);
			}
		}
	};
	checkNodes(incoming, 'common-node-spectral-field', '$.incoming', 'measure');
	checkNodes(suffix, 'common-node-suffix-response', '$.suffix', 'response');
	if (issues.length) throw new G4ContractError('DispersiveEyeSuffixJoin', issues);
}

function alignedNodePairs(
	quadrature: DispersiveEyeQuadrature,
	incoming: CommonNodeSpectralField,
	suffix: CommonNodeSuffixResponse,
): readonly {
	readonly node: EyeQuadratureNode;
	readonly measure: number;
	readonly response: number;
}[] {
	const incomingByKey = new Map(incoming.nodes.map((node) => [node.nodeKey, node]));
	const suffixByKey = new Map(suffix.nodes.map((node) => [node.nodeKey, node]));
	return quadrature.nodes.map((node) => ({
		node,
		measure: incomingByKey.get(node.nodeKey)!.measure,
		response: suffixByKey.get(node.nodeKey)!.response,
	}));
}

/** Common-node spectral quadrature join with one final dual projection. */
export function joinDispersiveEyeSuffix(args: {
	readonly quadrature: DispersiveEyeQuadrature;
	readonly incoming: CommonNodeSpectralField;
	readonly suffix: CommonNodeSuffixResponse;
}): DispersiveEyeSuffixJoin {
	validateFieldAndSuffix(args.quadrature, args.incoming, args.suffix);
	const pairs = alignedNodePairs(args.quadrature, args.incoming, args.suffix);
	const rgb = [0, 0, 0];
	let incidentPower = 0;
	let transmittedPower = 0;
	for (const pair of pairs) {
		const w = projection(pair.node.wavelengthNm);
		const contribution = pair.node.integrationWeightNm * pair.measure;
		incidentPower += contribution;
		const transmitted = contribution * pair.response;
		transmittedPower += transmitted;
		for (let c = 0; c < 3; c++) rgb[c]! += transmitted * w[c]!;
	}
	return freezeContract<DispersiveEyeSuffixJoin>({
		kind: 'dispersive-eye-suffix-join',
		method: 'common-node-quadrature',
		quadratureId: args.quadrature.quadratureId,
		replayManifestKey: args.quadrature.replayManifestKey,
		domain: {
			minNm: args.quadrature.domain.minNm,
			maxNm: args.quadrature.domain.maxNm,
		},
		nodeCount: pairs.length,
		rgb: [rgb[0]!, rgb[1]!, rgb[2]!],
		incidentPower,
		transmittedPower,
		dualProjectionCount: 1,
		projectedBeforeSuffix: false,
		clamped: false,
	});
}

/** One-sample replay path: select one node with probability p, weight 1/p once. */
export function replayDispersiveEyeSuffix(args: {
	readonly quadrature: DispersiveEyeQuadrature;
	readonly incoming: CommonNodeSpectralField;
	readonly suffix: CommonNodeSuffixResponse;
	readonly uniform: number;
}): DispersiveEyeSuffixReplay {
	const issues = validateDispersiveEyeQuadrature(args.quadrature);
	if (!isFiniteNumber(args.uniform) || args.uniform < 0 || args.uniform >= 1) {
		add(issues, '$.uniform', 'invalid-uniform', 'Replay uniform must lie in [0, 1).');
	}
	if (issues.length) throw new G4ContractError('DispersiveEyeSuffixReplay', issues);
	validateFieldAndSuffix(args.quadrature, args.incoming, args.suffix);
	const pairs = alignedNodePairs(args.quadrature, args.incoming, args.suffix);
	let cumulative = 0;
	let selected = pairs[pairs.length - 1]!;
	for (const pair of pairs) {
		cumulative += pair.node.selectionProbability;
		if (args.uniform < cumulative) {
			selected = pair;
			break;
		}
	}
	const estimatorWeight = selected.node.integrationWeightNm / selected.node.selectionProbability;
	const w = projection(selected.node.wavelengthNm);
	const transmitted = estimatorWeight * selected.measure * selected.response;
	return freezeContract<DispersiveEyeSuffixReplay>({
		kind: 'dispersive-eye-suffix-replay',
		quadratureId: args.quadrature.quadratureId,
		replayManifestKey: args.quadrature.replayManifestKey,
		selectedNodeKey: selected.node.nodeKey,
		selectedWavelengthNm: selected.node.wavelengthNm,
		selectionProbability: selected.node.selectionProbability,
		estimatorWeight,
		incoming: selected.measure,
		suffix: selected.response,
		rgb: [transmitted * w[0], transmitted * w[1], transmitted * w[2]],
		dualProjectionCount: 1,
		projectedBeforeSuffix: false,
		clamped: false,
	});
}

/** Naive RGB-boundary handoff: project both sides to RGB, then multiply. */
export function evaluateRgbBoundaryHandoff(args: {
	readonly quadrature: DispersiveEyeQuadrature;
	readonly incoming: CommonNodeSpectralField;
	readonly suffix: CommonNodeSuffixResponse;
}): DispersiveEyeSuffixRgbBoundary {
	validateFieldAndSuffix(args.quadrature, args.incoming, args.suffix);
	const pairs = alignedNodePairs(args.quadrature, args.incoming, args.suffix);
	const incomingRgb = [0, 0, 0];
	const suffixRgb = [0, 0, 0];
	for (const pair of pairs) {
		const w = projection(pair.node.wavelengthNm);
		const weight = pair.node.integrationWeightNm;
		for (let c = 0; c < 3; c++) {
			incomingRgb[c]! += weight * pair.measure * w[c]!;
			suffixRgb[c]! += weight * pair.response * w[c]!;
		}
	}
	return freezeContract<DispersiveEyeSuffixRgbBoundary>({
		kind: 'dispersive-eye-suffix-rgb-boundary',
		method: 'rgb-boundary-handoff',
		quadratureId: args.quadrature.quadratureId,
		incomingRgb: [incomingRgb[0]!, incomingRgb[1]!, incomingRgb[2]!],
		suffixRgb: [suffixRgb[0]!, suffixRgb[1]!, suffixRgb[2]!],
		rgb: [
			incomingRgb[0]! * suffixRgb[0]!,
			incomingRgb[1]! * suffixRgb[1]!,
			incomingRgb[2]! * suffixRgb[2]!,
		],
		dualProjectionCount: 2,
		projectedBeforeSuffix: true,
		projectedAfterSuffix: true,
		clamped: false,
	});
}

export function compareEyeSuffixResults(
	joined: DispersiveEyeSuffixJoin,
	boundary: DispersiveEyeSuffixRgbBoundary,
): EyeSuffixComparison {
	const difference: SpectralRgb = [
		joined.rgb[0] - boundary.rgb[0],
		joined.rgb[1] - boundary.rgb[1],
		joined.rgb[2] - boundary.rgb[2],
	];
	const maxAbsDifference = Math.max(
		Math.abs(difference[0]),
		Math.abs(difference[1]),
		Math.abs(difference[2]),
	);
	const joinedMax = Math.max(
		Math.abs(joined.rgb[0]),
		Math.abs(joined.rgb[1]),
		Math.abs(joined.rgb[2]),
		1e-12,
	);
	return freezeContract<EyeSuffixComparison>({
		kind: 'dispersive-eye-suffix-comparison',
		joinedRgb: joined.rgb,
		rgbBoundaryRgb: boundary.rgb,
		signedDifference: difference,
		maxAbsDifference,
		relativeError: maxAbsDifference / joinedMax,
		joinedRadiometricPower: joined.transmittedPower,
		rgbBoundaryLuminanceRatio:
			Math.max(Math.abs(boundary.rgb[0]), Math.abs(boundary.rgb[1]), Math.abs(boundary.rgb[2])) /
			joinedMax,
		note: 'Common-node join multiplies at the same wavelength before the single final dual projection; the RGB boundary control multiplies independently projected spectra.',
	});
}

function hueAngle(rgb: SpectralRgb): number {
	return Math.atan2(Math.sqrt(3) * (rgb[1] - rgb[2]), 2 * rgb[0] - rgb[1] - rgb[2]);
}

function circularDifference(a: number, b: number): number {
	let difference = a - b;
	while (difference > Math.PI) difference -= 2 * Math.PI;
	while (difference < -Math.PI) difference += 2 * Math.PI;
	return difference;
}

/**
 * Prism-order dispersion witness. Monochromatic probes at the shared nodes are
 * positive scalars times `projection(λ)` in the joint path, so their hue order
 * is the exact spectral order; the RGB-boundary path applies one fixed channel
 * mask and can warp or invert that circular hue order.
 */
export function measureEyeSuffixPrismOrder(
	quadrature: DispersiveEyeQuadrature,
	suffix: CommonNodeSuffixResponse,
): EyeSuffixPrismOrder {
	const issues = validateDispersiveEyeQuadrature(quadrature);
	if (!isPlainObject(suffix)) {
		add(issues, '$.suffix', 'invalid-common-node-input', 'Suffix response is required.');
	} else {
		if (suffix.kind !== 'common-node-suffix-response') {
			add(issues, '$.suffix.kind', 'invalid-common-node-input', 'Expected common-node suffix.');
		}
		if (isPlainObject(suffix.domain)) {
			const domain = suffix.domain as unknown as EyeSpectralDomain;
			if (!domainMatches(domain, quadrature.domain)) {
				add(
					issues,
					'$.suffix.domain',
					'spectral-domain-mismatch',
					'Suffix must share the quadrature domain.',
				);
			}
		} else {
			add(issues, '$.suffix.domain', 'invalid-spectral-domain', 'Suffix domain is required.');
		}
		if (!Array.isArray(suffix.nodes)) {
			add(issues, '$.suffix.nodes', 'invalid-common-node-input', 'Suffix nodes are required.');
		}
	}
	if (issues.length) throw new G4ContractError('EyeSuffixPrismOrder', issues);
	const suffixByKey = new Map(suffix.nodes.map((node) => [node.nodeKey, node.response]));
	for (const node of quadrature.nodes) {
		const response = suffixByKey.get(node.nodeKey);
		if (response === undefined || !isNonNegativeFinite(response)) {
			throw new G4ContractError('EyeSuffixPrismOrder', [
				issue(
					'$.suffix.nodes',
					'node-set-mismatch',
					'Suffix must provide one nonnegative response for every shared node.',
				),
			]);
		}
	}
	const suffixRgb = [0, 0, 0];
	for (const node of quadrature.nodes) {
		const w = projection(node.wavelengthNm);
		const response = suffixByKey.get(node.nodeKey)!;
		for (let c = 0; c < 3; c++) suffixRgb[c]! += node.integrationWeightNm * response * w[c]!;
	}
	const witnesses: {
		wavelengthNm: number;
		jointRgb: SpectralRgb;
		boundaryRgb: SpectralRgb;
	}[] = [];
	for (const node of quadrature.nodes) {
		const w = projection(node.wavelengthNm);
		const response = suffixByKey.get(node.nodeKey)!;
		if (response <= 0) continue;
		const joint: SpectralRgb = [w[0], w[1], w[2]];
		const boundary: SpectralRgb = [
			w[0] * suffixRgb[0]!,
			w[1] * suffixRgb[1]!,
			w[2] * suffixRgb[2]!,
		];
		const norm = Math.hypot(joint[0], joint[1], joint[2]);
		if (norm <= 1e-9) continue;
		witnesses.push({ wavelengthNm: node.wavelengthNm, jointRgb: joint, boundaryRgb: boundary });
	}
	let hueErrorSum = 0;
	let hueErrorMax = 0;
	const jointHues = witnesses.map((witness) => hueAngle(witness.jointRgb));
	const boundaryHues = witnesses.map((witness) => hueAngle(witness.boundaryRgb));
	for (let index = 0; index < witnesses.length; index++) {
		const error = Math.abs(circularDifference(jointHues[index]!, boundaryHues[index]!));
		hueErrorSum += error;
		hueErrorMax = Math.max(hueErrorMax, error);
	}
	let inversions = 0;
	let pairs = 0;
	for (let i = 0; i < witnesses.length; i++) {
		for (let j = i + 1; j < witnesses.length; j++) {
			const jointSign = Math.sign(Math.sin(jointHues[i]! - jointHues[j]!));
			const boundarySign = Math.sign(Math.sin(boundaryHues[i]! - boundaryHues[j]!));
			if (jointSign === 0 || boundarySign === 0) continue;
			pairs++;
			if (jointSign !== boundarySign) inversions++;
		}
	}
	return freezeContract<EyeSuffixPrismOrder>({
		kind: 'eye-suffix-prism-order',
		hueErrorMaxDeg: (hueErrorMax * 180) / Math.PI,
		hueErrorMeanDeg: witnesses.length > 0 ? (hueErrorSum / witnesses.length) * (180 / Math.PI) : 0,
		circularOrderInversions: inversions,
		circularOrderPairs: pairs,
		prismOrderPreserved: inversions === 0,
	});
}

export function buildCommonNodeWitness(
	quadrature: DispersiveEyeQuadrature,
	incomingEvaluator: (wavelengthNm: number) => number,
	suffixEvaluator: (wavelengthNm: number) => number,
): {
	readonly incoming: CommonNodeSpectralField;
	readonly suffix: CommonNodeSuffixResponse;
	readonly fieldDomain: EyeSpectralDomain;
} {
	const issues = validateDispersiveEyeQuadrature(quadrature);
	if (issues.length) throw new G4ContractError('DispersiveEyeQuadrature', issues);
	const incomingNodes: { nodeKey: string; wavelengthNm: number; measure: number }[] = [];
	const suffixNodes: { nodeKey: string; wavelengthNm: number; response: number }[] = [];
	for (const node of quadrature.nodes) {
		const measure = incomingEvaluator(node.wavelengthNm);
		const response = suffixEvaluator(node.wavelengthNm);
		if (!isNonNegativeFinite(measure) || !isNonNegativeFinite(response)) {
			throw new G4ContractError('DispersiveEyeSuffixJoin', [
				issue(
					'$.nodes',
					'invalid-common-node-value',
					'Incoming measures and suffix responses must be finite and nonnegative.',
				),
			]);
		}
		incomingNodes.push({
			nodeKey: node.nodeKey,
			wavelengthNm: node.wavelengthNm,
			measure,
		});
		suffixNodes.push({
			nodeKey: node.nodeKey,
			wavelengthNm: node.wavelengthNm,
			response,
		});
	}
	const domain: EyeSpectralDomain = {
		minNm: quadrature.domain.minNm,
		maxNm: quadrature.domain.maxNm,
	};
	return freezeContract({
		incoming: {
			kind: 'common-node-spectral-field',
			domain,
			nodes: incomingNodes,
		},
		suffix: {
			kind: 'common-node-suffix-response',
			domain,
			nodes: suffixNodes,
		},
		fieldDomain: domain,
	});
}
