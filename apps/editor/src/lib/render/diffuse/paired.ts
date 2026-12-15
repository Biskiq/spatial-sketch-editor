/**
 * D3 · Correlated differences on the primary receiver domain.
 *
 * The primary domain is the cosine hemisphere at a stable receiver key. A
 * retained gather row already stores the directions and the old scene's
 * contribution for every sample, so after an edit the engine evaluates the new
 * field on the *same* directions (common random numbers) and pairs the
 * differences. The baseline must be admitted explicitly: same receiver key,
 * same medium, same options generation, at least one accepted geometry event,
 * and a finite retained contribution for every sample. A discretized D1
 * solution is never used as a path-integral baseline: the baseline is the
 * retained sample mean on the retained directions, and the paired delta is
 * measured from fresh V1 traces, never from a re-solved patch system.
 *
 * The estimator is
 *   E_new = mean_N(c_old) + mean_K(c_new − c_old)
 * with K ≤ N pilot directions. Its variance is
 *   Var = Var_old/N + Var_diff/K
 * (baseline mean and delta are independent because the pilot is a fixed
 * deterministic subset). The competitor is the retained row itself, whose
 * variance is Var_new/N and whose preparation is already paid. Pairing is used
 * only when the pilot predicts a strictly lower variance after both
 * preparation and pilot cost; otherwise the fresh/retained estimate stands.
 * The estimator is deliberately allowed to lose: D1's retained full-sample row
 * is itself a matched estimator, and the qualification records that regime.
 */
import type { OpticalScene } from '../optics/scene';
import { classify, castRay, type CastWork, type PatchSet } from './exchange';
import type { Vec3 } from '../atmosphere/types';
import { ESCAPE, type Rgb } from './types';

const CHANNELS = 3;

export type PairedRow = {
	key: string;
	cast: number;
	target: Int32Array;
	origin: Float32Array;
	direction: Float32Array;
	transmission: Float32Array;
	weight: Float32Array;
};

export type PairedBaseline = {
	key: string;
	directions: Float32Array;
	/** Estimator weight of every retained direction (the CRN weight). */
	weight: Float32Array;
	/** Retained contribution per direction and component (each N × 3). */
	sky: Float32Array;
	first: Float32Array;
	rest: Float32Array;
	count: number;
	generation: number;
	mediumKey: string;
	published: number;
	bytes: number;
};

export type PairedStore = {
	baselines: Map<string, PairedBaseline>;
	bytes: number;
	limitBytes: number;
	evicted: number;
};

export function emptyPairedStore(limitBytes: number): PairedStore {
	return { baselines: new Map(), bytes: 0, limitBytes, evicted: 0 };
}

export type PairedWork = {
	mode: 'off' | 'auto' | 'force';
	eligible: number;
	evaluated: number;
	paired: number;
	fresh: number;
	declined: number;
	pilotRays: number;
	baselineBytes: number;
	evicted: number;
	milliseconds: number;
	/** Median measured variance ratio paired/retained over evaluated receivers. */
	varianceRatio: number;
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
		baselineBytes: 0,
		evicted: 0,
		milliseconds: 0,
		varianceRatio: 1,
		reasons: [],
	};
}

/**
 * Build baselines from the committed gather rows and the new solution. A value
 * is admitted only when it is finite. Existing baselines for the same key are
 * replaced; the oldest publication is evicted first when the byte budget is
 * exceeded.
 */
export function recordBaselines(
	store: PairedStore,
	rows: Iterable<{ row: PairedRow }>,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	generation: number,
	mediumKey: string,
): void {
	for (const { row } of rows) {
		if (row.cast <= 0) continue;
		const n = row.cast;
		const directions = new Float32Array(n * 3);
		const weight = new Float32Array(n);
		const sky = new Float32Array(n * CHANNELS);
		const one = new Float32Array(n * CHANNELS);
		const remaining = new Float32Array(n * CHANNELS);
		let valid = true;
		for (let k = 0; k < n && valid; k++) {
			const t = row.target[k]!;
			const w = row.weight[k]!;
			const origin: Vec3 = [row.origin[k * 3]!, row.origin[k * 3 + 1]!, row.origin[k * 3 + 2]!];
			const d: Vec3 = [row.direction[k * 3]!, row.direction[k * 3 + 1]!, row.direction[k * 3 + 2]!];
			weight[k] = w;
			for (let c = 0; c < 3; c++) directions[k * 3 + c] = d[c]!;
			if (t === ESCAPE) {
				const L = radiance(d, origin);
				for (let c = 0; c < 3; c++)
					sky[k * CHANNELS + c] = Math.PI * row.transmission[k * 3 + c]! * L[c]! * w;
			} else if (t >= 0) {
				for (let c = 0; c < 3; c++) {
					one[k * CHANNELS + c] = first[t * 3 + c]! * w;
					remaining[k * CHANNELS + c] = rest[t * 3 + c]! * w;
				}
			}
			const value =
				sky[k * 3]! +
				sky[k * 3 + 1]! +
				sky[k * 3 + 2]! +
				one[k * 3]! +
				one[k * 3 + 1]! +
				one[k * 3 + 2]! +
				remaining[k * 3]! +
				remaining[k * 3 + 1]! +
				remaining[k * 3 + 2]!;
			if (!Number.isFinite(value)) valid = false;
		}
		if (!valid) continue;
		const baseline: PairedBaseline = {
			key: row.key,
			directions,
			weight,
			sky,
			first: one,
			rest: remaining,
			count: n,
			generation,
			mediumKey,
			published: generation,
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
	while (store.bytes > store.limitBytes && store.baselines.size > 1) {
		let oldest: PairedBaseline | null = null;
		for (const baseline of store.baselines.values())
			if (!oldest || baseline.published < oldest.published) oldest = baseline;
		if (!oldest) break;
		store.baselines.delete(oldest.key);
		store.bytes -= oldest.bytes;
		store.evicted++;
	}
}

export type PairedPilot = {
	key: string;
	indices: Int32Array;
	old: { sky: Float64Array; first: Float64Array; rest: Float64Array };
	next: { sky: Float64Array; first: Float64Array; rest: Float64Array };
};

function stride(n: number, k: number): Int32Array {
	const count = Math.min(k, n);
	const out = new Int32Array(count);
	const step = Math.max(1, Math.floor(n / count));
	for (let i = 0; i < count; i++) out[i] = Math.min(n - 1, i * step);
	return out;
}

/** Trace the pilot subset on the current scene, keeping the baseline's directions. */
export function tracePilot(
	scene: OpticalScene,
	set: PatchSet,
	receiver: { position: Vec3; normal: Vec3 },
	baseline: PairedBaseline,
	rays: number,
	offset: number,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	work: CastWork,
): PairedPilot {
	const indices = stride(baseline.count, rays);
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
			for (let c = 0; c < 3; c++) {
				next.first[i * 3 + c] = first[hit.target * 3 + c]! * w;
				next.rest[i * 3 + c] = rest[hit.target * 3 + c]! * w;
			}
		}
	}
	return { key: baseline.key, indices, old, next };
}

function pooled(values: Float64Array) {
	const n = values.length / CHANNELS;
	if (n < 2) return 0;
	let mean = 0;
	for (let i = 0; i < values.length; i++) mean += values[i]!;
	mean /= values.length;
	let sum = 0;
	for (let i = 0; i < values.length; i++) sum += (values[i]! - mean) ** 2;
	return sum / (n - 1);
}

export type PairedDecision = {
	profitable: boolean;
	reason: string;
	pairedVariance: number;
	retainedVariance: number;
};

function total(
	component: { sky: Float64Array; first: Float64Array; rest: Float64Array },
	index: number,
) {
	return component.sky[index]! + component.first[index]! + component.rest[index]!;
}

/**
 * Compare the paired estimator with the retained row on the same receiver.
 * `paired` uses the baseline mean plus K pilot differences; `retained` already
 * owns all N new samples. Preparation and pilot work are part of the ledger,
 * and the decision is independent of whether the estimate is applied.
 */
export function decidePaired(
	baseline: PairedBaseline,
	pilot: PairedPilot,
	pilotCostMilliseconds: number,
	target: number,
): PairedDecision {
	const n = baseline.count;
	const k = pilot.indices.length;
	if (k < 2 || n < 2)
		return { profitable: false, reason: 'pilot-too-small', pairedVariance: 0, retainedVariance: 0 };
	const old = new Float64Array(n * CHANNELS);
	for (let i = 0; i < n; i++) {
		old[i * 3] = baseline.sky[i * 3]! + baseline.first[i * 3]! + baseline.rest[i * 3]!;
		old[i * 3 + 1] =
			baseline.sky[i * 3 + 1]! + baseline.first[i * 3 + 1]! + baseline.rest[i * 3 + 1]!;
		old[i * 3 + 2] =
			baseline.sky[i * 3 + 2]! + baseline.first[i * 3 + 2]! + baseline.rest[i * 3 + 2]!;
	}
	const next = new Float64Array(k * CHANNELS);
	for (let i = 0; i < k; i++)
		for (let c = 0; c < 3; c++) next[i * 3 + c] = total(pilot.next, i * 3 + c);
	const varianceOld = pooled(old);
	const varianceNew = pooled(next);
	const diff = new Float64Array(k * CHANNELS);
	for (let i = 0; i < diff.length; i++) diff[i] = next[i]! - total(pilot.old, i);
	const varianceDiff = pooled(diff);
	const pairedVariance = varianceOld / n + varianceDiff / k;
	const retainedVariance = varianceNew / n;
	if (!(varianceNew > 0))
		return { profitable: false, reason: 'no-variance', pairedVariance, retainedVariance };
	if (!(pairedVariance >= 0))
		return { profitable: false, reason: 'invalid-variance', pairedVariance, retainedVariance };
	// A 2 % safety margin covers the pilot's own Monte Carlo error; extra
	// preparation time must be paid by the variance reduction.
	if (pairedVariance > retainedVariance * (1 - target))
		return {
			profitable: false,
			reason: pairedVariance < retainedVariance ? 'within-margin' : 'variance-not-reduced',
			pairedVariance,
			retainedVariance,
		};
	if (pilotCostMilliseconds > 0 && pairedVariance * (1 + pilotCostMilliseconds) > retainedVariance)
		return { profitable: false, reason: 'preparation-cost', pairedVariance, retainedVariance };
	return { profitable: true, reason: 'variance-reduced', pairedVariance, retainedVariance };
}

/** Apply one component's paired estimate: baseline mean + pilot mean difference. */
export function pairedComponent(
	baseline: PairedBaseline,
	pilot: PairedPilot,
	which: 'sky' | 'first' | 'rest',
	out: Float64Array,
	at: number,
): void {
	const source = baseline[which];
	const fresh = pilot.next[which];
	for (let c = 0; c < 3; c++) {
		let meanOld = 0;
		for (let i = 0; i < baseline.count; i++) meanOld += source[i * 3 + c]!;
		meanOld /= Math.max(1, baseline.count);
		let delta = 0;
		for (let i = 0; i < pilot.indices.length; i++) {
			const k = pilot.indices[i]!;
			delta += fresh[i * 3 + c]! - source[k * 3 + c]!;
		}
		delta /= Math.max(1, pilot.indices.length);
		out[at + c] = meanOld + delta;
	}
}
