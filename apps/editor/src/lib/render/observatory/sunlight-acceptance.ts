/**
 * E3 acceptance policy: one chosen proposal becomes one sparse
 * `scene-geographic-sky-update` payload. No inverse constraint persists and no
 * other environment member is rewritten.
 *
 * Natural writes only the UTC second; Artistic writes only
 * `artistic.sunDirection`; clearing writes only that pin as null. The existing
 * geographic planner and its history own the reversible edit.
 *
 * A transient proposal is accepted only for the exact accepted source
 * revision, content identity, Sky values, compiled opening and V1 generation
 * under which it was certified. F.4 still performs its own revision check;
 * this preflight prevents a same-revision preview or optical scene change from
 * installing a stale proposal.
 */
import {
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_UTC_MIN,
	type SceneGeographicSky,
} from '@portfolio/project-model/units';
import type { AcceptedRevision } from '@portfolio/project-model/references';
import type { Vec3 } from '../atmosphere/types';
import type { Epoch } from '../optics/types';
import { geographicSkySourceKey } from '../geographic-environment';
import { civilDateAt, civilDateKey } from './search';
import { normalizeDirection, type SunlightCandidate } from './sunlight-candidate';
import { staleProposalReason } from './sunlight-binding';

export type SunlightLocks = {
	/** The search may not alter site, atmosphere, clouds, ground or Artistic pins. Default true. */
	readonly environment?: boolean;
	/** The accepted instant keeps the authored civil date. Default false. */
	readonly civilDate?: boolean;
};

export type SunlightAcceptanceContext = {
	readonly revision: AcceptedRevision;
	readonly sourceContentId: string;
	readonly apertureKey: string;
	readonly opticalEpoch: Epoch | null;
};

export type SunlightAcceptance =
	| {
			readonly kind: 'accepted';
			readonly patch: {
				readonly instant?: { readonly utcSeconds: number };
				readonly artistic?: { readonly sunDirection: Vec3 | null };
			};
			readonly fields: readonly string[];
	  }
	| { readonly kind: 'refused'; readonly reason: string };

export function sunlightAcceptance(
	sky: SceneGeographicSky,
	candidate: SunlightCandidate,
	options: {
		readonly locks?: SunlightLocks;
		readonly allowApproximate?: boolean;
		/**
		 * Read the accepted revision, content identity, aperture key and optical
		 * epoch now. A callback, not a frozen snapshot, so acceptance consumes the
		 * live authorities at the moment of the write.
		 */
		readonly current?: () => SunlightAcceptanceContext;
	} = {},
): SunlightAcceptance {
	const locks = options.locks ?? {};
	if (locks.environment === false) return { kind: 'refused', reason: 'environment-locked' };
	if (candidate.source === null) return { kind: 'refused', reason: 'candidate-unbound' };
	if (options.current === undefined)
		return { kind: 'refused', reason: 'current-dependencies-required' };
	const current = options.current();
	const stale = staleProposalReason(candidate.source, current, geographicSkySourceKey(sky));
	if (stale !== null) return { kind: 'refused', reason: stale };
	if (candidate.certificate.status !== 'visible' && candidate.certificate.status !== 'approximate')
		return { kind: 'refused', reason: 'candidate-not-visible' };
	if (!candidate.certificate.definitive && !options.allowApproximate)
		return { kind: 'refused', reason: 'candidate-not-certified' };
	if (candidate.kind === 'artistic') {
		const direction = normalizeDirection(candidate.certificate.direction);
		if (!direction) return { kind: 'refused', reason: 'artistic-direction-invalid' };
		return {
			kind: 'accepted',
			patch: { artistic: { sunDirection: direction } },
			fields: ['environment.artistic.sunDirection'],
		};
	}
	const utcSeconds = candidate.utcSeconds;
	if (
		!Number.isSafeInteger(utcSeconds) ||
		utcSeconds < SCENE_GEOGRAPHIC_UTC_MIN ||
		utcSeconds > SCENE_GEOGRAPHIC_UTC_MAX
	)
		return { kind: 'refused', reason: 'utc-second-out-of-range' };
	const civilDate = civilDateKey(civilDateAt(utcSeconds, sky.instant.offsetMinutes));
	if (
		locks.civilDate &&
		civilDate !== civilDateKey(civilDateAt(sky.instant.utcSeconds, sky.instant.offsetMinutes))
	)
		return { kind: 'refused', reason: 'civil-date-locked' };
	return {
		kind: 'accepted',
		patch: { instant: { utcSeconds } },
		fields: ['environment.sky.instant.utcSeconds'],
	};
}

/** Clear an explicit Artistic Sun direction; the base instant is untouched. */
export function clearArtisticSunlight(): SunlightAcceptance {
	return {
		kind: 'accepted',
		patch: { artistic: { sunDirection: null } },
		fields: ['environment.artistic.sunDirection'],
	};
}
