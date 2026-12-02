/**
 * `wall-section.ts` — the Wall, Junction patch and Opening cut, faces and edges.
 *
 * The plan body is the V3b strip, unchanged in shape: ruled cells between
 * stations plus convex Junction-owned patches. Bands come from `wall-bands.ts`
 * (compiled `sections`, `topProfile` and arch polylines), never from a section
 * `topY`, which is a span maximum.
 *
 * A curved cell's crossing is mapped to stations through the cell's own bilinear
 * parameterization. An interior band break is solved in closed form on the
 * cell's cross-section at the break's station: the station is affine across the
 * cell, so this is the exact root of the cell's iso-station mapping.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import { LAYOUT_GEOMETRY_EPSILON } from '../../geometry/openings';
import type { CompiledOpening, CompiledPhysicalWall } from '../../geometry/types';
import type { Vec3 } from '../../kernel/types';
import {
	compiledWallStrip,
	wallStripCrossSection,
	type WallStripCell,
	type WallStripEnds,
	type WallStripPatch,
	type WallStripPiece,
} from '../../room/region/wall-strip';
import { SECTION_STATION_EPSILON, signedArea, type SectionFrame } from './frame';
import { faceOf, orientTowards, polygonNormal } from './wall-section-face';
import {
	cellCutFragments,
	crossSectionAt,
	intervalRef,
	openingCutFragments,
	openingHeadForRun,
	openingStationRuns,
	patchCutFragments,
	type OpeningStationRun,
} from './wall-cut';
import {
	type SectionFace,
	type SectionFragment,
	type SectionSourceGeometry,
	type SectionVec2,
} from './types';
import {
	wallBandBreaks,
	wallBandForSection,
	wallBandSectionsAt,
	wallStationTangent,
	type WallBand,
	wallTopAtStation,
} from './wall-bands';

const EPS = LAYOUT_GEOMETRY_EPSILON;

type OpeningJamb = {
	readonly station: number;
	readonly sill: number;
	readonly head: number;
	readonly atEnd: boolean;
};

function openingJambs(
	opening: CompiledOpening,
	runs: readonly OpeningStationRun[],
	floorElevation: number,
): OpeningJamb[] {
	const first = runs[0];
	const last = runs.at(-1);
	if (first === undefined || last === undefined) return [];
	const sill = floorElevation + opening.sillHeight;
	// A wrapped Opening has no jamb at the host's seam.
	return [
		{
			station: first.start,
			sill,
			head: sill + openingHeadForRun(opening, first, first.start),
			atEnd: false,
		},
		{
			station: last.end,
			sill,
			head: sill + openingHeadForRun(opening, last, last.end),
			atEnd: true,
		},
	];
}

function bandEdgeHeights(
	band: WallBand,
	elevation: number,
	jambHeights: readonly number[],
): number[] {
	const bottom = elevation + band.bottom;
	const top = elevation + band.top;
	const interior = jambHeights.filter(
		(height) => height > bottom + SECTION_STATION_EPSILON && height < top - SECTION_STATION_EPSILON,
	);
	return [bottom, ...interior, top];
}

function sideVertices(
	start: LayoutVec2,
	end: LayoutVec2,
	startHeights: readonly number[],
	endHeights: readonly number[],
): Vec3[] {
	return [
		[start[0], startHeights[0]!, start[1]],
		...endHeights.map((height): Vec3 => [end[0], height, end[1]]),
		...startHeights
			.slice(1)
			.reverse()
			.map((height): Vec3 => [start[0], height, start[1]]),
	];
}

function cellFaces(
	wall: CompiledPhysicalWall,
	cell: WallStripCell,
	jambs: readonly OpeningJamb[],
	floorElevation: number,
	drawBaseFace: boolean,
): SectionFace[] {
	const faces: SectionFace[] = [];
	const low = Math.min(cell.stationA, cell.stationB);
	const high = Math.max(cell.stationA, cell.stationB);
	const stations = [low, ...wallBandBreaks(wall, low, high), high];
	// Split the long edge beside a void into the same spans as its neighbors.
	// The sill and lintel spans are material seams, while the jamb span belongs to the Opening.
	const jambHeights = stations.map((station) => {
		const heights = jambs
			.filter((jamb) => Math.abs(jamb.station - station) <= SECTION_STATION_EPSILON)
			.flatMap(({ sill, head }) => [sill, head]);
		return [...new Set(heights)].sort((a, b) => a - b);
	});
	for (let index = 0; index + 1 < stations.length; index += 1) {
		const stationA = stations[index]!;
		const stationB = stations[index + 1]!;
		const mid = (stationA + stationB) / 2;
		const startSection = crossSectionAt(cell, stationA);
		const endSection = crossSectionAt(cell, stationB);
		const tangent = wallStationTangent(wall, mid);
		const outward: Vec3 = [-tangent[1], 0, tangent[0]];
		for (const section of wallBandSectionsAt(wall, mid)) {
			const middle = wallBandForSection(wall, section, mid);
			if (middle.top - middle.bottom <= EPS) continue;
			const start = wallBandForSection(wall, section, stationA);
			const end = wallBandForSection(wall, section, stationB);
			const startHeights = bandEdgeHeights(start, floorElevation, jambHeights[index]!);
			const endHeights = bandEdgeHeights(end, floorElevation, jambHeights[index + 1]!);
			const front = sideVertices(startSection.front, endSection.front, startHeights, endHeights);
			const back = sideVertices(startSection.back, endSection.back, startHeights, endHeights);
			const negative: Vec3 = [-outward[0], 0, -outward[2]];
			faces.push(
				faceOf({
					sourceId: wall.wallId,
					sourceKind: 'wall',
					role: 'body',
					subRef: intervalRef(stationA, stationB),
					vertices: orientTowards(front, outward),
					normal: outward,
					seam: `wall:${wall.wallId}:front`,
				}),
				faceOf({
					sourceId: wall.wallId,
					sourceKind: 'wall',
					role: 'body',
					subRef: intervalRef(stationA, stationB),
					vertices: orientTowards(back, negative),
					normal: negative,
					seam: `wall:${wall.wallId}:back`,
				}),
			);
			// The Wall's own base closes the body where the band starts at its base.
			// A lintel's underside is the Opening's head face, so it is not repeated
			// here; a band that starts above the base is not this subject's bottom.
			// This is the foot a raised datum draws the Wall on.
			if (drawBaseFace && start.bottom <= EPS && end.bottom <= EPS) {
				const baseA = floorElevation + start.bottom;
				const baseB = floorElevation + end.bottom;
				const underside: Vec3[] = [
					[startSection.front[0], baseA, startSection.front[1]],
					[startSection.back[0], baseA, startSection.back[1]],
					[endSection.back[0], baseB, endSection.back[1]],
					[endSection.front[0], baseB, endSection.front[1]],
				];
				faces.push(
					faceOf({
						sourceId: wall.wallId,
						sourceKind: 'wall',
						role: 'body',
						subRef: intervalRef(stationA, stationB),
						vertices: orientTowards(underside, [0, -1, 0]),
						normal: [0, -1, 0],
						seam: `wall:${wall.wallId}:bottom`,
					}),
				);
			}
		}
		// A top face exists only where material reaches the nominal top. A
		// flush-head Opening leaves no lintel, so its cell has no top there.
		const nominalTop = wallTopAtStation(wall, mid);
		const reachesTop = wallBandSectionsAt(wall, mid).some((section) => {
			const band = wallBandForSection(wall, section, mid);
			return band.top >= nominalTop - EPS;
		});
		if (!reachesTop) continue;
		const topA = floorElevation + wallTopAtStation(wall, stationA);
		const topB = floorElevation + wallTopAtStation(wall, stationB);
		const topFrontA: Vec3 = [startSection.front[0], topA, startSection.front[1]];
		const topFrontB: Vec3 = [endSection.front[0], topB, endSection.front[1]];
		const topBackA: Vec3 = [startSection.back[0], topA, startSection.back[1]];
		const topBackB: Vec3 = [endSection.back[0], topB, endSection.back[1]];
		for (const triangle of [
			[topFrontA, topFrontB, topBackB],
			[topFrontA, topBackB, topBackA],
		]) {
			const normal = polygonNormal(triangle);
			if (Math.hypot(normal[0], normal[1], normal[2]) <= EPS) continue;
			const oriented = normal[1] >= 0 ? triangle : [...triangle].reverse();
			faces.push(
				faceOf({
					sourceId: wall.wallId,
					sourceKind: 'wall',
					role: 'body',
					subRef: intervalRef(stationA, stationB),
					vertices: oriented,
					normal: polygonNormal(oriented),
					seam: `wall:${wall.wallId}:top`,
				}),
			);
		}
	}
	return faces;
}

type OpeningOverlap = {
	readonly cell: WallStripCell;
	readonly start: number;
	readonly end: number;
	readonly run: OpeningStationRun;
};

/**
 * Every planar piece of one Opening's reveal surface, over the compiled strip.
 *
 * The Opening is one interval per host cell (plus the wrapped piece of a closed
 * host), never a chord between its end cross-sections. Heads are triangles, so
 * each is exactly planar even on a curved host; jamb planes come from their own
 * cross-section, so a reused start tangent cannot tilt the far jamb. A window also
 * gets its sill. Every face names the host Wall so suppression can hand the shared
 * stroke to the Opening.
 */
function openingFaces(
	wall: CompiledPhysicalWall,
	opening: CompiledOpening,
	pieces: readonly WallStripPiece[],
	floorElevation: number,
): SectionFace[] {
	const faces: SectionFace[] = [];
	const subRef: SectionFragment['ref']['subRef'] = {
		kind: 'interval',
		start: opening.offset,
		end: opening.offset + opening.width,
	};
	const runs = openingStationRuns(wall, opening);
	const sill = floorElevation + opening.sillHeight;
	const seamOf = (part: string): string => `opening:${opening.openingId}:${part}`;
	const overlaps: OpeningOverlap[] = [];
	for (const run of runs) {
		for (const piece of pieces) {
			if (piece.kind !== 'cell') continue;
			const low = Math.min(piece.stationA, piece.stationB);
			const high = Math.max(piece.stationA, piece.stationB);
			const start = Math.max(low, run.start);
			const end = Math.min(high, run.end);
			if (end - start > EPS) overlaps.push({ cell: piece, start, end, run });
		}
	}
	for (const { station, sill: bottom, head: top, atEnd } of openingJambs(
		opening,
		runs,
		floorElevation,
	)) {
		const section = wallStripCrossSection(pieces, station);
		if (section === null) continue;
		const edgeX = section.back[0] - section.front[0];
		const edgeZ = section.back[1] - section.front[1];
		const edgeLength = Math.hypot(edgeX, edgeZ);
		if (!(edgeLength > EPS)) continue;
		let normal: Vec3 = [-edgeZ / edgeLength, 0, edgeX / edgeLength];
		const tangent = wallStationTangent(wall, Math.min(station, wall.length));
		const desired: Vec3 = atEnd ? [-tangent[0], 0, -tangent[1]] : [tangent[0], 0, tangent[1]];
		if (normal[0] * desired[0] + normal[2] * desired[2] < 0) normal = [-normal[0], 0, -normal[2]];
		const vertices: Vec3[] = [
			[section.front[0], bottom, section.front[1]],
			[section.back[0], bottom, section.back[1]],
			[section.back[0], top, section.back[1]],
			[section.front[0], top, section.front[1]],
		];
		faces.push(
			faceOf({
				sourceId: opening.openingId,
				sourceKind: 'opening',
				role: 'jamb',
				subRef,
				vertices: orientTowards(vertices, normal),
				normal,
				seam: seamOf(`jamb:${atEnd ? 'end' : 'start'}`),
				hostWallId: wall.wallId,
			}),
		);
	}
	for (const overlap of overlaps) {
		const knots: number[] = [];
		if (opening.profileShape !== undefined) {
			for (const point of opening.profileShape.topBoundary.slice(1, -1)) {
				const station = overlap.run.start - overlap.run.localBase + point[0];
				if (station > overlap.start + EPS && station < overlap.end - EPS) {
					knots.push(station);
				}
			}
		}
		const stations = [overlap.start, ...knots, overlap.end];
		for (let index = 0; index + 1 < stations.length; index += 1) {
			const stationA = stations[index]!;
			const stationB = stations[index + 1]!;
			if (!(stationB - stationA > 1e-9)) continue;
			const sectionA = crossSectionAt(overlap.cell, stationA);
			const sectionB = crossSectionAt(overlap.cell, stationB);
			const heightA = sill + openingHeadForRun(opening, overlap.run, stationA);
			const heightB = sill + openingHeadForRun(opening, overlap.run, stationB);
			const frontA: Vec3 = [sectionA.front[0], heightA, sectionA.front[1]];
			const backA: Vec3 = [sectionA.back[0], heightA, sectionA.back[1]];
			const frontB: Vec3 = [sectionB.front[0], heightB, sectionB.front[1]];
			const backB: Vec3 = [sectionB.back[0], heightB, sectionB.back[1]];
			for (const triangle of [
				[frontA, backA, backB],
				[frontA, backB, frontB],
			]) {
				const normal = polygonNormal(triangle);
				if (Math.hypot(normal[0], normal[1], normal[2]) <= EPS) continue;
				const oriented = normal[1] <= 0 ? triangle : [...triangle].reverse();
				faces.push(
					faceOf({
						sourceId: opening.openingId,
						sourceKind: 'opening',
						role: 'head',
						subRef,
						vertices: oriented,
						normal: polygonNormal(oriented),
						seam: seamOf('head'),
						hostWallId: wall.wallId,
					}),
				);
			}
		}
		if (opening.sillHeight > EPS) {
			const sectionA = crossSectionAt(overlap.cell, overlap.start);
			const sectionB = crossSectionAt(overlap.cell, overlap.end);
			const quad: Vec3[] = [
				[sectionA.front[0], sill, sectionA.front[1]],
				[sectionA.back[0], sill, sectionA.back[1]],
				[sectionB.back[0], sill, sectionB.back[1]],
				[sectionB.front[0], sill, sectionB.front[1]],
			];
			faces.push(
				faceOf({
					sourceId: opening.openingId,
					sourceKind: 'opening',
					role: 'sill',
					subRef,
					vertices: orientTowards(quad, [0, 1, 0]),
					normal: [0, 1, 0],
					seam: seamOf('sill'),
					hostWallId: wall.wallId,
				}),
			);
		}
	}
	return faces;
}

function patchFaces(
	wall: CompiledPhysicalWall,
	patch: WallStripPatch,
	drawBaseFace: boolean,
): SectionFace[] {
	const faces: SectionFace[] = [];
	let polygon = [...patch.polygon];
	if (signedArea(polygon as SectionVec2[]) < 0) polygon = [...polygon].reverse();
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const dx = b[0] - a[0];
		const dz = b[1] - a[1];
		const length = Math.hypot(dx, dz);
		if (!(length > 1e-9)) continue;
		const normal: Vec3 = [dz / length, 0, -dx / length];
		for (const band of patch.bands) {
			const vertices: Vec3[] = [
				[a[0], band.bottomY, a[1]],
				[b[0], band.bottomY, b[1]],
				[b[0], band.topY, b[1]],
				[a[0], band.topY, a[1]],
			];
			faces.push(
				faceOf({
					sourceId: wall.wallId,
					sourceKind: 'wall',
					role: 'body',
					subRef: null,
					vertices: orientTowards(vertices, normal),
					normal,
					seam: `patch:${wall.wallId}:${patch.end}:${patch.source}`,
				}),
			);
		}
	}
	// A Junction patch's own base closes the partition at the same datum as the
	// Walls it joins. Patch bands are already in world metres.
	for (const band of drawBaseFace ? patch.bands : []) {
		const underside = polygon.map(([x, z]): Vec3 => [x, band.bottomY, z]);
		faces.push(
			faceOf({
				sourceId: wall.wallId,
				sourceKind: 'wall',
				role: 'body',
				subRef: null,
				vertices: orientTowards(underside, [0, -1, 0]),
				normal: [0, -1, 0],
				seam: `patch:${wall.wallId}:${patch.end}:${patch.source}:bottom`,
			}),
		);
	}
	return faces;
}

/**
 * The Wall's own fragments plus one record per hosted Opening.
 *
 * Openings are separate sources: their eligibility is decided independently of
 * their host Wall, so they are returned beside it rather than folded into it.
 */
/** A free Wall end: one vertical cap per solid band, normal outward along the wall. */
function endCapFaces(
	wall: CompiledPhysicalWall,
	pieces: readonly WallStripPiece[],
	end: 'start' | 'end',
	floorElevation: number,
): SectionFace[] {
	const station = end === 'start' ? 0 : wall.length;
	const section = wallStripCrossSection(pieces, station);
	if (section === null) return [];
	const tangent = wallStationTangent(wall, station);
	const outward: Vec3 =
		end === 'start' ? [-tangent[0], 0, -tangent[1]] : [tangent[0], 0, tangent[1]];
	let subRef: SectionFace['subRef'] = null;
	for (const piece of pieces) {
		if (piece.kind !== 'cell') continue;
		const low = Math.min(piece.stationA, piece.stationB);
		const high = Math.max(piece.stationA, piece.stationB);
		if (station >= low - EPS && station <= high + EPS) {
			subRef = intervalRef(low, high);
			break;
		}
	}
	const faces: SectionFace[] = [];
	for (const band of wallBandSectionsAt(wall, station)) {
		const at = wallBandForSection(wall, band, station);
		if (at.top - at.bottom <= EPS) continue;
		const quad: Vec3[] = [
			[section.front[0], floorElevation + at.bottom, section.front[1]],
			[section.back[0], floorElevation + at.bottom, section.back[1]],
			[section.back[0], floorElevation + at.top, section.back[1]],
			[section.front[0], floorElevation + at.top, section.front[1]],
		];
		faces.push(
			faceOf({
				sourceId: wall.wallId,
				sourceKind: 'wall',
				role: 'body',
				subRef,
				vertices: orientTowards(quad, outward),
				normal: outward,
				seam: `wall:${wall.wallId}:cap:${end}`,
			}),
		);
	}
	return faces;
}

export function wallSectionGeometry(input: {
	readonly wall: CompiledPhysicalWall;
	readonly ends: WallStripEnds | undefined;
	readonly floorElevation: number;
	readonly frame: SectionFrame;
	readonly generationId: string;
}): SectionSourceGeometry[] {
	const { wall, ends, floorElevation, frame, generationId } = input;
	// A base at the Section datum is already the sheet's floor line. Only a Wall on
	// another base needs its own bottom face, so the same-datum census is unchanged.
	const drawBaseFace = Math.abs(floorElevation - frame.parameters.datumMeters) > EPS;
	const pieces = compiledWallStrip(wall, ends, floorElevation);
	const jambs = wall.openings.flatMap((opening) =>
		openingJambs(opening, openingStationRuns(wall, opening), floorElevation),
	);
	const cut: SectionFragment[] = [];
	const faces: SectionFace[] = [];
	for (const piece of pieces) {
		if (piece.kind === 'cell') {
			cut.push(...cellCutFragments(wall, piece, frame, floorElevation, generationId));
			faces.push(...cellFaces(wall, piece, jambs, floorElevation, drawBaseFace));
		} else {
			cut.push(...patchCutFragments(wall, piece, frame, generationId));
			faces.push(...patchFaces(wall, piece, drawBaseFace));
		}
	}
	if (ends?.start == null) faces.push(...endCapFaces(wall, pieces, 'start', floorElevation));
	if (ends?.end == null) faces.push(...endCapFaces(wall, pieces, 'end', floorElevation));
	const openingRecords: SectionSourceGeometry[] = wall.openings.map((opening) => ({
		sourceId: opening.openingId,
		sourceKind: 'opening',
		cut: [],
		symbol: openingCutFragments(wall, opening, pieces, frame, floorElevation, generationId),
		faces: openingFaces(wall, opening, pieces, floorElevation),
	}));
	return [{ sourceId: wall.wallId, sourceKind: 'wall', cut, symbol: [], faces }, ...openingRecords];
}

/** The Wall's plan body: every strip piece, for membership. */
export function wallBody(
	wall: CompiledPhysicalWall,
	ends: WallStripEnds | undefined,
	floorElevation: number,
): LayoutVec2[][] {
	const body: LayoutVec2[][] = [];
	for (const piece of compiledWallStrip(wall, ends, floorElevation)) {
		if (piece.kind === 'cell') body.push([piece.fa, piece.fb, piece.bb, piece.ba]);
		else body.push([...piece.polygon]);
	}
	return body;
}

/**
 * One Opening's plan body: the host strip over its own station interval.
 *
 * The body follows every host cell (and the wrapped piece of a closed host), so
 * a bowed Wall's Opening crosses the slab where its compiled strip does instead
 * of being replaced by one chord between its two end cross-sections.
 */
export function openingBody(
	wall: CompiledPhysicalWall,
	opening: CompiledOpening,
	ends: WallStripEnds | undefined,
	floorElevation: number,
): LayoutVec2[][] {
	const pieces = compiledWallStrip(wall, ends, floorElevation);
	const body: LayoutVec2[][] = [];
	for (const run of openingStationRuns(wall, opening)) {
		for (const piece of pieces) {
			if (piece.kind !== 'cell') continue;
			const low = Math.min(piece.stationA, piece.stationB);
			const high = Math.max(piece.stationA, piece.stationB);
			const start = Math.max(low, run.start);
			const end = Math.min(high, run.end);
			if (!(end - start > EPS)) continue;
			const atStart = crossSectionAt(piece, start);
			const atEnd = crossSectionAt(piece, end);
			body.push([atStart.front, atEnd.front, atEnd.back, atStart.back]);
		}
	}
	return body;
}
