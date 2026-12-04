import {
	levelRemovalNoticeNow,
	type StageHeightCause,
	type StageHeightSheet,
	type StageHorizonLevel,
	type StageHorizonTick,
} from '../stage-height-sheet';

export type StageHeightStatePorts = {
	readonly sheet: StageHeightSheet;
	readonly lensWorld: () => boolean;
	readonly reducedMotion: () => boolean;
};

/** A finite fallback range while the source's own extent is not yet read. */
const UNSET_MIN_METERS = -5;
const UNSET_MAX_METERS = 6;

export function createStageHeightState(ports: StageHeightStatePorts) {
	let heightMeters = $state(ports.sheet.height());
	let heightLevelId = $state(ports.sheet.levelId());
	let heightLevels = $state<readonly StageHorizonLevel[]>(ports.sheet.levels());
	let heightWorldMeters = $state(ports.sheet.worldHeightMeters());
	let heightMinMeters = $state(UNSET_MIN_METERS);
	let heightMaxMeters = $state(UNSET_MAX_METERS);
	let heightTicks = $state<readonly StageHorizonTick[]>([]);
	let heightPins = $state<readonly number[]>(ports.sheet.pins());
	let heightSheetSide = $state<'left' | 'right'>('right');
	let heightPlaneVisible = $state(false);
	let heightPlaneTimer: ReturnType<typeof setTimeout> | null = null;
	/** The removed Level's name: the past fact, not the live elevation it showed. */
	let removedLevelName = $state<string | null>(null);
	let levelNoticeTimer: ReturnType<typeof setTimeout> | null = null;
	/**
	 * The Level notice, derived from the accepted catalog and the live horizon so a
	 * datum edit after the removal states the committed elevation, not the one
	 * captured before it (ML9).
	 */
	const levelNotice = $derived(
		removedLevelName === null
			? null
			: levelRemovalNoticeNow({
					removedLevelName,
					levels: heightLevels,
					levelId: heightLevelId,
					heightMeters,
				}),
	);

	function readRange(): void {
		const range = ports.sheet.range();
		heightMinMeters = Number.isFinite(range.minMeters) ? range.minMeters : UNSET_MIN_METERS;
		heightMaxMeters = Number.isFinite(range.maxMeters) ? range.maxMeters : UNSET_MAX_METERS;
	}

	$effect(() => {
		heightMeters = ports.sheet.height();
		heightLevelId = ports.sheet.levelId();
		heightWorldMeters = ports.sheet.worldHeightMeters();
		heightPins = ports.sheet.pins();
		readRange();
		const unsubscribeHorizon = ports.sheet.subscribeHorizon('route-height-horizon', (horizon) => {
			heightMeters = horizon.heightMeters;
			heightLevelId = horizon.levelId;
			heightWorldMeters = horizon.worldHeightMeters;
			// A catalog install can rehome the working Level before a tick read.
			heightLevels = ports.sheet.levels();
			readRange();
		});
		const unsubscribePins = ports.sheet.subscribePins('route-height-sheet-pins', (pins) => {
			heightPins = pins;
		});
		const unsubscribeLevelRemoval = ports.sheet.subscribeLevelRemoval(
			'route-height-level-removal',
			(change) => {
				if (levelNoticeTimer !== null) clearTimeout(levelNoticeTimer);
				removedLevelName = change.removedLevelName;
				levelNoticeTimer = setTimeout(() => {
					removedLevelName = null;
					levelNoticeTimer = null;
				}, 8000);
			},
		);
		return () => {
			unsubscribeHorizon();
			unsubscribePins();
			unsubscribeLevelRemoval();
		};
	});

	$effect(() => () => {
		if (heightPlaneTimer !== null) clearTimeout(heightPlaneTimer);
		if (levelNoticeTimer !== null) clearTimeout(levelNoticeTimer);
	});

	$effect(() => {
		// A lens switch can happen after the Sheet already went inactive (for
		// example focus moved to the lens button first), so cancel any live tail
		// on the lens change itself rather than relying on the unmount callback.
		if (ports.lensWorld()) return;
		cancelPlane();
	});

	function cancelPlane(): void {
		if (heightPlaneTimer !== null) {
			clearTimeout(heightPlaneTimer);
			heightPlaneTimer = null;
		}
		heightPlaneVisible = false;
	}

	function setTicks(next: readonly StageHorizonTick[]): void {
		heightTicks = next;
		// The facade installs the Level catalog and range while it merges the
		// ticks, so the mirror reads them after the merge, not before.
		heightLevelId = ports.sheet.levelId();
		heightWorldMeters = ports.sheet.worldHeightMeters();
		heightLevels = ports.sheet.levels();
		readRange();
	}

	function setSide(value: 'left' | 'right'): void {
		heightSheetSide = value;
	}

	/** A scrub on the current Level. */
	function setHeight(heightMetersValue: number, cause: StageHeightCause): void {
		ports.sheet.set(heightMetersValue, cause);
	}

	/** A detent release or navigation: ownership and height in one step. */
	function setHorizon(
		next: { readonly levelId: string; readonly heightMeters: number },
		cause: StageHeightCause,
	): void {
		ports.sheet.setHorizon(next, cause);
	}

	/** Session-only pin creation; pin removal is intentionally unexposed. */
	function addPin(): void {
		ports.sheet.addPin(heightMeters);
		heightPins = ports.sheet.pins();
	}

	function setPlaneActive(active: boolean): void {
		if (heightPlaneTimer !== null) {
			clearTimeout(heightPlaneTimer);
			heightPlaneTimer = null;
		}
		// The Sheet is World-lens chrome. Its teardown on a lens switch is not a
		// pointer release: do not leave a tail running behind the Experience lens.
		if (!ports.lensWorld()) {
			heightPlaneVisible = false;
			return;
		}
		if (active) {
			heightPlaneVisible = true;
			return;
		}
		if (ports.reducedMotion()) {
			heightPlaneVisible = false;
			return;
		}
		heightPlaneTimer = setTimeout(() => {
			heightPlaneVisible = false;
			heightPlaneTimer = null;
		}, 1000);
	}

	return {
		get meters() {
			return heightMeters;
		},
		get levelId() {
			return heightLevelId;
		},
		get levels() {
			return heightLevels;
		},
		get worldMeters() {
			return heightWorldMeters;
		},
		get minMeters() {
			return heightMinMeters;
		},
		get maxMeters() {
			return heightMaxMeters;
		},
		get ticks() {
			return heightTicks;
		},
		get pins() {
			return heightPins;
		},
		get side() {
			return heightSheetSide;
		},
		get planeVisible() {
			return heightPlaneVisible;
		},
		get levelNotice() {
			return levelNotice;
		},
		setTicks,
		setSide,
		setHeight,
		setHorizon,
		addPin,
		setPlaneActive,
		cancelPlane,
	};
}

export type StageHeightState = ReturnType<typeof createStageHeightState>;
