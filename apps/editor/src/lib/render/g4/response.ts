/**
 * G4 · resolved response descriptors, terms and validation.
 *
 * A descriptor decomposes a mixed vertex additively into nonnegative terms
 * whose sum and PDF support match the resolved evaluator. Membership in the
 * retained Q exchange is separate from incident measurement eligibility. A
 * term that is not separable as a positive Lambert term plus a positive
 * remainder takes the entire angularly attenuated base to explicit U; there is
 * no surrogate scalar Q copy under sheen.
 *
 * The response-span matrix, base vocabulary and output policy live in their
 * own modules and are re-exported here for the public response API.
 */
import { validateMomentRequirements } from './moment-validation';
import { validateSpectralModel } from './units';
import {
	G4_IDENTITY_VERSION,
	G4_RECIPE_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	type G4Class,
	type MomentRequirement,
	type ResponseDescriptor,
	type ResponseFamily,
} from './response-types';

export type {
	AngularBasis,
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
	responseSpanRow,
} from './response-span';
export {
	type ResponseOutputPolicy,
	validateNonnegativeResponseScalars,
	validateResponseOutputPolicy,
} from './response-output';

function validateAngularBasis(value: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-angular-basis', 'An angular basis is required.'));
		return;
	}
	const basis = value as Record<string, unknown>;
	switch (basis.kind) {
		case 'none':
		case 'scalar-lambert':
			return;
		case 'directional-events':
			if (!isNonEmptyString(basis.frameGeneration))
				issues.push(
					issue(
						`${path}.frameGeneration`,
						'invalid-frame-generation',
						'Directional events need a frame generation.',
					),
				);
			if (!isNonEmptyString(basis.eventKey))
				issues.push(
					issue(`${path}.eventKey`, 'invalid-event-key', 'Directional events need an event key.'),
				);
			return;
		case 'directional-bins':
			if (!isNonEmptyString(basis.frameGeneration))
				issues.push(
					issue(
						`${path}.frameGeneration`,
						'invalid-frame-generation',
						'Directional bins need a frame generation.',
					),
				);
			if (!Number.isInteger(basis.azimuthBins) || (basis.azimuthBins as number) <= 0)
				issues.push(
					issue(
						`${path}.azimuthBins`,
						'invalid-azimuth-bins',
						'Azimuth bin count must be positive.',
					),
				);
			if (!Number.isInteger(basis.polarBins) || (basis.polarBins as number) <= 0)
				issues.push(
					issue(`${path}.polarBins`, 'invalid-polar-bins', 'Polar bin count must be positive.'),
				);
			if (!isNonEmptyString(basis.key))
				issues.push(
					issue(`${path}.key`, 'invalid-basis-key', 'Directional bin basis needs a key.'),
				);
			return;
		case 'low-rank-joint':
			if (!Number.isInteger(basis.rank) || (basis.rank as number) <= 0)
				issues.push(
					issue(`${path}.rank`, 'invalid-rank', 'Joint low-rank basis needs a positive rank.'),
				);
			if (!isNonEmptyString(basis.key))
				issues.push(issue(`${path}.key`, 'invalid-basis-key', 'Low-rank basis needs a key.'));
			return;
		case 'replay':
			if (!isNonEmptyString(basis.replayManifestKey))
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

function validateResponseTerm(term: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof term !== 'object' || term === null) {
		issues.push(issue(path, 'invalid-response-term', 'Response term must be an object.'));
		return;
	}
	const t = term as Record<string, unknown>;
	if (!isNonEmptyString(t.id))
		issues.push(issue(`${path}.id`, 'invalid-term-id', 'Term id is required.'));
	if (t.weighting !== 'nonnegative-additive')
		issues.push(
			issue(
				`${path}.weighting`,
				'non-additive-term',
				'Terms decompose additively with nonnegative weights.',
			),
		);
	if (!['S', 'Q', 'U'].includes(String(t.class)))
		issues.push(issue(`${path}.class`, 'invalid-class', 'Term class must be S, Q or U.'));
	if (typeof t.separable !== 'boolean')
		issues.push(
			issue(`${path}.separable`, 'invalid-separable', 'Term separability must be boolean.'),
		);
	if (typeof t.incidentEligible !== 'boolean')
		issues.push(
			issue(
				`${path}.incidentEligible`,
				'invalid-incident-eligibility',
				'Incident eligibility must be boolean.',
			),
		);
	if (!['q-exchange', 'explicit-caustic', 'withheld'].includes(String(t.propagation)))
		issues.push(
			issue(`${path}.propagation`, 'invalid-propagation', 'Unknown propagation membership.'),
		);
	const family = t.family as ResponseFamily;
	if (
		![
			'specular-delta',
			'specular-rough',
			'sheet-reflection',
			'solid-transmission',
			'lambert-uncoupled',
			'coupled-dielectric-diffuse',
			'charlie-sheen-layered',
		].includes(String(family))
	)
		issues.push(issue(`${path}.family`, 'unknown-response-family', 'Unknown response family.'));
	const specular = ['specular-delta', 'specular-rough', 'sheet-reflection', 'solid-transmission'];
	if (specular.includes(family) && t.class !== 'S')
		issues.push(
			issue(`${path}.class`, 'specular-family-class', 'Specular families must take class S.'),
		);
	if (family === 'lambert-uncoupled' && t.class !== 'Q' && t.class !== 'U')
		issues.push(issue(`${path}.class`, 'lambert-family-class', 'Lambert terms take Q or U.'));
	if (family === 'coupled-dielectric-diffuse' && t.class !== 'U')
		issues.push(
			issue(
				`${path}.class`,
				'coupled-family-class',
				'Coupled dielectric diffuse is always U, never Q.',
			),
		);
	if (family === 'charlie-sheen-layered' && t.class !== 'U')
		issues.push(
			issue(`${path}.class`, 'sheen-family-class', 'Charlie sheen is always U, never Q.'),
		);
	if (family === 'charlie-sheen-layered' && t.separable === true)
		issues.push(
			issue(
				`${path}.separable`,
				'sheen-marginal-surrogate',
				'Charlie sheen and its layered base are evaluated jointly, not as independent marginals.',
			),
		);
	if (t.class === 'Q' && t.propagation !== 'q-exchange')
		issues.push(
			issue(
				`${path}.propagation`,
				'q-without-exchange',
				'Class Q requires retained Q-exchange membership.',
			),
		);
	if (t.class === 'Q' && t.separable !== true)
		issues.push(
			issue(
				`${path}.separable`,
				'q-nonseparable',
				'Retained Q is an uncoupled scalar Lambert term.',
			),
		);
	if (t.class === 'S' && t.propagation === 'q-exchange')
		issues.push(
			issue(
				`${path}.propagation`,
				'specular-in-q',
				'Specular terms do not belong to retained Q exchange.',
			),
		);
	if (t.class === 'U' && t.propagation === 'q-exchange')
		issues.push(
			issue(
				`${path}.propagation`,
				'u-term-in-q-exchange',
				'Explicit U terms must use explicit-caustic or withheld, never q-exchange.',
			),
		);
	if (t.class === 'U' && t.propagation !== 'explicit-caustic' && t.propagation !== 'withheld')
		issues.push(
			issue(
				`${path}.propagation`,
				'u-propagated-as-q-exchange',
				'Explicit U terms have a disjoint route from retained Q exchange.',
			),
		);
}

function validateResponseFrame(frame: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof frame !== 'object' || frame === null) {
		issues.push(issue(path, 'missing-frame', 'A response frame is required.'));
		return;
	}
	const f = frame as Record<string, unknown>;
	if (!isNonEmptyString(f.frameGeneration))
		issues.push(
			issue(`${path}.frameGeneration`, 'invalid-frame-generation', 'Frame generation is required.'),
		);
	if (
		!['matched-shading-geometric', 'shading-camera-adjoint', 'delta'].includes(
			String(f.normalModel),
		)
	)
		issues.push(issue(`${path}.normalModel`, 'unknown-normal-model', 'Unknown normal model.'));
	if (f.parity !== 1 && f.parity !== -1)
		issues.push(issue(`${path}.parity`, 'invalid-parity', 'Parity must be 1 or -1.'));
}

export function validateResponseDescriptor(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-response-descriptor', 'A response descriptor is required.'));
		return issues;
	}
	const d = value as Record<string, unknown>;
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
	for (const problem of validateSpectralModel(d.spectral, `${path}.spectral`)) issues.push(problem);
	validateResponseFrame(d.frame, `${path}.frame`, issues);
	if (!Array.isArray(d.terms)) {
		issues.push(issue(`${path}.terms`, 'missing-terms', 'Response terms must be a list.'));
	} else {
		const ids = new Set<string>();
		d.terms.forEach((term, index) => {
			validateResponseTerm(term, `${path}.terms[${index}]`, issues);
			const id = (term as Record<string, unknown> | undefined)?.id;
			if (typeof id === 'string') {
				if (ids.has(id))
					issues.push(
						issue(`${path}.terms[${index}].id`, 'duplicate-term-id', 'Term ids must be unique.'),
					);
				ids.add(id);
			}
		});
		const hasSheen = d.terms.some(
			(term) => (term as Record<string, unknown>)?.family === 'charlie-sheen-layered',
		);
		if (hasSheen) {
			d.terms.forEach((term, index) => {
				if (typeof term !== 'object' || term === null) return;
				const t = term as Record<string, unknown>;
				if (t.class === 'Q')
					issues.push(
						issue(
							`${path}.terms[${index}]`,
							'sheen-q-surrogate',
							'A mixed sheen vertex cannot expose a scalar Q term.',
						),
					);
				if (t.class === 'U' && t.family === 'charlie-sheen-layered' && t.separable !== false)
					issues.push(
						issue(
							`${path}.terms[${index}]`,
							'sheen-marginal-surrogate',
							'Sheen terms must be joint.',
						),
					);
			});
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
				'missing-incident-reason',
				'Withheld incident measurement needs a reason.',
			),
		);
	validateMomentRequirements(d.requiredMoments, `${path}.requiredMoments`, issues, {
		missingCode: 'missing-moments',
	});
	validateAngularBasis(d.angularBasis, `${path}.angularBasis`, issues);
	const terms = Array.isArray(d.terms)
		? d.terms.filter(
				(term): term is Record<string, unknown> => typeof term === 'object' && term !== null,
			)
		: [];
	const moments = Array.isArray(d.requiredMoments)
		? (d.requiredMoments as MomentRequirement[])
		: [];
	const basis = d.angularBasis as Record<string, unknown> | undefined;
	if (terms.some((t) => t.family === 'coupled-dielectric-diffuse')) {
		if (!moments.includes('coupled-dielectric-incident-factor') && basis?.kind !== 'replay')
			issues.push(
				issue(
					`${path}.requiredMoments`,
					'missing-coupled-moment',
					'Coupled dielectric diffuse requires its incident factor moment or replay.',
				),
			);
		if (
			!['directional-events', 'directional-bins', 'low-rank-joint', 'replay'].includes(
				String(basis?.kind),
			)
		)
			issues.push(
				issue(
					`${path}.angularBasis`,
					'coupled-scalar-basis',
					'Coupled dielectric diffuse cannot use a scalar Lambert basis.',
				),
			);
	}
	if (terms.some((t) => t.family === 'charlie-sheen-layered')) {
		if (!moments.includes('charlie-joint-events') && basis?.kind !== 'replay')
			issues.push(
				issue(
					`${path}.requiredMoments`,
					'missing-sheen-moment',
					'Charlie sheen requires joint directional events or replay.',
				),
			);
		if (
			!['directional-events', 'directional-bins', 'low-rank-joint', 'replay'].includes(
				String(basis?.kind),
			)
		)
			issues.push(
				issue(
					`${path}.angularBasis`,
					'sheen-marginal-basis',
					'Charlie sheen cannot use scalar or independent marginal basis.',
				),
			);
	}
	const compression = d.compression as Record<string, unknown> | undefined;
	if (typeof compression !== 'object' || compression === null) {
		issues.push(
			issue(`${path}.compression`, 'missing-compression', 'Compression policy is required.'),
		);
	} else {
		if (typeof compression.allowed !== 'boolean')
			issues.push(
				issue(
					`${path}.compression.allowed`,
					'invalid-compression',
					'Compression allowed must be boolean.',
				),
			);
		if (!isNonNegativeFinite(compression.maxRelativeError))
			issues.push(
				issue(
					`${path}.compression.maxRelativeError`,
					'invalid-compression-error',
					'Compression error bound must be finite and nonnegative.',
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

export function termHasClass(descriptor: ResponseDescriptor, cls: G4Class): boolean {
	return descriptor.terms.some((term) => term.class === cls);
}

export type ActiveTermRoute = 'specular' | 'retained-q' | 'explicit-u' | 'withheld';

export type ActiveTermAssignment = {
	readonly termId: string;
	/** Opaque participation identity (for example patch and side selection). */
	readonly participantKey: string;
	readonly route: ActiveTermRoute;
};

/** Single resolved term assignment; no term can be both retained Q and explicit U. */
export function validateActiveSystemAssignment(
	descriptor: ResponseDescriptor,
	assignments: unknown,
	path = '$.activeSystem',
): { issues: ValidationIssue[]; activeSystemKey: string | null } {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(assignments)) {
		issues.push(issue(path, 'missing-active-system', 'Active term assignments are required.'));
		return { issues, activeSystemKey: null };
	}
	const terms = new Map(descriptor.terms.map((term) => [term.id, term] as const));
	const seen = new Set<string>();
	const encoded: [string, string, unknown][] = [];
	assignments.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (typeof raw !== 'object' || raw === null) {
			issues.push(issue(base, 'invalid-active-assignment', 'Active assignment must be an object.'));
			return;
		}
		const a = raw as Record<string, unknown>;
		if (!isNonEmptyString(a.termId) || !terms.has(a.termId)) {
			issues.push(
				issue(`${base}.termId`, 'unknown-active-term', 'Active assignment names an unknown term.'),
			);
			return;
		}
		if (seen.has(a.termId))
			issues.push(
				issue(
					`${base}.termId`,
					'duplicate-active-term',
					'Each term has exactly one resolved route.',
				),
			);
		seen.add(a.termId);
		if (!isNonEmptyString(a.participantKey))
			issues.push(
				issue(
					`${base}.participantKey`,
					'missing-participant-key',
					'Participant identity is required.',
				),
			);
		const term = terms.get(a.termId)!;
		if (a.route === 'retained-q') {
			if (term.class !== 'Q' || term.propagation !== 'q-exchange')
				issues.push(
					issue(
						`${base}.route`,
						'route-class-mismatch',
						'Only Q-exchange terms may take retained-q.',
					),
				);
		} else if (a.route === 'explicit-u') {
			if (term.class !== 'U' || term.propagation === 'q-exchange')
				issues.push(
					issue(
						`${base}.route`,
						'route-class-mismatch',
						'Only explicit U terms may take explicit-u.',
					),
				);
		} else if (a.route === 'specular') {
			if (term.class !== 'S')
				issues.push(
					issue(`${base}.route`, 'route-class-mismatch', 'Only S terms may take specular.'),
				);
		} else if (a.route === 'withheld') {
			if (term.propagation !== 'withheld')
				issues.push(
					issue(`${base}.route`, 'route-class-mismatch', 'Only withheld terms may take withheld.'),
				);
		} else {
			issues.push(issue(`${base}.route`, 'unknown-active-route', 'Unknown active term route.'));
		}
		encoded.push([String(a.termId), String(a.participantKey), a.route]);
	});
	for (const id of terms.keys())
		if (!seen.has(id))
			issues.push(
				issue(path, 'unassigned-active-term', `Term ${id} has no resolved active route.`),
			);
	encoded.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
	return {
		issues,
		activeSystemKey: issues.length === 0 ? JSON.stringify(['g4-active-system/v1', encoded]) : null,
	};
}

/** Derive a key from the resolved route assignment; empty Q is an explicit valid state. */
export function responseActiveSystemKey(
	descriptor: ResponseDescriptor,
	assignments: readonly ActiveTermAssignment[],
): string {
	const result = validateActiveSystemAssignment(descriptor, assignments);
	if (result.issues.length || result.activeSystemKey === null)
		throw new Error('Invalid active-system assignment.');
	return result.activeSystemKey;
}
