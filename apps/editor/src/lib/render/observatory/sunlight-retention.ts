/**
 * E3 branch retention during a gesture.
 *
 * A live edit can produce a better branch while the creator is still adjusting
 * the aperture or receiver. The current branch is retained until it leaves
 * tolerance; only then does the ranking choose another branch. This is a pure
 * decision over two already-certified results and writes nothing.
 */
import type { InverseSunlightResult } from './inverse-sunlight';
import type { SunlightCandidate } from './sunlight-candidate';

export type SunlightRetention = {
	readonly candidate: SunlightCandidate | null;
	readonly retained: boolean;
	readonly switched: boolean;
	readonly reason: 'branch-retained' | 'branch-switch' | 'no-candidate';
};

export function retainSunlightCandidate(
	previous: SunlightCandidate | null,
	next: InverseSunlightResult,
): SunlightRetention {
	if (next.candidates.length === 0)
		return { candidate: null, retained: false, switched: false, reason: 'no-candidate' };
	if (previous !== null) {
		const same = next.candidates.find(
			(candidate) =>
				candidate.kind === previous.kind &&
				(candidate.branchKey === previous.branchKey ||
					(candidate.visibleFromUtc <= previous.visibleToUtc &&
						candidate.visibleToUtc >= previous.visibleFromUtc)),
		);
		if (same)
			return { candidate: same, retained: true, switched: false, reason: 'branch-retained' };
	}
	return {
		candidate: next.candidates[0]!,
		retained: false,
		switched: previous !== null,
		reason: 'branch-switch',
	};
}
