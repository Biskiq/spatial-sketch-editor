/**
 * E3 branch certification: turn geometric branches into sparse candidate runs.
 * A rejected witness is retained for each branch so an occluded or atmospheric
 * result never collapses into "unreachable".
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import { candidateOf, compareCandidates, type SunlightCandidate } from './sunlight-candidate';
import type { SunlightProvenance } from './sunlight-binding';
import type { SunSeason, SunlightSearch } from './search';
import type { SunlightCertificate } from './certify';

export type SunlightBranch = {
	readonly startUtc: number;
	readonly endUtc: number;
	readonly bestUtc: number;
	readonly bestErrorDegrees: number;
	readonly season: SunSeason;
	readonly branchKey: string;
	readonly rank: number;
	readonly visibleFromUtc: number | null;
	readonly visibleToUtc: number | null;
	readonly testedSeconds: number;
};

export function certifyBranches(
	search: SunlightSearch,
	sky: SceneGeographicSky,
	baseUtc: number,
	source: SunlightProvenance | null,
	certify: (utc: number) => SunlightCertificate | null,
	complete: () => boolean,
): {
	candidates: SunlightCandidate[];
	rejected: SunlightCandidate[];
	unresolved: SunlightCandidate[];
	branches: SunlightBranch[];
} {
	const candidates: SunlightCandidate[] = [];
	const rejected: SunlightCandidate[] = [];
	// An unresolved visibility decision is neither a proposal nor a negative.
	// It is kept apart so a better-ranked decided negative cannot hide it.
	const unresolved: SunlightCandidate[] = [];
	const branches: SunlightBranch[] = [];
	for (const branch of search.branches) {
		let tested = 0;
		let visibleFrom: number | null = null;
		let visibleTo: number | null = null;
		let runFrom: number | null = null;
		let runTo: number | null = null;
		let runBest: SunlightCandidate | null = null;
		let rejectedBest: SunlightCandidate | null = null;
		let unresolvedBest: SunlightCandidate | null = null;
		const identity = { branchKey: branch.branchKey, branchRank: branch.rank, source };
		const flushRun = () => {
			if (runFrom === null || runTo === null || runBest === null) return;
			if (visibleFrom === null) visibleFrom = runFrom;
			visibleTo = runTo;
			candidates.push({ ...runBest, visibleFromUtc: runFrom, visibleToUtc: runTo });
			runFrom = null;
			runTo = null;
			runBest = null;
		};
		for (let seconds = branch.startUtc; seconds <= branch.endUtc; seconds++) {
			const certificate = certify(seconds);
			if (!certificate) break;
			tested++;
			if (certificate.status === 'visible' || certificate.status === 'approximate') {
				if (runFrom === null) runFrom = seconds;
				runTo = seconds;
				const candidate = candidateOf(
					certificate,
					'natural',
					sky,
					baseUtc,
					seconds,
					seconds,
					branch.season,
					identity,
				);
				// The complete deterministic candidate rank, not angular error
				// alone, chooses the representative of this visible run.
				if (!runBest || compareCandidates(candidate, runBest) < 0) runBest = candidate;
			} else {
				flushRun();
				const candidate = candidateOf(
					certificate,
					'natural',
					sky,
					baseUtc,
					certificate.utcSeconds,
					certificate.utcSeconds,
					branch.season,
					identity,
				);
				if (!rejectedBest || compareCandidates(candidate, rejectedBest) < 0)
					rejectedBest = candidate;
				if (
					certificate.status === 'indeterminate' &&
					(!unresolvedBest || compareCandidates(candidate, unresolvedBest) < 0)
				)
					unresolvedBest = candidate;
			}
		}
		flushRun();
		if (rejectedBest) rejected.push(rejectedBest);
		if (unresolvedBest) unresolved.push(unresolvedBest);
		branches.push({
			startUtc: branch.startUtc,
			endUtc: branch.endUtc,
			bestUtc: branch.bestUtc,
			bestErrorDegrees: branch.bestErrorDegrees,
			season: branch.season,
			branchKey: branch.branchKey,
			rank: branch.rank,
			visibleFromUtc: visibleFrom,
			visibleToUtc: visibleTo,
			testedSeconds: tested,
		});
		if (!complete()) break;
	}
	return { candidates, rejected, unresolved, branches };
}
