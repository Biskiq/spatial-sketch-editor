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
import { signedArea, type SectionFrame } from './frame';
import {
	cellCutFragments,
	crossSectionAt,
	intervalRef,
	openingCutFragments,
	openingHead,
	patchCutFragments,
} from './wall-cut';
import {
	type SectionFace,
	type SectionFragment,
	type SectionFragmentRole,
	type SectionSourceGeometry,
	type SectionVec2,
} from './types';
import {
	wallBandBreaks,
	wallBandForSection,
	wallBandSectionsAt,
	wallStationTangent,
	wallTopAtStation,
} from './wall-bands';

const EPS = LAYOUT_GEOMETRY_EPSILON;

function polygonNormal(points: readonly Vec3[]): Vec3 {
	let nx = 0;
	let ny = 0;
	let nz = 0;
	for (let index = 0; index < points.length; index += 1) {
		const a = points[index]!;
		const b = points[(index + 1) % points.length]!;
		nx += (a[1] - b[1]) * (a[2] + b[2]);
		ny += (a[2] - b[2]) * (a[0] + b[0]);
		nz += (a[0] - b[0]) * (a[1] + b[1]);
	}
	return [nx, ny, nz];
}

function orientTowards(points: Vec3[], desired: Vec3): Vec3[] {
	const normal = polygonNormal(points);
	const dot = normal[0] * desired[0] + normal[1] * desired[1] + normal[2] * desired[2];
	return dot >= 0 ? points : [...points].reverse();
}

function faceOf(input: {
	readonly sourceId: string;
	readonly sourceKind: 'wall' | 'opening';
	readonly role: SectionFragmentRole;
	readonly subRef: SectionFragment['ref']['subRef'];
	readonly vertices: Vec3[];
	readonly normal: Vec3;
	readonly seam: string;
	readonly hostWallId?: string;
}): SectionFace {
	return {
		sourceId: input.sourceId,
		sourceKind: input.sourceKind,
		role: input.role,
		subRef: input.subRef,
		vertices: input.vertices,
		normal: input.normal,
		seam: input.seam,
		convex: true,
		...(input.hostWallId === undefined ? {} : { hostWallId: input.hostWallId }),
	};
}

function cellFaces(
	wall: CompiledPhysicalWall,
	cell: WallStripCell,
	_frame: SectionFrame,
	floorElevation: number,
): SectionFace[] {
	const faces: SectionFace[] = [];
	const low = Math.min(cell.stationA, cell.stationB);
	const high = Math.max(cell.stationA, cell.stationB);
	const stations = [low, ...wallBandBreaks(wall, low, high), high];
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
			const front: Vec3[] = [
				[startSection.front[0], floorElevation + start.bottom, startSection.front[1]],
				[endSection.front[0], floorElevation + end.bottom, endSection.front[1]],
				[endSection.front[0], floorElevation + end.top, endSection.front[1]],
				[startSection.front[0], floorElevation + start.top, startSection.front[1]],
			];
			const back: Vec3[] = [
				[startSection.back[0], floorElevation + start.bottom, startSection.back[1]],
				[endSection.back[0], floorElevation + end.bottom, endSection.back[1]],
				[endSection.back[0], floorElevation + end.top, endSection.back[1]],
				[startSection.back[0], floorElevation + start.top, startSection.back[1]],
			];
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
		}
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
	const sectionAt = (station: number): { front: LayoutVec2; back: LayoutVec2 } | null => {
		for (const piece of pieces) {
			if (piece.kind !== 'cell') continue;
			if (station < Math.min(piece.stationA, piece.stationB) - EPS) continue;
			if (station > Math.max(piece.stationA, piece.stationB) + EPS) continue;
			return crossSectionAt(piece, station);
		}
		return null;
	};
	const tangent = wallStationTangent(wall, opening.offset);
	const jamb = (station: number, sign: 1 | -1): void => {
		const section = sectionAt(station);
		if (section === null) return;
		const bottom = floorElevation + opening.sillHeight;
		const top = bottom + openingHead(opening, station);
		const normal: Vec3 = [sign * tangent[0], 0, sign * tangent[1]];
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
				seam: `opening:${opening.openingId}:jamb:${sign === 1 ? 'start' : 'end'}`,
				hostWallId: wall.wallId,
			}),
		);
	};
	jamb(opening.offset, 1);
	jamb(opening.offset + opening.width, -1);
	const knots: number[] = [];
	if (opening.profileShape !== undefined) {
		for (const point of opening.profileShape.topBoundary.slice(1, -1)) {
			knots.push(opening.offset + point[0]);
		}
	}
	const stations = [opening.offset, ...knots, opening.offset + opening.width];
	for (let index = 0; index + 1 < stations.length; index += 1) {
		const stationA = stations[index]!;
		const stationB = stations[index + 1]!;
		if (!(Math.abs(stationB - stationA) > 1e-9)) continue;
		const sectionA = sectionAt(stationA);
		const sectionB = sectionAt(stationB);
		if (sectionA === null || sectionB === null) continue;
		const heightA = floorElevation + opening.sillHeight + openingHead(opening, stationA);
		const heightB = floorElevation + opening.sillHeight + openingHead(opening, stationB);
		const quad: Vec3[] = [
			[sectionA.front[0], heightA, sectionA.front[1]],
			[sectionA.back[0], heightA, sectionA.back[1]],
			[sectionB.back[0], heightB, sectionB.back[1]],
			[sectionB.front[0], heightB, sectionB.front[1]],
		];
		const quadNormal = polygonNormal(quad);
		const oriented = quadNormal[1] <= 0 ? quad : [...quad].reverse();
		faces.push(
			faceOf({
				sourceId: opening.openingId,
				sourceKind: 'opening',
				role: 'head',
				subRef,
				vertices: oriented,
				normal: polygonNormal(oriented),
				seam: `opening:${opening.openingId}:head`,
				hostWallId: wall.wallId,
			}),
		);
	}
	return faces;
}

function patchFaces(wall: CompiledPhysicalWall, patch: WallStripPatch): SectionFace[] {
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
	const pieces = compiledWallStrip(wall, ends, floorElevation);
	const cut: SectionFragment[] = [];
	const faces: SectionFace[] = [];
	for (const piece of pieces) {
		if (piece.kind === 'cell') {
			cut.push(...cellCutFragments(wall, piece, frame, floorElevation, generationId));
			faces.push(...cellFaces(wall, piece, frame, floorElevation));
		} else {
			cut.push(...patchCutFragments(wall, piece, frame, generationId));
			faces.push(...patchFaces(wall, piece));
		}
	}
	if (ends?.start == null) faces.push(...endCapFaces(wall, pieces, 'start', floorElevation));
	if (ends?.end == null) faces.push(...endCapFaces(wall, pieces, 'end', floorElevation));
	const openingRecords: SectionSourceGeometry[] = wall.openings.map((opening) => ({
		sourceId: opening.openingId,
		sourceKind: 'opening',
		cut: [],
		symbol: openingCutFragments(opening, pieces, frame, floorElevation, generationId),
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

/** One Opening's plan body: the host strip over its own station interval. */
export function openingBody(
	wall: CompiledPhysicalWall,
	opening: CompiledOpening,
	ends: WallStripEnds | undefined,
	floorElevation: number,
): LayoutVec2[][] {
	const pieces = compiledWallStrip(wall, ends, floorElevation);
	const start = wallStripCrossSection(pieces, opening.offset);
	const end = wallStripCrossSection(pieces, opening.offset + opening.width);
	if (start === null || end === null) return [];
	return [[start.front, end.front, end.back, start.back]];
}
