/**
 * G4 · publication binding and composition policy validation.
 *
 * Binds publication identity to snapshot, field/response generations,
 * operator lease, gain/coverage keys and request token, and validates purpose
 * masks, suffix ownership, composition mode and enabled-term evidence.
 */
import {
	G4_PLAYBACK_WORLD_TERMS_MASK,
	G4_WORLD_TERMS_MASK,
	PURPOSE_WORLD_TERM_MASKS,
	validateCoverageMask,
	validatePurposeWorldMask,
	validateSuffixIsolation,
	worldTermMaskHas,
	type CoverageMask,
	type RenderPurpose,
	type SuffixOwner,
} from './coverage';
import {
	G4_IDENTITY_VERSION,
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	operatorSolutionKey,
	validateOperatorSolutionReference,
	type OperatorSolutionReference,
} from './operator';

export type PublicationBindingCommon = {
	readonly snapshotKey: string;
	readonly fieldGeneration: string;
	readonly responseGeneration: string;
	readonly applicableSolutionKey: string | null;
	readonly solution: OperatorSolutionReference | null;
	readonly compositionMode: CompositionMode;
	readonly gains: Readonly<Record<string, number>>;
	readonly gainKey: string;
	readonly quality: 'physical' | 'provisional';
	readonly coverageKey: string;
	readonly passId: string;
	readonly purpose: RenderPurpose;
	readonly operatorLeaseKey: string | null;
	readonly requestToken: string;
};

export type PublicationBinding =
	| (PublicationBindingCommon & { readonly product: 'world' })
	| (PublicationBindingCommon & {
			readonly product: 'view';
			readonly projectionKey: string;
			readonly viewportKey: string;
	  })
	| (PublicationBindingCommon & {
			readonly product: 'gpu';
			readonly rendererGeneration: string;
			readonly format: string;
	  });

export type CompositionMode = 'complete-replacement' | 'residual-addition';

export type CompositionPolicy = {
	readonly identityVersion: 1;
	readonly policyVersion: 1;
	readonly purpose: RenderPurpose;
	readonly suffixOwner: SuffixOwner | 'ordinary-only';
	readonly compositionMode: CompositionMode;
	readonly worldTermMask: number;
	readonly pathCoverage: CoverageMask;
	/** Source id → current gain g. Zero hides an existing channel; baseGain stays frozen on the source. */
	readonly gains: Readonly<Record<string, number>>;
	readonly quality: 'physical' | 'provisional';
	readonly operatorLeaseKey: string | null;
	readonly solution: OperatorSolutionReference | null;
	readonly requestToken: string;
	readonly spectralConversionKey: string;
	readonly binding: PublicationBinding;
};

export function gainVectorKey(gains: Readonly<Record<string, number>>): string {
	return JSON.stringify(Object.entries(gains).sort(([a], [b]) => a.localeCompare(b)));
}

export function coverageMaskKey(mask: CoverageMask): string {
	return JSON.stringify(mask);
}

export function validatePublicationBinding(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-publication-binding', 'A publication binding is required.'));
		return issues;
	}
	const b = value as Record<string, unknown>;
	for (const key of [
		'snapshotKey',
		'fieldGeneration',
		'responseGeneration',
		'gainKey',
		'coverageKey',
		'passId',
		'requestToken',
	] as const)
		if (!isNonEmptyString(b[key]))
			issues.push(issue(`${path}.${key}`, 'invalid-publication-binding', `${key} is required.`));
	if (b.applicableSolutionKey !== null && !isNonEmptyString(b.applicableSolutionKey))
		issues.push(
			issue(
				`${path}.applicableSolutionKey`,
				'invalid-publication-binding',
				'applicableSolutionKey must be null or a nonempty string.',
			),
		);
	if (b.compositionMode !== 'complete-replacement' && b.compositionMode !== 'residual-addition')
		issues.push(
			issue(
				`${path}.compositionMode`,
				'invalid-composition-mode',
				'Binding composition mode must be complete-replacement or residual-addition.',
			),
		);
	if (typeof b.gains !== 'object' || b.gains === null || Array.isArray(b.gains)) {
		issues.push(issue(`${path}.gains`, 'missing-gains', 'Binding gain vector is required.'));
	} else {
		for (const [sourceId, gain] of Object.entries(b.gains as Record<string, unknown>)) {
			if (!isNonEmptyString(sourceId))
				issues.push(issue(`${path}.gains`, 'invalid-source-id', 'Gain source id is required.'));
			if (!isNonNegativeFinite(gain))
				issues.push(
					issue(
						`${path}.gains.${sourceId}`,
						'invalid-gain',
						'Binding gain must be finite and nonnegative.',
					),
				);
		}
		if (
			isNonEmptyString(b.gainKey) &&
			b.gainKey !== gainVectorKey(b.gains as Record<string, number>)
		)
			issues.push(
				issue(
					`${path}.gainKey`,
					'gain-key-mismatch',
					'Gain key must be derived from the binding gain vector.',
				),
			);
	}
	if (b.solution !== null) {
		for (const problem of validateOperatorSolutionReference(b.solution, `${path}.solution`))
			issues.push(problem);
		const solution = b.solution as OperatorSolutionReference;
		if (isNonEmptyString(solution.leaseId) && b.operatorLeaseKey !== solution.leaseId)
			issues.push(
				issue(
					`${path}.operatorLeaseKey`,
					'binding-solution-lease-mismatch',
					'Binding operator lease must match the solution lease.',
				),
			);
		if (b.applicableSolutionKey !== operatorSolutionKey(solution))
			issues.push(
				issue(
					`${path}.applicableSolutionKey`,
					'solution-key-mismatch',
					'Applicable solution key must be derived from the solution reference.',
				),
			);
	} else if (b.applicableSolutionKey !== null) {
		issues.push(
			issue(
				`${path}.applicableSolutionKey`,
				'solution-key-without-solution',
				'A solution key cannot exist without a solution reference.',
			),
		);
	}
	if (b.operatorLeaseKey !== null && !isNonEmptyString(b.operatorLeaseKey))
		issues.push(
			issue(
				`${path}.operatorLeaseKey`,
				'invalid-publication-binding',
				'operatorLeaseKey must be null or a nonempty string.',
			),
		);
	if (b.quality !== 'physical' && b.quality !== 'provisional')
		issues.push(
			issue(`${path}.quality`, 'unknown-quality', 'Quality must be physical or provisional.'),
		);
	if (
		![
			'stage',
			'preview',
			'inspection',
			'capture',
			'shadow',
			'measurement',
			'editor-marks',
		].includes(String(b.purpose))
	)
		issues.push(issue(`${path}.purpose`, 'unknown-purpose', 'Unknown publication purpose.'));
	if (!['world', 'view', 'gpu'].includes(String(b.product)))
		issues.push(
			issue(
				`${path}.product`,
				'unknown-publication-product',
				'Product must be world, view or gpu.',
			),
		);
	else if (b.product === 'view') {
		for (const key of ['projectionKey', 'viewportKey'] as const)
			if (!isNonEmptyString(b[key]))
				issues.push(
					issue(`${path}.${key}`, 'missing-view-binding', `${key} is required for view products.`),
				);
	} else if (b.product === 'gpu') {
		for (const key of ['rendererGeneration', 'format'] as const)
			if (!isNonEmptyString(b[key]))
				issues.push(
					issue(`${path}.${key}`, 'missing-gpu-binding', `${key} is required for GPU products.`),
				);
		if (b.purpose !== undefined && b.purpose !== 'stage' && b.purpose !== 'preview')
			issues.push(
				issue(
					`${path}.purpose`,
					'gpu-binding-protected-purpose',
					'GPU bindings cannot publish protected purposes.',
				),
			);
	}
	if (b.quality === 'provisional' && b.purpose !== 'stage' && b.purpose !== 'preview')
		issues.push(
			issue(
				`${path}.quality`,
				'provisional-protected-purpose',
				'Provisional results cannot publish a protected purpose.',
			),
		);
	return issues;
}

export function publicationBindingKey(binding: PublicationBinding): string {
	return JSON.stringify([
		'g4-publication-binding/v1',
		binding.product === 'world'
			? ['world']
			: binding.product === 'view'
				? ['view', binding.projectionKey, binding.viewportKey]
				: ['gpu', binding.rendererGeneration, binding.format],
		binding.snapshotKey,
		binding.fieldGeneration,
		binding.responseGeneration,
		binding.applicableSolutionKey,
		binding.solution === null ? null : operatorSolutionKey(binding.solution),
		binding.compositionMode,
		gainVectorKey(binding.gains),
		binding.gainKey,
		binding.quality,
		binding.coverageKey,
		binding.passId,
		binding.purpose,
		binding.operatorLeaseKey,
		binding.requestToken,
	]);
}

function validateCoverageTermEvidence(
	p: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	if (
		!p.pathCoverage ||
		typeof p.pathCoverage !== 'object' ||
		!(p.pathCoverage as Record<string, unknown>).terms ||
		typeof p.worldTermMask !== 'number' ||
		!Number.isInteger(p.worldTermMask)
	)
		return;
	const terms = (p.pathCoverage as unknown as CoverageMask).terms;
	const quality = p.quality;
	const requireTerm = (term: keyof CoverageMask['terms'], enabled: boolean) => {
		if (!enabled) return;
		const entry = terms[term];
		if (!entry || (entry.status !== 'covered' && entry.status !== 'provisional'))
			issues.push(
				issue(
					`${path}.pathCoverage.terms.${term}`,
					'unsupported-term-in-composition',
					`Enabled G4 term ${term} requires covered or provisional evidence, got ${entry?.status ?? 'missing'}.`,
				),
			);
		else if (entry.status === 'provisional' && quality === 'physical')
			issues.push(
				issue(
					`${path}.quality`,
					'provisional-term-promoted',
					'Provisional evidence cannot be silently promoted to physical quality.',
				),
			);
	};
	requireTerm('local-q', worldTermMaskHas(p.worldTermMask as number, 'g4-local-q'));
	requireTerm('local-u', worldTermMaskHas(p.worldTermMask as number, 'g4-local-u'));
	requireTerm('propagated-q', worldTermMaskHas(p.worldTermMask as number, 'g4-propagated-q'));
	requireTerm('settled-query', worldTermMaskHas(p.worldTermMask as number, 'g4-settled-query'));
	if (((p.worldTermMask as number) & G4_PLAYBACK_WORLD_TERMS_MASK) !== 0) {
		requireTerm('propagated-q', true);
		requireTerm('caustic-suffix', true);
	}
	if (
		worldTermMaskHas(p.worldTermMask as number, 'g4-propagated-q') &&
		!isNonEmptyString(p.operatorLeaseKey)
	)
		issues.push(
			issue(
				`${path}.operatorLeaseKey`,
				'missing-operator-lease',
				'Enabled propagated-Q term requires an operator lease.',
			),
		);
	if (worldTermMaskHas(p.worldTermMask as number, 'g4-propagated-q')) {
		if (p.solution === null || p.solution === undefined)
			issues.push(
				issue(
					`${path}.solution`,
					'missing-propagated-solution',
					'Enabled propagated-Q term requires an admitted solution reference.',
				),
			);
		const binding = p.binding as PublicationBinding | undefined;
		if (!binding || binding.solution === null)
			issues.push(
				issue(
					`${path}.binding.solution`,
					'missing-binding-solution',
					'Enabled propagated-Q term requires the binding to carry the same solution.',
				),
			);
	}
}

function validateBindingAgreement(
	p: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	for (const problem of validatePublicationBinding(p.binding, `${path}.binding`))
		issues.push(problem);
	const binding = p.binding as PublicationBinding | undefined;
	if (!binding || typeof binding !== 'object') return;
	if (binding.purpose !== p.purpose)
		issues.push(
			issue(
				`${path}.binding.purpose`,
				'binding-purpose-mismatch',
				'Binding purpose must match composition purpose.',
			),
		);
	if (binding.requestToken !== p.requestToken)
		issues.push(
			issue(
				`${path}.binding.requestToken`,
				'binding-token-mismatch',
				'Binding token must match composition request token.',
			),
		);
	if (binding.operatorLeaseKey !== p.operatorLeaseKey)
		issues.push(
			issue(
				`${path}.binding.operatorLeaseKey`,
				'binding-lease-mismatch',
				'Binding operator lease must match composition lease.',
			),
		);
	if (binding.quality !== p.quality)
		issues.push(
			issue(
				`${path}.binding.quality`,
				'binding-quality-mismatch',
				'Binding quality must match composition quality.',
			),
		);
	if (binding.compositionMode !== p.compositionMode)
		issues.push(
			issue(
				`${path}.binding.compositionMode`,
				'binding-composition-mode-mismatch',
				'Binding composition mode must match the policy.',
			),
		);
	if (gainVectorKey(binding.gains) !== gainVectorKey(p.gains as Record<string, number>))
		issues.push(
			issue(
				`${path}.binding.gains`,
				'binding-gain-mismatch',
				'Binding gain vector must match the policy gain vector.',
			),
		);
	if (binding.coverageKey !== coverageMaskKey(p.pathCoverage as CoverageMask))
		issues.push(
			issue(
				`${path}.binding.coverageKey`,
				'binding-coverage-mismatch',
				'Binding coverage key must be derived from the policy path coverage.',
			),
		);
	const policySolutionKey =
		p.solution === null ? null : operatorSolutionKey(p.solution as OperatorSolutionReference);
	const bindingSolutionKey =
		binding.solution === null ? null : operatorSolutionKey(binding.solution);
	if (policySolutionKey !== bindingSolutionKey)
		issues.push(
			issue(
				`${path}.binding.solution`,
				'binding-solution-mismatch',
				'Binding solution must match the policy solution.',
			),
		);
}

export function validateCompositionPolicy(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-composition-policy', 'A composition policy is required.'));
		return issues;
	}
	const p = value as Record<string, unknown>;
	if (p.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (p.policyVersion !== 1)
		issues.push(
			issue(
				`${path}.policyVersion`,
				'unsupported-policy-version',
				'Unsupported composition policy version.',
			),
		);
	if (
		![
			'stage',
			'preview',
			'inspection',
			'capture',
			'shadow',
			'measurement',
			'editor-marks',
		].includes(String(p.purpose))
	)
		issues.push(issue(`${path}.purpose`, 'unknown-purpose', 'Unknown render purpose.'));
	else {
		for (const problem of validatePurposeWorldMask(
			p.purpose as RenderPurpose,
			p.worldTermMask as number,
			`${path}.worldTermMask`,
		))
			issues.push(problem);
	}
	for (const problem of validateCoverageMask(p.pathCoverage, `${path}.pathCoverage`))
		issues.push(problem);
	if (!['explicit-estimator', 'playback', 'ordinary-only'].includes(String(p.suffixOwner)))
		issues.push(
			issue(
				`${path}.suffixOwner`,
				'invalid-suffix-owner',
				'Composition must select explicit-estimator, playback or ordinary-only suffix ownership.',
			),
		);
	if (p.compositionMode !== 'complete-replacement' && p.compositionMode !== 'residual-addition')
		issues.push(
			issue(
				`${path}.compositionMode`,
				'invalid-composition-mode',
				'Composition mode must distinguish complete-replacement from residual-addition.',
			),
		);
	if (typeof p.worldTermMask === 'number' && Number.isInteger(p.worldTermMask)) {
		const mask = p.worldTermMask;
		if (p.suffixOwner === 'explicit-estimator' || p.suffixOwner === 'playback') {
			issues.push(
				...validateSuffixIsolation(mask, p.suffixOwner as SuffixOwner, `${path}.worldTermMask`),
			);
		} else if (p.suffixOwner === 'ordinary-only') {
			if ((mask & G4_WORLD_TERMS_MASK) !== 0)
				issues.push(
					issue(
						`${path}.worldTermMask`,
						'ordinary-only-with-g4',
						'Ordinary-only fallback cannot enable G4 world terms.',
					),
				);
		}
		if (p.compositionMode === 'residual-addition' && (mask & G4_PLAYBACK_WORLD_TERMS_MASK) !== 0)
			issues.push(
				issue(
					`${path}.compositionMode`,
					'playback-residual-addition',
					'Residual addition must not add playback on top of an existing suffix.',
				),
			);
	}
	validateCoverageTermEvidence(p, path, issues);
	if (typeof p.gains !== 'object' || p.gains === null || Array.isArray(p.gains)) {
		issues.push(issue(`${path}.gains`, 'missing-gains', 'Gain vector is required.'));
	} else {
		const gains = p.gains as Record<string, unknown>;
		for (const [sourceId, gain] of Object.entries(gains)) {
			if (!isNonEmptyString(sourceId))
				issues.push(issue(`${path}.gains`, 'invalid-source-id', 'Gain source id is required.'));
			if (!isNonNegativeFinite(gain))
				issues.push(
					issue(
						`${path}.gains.${sourceId}`,
						'invalid-gain',
						'Gain must be finite and nonnegative.',
					),
				);
		}
	}
	if (p.quality !== 'physical' && p.quality !== 'provisional')
		issues.push(
			issue(`${path}.quality`, 'unknown-quality', 'Quality must be physical or provisional.'),
		);
	if (p.solution !== null) {
		for (const problem of validateOperatorSolutionReference(p.solution, `${path}.solution`))
			issues.push(problem);
		const solution = p.solution as OperatorSolutionReference;
		if (isNonEmptyString(solution.leaseId) && p.operatorLeaseKey !== solution.leaseId)
			issues.push(
				issue(
					`${path}.operatorLeaseKey`,
					'policy-solution-lease-mismatch',
					'Policy operator lease must match the solution lease.',
				),
			);
	}
	validateBindingAgreement(p, path, issues);
	if (p.operatorLeaseKey !== null && !isNonEmptyString(p.operatorLeaseKey))
		issues.push(
			issue(
				`${path}.operatorLeaseKey`,
				'invalid-operator-lease-key',
				'Operator lease key must be null or a nonempty string.',
			),
		);
	if (!isNonEmptyString(p.requestToken))
		issues.push(
			issue(
				`${path}.requestToken`,
				'invalid-request-token',
				'Composition request token is required.',
			),
		);
	if (!isNonEmptyString(p.spectralConversionKey))
		issues.push(
			issue(
				`${path}.spectralConversionKey`,
				'invalid-spectral-conversion',
				'Spectral conversion basis key is required.',
			),
		);
	const mask = p.worldTermMask as number;
	if (typeof p.purpose === 'string' && p.purpose !== 'stage' && p.purpose !== 'preview') {
		if (
			Number.isInteger(mask) &&
			(mask & ~PURPOSE_WORLD_TERM_MASKS[p.purpose as RenderPurpose] || 0) !== 0
		)
			issues.push(
				issue(
					`${path}.worldTermMask`,
					'forbidden-purpose-term',
					'This purpose cannot compose G4 world terms.',
				),
			);
	}
	return issues;
}

export function readCompositionPolicy(
	value: unknown,
	path = '$',
): ValidationResult<CompositionPolicy> {
	return resultOf<CompositionPolicy>(validateCompositionPolicy(value, path), value);
}
