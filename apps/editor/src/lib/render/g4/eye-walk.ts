/** G4 · reverse eye-walk eligibility. */
import { issue, resultOf, type ValidationIssue, type ValidationResult } from './contract';

export type EyeWalkState = {
	/** Q scoring is permitted at the next vertex (set true after S/U, false after Q). */
	readonly allowQ: boolean;
	/** A straight sheet connector separates Q scoring from the previous state. */
	readonly gap: boolean;
};

export const INITIAL_EYE_WALK_STATE: EyeWalkState = { allowQ: true, gap: false };

export type EyeVertexLetter = 'S' | 'Q' | 'U' | 'T' | 'C';

export type EyeWalkStep = {
	readonly state: EyeWalkState;
	readonly scoreQ: boolean;
	readonly scoreU: boolean;
};

export type EyeWalkOptions = {
	/**
	 * Whether straight-sheet transmission `T` breaks inter-patch Q-Q exchange
	 * links for the active operator. Defaults to `true` (incumbent D1 rejects
	 * attenuated straight-sheet exchange links).
	 */
	readonly sheetBreaksExchange?: boolean;
};

/**
 * Walk one eye-order vertex (camera side first, then toward the light). The
 * initial state is `{ allowQ: true, gap: false }`: a primary Q at the camera
 * vertex is eligible, matching the architecture reference algorithm. An
 * exchange-breaking straight sheet T sets gap and preserves allowQ; an
 * operator-admitted straight sheet (`sheetBreaksExchange: false`) preserves
 * state without setting gap. Identity connector C preserves the complete
 * state. A selected S or U sets allowQ=true; a selected Q sets allowQ=false.
 * `gap` clears after a scoring vertex decision. Q is scored only when
 * `(allowQ || gap)`; U is always scored.
 */
export function stepEyeWalk(
	state: EyeWalkState,
	vertex: EyeVertexLetter,
	options: EyeWalkOptions = {},
): EyeWalkStep {
	if (!['S', 'Q', 'U', 'T', 'C'].includes(vertex))
		throw new Error(`Unknown eye vertex letter: ${String(vertex)}`);
	if (vertex === 'C') {
		return { state: { ...state }, scoreQ: false, scoreU: false };
	}
	if (vertex === 'T') {
		const breaksExchange = options.sheetBreaksExchange ?? true;
		return {
			state: { allowQ: state.allowQ, gap: breaksExchange ? true : state.gap },
			scoreQ: false,
			scoreU: false,
		};
	}
	if (vertex === 'U') {
		return {
			state: { allowQ: true, gap: false },
			scoreQ: false,
			scoreU: true,
		};
	}
	if (vertex === 'S') {
		return {
			state: { allowQ: true, gap: false },
			scoreQ: false,
			scoreU: false,
		};
	}
	return {
		state: { allowQ: false, gap: false },
		scoreQ: Boolean(state.allowQ || state.gap),
		scoreU: false,
	};
}

export type EyeWalkResult = {
	readonly steps: readonly (EyeWalkStep & { readonly vertex: EyeVertexLetter })[];
	readonly state: EyeWalkState;
};

export function walkEyeLetters(
	letters: readonly EyeVertexLetter[],
	initial: EyeWalkState = INITIAL_EYE_WALK_STATE,
	options: EyeWalkOptions = {},
): EyeWalkResult {
	let state = initial;
	const steps: (EyeWalkStep & { readonly vertex: EyeVertexLetter })[] = [];
	for (const vertex of letters) {
		const step = stepEyeWalk(state, vertex, options);
		steps.push({ ...step, vertex });
		state = step.state;
	}
	return { steps, state };
}

/**
 * Walk a stored path word whose letters are listed light side first (the
 * fixture convention); the reverse eye walk reads the word from the eye end.
 */
export function walkStoredPathWord(word: string, options: EyeWalkOptions = {}): EyeWalkResult {
	if (!/^[SQTUC]*$/.test(word)) throw new Error(`Unknown eye vertex letter in word: ${word}`);
	return walkEyeLetters([...word].reverse() as EyeVertexLetter[], INITIAL_EYE_WALK_STATE, options);
}

/** Eligibility summary for a full reverse word (camera side first). */
export function eyeWalkScores(
	letters: readonly EyeVertexLetter[],
	initial: EyeWalkState = INITIAL_EYE_WALK_STATE,
): {
	readonly q: readonly number[];
	readonly u: readonly number[];
	readonly state: EyeWalkState;
} {
	const walk = walkEyeLetters(letters, initial);
	const q = walk.steps.flatMap((step, index) => (step.scoreQ ? [index] : []));
	const u = walk.steps.flatMap((step, index) => (step.scoreU ? [index] : []));
	return { q, u, state: walk.state };
}

/**
 * Reverse eye walk at a mixed receiver given the eye-side suffix (camera side
 * first). The forward history and the reverse eye walk exchange only path
 * eligibility, never estimator factors: a mixed receiver's Q term is scored
 * when the eye-side state allows Q or has a sheet gap, its U term is always
 * scored, and an S vertex is a continuation event that reopens Q eligibility.
 * An identity connector C preserves the incoming eye state. After a forward S
 * event the scored diffuse branch ends while an independently admitted S lobe
 * may continue; the eye-side suffix is accounted for by this explicit walk.
 */
export function reverseMixedReceiverEligibility(eyeSuffixBeforeMixed: readonly EyeVertexLetter[]): {
	readonly mixedQScored: boolean;
	readonly mixedUScored: true;
	readonly state: EyeWalkState;
} {
	const walk = walkEyeLetters(eyeSuffixBeforeMixed);
	return {
		mixedQScored: Boolean(walk.state.allowQ || walk.state.gap),
		mixedUScored: true,
		state: walk.state,
	};
}

export function validateEyeWalkState(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-eye-state', 'An eye walk state is required.'));
		return issues;
	}
	const state = value as Record<string, unknown>;
	if (typeof state.allowQ !== 'boolean')
		issues.push(issue(`${path}.allowQ`, 'invalid-allow-q', 'allowQ must be boolean.'));
	if (typeof state.gap !== 'boolean')
		issues.push(issue(`${path}.gap`, 'invalid-gap', 'gap must be boolean.'));
	return issues;
}

export function readEyeWalkState(value: unknown): ValidationResult<EyeWalkState> {
	return resultOf<EyeWalkState>(validateEyeWalkState(value), value);
}
