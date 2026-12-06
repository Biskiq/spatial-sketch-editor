import type { SceneCandidate, SceneSessionOutcome } from './placement';

export interface OutcomeMessageHost {
	setCandidate(candidate: SceneCandidate | null): void;
	setProposalRefused(refused: boolean): void;
	setMessage(message: string): void;
	notify(): void;
}

/** Write one session outcome into the panel's candidate and message state. */
export function applySceneOutcome(host: OutcomeMessageHost, outcome: SceneSessionOutcome): void {
	switch (outcome.kind) {
		case 'candidate':
			host.setCandidate(outcome.candidate);
			host.setProposalRefused(false);
			if (outcome.candidate.kind === 'resize') {
				// Scale is the proposal; the shown Y is the planner's contact result, so
				// the creator sees exactly the re-seat commit will install.
				host.setMessage(
					`Candidate scale ${outcome.candidate.scale} · Y ${outcome.candidate.position[1].toFixed(3)} m.`,
				);
				host.notify();
			}
			break;
		case 'committed':
			host.setCandidate(null);
			host.setProposalRefused(false);
			host.setMessage('Committed.');
			host.notify();
			break;
		case 'refused':
			// A refused proposal is not a candidate: Commit must not carry a pose the
			// planner rejected. The form stays open because a refused *entry* keeps
			// the lease and the creator can correct the value; a refusal that did end
			// the lease closes it on the next frame, keeping this reason.
			host.setCandidate(null);
			host.setProposalRefused(true);
			host.setMessage(`${outcome.code}: ${outcome.message}`);
			host.notify();
			break;
		case 'failed':
			// The transport failed, not the proposal's domain validity; the session
			// withdraws the lease, so Commit must not stay armed. The form closes on
			// the next frame and keeps this reason.
			host.setCandidate(null);
			host.setProposalRefused(true);
			host.setMessage(`Acceptance failed: ${outcome.message}`);
			host.notify();
			break;
		case 'invalid':
			host.setCandidate(null);
			host.setMessage(`Not accepted: ${outcome.message}`);
			break;
		case 'idle':
			break;
	}
}
