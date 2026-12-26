/**
 * G4 WS9 · what a tracer without histories writes down of a root.
 *
 * It keeps the sums that a block needs and each deposit as it landed, so that whoever holds the
 * receivers can place them. A root that it could not settle says so, and is traced again whole.
 */
import type { OpticalMaterial } from '../optics/types';
import type { BuiltOccurrence } from '../optics/scene';

/**
 * Part of its launch power below which a path may end early. A coat reflects a few hundredths, and
 * such a path has to keep its small weight: ended against its launch power, one in twenty would
 * go on with twenty times as much, and light a single cell.
 */
export const ROULETTE_POWER = 0.04;

/** 32-bit words of one root. */
export const ROOT_WORDS = 16;
/** Where each word of a root lies. The first seven are floats. */
export const ROOT = {
	launch: 0,
	diffuse: 1,
	absorbed: 2,
	escaped: 3,
	intercepted: 4,
	omitted: 5,
	residual: 6,
	state: 7,
	/** Occurrence of the first caster it met, or `NO_CASTER`. */
	caster: 8,
	queries: 9,
	/** Coincident crossings, roulette kills and deposits, eight bits each. */
	counts: 10,
	/** One bit for each label. */
	labels: 11,
	/** The two halves of its path note. */
	note: 12,
} as const;
/** Zero is what a kernel leaves that never ran. */
export const ROOT_STATE = { settled: 1, undecided: 2, truncated: 4, missed: 8 } as const;
export const NO_CASTER = 0xffffffff;

/** 32-bit words of one deposit. */
export const DEPOSIT_WORDS = 24;
export const DEPOSIT = {
	/** World position, three floats. */
	position: 0,
	/** Root within its batch, and number of the deposit within the root above it. */
	root: 3,
	/** Direction the light came from, three floats. */
	incoming: 4,
	/** Entry of the scene, and the side in the highest bit: 1 is the front. */
	entry: 7,
	/** Shading normal, three floats. */
	normal: 8,
	/** Node of its first wavelength, and the number of wavelengths from bit 16. */
	node: 11,
	/** Triangle slot, and two barycentric floats. */
	slot: 12,
	/** Extensive weights, eight floats. */
	weights: 16,
} as const;
export const ROOT_BITS = 20;

/** One material range of one occurrence, by the number a deposit gives. */
export type RecordedEntry = {
	readonly path: string;
	readonly occurrence: BuiltOccurrence;
	readonly range: number;
	readonly material: OpticalMaterial;
};

/** The roots of one range, in order, and their deposits, by root and then as they fell. */
export type PhotonRecords = {
	readonly roots: Uint32Array;
	readonly deposits: Uint32Array;
	readonly entries: readonly RecordedEntry[];
	/** Occurrences by number. */
	readonly paths: readonly string[];
	/** Face of the source mesh in each triangle slot. */
	readonly sourceTriangles: Uint32Array;
	/** What each bit of `labels` says. */
	readonly labels: readonly string[];
};
