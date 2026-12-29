/**
 * Display rays that stay on the device which cast them. What a point gathers is worked out there and
 * only that comes back; the host holds no ray, only a name for each generation of them.
 */
import type { SkyRadianceMapData } from '../atmosphere/spectral/field';
import type { BalanceComponent } from './balance';
import type { Vec3 } from '../atmosphere/types';
import type { Fog } from '../weather/bounds';
import type { CastWork, PatchSet } from './exchange';
import type { Box } from './retention';

export type ResidentPoint = {
	/** Names the point in every generation. */
	readonly key: string;
	readonly origin: Vec3;
	readonly hemisphere: Vec3 | null;
	/** Rays that share no origin and no directions, as those of a patch; then `hemisphere` says nothing. */
	readonly own?: OwnRays;
};
/** What the host finds along a ray that the device leaves to it. */
export type HostAnswer = {
	readonly target: number;
	readonly distance: number;
	/** What is left of light on the way, where something may have dimmed it. */
	readonly left: Vec3 | null;
};
export type OwnRays = {
	readonly count: number;
	/**
	 * Direction and length, then start and weight. A length of 0 is of a ray that goes on until it
	 * meets something, and one below 0 of a ray that is not cast; any other is of a way to a lamp.
	 * With `SHADOW_WAYS` only the start, and 1 where `origin` is the place of a lamp, 0 where it is
	 * the direction of one, or -1 where nothing is cast.
	 */
	readonly rows: () => Float32Array;
	readonly cast: (k: number, work: CastWork) => HostAnswer;
};
/**
 * In place of a direction set, for rays that bring their own: those that patches exchange light
 * along, and those towards lamps, of which it only matters whether they arrive. Those to a lamp that
 * is far away or a point all aim at the `origin` of their point; those to a face lead anywhere on it.
 */
export const OWN_WAYS = 0;
export const SHADOW_WAYS = -1;
export const FACE_WAYS = -2;
export const bringsWays = (stride: number) => stride <= 0;

/** Of one ray on the device. */
export const RESIDENT_RAY_BYTES = 8;
/** Rays went with their device, or made room, after they were told to be there. */
export class ResidentLost extends Error {}

/** The sky as one point sees it. Points with the same name share what `radiance` answers. */
export type SkySeen = { readonly name: string; readonly radiance: () => readonly Vec3[] };

export type GatherAsked = {
	/** Points of this generation, and the normals that each gathers for. */
	readonly points: readonly { readonly key: string; readonly normals: readonly Vec3[] }[];
	/** Radiance that each patch of its set sends, three each. `NaN` for one that is not known. */
	readonly sent: Float64Array;
	/** What comes in by each direction; nothing if left out. */
	readonly sky: ((origin: Vec3) => SkySeen) | null;
	readonly fog: Fog;
	/** Called between pieces of work. It throws to stop. */
	readonly checkpoint: () => Promise<void>;
};
export type Gathered = {
	/** Irradiance, three for each normal. */
	readonly values: Float64Array;
	/** Greatest radiance in any channel along its rays. */
	readonly peak: number;
	readonly uncertain: number;
	/** Rays that met cut-away or buried area. */
	readonly lost: number;
	/** Rays that met a patch, and those of them whose patch is not known. */
	readonly hits: number;
	readonly unknown: number;
};
/** The rays of one point as the host would hold them. */
export type ReadRays = {
	readonly origin: Vec3;
	readonly indices: Uint16Array;
	readonly target: Int16Array | Int32Array;
	readonly transmission: ReadonlyMap<number, Vec3 | [number, number, number]>;
};

/** What the rays of one point met, for those who add up and need no single ray. Never changes. */
export type RaySums = {
	/** Rays that covered material did not reject; those of them that are uncertain, and that were lost. */
	readonly accepted: number;
	readonly uncertain: number;
	readonly lost: number;
	/**
	 * Places of patches, and the weight of the rays that met each and that nothing dimmed on the way,
	 * in whole steps; then the same less what fog takes of it.
	 */
	readonly seats: Uint32Array;
	readonly hits: Uint32Array;
	readonly through: Uint32Array;
	/** A bit for each ray that leaves the World. */
	readonly open: Uint32Array;
	/** Rays that something dimmed: the place of the patch, or -1 for the open, and what is left. */
	readonly dimmed: readonly {
		readonly k: number;
		readonly seat: number;
		readonly left: Vec3;
		readonly distance: number;
	}[];
};

/** What patches exchange, assembled and balanced where the rays are. */
export type LinkSolve = {
	/** What of its light each patch passes on over its area; what it gives out; three each. */
	readonly passes: Float64Array;
	readonly b: Float64Array;
	readonly x0: Float64Array | null;
	/** Whether the first colour stands for all. */
	readonly grey: boolean;
	readonly tolerance: number;
	readonly checkpoint: () => Promise<void>;
};
export type LinkSolution = {
	readonly x: Float64Array;
	readonly residual: number;
	/** No value is further from the solution of the operator in 64 bits, balance and rounding included. */
	readonly bound: number;
	readonly q: number;
	readonly steps: number;
	/** Rows that it was worked out for. The others had the same light on them before. */
	readonly solved: number;
	/** Whether the bound and every patch on its own are within the tolerance. */
	readonly settled: boolean;
	/** Smallest active peak for which every row's proved error bound still satisfies the local floor. */
	readonly floorPeak?: number;
};
/** Links on the device. They may go when others need the room; then whoever asks gets `null`. */
export type HeldLinks = {
	there(): boolean;
	/** Links that belong to the same group come and go together, those of the group used last at the end. */
	join(group: object): void;
	/** Brings to the host of each its row and its patch, in ascending order, and what it gives over
	 * for three colours and nothing. Both directions have the same. The logarithm of each is within
	 * the sum of what `off` has for both its rows, four numbers each, of that of the balance in full. */
	rows(): Promise<{
		readonly ends: Uint32Array;
		readonly gives: Float32Array;
		readonly off: Float32Array;
	} | null>;
	/** Solves for the light that patches send. */
	solve(asked: LinkSolve): Promise<LinkSolution | null>;
};

export type OwnLinks = {
	readonly count: number;
	/** The links themselves, where they were put together. */
	readonly held: HeldLinks;
	/**
	 * Of each row what it gives, how far that is off link by link, and what it saw; four numbers each,
	 * of which the very first four end in how many links it has.
	 */
	readonly rows: Float32Array;
	/** The part of each row by the number of its first row; four per row, for three colours and nothing. */
	readonly parts: Uint32Array;
	/** Rows whose parts were as they were before, and that nothing was done for. */
	readonly keptRows: number;
	/** Steps of scaling, and how many rows and colours those left unsettled. */
	readonly steps: number;
	readonly off: number;
	/** Steps towards a proof of how far the scales are off, what of it came to the host, and how long it took. */
	readonly proof: {
		readonly walks: number;
		readonly bytes: number;
		readonly milliseconds: number;
	};
	/** What the host balanced in 64 bits, for want of rest or of a proof, and what became of each part. */
	readonly host: {
		readonly rows: number;
		readonly links: number;
		readonly bytes: number;
		readonly milliseconds: number;
	};
	readonly components: readonly (BalanceComponent & {
		readonly channel: number;
		/** One of its rows. */
		readonly first: number;
	})[];
};

/** One generation of rays. It never changes, and may be gone: then whoever asks gets `null`. */
export type ResidentRays = {
	/** Rays of all its points. */
	readonly rays: number;
	readonly points: number;
	/** Whether none of them has yet to be cast. */
	complete(): boolean;
	has(key: string): boolean;
	gather(asked: GatherAsked): Promise<Gathered[] | null>;
	/** Brings rays to the host, for the few who need them there. */
	read(keys: readonly string[]): Promise<ReadonlyMap<string, ReadRays> | null>;
	/** Adds up what rays that bring their own ways met. Only points that changed are read. */
	sums(
		keys: readonly string[],
		fog: Fog,
	): Promise<{
		readonly of: ReadonlyMap<string, RaySums>;
		/** Which patch each place is of, or -1. */
		readonly patchAt: Int32Array;
	} | null>;
	/**
	 * How far patches are from saying the same of one another (`disagreement`): of each row the sum of
	 * that over its pairs, and how many they are. The rows are told of as for `links`.
	 */
	doubts(asked: {
		readonly chunks: readonly { readonly key: string; readonly patch: number }[];
		readonly only: Uint32Array;
		readonly covered: Float64Array;
		readonly shares: Float64Array;
		readonly most: number;
		readonly checkpoint: () => Promise<void>;
	}): Promise<Float32Array | null>;
	/**
	 * Light of the sky that comes in along points of rays that bring their own ways: three numbers for
	 * each, by the weight of the rays. `null` where clouds of its own hide it from each place.
	 */
	sky(
		keys: readonly string[],
		field: SkyRadianceMapData,
		fog: Fog,
		checkpoint: () => Promise<void>,
	): Promise<Float32Array | null>;
	/** The exchange of patches along rays that bring their own ways; `null` where it cannot be had. */
	links(asked: {
		/** Each point with its row. */
		readonly chunks: readonly { readonly key: string; readonly patch: number }[];
		/** The patch of each row. They see one another alone. */
		readonly only: Uint32Array;
		/** What the links belong with, and which others of that group there are. */
		readonly group: object;
		/** Of each row the area that it covers, and the share of it that a ray of weight one has. */
		readonly covered: Float64Array;
		readonly shares: Float64Array;
		readonly fog: Fog;
		/**
		 * Runs of rays that something dimmed on their way to a patch, where the caller weighs those
		 * itself: from which row to which, and whole steps for three colours.
		 */
		readonly dimmed?: Uint32Array;
		/** No more pairs of a point and a patch than this. */
		readonly most: number;
		readonly checkpoint: () => Promise<void>;
	}): Promise<Omit<OwnLinks, 'keptRows'> | null>;
};

export type ResidentFollow = {
	/** Of the direction set. */
	readonly stride: number;
	readonly points: readonly ResidentPoint[];
	/** The generation to go on from, and the patches it names; none if left out. */
	readonly previous: { readonly rays: ResidentRays; readonly set: PatchSet } | null;
	readonly set: PatchSet;
	/** Occurrences whose patches are those of `previous`, and where something else changed. */
	readonly reused: ReadonlySet<string>;
	readonly boxes: readonly Box[];
	readonly checkpoint: () => Promise<void>;
	readonly work: CastWork;
	/**
	 * Hears of the new generation as soon as nothing in it is stale. Should the update be stopped, it
	 * is a sound one that the next can go on from; rays that it lacks are cast then.
	 */
	readonly onStart: (rays: ResidentRays) => void;
	/** Adds points to `previous` itself, where nothing else changed. A stop leaves it as it was. */
	readonly grow?: boolean;
};

export type ResidentDisplay = {
	/** Rays for these points in these patches; `null` where the device cannot. */
	follow(asked: ResidentFollow): Promise<{
		readonly rays: ResidentRays;
		/** Rays of points known before that were cast again, and those that were not. */
		readonly recast: number;
		readonly retained: number;
	} | null>;
};
