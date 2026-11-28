/**
 * `visibility-occlusion.ts` — analytic segment/polygon coverage and edge overlap.
 *
 * The visibility pass asks two purely planar questions: which parameter stretches
 * of a projected feature edge lie inside an occluder's polygon, and which
 * collinear pieces of one source/stream overlap. Both are solved in the Section
 * frame with sorted boundary parameters; nothing is rasterized.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import { pointInPolygon } from '../../geometry/objects';
import type { SectionEdge, SectionVec2 } from './types';

const EPS = 1e-9;
const COINCIDENT_EPS = 1e-6;

function strictlyInside(point: SectionVec2, polygon: readonly SectionVec2[]): boolean {
	if (!pointInPolygon(point as LayoutVec2, polygon as readonly LayoutVec2[])) return false;
	let best = Infinity;
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const dx = b[0] - a[0];
		const dz = b[1] - a[1];
		const squared = dx * dx + dz * dz;
		if (!(squared > 0)) continue;
		const amount = Math.max(
			0,
			Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / squared),
		);
		best = Math.min(
			best,
			Math.hypot(point[0] - (a[0] + dx * amount), point[1] - (a[1] + dz * amount)),
		);
	}
	return best > EPS;
}

/** Sorted parameters where the segment crosses the polygon's boundary. */
function boundaryParameters(
	start: SectionVec2,
	end: SectionVec2,
	polygon: readonly SectionVec2[],
): number[] {
	const values: number[] = [0, 1];
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const ex = b[0] - a[0];
		const ez = b[1] - a[1];
		const denominator = dx * ez - dz * ex;
		if (Math.abs(denominator) <= 1e-12) {
			if (Math.abs((a[0] - start[0]) * dz - (a[1] - start[1]) * dx) > 1e-9) continue;
			for (const point of [a, b]) {
				const lengthSquared = dx * dx + dz * dz;
				if (!(lengthSquared > 0)) continue;
				const amount = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / lengthSquared;
				if (amount >= -1e-9 && amount <= 1 + 1e-9) values.push(Math.max(0, Math.min(1, amount)));
			}
			continue;
		}
		const relativeX = a[0] - start[0];
		const relativeZ = a[1] - start[1];
		const amount = (relativeX * ez - relativeZ * ex) / denominator;
		const alongEdge = (relativeX * dz - relativeZ * dx) / denominator;
		if (amount < -1e-9 || amount > 1 + 1e-9) continue;
		if (alongEdge < -1e-9 || alongEdge > 1 + 1e-9) continue;
		values.push(Math.max(0, Math.min(1, amount)));
	}
	values.sort((left, right) => left - right);
	const unique: number[] = [];
	for (const value of values) {
		if (unique.length === 0 || value - unique[unique.length - 1]! > 1e-9) unique.push(value);
	}
	return unique;
}

export function insideIntervals(
	start: SectionVec2,
	end: SectionVec2,
	polygon: readonly SectionVec2[],
): Array<{ start: number; end: number }> {
	const values = boundaryParameters(start, end, polygon);
	const intervals: Array<{ start: number; end: number }> = [];
	for (let index = 0; index + 1 < values.length; index += 1) {
		const a = values[index]!;
		const b = values[index + 1]!;
		if (!(b - a > 1e-9)) continue;
		const mid = (a + b) / 2;
		const point: SectionVec2 = [
			start[0] + (end[0] - start[0]) * mid,
			start[1] + (end[1] - start[1]) * mid,
		];
		if (!strictlyInside(point, polygon)) continue;
		const last = intervals[intervals.length - 1];
		if (last !== undefined && Math.abs(last.end - a) <= 1e-9)
			intervals[intervals.length - 1] = { start: last.start, end: b };
		else intervals.push({ start: a, end: b });
	}
	return intervals;
}

export function unionIntervals(
	intervals: readonly { start: number; end: number }[],
): Array<{ start: number; end: number }> {
	const sorted = [...intervals].sort(
		(left, right) => left.start - right.start || left.end - right.end,
	);
	const merged: Array<{ start: number; end: number }> = [];
	for (const interval of sorted) {
		const last = merged[merged.length - 1];
		if (last !== undefined && interval.start <= last.end + 1e-9) {
			merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, interval.end) };
		} else {
			merged.push({ ...interval });
		}
	}
	return merged;
}

export type SectionEdgePiece = {
	readonly edge: SectionEdge;
	readonly start: SectionVec2;
	readonly end: SectionVec2;
	readonly near: number;
	readonly far: number;
	readonly wStart: number;
	readonly wEnd: number;
};

export function pieceOf(
	edge: SectionEdge,
	from: SectionVec2,
	to: SectionVec2,
	wFrom: number,
	wTo: number,
): SectionEdgePiece {
	return {
		edge,
		start: from,
		end: to,
		near: Math.min(wFrom, wTo),
		far: Math.max(wFrom, wTo),
		wStart: wFrom,
		wEnd: wTo,
	};
}

function lineDistance(point: SectionVec2, a: SectionVec2, b: SectionVec2): number {
	const dx = b[0] - a[0];
	const dz = b[1] - a[1];
	const length = Math.hypot(dx, dz);
	if (!(length > 0)) return Math.hypot(point[0] - a[0], point[1] - a[1]);
	return Math.abs((point[0] - a[0]) * dz - (point[1] - a[1]) * dx) / length;
}

function collinearPieces(a: SectionEdgePiece, b: SectionEdgePiece): boolean {
	return (
		lineDistance(b.start, a.start, a.end) <= COINCIDENT_EPS &&
		lineDistance(b.end, a.start, a.end) <= COINCIDENT_EPS
	);
}

function parameterOn(piece: SectionEdgePiece, point: SectionVec2): number {
	const dx = piece.end[0] - piece.start[0];
	const dz = piece.end[1] - piece.start[1];
	const squared = dx * dx + dz * dz;
	if (!(squared > 0)) return 0;
	return ((point[0] - piece.start[0]) * dx + (point[1] - piece.start[1]) * dz) / squared;
}

function pieceIdentity(piece: SectionEdgePiece): string {
	return `${piece.edge.role}|${piece.edge.hostWallId ?? ''}|${piece.edge.seam ?? ''}|${JSON.stringify(piece.edge.subRef)}`;
}

/** Nearer pieces win a coincident stroke; ties break on source-owned identity. */
function comparePieces(left: SectionEdgePiece, right: SectionEdgePiece): number {
	if (left.near !== right.near) return left.near - right.near;
	if (left.far !== right.far) return left.far - right.far;
	const leftId = pieceIdentity(left);
	const rightId = pieceIdentity(right);
	if (leftId !== rightId) return leftId < rightId ? -1 : 1;
	if (left.start[0] !== right.start[0]) return left.start[0] - right.start[0];
	if (left.start[1] !== right.start[1]) return left.start[1] - right.start[1];
	if (left.end[0] !== right.end[0]) return left.end[0] - right.end[0];
	return left.end[1] - right.end[1];
}

function subPiece(piece: SectionEdgePiece, from: number, to: number): SectionEdgePiece {
	const point = (amount: number): SectionVec2 => [
		piece.start[0] + (piece.end[0] - piece.start[0]) * amount,
		piece.start[1] + (piece.end[1] - piece.start[1]) * amount,
	];
	const wFrom = piece.wStart + (piece.wEnd - piece.wStart) * from;
	const wTo = piece.wStart + (piece.wEnd - piece.wStart) * to;
	return {
		edge: piece.edge,
		start: point(from),
		end: point(to),
		near: Math.min(wFrom, wTo),
		far: Math.max(wFrom, wTo),
		wStart: wFrom,
		wEnd: wTo,
	};
}

/**
 * N12: one source and stream never overlap collinearly. Pieces are visited
 * nearest first; later pieces lose the covered parameters. `covers` removes
 * same-source `hidden` pieces that coincide with a `projected` piece, including
 * partial coincidence.
 */
export function subtractOverlaps(
	pieces: readonly SectionEdgePiece[],
	covers: readonly SectionEdgePiece[],
): SectionEdgePiece[] {
	const sorted = [...pieces].sort(comparePieces);
	const kept: SectionEdgePiece[] = [];
	for (const piece of sorted) {
		const intervals: Array<{ start: number; end: number }> = [];
		for (const other of [...kept, ...covers]) {
			if (!collinearPieces(piece, other)) continue;
			const a = parameterOn(piece, other.start);
			const b = parameterOn(piece, other.end);
			const start = Math.max(0, Math.min(a, b));
			const end = Math.min(1, Math.max(a, b));
			if (end - start > 1e-9) intervals.push({ start, end });
		}
		intervals.sort((left, right) => left.start - right.start || left.end - right.end);
		const merged: Array<{ start: number; end: number }> = [];
		for (const interval of intervals) {
			const last = merged[merged.length - 1];
			if (last !== undefined && interval.start <= last.end + 1e-9) {
				last.end = Math.max(last.end, interval.end);
			} else {
				merged.push({ ...interval });
			}
		}
		let cursor = 0;
		for (const interval of merged) {
			if (interval.start - cursor > 1e-9) kept.push(subPiece(piece, cursor, interval.start));
			cursor = Math.max(cursor, interval.end);
		}
		if (1 - cursor > 1e-9) kept.push(subPiece(piece, cursor, 1));
	}
	return kept;
}
