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

export type OpeningStationRun = {
	readonly start: number;
	readonly end: number;
	/** Offset from `station − start` into the Opening's own arch coordinate. */
	readonly localBase: number;
};

function wallIsClosed(wall: CompiledPhysicalWall): boolean {
	const samples = wall.samples;
	if (samples.length < 3) return false;
	const first = samples[0]!;
	const last = samples[samples.length - 1]!;
	if (Math.hypot(first.point[0] - last.point[0], first.point[1] - last.point[1]) > 1e-6)
		return false;
	return first.tangent[0] * last.tangent[0] + first.tangent[1] * last.tangent[1] >= 1 - 1e-6;
}

/**
 * The Opening's station interval, split at a closed host's seam.
 *
 * A wrapped Opening is one authored interval that crosses `station = length`:
 * the second run is the piece on the far side of the seam, in host stations, and
 * `localBase` maps it back into the Opening's own arch coordinate.
 */
export function openingStationRuns(
	wall: CompiledPhysicalWall,
	opening: CompiledOpening,
): OpeningStationRun[] {
	const length = wall.length;
	const start = Math.max(0, Math.min(opening.offset, length));
	const end = opening.offset + opening.width;
	if (end <= length + EPS) return [{ start, end: Math.min(end, length), localBase: 0 }];
	if (!wallIsClosed(wall)) return [{ start, end: length, localBase: 0 }];
	const runs: OpeningStationRun[] = [];
	if (length - start > EPS) runs.push({ start, end: length, localBase: 0 });
	const wrapped = end - length;
	if (wrapped > EPS)
		runs.push({ start: 0, end: Math.min(wrapped, length), localBase: length - opening.offset });
	return runs;
}

/** The head height inside one run, in world metres above the Opening's sill. */
export function openingHeadForRun(
	opening: CompiledOpening,
	run: OpeningStationRun,
	station: number,
): number {
	if (opening.profileShape === undefined) return opening.height;
	return archProfileTopAt(opening.profileShape, station - run.start + run.localBase);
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
	hostWallId: string,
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
		hostWallId,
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

type CropInsertion = { readonly station: number; readonly u: number };

/**
 * The stations where the crop edge falls inside one cell's crossing.
 *
 * A cell's `u(s)` is a projective map, so a crop vertex may not sit on the chord
 * between two band evaluations. The crop boundary is inserted into the station
 * run instead, and its height is evaluated exactly at the solved station. The
 * chain keeps its class C meaning between class E vertices, and the crop vertex
 * itself is class E.
 */
function cropInsertions(
	cell: WallStripCell,
	frame: SectionFrame,
	from: number,
	to: number,
	uFrom: number,
	uTo: number,
): CropInsertion[] {
	if (!(to - from > SECTION_STATION_EPSILON)) return [];
	const boundary = frame.parameters.halfLength;
	const low = Math.min(uFrom, uTo);
	const high = Math.max(uFrom, uTo);
	const insertions: CropInsertion[] = [];
	for (const target of [-boundary, boundary]) {
		if (!(target > low + 1e-9 && target < high - 1e-9)) continue;
		let previous = from;
		let previousU = cellUAtStation(cell, from, frame);
		let found: number | null = null;
		for (let index = 1; index <= 64 && found === null; index += 1) {
			const station = from + ((to - from) * index) / 64;
			const u = cellUAtStation(cell, station, frame);
			if (u === null) {
				previous = station;
				previousU = null;
				continue;
			}
			if (previousU !== null) {
				const before = previousU - target;
				const after = u - target;
				if (before < 0 !== after < 0 || Math.abs(after) <= 1e-12) {
					let a = previous;
					let b = station;
					let valueA = before;
					for (let iteration = 0; iteration < 80; iteration += 1) {
						const mid = (a + b) / 2;
						const midU = cellUAtStation(cell, mid, frame);
						if (midU === null) break;
						const value = midU - target;
						if (Math.abs(value) <= 1e-15) {
							a = mid;
							b = mid;
							break;
						}
						if (valueA < 0 === value < 0) {
							a = mid;
							valueA = value;
						} else b = mid;
					}
					found = (a + b) / 2;
				}
			}
			previous = station;
			previousU = u;
		}
		if (found !== null) insertions.push({ station: found, u: target });
	}
	insertions.sort((left, right) => left.station - right.station);
	return insertions;
}

function sortedStations(stations: readonly number[]): number[] {
	return [...stations].sort((left, right) => left - right);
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
	const insertions = cropInsertions(cell, frame, low, high, crossing.uA, crossing.uB);
	const stations = sortedStations([
		low,
		...wallBandBreaks(wall, low, high),
		...insertions.map((entry) => entry.station),
		high,
	]);
	const uAt = (station: number, fallback: number | null): number | null => {
		const insertion = insertions.find((entry) => Math.abs(entry.station - station) <= 1e-12);
		if (insertion !== undefined) return insertion.u;
		return cellUAtStation(cell, station, frame) ?? fallback;
	};
	for (let index = 0; index + 1 < stations.length; index += 1) {
		const stationStart = stations[index]!;
		const stationEnd = stations[index + 1]!;
		if (!(stationEnd - stationStart > 1e-12)) continue;
		const uStart = index === 0 ? crossing.uA : uAt(stationStart, null);
		const uEnd = index + 2 === stations.length ? crossing.uB : uAt(stationEnd, null);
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
	wall: CompiledPhysicalWall,
	opening: CompiledOpening,
	pieces: readonly WallStripPiece[],
	frame: SectionFrame,
	floorElevation: number,
	generationId: string,
): SectionFragment[] {
	const fragments: SectionFragment[] = [];
	const runs = openingStationRuns(wall, opening);
	if (runs.length === 0) return fragments;
	const sill = floorElevation + opening.sillHeight;
	for (const run of runs) {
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
					station < run.start - SECTION_STATION_EPSILON ||
					station > run.end + SECTION_STATION_EPSILON
				) {
					continue;
				}
				const head = sill + openingHeadForRun(opening, run, station);
				const clipped = clipToCrop(
					[
						[crossing.uA, frame.v(sill)],
						[crossing.uB, frame.v(sill)],
						[crossing.uB, frame.v(head)],
						[crossing.uA, frame.v(head)],
					],
					frame.parameters.halfLength,
				);
				if (clipped !== null)
					fragments.push(symbolFragment(opening, generationId, clipped, wall.wallId));
				continue;
			}
			const overlapStart = Math.max(low, run.start);
			const overlapEnd = Math.min(high, run.end);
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
			const insertions = cropInsertions(piece, frame, overlapStart, overlapEnd, uAtStart, uAtEnd);
			const knots: number[] = [];
			if (opening.profileShape !== undefined) {
				for (const point of opening.profileShape.topBoundary.slice(1, -1)) {
					const station = run.start - run.localBase + point[0];
					if (
						station > overlapStart + SECTION_STATION_EPSILON &&
						station < overlapEnd - SECTION_STATION_EPSILON
					) {
						knots.push(station);
					}
				}
			}
			const stations = sortedStations([
				overlapStart,
				...knots,
				...insertions.map((entry) => entry.station),
				overlapEnd,
			]);
			const uAt = (station: number, index: number): number | null => {
				if (Math.abs(station - overlapStart) <= 1e-12) return uAtStart;
				if (Math.abs(station - overlapEnd) <= 1e-12) return uAtEnd;
				const insertion = insertions.find((entry) => Math.abs(entry.station - station) <= 1e-12);
				if (insertion !== undefined) return insertion.u;
				if (Math.abs(station - low) <= SECTION_STATION_EPSILON && index === 0) return crossing.uA;
				if (Math.abs(station - high) <= SECTION_STATION_EPSILON && index === stations.length - 1)
					return crossing.uB;
				return cellUAtStation(piece, station, frame);
			};
			const lower: SectionVec2[] = [];
			const upper: SectionVec2[] = [];
			for (const [index, station] of stations.entries()) {
				if (index > 0 && !(station - stations[index - 1]! > 1e-12)) continue;
				const u = uAt(station, index);
				if (u === null) continue;
				lower.push([u, frame.v(sill)]);
				upper.push([u, frame.v(sill + openingHeadForRun(opening, run, station))]);
			}
			if (lower.length < 2) continue;
			const clipped = clipToCrop([...lower, ...upper.reverse()], frame.parameters.halfLength);
			if (clipped !== null)
				fragments.push(symbolFragment(opening, generationId, clipped, wall.wallId));
		}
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
