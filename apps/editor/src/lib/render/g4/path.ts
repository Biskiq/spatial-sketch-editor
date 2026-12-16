/**
 * G4 · shared light-side prefix classification, mixed specular continuation
 * and pure reverse-cut specification.
 *
 * Removes identity connector `C` and straight sheet `T` ONLY for path
 * classification while preserving attenuation, provenance and per-link `T`
 * exchange qualification. No lossy projection drops per-link `T` status.
 */
import {
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPlainObject,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

import {
	EMPTY_PREFIX_FLAGS,
	G4_PATH_LETTERS,
	PATH_LETTER_BITS,
	SPECULAR_PREFIX_EVENTS,
	advancePrefixFlags,
	isSpecularPrefixEvent,
	pathMask,
	pathMaskHas,
	prefixAllowsIncidentDeposit,
	validatePathMask,
	validatePrefixFlags,
	type PathLetter,
	type PathMask,
	type PrefixEvent,
	type PrefixFlags,
} from './prefix';

export {
	EMPTY_PREFIX_FLAGS,
	G4_PATH_LETTERS,
	PATH_LETTER_BITS,
	SPECULAR_PREFIX_EVENTS,
	advancePrefixFlags,
	isSpecularPrefixEvent,
	pathMask,
	pathMaskHas,
	prefixAllowsIncidentDeposit,
	validatePathMask,
	validatePrefixFlags,
	type PathLetter,
	type PathMask,
	type PrefixEvent,
	type PrefixFlags,
};

export type ForwardEndReason =
	| 'miss'
	| 'escaped'
	| 'absorbed'
	| 'intercepted'
	| 'truncated'
	| 'unresolved'
	| 'ordinary-without-deposit'
	| 'scored-arrival';

export type ForwardPathState = {
	readonly historyId: string;
	readonly hasSpecular: boolean;
	readonly hasDiffuse: boolean;
	readonly exchangeGap: boolean;
	readonly bounce: number;
	readonly alive: boolean;
	readonly endReason: ForwardEndReason | null;
	readonly scoredEventIds: readonly string[];
};

export type ForwardDeposit = {
	readonly historyId: string;
	readonly eventId: string;
	readonly kind: 'incident-power';
	readonly incidentScore: number;
	readonly measure: 'mass' | 'density';
};

export type ForwardSurfaceEvent =
	| { readonly kind: 'miss' }
	| { readonly kind: 'escape' }
	| { readonly kind: 'absorb' }
	| { readonly kind: 'intercept' }
	| { readonly kind: 'truncate' }
	| { readonly kind: 'unresolved' }
	| { readonly kind: 'identity-connector' }
	| { readonly kind: 'pure-specular' }
	| { readonly kind: 'sheet-reflection' }
	| { readonly kind: 'sheet-transmission'; readonly breaksExchange?: boolean }
	| { readonly kind: 'diffuse' }
	| {
			readonly kind: 'mixed-arrival';
			readonly eventId: string;
			readonly selected: 'S' | 'Q' | 'U' | 'diffuse';
			readonly incidentScore?: number;
			readonly measure?: 'mass' | 'density';
	  }
	| {
			readonly kind: 'receiver-arrival';
			readonly eventId: string;
			readonly incidentScore?: number;
			readonly measure?: 'mass' | 'density';
	  };

export type ForwardStep = {
	readonly state: ForwardPathState;
	readonly deposits: readonly ForwardDeposit[];
};

const END_REASONS: readonly ForwardEndReason[] = [
	'miss',
	'escaped',
	'absorbed',
	'intercepted',
	'truncated',
	'unresolved',
	'ordinary-without-deposit',
	'scored-arrival',
];

export function validateForwardPathState(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-forward-state', 'A forward path state is required.'));
		return issues;
	}
	if (!isNonEmptyString(value.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'History id is required.'));
	validatePrefixFlags(value, path, issues);
	if (!Number.isSafeInteger(value.bounce) || (value.bounce as number) < 0)
		issues.push(
			issue(`${path}.bounce`, 'invalid-bounce', 'Bounce index must be nonnegative integer.'),
		);
	if (typeof value.alive !== 'boolean')
		issues.push(issue(`${path}.alive`, 'invalid-alive-flag', 'alive must be boolean.'));
	if (value.alive && value.endReason !== null)
		issues.push(
			issue(`${path}.endReason`, 'ended-live-path', 'A live path cannot have an end reason.'),
		);
	if (!value.alive && !END_REASONS.includes(value.endReason as ForwardEndReason))
		issues.push(
			issue(`${path}.endReason`, 'missing-end-reason', 'An ended path needs a valid end reason.'),
		);
	if (
		!Array.isArray(value.scoredEventIds) ||
		!value.scoredEventIds.every(isNonEmptyString) ||
		new Set(value.scoredEventIds).size !== value.scoredEventIds.length
	)
		issues.push(
			issue(
				`${path}.scoredEventIds`,
				'invalid-scored-event-ids',
				'Scored event ids must be unique nonempty strings.',
			),
		);
	return issues;
}

export function initialForwardState(historyId: string): ForwardPathState {
	if (!isNonEmptyString(historyId)) throw new Error('History id is required.');
	return freezeContract({
		historyId,
		hasSpecular: false,
		hasDiffuse: false,
		exchangeGap: false,
		bounce: 0,
		alive: true,
		endReason: null,
		scoredEventIds: [],
	});
}

function buildDeposit(
	state: ForwardPathState,
	event: { eventId?: unknown; incidentScore?: unknown; measure?: unknown },
	issues: ValidationIssue[],
): ForwardDeposit | null {
	if (!isNonEmptyString(event.eventId))
		issues.push(issue('$.event.eventId', 'invalid-event-id', 'Arrival event id is required.'));
	else if (state.scoredEventIds.includes(event.eventId))
		issues.push(
			issue('$.event.eventId', 'duplicate-event-scoring', 'Arrival event cannot score twice.'),
		);
	if (!isNonNegativeFinite(event.incidentScore))
		issues.push(
			issue(
				'$.event.incidentScore',
				'invalid-incident-score',
				'Incident score must be finite and nonnegative.',
			),
		);
	if (event.measure !== 'mass' && event.measure !== 'density')
		issues.push(issue('$.event.measure', 'invalid-measure', 'Measure must be mass or density.'));
	if (issues.length) return null;
	return {
		historyId: state.historyId,
		eventId: event.eventId as string,
		kind: 'incident-power',
		incidentScore: event.incidentScore as number,
		measure: event.measure as 'mass' | 'density',
	};
}

function endedState(
	state: ForwardPathState,
	endReason: ForwardEndReason,
	bounce = state.bounce,
	scoredEventId?: string,
): ForwardPathState {
	return {
		...state,
		alive: false,
		endReason,
		bounce,
		scoredEventIds: scoredEventId
			? [...state.scoredEventIds, scoredEventId]
			: [...state.scoredEventIds],
	};
}

export function advanceForwardPhoton(
	state: ForwardPathState,
	event: ForwardSurfaceEvent,
): ValidationResult<ForwardStep> {
	const stateIssues = validateForwardPathState(state);
	if (stateIssues.length) return { ok: false, issues: stateIssues };
	if (!state.alive)
		return {
			ok: false,
			issues: [issue('$.state', 'step-after-end', 'A completed forward history cannot continue.')],
		};
	if (
		event.kind === 'miss' ||
		event.kind === 'escape' ||
		event.kind === 'absorb' ||
		event.kind === 'intercept' ||
		event.kind === 'truncate' ||
		event.kind === 'unresolved'
	) {
		const map: Record<typeof event.kind, ForwardEndReason> = {
			miss: 'miss',
			escape: 'escaped',
			absorb: 'absorbed',
			intercept: 'intercepted',
			truncate: 'truncated',
			unresolved: 'unresolved',
		};
		return {
			ok: true,
			value: freezeContract({ state: endedState(state, map[event.kind]), deposits: [] }),
		};
	}
	if (event.kind === 'identity-connector') {
		return {
			ok: true,
			value: freezeContract({
				state: {
					...state,
					...advancePrefixFlags(state, 'identity-connector'),
					bounce: state.bounce + 1,
				},
				deposits: [],
			}),
		};
	}
	if (event.kind === 'pure-specular' || event.kind === 'sheet-reflection') {
		return {
			ok: true,
			value: freezeContract({
				state: {
					...state,
					...advancePrefixFlags(
						state,
						event.kind === 'pure-specular' ? 'specular' : 'sheet-reflection',
					),
					bounce: state.bounce + 1,
				},
				deposits: [],
			}),
		};
	}
	if (event.kind === 'sheet-transmission') {
		return {
			ok: true,
			value: freezeContract({
				state: {
					...state,
					...advancePrefixFlags(state, 'sheet-transmission', {
						sheetBreaksExchange: event.breaksExchange,
					}),
					bounce: state.bounce + 1,
				},
				deposits: [],
			}),
		};
	}
	if (event.kind === 'diffuse') {
		return {
			ok: true,
			value: freezeContract({
				state: {
					...endedState(state, 'ordinary-without-deposit'),
					...advancePrefixFlags(state, 'diffuse'),
				},
				deposits: [],
			}),
		};
	}
	if (event.kind === 'mixed-arrival') {
		const issues: ValidationIssue[] = [];
		if (!isNonEmptyString(event.eventId))
			issues.push(issue('$.event.eventId', 'invalid-event-id', 'Arrival event id is required.'));
		if (!['S', 'Q', 'U', 'diffuse'].includes(event.selected))
			issues.push(issue('$.event.selected', 'unknown-mixed-selection', 'Unknown mixed selection.'));
		if (!prefixAllowsIncidentDeposit(state)) {
			if (issues.length) return { ok: false, issues };
			if (event.selected === 'S')
				return {
					ok: true,
					value: freezeContract({
						state: { ...state, ...advancePrefixFlags(state, 'specular'), bounce: state.bounce + 1 },
						deposits: [],
					}),
				};
			return {
				ok: true,
				value: freezeContract({
					state: {
						...endedState(state, 'ordinary-without-deposit'),
						...advancePrefixFlags(state, 'diffuse'),
					},
					deposits: [],
				}),
			};
		}
		const deposit = buildDeposit(state, event, issues);
		if (!deposit) return { ok: false, issues };
		if (event.selected === 'S') {
			return {
				ok: true,
				value: freezeContract({
					state: {
						...state,
						...advancePrefixFlags(state, 'specular'),
						historyId: `${state.historyId}#after:${deposit.eventId}`,
						bounce: state.bounce + 1,
						scoredEventIds: [...state.scoredEventIds, deposit.eventId],
					},
					deposits: [deposit],
				}),
			};
		}
		return {
			ok: true,
			value: freezeContract({
				state: endedState(state, 'scored-arrival', state.bounce + 1, deposit.eventId),
				deposits: [deposit],
			}),
		};
	}
	if (event.kind === 'receiver-arrival') {
		const issues: ValidationIssue[] = [];
		if (!isNonEmptyString(event.eventId))
			issues.push(issue('$.event.eventId', 'invalid-event-id', 'Arrival event id is required.'));
		if (!prefixAllowsIncidentDeposit(state)) {
			if (issues.length) return { ok: false, issues };
			return {
				ok: true,
				value: freezeContract({
					state: {
						...endedState(state, 'ordinary-without-deposit'),
						...advancePrefixFlags(state, 'diffuse'),
					},
					deposits: [],
				}),
			};
		}
		const deposit = buildDeposit(state, event, issues);
		if (!deposit) return { ok: false, issues };
		return {
			ok: true,
			value: freezeContract({
				state: endedState(state, 'scored-arrival', state.bounce + 1, deposit.eventId),
				deposits: [deposit],
			}),
		};
	}
	return {
		ok: false,
		issues: [issue('$.event.kind', 'unknown-forward-event', 'Unknown forward surface event.')],
	};
}

/**
 * Separate direction-density and discrete-mass continuation measures.
 *
 * - `s-only-proposal`: `f_S |cos θ_o| / q_S`
 * - `full-mixture`: `f_S |cos θ_o| / q` (joint or every-draw S evaluation; never divides twice)
 * - `label-after-direction`: `f_S |cos θ_o| / (q · p_S)`
 * - `discrete-mass`: `weight / probability` (delta branch probability mass)
 */
export type SpecularContinuationProposal =
	| { readonly measure: 'direction-density'; readonly kind: 's-only-proposal'; readonly qS: number }
	| { readonly measure: 'direction-density'; readonly kind: 'full-mixture'; readonly q: number }
	| {
			readonly measure: 'direction-density';
			readonly kind: 'label-after-direction';
			readonly q: number;
			readonly pS: number;
	  }
	| {
			readonly measure: 'discrete-mass';
			readonly kind: 'discrete-delta';
			readonly probability: number;
	  };

export const MIXED_RESAMPLE_UNTIL_S_SUPPORTED = false as const;

export function mixedSpecularContinuationFactor(
	numerator: number,
	proposal: SpecularContinuationProposal,
): ValidationResult<number> {
	const issues: ValidationIssue[] = [];
	if (!isNonNegativeFinite(numerator))
		issues.push(
			issue(
				'$.numerator',
				'invalid-numerator',
				'Continuation numerator must be finite and nonnegative.',
			),
		);
	if (!isPlainObject(proposal))
		return {
			ok: false,
			issues: [issue('$.proposal', 'missing-proposal', 'Proposal specification is required.')],
		};
	let denominator = Number.NaN;
	if (proposal.measure === 'direction-density') {
		if (proposal.kind === 's-only-proposal') {
			if (!isFiniteNumber(proposal.qS) || proposal.qS <= 0)
				issues.push(
					issue('$.proposal.qS', 'invalid-proposal-density', 'qS must be positive and finite.'),
				);
			else denominator = proposal.qS;
		} else if (proposal.kind === 'full-mixture') {
			if (!isFiniteNumber(proposal.q) || proposal.q <= 0)
				issues.push(
					issue('$.proposal.q', 'invalid-proposal-density', 'q must be positive and finite.'),
				);
			else denominator = proposal.q;
		} else if (proposal.kind === 'label-after-direction') {
			if (!isFiniteNumber(proposal.q) || proposal.q <= 0)
				issues.push(
					issue('$.proposal.q', 'invalid-proposal-density', 'q must be positive and finite.'),
				);
			if (!isFiniteNumber(proposal.pS) || proposal.pS <= 0 || proposal.pS > 1)
				issues.push(issue('$.proposal.pS', 'invalid-s-probability', 'pS must lie in (0, 1].'));
			if (!issues.length) denominator = proposal.q * proposal.pS;
		} else {
			issues.push(
				issue(
					'$.proposal.kind',
					'unsupported-proposal-strategy',
					'Unsupported direction-density strategy.',
				),
			);
		}
	} else if (proposal.measure === 'discrete-mass') {
		if (proposal.kind !== 'discrete-delta')
			issues.push(
				issue(
					'$.proposal.kind',
					'unsupported-proposal-strategy',
					'Unsupported discrete-mass strategy.',
				),
			);
		if (
			!isFiniteNumber(proposal.probability) ||
			proposal.probability <= 0 ||
			proposal.probability > 1
		)
			issues.push(
				issue(
					'$.proposal.probability',
					'invalid-discrete-probability',
					'Discrete probability must lie in (0, 1].',
				),
			);
		else denominator = proposal.probability;
	} else {
		issues.push(
			issue(
				'$.proposal.measure',
				'unknown-proposal-measure',
				'Measure must be direction-density or discrete-mass.',
			),
		);
	}
	if (issues.length) return { ok: false, issues };
	const factor = numerator / denominator;
	if (!isFiniteNumber(factor))
		return {
			ok: false,
			issues: [issue('$', 'non-finite-continuation', 'Continuation factor must be finite.')],
		};
	return { ok: true, value: factor };
}

export {
	INITIAL_EYE_WALK_STATE,
	evaluatePathWordCut,
	parseUniformPathWord,
	readEyeWalkState,
	stepReverseCut,
	validateEyeWalkState,
	walkReverseCut,
	type EyeWalkResult,
	type EyeWalkState,
	type EyeWalkStep,
	type ReverseLinkToken,
} from './reverse-cut';
