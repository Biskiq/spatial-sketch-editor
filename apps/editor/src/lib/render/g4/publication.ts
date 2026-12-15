/**
 * G4 · value kinds, publication composition and once-premultiplied pixels.
 *
 * Physical powers, solve inputs/totals and published display radiance are
 * nonnegative. Signed intermediates and differences carry their own tags and
 * are never publishable totals. Published values compose from: per-source
 * independent RGB transport or spectral coefficients with basis-aware
 * conversion, gain factors g/baseGain, composed closure plus explicit U,
 * path coverage, operator lease, quality and request token.
 *
 * Each pixel has exactly one owner and one validity record; a nonzero alpha is
 * never evidence of completeness. Premultiplication and blending happen once:
 * `premul(tileOrd + tileC, a) + (1 - a) * rasterTotal`.
 */
import type { Rgb } from '../atmosphere/types';
import { worldTermMaskHas } from './coverage';
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	admitOperatorSolution,
	admitOperatorSolutionForPatches,
	type OperatorLease,
	type OperatorSolutionAdmission,
} from './operator';
import { validateCompositionPolicy, type CompositionPolicy } from './composition-policy';

export {
	coverageMaskKey,
	gainVectorKey,
	publicationBindingKey,
	readCompositionPolicy,
	validateCompositionPolicy,
	validatePublicationBinding,
	type CompositionMode,
	type CompositionPolicy,
	type PublicationBinding,
	type PublicationBindingCommon,
} from './composition-policy';

export type G4ValueKind =
	| 'physical-measurement'
	| 'signed-intermediate'
	| 'difference'
	| 'publishable-total';

export const G4_VALUE_KINDS: readonly G4ValueKind[] = [
	'physical-measurement',
	'signed-intermediate',
	'difference',
	'publishable-total',
];

export type FieldSpace = 'world-radiance' | 'view-radiance' | 'gpu-binding';

export type FieldEncoding = 'linear-f32' | 'linear-f16';

export type FieldDescriptor = {
	readonly descriptorVersion: 1;
	readonly name: string;
	/** Physical meaning of the stored numbers. */
	readonly valueKind: G4ValueKind;
	readonly space: FieldSpace;
	readonly channels: 1 | 3 | 4;
	readonly encoding: FieldEncoding;
	readonly width: number;
	readonly height: number;
	readonly nonnegative: boolean;
	readonly generation: string;
};

export function validateFieldDescriptor(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-field-descriptor', 'A field descriptor is required.'));
		return issues;
	}
	const d = value as Record<string, unknown>;
	if (d.descriptorVersion !== 1)
		issues.push(
			issue(
				`${path}.descriptorVersion`,
				'unsupported-descriptor-version',
				'Unsupported field descriptor version.',
			),
		);
	if (!isNonEmptyString(d.name))
		issues.push(issue(`${path}.name`, 'invalid-field-name', 'Field name is required.'));
	if (!G4_VALUE_KINDS.includes(d.valueKind as G4ValueKind))
		issues.push(issue(`${path}.valueKind`, 'unknown-value-kind', 'Unknown G4 value kind.'));
	if (!['world-radiance', 'view-radiance', 'gpu-binding'].includes(String(d.space)))
		issues.push(
			issue(
				`${path}.space`,
				'unknown-field-space',
				'Field space must be world-radiance, view-radiance or gpu-binding.',
			),
		);
	if (![1, 3, 4].includes(d.channels as number))
		issues.push(issue(`${path}.channels`, 'invalid-channels', 'Field channels must be 1, 3 or 4.'));
	if (d.encoding !== 'linear-f32' && d.encoding !== 'linear-f16')
		issues.push(
			issue(
				`${path}.encoding`,
				'invalid-encoding',
				'Field encoding must be linear-f32 or linear-f16.',
			),
		);
	if (!isNonNegativeInteger(d.width) || (d.width as number) <= 0)
		issues.push(issue(`${path}.width`, 'invalid-width', 'Field width must be a positive integer.'));
	if (!isNonNegativeInteger(d.height) || (d.height as number) <= 0)
		issues.push(
			issue(`${path}.height`, 'invalid-height', 'Field height must be a positive integer.'),
		);
	if (typeof d.nonnegative !== 'boolean')
		issues.push(
			issue(`${path}.nonnegative`, 'invalid-nonnegative-flag', 'nonnegative must be boolean.'),
		);
	if (d.valueKind === 'publishable-total' && d.nonnegative !== true)
		issues.push(
			issue(
				`${path}.nonnegative`,
				'signed-publishable-total',
				'A publishable total must be nonnegative.',
			),
		);
	if (d.valueKind === 'physical-measurement' && d.nonnegative !== true)
		issues.push(
			issue(
				`${path}.nonnegative`,
				'negative-physical-measurement',
				'A physical measurement must be nonnegative.',
			),
		);
	if (
		(d.valueKind === 'signed-intermediate' || d.valueKind === 'difference') &&
		d.nonnegative === true
	)
		issues.push(
			issue(
				`${path}.nonnegative`,
				'signed-kind-marked-nonnegative',
				'Signed intermediates and differences must be explicitly signed and never published as totals.',
			),
		);
	if (d.valueKind === 'publishable-total' && d.space === 'gpu-binding')
		issues.push(
			issue(
				`${path}.space`,
				'gpu-binding-published',
				'A GPU binding is storage, not a publishable total.',
			),
		);
	if (!isNonEmptyString(d.generation))
		issues.push(issue(`${path}.generation`, 'invalid-generation', 'Field generation is required.'));
	return issues;
}

export function readFieldDescriptor(value: unknown, path = '$'): ValidationResult<FieldDescriptor> {
	return resultOf<FieldDescriptor>(validateFieldDescriptor(value, path), value);
}

/** Validate a linear value buffer against its descriptor, including nonnegativity for physical/published kinds. */
export function validateFieldValues(
	descriptor: FieldDescriptor,
	values: readonly number[],
): ValidationIssue[] {
	const issues: ValidationIssue[] = validateFieldDescriptor(descriptor);
	if (issues.length) return issues;
	const expected = descriptor.width * descriptor.height * descriptor.channels;
	if (!Array.isArray(values) || values.length !== expected) {
		issues.push(
			issue(
				'$.values',
				'field-length-mismatch',
				`Expected ${expected} values for this descriptor.`,
			),
		);
		return issues;
	}
	const mustBeNonnegative =
		descriptor.valueKind === 'physical-measurement' || descriptor.valueKind === 'publishable-total';
	values.forEach((value, index) => {
		if (!isFiniteNumber(value))
			issues.push(
				issue(`$.values[${index}]`, 'non-finite-field-value', 'Field values must be finite.'),
			);
		else if (mustBeNonnegative && value < 0)
			issues.push(
				issue(
					`$.values[${index}]`,
					'negative-physical-value',
					'Physical measurements and published totals must be nonnegative.',
				),
			);
	});
	return issues;
}

export type PixelClaim = {
	readonly x: number;
	readonly y: number;
	readonly ownerId: string;
	readonly layerId: string;
	readonly passId: string;
	readonly requestToken: string;
	readonly bindingKey: string;
	readonly valid: boolean;
	readonly reason?: string;
};

export type PixelOwnership = {
	readonly ownershipVersion: 1;
	readonly width: number;
	readonly height: number;
	readonly bindingKey: string;
	/** Pass and request authority every claim must match. */
	readonly passId: string;
	readonly requestToken: string;
	readonly domain: 'full-frame' | 'sparse';
	readonly fallback?: { readonly kind: 'ordinary-raster' | 'uncovered'; readonly reason: string };
	readonly claims: readonly PixelClaim[];
};

export function validatePixelOwnership(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-pixel-ownership', 'Pixel ownership records are required.'));
		return issues;
	}
	const o = value as Record<string, unknown>;
	if (o.ownershipVersion !== 1)
		issues.push(
			issue(
				`${path}.ownershipVersion`,
				'unsupported-ownership-version',
				'Unsupported ownership version.',
			),
		);
	if (!isNonNegativeInteger(o.width) || (o.width as number) <= 0)
		issues.push(
			issue(`${path}.width`, 'invalid-width', 'Ownership width must be a positive integer.'),
		);
	if (!isNonNegativeInteger(o.height) || (o.height as number) <= 0)
		issues.push(
			issue(`${path}.height`, 'invalid-height', 'Ownership height must be a positive integer.'),
		);
	if (!isNonEmptyString(o.bindingKey))
		issues.push(
			issue(
				`${path}.bindingKey`,
				'missing-ownership-binding',
				'Pixel ownership needs a publication binding key.',
			),
		);
	for (const key of ['passId', 'requestToken'] as const)
		if (!isNonEmptyString(o[key]))
			issues.push(
				issue(`${path}.${key}`, 'missing-ownership-authority', `Pixel ownership needs a ${key}.`),
			);
	if (o.domain !== 'full-frame' && o.domain !== 'sparse')
		issues.push(
			issue(
				`${path}.domain`,
				'invalid-ownership-domain',
				'Ownership domain must be full-frame or sparse.',
			),
		);
	if (o.domain === 'sparse') {
		const fallback = o.fallback as Record<string, unknown> | undefined;
		if (
			typeof fallback !== 'object' ||
			fallback === null ||
			!['ordinary-raster', 'uncovered'].includes(String(fallback.kind)) ||
			!isNonEmptyString(fallback.reason)
		)
			issues.push(
				issue(
					`${path}.fallback`,
					'missing-sparse-fallback',
					'Sparse pixel ownership needs an explicit fallback and reason.',
				),
			);
	}
	if (!Array.isArray(o.claims)) {
		issues.push(issue(`${path}.claims`, 'missing-claims', 'Pixel claims must be a list.'));
		return issues;
	}
	if (o.claims.length === 0)
		issues.push(
			issue(
				`${path}.claims`,
				'empty-pixel-claims',
				'Pixel ownership needs at least one pixel claim.',
			),
		);
	if (
		o.domain === 'full-frame' &&
		isNonNegativeInteger(o.width) &&
		isNonNegativeInteger(o.height) &&
		o.claims.length !== o.width * o.height
	)
		issues.push(
			issue(
				`${path}.claims`,
				'incomplete-full-frame-claims',
				'A full-frame ownership record must claim every pixel exactly once.',
			),
		);
	const seen = new Set<string>();
	o.claims.forEach((raw, index) => {
		const base = `${path}.claims[${index}]`;
		const c = raw as Record<string, unknown>;
		if (typeof c !== 'object' || c === null) {
			issues.push(issue(base, 'invalid-pixel-claim', 'A pixel claim must be an object.'));
			return;
		}
		if (!isNonNegativeInteger(c.x) || (isNonNegativeInteger(o.width) && c.x >= o.width))
			issues.push(issue(`${base}.x`, 'invalid-pixel-x', 'Pixel x is out of bounds.'));
		if (!isNonNegativeInteger(c.y) || (isNonNegativeInteger(o.height) && c.y >= o.height))
			issues.push(issue(`${base}.y`, 'invalid-pixel-y', 'Pixel y is out of bounds.'));
		if (isNonNegativeInteger(c.x) && isNonNegativeInteger(c.y)) {
			const key = `${c.x},${c.y}`;
			if (seen.has(key))
				issues.push(issue(base, 'duplicate-pixel-owner', 'Each pixel has exactly one owner.'));
			seen.add(key);
		}
		for (const key of ['ownerId', 'layerId', 'passId', 'requestToken', 'bindingKey'] as const)
			if (!isNonEmptyString(c[key]))
				issues.push(
					issue(`${base}.${key}`, 'invalid-pixel-owner-field', `${key} must be a nonempty string.`),
				);
		if (
			isNonEmptyString(c.bindingKey) &&
			isNonEmptyString(o.bindingKey) &&
			c.bindingKey !== o.bindingKey
		)
			issues.push(
				issue(
					`${base}.bindingKey`,
					'pixel-binding-mismatch',
					'Pixel claim must match the ownership publication binding.',
				),
			);
		if (isNonEmptyString(c.passId) && isNonEmptyString(o.passId) && c.passId !== o.passId)
			issues.push(
				issue(
					`${base}.passId`,
					'pixel-pass-mismatch',
					'Pixel claim pass must match the ownership pass authority.',
				),
			);
		if (
			isNonEmptyString(c.requestToken) &&
			isNonEmptyString(o.requestToken) &&
			c.requestToken !== o.requestToken
		)
			issues.push(
				issue(
					`${base}.requestToken`,
					'pixel-token-mismatch',
					'Pixel claim request token must match the ownership request authority.',
				),
			);
		if (typeof c.valid !== 'boolean')
			issues.push(
				issue(`${base}.valid`, 'invalid-pixel-validity', 'Pixel validity must be boolean.'),
			);
		else if (!c.valid && !isNonEmptyString(c.reason))
			issues.push(
				issue(`${base}.reason`, 'invalid-pixel-needs-reason', 'An invalid pixel needs a reason.'),
			);
	});
	return issues;
}

export function readPixelOwnership(value: unknown, path = '$'): ValidationResult<PixelOwnership> {
	return resultOf<PixelOwnership>(validatePixelOwnership(value, path), value);
}

export type CompositeInput = {
	/** Existing raster/background radiance, straight alpha. */
	readonly rasterTotal: Rgb;
	/** Tile-ordered G4 radiance, straight alpha. */
	readonly tileOrdered: Rgb;
	/** Tile caustic radiance, straight alpha. */
	readonly tileCaustic: Rgb;
	/** Tile coverage alpha; a nonzero alpha is not completeness evidence. */
	readonly alpha: number;
};

export function premultipliedComposite(input: CompositeInput): Rgb {
	if (!isFiniteNumber(input.alpha) || input.alpha < 0 || input.alpha > 1)
		throw new Error('Composite alpha must lie in [0, 1].');
	const out: [number, number, number] = [0, 0, 0];
	for (let channel = 0; channel < 3; channel += 1) {
		const source = (input.tileOrdered[channel] ?? 0) + (input.tileCaustic[channel] ?? 0);
		out[channel] = source * input.alpha + (1 - input.alpha) * (input.rasterTotal[channel] ?? 0);
	}
	return out;
}

/**
 * A tile may carry a caustic-only spectral or RGB contribution on top of the
 * raster total; alpha interpolates only the G4 tile terms and leaves the
 * background raster unpremultiplied in the same expression.
 */
export function compositePixel(
	rasterTotal: Rgb,
	tile: { readonly ordered: Rgb; readonly caustic: Rgb; readonly alpha: number },
): Rgb {
	return premultipliedComposite({
		rasterTotal,
		tileOrdered: tile.ordered,
		tileCaustic: tile.caustic,
		alpha: tile.alpha,
	});
}

export const ALPHA_NEVER_IMPLIES_COMPLETENESS = true as const;

/** Completeness comes from validity and coverage records, never from a nonzero alpha. */
export function publishedPixelIsComplete(record: {
	readonly valid: boolean;
	readonly coverageComplete: boolean;
	readonly alpha: number;
}): boolean {
	return record.valid && record.coverageComplete;
}

export function isG4WorldTermEnabled(
	policy: CompositionPolicy,
	term: Parameters<typeof worldTermMaskHas>[1],
): boolean {
	return worldTermMaskHas(policy.worldTermMask, term);
}

export function validateCompositionFieldValues(
	policy: CompositionPolicy,
	descriptor: FieldDescriptor,
	values: readonly number[],
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	issues.push(...validateCompositionPolicy(policy));
	const valueIssues = validateFieldValues(descriptor, values);
	issues.push(...valueIssues);
	if (descriptor.valueKind === 'publishable-total' && !descriptor.nonnegative)
		issues.push(
			issue(
				'$.descriptor.nonnegative',
				'signed-publishable-total',
				'Published totals must be nonnegative.',
			),
		);
	return issues;
}

export type CompositionPolicyAuthority = {
	/** Admitted operator lease consulted whenever propagated Q or a solution reference is present. */
	readonly operatorLease?: OperatorLease | null;
	/** Authoritative contributing exchange patches derived from measured support. */
	readonly contributingPatches?: readonly string[];
};

export type CompositionPolicyAdmission =
	| {
			readonly status: 'admitted';
			readonly policy: CompositionPolicy;
			readonly solutionAdmission: Extract<OperatorSolutionAdmission, { status: 'admitted' }> | null;
	  }
	| {
			readonly status: 'withheld';
			readonly reason: 'invalid-policy' | 'missing-solution-authority' | 'solution-withheld';
			readonly issues: readonly ValidationIssue[];
	  };

/**
 * Physical admission of a composition policy, explicitly separated from
 * syntactic parsing (`readCompositionPolicy`). When propagated Q is enabled or
 * a solution reference is attached, this consults the live `OperatorLease`
 * authority so a withheld solution, inactive Q route or withheld patch cannot
 * be published as a physical product.
 */
export function admitCompositionPolicy(
	policy: CompositionPolicy,
	authority: CompositionPolicyAuthority = {},
): CompositionPolicyAdmission {
	const policyIssues = validateCompositionPolicy(policy);
	if (policyIssues.length)
		return { status: 'withheld', reason: 'invalid-policy', issues: policyIssues };
	const needsSolution =
		worldTermMaskHas(policy.worldTermMask, 'g4-propagated-q') || policy.solution !== null;
	if (!needsSolution) return { status: 'admitted', policy, solutionAdmission: null };
	if (policy.solution === null)
		return {
			status: 'withheld',
			reason: 'missing-solution-authority',
			issues: [
				issue(
					'$.solution',
					'missing-propagated-solution',
					'Enabled propagated-Q term requires a solution reference.',
				),
			],
		};
	if (!authority.operatorLease)
		return {
			status: 'withheld',
			reason: 'missing-solution-authority',
			issues: [
				issue(
					'$.authority.operatorLease',
					'missing-solution-authority',
					'Physical publication of a solution requires an OperatorLease authority to verify admission.',
				),
			],
		};
	const admission =
		authority.contributingPatches !== undefined
			? admitOperatorSolutionForPatches(
					authority.operatorLease,
					policy.solution,
					authority.contributingPatches,
				)
			: admitOperatorSolution(authority.operatorLease, policy.solution);
	if (admission.status !== 'admitted')
		return {
			status: 'withheld',
			reason: 'solution-withheld',
			issues: admission.issues,
		};
	return { status: 'admitted', policy, solutionAdmission: admission };
}
