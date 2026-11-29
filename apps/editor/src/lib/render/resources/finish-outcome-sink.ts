/**
 * Optional session-only outcome sink for Stage Finish view acquisitions.
 *
 * Runtime-safe type and classifier: visitor paths omit the sink and report
 * nothing. Pending, cancelled, generation-mismatch and texture-budget states
 * never classify as `failed`.
 */
import type { FinishViewIssue } from './finish-views';

export type FinishTargetOutcomeState = 'pending' | 'ready' | 'budget' | 'failed';

export type FinishTargetOutcome = {
	readonly targetKey: string;
	readonly finishKey: string;
	readonly state: FinishTargetOutcomeState;
	readonly issues: readonly FinishViewIssue[];
	/** Pins this acquisition actually sampled (empty for an untextured look). */
	readonly sampledPins?: readonly string[];
	/**
	 * The draw generation that produced this outcome. A newer outcome for the
	 * same target supersedes an older one even if it arrives late. Every producer
	 * allocates one at acquisition start and reuses it for that request's pending
	 * and terminal outcome, so a late completion can never outrank a newer
	 * representation, reacquisition or Canvas generation.
	 */
	readonly requestGeneration: number;
};

export type FinishOutcomeSink = (outcome: FinishTargetOutcome) => void;

/**
 * One monotone request identity for every Stage Finish acquisition. A single
 * page-wide sequence, rather than one counter per representation or factory,
 * keeps a replaced representation and a recovered Canvas ordered against the
 * work they superseded.
 */
let requestSequence = 0;

export function beginFinishOutcomeRequest(): number {
	requestSequence += 1;
	return requestSequence;
}

export function resetFinishOutcomeRequestsForTests(): void {
	requestSequence = 0;
}

export function classifyFinishViewIssues(
	issues: readonly FinishViewIssue[],
	complete: boolean,
): FinishTargetOutcomeState {
	if (complete && issues.length === 0) return 'ready';
	// Only a typed load failure (it carries its phase) is a failure. An untyped
	// error is a closed scope, a superseded load or a released source: the
	// acquisition was cancelled and the Stage acquires again.
	if (issues.some((issue) => issue.code === 'image-load-failed' && issue.phase !== undefined))
		return 'failed';
	if (issues.some((issue) => issue.code === 'texture-budget')) return 'budget';
	return 'pending';
}
