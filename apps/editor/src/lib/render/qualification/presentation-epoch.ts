/**
 * G4 Stage 6b WS0 · wrong-epoch presentation probe.
 *
 * One shared check for every presented optical product: a frame may show a
 * product only when the shown product's epoch equals the current accepted
 * epoch. G3's overlay uses it on every real draw (fail-closed hide);
 * qualification uses the same logic to prove no wrong-epoch frame reached
 * presentation and, with a mounted stale-draw fault injection, that the probe
 * really detects one.
 */
export type PresentationEpochObservation = {
	readonly surface: string;
	/** Whether the product was visible for this frame's draw. */
	readonly presented: boolean;
	/** Epoch of the product currently shown, or null when nothing is shown. */
	readonly shownEpoch: string | null;
	/** The accepted epoch now. */
	readonly currentEpoch: string | null;
	readonly at?: number;
};

export type PresentationEpochProbeStats = {
	readonly surface: string;
	readonly frames: number;
	readonly presentedFrames: number;
	readonly wrongEpochFrames: number;
	readonly lastPresentedAt: number | null;
	readonly lastWrongAt: number | null;
	readonly lastWrongShownEpoch: string | null;
	readonly lastWrongCurrentEpoch: string | null;
};

/** The wrong-epoch record that mounted fault injection temporarily changes. */
export type PresentationEpochWrongRecord = Pick<
	PresentationEpochProbeStats,
	'wrongEpochFrames' | 'lastWrongAt' | 'lastWrongShownEpoch' | 'lastWrongCurrentEpoch'
>;

export function createPresentationEpochProbe(surface: string) {
	let frames = 0;
	let presentedFrames = 0;
	let wrongEpochFrames = 0;
	let lastPresentedAt: number | null = null;
	let lastWrongAt: number | null = null;
	let lastWrongShownEpoch: string | null = null;
	let lastWrongCurrentEpoch: string | null = null;

	return {
		/** Records one frame. Returns true only when a stale product was presented. */
		observe(observation: PresentationEpochObservation): boolean {
			frames += 1;
			if (!observation.presented) return false;
			presentedFrames += 1;
			const at = observation.at ?? performance.now();
			lastPresentedAt = at;
			const wrong =
				observation.currentEpoch === null || observation.shownEpoch !== observation.currentEpoch;
			if (wrong) {
				wrongEpochFrames += 1;
				lastWrongAt = at;
				lastWrongShownEpoch = observation.shownEpoch;
				lastWrongCurrentEpoch = observation.currentEpoch;
			}
			return wrong;
		},
		stats(): PresentationEpochProbeStats {
			return {
				surface,
				frames,
				presentedFrames,
				wrongEpochFrames,
				lastPresentedAt,
				lastWrongAt,
				lastWrongShownEpoch,
				lastWrongCurrentEpoch,
			};
		},
		/** Captures the wrong-epoch record before a mounted fault-injection check. */
		wrongRecord(): PresentationEpochWrongRecord {
			return {
				wrongEpochFrames,
				lastWrongAt,
				lastWrongShownEpoch,
				lastWrongCurrentEpoch,
			};
		},
		/** Restores the pre-injection wrong-epoch record after the check is recorded. */
		restoreWrongRecord(record: PresentationEpochWrongRecord): void {
			wrongEpochFrames = record.wrongEpochFrames;
			lastWrongAt = record.lastWrongAt;
			lastWrongShownEpoch = record.lastWrongShownEpoch;
			lastWrongCurrentEpoch = record.lastWrongCurrentEpoch;
		},
	};
}

export type PresentationEpochProbe = ReturnType<typeof createPresentationEpochProbe>;
