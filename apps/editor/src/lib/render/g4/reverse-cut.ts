/**
 * G4 · pure reverse-cut specification with per-link `T` qualification and `C` identity.
 *
 * Preserves per-link exchange qualification (`breaksExchange`) on every `T`
 * token rather than projecting it away. Joined forward + reverse evaluation
 * checks agreement across both sheet policies and mixed per-link sequences.
 */
import {
	freezeContract,
	issue,
	isPlainObject,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { EMPTY_PREFIX_FLAGS, advancePrefixFlags, prefixAllowsIncidentDeposit } from './path';

export type EyeWalkState = {
	readonly allowQ: boolean;
	readonly gap: boolean;
};

export const INITIAL_EYE_WALK_STATE: EyeWalkState = Object.freeze({ allowQ: true, gap: false });

export type ReverseLinkToken =
	| { readonly letter: 'S' | 'Q' | 'U' | 'C' }
	| { readonly letter: 'T'; readonly breaksExchange: boolean };

export type EyeWalkStep = {
	readonly token: ReverseLinkToken;
	readonly state: EyeWalkState;
	readonly scoreQ: boolean;
	readonly scoreU: boolean;
};

export type EyeWalkResult = {
	readonly steps: readonly EyeWalkStep[];
	readonly state: EyeWalkState;
	readonly scoredQIndices: readonly number[];
	readonly scoredUIndices: readonly number[];
};

export function validateEyeWalkState(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-eye-state', 'An eye walk state is required.'));
		return issues;
	}
	if (typeof value.allowQ !== 'boolean')
		issues.push(issue(`${path}.allowQ`, 'invalid-allow-q', 'allowQ must be boolean.'));
	if (typeof value.gap !== 'boolean')
		issues.push(issue(`${path}.gap`, 'invalid-gap', 'gap must be boolean.'));
	return issues;
}

export function readEyeWalkState(value: unknown): ValidationResult<EyeWalkState> {
	return resultOf<EyeWalkState>(validateEyeWalkState(value), value);
}

/**
 * Pure reverse-cut transition with explicit per-link `T` qualification and `C`
 * identity preservation.
 */
export function stepReverseCut(state: EyeWalkState, token: ReverseLinkToken): EyeWalkStep {
	if (token.letter === 'C') {
		return freezeContract({ token, state: { ...state }, scoreQ: false, scoreU: false });
	}
	if (token.letter === 'T') {
		return freezeContract({
			token,
			state: { allowQ: state.allowQ, gap: token.breaksExchange ? true : state.gap },
			scoreQ: false,
			scoreU: false,
		});
	}
	if (token.letter === 'U') {
		return freezeContract({
			token,
			state: { allowQ: true, gap: false },
			scoreQ: false,
			scoreU: true,
		});
	}
	if (token.letter === 'S') {
		return freezeContract({
			token,
			state: { allowQ: true, gap: false },
			scoreQ: false,
			scoreU: false,
		});
	}
	if (token.letter === 'Q') {
		return freezeContract({
			token,
			state: { allowQ: false, gap: false },
			scoreQ: Boolean(state.allowQ || state.gap),
			scoreU: false,
		});
	}
	throw new Error(`Unknown reverse link token: ${String((token as { letter?: unknown }).letter)}`);
}

/** Walk a sequence of qualified reverse link tokens (eye side first, toward light). */
export function walkReverseCut(
	tokensEyeToLight: readonly ReverseLinkToken[],
	initial: EyeWalkState = INITIAL_EYE_WALK_STATE,
): EyeWalkResult {
	let state = initial;
	const steps: EyeWalkStep[] = [];
	const scoredQIndices: number[] = [];
	const scoredUIndices: number[] = [];
	tokensEyeToLight.forEach((token, index) => {
		const step = stepReverseCut(state, token);
		steps.push(step);
		if (step.scoreQ) scoredQIndices.push(index);
		if (step.scoreU) scoredUIndices.push(index);
		state = step.state;
	});
	return freezeContract({ steps, state, scoredQIndices, scoredUIndices });
}

/** Lift a light-to-eye string word under one uniform T exchange policy without losing T flags. */
export function parseUniformPathWord(
	wordLightToEye: string,
	sheetBreaksExchange: boolean,
): readonly ReverseLinkToken[] {
	if (!/^[SQTUC]*$/.test(wordLightToEye))
		throw new Error(`Unknown path letter in word: ${wordLightToEye}`);
	return freezeContract(
		[...wordLightToEye].map(
			(ch): ReverseLinkToken =>
				ch === 'T'
					? { letter: 'T', breaksExchange: sheetBreaksExchange }
					: { letter: ch as 'S' | 'Q' | 'U' | 'C' },
		),
	);
}

/**
 * Joined forward + reverse cut evaluation on one qualified light-to-eye word.
 */
export function evaluatePathWordCut(tokensLightToEye: readonly ReverseLinkToken[]): {
	readonly isCaustic: boolean;
	readonly forwardFirstArrivalIndex: number | null;
	readonly reverseEyeToLight: EyeWalkResult;
	readonly reverseScoredLightIndices: {
		readonly q: readonly number[];
		readonly u: readonly number[];
	};
} {
	let flags = EMPTY_PREFIX_FLAGS;
	let forwardFirstArrivalIndex: number | null = null;
	for (let i = 0; i < tokensLightToEye.length; i++) {
		const token = tokensLightToEye[i]!;
		if (token.letter === 'C') {
			flags = advancePrefixFlags(flags, 'identity-connector');
		} else if (token.letter === 'T') {
			flags = advancePrefixFlags(flags, 'sheet-transmission', {
				sheetBreaksExchange: token.breaksExchange,
			});
		} else if (token.letter === 'S') {
			flags = advancePrefixFlags(flags, 'specular');
		} else {
			if (forwardFirstArrivalIndex === null && prefixAllowsIncidentDeposit(flags))
				forwardFirstArrivalIndex = i;
			flags = advancePrefixFlags(flags, 'diffuse');
		}
	}
	const reversed = [...tokensLightToEye].reverse();
	const reverseEyeToLight = walkReverseCut(reversed);
	const n = tokensLightToEye.length;
	const toLightIndex = (eyeIndex: number) => n - 1 - eyeIndex;
	return freezeContract({
		isCaustic: forwardFirstArrivalIndex !== null,
		forwardFirstArrivalIndex,
		reverseEyeToLight,
		reverseScoredLightIndices: {
			q: reverseEyeToLight.scoredQIndices.map(toLightIndex),
			u: reverseEyeToLight.scoredUIndices.map(toLightIndex),
		},
	});
}
