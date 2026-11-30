/**
 * The rail's tick set: declared surfaces, Level anchors, detents and the names a
 * creator reads back.
 *
 * Pure and host-owned. Contributors declare a height in their own Level's frame;
 * this module converts every declaration to world elevation, merges the
 * coincident ones, and resolves what a release, a click or a chip means. It
 * never reads a viewport, a camera or a source.
 */

/** Two declared surfaces closer than this are one tick, not a stack. */
export const HEIGHT_TICK_MERGE_TOLERANCE_METERS = 0.005;

/**
 * How far below the lowest Level datum and above the highest compiled top the
 * horizon travels. The Sheet may go negative — a floor's underside is a real
 * working height — but never without a bound the source can explain.
 */
export const HORIZON_RANGE_MARGIN_METERS = 5;

export type StageHeightBounds = {
	readonly min: [number, number, number];
	readonly max: [number, number, number];
};

/** One height a consumer can declare: the Level datum or a found surface. */
export type StageHeightTick = {
	readonly kind: 'datum' | 'found';
	/** Metres above the declaring Level's datum; negative is below it. */
	readonly heightMeters: number;
	readonly label: string;
	/**
	 * The Level that owns the declaration. A contributor that read a record's
	 * `levelId`/`floorId` states it rather than assuming the working Level.
	 */
	readonly levelId?: string;
	/** World bounds of the carrier, when the owner can measure them. */
	readonly bounds?: StageHeightBounds;
	/**
	 * A carrier is a flat top or underside a creator can work on. Furniture is
	 * not: it never makes a rail tick even when it has a usable top.
	 */
	readonly role?: 'carrier' | 'object';
};

/** One Level the host knows about, with the datum below the next one. */
export type StageHorizonLevel = {
	readonly id: string;
	readonly name: string;
	/** World elevation of the Level's floor datum, metres. */
	readonly elevationMeters: number;
	/** World elevation of the next Level's datum, or null for the top Level. */
	readonly nextElevationMeters: number | null;
};

/** One merged rail tick, expressed in the working Level's own frame. */
export type StageHorizonTick = {
	readonly kind: 'level' | 'surface';
	/** Metres above the working Level's datum; negative is below it. */
	readonly heightMeters: number;
	readonly worldElevationMeters: number;
	readonly label: string;
	/** The Level the tick belongs to (a Level tick's own datum, or a surface's owner). */
	readonly levelId: string;
	/** Every Level that owns this height, ascending by datum. Merged surfaces keep all of them. */
	readonly owners: readonly StageHorizonTickOwner[];
	/** Union of the carrier bounds folded into this tick, in world metres. */
	readonly bounds?: StageHeightBounds;
};

export type StageHorizonTickOwner = {
	readonly levelId: string;
	readonly name: string;
	/** Metres above that owner Level's datum. */
	readonly heightMeters: number;
	/** Surface labels folded onto this owner's Level tick, in declaration order. */
	readonly surfaces?: readonly string[];
	/** This owner's own carrier bounds, never another owner's. */
	readonly bounds?: StageHeightBounds;
};

export function finite(value: number): boolean {
	return Number.isFinite(value);
}

function unionBounds(
	a: StageHeightBounds | null,
	b: StageHeightBounds | null,
): StageHeightBounds | null {
	if (a === null) return b;
	if (b === null) return a;
	return {
		min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
		max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
	};
}

export function sameHeight(a: number, b: number): boolean {
	return Math.abs(a - b) <= HEIGHT_TICK_MERGE_TOLERANCE_METERS;
}

export function levelById(
	levels: readonly StageHorizonLevel[],
	id: string,
): StageHorizonLevel | null {
	return levels.find((level) => level.id === id) ?? null;
}

/**
 * Merge owner-declared ticks into the rail's one ordered set.
 *
 * The host computes no surface: it converts every declaration to a world
 * elevation through its owner Level, sorts, and merges within 5 mm. A Level
 * datum always owns its group — a floor plate at datum height and the Level's
 * own tick are one anchor, never two — and every Level gets a tick whether a
 * contributor declared one or not. Merged surfaces keep every owner, so the
 * rail can name the Level a height would move work to.
 */
export function mergeHorizonTicks(input: {
	readonly levels: readonly StageHorizonLevel[];
	readonly workingLevelId: string;
	readonly declared: readonly StageHeightTick[];
}): readonly StageHorizonTick[] {
	const levels = [...input.levels].sort((a, b) => a.elevationMeters - b.elevationMeters);
	const working = levels.find((level) => level.id === input.workingLevelId) ?? levels[0] ?? null;
	if (working === null) return [];
	type Candidate = {
		world: number;
		kind: 'level' | 'surface';
		label: string;
		level: StageHorizonLevel;
		/** The Level's own anchor, never a surface folded onto a datum. */
		anchor: boolean;
		/** The surface's own declared label, which a folded tick keeps. */
		surfaceLabel: string | null;
		bounds: StageHeightBounds | null;
	};
	const candidates: Candidate[] = levels.map((level) => ({
		world: level.elevationMeters,
		kind: 'level',
		label: level.name,
		level,
		anchor: true,
		surfaceLabel: null,
		bounds: null,
	}));
	for (const tick of input.declared) {
		if (!finite(tick.heightMeters) || tick.label.length === 0) continue;
		if ((tick.role ?? 'carrier') !== 'carrier') continue;
		const owner = (tick.levelId === undefined ? null : levelById(levels, tick.levelId)) ?? working;
		const world = owner.elevationMeters + tick.heightMeters;
		const datum = levels.find((level) => sameHeight(level.elevationMeters, world));
		candidates.push({
			world: datum?.elevationMeters ?? world,
			// Folding into a datum changes the mark, never the surface's owner.
			kind: 'surface',
			label: tick.label,
			level: owner,
			anchor: false,
			surfaceLabel: tick.label,
			bounds: tick.bounds ?? null,
		});
	}
	candidates.sort((a, b) => {
		if (a.world !== b.world) return a.world - b.world;
		if (a.kind !== b.kind) return a.kind === 'level' ? -1 : 1;
		return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
	});
	const merged: StageHorizonTick[] = [];
	let group: Candidate[] = [];
	const flush = (): void => {
		if (group.length === 0) return;
		// Only a real Level anchor makes the merged mark a Level tick. A surface
		// folded onto that datum stays an owner in its own right.
		const levelCandidate = group.find((candidate) => candidate.anchor);
		type OwnerDraft = {
			levelId: string;
			name: string;
			heightMeters: number;
			surfaces: string[];
			bounds: StageHeightBounds | null;
		};
		const owners: OwnerDraft[] = [];
		for (const candidate of group) {
			let owner = owners.find((entry) => entry.levelId === candidate.level.id);
			if (owner === undefined) {
				owner = {
					levelId: candidate.level.id,
					name: candidate.level.name,
					heightMeters: candidate.world - candidate.level.elevationMeters,
					surfaces: [],
					bounds: null,
				};
				owners.push(owner);
			}
			if (candidate.surfaceLabel !== null && !owner.surfaces.includes(candidate.surfaceLabel)) {
				owner.surfaces.push(candidate.surfaceLabel);
			}
			if (candidate.bounds !== null) owner.bounds = unionBounds(owner.bounds, candidate.bounds);
		}
		// Ascending by datum: the owner list is a stable statement of which Level is
		// lower, never a consequence of publication order.
		owners.sort((a, b) => {
			const aLevel = levels.find((level) => level.id === a.levelId);
			const bLevel = levels.find((level) => level.id === b.levelId);
			return (aLevel?.elevationMeters ?? 0) - (bLevel?.elevationMeters ?? 0);
		});
		if (
			levelCandidate !== undefined &&
			!owners.some((owner) => owner.levelId === levelCandidate.level.id)
		) {
			owners.unshift({
				levelId: levelCandidate.level.id,
				name: levelCandidate.level.name,
				heightMeters: 0,
				surfaces: [],
				bounds: null,
			});
		}
		const world = levelCandidate?.world ?? group[0]!.world;
		const bounds = group.reduce<StageHeightBounds | null>(
			(sum, candidate) => unionBounds(sum, candidate.bounds),
			null,
		);
		merged.push({
			kind: levelCandidate === undefined ? 'surface' : 'level',
			heightMeters: world - working.elevationMeters,
			worldElevationMeters: world,
			// The lowest candidate is the anchor, so a merged group's name and
			// height do not depend on the order an owner happened to publish.
			label: levelCandidate?.label ?? group[0]!.label,
			levelId: levelCandidate?.level.id ?? group[0]!.level.id,
			owners: owners.map(({ surfaces, bounds: ownerBounds, ...owner }) => ({
				...owner,
				...(surfaces.length === 0 ? {} : { surfaces }),
				...(ownerBounds === null ? {} : { bounds: ownerBounds }),
			})),
			...(bounds === null ? {} : { bounds }),
		});
		group = [];
	};
	for (const candidate of candidates) {
		if (group.length > 0) {
			const anchor = group[0]!;
			// Level ticks never merge with each other, even when their datums are
			// metres apart by less than the surface tolerance. A surface may still
			// join whichever Level anchor it lands on.
			if ((anchor.anchor && candidate.anchor) || !sameHeight(candidate.world, anchor.world))
				flush();
		}
		group.push(candidate);
	}
	flush();
	return merged;
}

/**
 * The nearest detent within the pointer's tolerance, or null.
 *
 * Ties prefer a Level tick, then the working Level's own surface, then the lower
 * elevation: the anchor a creator is most likely aiming at wins, and the rule
 * never depends on the order a contributor happened to publish.
 */
export function horizonDetentAt(input: {
	readonly ticks: readonly StageHorizonTick[];
	readonly heightMeters: number;
	readonly toleranceMeters: number;
	readonly workingLevelId: string;
}): StageHorizonTick | null {
	let best: StageHorizonTick | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const tick of input.ticks) {
		const distance = Math.abs(tick.heightMeters - input.heightMeters);
		if (distance > input.toleranceMeters) continue;
		if (best === null || distance < bestDistance - 1e-9) {
			best = tick;
			bestDistance = distance;
			continue;
		}
		if (Math.abs(distance - bestDistance) > 1e-9) continue;
		const rank = (tick: StageHorizonTick): number =>
			tick.kind === 'level' ? 0 : tick.levelId === input.workingLevelId ? 1 : 2;
		const tickRank = rank(tick);
		const bestRank = rank(best);
		if (tickRank !== bestRank) {
			if (tickRank < bestRank) best = tick;
			continue;
		}
		if (tick.heightMeters < best.heightMeters) best = tick;
	}
	return best;
}

/**
 * Releasing a drag at a detent. A Level tick moves ownership to that Level's
 * floor; a surface tick never changes ownership, even when another Level owns
 * it — resting on a surface is not choosing to work on its Level.
 */
export function resolveHorizonRelease(input: {
	readonly tick: StageHorizonTick | null;
	readonly workingLevelId: string;
	readonly heightMeters: number;
}): { readonly levelId: string; readonly heightMeters: number } {
	if (input.tick === null) {
		return { levelId: input.workingLevelId, heightMeters: input.heightMeters };
	}
	if (input.tick.kind === 'level') {
		return { levelId: input.tick.levelId, heightMeters: 0 };
	}
	return { levelId: input.workingLevelId, heightMeters: input.tick.heightMeters };
}

/**
 * Clicking a tick is navigation, not a drag release: a surface tick adopts the
 * Level it belongs to, and a merged tick with more than one owner asks which
 * one. The working Level wins a merge it belongs to, because the creator is
 * already there.
 */
export type StageHorizonTarget = {
	readonly levelId: string;
	readonly heightMeters: number;
	/** The chosen carrier's own world bounds, absent for a Level anchor. */
	readonly bounds?: StageHeightBounds;
};

export type StageHorizonNavigation =
	| ({ readonly kind: 'navigate' } & StageHorizonTarget)
	| {
			readonly kind: 'choose-owner';
			readonly owners: readonly StageHorizonTickOwner[];
	  };

export function resolveHorizonNavigation(input: {
	readonly tick: StageHorizonTick;
	readonly workingLevelId: string;
}): StageHorizonNavigation {
	const { tick, workingLevelId } = input;
	if (tick.kind === 'level') {
		return {
			kind: 'navigate',
			levelId: tick.levelId,
			heightMeters: 0,
		};
	}
	const own = tick.owners.find((owner) => owner.levelId === workingLevelId);
	if (own !== undefined) {
		const bounds = own.bounds ?? tick.bounds;
		return {
			kind: 'navigate',
			levelId: workingLevelId,
			heightMeters: own.heightMeters,
			...(bounds === undefined ? {} : { bounds }),
		};
	}
	if (tick.owners.length === 1) {
		const owner = tick.owners[0]!;
		const bounds = owner.bounds ?? tick.bounds;
		return {
			kind: 'navigate',
			levelId: owner.levelId,
			heightMeters: owner.heightMeters,
			...(bounds === undefined ? {} : { bounds }),
		};
	}
	return { kind: 'choose-owner', owners: tick.owners };
}

/**
 * The horizon a gesture captured when it began. A captured Level that no longer
 * exists refuses acceptance in the Level's own words; a height alone cannot
 * say that, which is why the name travels with the id.
 */
export type StageHorizonCapture = {
	readonly levelId: string;
	readonly levelName: string;
	readonly heightMeters: number;
};

export function capturedHorizonRefusal(
	horizon: StageHorizonCapture | undefined,
	levels: readonly StageHorizonLevel[],
): string | null {
	if (horizon === undefined) return null;
	if (levels.some((level) => level.id === horizon.levelId)) return null;
	return `${horizon.levelName || 'The working level'} no longer exists`;
}

/** A signed metre reading: `+2.40 m`, `−0.80 m`, `0.00 m`. */
export function formatHorizonMeters(heightMeters: number, digits = 2): string {
	const rounded = Math.abs(heightMeters) < 0.5 * 10 ** -digits ? 0 : heightMeters;
	const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
	return `${sign}${Math.abs(rounded).toFixed(digits)} m`;
}

export type StageHorizonChip = {
	readonly levelName: string;
	readonly heightMeters: number;
	readonly worldHeightMeters: number;
	/** `Ground · +2.40 m` */
	readonly primary: string;
	/** `2.40 m world` */
	readonly detail: string;
	/** `at Gallery` / `above Gallery` / `below Basement`, when another Level explains the height. */
	readonly qualifier: string | null;
	/** The full reading, qualifier included. */
	readonly text: string;
	readonly heightLabel: string;
};

/**
 * The handle's reading. The qualifier is about **another** Level's datum: a
 * height that sits exactly on, above or below a neighbour is easier to trust
 * with its name attached, while a height inside the working Level's own storey
 * needs none.
 */
export function horizonChip(input: {
	readonly levels: readonly StageHorizonLevel[];
	readonly levelId: string;
	readonly heightMeters: number;
}): StageHorizonChip {
	const levels = [...input.levels].sort((a, b) => a.elevationMeters - b.elevationMeters);
	const level = levels.find((candidate) => candidate.id === input.levelId) ?? levels[0] ?? null;
	const levelName = level?.name ?? '';
	const world = (level?.elevationMeters ?? 0) + input.heightMeters;
	const others = levels.filter((candidate) => candidate.id !== level?.id);
	let qualifier: string | null = null;
	if (others.length > 0) {
		const at = others.find((candidate) => sameHeight(candidate.elevationMeters, world));
		// The catalog is the authority for what is above the working Level: a
		// Level's `nextElevationMeters` may be unknown while the list still names it.
		const next =
			level === null
				? null
				: (levels.find((candidate) => candidate.elevationMeters > level.elevationMeters) ?? null);
		const lowest = levels[0]!;
		if (at !== undefined) qualifier = `at ${at.name}`;
		// A height inside the working Level's own storey needs no explanation;
		// only crossing the next datum up, or the bottom of the whole hierarchy,
		// is worth a name.
		else if (next !== null && world >= next.elevationMeters - HEIGHT_TICK_MERGE_TOLERANCE_METERS)
			qualifier = `above ${next.name}`;
		else if (world < lowest.elevationMeters - HEIGHT_TICK_MERGE_TOLERANCE_METERS)
			qualifier = `below ${lowest.name}`;
	}
	const primary = `${levelName} · ${formatHorizonMeters(input.heightMeters)}`;
	return {
		levelName,
		heightMeters: input.heightMeters,
		worldHeightMeters: world,
		primary,
		detail: `${formatHorizonMeters(world)} world`,
		qualifier,
		text: qualifier === null ? primary : `${primary} (${qualifier})`,
		heightLabel: formatHorizonMeters(input.heightMeters),
	};
}
