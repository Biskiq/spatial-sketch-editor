/**
 * D3 · Correlated differences on the primary receiver domain.
 *
 * The primary domain is the cosine (or guided) hemisphere at a stable receiver
 * key. A retained *independent baseline* stores the old scene's contribution and
 * the proposal weight for every retained direction. After an edit, three
 * disjoint direction groups are selected from that baseline:
 *
 *   B — the baseline mean: old contributions only, no new trace;
 *   P — the pilot: new traces, used only to decide;
 *   K — production: new traces, disjoint from B and P, used only if admitted.
 *
 *   E_new = mean_B(c_old) + mean_K(c_new − c_old)
 *
 * B, P and K are disjoint, so the baseline mean is independent of every new
 * trace and the delta mean. (A fixed subset of the baseline mean is not
 * independent of that mean; this implementation does not do that.) The exact
 * variance under independent groups is
 *
 *   Var = Var_old(B)/|B| + Var_delta(K)/|K|
 *
 * with the baseline uncertainty included. The competitor is the current fresh
 * gather row, `Var_new/N`. The pilot estimates `Var_delta` on P; production
 * re-estimates it on K and refuses if the realised variance is worse. The audit
 * group is a separate fresh sample on the current scene with its own random
 * seed; it never enters the estimate and rejects a paired value outside a 4σ
 * interval.
 *
 * Cost is measured in **ray work** and in milliseconds. The paired estimator's
 * work includes the retained baseline rays, the pilot, production and the audit;
 * the fresh comparator is its full row. A paired estimator is used only when both
 * its variance and its variance × work are lower than the fresh row. The result
 * is allowed to lose: D1's retained full-sample row is itself a matched
 * estimator. A discretized D1 solution is never a path-integral baseline.
 *
 * Fog is reconstructed on every ray. A hit contribution is multiplied by the
 * Beer transmittance along that segment; escape radiance is evaluated with the
 * origin, so the sky field's own fog factor is applied exactly once. Stored
 * baselines already include both factors.
 */
import type { OpticalScene } from '../optics/scene';
import { classify, castRay, type CastWork, type PatchSet } from './exchange';
import { gatherRays } from './gather';
import type { Vec3 } from '../atmosphere/types';
import { ESCAPE, type Rgb } from './types';
import { fogDepth, type Fog } from '../weather/bounds';

const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

const CHANNELS = 3;

export type PairedRow = {
	key: string;
	cast: number;
	target: Int32Array;
	distance: Float32Array;
	origin: Float32Array;
	direction: Float32Array;
	transmission: Float32Array;
	weight: Float32Array;
};

export type PairedBaseline = {
	key: string;
	/** Proposal key of the retained gather row. A changed proposal invalidates it. */
	proposal: string;
	directions: Float32Array;
	/** Estimator weight of every retained direction (the CRN weight). */
	weight: Float32Array;
	/** Retained contribution per direction and component (each N × 3, fog included). */
	sky: Float32Array;
	first: Float32Array;
	rest: Float32Array;
	count: number;
	generation: number;
	mediumKey: string;
	published: number;
	/** Share of the preparation cost that produced this baseline, ms. */
	milliseconds: number;
	bytes: number;
};

export type PairedStore = {
	baselines: Map<string, PairedBaseline>;
	bytes: number;
	limitBytes: number;
	evicted: number;
};

export function emptyPairedStore(limitBytes: number): PairedStore {
	return { baselines: new Map(), bytes: 0, limitBytes: Math.max(0, limitBytes), evicted: 0 };
}

export type PairedWork = {
	mode: 'off' | 'auto' | 'force';
	eligible: number;
	evaluated: number;
	paired: number;
	fresh: number;
	declined: number;
	pilotRays: number;
	productionRays: number;
	auditRays: number;
	baselineRays: number;
	baselineBytes: number;
	evicted: number;
	pilotMilliseconds: number;
	productionMilliseconds: number;
	auditMilliseconds: number;
	milliseconds: number;
	/** Measured paired/fresh variance ratio over evaluated receivers. */
	varianceRatio: number;
	/** Paired/fresh variance × work ratio over evaluated receivers. */
	varianceCostRatio: number;
	/** Paired/fresh variance × measured-millisecond ratio over evaluated receivers. */
	timeCostRatio: number;
	/** Last audit z score (total luminance) and whether it rejected the estimate. */
	auditZ: number;
	auditRejected: number;
	reasons: string[];
};

export function newPairedWork(): PairedWork {
	return {
		mode: 'off',
		eligible: 0,
		evaluated: 0,
		paired: 0,
		fresh: 0,
		declined: 0,
		pilotRays: 0,
		productionRays: 0,
		auditRays: 0,
		baselineRays: 0,
		baselineBytes: 0,
		evicted: 0,
		pilotMilliseconds: 0,
		productionMilliseconds: 0,
		auditMilliseconds: 0,
		milliseconds: 0,
		varianceRatio: 1,
		varianceCostRatio: 1,
		timeCostRatio: 1,
		auditZ: 0,
		auditRejected: 0,
		reasons: [],
	};
}

const fogFactor = (fog: Fog, origin: Vec3, direction: Vec3, distance: number) =>
	fog?.length ? Math.exp(-fogDepth(fog, origin, direction, distance)) : 1;

function contribution(
	row: PairedRow,
	k: number,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
): { sky: Rgb; first: Rgb; rest: Rgb } {
	const target = row.target[k]!;
	const origin: Vec3 = [row.origin[k * 3]!, row.origin[k * 3 + 1]!, row.origin[k * 3 + 2]!];
	const direction: Vec3 = [
		row.direction[k * 3]!,
		row.direction[k * 3 + 1]!,
		row.direction[k * 3 + 2]!,
	];
	const w = row.weight[k]!;
	if (target === ESCAPE) {
		const L = radiance(direction, origin);
		return {
			sky: [
				Math.PI * row.transmission[k * 3]! * L[0] * w,
				Math.PI * row.transmission[k * 3 + 1]! * L[1] * w,
				Math.PI * row.transmission[k * 3 + 2]! * L[2] * w,
			],
			first: [0, 0, 0],
			rest: [0, 0, 0],
		};
	}
	if (target >= 0) {
		const t = fogFactor(fog, origin, direction, row.distance[k]!);
		return {
			sky: [0, 0, 0],
			first: [
				first[target * 3]! * w * t,
				first[target * 3 + 1]! * w * t,
				first[target * 3 + 2]! * w * t,
			],
			rest: [
				rest[target * 3]! * w * t,
				rest[target * 3 + 1]! * w * t,
				rest[target * 3 + 2]! * w * t,
			],
		};
	}
	return { sky: [0, 0, 0], first: [0, 0, 0], rest: [0, 0, 0] };
}

/**
 * Build baselines from the committed gather rows and the frozen solution. A
 * value is admitted only when it is finite. Existing baselines for the same key
 * are replaced; the oldest publication is evicted until the byte cap holds,
 * including a single oversized baseline.
 */
export function recordBaselines(
	store: PairedStore,
	rows: Iterable<{ row: PairedRow }>,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
	generation: number,
	mediumKey: string,
	proposal: string,
	preparationMilliseconds: number,
): void {
	const entries = [...rows];
	const share = entries.length > 0 ? preparationMilliseconds / entries.length : 0;
	for (const { row } of entries) {
		if (row.cast < 2) continue;
		const n = row.cast;
		const directions = new Float32Array(n * 3);
		const weight = new Float32Array(n);
		const sky = new Float32Array(n * CHANNELS);
		const one = new Float32Array(n * CHANNELS);
		const remaining = new Float32Array(n * CHANNELS);
		let valid = true;
		for (let k = 0; k < n && valid; k++) {
			const value = contribution(row, k, first, rest, radiance, fog);
			weight[k] = row.weight[k]!;
			for (let c = 0; c < 3; c++) {
				directions[k * 3 + c] = row.direction[k * 3 + c]!;
				sky[k * 3 + c] = value.sky[c]!;
				one[k * 3 + c] = value.first[c]!;
				remaining[k * 3 + c] = value.rest[c]!;
			}
			const total =
				value.sky[0] +
				value.sky[1] +
				value.sky[2] +
				value.first[0] +
				value.first[1] +
				value.first[2] +
				value.rest[0] +
				value.rest[1] +
				value.rest[2];
			if (!Number.isFinite(total)) valid = false;
		}
		if (!valid) continue;
		const baseline: PairedBaseline = {
			key: row.key,
			proposal,
			directions,
			weight,
			sky,
			first: one,
			rest: remaining,
			count: n,
			generation,
			mediumKey,
			published: generation,
			milliseconds: share,
			bytes:
				directions.byteLength +
				weight.byteLength +
				sky.byteLength +
				one.byteLength +
				remaining.byteLength,
		};
		const previous = store.baselines.get(row.key);
		if (previous) store.bytes -= previous.bytes;
		store.baselines.set(row.key, baseline);
		store.bytes += baseline.bytes;
	}
	while (store.bytes > store.limitBytes && store.baselines.size > 0) {
		let oldest: PairedBaseline | null = null;
		for (const baseline of store.baselines.values())
			if (!oldest || baseline.published < oldest.published) oldest = baseline;
		if (!oldest) break;
		store.baselines.delete(oldest.key);
		store.bytes -= oldest.bytes;
		store.evicted++;
	}
}

export type PairedGroup = {
	indices: Int32Array;
	old: { sky: Float64Array; first: Float64Array; rest: Float64Array };
	next: { sky: Float64Array; first: Float64Array; rest: Float64Array };
};

export type PairedPilot = {
	key: string;
	baselineIndices: Int32Array;
	pilotIndices: Int32Array;
	productionIndices: Int32Array;
	pilot: PairedGroup;
};

export function partitionDirections(n: number, pilot: number, production: number) {
	return groups(n, pilot, production);
}

function groups(n: number, pilot: number, production: number) {
	if (n < 8) return null;
	const p: number[] = [];
	const k: number[] = [];
	for (let i = 0; i < n && p.length < Math.min(pilot, n); i += 4) p.push(i);
	for (let i = 1; i < n && k.length < Math.min(production, n); i += 4) k.push(i);
	const used = new Set([...p, ...k]);
	const b: number[] = [];
	for (let i = 0; i < n; i++) if (!used.has(i)) b.push(i);
	if (p.length < 2 || k.length < 2 || b.length < 2) return null;
	return {
		baselineIndices: Int32Array.from(b),
		pilotIndices: Int32Array.from(p),
		productionIndices: Int32Array.from(k),
	};
}

function trace(
	scene: OpticalScene,
	set: PatchSet,
	receiver: { position: Vec3; normal: Vec3 },
	baseline: PairedBaseline,
	indices: Int32Array,
	offset: number,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
	work: CastWork,
): PairedGroup | null {
	const n = indices.length;
	const old = {
		sky: new Float64Array(n * CHANNELS),
		first: new Float64Array(n * CHANNELS),
		rest: new Float64Array(n * CHANNELS),
	};
	const next = {
		sky: new Float64Array(n * CHANNELS),
		first: new Float64Array(n * CHANNELS),
		rest: new Float64Array(n * CHANNELS),
	};
	const origin: Vec3 = [
		receiver.position[0] + receiver.normal[0] * offset,
		receiver.position[1] + receiver.normal[1] * offset,
		receiver.position[2] + receiver.normal[2] * offset,
	];
	for (let i = 0; i < n; i++) {
		const k = indices[i]!;
		for (let c = 0; c < 3; c++) {
			old.sky[i * 3 + c] = baseline.sky[k * 3 + c]!;
			old.first[i * 3 + c] = baseline.first[k * 3 + c]!;
			old.rest[i * 3 + c] = baseline.rest[k * 3 + c]!;
		}
		const d: Vec3 = [
			baseline.directions[k * 3]!,
			baseline.directions[k * 3 + 1]!,
			baseline.directions[k * 3 + 2]!,
		];
		const hit = classify(set, castRay(scene, origin, d, work));
		const w = baseline.weight[k]!;
		if (hit.target === ESCAPE) {
			const L = radiance(d, origin);
			for (let c = 0; c < 3; c++) next.sky[i * 3 + c] = Math.PI * hit.transmission[c]! * L[c]! * w;
		} else if (hit.target >= 0) {
			const t = fogFactor(fog, origin, d, hit.distance);
			for (let c = 0; c < 3; c++) {
				next.first[i * 3 + c] = first[hit.target * 3 + c]! * w * t;
				next.rest[i * 3 + c] = rest[hit.target * 3 + c]! * w * t;
			}
		}
	}
	return { indices, old, next };
}

/** Trace the pilot only. Production directions are not touched until admitted. */
export function tracePilot(
	scene: OpticalScene,
	set: PatchSet,
	receiver: { position: Vec3; normal: Vec3 },
	baseline: PairedBaseline,
	pilotRays: number,
	productionRays: number,
	offset: number,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
	work: CastWork,
): PairedPilot | null {
	const split = groups(baseline.count, pilotRays, productionRays);
	if (!split) return null;
	const pilot = trace(
		scene,
		set,
		receiver,
		baseline,
		split.pilotIndices,
		offset,
		first,
		rest,
		radiance,
		fog,
		work,
	);
	if (!pilot) return null;
	return { key: baseline.key, ...split, pilot };
}

/** Trace the production directions chosen by the frozen pilot decision. */
export function traceProduction(
	scene: OpticalScene,
	set: PatchSet,
	receiver: { position: Vec3; normal: Vec3 },
	baseline: PairedBaseline,
	pilot: PairedPilot,
	offset: number,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
	work: CastWork,
) {
	return trace(
		scene,
		set,
		receiver,
		baseline,
		pilot.productionIndices,
		offset,
		first,
		rest,
		radiance,
		fog,
		work,
	);
}

/** Sample variance of scalar luminance samples. */
function pooled(values: Float64Array) {
	const n = values.length;
	if (n < 2) return 0;
	let mean = 0;
	for (let i = 0; i < n; i++) mean += values[i]!;
	mean /= n;
	let sum = 0;
	for (let i = 0; i < n; i++) sum += (values[i]! - mean) ** 2;
	return sum / (n - 1);
}

function luma(
	component: {
		sky: Float32Array | Float64Array;
		first: Float32Array | Float64Array;
		rest: Float32Array | Float64Array;
	},
	k: number,
) {
	return luminance([
		component.sky[k * 3]! + component.first[k * 3]! + component.rest[k * 3]!,
		component.sky[k * 3 + 1]! + component.first[k * 3 + 1]! + component.rest[k * 3 + 1]!,
		component.sky[k * 3 + 2]! + component.first[k * 3 + 2]! + component.rest[k * 3 + 2]!,
	] as Rgb);
}

function totals(
	component: {
		sky: Float32Array | Float64Array;
		first: Float32Array | Float64Array;
		rest: Float32Array | Float64Array;
	},
	indices: Int32Array,
) {
	const out = new Float64Array(indices.length);
	for (let i = 0; i < indices.length; i++) out[i] = luma(component, indices[i]!);
	return out;
}

function deltaTotals(pilot: PairedGroup) {
	const out = new Float64Array(pilot.indices.length);
	for (let i = 0; i < pilot.indices.length; i++) out[i] = luma(pilot.next, i) - luma(pilot.old, i);
	return out;
}

/** Single-sample variance of one fresh row's complete contribution. */
export function contributionVariance(
	row: PairedRow,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
) {
	const values = new Float64Array(row.cast);
	for (let k = 0; k < row.cast; k++) {
		const value = contribution(row, k, first, rest, radiance, fog);
		values[k] = luminance([
			value.sky[0] + value.first[0] + value.rest[0],
			value.sky[1] + value.first[1] + value.rest[1],
			value.sky[2] + value.first[2] + value.rest[2],
		] as Rgb);
	}
	return pooled(values);
}

export type PairedDecision = {
	profitable: boolean;
	reason: string;
	pairedVariance: number;
	/** Fresh mean variance Var_new/N. */
	retainedVariance: number;
	pairedWork: number;
	freshWork: number;
	varianceCostRatio: number;
	timeCostRatio: number;
};

/**
 * Compare the paired estimator with the current fresh row at equal work. The
 * pilot supplies the delta variance; production supplies its own estimate later.
 */
export function decidePaired(
	baseline: PairedBaseline,
	pilot: PairedPilot,
	freshVariance: number,
	freshCount: number,
	auditRays: number,
	pilotMilliseconds: number,
	freshMilliseconds: number,
	target: number,
): PairedDecision {
	const b = pilot.baselineIndices.length;
	const p = pilot.pilotIndices.length;
	const k = pilot.productionIndices.length;
	const n = Math.max(1, freshCount);
	const empty: PairedDecision = {
		profitable: false,
		reason: 'pilot-too-small',
		pairedVariance: 0,
		retainedVariance: 0,
		pairedWork: 0,
		freshWork: n,
		varianceCostRatio: Infinity,
		timeCostRatio: Infinity,
	};
	if (b < 2 || p < 2 || k < 2 || baseline.count < 8) return empty;
	const oldB = totals(baseline, pilot.baselineIndices);
	const varianceOld = pooled(oldB);
	const varianceDiff = pooled(deltaTotals(pilot.pilot));
	const pairedVariance = varianceOld / b + varianceDiff / k;
	const freshMean = freshVariance / n;
	const pairedWork = b + p + k + Math.max(0, auditRays);
	const varianceCostRatio =
		freshMean > 0 ? (pairedVariance * pairedWork) / (freshMean * n) : Infinity;
	// Measured preparation is the stored baseline share plus the pilot. The
	// production/audit forecast uses the pilot's measured per-ray rate.
	const rate = p > 0 ? pilotMilliseconds / p : 0;
	const pairedMilliseconds =
		baseline.milliseconds + pilotMilliseconds + (k + Math.max(0, auditRays)) * rate;
	const freshMs = Math.max(1e-9, freshMilliseconds);
	const timeCostRatio =
		freshMean > 0 ? (pairedVariance * pairedMilliseconds) / (freshMean * freshMs) : Infinity;
	const decision: PairedDecision = {
		profitable: false,
		reason: 'variance-not-reduced',
		pairedVariance,
		retainedVariance: freshMean,
		pairedWork,
		freshWork: n,
		varianceCostRatio,
		timeCostRatio,
	};
	if (!(varianceDiff >= 0) || !Number.isFinite(pairedVariance))
		return { ...decision, reason: 'invalid-variance' };
	if (!(freshMean > 0)) return { ...decision, reason: 'no-fresh-variance' };
	if (pairedVariance > freshMean * (1 - target))
		return {
			...decision,
			reason: pairedVariance < freshMean ? 'within-margin' : 'variance-not-reduced',
		};
	if (varianceCostRatio > 1 - target) return { ...decision, reason: 'work-cost' };
	if (!(timeCostRatio <= 1 - target)) return { ...decision, reason: 'time-cost' };
	return { ...decision, profitable: true, reason: 'variance-reduced' };
}

/** Apply the independent estimator: mean over B old + mean over K delta. */
export function pairedComponent(
	baseline: PairedBaseline,
	pilot: PairedPilot,
	production: PairedGroup,
	which: 'sky' | 'first' | 'rest',
	out: Float64Array,
	at: number,
): void {
	const source = baseline[which];
	const fresh = production.next[which];
	for (let c = 0; c < 3; c++) {
		let meanOld = 0;
		for (const i of pilot.baselineIndices) meanOld += source[i * 3 + c]!;
		meanOld /= Math.max(1, pilot.baselineIndices.length);
		let delta = 0;
		for (let i = 0; i < production.indices.length; i++) {
			const k = production.indices[i]!;
			delta += fresh[i * 3 + c]! - source[k * 3 + c]!;
		}
		delta /= Math.max(1, production.indices.length);
		out[at + c] = meanOld + delta;
	}
}

export type PairedAudit = {
	mean: Rgb;
	variance: number;
	count: number;
};

/** Independent fresh audit sample on the current scene, with a separate seed. */
export function auditPaired(
	scene: OpticalScene,
	set: PatchSet,
	receiver: { position: Vec3; normal: Vec3 },
	guide: import('./portal').PortalGuide | null,
	rays: number,
	seed: number,
	offset: number,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
	work: CastWork,
): PairedAudit | null {
	if (rays < 2) return null;
	const row = gatherRays(
		scene,
		set,
		receiver,
		null,
		rays,
		(seed ^ 0x5f3759df) >>> 0,
		offset,
		work,
		guide,
	);
	const values = new Float64Array(row.cast);
	const mean: Rgb = [0, 0, 0];
	for (let k = 0; k < row.cast; k++) {
		const value = contribution(row, k, first, rest, radiance, fog);
		const total = value.sky[0] + value.first[0] + value.rest[0];
		values[k] = luminance([
			value.sky[0] + value.first[0] + value.rest[0],
			value.sky[1] + value.first[1] + value.rest[1],
			value.sky[2] + value.first[2] + value.rest[2],
		] as Rgb);
		mean[0] += value.sky[0] + value.first[0] + value.rest[0];
		mean[1] += value.sky[1] + value.first[1] + value.rest[1];
		mean[2] += value.sky[2] + value.first[2] + value.rest[2];
		if (!Number.isFinite(total)) return null;
	}
	if (row.cast < 2) return null;
	mean[0] /= row.cast;
	mean[1] /= row.cast;
	mean[2] /= row.cast;
	return { mean, variance: pooled(values), count: row.cast };
}

/** 4σ disagreement on total luminance; the audit never enters the estimate. */
export function auditZ(paired: Rgb, pairedVariance: number, audit: PairedAudit): number {
	const variance = pairedVariance + audit.variance / audit.count;
	if (!(variance > 0)) return 0;
	return Math.abs(luminance(paired) - luminance(audit.mean)) / Math.sqrt(variance);
}

/** Realised production variance after K traces, for the final admission guard. */
export function productionVariance(
	baseline: PairedBaseline,
	pilot: PairedPilot,
	production: PairedGroup,
) {
	const oldB = totals(baseline, pilot.baselineIndices);
	const varianceOld = pooled(oldB);
	const varianceDiff = pooled(deltaTotals(production));
	return (
		varianceOld / Math.max(1, pilot.baselineIndices.length) +
		varianceDiff / Math.max(1, production.indices.length)
	);
}
