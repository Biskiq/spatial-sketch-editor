/**
 * G4 Stage 2b · independent reconstruction controls.
 *
 * Controls are comparison baselines and documented negative controls, never a
 * second production authority: raw identity, a fixed uniform disk on the cell
 * graph, a clipped pointwise gather and progressive history-weighted KDE.
 * Progressive KDE uses one normalizer only (`delta-over-Z` divided by
 * cumulative emissions). A support-area change on the same fixed samples may
 * instead rescale the whole updated sum by the clipped-area ratio; the two
 * normalizers are never combined.
 */
import type { Point2 } from './chart-geometry';

export function diskCapArea(s: number, radiusM: number): number {
	const R = Math.max(0, radiusM);
	const x = Math.max(0, Math.min(R, Math.abs(s)));
	if (!(R > 0)) return 0;
	return R * R * Math.acos(Math.min(1, x / R)) - x * Math.sqrt(Math.max(0, R * R - x * x));
}

/** Support area of a uniform disk of radius R centred at (x, y) in the half-plane x >= 0. */
export function uniformHalfPlaneSupportArea(centerX: number, radiusM: number): number {
	const full = Math.PI * radiusM * radiusM;
	if (centerX >= radiusM) return full;
	if (centerX <= -radiusM) return 0;
	if (centerX < 0) return diskCapArea(-centerX, radiusM);
	return full - diskCapArea(centerX, radiusM);
}

export type ClippedGatherSample = {
	readonly point: Point2;
	readonly weight: number;
	readonly kernelSupportAreaM2: number;
};

/**
 * Clipped pointwise gather (normalized at the sample support):
 *   value(p) = Σ_i weight_i · 1(|x_i - p| ≤ R) / Z(x_i)
 * The half-plane witness exposes edge bias: integrated weight is 0.693… at
 * the edge, 1.122… at one radius and approaches 1 deep inside.
 */
export function evaluateClippedPointwiseGather(
	samples: readonly ClippedGatherSample[],
	queryPoint: Point2,
	radiusM: number,
): { readonly value: number; readonly includedSamples: number } {
	let value = 0;
	let included = 0;
	const radiusSquared = radiusM * radiusM;
	for (const sample of samples) {
		const dx = sample.point[0] - queryPoint[0];
		const dy = sample.point[1] - queryPoint[1];
		if (dx * dx + dy * dy > radiusSquared) continue;
		if (!(sample.kernelSupportAreaM2 > 0)) continue;
		value += sample.weight / sample.kernelSupportAreaM2;
		included++;
	}
	return { value, includedSamples: included };
}

/** Rescale an accumulated density when the clipped support area changes for the same samples. */
export function rescaleSupportChange(
	accumulatedDensity: number,
	previousSupportAreaM2: number,
	nextSupportAreaM2: number,
): number {
	if (!(previousSupportAreaM2 > 0) || !(nextSupportAreaM2 > 0)) return Number.NaN;
	return accumulatedDensity * (previousSupportAreaM2 / nextSupportAreaM2);
}

export type ProgressiveKdeSchedule = {
	/** Initial support area Z₀ in m². */
	readonly z0M2: number;
	/** Minimum (floor) support area Z_min in m². */
	readonly zMinM2: number;
	/** Reference cumulative root count N_ref. */
	readonly nRef: number;
};

export type ProgressiveKdeResult = {
	readonly estimate: number;
	readonly cumulativeRoots: number;
	readonly supportAreaM2: number;
	readonly radiusM: number;
	readonly subBatchCount: number;
	readonly emptyBatchCount: number;
	readonly cappedSubBatchCount: number;
	readonly evaluationInstants: readonly number[];
};

function validateSchedule(schedule: ProgressiveKdeSchedule): void {
	for (const [name, value] of [
		['z0M2', schedule.z0M2],
		['zMinM2', schedule.zMinM2],
		['nRef', schedule.nRef],
	] as const) {
		if (!Number.isFinite(value) || value <= 0)
			throw new Error(`Progressive KDE schedule ${name} must be positive and finite.`);
	}
}

function validateRoots(roots: number, label: string): void {
	if (!Number.isFinite(roots) || roots < 0)
		throw new Error(`Progressive KDE ${label} must be finite and nonnegative.`);
}

function supportAreaUnchecked(schedule: ProgressiveKdeSchedule, roots: number): number {
	return Math.max(schedule.zMinM2, schedule.z0M2 * (1 + roots / schedule.nRef) ** (-1 / 3));
}

export function progressiveSupportArea(schedule: ProgressiveKdeSchedule, roots: number): number {
	validateSchedule(schedule);
	validateRoots(roots, 'roots');
	return supportAreaUnchecked(schedule, roots);
}

export function evaluateFinalBandwidthKde(
	schedule: ProgressiveKdeSchedule,
	totalRoots: number,
	fluxInSupport: (radiusM: number, supportAreaM2: number) => number,
): { readonly estimate: number; readonly supportAreaM2: number; readonly radiusM: number } {
	const supportAreaM2 = progressiveSupportArea(schedule, totalRoots);
	const radiusM = Math.sqrt(supportAreaM2 / Math.PI);
	return {
		estimate: fluxInSupport(radiusM, supportAreaM2) / supportAreaM2,
		supportAreaM2,
		radiusM,
	};
}

/**
 * Progressive history-weighted KDE. Each capped sub-batch contributes
 * `(ΔE / N) · ΔΦ_support / Z(E_after)`, where `ΔΦ_support` is the true field
 * flux inside the kernel support at that evaluation instant. All emissions
 * count and empty batches still record their evaluation instant.
 */
export function runProgressiveKde(
	schedule: ProgressiveKdeSchedule,
	totalRoots: number,
	batches: readonly number[],
	fluxInSupport: (radiusM: number, supportAreaM2: number) => number,
	options: { readonly maxGrowthFraction?: number } = {},
): ProgressiveKdeResult {
	validateSchedule(schedule);
	validateRoots(totalRoots, 'totalRoots');
	const cap = options.maxGrowthFraction ?? 0.25;
	if (!Number.isFinite(cap) || cap <= 0)
		throw new Error('Progressive KDE maxGrowthFraction must be positive and finite.');
	if (!Array.isArray(batches)) throw new Error('Progressive KDE batches must be an array.');
	for (const batchRoots of batches) validateRoots(batchRoots, 'batch roots');
	const N = Math.max(1e-30, totalRoots);
	let cumulative = 0;
	let estimate = 0;
	let subBatchCount = 0;
	let emptyBatchCount = 0;
	let cappedSubBatchCount = 0;
	const evaluationInstants: number[] = [];
	for (const batchRoots of batches) {
		let remaining = Math.max(0, batchRoots);
		if (remaining <= 1e-15) {
			emptyBatchCount++;
			evaluationInstants.push(cumulative);
			continue;
		}
		while (remaining > 1e-15) {
			const maxStep = Math.max(1e-9, cap * (cumulative + schedule.nRef));
			const step = Math.min(remaining, maxStep);
			if (step < remaining - 1e-15) cappedSubBatchCount++;
			const after = cumulative + step;
			const z = supportAreaUnchecked(schedule, after);
			const r = Math.sqrt(z / Math.PI);
			estimate += (step / N) * (fluxInSupport(r, z) / z);
			cumulative = after;
			subBatchCount++;
			evaluationInstants.push(cumulative);
			remaining -= step;
		}
	}
	const finalSupport = supportAreaUnchecked(schedule, cumulative);
	return {
		estimate,
		cumulativeRoots: cumulative,
		supportAreaM2: finalSupport,
		radiusM: Math.sqrt(finalSupport / Math.PI),
		subBatchCount,
		emptyBatchCount,
		cappedSubBatchCount,
		evaluationInstants,
	};
}
