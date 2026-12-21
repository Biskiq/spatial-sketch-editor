/**
 * D3 · Retired paired-estimator research state.
 *
 * Paired differences on a single Cranley–Patterson randomized Halton sequence
 * are not independent randomizations, and IID sample variance divided by a QMC
 * count is not a valid integration variance estimate. The production-capable
 * paired estimator is therefore retired: no pilot, production or audit sample
 * can alter a receiver value. The research result that led to this decision is
 * preserved in the historical `d3-paired-retired.json` and qualification README
 * at commit 7bba11020
 * (https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d3-qualification).
 *
 * This module retains only the bounded baseline snapshot storer used by the
 * explicit `paired: 'research'` diagnostic. Each update stages a fresh snapshot
 * from its current receiver rows without mutating the preceding snapshot; the
 * engine publishes the staged store only at its final commit. A snapshot holds
 * at most one baseline per receiver, so removed receivers are cleaned up, and
 * no baseline from an older generation survives. The byte cap bounds both the
 * retained store and the temporary typed arrays allocated during staging.
 */
import type { Vec3 } from '../atmosphere/types';
import { ESCAPE, type Rgb } from './types';
import { fogDepth, type Fog } from '../weather/bounds';

const CHANNELS = 3;

export type PairedRow = {
	key: string;
	cast: number;
	target: Int32Array;
	distance: Float32Array;
	origin: Float32Array;
	direction: Float32Array;
	transmission: Float32Array;
	/** Present on retained rows: 1 where the ray crossed an admitted chord. */
	chord?: Uint8Array;
	weight: Float32Array;
};

export type PairedBaseline = {
	key: string;
	/** Proposal key of the retained gather row. */
	proposal: string;
	directions: Float32Array;
	/** Estimator weight of every retained direction. */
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
	/** Per-snapshot cap on typed arrays; old/new coexistence is charged to peak. */
	limitBytes: number;
	evicted: number;
};

export function emptyPairedStore(limitBytes: number): PairedStore {
	return { baselines: new Map(), bytes: 0, limitBytes: Math.max(0, limitBytes), evicted: 0 };
}

export type PairedWork = {
	mode: 'off' | 'research';
	/** Baselines retained in the one published snapshot. */
	baselines: number;
	baselineRays: number;
	/** Typed-array bytes of the one staged snapshot; keys/maps are excluded. */
	baselineBytes: number;
	/** Baselines or candidates dropped by the per-snapshot byte cap. */
	evicted: number;
	milliseconds: number;
};

export function newPairedWork(): PairedWork {
	return {
		mode: 'off',
		baselines: 0,
		baselineRays: 0,
		baselineBytes: 0,
		evicted: 0,
		milliseconds: 0,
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
	const chord = row.chord?.[k]
		? (row.transmission[k * 3]! + row.transmission[k * 3 + 1]! + row.transmission[k * 3 + 2]!) / 3
		: 1;
	const w = row.weight[k]! * chord;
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

function totalOf(value: { sky: Rgb; first: Rgb; rest: Rgb }) {
	return (
		value.sky[0] +
		value.sky[1] +
		value.sky[2] +
		value.first[0] +
		value.first[1] +
		value.first[2] +
		value.rest[0] +
		value.rest[1] +
		value.rest[2]
	);
}

/** Typed bytes of one baseline: directions, weight, sky, first and rest. */
export const baselineBytes = (count: number) =>
	count * ((3 + 1 + 3 * 3) * Float32Array.BYTES_PER_ELEMENT);

/**
 * Stage one complete baseline snapshot without mutating `previous`.
 *
 * Rows are ordered by stable receiver key so eviction is independent of job or
 * receiver order. A candidate larger than the whole cap is dropped before any
 * typed allocation; otherwise space is evicted before allocation. Live typed
 * arrays in the staged snapshot therefore never exceed `limitBytes`. The cap is
 * per snapshot and counts typed arrays only; canonical keys, maps and other JS
 * overhead are outside it. The engine charges the old and new snapshots to the
 * peak ledger while both coexist.
 */
export function stageBaselines(
	rows: Iterable<{ row: PairedRow }>,
	first: Float64Array,
	rest: Float64Array,
	radiance: (d: Vec3, o: Vec3) => Rgb,
	fog: Fog,
	generation: number,
	mediumKey: string,
	proposal: string,
	preparationMilliseconds: number,
	limitBytes: number,
): PairedStore {
	const out = emptyPairedStore(limitBytes);
	const entries = [...rows].sort((a, b) =>
		a.row.key < b.row.key ? -1 : a.row.key > b.row.key ? 1 : 0,
	);
	const share = entries.length > 0 ? preparationMilliseconds / entries.length : 0;
	for (const { row } of entries) {
		if (row.cast < 2) continue;
		const n = row.cast;
		const bytes = baselineBytes(n);
		if (bytes > out.limitBytes) {
			out.evicted++;
			continue;
		}
		let valid = true;
		for (let k = 0; k < n && valid; k++) {
			const total = totalOf(contribution(row, k, first, rest, radiance, fog));
			if (!Number.isFinite(total)) valid = false;
		}
		if (!valid) continue;
		while (out.bytes + bytes > out.limitBytes && out.baselines.size > 0) {
			const oldest = out.baselines.values().next().value as PairedBaseline;
			out.baselines.delete(oldest.key);
			out.bytes -= oldest.bytes;
			out.evicted++;
		}
		if (out.bytes + bytes > out.limitBytes) {
			out.evicted++;
			continue;
		}
		const directions = new Float32Array(n * 3);
		const weight = new Float32Array(n);
		const sky = new Float32Array(n * CHANNELS);
		const one = new Float32Array(n * CHANNELS);
		const remaining = new Float32Array(n * CHANNELS);
		for (let k = 0; k < n; k++) {
			const value = contribution(row, k, first, rest, radiance, fog);
			const chord = row.chord?.[k]
				? (row.transmission[k * 3]! +
						row.transmission[k * 3 + 1]! +
						row.transmission[k * 3 + 2]!) /
					3
				: 1;
			weight[k] = row.weight[k]! * chord;
			for (let c = 0; c < 3; c++) {
				directions[k * 3 + c] = row.direction[k * 3 + c]!;
				sky[k * 3 + c] = value.sky[c]!;
				one[k * 3 + c] = value.first[c]!;
				remaining[k * 3 + c] = value.rest[c]!;
			}
		}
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
			bytes,
		};
		const previous = out.baselines.get(row.key);
		if (previous) {
			out.bytes -= previous.bytes;
		}
		out.baselines.set(row.key, baseline);
		out.bytes += baseline.bytes;
	}
	return out;
}
