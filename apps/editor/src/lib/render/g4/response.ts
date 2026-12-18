/**
 * G4 · resolved response descriptors and validation.
 *
 * A descriptor binds one Stage 4a diffuse family to its resolved material,
 * spectral model, frame, span query, required moments and angular basis.
 * Membership in retained Q exchange is separate from incident measurement
 * eligibility. A family whose material path does not match the actual G3/C2
 * evaluator fails closed.
 */
import type { SurfaceShading } from '../optics/types';
import {
	G4_IDENTITY_VERSION,
	G4_RECIPE_VERSION,
	assertValid,
	freezeContract,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPlainObject,
	isPositiveInteger,
	issue,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { responseFamilyCompatibilityIssues } from './response-eval';
import { RESPONSE_SPAN_MATRIX, requiredMomentsSatisfied } from './response-span';
import {
	MOMENT_REQUIREMENTS,
	type DiffuseResponseFamily,
	type MomentRequirement,
	type ResponseDescriptor,
	type ResponseSpanQuery,
	type TermPropagation,
} from './response-types';
import { C2_WET_FILM_MODEL_VALUES } from './response-types';
import { validateSpectralModel } from './units';

export type {
	AngularBasis,
	DiffuseResponseFamily,
	G4Class,
	InvalidationCause,
	MomentRequirement,
	ResponseDescriptor,
	ResponseFamily,
	ResponseFrame,
	ResponseSpanQuery,
	ResponseSpanRow,
	ResponseTerm,
	ReuseInput,
	TermPropagation,
} from './response-types';
export { MOMENT_REQUIREMENTS } from './response-types';
export {
	RESPONSE_SPAN_MATRIX,
	lambertSpanForSpectral,
	requiredMomentsForQuery,
	requiredMomentsSatisfied,
	responseSpanRow,
	termHasClass,
} from './response-span';

const FAMILIES: readonly DiffuseResponseFamily[] = [
	'lambert-uncoupled',
	'coupled-dielectric-diffuse',
	'charlie-sheen-layered',
];
const QUERIES: readonly ResponseSpanQuery[] = RESPONSE_SPAN_MATRIX.map((row) => row.query);
const MOMENTS = new Set<string>(MOMENT_REQUIREMENTS);
const PROPAGATIONS: readonly TermPropagation[] = ['q-exchange', 'explicit-caustic', 'withheld'];

function checkVec3(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
	options: { readonly nonnegative?: boolean; readonly max?: number } = {},
): boolean {
	if (!Array.isArray(value) || value.length !== 3) {
		issues.push(issue(path, 'invalid-vector', 'Expected a three-component vector.'));
		return false;
	}
	let ok = true;
	for (let index = 0; index < 3; index++) {
		const entry = value[index];
		if (!isFiniteNumber(entry)) {
			issues.push(
				issue(`${path}[${index}]`, 'non-finite-vector', 'Vector components must be finite.'),
			);
			ok = false;
			continue;
		}
		if (options.nonnegative && entry < 0) {
			issues.push(
				issue(`${path}[${index}]`, 'negative-vector', 'Vector components must be nonnegative.'),
			);
			ok = false;
		}
		if (options.max !== undefined && entry > options.max) {
			issues.push(
				issue(
					`${path}[${index}]`,
					'vector-above-range',
					`Vector components must be at most ${options.max}.`,
				),
			);
			ok = false;
		}
	}
	return ok;
}

function checkUnitInterval(value: unknown, path: string, issues: ValidationIssue[]): boolean {
	if (!isFiniteNumber(value) || value < 0 || value > 1) {
		issues.push(issue(path, 'invalid-unit-interval', 'Value must be finite and in [0, 1].'));
		return false;
	}
	return true;
}

function validateShading(value: unknown, path: string, issues: ValidationIssue[]): boolean {
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-shading', 'Resolved shading is required.'));
		return false;
	}
	const before = issues.length;
	checkVec3(value.rho, `${path}.rho`, issues, { nonnegative: true });
	checkVec3(value.f0, `${path}.f0`, issues, { nonnegative: true, max: 1 });
	checkUnitInterval(value.roughness, `${path}.roughness`, issues);
	checkUnitInterval(value.metalness, `${path}.metalness`, issues);
	if (value.anisotropy !== undefined)
		checkUnitInterval(value.anisotropy, `${path}.anisotropy`, issues);
	if (value.clearcoat !== undefined)
		checkUnitInterval(value.clearcoat, `${path}.clearcoat`, issues);
	if (value.clearcoatRoughness !== undefined)
		checkUnitInterval(value.clearcoatRoughness, `${path}.clearcoatRoughness`, issues);
	if (value.sheen !== undefined)
		checkVec3(value.sheen, `${path}.sheen`, issues, { nonnegative: true, max: 1 });
	if (value.sheenRoughness !== undefined)
		checkUnitInterval(value.sheenRoughness, `${path}.sheenRoughness`, issues);
	if (value.ior !== undefined && (!isFiniteNumber(value.ior) || value.ior <= 1)) {
		issues.push(issue(`${path}.ior`, 'invalid-ior', 'IOR must be finite and greater than 1.'));
	}
	if (value.wetFilm !== undefined) validateWetFilmShading(value.wetFilm, `${path}.wetFilm`, issues);
	checkVec3(value.emission, `${path}.emission`, issues, { nonnegative: true });
	if (!Array.isArray(value.labels) || !value.labels.every((label) => typeof label === 'string')) {
		issues.push(issue(`${path}.labels`, 'invalid-labels', 'Labels must be an array of strings.'));
	}
	return issues.length === before;
}

function validateWetFilmShading(value: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'invalid-wet-film', 'Wet film metadata must be an object.'));
		return;
	}
	if (!isFiniteNumber(value.coverage) || value.coverage <= 0 || value.coverage > 1) {
		issues.push(
			issue(
				`${path}.coverage`,
				'invalid-wet-coverage',
				'Wet film coverage must be finite in (0, 1].',
			),
		);
	} else if (value.coverage !== 1) {
		issues.push(
			issue(
				`${path}.coverage`,
				'partial-wet-coverage-requires-bridge',
				'Stage 4c wet descriptors admit full coverage only; partial coverage stays on the exact C2 bridge.',
			),
		);
	}
	if (typeof value.porous !== 'boolean') {
		issues.push(
			issue(`${path}.porous`, 'invalid-porous-flag', 'Wet film porous flag must be boolean.'),
		);
	}
	if (
		value.internalDiffuse !== C2_WET_FILM_MODEL_VALUES.internalDiffuse ||
		value.externalDiffuse !== C2_WET_FILM_MODEL_VALUES.externalDiffuse ||
		value.filmEta !== C2_WET_FILM_MODEL_VALUES.filmEta ||
		value.filmRoughness !== C2_WET_FILM_MODEL_VALUES.filmRoughness
	) {
		issues.push(
			issue(
				path,
				'unsupported-wet-film-model',
				'Wet film metadata must use the exact C2 wetBsdf constants (internalDiffuse 0.5, externalDiffuse 0, filmEta 1.333, filmRoughness 0.12).',
			),
		);
	}
}

function validateFrame(value: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-frame', 'Response frame is required.'));
		return;
	}
	if (!isNonEmptyString(value.frameGeneration))
		issues.push(
			issue(`${path}.frameGeneration`, 'invalid-frame-generation', 'Frame generation is required.'),
		);
	if (
		!['matched-shading-geometric', 'shading-camera-adjoint', 'delta'].includes(
			String(value.normalModel),
		)
	)
		issues.push(issue(`${path}.normalModel`, 'invalid-normal-model', 'Unknown normal model.'));
	if (value.parity !== 1 && value.parity !== -1)
		issues.push(issue(`${path}.parity`, 'invalid-parity', 'Parity must be 1 or -1.'));
}

function validateTerm(
	term: unknown,
	path: string,
	family: DiffuseResponseFamily,
	descriptorClass: 'Q' | 'U',
	expectedId: string,
	issues: ValidationIssue[],
): void {
	if (!isPlainObject(term)) {
		issues.push(issue(path, 'invalid-response-term', 'Response term must be an object.'));
		return;
	}
	if (term.id !== expectedId)
		issues.push(issue(`${path}.id`, 'invalid-term-id', `Expected term id ${expectedId}.`));
	if (term.family !== family)
		issues.push(
			issue(`${path}.family`, 'term-family-mismatch', 'Term family must match the descriptor.'),
		);
	if (term.class !== descriptorClass)
		issues.push(
			issue(`${path}.class`, 'term-class-mismatch', 'Term class must match the descriptor.'),
		);
	if (term.weighting !== 'nonnegative-additive')
		issues.push(
			issue(
				`${path}.weighting`,
				'non-additive-term',
				'Terms decompose additively with nonnegative weights.',
			),
		);
	if (typeof term.separable !== 'boolean')
		issues.push(
			issue(`${path}.separable`, 'invalid-separable', 'Term separability must be boolean.'),
		);
	else if (term.separable !== (family !== 'charlie-sheen-layered'))
		issues.push(
			issue(
				`${path}.separable`,
				'term-separability-mismatch',
				'Only Lambert and coupled dielectric diffuse terms are separable.',
			),
		);
	if (!PROPAGATIONS.includes(term.propagation as TermPropagation))
		issues.push(
			issue(`${path}.propagation`, 'invalid-propagation', 'Unknown propagation membership.'),
		);
	if (typeof term.incidentEligible !== 'boolean')
		issues.push(
			issue(
				`${path}.incidentEligible`,
				'invalid-incident-eligibility',
				'Incident eligibility must be boolean.',
			),
		);
	if (term.class === 'Q' && term.propagation !== 'q-exchange')
		issues.push(
			issue(
				`${path}.propagation`,
				'q-term-not-exchange',
				'Q terms must use q-exchange propagation.',
			),
		);
	if (term.class === 'U' && term.propagation === 'q-exchange')
		issues.push(
			issue(
				`${path}.propagation`,
				'u-term-in-exchange',
				'U terms cannot use q-exchange propagation.',
			),
		);
	if (term.incidentEligible === true && term.propagation === 'withheld')
		issues.push(
			issue(
				`${path}.propagation`,
				'eligible-withheld-term',
				'Incident-eligible terms cannot be withheld.',
			),
		);
}

function validateAngularBasis(value: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-angular-basis', 'An angular basis is required.'));
		return;
	}
	switch (value.kind) {
		case 'none':
			if (value.reason !== 'delta-or-scalar')
				issues.push(
					issue(
						`${path}.reason`,
						'invalid-none-reason',
						'None basis requires delta-or-scalar reason.',
					),
				);
			return;
		case 'scalar-lambert':
			return;
		case 'directional-events':
			if (!isNonEmptyString(value.frameGeneration))
				issues.push(
					issue(
						`${path}.frameGeneration`,
						'invalid-frame-generation',
						'Directional events need a frame generation.',
					),
				);
			if (!isNonEmptyString(value.eventKey))
				issues.push(
					issue(`${path}.eventKey`, 'invalid-event-key', 'Directional events need an event key.'),
				);
			return;
		case 'directional-bins':
			if (!isNonEmptyString(value.frameGeneration))
				issues.push(
					issue(
						`${path}.frameGeneration`,
						'invalid-frame-generation',
						'Directional bins need a frame generation.',
					),
				);
			if (!isPositiveInteger(value.azimuthBins))
				issues.push(
					issue(
						`${path}.azimuthBins`,
						'invalid-azimuth-bins',
						'Azimuth bin count must be a positive integer.',
					),
				);
			if (!isPositiveInteger(value.polarBins))
				issues.push(
					issue(
						`${path}.polarBins`,
						'invalid-polar-bins',
						'Polar bin count must be a positive integer.',
					),
				);
			if (!isNonEmptyString(value.key))
				issues.push(
					issue(`${path}.key`, 'invalid-basis-key', 'Directional bin basis needs a key.'),
				);
			return;
		case 'low-rank-joint':
			if (!isPositiveInteger(value.rank))
				issues.push(
					issue(
						`${path}.rank`,
						'invalid-rank',
						'Joint low-rank basis needs a positive integer rank.',
					),
				);
			if (!isNonEmptyString(value.key))
				issues.push(issue(`${path}.key`, 'invalid-basis-key', 'Low-rank basis needs a key.'));
			return;
		case 'replay':
			if (!isNonEmptyString(value.replayManifestKey))
				issues.push(
					issue(
						`${path}.replayManifestKey`,
						'invalid-replay-key',
						'Replay basis needs a manifest key.',
					),
				);
			return;
		default:
			issues.push(issue(`${path}.kind`, 'unknown-angular-basis', 'Unknown angular basis kind.'));
	}
}

function queryCompatibilityIssue(
	query: ResponseSpanQuery,
	family: DiffuseResponseFamily,
	spectralKind: string | null,
	path: string,
): ValidationIssue | null {
	if (query === 'incident-power') return null;
	if (query === 'incident-rgb') {
		if (family !== 'lambert-uncoupled')
			return issue(
				path,
				'query-family-mismatch',
				'Incident RGB query requires the Lambert family.',
			);
		if (spectralKind !== 'rgb')
			return issue(
				path,
				'query-spectral-mismatch',
				'Incident RGB query requires an RGB spectral model.',
			);
		return null;
	}
	if (query === 'spectral-lambert') {
		if (family !== 'lambert-uncoupled')
			return issue(
				path,
				'query-family-mismatch',
				'Spectral Lambert query requires the Lambert family.',
			);
		if (spectralKind === 'rgb')
			return issue(
				path,
				'query-spectral-mismatch',
				'Spectral Lambert query requires a spectral model.',
			);
		return null;
	}
	if (query === 'coupled-dielectric-diffuse' && family !== 'coupled-dielectric-diffuse')
		return issue(
			path,
			'query-family-mismatch',
			'Coupled diffuse query requires the coupled dielectric family.',
		);
	if (query === 'charlie-sheen-layered' && family !== 'charlie-sheen-layered')
		return issue(path, 'query-family-mismatch', 'Charlie query requires the Charlie sheen family.');
	if (query === 'dispersive-eye-suffix' && spectralKind === 'rgb')
		return issue(
			path,
			'query-spectral-mismatch',
			'Dispersive eye suffix query requires a spectral model.',
		);
	return null;
}

export function validateResponseDescriptor(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(
			issue(path, 'missing-response-descriptor', 'Response descriptor must be an object.'),
		);
		return issues;
	}
	const d = value;
	if (d.recipeVersion !== G4_RECIPE_VERSION)
		issues.push(
			issue(`${path}.recipeVersion`, 'unsupported-recipe-version', 'Unsupported recipe version.'),
		);
	if (d.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (!isNonEmptyString(d.materialGeneration))
		issues.push(
			issue(
				`${path}.materialGeneration`,
				'invalid-material-generation',
				'Material generation is required.',
			),
		);
	if (d.side !== 'front' && d.side !== 'back')
		issues.push(issue(`${path}.side`, 'invalid-side', 'Side must be front or back.'));
	validateFrame(d.frame, `${path}.frame`, issues);
	issues.push(...validateSpectralModel(d.spectral, `${path}.spectral`));
	const shadingOk = validateShading(d.shading, `${path}.shading`, issues);
	const family = d.family as DiffuseResponseFamily;
	if (!FAMILIES.includes(family))
		issues.push(
			issue(`${path}.family`, 'unknown-response-family', 'Unknown diffuse response family.'),
		);
	const descriptorClass = d.class === 'Q' || d.class === 'U' ? d.class : null;
	if (descriptorClass === null)
		issues.push(issue(`${path}.class`, 'invalid-class', 'Descriptor class must be Q or U.'));
	else if (family !== 'lambert-uncoupled' && descriptorClass !== 'U')
		issues.push(
			issue(
				`${path}.class`,
				'non-lambert-must-be-u',
				'Coupled and Charlie diffuse responses are U terms.',
			),
		);
	if (shadingOk && FAMILIES.includes(family))
		issues.push(
			...responseFamilyCompatibilityIssues(family, d.shading as SurfaceShading, `${path}.shading`),
		);
	const query = d.query as ResponseSpanQuery;
	if (!QUERIES.includes(query))
		issues.push(issue(`${path}.query`, 'unknown-span-query', 'Unknown response span query.'));
	else if (FAMILIES.includes(family)) {
		const spectralKind =
			isPlainObject(d.spectral) && typeof d.spectral.kind === 'string' ? d.spectral.kind : null;
		const compatibility = queryCompatibilityIssue(query, family, spectralKind, `${path}.query`);
		if (compatibility) issues.push(compatibility);
	}
	const expectedTerms =
		family === 'lambert-uncoupled'
			? ['lambert']
			: family === 'coupled-dielectric-diffuse'
				? ['coupled']
				: ['sheen', 'base'];
	if (!Array.isArray(d.terms) || d.terms.length !== expectedTerms.length) {
		issues.push(
			issue(`${path}.terms`, 'invalid-terms', 'Descriptor terms do not match the family.'),
		);
	} else if (descriptorClass !== null) {
		for (let index = 0; index < expectedTerms.length; index++) {
			validateTerm(
				d.terms[index],
				`${path}.terms[${index}]`,
				family,
				descriptorClass,
				expectedTerms[index]!,
				issues,
			);
		}
	}
	if (typeof d.incidentEligible !== 'boolean')
		issues.push(
			issue(
				`${path}.incidentEligible`,
				'invalid-incident-eligibility',
				'Incident eligibility must be boolean.',
			),
		);
	if (d.incidentEligible === false && !isNonEmptyString(d.incidentWithheldReason))
		issues.push(
			issue(
				`${path}.incidentWithheldReason`,
				'missing-withheld-reason',
				'Withheld incident eligibility needs a reason.',
			),
		);
	if (typeof d.incidentEligible === 'boolean' && Array.isArray(d.terms)) {
		const anyTermIncidentEligible = d.terms.some(
			(term) => isPlainObject(term) && term.incidentEligible === true,
		);
		if (
			(d.incidentEligible === true && !anyTermIncidentEligible) ||
			(d.incidentEligible === false && anyTermIncidentEligible)
		)
			issues.push(
				issue(
					`${path}.incidentEligible`,
					'incident-eligibility-mismatch',
					'Descriptor incident eligibility must match its terms.',
				),
			);
	}
	const moments: MomentRequirement[] = [];
	if (!Array.isArray(d.requiredMoments) || d.requiredMoments.length === 0) {
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-required-moments',
				'Required moments must be a nonempty array.',
			),
		);
	} else {
		const seen = new Set<string>();
		for (let index = 0; index < d.requiredMoments.length; index++) {
			const moment = d.requiredMoments[index];
			if (typeof moment !== 'string' || !MOMENTS.has(moment)) {
				issues.push(
					issue(
						`${path}.requiredMoments[${index}]`,
						'unknown-moment',
						'Unknown moment requirement.',
					),
				);
				continue;
			}
			if (seen.has(moment)) {
				issues.push(
					issue(
						`${path}.requiredMoments[${index}]`,
						'duplicate-moment',
						'Moment requirements must be unique.',
					),
				);
				continue;
			}
			seen.add(moment);
			moments.push(moment as MomentRequirement);
		}
		if (QUERIES.includes(query) && !requiredMomentsSatisfied(query, new Set(moments))) {
			issues.push(
				issue(
					`${path}.requiredMoments`,
					'missing-span-moments',
					'Required moments do not cover the declared span query.',
				),
			);
		}
	}
	validateAngularBasis(d.angularBasis, `${path}.angularBasis`, issues);
	const basisKind = isPlainObject(d.angularBasis) ? d.angularBasis.kind : undefined;
	if (
		isPlainObject(d.angularBasis) &&
		(basisKind === 'directional-events' || basisKind === 'directional-bins') &&
		isPlainObject(d.frame) &&
		d.angularBasis.frameGeneration !== d.frame.frameGeneration
	)
		issues.push(
			issue(
				`${path}.angularBasis.frameGeneration`,
				'basis-frame-mismatch',
				'Angular basis frame generation must match the descriptor frame.',
			),
		);
	if (basisKind === 'directional-bins' && !moments.includes('angular-bins'))
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-basis-moment',
				'Directional bins require the angular-bins moment.',
			),
		);
	if (basisKind === 'low-rank-joint' && !moments.includes('directional-samples'))
		issues.push(
			issue(
				`${path}.requiredMoments`,
				'missing-basis-moment',
				'Low-rank joint basis requires the directional-samples moment.',
			),
		);
	if (basisKind === 'scalar-lambert' && family !== 'lambert-uncoupled')
		issues.push(
			issue(
				`${path}.angularBasis.kind`,
				'scalar-basis-for-non-lambert',
				'Scalar Lambert basis is only valid for Lambert.',
			),
		);
	if (!isPlainObject(d.compression)) {
		issues.push(
			issue(`${path}.compression`, 'missing-compression', 'Compression declaration is required.'),
		);
	} else {
		const compression = d.compression;
		if (typeof compression.allowed !== 'boolean')
			issues.push(
				issue(
					`${path}.compression.allowed`,
					'invalid-compression-allowed',
					'Compression allowed must be boolean.',
				),
			);
		if (
			!isFiniteNumber(compression.maxRelativeError) ||
			compression.maxRelativeError < 0 ||
			compression.maxRelativeError > 1
		)
			issues.push(
				issue(
					`${path}.compression.maxRelativeError`,
					'invalid-compression-error',
					'Relative error must be finite and in [0, 1].',
				),
			);
		else if (compression.allowed === true && compression.maxRelativeError === 0)
			issues.push(
				issue(
					`${path}.compression.maxRelativeError`,
					'zero-compression-error',
					'Allowed compression needs a positive error bound.',
				),
			);
		if (
			compression.absoluteErrorBound !== undefined &&
			!isNonNegativeFinite(compression.absoluteErrorBound)
		)
			issues.push(
				issue(
					`${path}.compression.absoluteErrorBound`,
					'invalid-compression-error',
					'Absolute error bound must be finite and nonnegative.',
				),
			);
		const compressedBasis = basisKind === 'directional-bins' || basisKind === 'low-rank-joint';
		if (compression.allowed === true && !compressedBasis)
			issues.push(
				issue(
					`${path}.compression.allowed`,
					'compression-without-basis',
					'Compression requires a bounded angular basis.',
				),
			);
		if (compression.allowed === false && compressedBasis)
			issues.push(
				issue(
					`${path}.compression.allowed`,
					'bounded-basis-without-compression',
					'Bounded angular basis must declare compression allowed.',
				),
			);
	}
	if (!isNonEmptyString(d.replayManifestKey))
		issues.push(
			issue(
				`${path}.replayManifestKey`,
				'invalid-replay-key',
				'A replay manifest key is required.',
			),
		);
	return issues;
}

export function readResponseDescriptor(
	value: unknown,
	path = '$',
): ValidationResult<ResponseDescriptor> {
	return resultOf<ResponseDescriptor>(validateResponseDescriptor(value, path), value);
}

export function createResponseDescriptor(value: ResponseDescriptor): ResponseDescriptor {
	return freezeContract(assertValid('ResponseDescriptor', readResponseDescriptor(value)));
}
