/**
 * G4 · forward-caustic state machine and reverse eye-walk eligibility.
 *
 * One decided forward photon produces the Q and U caustic estimator; the
 * reverse eye walk evaluates the same partition without multiplying two
 * estimators or resampling until a specular label. This module encodes only
 * the path-partition state rules frozen in the architecture (§5); optical
 * factors (f_S, f_Q, Fresnel, PDFs) are inputs from the resolved response /
 * proposal authority, not reimplemented here.
 *
 * Mixed-receiver rules:
 *  - Before any S event, a mixed receiver never scores. Its S lobe may continue
 *    independently with `f_S |n·d_out| / q_S` (S-only proposal), with
 *    `f_S |n·d_out| / q` (full mixture, evaluating S every draw), or with
 *    `f_S |n·d_out| / (q p_S(d))` only when the label is sampled after the
 *    direction with `p_S` and non-S selections stop. Resample-until-S is not a
 *    supported proposal. A non-specular selection ends ordinary without deposit.
 *  - After at least one S event, arrival at a mixed receiver scores incident
 *    power once for the scored diffuse branch. A selected non-S lobe ends that
 *    branch. A selected S lobe is independently admitted and continues the
 *    specular branch; it does not re-score the same arrival event. Each scored
 *    event carries a unique event id, so multiple incident observations along
 *    one specular history stay distinct while duplicate scoring is rejected.
 */
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { advancePrefixFlags, prefixAllowsIncidentDeposit } from './prefix';

export type ForwardEndReason =
	| 'miss'
	| 'escaped'
	| 'absorbed'
	| 'truncated'
	| 'ordinary-without-deposit'
	| 'scored-arrival';

export type ForwardPathState = {
	readonly historyId: string;
	readonly hasSpecular: boolean;
	readonly hasDiffuse: boolean;
	/** A straight sheet transmission opened an exchange break that a later S must clear. */
	readonly exchangeGap: boolean;
	readonly bounce: number;
	readonly alive: boolean;
	readonly endReason: ForwardEndReason | null;
	/** Arrival event ids already scored on this history; re-scoring one is duplicate. */
	readonly scoredEventIds: readonly string[];
};

export type ForwardDeposit = {
	readonly historyId: string;
	readonly eventId: string;
	readonly kind: 'incident-power';
	/** Incident projected flux already computed by the estimator; no extra arrival cosine. */
	readonly incidentScore: number;
	readonly measure: 'mass' | 'density';
};

export type ForwardSurfaceEvent =
	| { readonly kind: 'miss' }
	| { readonly kind: 'escape' }
	| { readonly kind: 'absorb' }
	| { readonly kind: 'truncate' }
	| { readonly kind: 'pure-specular' }
	| { readonly kind: 'sheet-reflection' }
	| { readonly kind: 'sheet-transmission' }
	| { readonly kind: 'diffuse' }
	| {
			readonly kind: 'mixed-arrival';
			readonly eventId: string;
			readonly selected: 'S' | 'Q' | 'U' | 'diffuse';
			/** Precomputed incident score used only when this arrival scores after a prior S. */
			readonly incidentScore?: number;
			readonly measure?: 'mass' | 'density';
	  }
	| {
			readonly kind: 'receiver-arrival';
			readonly eventId: string;
			/** An eligible diffuse/Lambert receiver; pure specular is handled by pure-specular. */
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
	'truncated',
	'ordinary-without-deposit',
	'scored-arrival',
];

export function validateForwardPathState(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-forward-state', 'A forward path state is required.'));
		return issues;
	}
	const s = value as Record<string, unknown>;
	if (!isNonEmptyString(s.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'History id is required.'));
	if (typeof s.hasSpecular !== 'boolean')
		issues.push(
			issue(`${path}.hasSpecular`, 'invalid-specular-flag', 'hasSpecular must be boolean.'),
		);
	if (typeof s.hasDiffuse !== 'boolean')
		issues.push(issue(`${path}.hasDiffuse`, 'invalid-diffuse-flag', 'hasDiffuse must be boolean.'));
	if (typeof s.exchangeGap !== 'boolean')
		issues.push(
			issue(`${path}.exchangeGap`, 'invalid-exchange-gap', 'exchangeGap must be boolean.'),
		);
	if (!Number.isInteger(s.bounce) || (s.bounce as number) < 0)
		issues.push(
			issue(`${path}.bounce`, 'invalid-bounce', 'Bounce index must be a nonnegative integer.'),
		);
	if (typeof s.alive !== 'boolean')
		issues.push(issue(`${path}.alive`, 'invalid-alive-flag', 'alive must be boolean.'));
	if (s.alive && s.endReason !== null)
		issues.push(
			issue(`${path}.endReason`, 'ended-live-path', 'A live path cannot have an end reason.'),
		);
	if (!s.alive && !END_REASONS.includes(s.endReason as ForwardEndReason))
		issues.push(
			issue(`${path}.endReason`, 'missing-end-reason', 'An ended path needs a valid end reason.'),
		);
	if (
		!Array.isArray(s.scoredEventIds) ||
		!s.scoredEventIds.every(isNonEmptyString) ||
		new Set(s.scoredEventIds).size !== s.scoredEventIds.length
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
	return {
		historyId,
		hasSpecular: false,
		hasDiffuse: false,
		exchangeGap: false,
		bounce: 0,
		alive: true,
		endReason: null,
		scoredEventIds: [],
	};
}

function validateScore(
	event: { incidentScore?: unknown; measure?: unknown },
	path: string,
	issues: ValidationIssue[],
) {
	if (!isNonNegativeFinite(event.incidentScore))
		issues.push(
			issue(
				`${path}.incidentScore`,
				'invalid-incident-score',
				'Incident score must be finite and nonnegative.',
			),
		);
	if (event.measure !== 'mass' && event.measure !== 'density')
		issues.push(issue(`${path}.measure`, 'invalid-measure', 'Measure must be mass or density.'));
}

function validateArrivalEventId(
	event: { eventId?: unknown },
	subject: string,
	issues: ValidationIssue[],
) {
	if (!isNonEmptyString(event.eventId))
		issues.push(
			issue(`${subject}.eventId`, 'invalid-event-id', 'An arrival event needs a nonempty id.'),
		);
}

function scoreDeposit(
	state: ForwardPathState,
	event: { eventId?: unknown; incidentScore?: unknown; measure?: unknown },
	subject: string,
	issues: ValidationIssue[],
	subjectPath: string,
): ForwardDeposit | null {
	validateArrivalEventId(event, subjectPath, issues);
	validateScore(event, subjectPath, issues);
	if (isNonEmptyString(event.eventId) && state.scoredEventIds.includes(event.eventId))
		issues.push(
			issue(
				`${subjectPath}.eventId`,
				'duplicate-event-scoring',
				'The same arrival event cannot score twice ' + `(${subject}).`,
			),
		);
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
		scoredEventIds: scoredEventId ? [...state.scoredEventIds, scoredEventId] : state.scoredEventIds,
	};
}

export function advanceForwardPhoton(
	state: ForwardPathState,
	event: ForwardSurfaceEvent,
): ValidationResult<ForwardStep> {
	const stateIssues = validateForwardPathState(state);
	if (stateIssues.length) return { ok: false, issues: stateIssues };
	if (!state.alive) {
		return {
			ok: false,
			issues: [issue('$.state', 'step-after-end', 'A completed forward history cannot continue.')],
		};
	}
	if (
		event.kind === 'miss' ||
		event.kind === 'escape' ||
		event.kind === 'absorb' ||
		event.kind === 'truncate'
	) {
		const endReason: ForwardEndReason =
			event.kind === 'miss'
				? 'miss'
				: event.kind === 'escape'
					? 'escaped'
					: event.kind === 'absorb'
						? 'absorbed'
						: 'truncated';
		return { ok: true, value: { state: endedState(state, endReason), deposits: [] } };
	}
	if (event.kind === 'pure-specular' || event.kind === 'sheet-reflection') {
		return {
			ok: true,
			value: {
				state: {
					...state,
					...advancePrefixFlags(
						state,
						event.kind === 'pure-specular' ? 'specular' : 'sheet-reflection',
					),
					bounce: state.bounce + 1,
				},
				deposits: [],
			},
		};
	}
	if (event.kind === 'sheet-transmission') {
		return {
			ok: true,
			value: {
				state: {
					...state,
					...advancePrefixFlags(state, 'sheet-transmission'),
					bounce: state.bounce + 1,
				},
				deposits: [],
			},
		};
	}
	if (event.kind === 'diffuse') {
		return {
			ok: true,
			value: {
				state: {
					...endedState(state, 'ordinary-without-deposit'),
					...advancePrefixFlags(state, 'diffuse'),
				},
				deposits: [],
			},
		};
	}
	if (event.kind === 'mixed-arrival') {
		const issues: ValidationIssue[] = [];
		validateArrivalEventId(event, '$.event', issues);
		if (!['S', 'Q', 'U', 'diffuse'].includes(event.selected))
			issues.push(issue('$.event.selected', 'unknown-mixed-selection', 'Unknown mixed selection.'));
		if (!state.hasSpecular && event.selected === 'S') {
			if (issues.length) return { ok: false, issues };
			return {
				ok: true,
				value: {
					state: {
						...state,
						...advancePrefixFlags(state, 'specular'),
						bounce: state.bounce + 1,
					},
					deposits: [],
				},
			};
		}
		if (!state.hasSpecular) {
			if (issues.length) return { ok: false, issues };
			return {
				ok: true,
				value: { state: endedState(state, 'ordinary-without-deposit'), deposits: [] },
			};
		}
		if (state.hasDiffuse) {
			if (issues.length) return { ok: false, issues };
			if (event.selected === 'S')
				return {
					ok: true,
					value: {
						state: {
							...state,
							...advancePrefixFlags(state, 'specular'),
							bounce: state.bounce + 1,
						},
						deposits: [],
					},
				};
			return {
				ok: true,
				value: { state: endedState(state, 'ordinary-without-deposit'), deposits: [] },
			};
		}
		if (state.exchangeGap && event.selected !== 'S') {
			if (issues.length) return { ok: false, issues };
			return {
				ok: true,
				value: { state: endedState(state, 'ordinary-without-deposit'), deposits: [] },
			};
		}
		const deposit = scoreDeposit(state, event, 'mixed arrival', issues, '$.event');
		if (!deposit) return { ok: false, issues };
		// The incident measurement terminates the scored diffuse branch. Only a
		// selected S lobe continues independently as specular transport.
		if (event.selected === 'S') {
			// The scored diffuse observation terminates its own history; the surviving
			// specular transport continues under a new unique history identity so
			// the one-incident-per-history root contract agrees with this witness.
			const continuationHistoryId = `${state.historyId}#after:${deposit.eventId}`;
			return {
				ok: true,
				value: {
					state: {
						...state,
						...advancePrefixFlags(state, 'specular'),
						historyId: continuationHistoryId,
						bounce: state.bounce + 1,
						scoredEventIds: [...state.scoredEventIds, deposit.eventId],
					},
					deposits: [deposit],
				},
			};
		}
		return {
			ok: true,
			value: {
				state: endedState(state, 'scored-arrival', state.bounce + 1, deposit.eventId),
				deposits: [deposit],
			},
		};
	}
	if (event.kind === 'receiver-arrival') {
		const issues: ValidationIssue[] = [];
		validateArrivalEventId(event, '$.event', issues);
		if (!prefixAllowsIncidentDeposit(state)) {
			if (issues.length) return { ok: false, issues };
			return {
				ok: true,
				value: { state: endedState(state, 'ordinary-without-deposit'), deposits: [] },
			};
		}
		const deposit = scoreDeposit(state, event, 'receiver arrival', issues, '$.event');
		if (!deposit) return { ok: false, issues };
		return {
			ok: true,
			value: {
				state: endedState(state, 'scored-arrival', state.bounce + 1, deposit.eventId),
				deposits: [deposit],
			},
		};
	}
	return {
		ok: false,
		issues: [issue('$.event.kind', 'unknown-forward-event', 'Unknown forward surface event.')],
	};
}

export type SpecularContinuationProposal =
	| { readonly kind: 's-only-proposal'; readonly qS: number }
	| { readonly kind: 'full-mixture'; readonly q: number }
	| { readonly kind: 'label-after-direction'; readonly q: number; readonly pS: number };

export const MIXED_RESAMPLE_UNTIL_S_SUPPORTED = false as const;

/**
 * The continuation weight for a mixed receiver's S lobe. It is not used before
 * the first S to score a Q/U term; it only transports the surviving S photon.
 */
export function mixedSpecularContinuationFactor(
	fS: number,
	absCosOut: number,
	proposal: SpecularContinuationProposal,
): ValidationResult<number> {
	const issues: ValidationIssue[] = [];
	if (!isNonNegativeFinite(fS))
		issues.push(
			issue('$.fS', 'invalid-s-lobe-factor', 'S-lobe factor must be finite and nonnegative.'),
		);
	if (!isNonNegativeFinite(absCosOut))
		issues.push(
			issue('$.absCosOut', 'invalid-cosine', 'Absolute cosine must be finite and nonnegative.'),
		);
	if (proposal.kind === 's-only-proposal') {
		if (!isFiniteNumber(proposal.qS) || proposal.qS <= 0)
			issues.push(
				issue(
					'$.proposal.qS',
					'invalid-proposal-density',
					'S-only proposal density must be positive and finite.',
				),
			);
	} else if (proposal.kind === 'full-mixture') {
		if (!isFiniteNumber(proposal.q) || proposal.q <= 0)
			issues.push(
				issue(
					'$.proposal.q',
					'invalid-proposal-density',
					'Mixture proposal density must be positive and finite.',
				),
			);
	} else if (proposal.kind === 'label-after-direction') {
		if (!isFiniteNumber(proposal.q) || proposal.q <= 0)
			issues.push(
				issue(
					'$.proposal.q',
					'invalid-proposal-density',
					'Proposal density must be positive and finite.',
				),
			);
		if (!isFiniteNumber(proposal.pS) || proposal.pS <= 0 || proposal.pS > 1)
			issues.push(
				issue(
					'$.proposal.pS',
					'invalid-s-probability',
					'Conditional S label probability must be in (0, 1].',
				),
			);
	} else {
		issues.push(
			issue(
				'$.proposal.kind',
				'unsupported-proposal-strategy',
				'Only S-only, full-mixture or label-after-direction strategies are supported.',
			),
		);
	}
	if (issues.length) return { ok: false, issues };
	const numerator = fS * absCosOut;
	let denominator: number;
	if (proposal.kind === 's-only-proposal') denominator = proposal.qS;
	else if (proposal.kind === 'full-mixture') denominator = proposal.q;
	else denominator = proposal.q * proposal.pS;
	if (!isFiniteNumber(denominator) || denominator <= 0)
		return {
			ok: false,
			issues: [
				issue(
					'$.proposal',
					'invalid-proposal-density',
					'Continuation denominator must be positive and finite.',
				),
			],
		};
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
	eyeWalkScores,
	readEyeWalkState,
	reverseMixedReceiverEligibility,
	stepEyeWalk,
	validateEyeWalkState,
	walkEyeLetters,
	walkStoredPathWord,
	type EyeVertexLetter,
	type EyeWalkResult,
	type EyeWalkState,
	type EyeWalkStep,
} from './eye-walk';
