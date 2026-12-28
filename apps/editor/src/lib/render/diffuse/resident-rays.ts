/**
 * Display rays that stay on the device which cast them. What a point gathers is worked out there and
 * only that comes back; the host holds no ray, only a name for each generation of them.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Fog } from '../weather/bounds';
import type { CastWork, PatchSet } from './exchange';
import type { Box } from './retention';

export type ResidentPoint = {
	/** Names the point in every generation. */
	readonly key: string;
	readonly origin: Vec3;
	readonly hemisphere: Vec3 | null;
};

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
