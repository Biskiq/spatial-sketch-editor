/**
 * G4 Stage 3b · state-gated eye walk, exchange traversal switching and
 * explicit fallback routing.
 *
 * The pure transition keeps `allowQ` and `gap` exactly as the Stage 1 cut
 * contract: identity `C` preserves both flags, an exchange-breaking straight
 * sheet `T` sets `gap` while preserving `allowQ`, `S` and `U` reopen `allowQ`,
 * and `Q` scores when `allowQ || gap` then closes it. Physical continuation
 * selection is separate from scoring eligibility.
 */
import type { SurfaceShading } from '../optics/types';
import { responseFamilyCompatibilityIssues } from './response-eval';
import type { DiffuseResponseFamily } from './response-types';
import { INITIAL_EYE_WALK_STATE, type EyeWalkState, type ReverseLinkToken } from './reverse-cut';
import {
	freezeContract,
	issue,
	type ValidationIssue,
	type ValidationResult,
	resultOf,
} from './contract';

export type EyeWalkMode = 'gated-hybrid' | 'full-explicit' | 'g3-only-fallback';
export type EyeContinuationTerm = 'S' | 'Q' | 'U' | 'end';
export type ExchangeSheetPolicy = 'stage3a-d1-reject-all' | 'unit-sheet-admitted';

export type EyeWalkVertex =
	| { readonly kind: 'identity' }
	| {
			readonly kind: 'sheet-transmission';
			readonly breaksExchange: boolean;
	  }
	| {
			readonly kind: 'surface';
			readonly hasQ: boolean;
			readonly hasU: boolean;
			readonly continuation: EyeContinuationTerm;
	  };

export type EyeWalkStep = {
	readonly vertex: EyeWalkVertex;
	readonly stateBefore: EyeWalkState;
	readonly stateAfter: EyeWalkState;
	readonly scoreQ: boolean;
	readonly scoreU: boolean;
};

/**
 * Shared exchange-link and traversal predicate. Both the retained exchange
 * operator and the reverse traversal read this decision, so they switch
 * together for a qualified recipe.
 */
export function sheetTransmissionAdmittedByExchange(
	policy: ExchangeSheetPolicy,
	physicalBreak: boolean,
): boolean {
	if (policy === 'stage3a-d1-reject-all') return false;
	return !physicalBreak;
}

export function sheetTransmissionSetsExchangeGap(
	policy: ExchangeSheetPolicy,
	physicalBreak: boolean,
): boolean {
	return !sheetTransmissionAdmittedByExchange(policy, physicalBreak);
}

export function validateEyeWalkVertex(value: unknown, path = '$'): ValidationResult<EyeWalkVertex> {
	const issues: ValidationIssue[] = [];
	if (!value || typeof value !== 'object') {
		issues.push(issue(path, 'invalid-eye-vertex', 'An eye vertex is required.'));
		return resultOf<EyeWalkVertex>(issues, value);
	}
	const vertex = value as Record<string, unknown>;
	if (vertex.kind === 'identity') return resultOf<EyeWalkVertex>(issues, value);
	if (vertex.kind === 'sheet-transmission') {
		if (typeof vertex.breaksExchange !== 'boolean')
			issues.push(
				issue(
					`${path}.breaksExchange`,
					'invalid-exchange-flag',
					'sheet transmission breaksExchange must be boolean.',
				),
			);
		return resultOf<EyeWalkVertex>(issues, value);
	}
	if (vertex.kind === 'surface') {
		if (typeof vertex.hasQ !== 'boolean')
			issues.push(issue(`${path}.hasQ`, 'invalid-q-flag', 'hasQ must be boolean.'));
		if (typeof vertex.hasU !== 'boolean')
			issues.push(issue(`${path}.hasU`, 'invalid-u-flag', 'hasU must be boolean.'));
		if (
			vertex.continuation !== 'S' &&
			vertex.continuation !== 'Q' &&
			vertex.continuation !== 'U' &&
			vertex.continuation !== 'end'
		)
			issues.push(
				issue(
					`${path}.continuation`,
					'invalid-continuation',
					'Continuation must be S, Q, U or end.',
				),
			);
		return resultOf<EyeWalkVertex>(issues, value);
	}
	issues.push(issue(`${path}.kind`, 'unknown-eye-vertex', 'Unknown eye walk vertex kind.'));
	return resultOf<EyeWalkVertex>(issues, value);
}

/** One state-gated reverse walk step. */
export function stepEyeWalk(state: EyeWalkState, vertex: EyeWalkVertex): EyeWalkStep {
	if (vertex.kind === 'identity')
		return freezeContract({
			vertex,
			stateBefore: state,
			stateAfter: { allowQ: state.allowQ, gap: state.gap },
			scoreQ: false,
			scoreU: false,
		});
	if (vertex.kind === 'sheet-transmission')
		return freezeContract({
			vertex,
			stateBefore: state,
			stateAfter: {
				allowQ: state.allowQ,
				gap: vertex.breaksExchange ? true : state.gap,
			},
			scoreQ: false,
			scoreU: false,
		});
	const scoreQ = vertex.hasQ && (state.allowQ || state.gap);
	const scoreU = vertex.hasU;
	return freezeContract({
		vertex,
		stateBefore: state,
		stateAfter: {
			allowQ: vertex.continuation === 'S' || vertex.continuation === 'U',
			gap: false,
		},
		scoreQ,
		scoreU,
	});
}

export type EyeWordOptions = {
	readonly exchangePolicy?: ExchangeSheetPolicy;
	/** Unit straight sheet transmission (raw T = 1) for per-link switching tests. */
	readonly unitTransmission?: boolean;
	/** Explicit per-link override; defaults from the exchange policy. */
	readonly sheetBreaksExchange?: boolean;
};

export type EyeWordStep = {
	readonly eyeIndex: number;
	readonly lightIndex: number;
	readonly letter: 'S' | 'Q' | 'U' | 'T' | 'C';
	readonly scoreQ: boolean;
	readonly scoreU: boolean;
	readonly stateBefore: EyeWalkState;
	readonly stateAfter: EyeWalkState;
};

export type EyeWordEvaluation = {
	readonly wordLightToEye: string;
	readonly steps: readonly EyeWordStep[];
	readonly scoredLightIndices: { readonly q: readonly number[]; readonly u: readonly number[] };
	readonly state: EyeWalkState;
};

export function evaluateEyeWalkWord(
	wordLightToEye: string,
	options: EyeWordOptions = {},
): EyeWordEvaluation {
	if (!/^[SQTUC]*$/.test(wordLightToEye))
		throw new Error(`Unknown path letter in word: ${wordLightToEye}`);
	const policy = options.exchangePolicy ?? 'stage3a-d1-reject-all';
	const breaksExchange =
		options.sheetBreaksExchange ??
		sheetTransmissionSetsExchangeGap(policy, options.unitTransmission !== true);
	const letters = [...wordLightToEye] as ('S' | 'Q' | 'U' | 'T' | 'C')[];
	let state = INITIAL_EYE_WALK_STATE;
	const steps: EyeWordStep[] = [];
	const scoredQ: number[] = [];
	const scoredU: number[] = [];
	const n = letters.length;
	for (let eyeIndex = 0; eyeIndex < n; eyeIndex++) {
		const letter = letters[n - 1 - eyeIndex]!;
		const vertex: EyeWalkVertex =
			letter === 'C'
				? { kind: 'identity' }
				: letter === 'T'
					? { kind: 'sheet-transmission', breaksExchange }
					: letter === 'S'
						? { kind: 'surface', hasQ: false, hasU: false, continuation: 'S' }
						: letter === 'Q'
							? { kind: 'surface', hasQ: true, hasU: false, continuation: 'Q' }
							: { kind: 'surface', hasQ: false, hasU: true, continuation: 'U' };
		const step = stepEyeWalk(state, vertex);
		const lightIndex = n - 1 - eyeIndex;
		steps.push(
			freezeContract({
				eyeIndex,
				lightIndex,
				letter,
				scoreQ: step.scoreQ,
				scoreU: step.scoreU,
				stateBefore: step.stateBefore,
				stateAfter: step.stateAfter,
			}),
		);
		if (step.scoreQ) scoredQ.push(lightIndex);
		if (step.scoreU) scoredU.push(lightIndex);
		state = step.stateAfter;
	}
	return freezeContract({
		wordLightToEye,
		steps,
		scoredLightIndices: { q: scoredQ, u: scoredU },
		state,
	});
}

export function tokensLightToEyeFromWord(
	wordLightToEye: string,
	options: EyeWordOptions = {},
): readonly ReverseLinkToken[] {
	if (!/^[SQTUC]*$/.test(wordLightToEye))
		throw new Error(`Unknown path letter in word: ${wordLightToEye}`);
	const policy = options.exchangePolicy ?? 'stage3a-d1-reject-all';
	const breaksExchange =
		options.sheetBreaksExchange ??
		sheetTransmissionSetsExchangeGap(policy, options.unitTransmission !== true);
	return [...wordLightToEye].map((letter) =>
		letter === 'T'
			? ({ letter: 'T', breaksExchange } as const)
			: ({ letter: letter as 'S' | 'Q' | 'U' | 'C' } as const),
	);
}

export type EyeDiffuseRoute =
	| { readonly kind: 'no-diffuse' }
	| { readonly kind: 'Q'; readonly family: 'lambert-uncoupled' }
	| {
			readonly kind: 'gated-out';
			readonly family: 'lambert-uncoupled';
			readonly reason: 'q-prefix-closed';
	  }
	| {
			readonly kind: 'U';
			readonly family: DiffuseResponseFamily;
			readonly explicitFallback: boolean;
			readonly reason: string | null;
	  }
	| {
			readonly kind: 'withheld';
			readonly family: DiffuseResponseFamily | null;
			readonly reason: string;
	  };

export function classifyEyeDiffuseFamily(shading: SurfaceShading): DiffuseResponseFamily | null {
	const hasDiffuse = shading.rho.some((value) => value > 0);
	if (!hasDiffuse) return null;
	if (shading.metalness === 0) {
		for (const family of [
			'lambert-uncoupled',
			'coupled-dielectric-diffuse',
			'charlie-sheen-layered',
		] as const) {
			if (responseFamilyCompatibilityIssues(family, shading).length === 0) return family;
		}
	}
	return null;
}

export function resolveEyeDiffuseRoute(input: {
	readonly policy: EyeWalkMode;
	readonly shading: SurfaceShading;
	readonly qAvailable: boolean;
	readonly qFailureReason?: string;
	readonly qStateEligible?: boolean;
	readonly uAvailable: (family: DiffuseResponseFamily) => boolean;
}): EyeDiffuseRoute {
	const family = classifyEyeDiffuseFamily(input.shading);
	if (family === null) {
		if (input.shading.rho.some((value) => value > 0))
			return freezeContract({
				kind: 'withheld' as const,
				family: null,
				reason: 'unsupported-response-family',
			});
		return freezeContract({ kind: 'no-diffuse' as const });
	}
	if (input.policy === 'g3-only-fallback')
		return freezeContract({
			kind: 'withheld' as const,
			family,
			reason: 'g3-only-fallback',
		});
	if (input.policy === 'full-explicit') {
		if (input.uAvailable(family))
			return freezeContract({
				kind: 'U' as const,
				family,
				explicitFallback: true,
				reason: 'full-explicit-mode',
			});
		return freezeContract({
			kind: 'withheld' as const,
			family,
			reason: 'u-response-unavailable',
		});
	}
	if (family === 'lambert-uncoupled') {
		if (input.qStateEligible === false) {
			if (input.uAvailable(family))
				return freezeContract({
					kind: 'U' as const,
					family,
					explicitFallback: true,
					reason: 'q-prefix-closed',
				});
			return freezeContract({
				kind: 'gated-out' as const,
				family,
				reason: 'q-prefix-closed' as const,
			});
		}
		if (input.qAvailable)
			return freezeContract({ kind: 'Q' as const, family: 'lambert-uncoupled' as const });
		if (input.uAvailable(family))
			return freezeContract({
				kind: 'U' as const,
				family,
				explicitFallback: true,
				reason: input.qFailureReason ?? 'q-unavailable',
			});
		return freezeContract({
			kind: 'withheld' as const,
			family,
			reason: input.qFailureReason ?? 'q-unavailable',
		});
	}
	if (input.uAvailable(family))
		return freezeContract({
			kind: 'U' as const,
			family,
			explicitFallback: false,
			reason: null,
		});
	return freezeContract({
		kind: 'withheld' as const,
		family,
		reason: 'u-response-unavailable',
	});
}

export type EyeEstimatorAvailability = {
	readonly mode: EyeWalkMode;
	readonly labels: readonly string[];
	readonly reason: string | null;
};

export function resolveEyeEstimatorAvailability(input: {
	readonly hasQProvider: boolean;
	readonly hasUStore: boolean;
}): EyeEstimatorAvailability {
	if (input.hasQProvider && input.hasUStore)
		return freezeContract({
			mode: 'gated-hybrid' as const,
			labels: [] as readonly string[],
			reason: null,
		});
	if (input.hasQProvider)
		return freezeContract({
			mode: 'gated-hybrid' as const,
			labels: ['explicit-u-store-absent'] as readonly string[],
			reason: null,
		});
	if (input.hasUStore)
		return freezeContract({
			mode: 'full-explicit' as const,
			labels: ['explicit-u-only'] as readonly string[],
			reason: 'q-provider-absent',
		});
	return freezeContract({
		mode: 'g3-only-fallback' as const,
		labels: ['g3-only-fallback', 'caustic-omitted'] as readonly string[],
		reason: 'caustic-input-absent',
	});
}

export function validateEyeWordOptions(options: EyeWordOptions): ValidationResult<EyeWordOptions> {
	const issues: ValidationIssue[] = [];
	if (
		options.exchangePolicy !== undefined &&
		options.exchangePolicy !== 'stage3a-d1-reject-all' &&
		options.exchangePolicy !== 'unit-sheet-admitted'
	)
		issues.push(
			issue('$.exchangePolicy', 'unknown-exchange-policy', 'Unknown exchange sheet policy.'),
		);
	if (options.sheetBreaksExchange !== undefined && typeof options.sheetBreaksExchange !== 'boolean')
		issues.push(
			issue(
				'$.sheetBreaksExchange',
				'invalid-exchange-flag',
				'sheetBreaksExchange must be boolean.',
			),
		);
	return resultOf<EyeWordOptions>(issues, options);
}
