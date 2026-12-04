/**
 * ML8 — coincident subordinate linework on a multi-Level Paper.
 *
 * Stacked storeys share walls: the Level-below trace and the overhead outline of
 * the storey above often lie exactly on the current storey's own cut or
 * projected lines. The current storey takes precedence, so the subordinate
 * hairline is removed where it coincides and kept where it does not.
 */
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';

type Segment = readonly [LayoutVec2, LayoutVec2];

/** Lateral and angular tolerance: drawn coincidence, not a geometric snap. */
const OFFSET_TOLERANCE_METERS = 1e-3;
const ANGLE_BUCKET = 1e-3;
const OFFSET_BUCKET = 1e-2;
const MIN_PIECE_METERS = 1e-3;
const HALF_TURN_BUCKETS = Math.round(Math.PI / ANGLE_BUCKET);

type Line = { readonly direction: LayoutVec2; readonly offset: number; readonly angle: number };

function lineOf([start, end]: Segment): Line | null {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const length = Math.hypot(dx, dz);
	if (!(length > 1e-9)) return null;
	let direction: LayoutVec2 = [dx / length, dz / length];
	if (direction[0] < -1e-9 || (Math.abs(direction[0]) <= 1e-9 && direction[1] < 0)) {
		direction = [-direction[0], -direction[1]];
	}
	return {
		direction,
		offset: start[0] * direction[1] - start[1] * direction[0],
		angle: Math.atan2(direction[1], direction[0]),
	};
}

const bucketKey = (angle: number, offset: number) => `${angle}|${offset}`;

/**
 * The subordinate segments with every span that coincides with a precedence
 * segment removed. Precedence segments are bucketed by line, so the pass is
 * linear in the drawing rather than pairwise.
 */
export function withoutCoincidentSegments(
	subordinate: readonly Segment[],
	precedence: readonly Segment[],
): Segment[] {
	if (subordinate.length === 0 || precedence.length === 0) return [...subordinate];
	const buckets = new Map<string, Segment[]>();
	for (const segment of precedence) {
		const line = lineOf(segment);
		if (line === null) continue;
		const key = bucketKey(
			Math.round(line.angle / ANGLE_BUCKET),
			Math.round(line.offset / OFFSET_BUCKET),
		);
		const bucket = buckets.get(key);
		if (bucket === undefined) buckets.set(key, [segment]);
		else bucket.push(segment);
	}
	const kept: Segment[] = [];
	for (const segment of subordinate) {
		const line = lineOf(segment);
		if (line === null) continue;
		const [start, end] = segment;
		const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
		const along = (point: LayoutVec2) =>
			(point[0] - start[0]) * line.direction[0] + (point[1] - start[1]) * line.direction[1];
		const across = (point: LayoutVec2) =>
			Math.abs(
				(point[0] - start[0]) * line.direction[1] - (point[1] - start[1]) * line.direction[0],
			);
		const a = Math.round(line.angle / ANGLE_BUCKET);
		const o = Math.round(line.offset / OFFSET_BUCKET);
		const covers: Array<[number, number]> = [];
		// Canonical directions flip sign across vertical, which negates the offset
		// and moves the angle by half a turn: look in that wrapped bucket too.
		const neighbours: Array<[number, number]> = [[a, o]];
		if (Math.abs(Math.abs(line.angle) - Math.PI / 2) < 2 * ANGLE_BUCKET) {
			neighbours.push([a - Math.sign(a) * HALF_TURN_BUCKETS, -o]);
		}
		for (const [na, no] of neighbours)
			for (let da = -1; da <= 1; da += 1) {
				for (let dO = -1; dO <= 1; dO += 1) {
					for (const other of buckets.get(bucketKey(na + da, no + dO)) ?? []) {
						if (
							across(other[0]) > OFFSET_TOLERANCE_METERS ||
							across(other[1]) > OFFSET_TOLERANCE_METERS
						)
							continue;
						const t0 = along(other[0]);
						const t1 = along(other[1]);
						covers.push([Math.min(t0, t1), Math.max(t0, t1)]);
					}
				}
			}
		const sign = along(end) >= 0 ? 1 : -1;
		if (covers.length === 0) {
			kept.push(segment);
			continue;
		}
		covers.sort((left, right) => left[0] - right[0]);
		// The segment runs from 0 to `length` along its own line (sign-corrected).
		const range: [number, number] = sign > 0 ? [0, length] : [-length, 0];
		let cursor = range[0];
		const pieces: Array<[number, number]> = [];
		for (const [from, to] of covers) {
			if (to <= cursor) continue;
			if (from > range[1]) break;
			if (from - cursor > MIN_PIECE_METERS) pieces.push([cursor, Math.min(from, range[1])]);
			cursor = Math.max(cursor, to);
			if (cursor >= range[1]) break;
		}
		if (range[1] - cursor > MIN_PIECE_METERS) pieces.push([cursor, range[1]]);
		for (const [from, to] of pieces) {
			kept.push([
				[start[0] + line.direction[0] * from, start[1] + line.direction[1] * from],
				[start[0] + line.direction[0] * to, start[1] + line.direction[1] * to],
			]);
		}
	}
	return kept;
}

type SubordinateLine = {
	readonly treatment?: string;
	readonly dashed?: boolean;
	readonly segments: readonly Segment[];
};

/**
 * ML8: the current storey's cut and projected ink takes precedence over the
 * hidden tier (the Level-below trace and overhead outlines) where they coincide.
 * A single-Level Plan is returned unchanged.
 */
export function coincidentYield<L extends SubordinateLine>(
	lines: readonly L[],
	multiLevel: boolean,
): readonly L[] {
	if (!multiLevel) return lines;
	const precedence = lines
		.filter((line) => line.treatment !== 'hidden' && line.dashed !== true)
		.flatMap((line) => line.segments);
	if (precedence.length === 0) return lines;
	const drawn: L[] = [];
	for (const line of lines) {
		if (line.treatment !== 'hidden') {
			drawn.push(line);
			continue;
		}
		const segments = withoutCoincidentSegments(line.segments, precedence);
		if (segments.length > 0)
			drawn.push(
				segments.length === line.segments.length && segments.every((s, i) => s === line.segments[i])
					? line
					: { ...line, segments },
			);
	}
	return drawn;
}
