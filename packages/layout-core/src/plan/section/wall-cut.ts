/**
 * `wall-cut.ts` — Wall, Junction patch and Opening cut/symbol geometry.
 *
 * Every crossing is solved on the compiled V3b strip: ruled cells between
 * stations plus convex Junction-owned patches. A curved cell's crossing maps to
 * stations through the cell's own bilinear parameterization; an interior band
 * break is the closed-form root of the cell's iso-station cross-section. The
 * Opening void follows the compiled arch knots and becomes a cross-section when
 * the cut is perpendicular to the Wall.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import { LAYOUT_GEOMETRY_EPSILON, archProfileTopAt } from '../../geometry/openings';
import type { CompiledOpening, CompiledPhysicalWall } from '../../geometry/types';
import {
	type WallStripCell,
	type WallStripPatch,
	type WallStripPiece,
} from '../../room/region/wall-strip';
import {
	counterClockwise,
	lineIntervalsInRing,
	segmentLineHit,
	SECTION_CONTACT_METERS,
	SECTION_STATION_EPSILON,
	type SectionFrame,
} from './frame';
import { clipConvex2 } from './slab-clip';
import type { SectionFragment, SectionVec2 } from './types';
import {
	wallBandBreaks,
	wallBandForSection,
	wallBandSectionsAt,
	type WallBand,
} from './wall-bands';

const EPS = LAYOUT_GEOMETRY_EPSILON;

type CellCrossing = {
	readonly uA: number;
	readonly uB: number;
	readonly stationA: number;
	readonly stationB: number;
};

function lerp(a: LayoutVec2, b: LayoutVec2, amount: number): LayoutVec2 {
	return [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount];
}

export function crossSectionAt(
	cell: WallStripCell,
	station: number,
): { readonly front: LayoutVec2; readonly back: LayoutVec2 } {
	const span = cell.stationB - cell.stationA;
	const amount = Math.abs(span) > 1e-9 ? (station - cell.stationA) / span : 0;
	return { front: lerp(cell.fa, cell.fb, amount), back: lerp(cell.ba, cell.bb, amount) };
}

function cellUAtStation(cell: WallStripCell, station: number, frame: SectionFrame): number | null {
	const section = crossSectionAt(cell, station);
	const hit = segmentLineHit(section.front, section.back, frame.lineOrigin, frame.parameters.along);
	return hit === null ? null : hit.u;
}

/** The two points where `L_ε` crosses one cell's plan quad, ordered by station. */
function cellCrossing(cell: WallStripCell, frame: SectionFrame): CellCrossing | null {
	const points = [cell.fa, cell.fb, cell.bb, cell.ba];
	const stations = [cell.stationA, cell.stationB, cell.stationB, cell.stationA];
	const hits: Array<{ u: number; station: number }> = [];
	for (let index = 0; index < 4; index += 1) {
		const hit = segmentLineHit(
			points[index]!,
			points[(index + 1) % 4]!,
			frame.lineOrigin,
			frame.parameters.along,
		);
		if (hit === null) continue;
		const from = stations[index]!;
		const to = stations[(index + 1) % 4]!;
		const station = from + (to - from) * hit.t;
		if (
			hits.some(
				(entry) =>
					Math.abs(entry.u - hit.u) <= SECTION_STATION_EPSILON &&
					Math.abs(entry.station - station) <= SECTION_STATION_EPSILON,
			)
		) {
			continue;
		}
		hits.push({ u: hit.u, station });
	}
	if (hits.length < 2) return null;
	hits.sort((left, right) => left.station - right.station || left.u - right.u);
	const first = hits[0]!;
	const last = hits[hits.length - 1]!;
	return { uA: first.u, stationA: first.station, uB: last.u, stationB: last.station };
}

function clipToCrop(points: readonly SectionVec2[], halfLength: number): SectionVec2[] | null {
	const clipped = clipConvex2(points as readonly LayoutVec2[], [
		{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
		{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
	]);
	if (clipped.length < 3) return null;
	let minU = Infinity;
	let maxU = -Infinity;
	let minV = Infinity;
	let maxV = -Infinity;
	for (const point of clipped) {
		minU = Math.min(minU, point[0]);
		maxU = Math.max(maxU, point[0]);
		minV = Math.min(minV, point[1]);
		maxV = Math.max(maxV, point[1]);
	}
	if (maxU - minU <= EPS || maxV - minV <= EPS) return null;
	return counterClockwise(clipped as SectionVec2[]);
}

function cutFragment(
	wallId: string,
	generationId: string,
	geometry: SectionVec2[],
	subRef: SectionFragment['ref']['subRef'],
): SectionFragment {
	return {
		ref: {
			sourceId: wallId,
			sourceKind: 'wall',
			generationId,
			stream: 'cut',
			subRef,
		},
		geometry: { kind: 'polygon', polygon: geometry },
		membership: 'included',
		role: 'body',
		depth: { near: SECTION_CONTACT_METERS, far: SECTION_CONTACT_METERS },
		revealed: false,
	};
}

function symbolFragment(
	opening: CompiledOpening,
	generationId: string,
	geometry: SectionVec2[],
): SectionFragment {
	return {
		ref: {
			sourceId: opening.openingId,
			sourceKind: 'opening',
			generationId,
			stream: 'symbol',
			subRef: { kind: 'interval', start: opening.offset, end: opening.offset + opening.width },
		},
		geometry: { kind: 'polygon', polygon: geometry },
		membership: 'included',
		role: 'void',
		depth: { near: SECTION_CONTACT_METERS, far: SECTION_CONTACT_METERS },
		revealed: false,
	};
}

export function intervalRef(start: number, end: number): SectionFragment['ref']['subRef'] {
	return { kind: 'interval', start: Math.min(start, end), end: Math.max(start, end) };
}

function bandPolygon(
	frame: SectionFrame,
	floorElevation: number,
	uA: number,
	uB: number,
	bandA: WallBand,
	bandB: WallBand,
): SectionVec2[] {
	return [
		[uA, frame.v(floorElevation + bandA.bottom)],
		[uB, frame.v(floorElevation + bandB.bottom)],
		[uB, frame.v(floorElevation + bandB.top)],
		[uA, frame.v(floorElevation + bandA.top)],
	];
}

/** The cut polygons of one cell, already split at every band break and clipped. */
export function cellCutFragments(
	wall: CompiledPhysicalWall,
	cell: WallStripCell,
	frame: SectionFrame,
	floorElevation: number,
	generationId: string,
): SectionFragment[] {
	const crossing = cellCrossing(cell, frame);
	if (crossing === null) return [];
	const fragments: SectionFragment[] = [];
	const push = (
		uA: number,
		uB: number,
		bandA: WallBand,
		bandB: WallBand,
		stationA: number,
		stationB: number,
	): void => {
		const clipped = clipToCrop(
			bandPolygon(frame, floorElevation, uA, uB, bandA, bandB),
			frame.parameters.halfLength,
		);
		if (clipped === null) return;
		fragments.push(
			cutFragment(wall.wallId, generationId, clipped, intervalRef(stationA, stationB)),
		);
	};
	if (Math.abs(crossing.stationB - crossing.stationA) <= SECTION_STATION_EPSILON) {
		for (const section of wallBandSectionsAt(wall, crossing.stationA)) {
			const band = wallBandForSection(wall, section, crossing.stationA);
			if (band.top - band.bottom <= EPS) continue;
			push(crossing.uA, crossing.uB, band, band, crossing.stationA, crossing.stationB);
		}
		return fragments;
	}
	const low = crossing.stationA;
	const high = crossing.stationB;
	const stations = [low, ...wallBandBreaks(wall, low, high), high];
	for (let index = 0; index + 1 < stations.length; index += 1) {
		const stationStart = stations[index]!;
		const stationEnd = stations[index + 1]!;
		const uStart = index === 0 ? crossing.uA : cellUAtStation(cell, stationStart, frame);
		const uEnd =
			index + 2 === stations.length ? crossing.uB : cellUAtStation(cell, stationEnd, frame);
		if (uStart === null || uEnd === null) continue;
		const mid = (stationStart + stationEnd) / 2;
		for (const section of wallBandSectionsAt(wall, mid)) {
			const middle = wallBandForSection(wall, section, mid);
			if (middle.top - middle.bottom <= EPS) continue;
			push(
				uStart,
				uEnd,
				wallBandForSection(wall, section, stationStart),
				wallBandForSection(wall, section, stationEnd),
				stationStart,
				stationEnd,
			);
		}
	}
	return fragments;
}

export function openingHead(opening: CompiledOpening, station: number): number {
	if (opening.profileShape === undefined) return opening.height;
	return archProfileTopAt(opening.profileShape, station - opening.offset);
}

/** One Opening's void outline over the crossing, following the compiled arch knots. */
export function openingCutFragments(
	opening: CompiledOpening,
	pieces: readonly WallStripPiece[],
	frame: SectionFrame,
	floorElevation: number,
	generationId: string,
): SectionFragment[] {
	const fragments: SectionFragment[] = [];
	const openingStart = opening.offset;
	const openingEnd = opening.offset + opening.width;
	if (!(openingEnd - openingStart > EPS)) return fragments;
	for (const piece of pieces) {
		if (piece.kind !== 'cell') continue;
		const crossing = cellCrossing(piece, frame);
		if (crossing === null) continue;
		const low = crossing.stationA;
		const high = crossing.stationB;
		// A cut perpendicular to the Wall crosses an Opening at one station: the
		// void is its cross-section there, not a zero-length station interval.
		if (Math.abs(high - low) <= SECTION_STATION_EPSILON) {
			const station = (low + high) / 2;
			if (
				station < openingStart - SECTION_STATION_EPSILON ||
				station > openingEnd + SECTION_STATION_EPSILON
			) {
				continue;
			}
			const head = floorElevation + opening.sillHeight + openingHead(opening, station);
			const sill = floorElevation + opening.sillHeight;
			const clipped = clipToCrop(
				[
					[crossing.uA, frame.v(sill)],
					[crossing.uB, frame.v(sill)],
					[crossing.uB, frame.v(head)],
					[crossing.uA, frame.v(head)],
				],
				frame.parameters.halfLength,
			);
			if (clipped !== null) fragments.push(symbolFragment(opening, generationId, clipped));
			continue;
		}
		const overlapStart = Math.max(low, openingStart);
		const overlapEnd = Math.min(high, openingEnd);
		if (!(overlapEnd - overlapStart > SECTION_STATION_EPSILON)) continue;
		const uAtStart =
			Math.abs(overlapStart - low) <= SECTION_STATION_EPSILON
				? crossing.uA
				: cellUAtStation(piece, overlapStart, frame);
		const uAtEnd =
			Math.abs(overlapEnd - high) <= SECTION_STATION_EPSILON
				? crossing.uB
				: cellUAtStation(piece, overlapEnd, frame);
		if (uAtStart === null || uAtEnd === null) continue;
		const knots: number[] = [];
		if (opening.profileShape !== undefined) {
			for (const point of opening.profileShape.topBoundary.slice(1, -1)) {
				const station = openingStart + point[0];
				if (
					station > overlapStart + SECTION_STATION_EPSILON &&
					station < overlapEnd - SECTION_STATION_EPSILON
				) {
					knots.push(station);
				}
			}
		}
		const stations = [overlapStart, ...knots, overlapEnd];
		const lower: SectionVec2[] = [];
		const upper: SectionVec2[] = [];
		const sill = floorElevation + opening.sillHeight;
		for (const [index, station] of stations.entries()) {
			const u =
				index === 0
					? uAtStart
					: index === stations.length - 1
						? uAtEnd
						: cellUAtStation(piece, station, frame);
			if (u === null) continue;
			lower.push([u, frame.v(sill)]);
			upper.push([u, frame.v(sill + openingHead(opening, station))]);
		}
		if (lower.length < 2) continue;
		const clipped = clipToCrop([...lower, ...upper.reverse()], frame.parameters.halfLength);
		if (clipped !== null) fragments.push(symbolFragment(opening, generationId, clipped));
	}
	return fragments;
}

export function patchCutFragments(
	wall: CompiledPhysicalWall,
	patch: WallStripPatch,
	frame: SectionFrame,
	generationId: string,
): SectionFragment[] {
	const fragments: SectionFragment[] = [];
	for (const interval of lineIntervalsInRing(
		patch.polygon,
		frame.lineOrigin,
		frame.parameters.along,
	)) {
		for (const band of patch.bands) {
			const clipped = clipToCrop(
				[
					[interval.start, frame.v(band.bottomY)],
					[interval.end, frame.v(band.bottomY)],
					[interval.end, frame.v(band.topY)],
					[interval.start, frame.v(band.topY)],
				],
				frame.parameters.halfLength,
			);
			if (clipped !== null) fragments.push(cutFragment(wall.wallId, generationId, clipped, null));
		}
	}
	return fragments;
}
