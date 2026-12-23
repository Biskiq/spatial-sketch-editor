/**
 * Fine receiver gather, separate from the solver patches.
 *
 * At an actual receiver point the incident irradiance is resolved into direct,
 * unreflected sky, one diffuse reflection (ρ H0 at the hit patch) and every further
 * reflection (B − ρ H0), so each component is derivable on its own and none is
 * counted twice. A cosine ray that meets the receiving side of patch j contributes
 * B_j (its incident radiance is B_j / π); an escaping ray contributes π T L(ω).
 * Retained rays compress to sparse gather rows W, so new exitance re-evaluates
 * E = W B without tracing.
 */
import type { OpticalScene } from '../optics/scene';
import {
	castRay,
	chordModeScalar,
	chordModeWeight,
	classify,
	hasChromaticChords,
	countHit,
	emptyRow,
	grow,
	type ChordMode,
	type CastWork,
	type PatchSet,
	type RayRow,
} from './exchange';
import { basis, cosineDirection, streamForKey, vec3 } from './random';
import type { Receiver } from './types';
import type { PortalGuide } from './portal';

export const receiverKey = ({ position, normal }: Receiver) =>
	`receiver|${position.map((v) => v.toPrecision(9)).join(',')}|${normal.map((v) => v.toPrecision(9)).join(',')}`;

/** Extend a receiver's gather row to `count` rays (prefix-stable). */
export function gatherRays(
	scene: OpticalScene,
	set: PatchSet,
	receiver: Receiver,
	row: RayRow | null,
	count: number,
	seed: number,
	offset: number,
	work: CastWork,
	guide: PortalGuide | null = null,
	chordMode: ChordMode = 'rgb',
): RayRow {
	const out = row ?? emptyRow(receiverKey(receiver));
	if (!row) out.streamDomain = guide?.streamDomain ?? '';
	if (out.stored < count) {
		out.target = grow(out.target, count);
		out.distance = grow(out.distance, count);
		out.origin = grow(out.origin, count * 3);
		out.direction = grow(out.direction, count * 3);
		out.transmission = grow(out.transmission, count * 3);
		out.chord = grow(out.chord, count);
		out.chordSpectral = grow(out.chordSpectral, count * 3);
		out.spectralChord = grow(out.spectralChord, count);
		out.weight = grow(out.weight, count);
		const sample = streamForKey(seed, out.key, out.streamDomain);
		for (let k = out.stored; k < count; k++)
			castReceiverRay(scene, set, receiver, out, sample, k, offset, work, guide, chordMode);
		out.stored = count;
		out.proposal = guide?.key ?? '';
	}
	out.cast = count;
	out.accepted = count;
	return out;
}

export function castReceiverRay(
	scene: OpticalScene,
	set: PatchSet,
	{ position, normal }: Receiver,
	row: RayRow,
	sample: (index: number, dimension: number) => number,
	k: number,
	offset: number,
	work: CastWork,
	guide: PortalGuide | null = null,
	chordMode: ChordMode = 'rgb',
) {
	const origin = vec3((j) => position[j]! + normal[j]! * offset);
	const proposal = guide ? guide.propose(origin, normal, sample, k) : null;
	const d =
		proposal?.direction ?? cosineDirection(normal, basis(normal), sample(k, 3), sample(k, 4));
	const hit = classify(set, castRay(scene, origin, d, work, chordMode));
	countHit(work, hit.target);
	if (hit.chromaticChordGated) work.chromaticChordGated = (work.chromaticChordGated ?? 0) + 1;
	row.target[k] = hit.target;
	row.distance[k] = hit.distance;
	row.origin.set(origin, k * 3);
	row.direction.set(d, k * 3);
	row.transmission.set(hit.transmission, k * 3);
	row.chord[k] = hit.chord ? 1 : 0;
	if (hit.chord && hit.spectral) {
		row.chordSpectral.set(hit.spectral, k * 3);
		row.spectralChord[k] = 1;
	} else {
		row.chordSpectral[k * 3] = 0;
		row.chordSpectral[k * 3 + 1] = 0;
		row.chordSpectral[k * 3 + 2] = 0;
		row.spectralChord[k] = 0;
	}
	row.weight[k] = proposal?.weight ?? 1;
}

/** Sparse gather rows: E_r = Σ_j W_rj x_j. */
export type GatherRows = {
	rowPtr: Int32Array;
	col: Int32Array;
	weight: Float64Array;
	/** Per-channel weights when a chromatic chord is present. */
	weightRgb?: Float64Array;
	uncertain: Float32Array;
	bytes: number;
};

import { rayBeer, type Fog } from '../weather/bounds';
export function compressGather(
	rows: readonly RayRow[],
	fog?: Fog,
	chordMode: ChordMode = 'rgb',
): GatherRows {
	if (hasChromaticChords(rows, chordMode)) {
		const rgb = rows.map((row) => {
			const counts = new Map<number, [number, number, number]>();
			for (let k = 0; k < row.cast; k++) {
				const t = row.target[k]!;
				if (t < 0) continue;
				const base = row.weight[k]! * rayBeer(fog, row, k);
				const entry = counts.get(t) ?? [0, 0, 0];
				for (let c = 0; c < 3; c++)
					entry[c]! += base * chordModeWeight(row, k, c as 0 | 1 | 2, chordMode);
				counts.set(t, entry);
			}
			return counts;
		});
		const rowPtrLocal = new Int32Array(rows.length + 1);
		rgb.forEach((m, r) => {
			rowPtrLocal[r + 1] = rowPtrLocal[r]! + m.size;
		});
		const colsLocal = new Int32Array(rowPtrLocal[rows.length]!);
		const weightLocal = new Float64Array(colsLocal.length);
		const rgbLocal = new Float64Array(colsLocal.length * 3);
		const uncertainLocal = new Float32Array(rows.length);
		rgb.forEach((m, r) => {
			let e = rowPtrLocal[r]!;
			for (const j of [...m.keys()].sort((a, b) => a - b)) {
				const entry = m.get(j)!;
				colsLocal[e] = j;
				let mean = 0;
				for (let c = 0; c < 3; c++) {
					rgbLocal[e * 3 + c] = entry[c]! / rows[r]!.cast;
					mean += entry[c]!;
				}
				weightLocal[e] = mean / 3 / rows[r]!.cast;
				e++;
			}
			let u = 0;
			for (let k = 0; k < rows[r]!.cast; k++) if (rows[r]!.target[k] === -4) u++;
			uncertainLocal[r] = rows[r]!.cast ? u / rows[r]!.cast : 0;
		});
		return {
			rowPtr: rowPtrLocal,
			col: colsLocal,
			weight: weightLocal,
			weightRgb: rgbLocal,
			uncertain: uncertainLocal,
			bytes:
				rowPtrLocal.byteLength +
				colsLocal.byteLength +
				weightLocal.byteLength +
				rgbLocal.byteLength,
		};
	}
	const maps = rows.map((row) => {
		const counts = new Map<number, number>();
		for (let k = 0; k < row.cast; k++) {
			const t = row.target[k]!;
			if (t >= 0)
				counts.set(
					t,
					(counts.get(t) ?? 0) +
						row.weight[k]! * chordModeScalar(row, k, chordMode) * rayBeer(fog, row, k),
				);
		}
		return counts;
	});
	const rowPtr = new Int32Array(rows.length + 1);
	maps.forEach((m, r) => {
		rowPtr[r + 1] = rowPtr[r]! + m.size;
	});
	const col = new Int32Array(rowPtr[rows.length]!);
	const weight = new Float64Array(col.length);
	const uncertain = new Float32Array(rows.length);
	maps.forEach((m, r) => {
		let e = rowPtr[r]!;
		for (const [j, c] of [...m].sort((a, b) => a[0] - b[0])) {
			col[e] = j;
			weight[e++] = c / rows[r]!.cast;
		}
		let u = 0;
		for (let k = 0; k < rows[r]!.cast; k++) if (rows[r]!.target[k] === -4) u++;
		uncertain[r] = rows[r]!.cast ? u / rows[r]!.cast : 0;
	});
	return {
		rowPtr,
		col,
		weight,
		uncertain,
		bytes: rowPtr.byteLength + col.byteLength + weight.byteLength,
	};
}

/** out[r] = Σ_j W_rj · value[j] per channel. */
export function applyGather(rows: GatherRows, value: Float64Array): Float64Array {
	const m = rows.rowPtr.length - 1;
	const out = new Float64Array(3 * m);
	for (let r = 0; r < m; r++)
		for (let e = rows.rowPtr[r]!; e < rows.rowPtr[r + 1]!; e++) {
			const j = rows.col[e]! * 3;
			if (rows.weightRgb) {
				out[r * 3] += rows.weightRgb[e * 3]! * value[j]!;
				out[r * 3 + 1] += rows.weightRgb[e * 3 + 1]! * value[j + 1]!;
				out[r * 3 + 2] += rows.weightRgb[e * 3 + 2]! * value[j + 2]!;
			} else {
				const w = rows.weight[e]!;
				out[r * 3] += w * value[j]!;
				out[r * 3 + 1] += w * value[j + 1]!;
				out[r * 3 + 2] += w * value[j + 2]!;
			}
		}
	return out;
}
