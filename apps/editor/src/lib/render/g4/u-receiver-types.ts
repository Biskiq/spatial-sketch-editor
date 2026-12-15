/**
 * G4 · minimum explicit U receiver contract types and constants.
 *
 * Stage 3b may add an exact-event U contribution at a receiver without
 * committing to Stage 4's adaptive angular or spectral representations. The
 * contract is deliberately narrow: a surface query and frame, an outgoing
 * direction, a material/frame generation and spectral/unit basis, exact
 * incoming directional first-arrival events whose score already includes
 * incident projected flux (the receiver must not apply another arrival
 * cosine), and a tagged nonnegative radiance response. Anything outside that
 * narrow envelope — Charlie sheen without a qualified joint kernel, replay-only
 * stores, missing functionals or an absent kernel — fails closed to an
 * explicit fallback that requests a full explicit suffix.
 */
import type { Vec3 } from '../atmosphere/types';
import { freezeContract, type ValidationIssue } from './contract';
import type { MomentRequirement } from './response';
import type { SurfaceAddress } from './address';
import type { CoverageMask } from './coverage';
import type { FieldUnits, SpectralModel } from './units';

export const U_RECEIVER_CONTRACT_NAME = 'g4-explicit-u-receiver/v1' as const;
export const U_RECEIVER_CONTRACT_VERSION = 1 as const;

export type UResponseFamily =
	| 'lambert-explicit'
	| 'coupled-dielectric-diffuse'
	| 'charlie-sheen-layered';

export const U_RESPONSE_FAMILIES: readonly UResponseFamily[] = [
	'lambert-explicit',
	'coupled-dielectric-diffuse',
	'charlie-sheen-layered',
];

export type UMeasure = 'mass' | 'density';

/** One exact incoming directional first-arrival event. */
export type UExactEvent = {
	/** Unit direction from the receiver toward the preceding light-side vertex. */
	readonly incomingDirection: Vec3;
	/** Whether `incidentScore` is integrated over area (mass) or sampled density. */
	readonly measure: UMeasure;
	/**
	 * Incident score already carrying the projected flux of the arriving
	 * particle. Do not multiply by another cosine at the receiver.
	 */
	readonly incidentScore: number;
	readonly wavelengthNm: number | null;
	readonly spectralWeight: number;
	readonly sourceId: string;
	readonly historyId: string;
	readonly eventFamily: UResponseFamily;
};

export type UReceiverQuery = {
	readonly contract: typeof U_RECEIVER_CONTRACT_NAME;
	readonly version: typeof U_RECEIVER_CONTRACT_VERSION;
	readonly address: SurfaceAddress;
	readonly outgoingDirection: Vec3;
	readonly materialGeneration: string;
	readonly frameGeneration: string;
	readonly spectral: SpectralModel;
	readonly units: FieldUnits;
	readonly family: UResponseFamily;
	readonly sourceFilter: readonly string[] | null;
	readonly requiredMoments: readonly MomentRequirement[];
};

export type UReceiverStore = {
	readonly contract: typeof U_RECEIVER_CONTRACT_NAME;
	readonly version: typeof U_RECEIVER_CONTRACT_VERSION;
	readonly address: SurfaceAddress;
	readonly leafId: string;
	readonly materialGeneration: string;
	readonly frameGeneration: string;
	readonly spectral: SpectralModel;
	readonly units: FieldUnits;
	readonly families: readonly UResponseFamily[];
	readonly events: readonly UExactEvent[] | null;
	readonly replayManifestKey: string;
	readonly jointSheenQualified: boolean;
	readonly availableMoments: readonly MomentRequirement[];
	readonly coverage: CoverageMask;
};

export type UResponseOutput =
	| { readonly kind: 'rgb'; readonly value: readonly [number, number, number] }
	| { readonly kind: 'monochromatic'; readonly wavelengthNm: number; readonly value: number }
	| {
			readonly kind: 'coupled-spectral';
			readonly nodes: readonly { readonly wavelengthNm: number; readonly value: number }[];
	  };

export type UResponseKernel = (
	events: readonly UExactEvent[],
	query: UReceiverQuery,
) => UResponseOutput | null;

export type UReceiverUnsupportedReason =
	| 'missing-functional'
	| 'joint-kernel-required'
	| 'replay-required'
	| 'family-not-provided'
	| 'identity-mismatch'
	| 'hemisphere-mismatch'
	| 'coverage-unavailable'
	| 'kernel-unavailable';

export type UContributionTag = {
	readonly owner: 'g4-u';
	readonly family: UResponseFamily;
	readonly sourceId: string;
	readonly valueKind: 'physical-measurement' | 'provisional';
};

export type UReceiverDecision =
	| {
			readonly status: 'evaluate';
			readonly events: readonly UExactEvent[];
			readonly valueKind: 'physical-measurement' | 'provisional';
	  }
	| {
			readonly status: 'explicit-fallback';
			readonly reason: UReceiverUnsupportedReason;
			readonly missingFunctional: readonly MomentRequirement[];
			readonly traverse: 'full-explicit-suffix';
	  }
	| {
			readonly status: 'withheld';
			readonly reason: string;
			readonly issues: readonly ValidationIssue[];
	  };

export type UReceiverResult =
	| {
			readonly status: 'radiance';
			readonly valueKind: 'physical-measurement' | 'provisional';
			readonly output: UResponseOutput;
			readonly tags: readonly UContributionTag[];
			readonly addressKey: string;
			readonly leafId: string;
			readonly coverage: CoverageMask;
			readonly replayManifestKey: string;
	  }
	| {
			readonly status: 'explicit-fallback';
			readonly reason: UReceiverUnsupportedReason;
			readonly missingFunctional: readonly MomentRequirement[];
			readonly traverse: 'full-explicit-suffix';
	  }
	| {
			readonly status: 'withheld';
			readonly reason: string;
			readonly issues: readonly ValidationIssue[];
	  };

/**
 * The minimum Stage 3b obligations. Anything listed as deferred must go through
 * the explicit-fallback branch instead of a scalar/marginal surrogate.
 */
export const U_RECEIVER_MIN_STAGE_3B = freezeContract({
	contract: U_RECEIVER_CONTRACT_NAME,
	version: U_RECEIVER_CONTRACT_VERSION,
	requiredCapabilities: [
		'surface-address-side-frame-and-outgoing-hemisphere',
		'material-generation-frame-generation-and-leaf-binding',
		'rgb-monochromatic-or-coupled-spectral-basis',
		'exact-incoming-first-arrival-events-with-incident-projected-flux',
		'explicit-lambert-and-coupled-dielectric-diffuse-families',
		'tagged-nonnegative-radiance-with-coverage-and-replay-keys',
		'explicit-fallback-for-joint-sheen-replay-only-or-missing-functionals',
	],
	deferredToStage4: [
		'angular-bins',
		'low-rank-joint-kernels',
		'qualified-compression',
		'streamed-replay-only-store',
	],
} as const);
