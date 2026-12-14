/**
 * E3 proposal identity: one certified second or explicit Artistic direction,
 * with its local presentation and deterministic rank. Pure and write-free.
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { SunlightCertificate } from './certify';
import type { SunlightProvenance } from './sunlight-binding';
import { civilDateAt, civilDateKey, type SunSeason } from './search';

export type SunlightCandidate = {
	readonly kind: 'natural' | 'artistic';
	readonly utcSeconds: number;
	readonly utcIso: string;
	readonly civilDate: string;
	/** Local clock time from the accepted fixed offset, `HH:MM:SS`. */
	readonly localTime: string;
	readonly localMinutes: number;
	readonly season: SunSeason;
	/** Definitive only with a V1-qualified, non-indeterminate certificate. */
	readonly confidence: 'definitive' | 'approximate' | 'indeterminate';
	readonly certificate: SunlightCertificate;
	readonly rank: {
		readonly angularErrorDegrees: number;
		readonly missMeters: number;
		readonly distanceSeconds: number;
	};
	/** Signed change from the accepted instant; negative is earlier. */
	readonly signedSeconds: number;
	/** Contiguous seconds where the certificate is accept-eligible. */
	readonly visibleFromUtc: number;
	readonly visibleToUtc: number;
	/** Stable branch identity; `pinned` for an Artistic prediction. */
	readonly branchKey: string;
	readonly branchRank: number;
	/** Null when the caller supplied no accepted source binding. */
	readonly source: SunlightProvenance | null;
};

function localTimeOf(utcSeconds: number, offsetMinutes: number): { text: string; minutes: number } {
	const seconds = (((utcSeconds + offsetMinutes * 60) % 86_400) + 86_400) % 86_400;
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const rest = seconds % 60;
	return {
		text: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`,
		minutes: seconds / 60,
	};
}

export type CandidateIdentity = {
	readonly branchKey: string;
	readonly branchRank: number;
	readonly source: SunlightProvenance | null;
};

const PINNED: CandidateIdentity = { branchKey: 'pinned', branchRank: 0, source: null };

export function candidateOf(
	certificate: SunlightCertificate,
	kind: 'natural' | 'artistic',
	sky: SceneGeographicSky,
	baseUtc: number,
	visibleFromUtc: number,
	visibleToUtc: number,
	season: SunSeason,
	identity: CandidateIdentity = PINNED,
): SunlightCandidate {
	const local = localTimeOf(certificate.utcSeconds, sky.instant.offsetMinutes);
	return {
		kind,
		utcSeconds: certificate.utcSeconds,
		utcIso: new Date(certificate.utcSeconds * 1000).toISOString(),
		civilDate: civilDateKey(civilDateAt(certificate.utcSeconds, sky.instant.offsetMinutes)),
		localTime: local.text,
		localMinutes: local.minutes,
		season,
		confidence: certificate.definitive
			? 'definitive'
			: certificate.status === 'indeterminate'
				? 'indeterminate'
				: 'approximate',
		certificate,
		rank: {
			angularErrorDegrees: certificate.angularErrorDegrees,
			missMeters: certificate.metric.missMeters,
			distanceSeconds: Math.abs(certificate.utcSeconds - baseUtc),
		},
		signedSeconds: certificate.utcSeconds - baseUtc,
		visibleFromUtc,
		visibleToUtc,
		branchKey: identity.branchKey,
		branchRank: identity.branchRank,
		source: identity.source,
	};
}

export function compareCandidates(a: SunlightCandidate, b: SunlightCandidate): number {
	return (
		a.rank.angularErrorDegrees - b.rank.angularErrorDegrees ||
		a.rank.missMeters - b.rank.missMeters ||
		a.rank.distanceSeconds - b.rank.distanceSeconds ||
		a.utcSeconds - b.utcSeconds
	);
}

export function normalizeDirection(value: Vec3): Vec3 | null {
	const l = Math.hypot(value[0], value[1], value[2]);
	if (!(l > 0) || !Number.isFinite(l)) return null;
	return [value[0] / l, value[1] / l, value[2] / l];
}
