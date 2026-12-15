/**
 * G4 · publication binding schema, validation and canonical identity key.
 */
import type { CoverageMask, RenderPurpose, SuffixOwner } from './coverage';
import { issue, isNonEmptyString, isNonNegativeFinite, type ValidationIssue } from './contract';
import {
	operatorSolutionKey,
	validateOperatorSolutionReference,
	type OperatorSolutionReference,
} from './operator';

export type CompositionMode = 'complete-replacement' | 'residual-addition';

export type PublicationBindingCommon = {
	readonly snapshotKey: string;
	readonly fieldGeneration: string;
	readonly responseGeneration: string;
	readonly applicableSolutionKey: string | null;
	readonly solution: OperatorSolutionReference | null;
	readonly compositionMode: CompositionMode;
	readonly worldTermMask: number;
	readonly suffixOwner: SuffixOwner | 'ordinary-only';
	readonly spectralConversionKey: string;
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
		'spectralConversionKey',
		'gainKey',
		'coverageKey',
		'passId',
		'requestToken',
	] as const)
		if (!isNonEmptyString(b[key]))
			issues.push(issue(`${path}.${key}`, 'invalid-publication-binding', `${key} is required.`));
	if (
		typeof b.worldTermMask !== 'number' ||
		!Number.isInteger(b.worldTermMask) ||
		b.worldTermMask < 0
	)
		issues.push(
			issue(
				`${path}.worldTermMask`,
				'invalid-world-term-mask',
				'Binding worldTermMask must be a nonnegative integer.',
			),
		);
	if (!['explicit-estimator', 'playback', 'ordinary-only'].includes(String(b.suffixOwner)))
		issues.push(
			issue(
				`${path}.suffixOwner`,
				'invalid-suffix-owner',
				'Binding suffixOwner must be explicit-estimator, playback or ordinary-only.',
			),
		);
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
		'g4-publication-binding/v2',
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
		binding.worldTermMask,
		binding.suffixOwner,
		binding.spectralConversionKey,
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
