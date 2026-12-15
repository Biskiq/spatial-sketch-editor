import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from './types';

export type PortalMode = 'off' | 'area' | 'histogram' | 'auto';
export type PortalResolution = 4 | 8;

/** A linear-top vertical slice of a cell inside the opening profile. */
export type PortalSegment = {
	x0: number;
	x1: number;
	y0: number;
	top0: number;
	top1: number;
	area: number;
};

export type PortalCell = {
	/** Grid bounds on the opening plane, metres. */
	x0: number;
	x1: number;
	y0: number;
	y1: number;
	/** Exact intersection of the rectangle with the profile, split by profile vertices. */
	segments: PortalSegment[];
	/** Exact area of the profile intersection, m². */
	area: number;
};

export type PortalEntry = {
	id: string;
	center: Vec3;
	tangent: Vec3;
	normal: Vec3;
	width: number;
	height: number;
	profile: readonly (readonly [number, number])[] | null;
	columns: number;
	rows: number;
	cells: PortalCell[];
	/** Row-major cell index or −1 where the profile removes the whole cell. */
	lookup: Int32Array;
	/** Measured contribution per cell × direction bin and oriented side. */
	measured: [Float64Array, Float64Array];
	/** Crossing count per cell × direction bin and oriented side. */
	samples: [Uint32Array, Uint32Array];
	/** Area-normalised fallback probability (also used by `area`). */
	probability: [Float64Array, Float64Array];
	cdf: [Float64Array, Float64Array];
	/** Exact profile area of this opening. */
	area: number;
};

export type PortalTable = {
	/** Exact canonical geometry identity; a table with another key is not reused. */
	geometry: string;
	/** Exact canonical geometry + mode + resolution + actual proposal table. */
	key: string;
	/** Exact canonical measured bins/counts, empty for an area-only table. */
	content: string;
	/** Exact typed-array bytes of lookup, measured, samples, probability and cdf. */
	typedBytes: number;
	/** UTF-16 code units in the canonical geometry/key/content strings. */
	canonicalCharacters: number;
	mode: 'area' | 'histogram';
	resolution: PortalResolution;
	portals: PortalEntry[];
	crossings: number;
	zeroCells: number;
	/** Typed-array bytes plus the 64 B/cell JS estimate; key strings are excluded. */
	bytes: number;
	milliseconds: number;
};

/** A measured crossing of one opening in centred aperture coordinates. */
export type PortalCrossing = {
	portal: number;
	side: 0 | 1;
	u: number;
	v: number;
	/** Ray propagation direction at the crossing. */
	direction: Vec3;
	weight: number;
};

export type PortalHit = {
	t: number;
	u: number;
	v: number;
	/** 0 = origin on the +normal side; 1 = the other face. */
	side: 0 | 1;
};

export type PortalProposal = {
	direction: Vec3;
	/** Solid-angle mixture density. */
	pdf: number;
	/** cosθ/(π·pdf): the row/gather weight; 1 for an unmixed cosine sample. */
	weight: number;
	/** Sampled opening index, −1 cosine, −2 sky. */
	portal: number;
};

export type PortalStats = {
	mode: 'area' | 'histogram';
	resolution: PortalResolution;
	portals: number;
	cells: number;
	crossings: number;
	zeroCells: number;
	portalRays: number;
	portalHits: number;
	skyRays: number;
	cosineRays: number;
	densityEvaluations: number;
	/** Portal samples whose exact density did not contain their own proposal term. */
	densityMisses: number;
	/** Effective mixture shares actually used. */
	portalShare: number;
	skyShare: number;
	cosineShare: number;
	/** Independent stream domain used for this sampling batch (`''` for area). */
	streamDomain: string;
	tableMilliseconds: number;
	guideMilliseconds: number;
	/** Typed-array table bytes plus the 64 B/cell JS estimate. */
	bytes: number;
	/** Exact typed-array table bytes; canonical key strings are not included. */
	typedBytes: number;
	/** UTF-16 code units in the canonical geometry/key/content strings. */
	canonicalCharacters: number;
};

export function newPortalStats(): PortalStats {
	return {
		mode: 'area',
		resolution: 4,
		portals: 0,
		cells: 0,
		crossings: 0,
		zeroCells: 0,
		portalRays: 0,
		portalHits: 0,
		skyRays: 0,
		cosineRays: 0,
		densityEvaluations: 0,
		densityMisses: 0,
		portalShare: 0,
		skyShare: 0,
		cosineShare: 1,
		streamDomain: '',
		tableMilliseconds: 0,
		guideMilliseconds: 0,
		bytes: 0,
		typedBytes: 0,
		canonicalCharacters: 0,
	};
}

export type CrossingSources = {
	set: { patches: readonly { key: string }[] };
	x: Float64Array;
	radiance: (direction: Vec3, origin: Vec3) => Rgb;
	fog?: import('../weather/bounds').Fog;
};
