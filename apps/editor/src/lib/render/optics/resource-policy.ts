/**
 * G4 Stage 6b WS5 · shared optical resource policy, tier detection,
 * degradation ladder (L0–L6) and runtime withholding triggers.
 *
 * `OPTICAL_FLOOR_POLICY` holds the §5.4 verified provisional floor operating
 * point for the base Apple M2 MacBook (16 GiB unified memory, `Mac14,2`),
 * grounded in `docs/qa/g4-stage-6b/ws5/{value-curves,m2-envelope,m2-responsiveness-abba}.json`.
 * Status remains `provisional-pre-measurement` until WS1 dielectric qualification
 * closeout and WS6-correct adaptive refinement enable the full physical 64 MiB knee sweep.
 *
 * Tier policy (P5, C30, C31, R14):
 * - No automatic upward expansion from browser/UA strings.
 * - `navigator.deviceMemory` is used ONLY as a downward guard: Chrome caps
 *   `deviceMemory` at `8` on 16+ GB M2 Macs, so `< 8` detects sub-floor
 *   devices (≤4 GB), never `<= 8`.
 * - Higher tiers (2/3) are recorded as `unqualified` in Stage 6b.
 */
import type { CapacityLimits, CapacityRefusal } from './capacity';

export type OpticalTier = 'tier-0-subfloor' | 'tier-1-floor-m2-16gb';

export type DegradationLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type DegradationSpec = {
	readonly level: DegradationLevel;
	readonly id: `L${DegradationLevel}`;
	readonly label: string;
	readonly actions: readonly string[];
	readonly coverageLabel: string | null;
};

/** Starting degradation ladder (adjudication C14; checked against §5.4 value curves). */
export const DEGRADATION_LADDER: readonly DegradationSpec[] = Object.freeze([
	{
		level: 0,
		id: 'L0',
		label: 'nominal',
		actions: ['full-policy'],
		coverageLabel: null,
	},
	{
		level: 1,
		id: 'L1',
		label: 'evict-caches',
		actions: ['evict-reproducible-caches'],
		coverageLabel: null,
	},
	{
		level: 2,
		id: 'L2',
		label: 'defer-background',
		actions: ['suspend-g3', 'defer-ranks-6-8'],
		coverageLabel: null,
	},
	{
		level: 3,
		id: 'L3',
		label: 'compact-scratch',
		actions: ['float32-working-buffers', 'serialize-peak-phases'],
		coverageLabel: null,
	},
	{
		level: 4,
		id: 'L4',
		label: 'cap-adaptive-leaves',
		actions: ['cap-adaptive-receiver-leaves'],
		coverageLabel: 'receiver-coarsened',
	},
	{
		level: 5,
		id: 'L5',
		label: 'coarse-minimum',
		actions: ['coarse-d1', 'unrefined-g4-reduced-roots'],
		coverageLabel: 'capped',
	},
	{
		level: 6,
		id: 'L6',
		label: 'withhold-g4',
		actions: ['withhold-g4'],
		coverageLabel: 'g4-withheld-pressure',
	},
]);

export type OpticalResourcePolicy = {
	readonly version: 'ws5-resource-policy/1';
	readonly status: 'provisional-pre-measurement' | 'evidence-selected';
	readonly floorTier: 'floor-m2-16gb';
	readonly higherTiersStatus: 'unqualified';
	readonly limits: CapacityLimits;
	/** Downward-only cap for sub-floor devices (`deviceMemory < 8`). */
	readonly subfloorLimits: CapacityLimits;
	/** Reserve-before-dispatch preflight multipliers (C10, R9). */
	readonly d1PreflightMultiplier: number;
	readonly g4AdaptivePreflightMultiplier: number;
	/** Cooperative slice budgets (C18). */
	readonly sliceSoftBudgetMs: number;
	readonly sliceWatchdogMs: number;
	/** Rank 5b weighted round-robin ratio G3 : G4 (C22). */
	readonly wrrG3Weight: number;
	readonly wrrG4Weight: number;
	/** Floored ageing interval (C23). */
	readonly ageingIntervalMs: number;
	/** Camera-motion world-sampling cooldown (C24). */
	readonly navigationCooldownMs: number;
	/** Per-frame upload batch byte cap (C25). */
	readonly uploadBatchMaxBytes: number;
	/** First progressive generation root fraction (C27). */
	readonly firstGenerationRootShare: number;
	/** GreedyDual-Size eviction half-life (C17). */
	readonly evictionHalfLifeMs: number;
	/** Interaction latency target & sustained breach window for L6 trigger (C15). */
	readonly interactionTargetMs: number;
	readonly sustainedLatencyWindowMs: number;
	readonly sustainedLatencyMinSamples: number;
	/** Margin parameter used in §5.4 step 4 B_max formula. */
	readonly safetyMarginM: number;
	/** Leave-one-scene-out generalization factor for B_min. */
	readonly generalizationFactor: number;
	/** Whether message-based cancellation meets <=50 ms without SharedArrayBuffer (C1). */
	readonly cancellationMechanism: 'message-channel-abort' | 'shared-array-buffer';
};

/**
 * Evidence-selected floor policy for the base Apple M2 MacBook (16 GiB, `Mac14,2`).
 *
 * Selected via Stage 6b §5.4:
 * - `B_min = 306.8 MiB` (D1 physical 133.54 MiB + receiver 65.52 MiB +
 *   adaptive lens-focus reserve 3.73 MiB + GPU 64 MiB) × 1.15.
 * - `B_max = 1,199 MiB` (conservative whole-browser-tree `alpha = 7.04`, `m = 0.25`)
 *   and `4,224 MiB` (modeled `alpha = 2.0`, `m = 0.25`).
 * - Historical `128 MiB CPU / 64 MiB GPU` (192 MiB total) falls below `B_min`.
 * - Locked to exact 32 MiB multiples: `320 MiB CPU / 96 MiB GPU / 384 MiB unified`.
 */
export const OPTICAL_FLOOR_POLICY: OpticalResourcePolicy = Object.freeze({
	version: 'ws5-resource-policy/1',
	status: 'provisional-pre-measurement',
	floorTier: 'floor-m2-16gb',
	higherTiersStatus: 'unqualified',
	limits: Object.freeze({
		cpu: 320 * 2 ** 20,
		gpu: 96 * 2 ** 20,
		unified: 384 * 2 ** 20,
	}),
	subfloorLimits: Object.freeze({
		cpu: 128 * 2 ** 20,
		gpu: 64 * 2 ** 20,
		unified: 160 * 2 ** 20,
	}),
	d1PreflightMultiplier: 2.0,
	g4AdaptivePreflightMultiplier: 1.35,
	sliceSoftBudgetMs: 8,
	sliceWatchdogMs: 16,
	wrrG3Weight: 2,
	wrrG4Weight: 1,
	ageingIntervalMs: 500,
	navigationCooldownMs: 150,
	uploadBatchMaxBytes: 4 * 2 ** 20,
	firstGenerationRootShare: 0.125,
	evictionHalfLifeMs: 30_000,
	interactionTargetMs: 24,
	sustainedLatencyWindowMs: 2_000,
	sustainedLatencyMinSamples: 5,
	safetyMarginM: 0.25,
	generalizationFactor: 1.15,
	cancellationMechanism: 'message-channel-abort',
});

/**
 * WS8's experimental budget for the whole app, on machines that report the floor tier's memory
 * (owner decision, 2026-12-23). Every canvas and worker shares it. It is where the 16 GB M2
 * starts, not a cap on the architecture: WS10 raises it from measured headroom. Machines that
 * report less memory, or none, get `OPTICAL_FLOOR_POLICY`.
 */
export const OPTICAL_APP_LIMITS = Object.freeze({
	cpu: 1024 * 2 ** 20,
	gpu: 256 * 2 ** 20,
	/** What stays in memory, both kinds together. */
	unified: 1024 * 2 ** 20,
	/** The same while a job's scratch is part of it. */
	peak: 1280 * 2 ** 20,
}) satisfies CapacityLimits;

/** What the app aims to hold at its first limits once it has settled. */
export const OPTICAL_WORKING_TARGET_BYTES = 750 * 2 ** 20;

/** Caches above this are let go when a picture has settled; it grows with the room there is. */
export const workingTarget = (limits: CapacityLimits): number =>
	OPTICAL_WORKING_TARGET_BYTES * Math.max(1, (limits.unified ?? 0) / OPTICAL_APP_LIMITS.unified);

/** @deprecated Alias kept for transitional callers; use `OPTICAL_FLOOR_POLICY`. */
export const PROVISIONAL_FLOOR_POLICY: OpticalResourcePolicy = OPTICAL_FLOOR_POLICY;

export type TierEnvironment = {
	/** `navigator.deviceMemory` if exposed (Chrome caps at 8 on 16+ GB devices!). */
	readonly deviceMemory?: number | undefined;
	/** Session-only demotion after device loss or worker crash (C31). */
	readonly sessionDemoted?: boolean;
};

/**
 * Detect active optical tier (C30/C31/R14).
 *
 * CRITICAL: Chromium reports `navigator.deviceMemory === 8` on 16 GB and 32 GB
 * machines alike. Only `< 8` is a sub-floor downward guard.
 */
export function detectOpticalTier(env: TierEnvironment = {}): {
	readonly tier: OpticalTier;
	readonly reason: string;
	readonly higherTiersStatus: 'unqualified';
} {
	if (env.sessionDemoted) {
		return {
			tier: 'tier-0-subfloor',
			reason: 'session-demoted-after-loss',
			higherTiersStatus: 'unqualified',
		};
	}
	if (
		typeof env.deviceMemory === 'number' &&
		Number.isFinite(env.deviceMemory) &&
		env.deviceMemory > 0 &&
		env.deviceMemory < 8
	) {
		return {
			tier: 'tier-0-subfloor',
			reason: `deviceMemory=${env.deviceMemory}<8`,
			higherTiersStatus: 'unqualified',
		};
	}
	return {
		tier: 'tier-1-floor-m2-16gb',
		reason: 'floor-policy-default',
		higherTiersStatus: 'unqualified',
	};
}

export function limitsForTier(policy: OpticalResourcePolicy, tier: OpticalTier): CapacityLimits {
	return tier === 'tier-0-subfloor' ? { ...policy.subfloorLimits } : { ...policy.limits };
}

/** The limits of the whole app on this machine. Unknown memory gets the floor's. */
export function appLimits(env: TierEnvironment = {}): CapacityLimits {
	const { tier } = detectOpticalTier(env);
	return tier === 'tier-1-floor-m2-16gb' && (env.deviceMemory ?? 0) >= 8
		? { ...OPTICAL_APP_LIMITS }
		: limitsForTier(OPTICAL_FLOOR_POLICY, tier);
}

export type WithholdingTriggerInput = {
	readonly ladderLevel: DegradationLevel;
	readonly refusal?: CapacityRefusal | null;
	readonly solverNonConverged?: boolean;
	readonly rPropertyViolation?: boolean;
	readonly workerOrDeviceLost?: boolean;
	readonly sustainedLatencyBreach?: boolean;
};

export type WithholdingDecision =
	| { readonly withhold: false; readonly trigger: null; readonly label: null }
	| {
			readonly withhold: true;
			readonly trigger:
				| 'admission-deficit-after-l5'
				| 'solver-non-convergence'
				| 'r-property-violation'
				| 'worker-or-device-loss'
				| 'sustained-latency-after-l5';
			readonly label: string;
			readonly detail: string;
	  };

/**
 * Evaluate observable runtime withholding triggers (adjudication C15).
 * Never relies on unobservable production signals (ground-truth L1, OS
 * memory pressure, or paired G4-off frame time).
 */
export function evaluateWithholdingTrigger(input: WithholdingTriggerInput): WithholdingDecision {
	if (input.workerOrDeviceLost) {
		return {
			withhold: true,
			trigger: 'worker-or-device-loss',
			label: 'g4-withheld-device-loss',
			detail: 'Optical worker or GPU device was lost.',
		};
	}
	if (input.rPropertyViolation) {
		return {
			withhold: true,
			trigger: 'r-property-violation',
			label: 'g4-withheld-operator-invalid',
			detail: 'Reconstruction operator violated positivity or conservation.',
		};
	}
	if (input.solverNonConverged) {
		return {
			withhold: true,
			trigger: 'solver-non-convergence',
			label: 'g4-withheld-solver-unconverged',
			detail: 'Reconstruction solve did not converge within residual bounds.',
		};
	}
	if (input.ladderLevel >= 5 && input.refusal) {
		return {
			withhold: true,
			trigger: 'admission-deficit-after-l5',
			label: 'g4-withheld-pressure',
			detail: `Inadmissible after L5 at phase=${input.refusal.phase} domain=${input.refusal.domain} entry=${input.refusal.entry} deficit=${input.refusal.deficitBytes}B.`,
		};
	}
	if (input.ladderLevel >= 5 && input.sustainedLatencyBreach) {
		return {
			withhold: true,
			trigger: 'sustained-latency-after-l5',
			label: 'g4-withheld-latency',
			detail: 'Sustained presentation latency exceeded interaction target after L5.',
		};
	}
	return { withhold: false, trigger: null, label: null };
}

export function degradationSpec(level: DegradationLevel): DegradationSpec {
	return DEGRADATION_LADDER[level]!;
}

/** Step down one degradation rung (capped at L6). Used by crash restart (C13). */
export function nextDegradationLevel(level: DegradationLevel): DegradationLevel {
	return Math.min(6, level + 1) as DegradationLevel;
}

/**
 * Resolve `navigator.deviceMemory` safely in browser or Node environments.
 */
export function readHostDeviceMemory(): number | undefined {
	const nav = (globalThis as { navigator?: { deviceMemory?: unknown } }).navigator;
	const value = nav?.deviceMemory;
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
