/**
 * E3 branch certification: turn geometric branches into sparse candidate runs.
 * A rejected witness is retained for each branch so an occluded or atmospheric
 * result never collapses into "unreachable".
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import { candidateOf, type SunlightCandidate } from './sunlight-candidate';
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
	branches: SunlightBranch[];
} {
	const candidates: SunlightCandidate[] = [];
	const rejected: SunlightCandidate[] = [];
	const branches: SunlightBranch[] = [];
	for (const branch of search.branches) {
		let tested = 0;
		let visibleFrom: number | null = null;
		let visibleTo: number | null = null;
		let runFrom: number | null = null;
		let runTo: number | null = null;
		let runBest: SunlightCertificate | null = null;
		let rejectedBest: SunlightCertificate | null = null;
		const flushRun = () => {
			if (runFrom === null || runTo === null || runBest === null) return;
			if (visibleFrom === null) visibleFrom = runFrom;
			visibleTo = runTo;
			candidates.push(
				candidateOf(runBest, 'natural', sky, baseUtc, runFrom, runTo, branch.season, {
					branchKey: branch.branchKey,
					branchRank: branch.rank,
					source,
				}),
			);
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
				if (!runBest || certificate.angularErrorDegrees < runBest.angularErrorDegrees)
					runBest = certificate;
			} else {
				flushRun();
				if (!rejectedBest || certificate.angularErrorDegrees < rejectedBest.angularErrorDegrees)
					rejectedBest = certificate;
			}
		}
		flushRun();
		if (rejectedBest)
			rejected.push(
				candidateOf(
					rejectedBest,
					'natural',
					sky,
					baseUtc,
					rejectedBest.utcSeconds,
					rejectedBest.utcSeconds,
					branch.season,
					{ branchKey: branch.branchKey, branchRank: branch.rank, source },
				),
			);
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
	return { candidates, rejected, branches };
}
