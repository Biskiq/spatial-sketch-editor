type WallHorizonSheet = {
	height(): number;
	levelId(): string;
	levels(): readonly {
		readonly id: string;
		readonly elevationMeters: number;
		readonly nextElevationMeters: number | null;
	}[];
};

/** ML11b: the working horizon is the Wall base, with headroom to the next Level. */
export function wallHorizonOf(sheet: WallHorizonSheet): {
	readonly baseOffset: number;
	readonly maxHeight?: number;
} {
	const baseOffset = sheet.height();
	const level = sheet.levels().find((entry) => entry.id === sheet.levelId());
	if (level === undefined || level.nextElevationMeters === null) return { baseOffset };
	return {
		baseOffset,
		maxHeight: level.nextElevationMeters - level.elevationMeters - baseOffset,
	};
}
