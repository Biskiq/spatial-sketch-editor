/**
 * G4 · minimum explicit U receiver contract types and constants.
 *
 * Stage 3b may add an exact-event U contribution at a receiver without
 * committing to Stage 4's adaptive angular or spectral representations. A query
 * names its leaf, snapshot, field/response/material/frame generations and a
 * point on the surface. The store carries an explicit covered support polygon
 * in chart coordinates; identity alone does not establish compatibility. The
 * query point must be contained in the support polygon, the snapshot and
 * generations must match, and covered support must be distinguished from
 * sampled zero and from unsupported queries. Each source is evaluated
 * separately and returned as an attributable contribution for gain
 * recombination; there is no inseparable multi-source aggregate.
 */
import type { Vec3 } from '../atmosphere/types';
import { freezeContract, type ValidationIssue } from './contract';
import type { MomentRequirement } from './response';
import type { CoverageState, SurfaceAddress } from './address';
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

export type UNormalizationStage = 'per-root-mass' | 'per-root-density' | 'per-area-density';

/** Discriminated incident payload. RGB events are linear triples, never one scalar. */
export type UIncidentPayload =
	| {
			readonly kind: 'linear-rgb';
			readonly value: readonly [number, number, number];
	  }
	| {
			readonly kind: 'monochromatic';
			readonly wavelengthNm: number;
			readonly value: number;
	  }
	| {
			readonly kind: 'coupled-spectral';
			readonly nodes: readonly { readonly wavelengthNm: number; readonly value: number }[];
	  };

/** One exact incoming directional first-arrival event. */
export type UExactEvent = {
	/** Unit direction from the receiver toward the preceding light-side vertex. */
	readonly incomingDirection: Vec3;
	/** Whether the incident payload is integrated over area (mass) or sampled density. */
	readonly measure: UMeasure;
	/**
	 * Incident payload already carrying the projected flux of the arriving
	 * particle. Do not multiply by another cosine at the receiver.
	 */
	readonly incident: UIncidentPayload;
	readonly spectralWeight: number;
	readonly normalizationStage: UNormalizationStage;
	readonly sourceId: string;
	readonly historyId: string;
	/** Unique observation identity within one source and response term. */
	readonly eventId: string;
	/** Root/draw identity joinable to the source plan, root and replay manifest. */
	readonly rootKey: string;
	readonly eventFamily: UResponseFamily;
};

export function uIncidentIsZero(payload: UIncidentPayload): boolean {
	if (!payload || typeof payload !== 'object') return false;
	if (payload.kind === 'linear-rgb')
		return Array.isArray(payload.value) && payload.value.every((entry) => entry === 0);
	if (payload.kind === 'monochromatic') return payload.value === 0;
	return (
		Array.isArray(payload.nodes) &&
		payload.nodes.every((node) => node !== null && typeof node === 'object' && node.value === 0)
	);
}

export function uIncidentIsPositive(payload: UIncidentPayload): boolean {
	if (!payload || typeof payload !== 'object') return false;
	if (payload.kind === 'linear-rgb')
		return Array.isArray(payload.value) && payload.value.some((entry) => entry > 0);
	if (payload.kind === 'monochromatic') return payload.value > 0;
	return (
		Array.isArray(payload.nodes) &&
		payload.nodes.some((node) => node !== null && typeof node === 'object' && node.value > 0)
	);
}

/** A point in a support chart: (u,v) for s1-chart or (b0,b1) for barycentric. */
export type UChartPoint = {
	readonly s: number;
	readonly t: number;
};

export type UReceiverSupportRegion =
	| {
			readonly kind: 's1-chart-polygon';
			readonly chartId: string;
			readonly vertices: readonly UChartPoint[];
	  }
	| {
			readonly kind: 'triangle-barycentric-polygon';
			/** Original triangle identity; barycentric coordinates are not cross-triangle safe. */
			readonly activeRange: number;
			/** Implicit single-material group uses the lossless sentinel -1. */
			readonly group: number;
			readonly triangle: number;
			readonly vertices: readonly UChartPoint[];
	  };

/** Supported leaf region with explicit coverage and generation identity. */
export type UReceiverSupport = {
	readonly leafId: string;
	readonly snapshotKey: string;
	readonly fieldGeneration: string;
	readonly responseGeneration: string;
	readonly materialGeneration: string;
	readonly frameGeneration: string;
	readonly coverage: CoverageState;
	readonly areaM2: number;
	readonly supportErrorM2: number;
	readonly region: UReceiverSupportRegion;
};

export type UReceiverQuery = {
	readonly contract: typeof U_RECEIVER_CONTRACT_NAME;
	readonly version: typeof U_RECEIVER_CONTRACT_VERSION;
	readonly address: SurfaceAddress;
	readonly leafId: string;
	readonly snapshotKey: string;
	readonly fieldGeneration: string;
	readonly responseGeneration: string;
	readonly materialGeneration: string;
	readonly frameGeneration: string;
	readonly outgoingDirection: Vec3;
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
	readonly snapshotKey: string;
	readonly fieldGeneration: string;
	readonly responseGeneration: string;
	readonly materialGeneration: string;
	readonly frameGeneration: string;
	readonly support: UReceiverSupport;
	readonly spectral: SpectralModel;
	readonly units: FieldUnits;
	readonly families: readonly UResponseFamily[];
	/** Sources the store is responsible for; a null query filter means all of them. */
	readonly activeSourceIds: readonly string[];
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

/** Per-source kernel; the evaluator never asks for a multi-source aggregate. */
export type UResponseKernel = (
	sourceId: string,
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
	| 'evidence-unavailable'
	| 'support-mismatch'
	| 'kernel-unavailable';

export type UContributionTag = {
	readonly owner: 'g4-u';
	readonly family: UResponseFamily;
	readonly sourceId: string;
	readonly valueKind: 'physical-measurement' | 'provisional';
};

export type UReceiverContribution = {
	readonly sourceId: string;
	readonly output: UResponseOutput;
	readonly tag: UContributionTag;
};

export type UReceiverDecision =
	| {
			readonly status: 'evaluate';
			readonly events: readonly UExactEvent[];
			readonly valueKind: 'physical-measurement' | 'provisional';
	  }
	| {
			readonly status: 'sampled-zero';
			readonly zeroKind: 'sampled-zero';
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
			readonly contributions: readonly UReceiverContribution[];
			readonly addressKey: string;
			readonly leafId: string;
			readonly coverage: CoverageMask;
			readonly replayManifestKey: string;
	  }
	| {
			readonly status: 'sampled-zero';
			readonly zeroKind: 'sampled-zero';
			readonly valueKind: 'physical-measurement' | 'provisional';
			readonly contributions: readonly UReceiverContribution[];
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
		'query-leaf-snapshot-and-generation-containment-in-support-polygon',
		'explicit-sampled-zero-versus-missing-evidence-and-unsupported-fallback',
		'rgb-monochromatic-or-coupled-spectral-basis',
		'exact-incoming-first-arrival-events-with-incident-projected-flux',
		'explicit-lambert-and-coupled-dielectric-diffuse-families',
		'separately-attributable-per-source-contributions-for-gain-recombination',
		'explicit-fallback-for-joint-sheen-replay-only-or-missing-functionals',
	],
	deferredToStage4: [
		'angular-bins',
		'low-rank-joint-kernels',
		'qualified-compression',
		'streamed-replay-only-store',
	],
} as const);
