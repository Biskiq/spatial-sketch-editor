/**
 * D1 · retained diffuse solve on actual receivers.
 *
 * Quantities (all linear RGB, per unit area):
 * - `H0` direct, transmitted and unreflected sky irradiance incident on a patch;
 * - `B` reflected diffuse exitance only (emitted exitance is a separate term);
 * - `H = H0 + F B` total incident irradiance, outgoing Lambert radiance `ρH/π`.
 * The patch system is `(I − diag(ρ)F) B = diag(ρ) H0`.
 */
import type { Vec3 } from '../atmosphere/types';
import type { SkyInput } from '../skylight/atlas';

export type Rgb = [number, number, number];

/** Punctual and distant sources admitted by LF6 and V1 (`punctualLights`). */
export type DiffuseLight =
	| { kind: 'distant'; key: string; direction: Vec3; irradiance: Rgb }
	| { kind: 'point'; key: string; position: Vec3; intensity: Rgb };

export type DiffuseSources = {
	/** Disc-free LF4 sky and ground; `null` for an unlit (night or interior) World. */
	sky: SkyInput | null;
	lights: readonly DiffuseLight[];
	/** Stable identity of `sky` and `lights` together. */
	key: string;
};

/**
 * Diffuse reflectance by optical material id (`OpticalMaterial.id`). The value is the
 * flux-averaged Lambert share LF6 admits; a material without an entry is an occluder
 * that reflects nothing diffusely, and is reported.
 */
export type ReflectanceTable = ReadonlyMap<string, { rho: Rgb; labels?: readonly string[] }>;

export type DiffuseOptions = {
	/** Solver patch edge, metres. */
	patch: number;
	/** First exchange rays per patch; doubled on reciprocity disagreement. */
	rays: number;
	maxRays: number;
	/** Shadow rays per patch per punctual source. */
	shadowRays: number;
	/** Independent sample seed. */
	seed: number;
	/** Relative a-posteriori error bound for the iterative solve. */
	tolerance: number;
	maxSweeps: number;
	/** Gauss–Seidel sweeps (baseline) or conjugate gradients on the reciprocal form. */
	solver: 'sweep' | 'cg';
	/** Ray offset along the oriented geometric normal, metres. */
	offset: number;
	/** Reciprocal projection of the estimated exchange areas (see operator.ts). */
	projection: 'clamp' | 'balance';
};

export const DEFAULT_OPTIONS: DiffuseOptions = {
	patch: 0.5,
	rays: 64,
	maxRays: 512,
	shadowRays: 32,
	seed: 1,
	tolerance: 1e-3,
	maxSweeps: 4096,
	solver: 'sweep',
	offset: 2e-5,
	projection: 'balance',
};

/** Classes an exchange or gather ray can end in, besides a patch index ≥ 0. */
export const ESCAPE = -1;
/**
 * The ray started inside a closed one-sided solid (its first hit is that solid's
 * non-receiving side): the sample point is buried surface, not exposed area. It is
 * rejected like a coverage miss, but keeps its segment so a change can revive it.
 */
export const BURIED = -5;
/** A one-sided drawable's non-receiving face: absorbed, counted. */
export const NON_RECEIVING = -2;
/** An opaque hit behind an admitted thin sheet, or on an opaque surface without a patch. */
export const OCCLUDED = -3;
/** V1 returned uncertainty (unsupported surface, coverage, exhausted traversal). */
export const UNCERTAIN = -4;

export type Receiver = { position: Vec3; normal: Vec3 };

export type Components = {
	/** Direct punctual and distant irradiance through V1 segments and admitted sheets. */
	direct: Float64Array;
	/** Unreflected sky and ground radiance reaching the receiver. */
	sky: Float64Array;
	/** One diffuse reflection of direct and sky light (`ρ H0` at the hit patch). */
	bounceOne: Float64Array;
	/** Every further diffuse reflection (`B − ρ H0`). */
	remaining: Float64Array;
	/** Fraction of gather rays that ended uncertain, per receiver. */
	uncertain: Float32Array;
};
