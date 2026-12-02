/**
 * `face-station.ts` — the one exposed-side station calculation.
 *
 * The Wall face builder and the metric chart both need the same plan point for
 * a side station. Keeping the corner, end-reach and fallback rules here means
 * Align cannot reconstruct an endpoint the renderer does not emit.
 */
import type { CompiledCurveSample, CompiledLegJoin } from '../geometry/types';
import type { LayoutVec2 } from '../geometry/coordinates';
import { LAYOUT_GEOMETRY_EPSILON } from '../geometry/openings';
import { wallEndReachPoint } from './end-reach';

/** One side of a resolved corner, including the builder's fold marker. */
export type WallFaceCornerSide =
	| { readonly kind: 'miter'; readonly apex: LayoutVec2 }
	| { readonly kind: 'bevel'; readonly a0: LayoutVec2; readonly b0: LayoutVec2 }
	| { readonly kind: 'fold'; readonly a0: LayoutVec2; readonly b0: LayoutVec2 };

export type WallFaceCorner = {
	readonly front: WallFaceCornerSide;
	readonly back: WallFaceCornerSide;
};

/** A station on a compiled Wall's centreline, with its emitted corner role. */
export type WallFaceSample = {
	readonly point: LayoutVec2;
	readonly tangent: LayoutVec2;
	readonly normal: LayoutVec2;
	readonly distance: number;
	readonly corner: 'start' | 'end' | null;
};

/** The square cap a free Wall end emits. */
export function squareWallFaceCorner(
	point: LayoutVec2,
	normal: LayoutVec2,
	half: number,
): WallFaceCorner {
	const apex = (sign: number): LayoutVec2 => [
		point[0] + sign * half * normal[0],
		point[1] + sign * half * normal[1],
	];
	return { front: { kind: 'miter', apex: apex(1) }, back: { kind: 'miter', apex: apex(-1) } };
}

/** A resolved join's corner, or the free-end square fallback. */
export function wallFaceCornerFromJoin(
	join: CompiledLegJoin | null | undefined,
	fallback: WallFaceCorner,
): WallFaceCorner {
	if (!join?.corner) return fallback;
	return { front: join.corner.front, back: join.corner.back };
}

/**
 * The emitted point on one side of a corner. A miter shares its apex; a bevel
 * keeps the wall on its own offset line (`b0` at the current wall's start,
 * `a0` at the previous wall's end).
 */
export function wallFaceCornerSidePoint(
	corner: WallFaceCorner,
	side: 'front' | 'back',
	wall: 'previous' | 'current',
): LayoutVec2 {
	const entry = corner[side];
	if (entry.kind === 'miter') return entry.apex;
	return wall === 'previous' ? entry.a0 : entry.b0;
}

/**
 * The exact side point the face builder emits at `sample`.
 *
 * A station inside an untrimmed end's miter reach takes that end's corner;
 * every other station takes its own centreline offset. `startOpen`/`endOpen`
 * are the builder's `startOpen`/`endOpen`: a trimmed end never reaches.
 */
export function wallFaceStationPoint(input: {
	readonly samples: readonly Pick<CompiledCurveSample, 'point' | 'tangent' | 'distance'>[];
	readonly sample: WallFaceSample;
	readonly offset: number;
	readonly startCorner: WallFaceCorner;
	readonly endCorner: WallFaceCorner;
	readonly startOpen: boolean;
	readonly endOpen: boolean;
}): LayoutVec2 {
	const { sample, offset, startCorner, endCorner, startOpen, endOpen } = input;
	const side = offset >= 0 ? 'front' : 'back';
	if (sample.corner === null) {
		const reach = wallEndReachPoint(
			input.samples,
			sample.distance,
			startOpen ? wallFaceCornerSidePoint(startCorner, side, 'current') : null,
			endOpen ? wallFaceCornerSidePoint(endCorner, side, 'previous') : null,
		);
		if (reach) return reach;
	}
	if (sample.corner === 'start') return wallFaceCornerSidePoint(startCorner, side, 'current');
	if (sample.corner === 'end') return wallFaceCornerSidePoint(endCorner, side, 'previous');
	return [sample.point[0] + offset * sample.normal[0], sample.point[1] + offset * sample.normal[1]];
}

/**
 * Interpolate one compiled station at `distance`, tagging the exact end
 * stations. Mirrors the face builder's `sampleAt`; kept here so the chart and
 * the emitted section split at the same station.
 */
export function wallFaceSampleAt(
	samples: readonly CompiledCurveSample[],
	distance: number,
): WallFaceSample {
	if (samples.length === 0)
		return { point: [0, 0], tangent: [1, 0], normal: [0, 1], distance: 0, corner: null };
	if (samples.length === 1) {
		const only = samples[0]!;
		return {
			point: [...only.point] as LayoutVec2,
			tangent: only.tangent,
			normal: only.normal,
			distance: only.distance,
			corner:
				distance <= LAYOUT_GEOMETRY_EPSILON
					? 'start'
					: distance >= only.distance - LAYOUT_GEOMETRY_EPSILON
						? 'end'
						: null,
		};
	}
	const last = samples.at(-1)!;
	const target = Math.min(last.distance, Math.max(0, distance));
	for (let index = 1; index < samples.length; index += 1) {
		const start = samples[index - 1]!;
		const end = samples[index]!;
		if (target <= end.distance + 1e-9) {
			const span = end.distance - start.distance;
			const amount = span > 1e-9 ? (target - start.distance) / span : 0;
			const tx = start.tangent[0] + (end.tangent[0] - start.tangent[0]) * amount;
			const tz = start.tangent[1] + (end.tangent[1] - start.tangent[1]) * amount;
			const magnitude = Math.hypot(tx, tz) || 1;
			return {
				point: [
					start.point[0] + (end.point[0] - start.point[0]) * amount,
					start.point[1] + (end.point[1] - start.point[1]) * amount,
				],
				tangent: [tx / magnitude, tz / magnitude],
				normal: [-tz / magnitude, tx / magnitude],
				distance: target,
				corner:
					target <= LAYOUT_GEOMETRY_EPSILON
						? 'start'
						: target >= last.distance - LAYOUT_GEOMETRY_EPSILON
							? 'end'
							: null,
			};
		}
	}
	return {
		point: [...last.point] as LayoutVec2,
		tangent: last.tangent,
		normal: last.normal,
		distance: last.distance,
		corner: 'end',
	};
}

/** Whether an end is an untrimmed free/terminal end the builder reaches through. */
export function wallFaceEndOpen(join: CompiledLegJoin | null | undefined): boolean {
	return !join || join.kind === 'terminal';
}
