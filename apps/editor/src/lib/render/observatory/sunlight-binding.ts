/**
 * E3 proposal provenance.
 *
 * A transient proposal is valid only for the accepted source and optical
 * dependencies that produced it. The stamp is data, not a second environment
 * authority: F.4 still owns the one revision check and install.
 */
import type { AcceptedRevision } from '@portfolio/project-model/references';
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import type { Epoch } from '../optics/types';
import type { OpticalScene } from '../optics/scene';
import { apertureKey, type ApertureReference } from './aperture';
import { geographicSkySourceKey } from '../geographic-environment';

export type SunlightBinding = {
	/** The accepted revision read when the proposal was computed. */
	readonly revision: AcceptedRevision;
	/** The accepted canonical content identity read at the same moment. */
	readonly sourceContentId: string;
};

export type SunlightProvenance = {
	readonly revision: AcceptedRevision;
	readonly sourceContentId: string;
	/** Semantic key of the Sky values that entered certification. */
	readonly skyKey: string;
	/** Compiled opening identity and accepted selected point. */
	readonly apertureKey: string;
	/** V1 source/accepted generation, null when no optical scene was supplied. */
	readonly opticalEpoch: Epoch | null;
};

export type SunlightCurrentDependencies = {
	readonly revision: AcceptedRevision;
	readonly sourceContentId: string;
	/** Compiled opening identity and selected point at acceptance time. */
	readonly apertureKey: string;
	/** V1 source/accepted generation at acceptance time. */
	readonly opticalEpoch: Epoch | null;
};

export function sunlightProvenance(
	sky: SceneGeographicSky,
	aperture: ApertureReference,
	scene: OpticalScene | undefined,
	binding: SunlightBinding | undefined,
): SunlightProvenance | null {
	if (!binding) return null;
	return {
		revision: binding.revision,
		sourceContentId: binding.sourceContentId,
		skyKey: geographicSkySourceKey(sky),
		apertureKey: apertureKey(aperture),
		opticalEpoch: scene?.epoch() ?? null,
	};
}

export function pinnedCandidateIdentity(source: SunlightProvenance | null) {
	return { branchKey: 'pinned', branchRank: 0, source } as const;
}

export const sameOpticalEpoch = (a: Epoch | null, b: Epoch | null): boolean =>
	a === b ||
	(a !== null &&
		b !== null &&
		a.project === b.project &&
		a.source === b.source &&
		a.assets === b.assets &&
		a.acceptance === b.acceptance);

export const sameAcceptedRevision = (a: AcceptedRevision, b: AcceptedRevision): boolean =>
	a.projectId === b.projectId && a.revisionId === b.revisionId;

/**
 * Why a proposal may no longer be accepted, or null when every recorded
 * dependency still matches. `skyKey` is computed from the live Sky, so a
 * weather, site, atmosphere, ground or Artistic change is stale even before a
 * revision check.
 */
export function staleProposalReason(
	provenance: SunlightProvenance,
	current: SunlightCurrentDependencies,
	skyKey: string,
): string | null {
	if (!sameAcceptedRevision(provenance.revision, current.revision)) return 'stale-source-revision';
	if (provenance.sourceContentId !== current.sourceContentId) return 'stale-source-content';
	if (provenance.skyKey !== skyKey) return 'stale-sky';
	if (provenance.apertureKey !== current.apertureKey) return 'stale-aperture';
	if (!sameOpticalEpoch(provenance.opticalEpoch, current.opticalEpoch))
		return 'stale-optical-scene';
	return null;
}
