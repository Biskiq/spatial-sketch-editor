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
import type { Arm } from './hierarchy';
import type { SkyInput } from '../skylight/atlas';
import type { PhotometricTable } from '@portfolio/project-model/photometry';
import type { RectEmitter } from '../emitters/sampling';
import type { ProfileFrame } from '../emitters/profile';

export type Rgb = [number, number, number];

/** Punctual, distant and G1 rectangle sources admitted by LF6 and V1 (`punctualLights`). */
export type DiffuseLight =
	| { kind: 'distant'; key: string; direction: Vec3; irradiance: Rgb }
	| {
			kind: 'point';
			key: string;
			position: Vec3;
			/** Radiant intensity (three.js `color × intensity`). */
			intensity: Rgb;
			/** three.js `decay` (default 2) and `distance` cutoff (0: none). */
			decay?: number;
			range?: number;
			/** A spot light's cone: three.js smoothstep(cos angle, cos(angle·(1 − penumbra)), cos θ). */
			cone?: { axis: Vec3; cosOuter: number; cosInner: number };
			/**
			 * G1 pinned Type C profile: `intensity` is along the table peak and the
			 * outgoing direction is weighted by h(ω)/peak in the light's frame.
			 * `integral` is ∫h dω over the sphere (table scale × sr), the flux
			 * normalization; the raster color node carries the same table as h/peak.
			 */
			profile?: {
				table: PhotometricTable;
				peak: number;
				axes: ProfileFrame;
				digest: string;
				integral: number;
			};
			/**
			 * The authored shadow switch. D1 traces a point source's segment only when
			 * it is not `false`, so settled transport follows the same policy as the
			 * raster light (including an authored `castShadow: false`). Absent means
			 * shadowed, as every direct light was before the switch was carried.
			 */
			shadow?: boolean;
	  }
	| {
			/** G1 one-sided rectangle sampled with the shared emitter sampler. */
			kind: 'rect';
			key: string;
			emitter: RectEmitter;
			/** Luminance × colour (three.js RectAreaLight `color × intensity`). */
			radiance: Rgb;
			/** Authored shadow; false evaluates T ≡ 1 and is labelled artistic. */
			shadow: boolean;
	  };

export type DiffuseSources = {
	fog?: readonly import('@portfolio/project-model/units').FogVolume[];
	skyIrradiance?: Vec3;
	/** The disc-free, Earth-intersected World sky field; `null` for an unlit (night or interior) World. */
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
export type ReflectanceTable = ReadonlyMap<
	string,
	{
		wet?: import('@portfolio/project-model/materials').Wettable;
		wetRho?: Rgb;
		rho: Rgb;
		labels?: readonly string[];
	}
>;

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
	/**
	 * D2 acceleration of the same sweep: `off` is the conventional D1 producer.
	 * Any other arm is guarded and reverts to a plain sweep on refusal.
	 */
	multigrid: 'off' | Arm;
	/** Coarse dimension the hierarchy merges to. */
	mgTarget: number;
	/** Packed entries per receiver row for the compression diagnostic; 0 is off. */
	mgBudget: number;
	/**
	 * D3 portal-guided sampling. `off` is the conventional cosine producer;
	 * `area` samples opening area; `histogram` weights measured first-crossing
	 * flux per cell; `auto` starts at area and uses a histogram once a batch has
	 * measured enough crossings. The guide is only a proposal.
	 */
	portals: 'off' | 'area' | 'histogram' | 'auto';
	portalResolution: 4 | 8 | 'auto';
	/** Mixture share of the portal component (cosine keeps ≥ 1/4 after normalisation). */
	portalShare: number;
	/** Mixture share of the G3 sky proposal when a qualified sampler exists. */
	skyShare: number;
	/** Use the proposal on D1 exchange rows (isolating gather is a qualification arm). */
	portalExchange: boolean;
	/** Use the proposal on receiver gather rows. */
	portalGather: boolean;
	/**
	 * D3 paired-estimator retirement. Production pairing is removed. `research`
	 * only retains bounded baseline snapshots for the lifecycle diagnostic; it
	 * never changes a receiver value.
	 */
	paired: 'off' | 'research';
	/** Cap on retained research baselines. */
	pairedBudgetBytes: number;
	/**
	 * D4 shared-assembly response: `off` is conventional D1; `exact` is the
	 * block-elimination baseline; `boundary` runs the qualified cage boundary
	 * response; `auto` promotes eligible repeated groups above the measured
	 * instance threshold and falls back per update on residual/ineligibility.
	 */
	assemblies: 'off' | 'exact' | 'boundary' | 'auto';
	/** Auto promotion threshold (measured crossover). */
	assemblyMinInstances: number;
	/** Clearance between local mesh bounds and the virtual cage, metres. */
	assemblyCageMargin: number;
	/** Samples per local patch / boundary bin for the prototype response. */
	assemblyRays: number;
	/** Maximum held-out physical residual ratio for adopting a D4 arm. */
	assemblyResidualTolerance: number;
	/** FP16 boundary coefficients only after measured FP32 parity. */
	assemblyFp16: 'off' | 'auto';
	/** Relative solution parity budget for FP16 coefficients. */
	assemblyFp16Tolerance: number;
	/** Diagnostic boundary-column tree cut budget (0 = off). */
	assemblyCutBudget: number;
	/** Qualification-only negative control: local self-response without global closure. */
	assemblySelfOnly: boolean;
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
	multigrid: 'off',
	mgTarget: 64,
	mgBudget: 0,
	portals: 'off',
	portalResolution: 'auto',
	portalShare: 0.5,
	skyShare: 0.1,
	portalExchange: true,
	portalGather: true,
	paired: 'off',
	pairedBudgetBytes: 2 * 1024 * 1024,
	assemblies: 'off',
	assemblyMinInstances: 4,
	assemblyCageMargin: 0.04,
	assemblyRays: 64,
	assemblyResidualTolerance: 0.08,
	assemblyFp16: 'off',
	assemblyFp16Tolerance: 0.01,
	assemblyCutBudget: 0,
	assemblySelfOnly: false,
};

/** Classes an exchange or gather ray can end in, besides a patch index ≥ 0. */
export const ESCAPE = -1;
/**
 * The first hit is a closed front-sided solid's inside face. Receiver domains are
 * clipped to exposed area (contact.ts), so this marks an unresolved contact: the ray
 * is absorbed and counted, never rejected (rejection would bias the area measure).
 */
export const BURIED = -5;
/** The hit landed on area a contact cut removed: absorbed and counted. */
export const REMOVED = -6;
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
