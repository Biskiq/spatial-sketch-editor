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
	classify,
	countHit,
	emptyRow,
	grow,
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
): RayRow {
	const out = row ?? emptyRow(receiverKey(receiver));
	if (!row) out.streamDomain = guide?.streamDomain ?? '';
	if (out.stored < count) {
		out.target = grow(out.target, count);
		out.distance = grow(out.distance, count);
		out.origin = grow(out.origin, count * 3);
		out.direction = grow(out.direction, count * 3);
		out.transmission = grow(out.transmission, count * 3);
		out.weight = grow(out.weight, count);
		out.pdf = grow(out.pdf, count);
		out.portal = grow(out.portal, count);
		const sample = streamForKey(seed, out.key, out.streamDomain);
		for (let k = out.stored; k < count; k++)
			castReceiverRay(scene, set, receiver, out, sample, k, offset, work, guide);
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
) {
	const origin = vec3((j) => position[j]! + normal[j]! * offset);
	const proposal = guide ? guide.propose(origin, normal, sample, k) : null;
	const d =
		proposal?.direction ?? cosineDirection(normal, basis(normal), sample(k, 3), sample(k, 4));
	const cosine = d[0]! * normal[0] + d[1]! * normal[1] + d[2]! * normal[2];
	const hit = classify(set, castRay(scene, origin, d, work));
	countHit(work, hit.target);
	row.target[k] = hit.target;
	row.distance[k] = hit.distance;
	row.origin.set(origin, k * 3);
	row.direction.set(d, k * 3);
	row.transmission.set(hit.transmission, k * 3);
	row.weight[k] = proposal?.weight ?? 1;
	row.pdf[k] = proposal?.pdf ?? (cosine > 0 ? cosine / Math.PI : 0);
	row.portal[k] = proposal?.portal ?? -1;
}

/** Sparse gather rows: E_r = Σ_j W_rj x_j. */
export type GatherRows = {
	rowPtr: Int32Array;
	col: Int32Array;
	weight: Float64Array;
	uncertain: Float32Array;
	bytes: number;
};

import { rayBeer, type Fog } from '../weather/bounds';
export function compressGather(rows: readonly RayRow[], fog?: Fog): GatherRows {
	const maps = rows.map((row) => {
		const counts = new Map<number, number>();
		for (let k = 0; k < row.cast; k++) {
			const t = row.target[k]!;
			if (t >= 0) counts.set(t, (counts.get(t) ?? 0) + row.weight[k]! * rayBeer(fog, row, k));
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
			const w = rows.weight[e]!;
			out[r * 3] += w * value[j]!;
			out[r * 3 + 1] += w * value[j + 1]!;
			out[r * 3 + 2] += w * value[j + 2]!;
		}
	return out;
}
