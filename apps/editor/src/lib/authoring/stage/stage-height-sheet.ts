/**
 * The Height Sheet's one height fact: the **working horizon**.
 *
 * The Sheet is host-owned session view state, never source: a Level-qualified
 * height, its pins and the subscribers a consumer registers. It imports no
 * consumer and no domain: Layout, Scene and a future Slice each publish a tick
 * or subscribe to the fact through their own role, and the host only merges and
 * announces it.
 *
 * The horizon is `{ levelId, height }`: the height is metres above the working
 * Level's floor datum, and the Level is the ownership that makes the same
 * number mean a different world elevation. World elevation is always derived
 * (`level.elevationMeters + height`), never stored a second time, so a Level
 * catalog change cannot leave the two disagreeing.
 *
 * The height resets on a project replacement, is never serialized, creates no
 * F4 entry and can never make the project dirty. A Level change is ownership,
 * not source: it too is session state.
 */

import {
	type StageHorizonLevel,
	finite,
	formatHorizonMeters,
	levelById,
	sameHeight,
} from './stage-horizon-ticks';

/** What moved the horizon, for the control's own presentation. */
export type StageHeightCause = 'drag' | 'key' | 'tick';

export type StageHorizon = {
	/** The Level the horizon works on. */
	levelId(): string;
	/** Metres above that Level's floor datum. */
	height(): number;
	/** World elevation of the horizon, derived from the Level datum. */
	worldHeightMeters(): number;
	/** Set the height on the current Level; non-finite is ignored and the range clamps. */
	set(heightMeters: number, cause: StageHeightCause): void;
	/**
	 * Move both ownership and height in one step. An unknown Level is refused,
	 * because a horizon on a Level the source does not have has no meaning.
	 */
	setHorizon(
		next: { readonly levelId: string; readonly heightMeters: number },
		cause: StageHeightCause,
	): void;
	/** Session pins, ascending, in the current Level's frame. Never persisted. */
	pins(): readonly number[];
	addPin(heightMeters: number): void;
	removePin(heightMeters: number): void;
	/** The working Level's catalog, as the host last read it. */
	levels(): readonly StageHorizonLevel[];
	/**
	 * Install the latest Level catalog and keep the horizon's **world** height
	 * where possible. A removed working Level rehomes to the highest remaining
	 * Level at or below it, else the lowest; the returned change is what a notice
	 * announces. The first install after `reset` opens the new project instead:
	 * the Level nearest elevation 0, at floor height.
	 */
	setLevels(levels: readonly StageHorizonLevel[]): StageHorizonLevelChange | null;
	/** Inclusive bounds in the current Level's frame. */
	range(): { readonly minMeters: number; readonly maxMeters: number };
	setRange(minMeters: number, maxMeters: number): void;
	/** Back-compat view of the upper bound. */
	maxHeightMeters(): number;
	/** Register one consumer by its own role. */
	subscribe(role: string, onHeight: (heightMeters: number) => void): () => void;
	/** Ownership changes notify even when the new height equals the old one. */
	subscribeHorizon(
		role: string,
		onHorizon: (horizon: {
			readonly levelId: string;
			readonly heightMeters: number;
			readonly worldHeightMeters: number;
		}) => void,
	): () => void;
	subscribePins(role: string, onPins: (pins: readonly number[]) => void): () => void;
	subscribeReset(role: string, onReset: () => void): () => void;
	/** A removed working Level, so the host can state who took over. */
	subscribeLevelRemoval(
		role: string,
		onRemoval: (change: StageHorizonLevelChange) => void,
	): () => void;
	/** A project replacement's reset: default height, no pins, same subscription. */
	reset(): void;
};

/** The fact's historical name, kept as the one import every consumer already uses. */
export type StageHeightSheet = StageHorizon;

/** What a Level catalog change did to the working horizon, for the host's notice. */
export type StageHorizonLevelChange = {
	readonly removedLevelId: string;
	readonly removedLevelName: string;
	readonly levelId: string;
	readonly levelName: string;
	readonly heightMeters: number;
};

type HeightListener = {
	readonly role: string;
	readonly onHeight: (heightMeters: number) => void;
};

type HorizonListener = {
	readonly role: string;
	readonly onHorizon: (horizon: {
		readonly levelId: string;
		readonly heightMeters: number;
		readonly worldHeightMeters: number;
	}) => void;
};

type PinListener = {
	readonly role: string;
	readonly onPins: (pins: readonly number[]) => void;
};

type ResetListener = {
	readonly role: string;
	readonly onReset: () => void;
};

type LevelRemovalListener = {
	readonly role: string;
	readonly onRemoval: (change: StageHorizonLevelChange) => void;
};

/**
 * One horizon fact per session.
 *
 * A subscriber that throws is skipped, exactly as an adapter contributor is
 * elsewhere in the host: the Sheet is read by the Stage's own Plan consumer and
 * a UI, and one broken consumer must not stop the others from seeing the height.
 */
export function createStageHeightSheet(
	options: {
		readonly defaultHeightMeters?: number;
		readonly maxHeightMeters?: number;
		readonly minHeightMeters?: number;
		readonly levels?: readonly StageHorizonLevel[];
	} = {},
): StageHorizon {
	const initialLevels = [...(options.levels ?? [])].sort(
		(a, b) => a.elevationMeters - b.elevationMeters,
	);
	let levelsValue: readonly StageHorizonLevel[] = initialLevels;
	// §6.2: the opening Level is the one nearest elevation 0, the lower on a tie.
	let levelIdValue = openingLevel(initialLevels)?.id ?? '';
	let minimum =
		options.minHeightMeters !== undefined && finite(options.minHeightMeters)
			? options.minHeightMeters
			: Number.NEGATIVE_INFINITY;
	let maximum =
		options.maxHeightMeters !== undefined && finite(options.maxHeightMeters)
			? Math.max(options.minHeightMeters ?? Number.NEGATIVE_INFINITY, options.maxHeightMeters)
			: Number.POSITIVE_INFINITY;
	// §6.2: on open the working horizon is the nearest Level's floor at height 0.
	// The old 1.2 m default was the Plan cut and now lives only in §6.4's rule.
	const initial =
		options.defaultHeightMeters !== undefined && finite(options.defaultHeightMeters)
			? options.defaultHeightMeters
			: 0;
	let heightValue = clamp(initial);
	// A project replacement resets the horizon, so the next catalog installed
	// opens at zero rather than rehoming the previous project's world height.
	let opensAtZeroOnNextCatalog = false;
	let pinsValue: number[] = [];
	const listeners: HeightListener[] = [];
	const horizonListeners: HorizonListener[] = [];
	const pinListeners: PinListener[] = [];
	const resetListeners: ResetListener[] = [];
	const levelRemovalListeners: LevelRemovalListener[] = [];

	function clamp(value: number): number {
		return Math.min(maximum, Math.max(minimum, value));
	}

	function workingLevel(): StageHorizonLevel | null {
		return levelById(levelsValue, levelIdValue);
	}

	function worldHeight(): number {
		return (workingLevel()?.elevationMeters ?? 0) + heightValue;
	}

	function notifyHorizon(previous: { levelId: string; height: number }): void {
		if (previous.levelId === levelIdValue && previous.height === heightValue) return;
		for (const listener of [...horizonListeners]) {
			try {
				listener.onHorizon({
					levelId: levelIdValue,
					heightMeters: heightValue,
					worldHeightMeters: worldHeight(),
				});
			} catch {
				// One consumer's failure must not strand the others.
			}
		}
		if (previous.height === heightValue) return;
		for (const listener of [...listeners]) {
			try {
				listener.onHeight(heightValue);
			} catch {
				// One consumer's failure must not strand the others.
			}
		}
	}

	function notifyPins(): void {
		const pins = [...pinsValue];
		for (const listener of [...pinListeners]) {
			try {
				listener.onPins(pins);
			} catch {
				// One consumer's failure must not strand the others.
			}
		}
	}

	function clearPins(): void {
		if (pinsValue.length === 0) return;
		pinsValue = [];
		notifyPins();
	}

	return {
		levelId: () => levelIdValue,
		height: () => heightValue,
		worldHeightMeters: worldHeight,
		set(value, _cause) {
			if (!finite(value)) return;
			const previous = { levelId: levelIdValue, height: heightValue };
			heightValue = clamp(value);
			notifyHorizon(previous);
		},
		setHorizon(next, _cause) {
			if (!finite(next.heightMeters)) return;
			if (levelsValue.length > 0 && levelById(levelsValue, next.levelId) === null) return;
			const previous = { levelId: levelIdValue, height: heightValue };
			const ownershipChanged = next.levelId !== levelIdValue;
			levelIdValue = next.levelId;
			heightValue = clamp(next.heightMeters);
			if (ownershipChanged) clearPins();
			notifyHorizon(previous);
		},
		pins: () => [...pinsValue],
		addPin(value) {
			if (!finite(value)) return;
			if (pinsValue.some((pin) => sameHeight(pin, value))) return;
			pinsValue = [...pinsValue, value].sort((a, b) => a - b);
			notifyPins();
		},
		removePin(value) {
			if (!finite(value)) return;
			const next = pinsValue.filter((pin) => !sameHeight(pin, value));
			if (next.length === pinsValue.length) return;
			pinsValue = next;
			notifyPins();
		},
		levels: () => [...levelsValue],
		setLevels(levels) {
			if (levels.length === 0 || levels.some((level) => !finite(level.elevationMeters))) {
				return null;
			}
			const previousLevel = workingLevel();
			const previous = { levelId: levelIdValue, height: heightValue };
			const world = worldHeight();
			levelsValue = [...levels].sort((a, b) => a.elevationMeters - b.elevationMeters);
			const rehomed = rehomeHorizon(
				levelsValue,
				previousLevel === null ? null : { id: previousLevel.id, worldHeightMeters: world },
				opensAtZeroOnNextCatalog,
			);
			if (rehomed === null) return null;
			opensAtZeroOnNextCatalog = false;
			const removed = previousLevel !== null && levelById(levelsValue, previousLevel.id) === null;
			const ownershipChanged = rehomed.levelId !== levelIdValue;
			levelIdValue = rehomed.levelId;
			heightValue = clamp(rehomed.heightMeters);
			if (ownershipChanged) clearPins();
			notifyHorizon(previous);
			if (!removed || previousLevel === null) return null;
			const change: StageHorizonLevelChange = {
				removedLevelId: previousLevel.id,
				removedLevelName: previousLevel.name,
				levelId: levelIdValue,
				levelName: workingLevel()?.name ?? '',
				heightMeters: heightValue,
			};
			for (const listener of [...levelRemovalListeners]) {
				try {
					listener.onRemoval(change);
				} catch {
					// One consumer's failure must not strand the others.
				}
			}
			return change;
		},
		range: () => ({ minMeters: minimum, maxMeters: maximum }),
		setRange(minMeters, maxMeters) {
			if (!finite(minMeters) || !finite(maxMeters) || minMeters > maxMeters) return;
			minimum = minMeters;
			maximum = maxMeters;
			// A bound change never moves the current horizon: only a creator action or
			// a replacement may. The next action is what the range clamps.
		},
		maxHeightMeters: () => maximum,
		subscribe(role, onHeight) {
			const listener: HeightListener = { role, onHeight };
			listeners.push(listener);
			return () => {
				const index = listeners.indexOf(listener);
				if (index >= 0) listeners.splice(index, 1);
			};
		},
		subscribeHorizon(role, onHorizon) {
			const listener: HorizonListener = { role, onHorizon };
			horizonListeners.push(listener);
			return () => {
				const index = horizonListeners.indexOf(listener);
				if (index >= 0) horizonListeners.splice(index, 1);
			};
		},
		subscribePins(role, onPins) {
			const listener: PinListener = { role, onPins };
			pinListeners.push(listener);
			return () => {
				const index = pinListeners.indexOf(listener);
				if (index >= 0) pinListeners.splice(index, 1);
			};
		},
		subscribeReset(role, onReset) {
			const listener: ResetListener = { role, onReset };
			resetListeners.push(listener);
			return () => {
				const index = resetListeners.indexOf(listener);
				if (index >= 0) resetListeners.splice(index, 1);
			};
		},
		subscribeLevelRemoval(role, onRemoval) {
			const listener: LevelRemovalListener = { role, onRemoval };
			levelRemovalListeners.push(listener);
			return () => {
				const index = levelRemovalListeners.indexOf(listener);
				if (index >= 0) levelRemovalListeners.splice(index, 1);
			};
		},
		reset() {
			const previous = { levelId: levelIdValue, height: heightValue };
			heightValue = clamp(initial);
			pinsValue = [];
			opensAtZeroOnNextCatalog = true;
			notifyHorizon(previous);
			notifyPins();
			for (const listener of [...resetListeners]) {
				try {
					listener.onReset();
				} catch {
					// One view's interrupted gesture must not prevent other reset observers.
				}
			}
		},
	};
}

/**
 * The Level a new Sheet opens on: nearest elevation 0, the lower on a tie.
 *
 * A source's Ground floor is the one a creator starts on, never whichever
 * record happened to be read first and never an attic merely because it exists.
 */
export function openingLevel(levels: readonly StageHorizonLevel[]): StageHorizonLevel | null {
	return levels.reduce<StageHorizonLevel | null>((best, level) => {
		if (best === null) return level;
		const distance = Math.abs(level.elevationMeters);
		const bestDistance = Math.abs(best.elevationMeters);
		if (distance !== bestDistance) return distance < bestDistance ? level : best;
		return level.elevationMeters < best.elevationMeters ? level : best;
	}, null);
}

/** The polite sentence a removed working Level states. */
export function levelRemovalNotice(change: StageHorizonLevelChange): string {
	return `${change.removedLevelName || 'The working level'} was removed. Working on ${
		change.levelName || 'the lowest level'
	} at ${formatHorizonMeters(change.heightMeters)}.`;
}

/**
 * The removal sentence read against the Levels the creator has **now** (ML9).
 *
 * The removal is the past fact worth keeping; the working Level, its name and its
 * height are the accepted record's live values. A datum edit after the removal
 * moves the horizon with its Level, so the notice states the elevation the edit
 * committed rather than the one captured when the Level was removed.
 */
export function levelRemovalNoticeNow(input: {
	readonly removedLevelName: string;
	readonly levels: readonly StageHorizonLevel[];
	readonly levelId: string;
	readonly heightMeters: number;
}): string {
	return levelRemovalNotice({
		removedLevelId: '',
		removedLevelName: input.removedLevelName,
		levelId: input.levelId,
		levelName: levelById(input.levels, input.levelId)?.name ?? '',
		heightMeters: input.heightMeters,
	});
}

/**
 * Keep a horizon's world elevation across a Level catalog change.
 *
 * With the previous Level still present this is the same Level and a height
 * computed from the new datum (which may have moved). With it gone, the highest
 * remaining Level at or below the world height takes ownership and the world
 * height is preserved; below every remaining Level, the lowest takes it, so a
 * removed Gallery rehomes downward rather than jumping past a Ground it can
 * still reach.
 */
export function rehomeHorizon(
	levels: readonly StageHorizonLevel[],
	previous: { readonly id: string; readonly worldHeightMeters: number } | null,
	opensAtZero = false,
): { readonly levelId: string; readonly heightMeters: number } | null {
	if (levels.length === 0) return null;
	// A first install and the install after a project replacement open on the
	// Level nearest elevation 0 at floor height, the same place construction does.
	if (previous === null || opensAtZero) {
		const opening = openingLevel(levels);
		return opening === null ? null : { levelId: opening.id, heightMeters: 0 };
	}
	const kept = levels.find((level) => level.id === previous.id) ?? null;
	if (kept !== null) {
		return {
			levelId: kept.id,
			heightMeters: previous.worldHeightMeters - kept.elevationMeters,
		};
	}
	const world = previous.worldHeightMeters;
	const atOrBelow = levels.findLast((level) => level.elevationMeters <= world + 1e-9);
	const target = atOrBelow ?? levels[0]!;
	return { levelId: target.id, heightMeters: world - target.elevationMeters };
}

export type {
	StageHeightBounds,
	StageHeightTick,
	StageHorizonLevel,
	StageHorizonTarget,
	StageHorizonTick,
	StageHorizonTickOwner,
} from './stage-horizon-ticks';
export type {
	StageHorizonCapture,
	StageHorizonChip,
	StageHorizonNavigation,
} from './stage-horizon-ticks';
export {
	HEIGHT_TICK_MERGE_TOLERANCE_METERS,
	HORIZON_RANGE_MARGIN_METERS,
	capturedHorizonRefusal,
	formatHorizonMeters,
	horizonChip,
	horizonDetentAt,
	mergeHorizonTicks,
	resolveHorizonNavigation,
	resolveHorizonRelease,
} from './stage-horizon-ticks';
