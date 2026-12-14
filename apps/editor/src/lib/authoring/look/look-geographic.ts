/**
 * The geographic Sky's environment writes.
 *
 * Kept outside `createLookAuthoring`'s body: the route owns the write gate and
 * the one gesture, while these three intents are a thin, separately budgeted
 * surface. The held baseline is presentation intent, so clearing it keeps
 * Previous; replacing or editing the source clears it like any Sky edit.
 */
import {
	SCENE_EXPOSURE_HOLD_SET_KIND,
	SCENE_GEOGRAPHIC_SKY_SET_KIND,
	SCENE_GEOGRAPHIC_SKY_UPDATE_KIND,
} from '@portfolio/project-model/units/planning';
import type {
	SceneExposureHoldSetPayload,
	SceneGeographicSkySetPayload,
	SceneGeographicSkyUpdatePayload,
} from '@portfolio/project-model/units/planning';
import type { AcceptedRevision } from '@portfolio/project-model/references';
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import {
	clearArtisticSunlight,
	sunlightAcceptance,
	type SunlightAcceptanceContext,
	type SunlightCandidate,
	type SunlightLocks,
} from '$lib/render/observatory/inverse-sunlight';
import type { createSkyGesture } from './sky-gesture.svelte';

type Write = (
	kind: string,
	payload: AuthoringIntent['payload'],
	expectedRevision?: AcceptedRevision,
	previousBehaviour?: 'keep' | 'clear' | 'capture',
) => Promise<boolean>;

export function createGeographicAuthoring(input: {
	readonly write: Write;
	readonly gesture: ReturnType<typeof createSkyGesture>;
	readonly revision: () => AcceptedRevision | undefined;
	readonly sky: () => SceneSkySource | null;
}) {
	const { write, gesture, revision, sky } = input;
	const acceptProposal = async (
		proposal: SunlightCandidate,
		options: {
			readonly locks?: SunlightLocks;
			readonly allowApproximate?: boolean;
			/** Read live accepted and optical dependencies at write time. */
			readonly current?: () => SunlightAcceptanceContext;
		} = {},
	): Promise<boolean> => {
		const current = sky();
		if (!isGeographicSky(current)) return false;
		const accepted = sunlightAcceptance(current, proposal, options);
		if (accepted.kind !== 'accepted') return false;
		// F.4 checks this same expected revision. Using the candidate's stamp, not
		// the live revision, makes a proposal computed before a source change
		// fail at the acceptance authority rather than being re-based silently.
		const expected = proposal.source?.revision;
		if (!expected) return false;
		gesture.cancel();
		return write(SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, accepted.patch, expected, 'clear');
	};
	return {
		/** Replace the Sky with one geographic place and instant. */
		setGeographic(payload: SceneGeographicSkySetPayload): Promise<boolean> {
			gesture.cancel();
			return write(SCENE_GEOGRAPHIC_SKY_SET_KIND, payload, revision(), 'clear');
		},
		/** One sparse geographic edit: site, instant, atmosphere, ground or Artistic pins. */
		updateGeographic(
			patch: SceneGeographicSkyUpdatePayload,
			expectedRevision?: AcceptedRevision,
		): Promise<boolean> {
			return write(SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, patch, expectedRevision, 'clear');
		},
		/** Persist or clear the frozen view baseline; compensation stays in reproduction. */
		setExposureHold(payload: SceneExposureHoldSetPayload): Promise<boolean> {
			return write(SCENE_EXPOSURE_HOLD_SET_KIND, payload, revision(), 'keep');
		},
		/**
		 * One chosen E3 proposal through the existing geographic planner. Natural
		 * writes only the UTC second; Artistic writes only `artistic.sunDirection`.
		 * An unreachable, occluded or indeterminate proposal writes nothing.
		 */
		acceptSunlight(
			proposal: SunlightCandidate,
			options?: {
				readonly locks?: SunlightLocks;
				readonly allowApproximate?: boolean;
				/** Read live accepted and optical dependencies at write time. */
				readonly current?: () => SunlightAcceptanceContext;
			},
		): Promise<boolean> {
			return acceptProposal(proposal, options);
		},
		/** Clear the explicit Artistic Sun direction; the accepted instant stays. */
		clearArtisticSunDirection(): Promise<boolean> {
			const current = sky();
			if (!isGeographicSky(current)) return Promise.resolve(false);
			const cleared = clearArtisticSunlight();
			if (cleared.kind !== 'accepted') return Promise.resolve(false);
			gesture.cancel();
			return write(SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, cleared.patch, revision(), 'clear');
		},
		/** True only when the accepted World is still geographic. */
		isGeographic(): boolean {
			return isGeographicSky(sky());
		},
	};
}
