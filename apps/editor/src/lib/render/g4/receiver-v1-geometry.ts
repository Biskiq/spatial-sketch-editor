/**
 * G4 Stage 2c · B3 V1 geometry integration.
 *
 * Builds receiver mesh ownership, barrier grouping and coverage directly from
 * real V1 `OpticalScene` geometry:
 * - opaque receiving sides become planar chart cells via `occurrencePatches`,
 * - closed solids cut contacts through `contactSplit` (exposed surface only),
 * - alpha-cutout materials use conservative coverage geometry and texel/
 *   vertex-alpha bounds over the real V1 material texture predicate,
 * - mirrored instances keep determinant/winding parity in their chart frame,
 *   barrier group and component so front/back side isolation cannot leak.
 *
 * Chart seams remain identity-only: no cross-chart seam is proved by default,
 * and a non-identity transform is rejected.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	contactSplit,
	contactUnderDielectric,
	solidOf,
	solidOfCooperative,
	touchingSolids,
	type Solid,
} from '../diffuse/contact';
import {
	occurrencePatches,
	occurrencePatchesCooperative,
	type PatchGeometry,
} from '../diffuse/patches';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { OpticalMaterial } from '../optics/types';
import type { SliceClock } from '../optics/cooperative';
import {
	encodeCanonicalTuple,
	freezeContract,
	freezeOwned,
	issue,
	type ValidationIssue,
} from './contract';
import { createChartBoxIndex } from './chart-box-index';
import {
	cellsOf,
	cutsOf,
	keepPatches,
	patchesKept,
	piecesKept,
	type CutCell,
	type KeptPatches,
} from './kept-cuts';
import { hashString128 } from './measure-stage';
import { areaOf } from './receiver-areas';
import {
	clipPolygonByConvex,
	clipPolygonToRect,
	polygonArea,
	roundingArea,
	type Point2,
	type Polygon2,
} from './chart-geometry';
import {
	createReceiverMesh,
	createReceiverMeshCooperative,
	getRegisteredReceiverMeshSupport,
	plainDataAccountedBytes,
	plainDataAccountedBytesCooperative,
	type CoverageQuadrantClass,
	type ReceiverBounds,
	type ReceiverLeafSpec,
	type ReceiverMesh,
	type ReceiverMeshSupportRegistration,
	type ReceiverSeamProof,
} from './receiver-coverage';

export const V1_SEAM_POLICY = 'identity-only' as const;

export type V1ReceiverGeometryOptions = {
	readonly scene: OpticalScene;
	readonly partitionGeneration: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	/** Patch grid edge in metres (default 0.5 m). */
	readonly patchSizeM?: number;
	readonly occurrencePaths?: readonly string[];
	readonly maxQuadratureDepth?: number;
	/**
	 * Stage 6a · receiver leaf edge in metres. Exactly clipped (non-alpha) patch
	 * rectangles split into a uniform sub-grid of at most this edge, so the
	 * caustic field resolves below the D1 patch size while every D1 patch
	 * keeps its one binding. Omitted: one leaf per patch (Stage 2c behaviour).
	 */
	readonly cellSizeM?: number;
	/** WS9 · the edge for the patch at this point, where it is not `cellSizeM` (`receiver-areas.ts`). */
	readonly cellSizeAt?: (centroid: Vec3) => number;
	/** One cell for a patch that no traced light can reach (`outwardPatches`), whatever `cellSizeM`. */
	readonly wholeOutward?: boolean;
	/** Stage 6a · refuse (`receiver-leaf-budget-exceeded`) above this many leaves. */
	readonly maxLeaves?: number;
	/** What an earlier attempt at another cell size worked out for the same scene and patches. */
	readonly preparation?: V1GeometryPreparation;
};

/** Patches, solids and contact cuts, none of which depend on the cell size. */
export type V1GeometryPreparation = {
	readonly scene: OpticalScene;
	readonly patchSizeM: number;
	readonly patches: Map<string, KeptPatches>;
	readonly solids: Map<string, Solid>;
	readonly pieces: Map<PatchGeometry, ReceiverPieces>;
	readonly planes: Map<string, ChartPlaneGroup[]>;
	readonly outlines: Map<PatchGeometry, PieceOutline | null>;
	/** May no path of light end on this patch, because the whole World lies behind it. */
	readonly outward: (patch: PatchGeometry) => boolean;
};

/** A piece on the plane of its chart. */
type PieceOutline = {
	readonly planeGroup: ChartPlaneGroup;
	readonly projected: ReturnType<typeof projectedTriangles>;
	readonly boundsArea: number;
	/** It fills its bounds. */
	readonly full: boolean;
	readonly cuts: ReturnType<typeof cutsOf>;
};

type ReceiverPieces = {
	readonly pieces: readonly PatchGeometry[];
	/** Pieces from here on lie under a transparent solid and have no D1 patch. */
	readonly d1Count: number;
	readonly cut: boolean;
};

/** Receiver pieces of a patch: D1's exposed parts, then the parts only glass covers. */
function receiverPieces(
	patch: PatchGeometry,
	solids: readonly Solid[],
	scene: OpticalScene,
): ReceiverPieces {
	return piecesOfTouching(patch, touchingSolids(patch, solids), scene);
}
const isDielectric = (scene: OpticalScene, solid: Solid) =>
	scene.occurrences.get(solid.path)!.materials.some((m) => m?.surface.kind === 'dielectric');
function piecesOfTouching(
	patch: PatchGeometry,
	touching: readonly Solid[],
	scene: OpticalScene,
): ReceiverPieces {
	const split = touching.length > 0 ? contactSplit(patch, touching) : null;
	if (!split) return { pieces: [patch], d1Count: 1, cut: false };
	const under = contactUnderDielectric(
		patch,
		touching.filter((solid) => !isDielectric(scene, solid)),
		touching.filter((solid) => isDielectric(scene, solid)),
	);
	return { pieces: [...split.patches, ...under], d1Count: split.patches.length, cut: true };
}

export function createV1GeometryPreparation(
	scene: OpticalScene,
	patchSizeM: number,
): V1GeometryPreparation {
	return {
		scene,
		patchSizeM,
		patches: new Map(),
		solids: new Map(),
		pieces: new Map(),
		planes: new Map(),
		outlines: new Map(),
		outward: outwardPatches(scene),
	};
}

/** How far geometry may stand out before a patch and still count as behind it, metres. */
const BEHIND_M = 1e-6;

/**
 * Light that G4 traces reaches a receiver from glass, metal or a coat, so from geometry in front of
 * it. The underside of the lowest floor and the outer faces of a building have none: their cells all
 * stay dark, and need be no finer than their patches. This holds for the box around the World, so a
 * wall that stands askew in it may be missed. A light that did come would still be counted.
 */
function outwardPatches(scene: OpticalScene): (patch: PatchGeometry) => boolean {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const { bounds } of scene.occurrences.values())
		for (let axis = 0; axis < 3; axis += 1) {
			min[axis] = Math.min(min[axis]!, bounds.min.getComponent(axis));
			max[axis] = Math.max(max[axis]!, bounds.max.getComponent(axis));
		}
	return ({ triangles, normals }) => {
		for (let at = 0; at < normals.length; at += 3) {
			let reach = 0;
			for (let axis = 0; axis < 3; axis += 1) {
				const n = normals[at + axis]!;
				if (n !== 0) reach += n * ((n > 0 ? max : min)[axis]! - triangles[at * 3 + axis]!);
			}
			if (!(reach <= BEHIND_M)) return false;
		}
		return true;
	};
}

const cellSizeOf = (
	{ cellSizeAt, cellSizeM }: V1ReceiverGeometryOptions,
	least: number,
	{ centroid }: PatchGeometry,
) => cellSizeM && Math.max(least, cellSizeAt?.(centroid) ?? cellSizeM);

function piecesOf(
	prepared: V1GeometryPreparation,
	occurrence: BuiltOccurrence,
	patch: PatchGeometry,
	solids: readonly Solid[],
) {
	let found = prepared.pieces.get(patch);
	if (!found) {
		const { scene } = prepared;
		const touching = touchingSolids(patch, solids);
		found = piecesKept(
			occurrence,
			patch,
			touching.map((solid) => ({ solid, dielectric: isDielectric(scene, solid) })),
			() => piecesOfTouching(patch, touching, scene),
		);
		prepared.pieces.set(patch, found);
	}
	return found;
}

/** Null for a piece without area. Pieces must come in the order of the build, which names the planes. */
function outlineOf(
	prepared: V1GeometryPreparation,
	piece: PatchGeometry,
	parity: 1 | -1,
	path: string,
): PieceOutline | null {
	const known = prepared.outlines.get(piece);
	if (known !== undefined) return known;
	const sideName = piece.side === 0 ? 'front' : 'back';
	const side = `${sideName}:${path}`;
	let groups = prepared.planes.get(side);
	if (!groups) prepared.planes.set(side, (groups = []));
	const planeGroup = chartPlaneGroup(piece, parity, path, sideName, groups);
	const cuts = cutsOf(piece, planeGroup.frame, () => {
		const projected = projectedTriangles(piece, planeGroup.frame);
		const { bounds, polygons, area } = projected;
		const boundsArea = (bounds.uMax - bounds.uMin) * (bounds.vMax - bounds.vMin);
		return polygons.length === 0 || !(area > 1e-12) || !(boundsArea > 0)
			? null
			: { projected, boundsArea, full: coversFullRect(polygons, area, boundsArea) };
	});
	const outline = cuts.outline && { ...cuts.outline, planeGroup, cuts };
	prepared.outlines.set(piece, outline);
	return outline;
}

/** The cells of a piece without cutouts. One that its polygons cover all over has none of them. */
function cellsOfPiece({ projected, full, cuts }: PieceOutline, size: number): readonly CutCell[] {
	const { bounds, polygons } = projected;
	return cellsOf(cuts, size, () =>
		full
			? subdivideRect(bounds, size)
			: subdivideLeaf(bounds, polygons, size).map((cell) => {
					// Overlapping pieces must not hide an uncovered gap behind a matching sum of areas.
					if (!coversFullRect(cell.polygons!, cell.area, cell.boundsArea)) return cell;
					const { polygons: _, ...whole } = cell;
					return whole;
				}),
	);
}

/**
 * WS9 · the cells of each area at each of `sizes`, as a build with `wholeOutward` cuts them, or null when
 * stopped. `prepared` comes from a build of the whole scene.
 */
export async function countReceiverCells(
	prepared: V1GeometryPreparation,
	sizes: readonly number[],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<Map<string, number[]> | null> {
	const { scene } = prepared;
	const counts = new Map<string, number[]>();
	const solids = [...prepared.patches.keys()].flatMap((path) => prepared.solids.get(path) ?? []);
	for (const [path, { patches }] of prepared.patches) {
		const occurrence = scene.occurrences.get(path)!;
		for (const patch of patches) {
			if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
			const materialIndex = occurrence.mesh.ranges[patch.range]?.range.materialIndex;
			const material = materialIndex !== undefined ? occurrence.materials[materialIndex] : null;
			if (!material || material.surface.kind !== 'opaque') continue;
			const area = areaOf(patch.centroid);
			let count = counts.get(area);
			if (!count) counts.set(area, (count = sizes.map(() => 0)));
			const least = prepared.outward(patch) ? prepared.patchSizeM : 0;
			for (const piece of piecesOf(prepared, occurrence, patch, solids).pieces) {
				const outline = outlineOf(prepared, piece, occurrence.parity, path);
				if (!outline) continue;
				const { projected, full, cuts } = outline;
				for (const [i, finest] of sizes.entries()) {
					const size = Math.max(least, finest);
					let cells = material.coverage !== null ? 1 : cuts.counts.get(size);
					if (cells === undefined) {
						cells = full
							? subdivideRect(projected.bounds, size).length
							: subdivideLeaf(projected.bounds, projected.polygons, size).length;
						cuts.counts.set(size, cells);
					}
					count[i]! += cells;
				}
			}
		}
	}
	return shouldStop?.() ? null : counts;
}

export type V1OccurrenceGeometrySummary = {
	readonly path: string;
	readonly parity: 1 | -1;
	readonly determinantSign: 1 | -1;
	readonly sides: readonly ('front' | 'back')[];
	readonly patchCount: number;
	readonly contactCutCount: number;
	readonly alphaMaskedCellCount: number;
	readonly coveredAreaM2: number;
	readonly barrierGroups: readonly string[];
};

export type V1PatchChartBinding = {
	readonly patchKey: string;
	readonly path: string;
	readonly range: number;
	readonly side: 0 | 1;
	readonly parity: 1 | -1;
	readonly material: string;
	readonly chartId: string;
	readonly chartKey: string;
	readonly component: string;
	readonly barrierGroup: string;
	readonly chartAreaScaleM2: number;
	readonly area: number;
	/** Covered by a transparent solid only: a G4 receiver that D1 has no patch for. */
	readonly underDielectric?: true;
	readonly triangles: readonly number[];
	readonly frame: {
		readonly origin: Vec3;
		readonly uAxis: Vec3;
		readonly vAxis: Vec3;
		readonly normal: Vec3;
		readonly parity: 1 | -1;
	};
};

export type V1ReceiverGeometryResult =
	| {
			readonly ok: true;
			readonly mesh: ReceiverMesh;
			readonly occurrences: readonly V1OccurrenceGeometrySummary[];
			readonly solids: readonly string[];
			readonly seamPolicy: typeof V1_SEAM_POLICY;
			/** D1 patch key → V1 chart frame/ownership binding, for Stage 3a RHS restriction. */
			readonly patchBindings: readonly V1PatchChartBinding[];
			/** Stage 6a · receiver leaf id → the D1 patch key whose rectangle it tiles. */
			readonly leafPatchKeys: Readonly<Record<string, string>>;
			/** Accounted structural bytes of the wrapper fields, incremental to the mesh. */
			readonly wrapperAccountedBytes: number;
			/** Accounted structural bytes of the complete result (mesh + wrapper). */
			readonly accountedBytes: number;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function sub(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v: Vec3): Vec3 {
	const length = Math.hypot(v[0], v[1], v[2]);
	if (!(length > 0)) return [0, 0, 1];
	return [v[0] / length, v[1] / length, v[2] / length];
}

function addScaled(origin: Vec3, a: Vec3, sa: number, b: Vec3, sb: number): Vec3 {
	return [
		origin[0] + a[0] * sa + b[0] * sb,
		origin[1] + a[1] * sa + b[1] * sb,
		origin[2] + a[2] * sa + b[2] * sb,
	];
}

function signedArea2D(points: readonly Point2[]): number {
	let sum = 0;
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return sum / 2;
}

function ensureCcw(points: readonly Point2[]): Polygon2 {
	return signedArea2D(points) < 0 ? [...points].reverse() : [...points];
}

type ChartFrame = {
	readonly origin: Vec3;
	readonly uAxis: Vec3;
	readonly vAxis: Vec3;
	readonly normal: Vec3;
	readonly parity: 1 | -1;
};

type ChartPlaneGroup = {
	readonly frame: ChartFrame;
	readonly normal: Vec3;
	readonly planeOffset: number;
	readonly chartId: string;
	/** Of each draw range on this plane, its chart; and the boxes that lie in each chart. */
	readonly chartOfRange: Map<number, number>;
	readonly charts: ReceiverBounds[][];
};

const V1_PLANAR_COS = Math.cos((0.5 * Math.PI) / 180);
const V1_PLANE_TOLERANCE = 1e-5;

function onPlane(group: ChartPlaneGroup, piece: PatchGeometry): boolean {
	return (
		dot(group.normal, normalize(piece.normal)) >= V1_PLANAR_COS &&
		Math.abs(dot(group.normal, piece.centroid) - group.planeOffset) <=
			V1_PLANE_TOLERANCE * Math.max(1, Math.sqrt(piece.area))
	);
}

/**
 * Build a deterministic plane frame shared by every coplanar patch on one
 * occurrence side. The frame origin is the closest point on the plane to the
 * world origin, never a per-patch centroid, so adjacent patches project into
 * one chart and their shared boundaries produce real face links.
 */
function chartPlaneGroup(
	piece: PatchGeometry,
	parity: 1 | -1,
	path: string,
	sideName: 'front' | 'back',
	groups: ChartPlaneGroup[],
): ChartPlaneGroup {
	const normal = normalize(piece.normal);
	const planeOffset = dot(normal, piece.centroid);
	const match = groups.find((group) => onPlane(group, piece));
	if (match) return match;
	const reference: Vec3 = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
	let uAxis = normalize(cross(normal, reference));
	if (parity === -1) uAxis = [-uAxis[0], -uAxis[1], -uAxis[2]];
	const vAxis = normalize(cross(normal, uAxis));
	const origin: Vec3 = [normal[0] * planeOffset, normal[1] * planeOffset, normal[2] * planeOffset];
	const group: ChartPlaneGroup = {
		frame: { origin, uAxis, vAxis, normal, parity },
		normal,
		planeOffset,
		chartId: `v1-chart:${path}:${sideName}:p${parity}:g${groups.length}`,
		chartOfRange: new Map(),
		charts: [],
	};
	groups.push(group);
	return group;
}

/** Whole millimetres as text that sorts like the number, from -839 m to 839 m. */
const sortable = (metres: number) =>
	Math.min(36 ** 4 - 1, Math.max(0, Math.round(metres * 1000) + 36 ** 4 / 2))
		.toString(36)
		.padStart(4, '0');

/**
 * Names cells by where they lie, chart, row and column, and then by their size and covered area. An
 * edit elsewhere leaves a cell its name, so what was learned or stored about it still applies; one
 * that is cut anew gets another. Sorted names keep neighbours close.
 */
function createCellNames() {
	const charts = new Map<string, string>();
	const taken = new Map<string, number>();
	return (
		chartOwner: string,
		{ uMin, uMax, vMin, vMax }: ReceiverBounds,
		coveredArea: number,
	): string => {
		let chart = charts.get(chartOwner);
		if (chart === undefined) {
			chart = hashString128(chartOwner).slice(-8);
			charts.set(chartOwner, chart);
		}
		// A whole cell and one put together from pieces differ in the last digits only.
		const sizes = [uMax - uMin, vMax - vMin, coveredArea].map((size) => size.toPrecision(9));
		const shape = hashString128(sizes.join()).slice(-6);
		const name = `v1-cell-${chart}${sortable(vMin)}${sortable(uMin)}${shape}`;
		const before = taken.get(name) ?? 0;
		taken.set(name, before + 1);
		return before === 0 ? name : `${name}.${before}`;
	};
}

/** A cell's name without its shape: what lies there after an edit has the same one. */
const cellPlace = (cellId: string) =>
	cellId.replace(/^(v1-cell-[0-9a-z]{16})[0-9a-z]{6}(\.\d+)?/, '$1');

/** Finds the cell that an earlier scene knew as `id`: itself, or what lies there now. */
export function cellFinder(cellIds: readonly string[]): (id: string) => string | undefined {
	const same = new Set(cellIds);
	const there = new Map(cellIds.map((id) => [cellPlace(id), id]));
	return (id) => (same.has(id) ? id : there.get(cellPlace(id)));
}

/**
 * The chart of a patch on its plane. Cells are found by their boxes, so no two may overlap in a
 * chart. Patches of one draw range share a grid and never do. Two ranges that meet on a slant, such
 * as the floors of two rooms, can: the later one then gets a chart of its own.
 */
function chartOfPatch(
	group: ChartPlaneGroup,
	patch: PatchGeometry,
	patches: readonly PatchGeometry[],
	ranges: number,
): string {
	if (ranges === 1) return group.chartId;
	let at = group.chartOfRange.get(patch.range);
	if (at === undefined) {
		const boxes: ReceiverBounds[] = [];
		for (const other of patches)
			if (other.range === patch.range && other.side === patch.side && onPlane(group, other))
				boxes.push(projectedBounds(other, group.frame));
		at = group.charts.findIndex((held) => !anyOverlap(held, boxes));
		if (at < 0) at = group.charts.push([]) - 1;
		for (const box of boxes) group.charts[at]!.push(box);
		group.chartOfRange.set(patch.range, at);
	}
	return at === 0 ? group.chartId : `${group.chartId}:r${at}`;
}

function projectedBounds({ triangles }: PatchGeometry, frame: ChartFrame): ReceiverBounds {
	let [uMin, uMax, vMin, vMax] = [Infinity, -Infinity, Infinity, -Infinity];
	for (let i = 0; i + 2 < triangles.length; i += 3) {
		const [u, v] = projectPoint(frame, [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!]);
		uMin = Math.min(uMin, u);
		uMax = Math.max(uMax, u);
		vMin = Math.min(vMin, v);
		vMax = Math.max(vMax, v);
	}
	return { uMin, uMax, vMin, vMax };
}

/** Whether a box of `a` and one of `b` share area. Boxes that only touch do not. */
function anyOverlap(a: readonly ReceiverBounds[], b: readonly ReceiverBounds[]): boolean {
	if (a.length === 0 || b.length === 0) return false;
	const boxOf = ({ uMin, uMax, vMin, vMax }: ReceiverBounds) => ({
		minU: uMin,
		maxU: uMax,
		minV: vMin,
		maxV: vMax,
	});
	const index = createChartBoxIndex(a.map(boxOf));
	return b.some((box) =>
		index.query(boxOf(box)).some((i) => {
			const held = a[i]!;
			return (
				held.uMin < box.uMax && box.uMin < held.uMax && held.vMin < box.vMax && box.vMin < held.vMax
			);
		}),
	);
}

function projectPoint(frame: ChartFrame, world: Vec3): Point2 {
	const delta = sub(world, frame.origin);
	return [dot(delta, frame.uAxis), dot(delta, frame.vAxis)];
}

function unprojectPoint(frame: ChartFrame, point: Point2): Vec3 {
	return addScaled(frame.origin, frame.uAxis, point[0], frame.vAxis, point[1]);
}

function sameTriangle(a: Polygon2, b: Polygon2): boolean {
	if (a.length !== 3 || b.length !== 3) return false;
	return a.every((point) => b.some((other) => other[0] === point[0] && other[1] === point[1]));
}

function projectedTriangles(
	piece: PatchGeometry,
	frame: ChartFrame,
): {
	readonly polygons: Polygon2[];
	readonly area: number;
	readonly surfaceArea: number;
	readonly bounds: ReceiverBounds;
} {
	const polygons: Polygon2[] = [];
	let area = 0;
	let surfaceArea = 0;
	let uMin = Number.POSITIVE_INFINITY;
	let uMax = Number.NEGATIVE_INFINITY;
	let vMin = Number.POSITIVE_INFINITY;
	let vMax = Number.NEGATIVE_INFINITY;
	const triangleCount = Math.floor(piece.triangles.length / 9);
	for (let t = 0; t < triangleCount; t++) {
		const points: Point2[] = [];
		const worldPoints: Vec3[] = [];
		for (let corner = 0; corner < 3; corner++) {
			const offset = t * 9 + corner * 3;
			const world: Vec3 = [
				piece.triangles[offset]!,
				piece.triangles[offset + 1]!,
				piece.triangles[offset + 2]!,
			];
			worldPoints.push(world);
			const p = projectPoint(frame, world);
			points.push(p);
			uMin = Math.min(uMin, p[0]);
			uMax = Math.max(uMax, p[0]);
			vMin = Math.min(vMin, p[1]);
			vMax = Math.max(vMax, p[1]);
		}
		const triangleArea = Math.abs(signedArea2D(points));
		if (!(triangleArea > 1e-14)) continue;
		const polygon = ensureCcw(points);
		// Exact duplicate coplanar triangles (for example a doubled face) cover
		// one surface; count that surface once.
		if (polygons.some((existing) => sameTriangle(existing, polygon))) continue;
		const edgeA = sub(worldPoints[1]!, worldPoints[0]!);
		const edgeB = sub(worldPoints[2]!, worldPoints[0]!);
		const triangleNormal = cross(edgeA, edgeB);
		polygons.push(polygon);
		area += triangleArea;
		surfaceArea += Math.hypot(triangleNormal[0], triangleNormal[1], triangleNormal[2]) / 2;
	}
	return {
		polygons,
		area,
		surfaceArea,
		bounds: { uMin, uMax, vMin, vMax },
	};
}

/**
 * True only when the convex projected polygons (triangles or clipped pieces)
 * provably fill their bounding rectangle. Matching summed areas alone is not
 * enough: overlapping polygons can sum to the bounds area while leaving part
 * of the rectangle empty. Every vertex lies inside the bounds by construction,
 * so a matching area sum with pairwise-disjoint polygon interiors fills the
 * rectangle up to measure zero.
 */
function coversFullRect(polygons: readonly Polygon2[], area: number, boundsArea: number): boolean {
	const tolerance = Math.max(1e-12, 1e-12 * Math.max(1, boundsArea));
	if (Math.abs(area - boundsArea) > tolerance) return false;
	for (let i = 0; i < polygons.length; i++) {
		for (let j = i + 1; j < polygons.length; j++) {
			const overlap = polygonArea(clipPolygonByConvex(polygons[i]!, polygons[j]!));
			if (overlap > tolerance) return false;
		}
	}
	return true;
}

function findOriginalTriangle(
	occurrence: BuiltOccurrence,
	materialIndex: number,
	worldPoint: Vec3,
): { readonly ids: [number, number, number]; readonly weights: [number, number, number] } | null {
	const data = occurrence.mesh.data;
	const position = data.position;
	const world = occurrence.world;
	const transform = (vertexId: number): Vec3 => {
		const x = position[vertexId * 3]!;
		const y = position[vertexId * 3 + 1]!;
		const z = position[vertexId * 3 + 2]!;
		const e = world.elements;
		return [
			e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
			e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
			e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
		];
	};
	for (const { range, primitive } of occurrence.mesh.ranges) {
		if (range.materialIndex !== materialIndex) continue;
		const indices = primitive.indices;
		for (let i = 0; i + 2 < indices.length; i += 3) {
			const ids: [number, number, number] = [indices[i]!, indices[i + 1]!, indices[i + 2]!];
			const a = transform(ids[0]);
			const b = transform(ids[1]);
			const c = transform(ids[2]);
			const v0 = sub(b, a);
			const v1 = sub(c, a);
			const v2 = sub(worldPoint, a);
			const d00 = dot(v0, v0);
			const d01 = dot(v0, v1);
			const d11 = dot(v1, v1);
			const d20 = dot(v2, v0);
			const d21 = dot(v2, v1);
			const denom = d00 * d11 - d01 * d01;
			if (!(Math.abs(denom) > 1e-20)) continue;
			const v = (d11 * d20 - d01 * d21) / denom;
			const w = (d00 * d21 - d01 * d20) / denom;
			const u = 1 - v - w;
			const normalVector = cross(v0, v1);
			const normalLength = Math.hypot(normalVector[0], normalVector[1], normalVector[2]);
			if (!(normalLength > 1e-20)) continue;
			const planeDistance = Math.abs(dot(v2, normalVector)) / normalLength;
			const scale = Math.max(1, Math.sqrt(d00 + d11));
			if (planeDistance > 1e-5 * scale) continue;
			if (u >= -1e-7 && v >= -1e-7 && w >= -1e-7) return { ids, weights: [u, v, w] };
		}
	}
	return null;
}

type MeshAttributes = BuiltOccurrence['mesh']['data']['attributes'];
type CoverageTextureData = NonNullable<NonNullable<OpticalMaterial['coverage']>['map']>;

function interpolateAttribute(
	attributes: MeshAttributes,
	name: string,
	ids: readonly [number, number, number],
	weights: readonly [number, number, number],
): number[] | null {
	const attr = attributes[name];
	if (!attr) return null;
	return Array.from({ length: attr.size }, (_, component) =>
		ids.reduce(
			(sum, id, index) => sum + attr.values[id * attr.size + component]! * weights[index]!,
			0,
		),
	);
}

function wrappedTextureIndices(
	minIndex: number,
	maxIndex: number,
	size: number,
	wrapMode: number,
): number[] {
	const period = wrapMode === 1 ? size : wrapMode === 2 ? 2 * size : size;
	const span = maxIndex - minIndex + 1;
	if (!Number.isFinite(span) || span >= period) {
		return Array.from({ length: size }, (_, index) => index);
	}
	const indices = new Set<number>();
	for (let index = minIndex; index <= maxIndex; index++) {
		let mapped: number;
		if (wrapMode === 1) mapped = ((index % size) + size) % size;
		else if (wrapMode === 2) {
			const wrapped = ((index % period) + period) % period;
			mapped = wrapped < size ? wrapped : period - 1 - wrapped;
		} else {
			mapped = Math.min(size - 1, Math.max(0, index));
		}
		indices.add(mapped);
	}
	return [...indices];
}

/** Conservative texel value bounds over a UV bbox, honoring UV transform, wrap, flipY and filter. */
function textureCoverageRange(
	texture: CoverageTextureData,
	uBounds: {
		readonly uMin: number;
		readonly uMax: number;
		readonly vMin: number;
		readonly vMax: number;
	},
): { readonly min: number; readonly max: number } | null {
	const { width, height, matrix, pixels, nearest } = texture;
	if (!(width > 0) || !(height > 0) || pixels.length !== width * height) return null;
	const corners: readonly Point2[] = [
		[uBounds.uMin, uBounds.vMin],
		[uBounds.uMax, uBounds.vMin],
		[uBounds.uMin, uBounds.vMax],
		[uBounds.uMax, uBounds.vMax],
	];
	let xMin = Number.POSITIVE_INFINITY;
	let xMax = Number.NEGATIVE_INFINITY;
	let yMin = Number.POSITIVE_INFINITY;
	let yMax = Number.NEGATIVE_INFINITY;
	for (const [u, v] of corners) {
		const x = (matrix[0]! * u + matrix[3]! * v + matrix[6]!) * width;
		const t = matrix[1]! * u + matrix[4]! * v + matrix[7]!;
		const y = (texture.flipY ? 1 - t : t) * height;
		if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
		xMin = Math.min(xMin, x);
		xMax = Math.max(xMax, x);
		yMin = Math.min(yMin, y);
		yMax = Math.max(yMax, y);
	}
	const colMin = nearest ? Math.floor(xMin) : Math.floor(xMin - 0.5);
	const colMax = nearest ? Math.floor(xMax) : Math.floor(xMax - 0.5) + 1;
	const rowMin = nearest ? Math.floor(yMin) : Math.floor(yMin - 0.5);
	const rowMax = nearest ? Math.floor(yMax) : Math.floor(yMax - 0.5) + 1;
	const columns = wrappedTextureIndices(colMin, colMax, width, texture.wrapS);
	const rows = wrappedTextureIndices(rowMin, rowMax, height, texture.wrapT);
	let min = 255;
	let max = 0;
	for (const row of rows) {
		for (const column of columns) {
			const value = pixels[row * width + column]!;
			min = Math.min(min, value);
			max = Math.max(max, value);
		}
	}
	if (!(columns.length > 0) || !(rows.length > 0)) return null;
	return { min: min / 255, max: max / 255 };
}

/**
 * Conservative coverage classifier. Exact chart clipping proves empty or full
 * geometry; full cells then bound opacity over the rect's UV bbox using every
 * texel that can contribute under the texture filter, wrap and transform, and
 * mark every uncertain boundary subrect as `mixed`.
 */
function classifyAlphaRect(
	rect: ReceiverBounds,
	frame: ChartFrame,
	triangles: readonly Polygon2[],
	occurrence: BuiltOccurrence,
	material: OpticalMaterial,
	materialIndex: number,
): CoverageQuadrantClass {
	const rectArea = (rect.uMax - rect.uMin) * (rect.vMax - rect.vMin);
	const areaTolerance = Math.max(1e-10, 1e-9 * Math.max(1, rectArea));
	let geometryArea = 0;
	const clippedVertices: Point2[] = [];
	for (const triangle of triangles) {
		const clipped = clipPolygonToRect(triangle, rect);
		if (clipped.length < 3) continue;
		const area = polygonArea(clipped);
		if (!(area > 1e-14)) continue;
		geometryArea += area;
		clippedVertices.push(...clipped);
	}
	if (geometryArea <= areaTolerance) return 'outside';
	if (geometryArea < rectArea - areaTolerance) return 'mixed';
	const coverage = material.coverage;
	if (!coverage) return 'inside';
	if (clippedVertices.length === 0) return 'mixed';
	const attributes = occurrence.mesh.data.attributes;
	const textures = [coverage.map, coverage.alpha].filter(
		(texture): texture is CoverageTextureData => texture !== null,
	);
	const uvBounds = new Map<string, { uMin: number; uMax: number; vMin: number; vMax: number }>();
	let alphaMin = 1;
	let alphaMax = 1;
	let firstAlpha = true;
	for (const vertex of clippedVertices) {
		const found = findOriginalTriangle(occurrence, materialIndex, unprojectPoint(frame, vertex));
		if (!found) return 'mixed';
		for (const texture of textures) {
			const name = texture.channel === 0 ? 'uv' : `uv${texture.channel}`;
			const uv = interpolateAttribute(attributes, name, found.ids, found.weights);
			if (!uv || uv.length !== 2 || !Number.isFinite(uv[0]!) || !Number.isFinite(uv[1]!))
				return 'mixed';
			const current = uvBounds.get(name);
			if (current) {
				current.uMin = Math.min(current.uMin, uv[0]!);
				current.uMax = Math.max(current.uMax, uv[0]!);
				current.vMin = Math.min(current.vMin, uv[1]!);
				current.vMax = Math.max(current.vMax, uv[1]!);
			} else {
				uvBounds.set(name, {
					uMin: uv[0]!,
					uMax: uv[0]!,
					vMin: uv[1]!,
					vMax: uv[1]!,
				});
			}
		}
		if (coverage.vertex) {
			const color = interpolateAttribute(attributes, 'color', found.ids, found.weights);
			const alpha = color && color.length >= 4 ? (color[3] ?? 1) : 1;
			if (!Number.isFinite(alpha)) return 'mixed';
			if (firstAlpha) {
				alphaMin = alpha;
				alphaMax = alpha;
				firstAlpha = false;
			} else {
				alphaMin = Math.min(alphaMin, alpha);
				alphaMax = Math.max(alphaMax, alpha);
			}
		}
	}
	let opacityMin = coverage.opacity * (coverage.vertex ? alphaMin : 1);
	let opacityMax = coverage.opacity * (coverage.vertex ? alphaMax : 1);
	for (const texture of textures) {
		const name = texture.channel === 0 ? 'uv' : `uv${texture.channel}`;
		const bounds = uvBounds.get(name);
		if (!bounds) return 'mixed';
		const range = textureCoverageRange(texture, bounds);
		if (!range) return 'mixed';
		opacityMin *= range.min;
		opacityMax *= range.max;
	}
	if (!Number.isFinite(opacityMin) || !Number.isFinite(opacityMax)) return 'mixed';
	if (opacityMin > coverage.cutoff) return 'inside';
	if (opacityMax <= coverage.cutoff) return 'outside';
	return 'mixed';
}

function measureQuadrature(
	rect: ReceiverBounds,
	classify: (rect: ReceiverBounds) => CoverageQuadrantClass,
	maxDepth: number,
	depth = 0,
	accum = { inside: 0, unresolved: 0 },
): { readonly coveredAreaM2: number; readonly errorM2: number } {
	const classification = classify(rect);
	const area = (rect.uMax - rect.uMin) * (rect.vMax - rect.vMin);
	if (classification === 'inside') {
		accum.inside += area;
	} else if (classification === 'mixed') {
		if (depth >= maxDepth) {
			accum.unresolved += area;
		} else {
			const uMid = (rect.uMin + rect.uMax) / 2;
			const vMid = (rect.vMin + rect.vMax) / 2;
			measureQuadrature(
				{ uMin: rect.uMin, uMax: uMid, vMin: rect.vMin, vMax: vMid },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
			measureQuadrature(
				{ uMin: uMid, uMax: rect.uMax, vMin: rect.vMin, vMax: vMid },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
			measureQuadrature(
				{ uMin: rect.uMin, uMax: uMid, vMin: vMid, vMax: rect.vMax },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
			measureQuadrature(
				{ uMin: uMid, uMax: rect.uMax, vMin: vMid, vMax: rect.vMax },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
		}
	}
	return {
		coveredAreaM2: accum.inside + 0.5 * accum.unresolved,
		errorM2: 0.5 * accum.unresolved,
	};
}

export function validateV1SeamProofs(proofs: readonly ReceiverSeamProof[]): {
	readonly ok: boolean;
	readonly issues: readonly ValidationIssue[];
} {
	const issues: ValidationIssue[] = [];
	proofs.forEach((proof, index) => {
		const base = `$.provedSeams[${index}]`;
		if (proof.frameTransport !== 'identity')
			issues.push(
				issue(
					`${base}.frameTransport`,
					'invalid-frame-transport',
					'V1 receiver seams are identity-only; non-identity transforms are rejected.',
				),
			);
		if (proof.continuousSupport !== true)
			issues.push(
				issue(
					`${base}.continuousSupport`,
					'unproved-seam-continuity',
					'Seam support must be proved continuous.',
				),
			);
		if (typeof proof.chartKeyA !== 'string' || typeof proof.chartKeyB !== 'string')
			issues.push(issue(base, 'invalid-chart-key', 'Seam chart keys must be strings.'));
	});
	return { ok: issues.length === 0, issues };
}

export function buildV1ReceiverGeometry(
	options: V1ReceiverGeometryOptions,
): V1ReceiverGeometryResult {
	const { scene } = options;
	if (!scene || typeof scene.occurrences !== 'object')
		return {
			ok: false,
			reason: 'invalid-scene',
			message: 'V1 receiver geometry requires an OpticalScene.',
		};
	const patchSize = options.patchSizeM ?? 0.5;
	if (!(patchSize > 0) || !Number.isFinite(patchSize))
		return {
			ok: false,
			reason: 'invalid-patch-size',
			message: 'Patch size must be positive and finite.',
		};
	const finest = options.cellSizeM;
	if (finest !== undefined && (!(finest > 0) || !Number.isFinite(finest)))
		return {
			ok: false,
			reason: 'invalid-cell-size',
			message: 'Receiver cell size must be positive and finite.',
		};
	const maxLeaves = options.maxLeaves ?? Number.POSITIVE_INFINITY;
	const maxDepth = options.maxQuadratureDepth ?? 6;
	if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 16)
		return {
			ok: false,
			reason: 'invalid-quadrature-depth',
			message: 'Quadrature depth must be an integer in 0..16.',
		};
	const selectedPaths = options.occurrencePaths ? new Set(options.occurrencePaths) : null;
	const entries = [...scene.occurrences.entries()]
		.filter(([path]) => selectedPaths === null || selectedPaths.has(path))
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	if (entries.length === 0)
		return {
			ok: false,
			reason: 'empty-scene',
			message: 'No selected V1 occurrences are available for receiver geometry.',
		};
	const patchesByPath = new Map<string, ReturnType<typeof occurrencePatches>>();
	const solids: Solid[] = [];
	for (const [path, occurrence] of entries) {
		const patches = occurrencePatches(occurrence, patchSize);
		patchesByPath.set(path, patches);
		if (patches.solid) solids.push(solidOf(path, patches.solid));
	}
	const outward = options.wholeOutward ? outwardPatches(scene) : null;
	const cells: ReceiverLeafSpec[] = [];
	const summaries: V1OccurrenceGeometrySummary[] = [];
	const patchBindings: V1PatchChartBinding[] = [];
	const basePatchKeys = new Map<string, string>();
	const chartObjectByChartId = new Map<
		string,
		{ readonly kind: 's1-chart'; readonly chartId: string }
	>();
	const chartKeyByOwner = new Map<string, string>();
	const nameCell = createCellNames();
	for (const [path, occurrence] of entries) {
		const patches = patchesByPath.get(path)!;
		const domainKey = `v1-domain:${path}`;
		const parity: 1 | -1 = occurrence.parity;
		const determinantSign: 1 | -1 = occurrence.world.determinant() < 0 ? -1 : 1;
		const sides = new Set<'front' | 'back'>();
		const barrierGroups = new Set<string>();
		const chartPlaneGroups = new Map<'front' | 'back', ChartPlaneGroup[]>();
		let patchCount = 0;
		let contactCutCount = 0;
		let alphaMaskedCellCount = 0;
		let coveredAreaM2 = 0;
		for (const patch of patches.patches) {
			const materialIndex = occurrence.mesh.ranges[patch.range]?.range.materialIndex;
			const material = materialIndex !== undefined ? occurrence.materials[materialIndex] : null;
			if (!material || material.surface.kind !== 'opaque') continue;
			const { pieces, d1Count, cut } = receiverPieces(patch, solids, scene);
			const cellSize = cellSizeOf(options, outward?.(patch) ? patchSize : 0, patch);
			if (cut) contactCutCount += 1;
			for (const [pi, piece] of pieces.entries()) {
				patchCount += 1;
				const sideName = piece.side === 0 ? 'front' : 'back';
				sides.add(sideName);
				let planeGroups = chartPlaneGroups.get(sideName);
				if (!planeGroups) {
					planeGroups = [];
					chartPlaneGroups.set(sideName, planeGroups);
				}
				const planeGroup = chartPlaneGroup(piece, parity, path, sideName, planeGroups);
				const frame = planeGroup.frame;
				const projected = projectedTriangles(piece, frame);
				if (projected.polygons.length === 0 || !(projected.area > 1e-12)) continue;
				const bounds = projected.bounds;
				const boundsArea = (bounds.uMax - bounds.uMin) * (bounds.vMax - bounds.vMin);
				if (!(boundsArea > 0)) continue;
				const areaScaleTolerance = Math.max(
					1e-9,
					1e-6 * Math.max(1, projected.surfaceArea, projected.area),
				);
				const chartAreaScaleM2 =
					Math.abs(projected.surfaceArea - projected.area) > areaScaleTolerance
						? projected.surfaceArea / projected.area
						: 1;
				const chartId = chartOfPatch(
					planeGroup,
					patch,
					patches.patches,
					occurrence.mesh.ranges.length,
				);
				// Its own component keeps the light under glass from being smoothed into the area beside it.
				const component = `v1-comp:${path}:${sideName}:p${parity}${pi >= d1Count ? ':under-dielectric' : ''}`;
				const chartOwner = `${component}\0${chartId}`;
				const barrierGroup = encodeCanonicalTuple([
					'g4-v1-barrier/v1',
					path,
					sideName,
					component,
					String(parity),
				]);
				barrierGroups.add(barrierGroup);
				let chart = chartObjectByChartId.get(chartId);
				if (!chart) {
					chart = { kind: 's1-chart' as const, chartId };
					chartObjectByChartId.set(chartId, chart);
				}
				let chartKey = chartKeyByOwner.get(chartOwner);
				if (!chartKey) {
					chartKey = encodeCanonicalTuple([
						domainKey,
						path,
						sideName,
						component,
						's1-chart',
						chartId,
					]);
					chartKeyByOwner.set(chartOwner, chartKey);
				}
				const alphaMasked = material.coverage !== null;
				const fullRectBounds =
					!alphaMasked && coversFullRect(projected.polygons, projected.area, boundsArea);
				let coveredArea = projected.area;
				let supportError = 0;
				let spec: ReceiverLeafSpec;
				if (alphaMasked) {
					const classify = (rect: ReceiverBounds) =>
						classifyAlphaRect(
							rect,
							frame,
							projected.polygons,
							occurrence,
							material,
							materialIndex!,
						);
					const measured = measureQuadrature(bounds, classify, maxDepth);
					if (!(measured.coveredAreaM2 > 1e-12)) continue;
					coveredArea = measured.coveredAreaM2;
					supportError = measured.errorM2;
					alphaMaskedCellCount += 1;
					spec = {
						leaf: {
							leafId: nameCell(chartOwner, bounds, coveredArea),
							domainKey,
							occurrencePath: path,
							meshRevision: occurrence.record.mesh,
							side: sideName,
							component,
							chart,
							bounds,
							geometricAreaM2: boundsArea * chartAreaScaleM2,
							coveredAreaM2: coveredArea * chartAreaScaleM2,
							supportErrorM2: supportError * chartAreaScaleM2,
							coverageStatus: 'supported',
						},
						chartKey,
						chartAreaScaleM2,
						boundedQuadrature: { classify, maxDepth },
						barrierGroup,
					};
				} else if (cellSize !== undefined) {
					const children = fullRectBounds
						? subdivideRect(bounds, cellSize)
						: subdivideLeaf(bounds, projected.polygons, cellSize);
					if (children.length === 0) continue;
					if (cells.length + children.length > maxLeaves)
						return {
							ok: false,
							reason: 'receiver-leaf-budget-exceeded',
							message: `Receiver geometry needs more than ${maxLeaves} leaves at ${cellSize} m.`,
						};
					const childSpecs: ReceiverLeafSpec[] = [];
					for (const child of children) {
						// A `subdivideRect` child is already proven full by its parent. A
						// clipped child must prove full coverage the same way, so overlapping
						// pieces cannot hide an uncovered gap behind a matching area sum.
						const fullChild =
							child.polygons === undefined ||
							coversFullRect(child.polygons, child.area, child.boundsArea);
						childSpecs.push({
							leaf: {
								leafId: nameCell(chartOwner, child.bounds, child.area),
								domainKey,
								occurrencePath: path,
								meshRevision: occurrence.record.mesh,
								side: sideName,
								component,
								chart,
								bounds: child.bounds,
								geometricAreaM2: child.boundsArea * chartAreaScaleM2,
								coveredAreaM2: child.area * chartAreaScaleM2,
								supportErrorM2: 0,
								coverageStatus: 'supported',
							},
							chartKey,
							chartAreaScaleM2,
							...(child.polygons !== undefined && !fullChild
								? { coveragePolygons: child.polygons }
								: {}),
							barrierGroup,
						});
					}
					cells.push(...childSpecs);
					for (const child of childSpecs) basePatchKeys.set(child.leaf.leafId, piece.key);
					if (cells.length > maxLeaves)
						return {
							ok: false,
							reason: 'receiver-leaf-budget-exceeded',
							message: `Receiver geometry needs more than ${maxLeaves} leaves at ${cellSize} m.`,
						};
					spec = childSpecs[0]!;
				} else {
					spec = {
						leaf: {
							leafId: nameCell(chartOwner, bounds, coveredArea),
							domainKey,
							occurrencePath: path,
							meshRevision: occurrence.record.mesh,
							side: sideName,
							component,
							chart,
							bounds,
							geometricAreaM2: boundsArea * chartAreaScaleM2,
							coveredAreaM2: coveredArea * chartAreaScaleM2,
							supportErrorM2: 0,
							coverageStatus: 'supported',
						},
						chartKey,
						chartAreaScaleM2,
						...(fullRectBounds ? {} : { coveragePolygons: projected.polygons }),
						barrierGroup,
					};
				}
				// Subdivided children were pushed above; the patch binding keys on their shared chart.
				if (alphaMasked || cellSize === undefined) {
					cells.push(spec);
					basePatchKeys.set(spec.leaf.leafId, piece.key);
					if (cells.length > maxLeaves)
						return {
							ok: false,
							reason: 'receiver-leaf-budget-exceeded',
							message: `Receiver geometry needs more than ${maxLeaves} leaves.`,
						};
				}
				patchBindings.push({
					patchKey: piece.key,
					path,
					range: piece.range,
					side: piece.side,
					parity,
					material: material.id,
					chartId,
					chartKey,
					component,
					barrierGroup,
					chartAreaScaleM2,
					area: projected.area,
					...(pi >= d1Count ? { underDielectric: true as const } : {}),
					triangles: Array.from(piece.triangles),
					frame: {
						origin: [frame.origin[0], frame.origin[1], frame.origin[2]],
						uAxis: [frame.uAxis[0], frame.uAxis[1], frame.uAxis[2]],
						vAxis: [frame.vAxis[0], frame.vAxis[1], frame.vAxis[2]],
						normal: [frame.normal[0], frame.normal[1], frame.normal[2]],
						parity: frame.parity,
					},
				});
				coveredAreaM2 += coveredArea * chartAreaScaleM2;
			}
		}
		summaries.push(
			freezeContract({
				path,
				parity,
				determinantSign,
				sides: [...sides].sort(),
				patchCount,
				contactCutCount,
				alphaMaskedCellCount,
				coveredAreaM2,
				barrierGroups: [...barrierGroups].sort(),
			}),
		);
	}
	if (cells.length === 0)
		return {
			ok: false,
			reason: 'no-receiver-cells',
			message: 'V1 geometry produced no supported receiver cells.',
		};
	const built = createReceiverMesh({
		partitionGeneration: options.partitionGeneration,
		coverageRevision: options.coverageRevision,
		contactRevision: options.contactRevision,
		cells,
		provedSeams: [],
	});
	if (!built.ok)
		return {
			ok: false,
			reason: built.reason,
			message: built.message,
		};
	// `built.mesh` carries WeakMap registration used by Stage 2c/3a; do not clone it
	// through `freezeContract`. The mesh object itself is already frozen by
	// createReceiverMesh.
	const leafPatchKeys: Record<string, string> = {};
	for (const cell of built.mesh.cells) {
		if (cell.isLeaf) leafPatchKeys[cell.cellId] = basePatchKeys.get(cell.baseCellId)!;
	}
	const result = {
		ok: true as const,
		mesh: built.mesh,
		occurrences: freezeContract(summaries),
		solids: freezeContract(solids.map((solid) => solid.path).sort()),
		seamPolicy: V1_SEAM_POLICY,
		patchBindings: freezeOwned(patchBindings),
		leafPatchKeys: Object.freeze(leafPatchKeys),
	};
	// The mesh says itself what it costs, whichever cells it took over from an earlier one.
	const wrapperAccountedBytes = plainDataAccountedBytes({ ...result, mesh: null });
	return {
		...result,
		wrapperAccountedBytes,
		accountedBytes: built.mesh.estimatedBytes + wrapperAccountedBytes,
	};
}

function cancelledV1Geometry(): V1ReceiverGeometryResult {
	return { ok: false, reason: 'cancelled', message: 'Receiver geometry build cancelled.' };
}

/**
 * WS5/C20 cooperative V1 receiver geometry build. Genuine 4-stage cursor
 * slicing (occurrence patches, contact split/projection/subdivision,
 * `createReceiverMeshCooperative`, and finalization) producing byte-identical
 * topology, digests, areas and accounted bytes to `buildV1ReceiverGeometry`.
 */
export async function buildV1ReceiverGeometryCooperative(
	options: V1ReceiverGeometryOptions,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<V1ReceiverGeometryResult> {
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) return cancelledV1Geometry();
	const { scene } = options;
	const patchSize = options.patchSizeM ?? 0.5;
	const maxDepth = options.maxQuadratureDepth ?? 6;
	const maxLeaves = options.maxLeaves ?? Number.POSITIVE_INFINITY;
	if (!(patchSize > 0) || !Number.isFinite(patchSize))
		return {
			ok: false,
			reason: 'invalid-patch-size',
			message: 'V1 receiver geometry patchSizeM must be positive and finite.',
		};
	const finest = options.cellSizeM;
	if (finest !== undefined && (!(finest > 0) || !Number.isFinite(finest)))
		return {
			ok: false,
			reason: 'invalid-cell-size',
			message: 'V1 receiver geometry cellSizeM must be positive and finite.',
		};
	const selectedPaths = options.occurrencePaths ? new Set(options.occurrencePaths) : null;
	const entries = [...scene.occurrences.entries()]
		.filter(([path]) => selectedPaths === null || selectedPaths.has(path))
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	if (entries.length === 0)
		return {
			ok: false,
			reason: 'empty-scene',
			message: 'No selected V1 occurrences are available for receiver geometry.',
		};
	// Stage 1: cooperative occurrence patch & solid extraction.
	const given = options.preparation;
	const prepared =
		given?.scene === scene && given.patchSizeM === patchSize
			? given
			: createV1GeometryPreparation(scene, patchSize);
	const patchesByPath = prepared.patches;
	const solids: Solid[] = [];
	for (const [path, occurrence] of entries) {
		let patches = patchesByPath.get(path) ?? patchesKept(occurrence, patchSize);
		if (!patches) {
			const cut = await occurrencePatchesCooperative(occurrence, patchSize, clock, shouldStop);
			if (cut === null) return cancelledV1Geometry();
			patches = keepPatches(occurrence, patchSize, cut);
		}
		patchesByPath.set(path, patches);
		if (patches.solid) {
			const solid =
				prepared.solids.get(path) ??
				(await solidOfCooperative(path, patches.solid, clock, shouldStop));
			if (solid === null) return cancelledV1Geometry();
			prepared.solids.set(path, solid);
			solids.push(solid);
		}
		if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) return cancelledV1Geometry();
	}
	// Cells that were counted before say at once when there is no room for all of them.
	if (given && Number.isFinite(maxLeaves)) {
		let known = 0;
		for (const [path, occurrence] of entries)
			for (const patch of patchesByPath.get(path)!.patches) {
				if (clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
					return cancelledV1Geometry();
				const { materialIndex } = occurrence.mesh.ranges[patch.range]?.range ?? {};
				const material = materialIndex !== undefined ? occurrence.materials[materialIndex] : null;
				if (!material || material.surface.kind !== 'opaque' || material.coverage) continue;
				const least = options.wholeOutward && prepared.outward(patch) ? patchSize : 0;
				const size = cellSizeOf(options, least, patch);
				for (const piece of piecesOf(prepared, occurrence, patch, solids).pieces) {
					const outline = outlineOf(prepared, piece, occurrence.parity, path);
					if (outline && size) known += outline.cuts.counts.get(size) ?? 0;
				}
			}
		if (known > maxLeaves)
			return {
				ok: false,
				reason: 'receiver-leaf-budget-exceeded',
				message: `Receiver geometry needs more than ${maxLeaves} leaves at ${finest} m.`,
			};
	}
	// Stage 2: contact split, projection & leaf subdivision.
	const cells: ReceiverLeafSpec[] = [];
	const summaries: V1OccurrenceGeometrySummary[] = [];
	const patchBindings: V1PatchChartBinding[] = [];
	const basePatchKeys = new Map<string, string>();
	const chartObjectByChartId = new Map<
		string,
		{ readonly kind: 's1-chart'; readonly chartId: string }
	>();
	const chartKeyByOwner = new Map<string, string>();
	const nameCell = createCellNames();
	let patchesProcessed = 0;
	for (const [path, occurrence] of entries) {
		const patches = patchesByPath.get(path)!;
		const domainKey = `v1-domain:${path}`;
		const parity: 1 | -1 = occurrence.parity;
		const determinantSign: 1 | -1 = occurrence.world.determinant() < 0 ? -1 : 1;
		const sides = new Set<'front' | 'back'>();
		const barrierGroups = new Set<string>();
		let patchCount = 0;
		let contactCutCount = 0;
		let alphaMaskedCellCount = 0;
		let coveredAreaM2 = 0;
		for (const patch of patches.patches) {
			patchesProcessed += 1;
			if (
				patchesProcessed > 1 &&
				(patchesProcessed % 4 === 0 || clock.shouldYield()) &&
				!(await clock.checkpoint(shouldStop))
			)
				return cancelledV1Geometry();
			const materialIndex = occurrence.mesh.ranges[patch.range]?.range.materialIndex;
			const material = materialIndex !== undefined ? occurrence.materials[materialIndex] : null;
			if (!material || material.surface.kind !== 'opaque') continue;
			const { pieces, d1Count, cut } = piecesOf(prepared, occurrence, patch, solids);
			const cellSize = cellSizeOf(
				options,
				options.wholeOutward && prepared.outward(patch) ? patchSize : 0,
				patch,
			);
			if (cut) contactCutCount += 1;
			for (let pi = 0; pi < pieces.length; pi++) {
				if (pi > 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
					return cancelledV1Geometry();
				const piece = pieces[pi]!;
				patchCount += 1;
				const sideName = piece.side === 0 ? 'front' : 'back';
				sides.add(sideName);
				const outline = outlineOf(prepared, piece, parity, path);
				if (!outline) continue;
				const { planeGroup, projected, boundsArea } = outline;
				const { frame } = planeGroup;
				const { bounds } = projected;
				const areaScaleTolerance = Math.max(
					1e-9,
					1e-6 * Math.max(1, projected.surfaceArea, projected.area),
				);
				const chartAreaScaleM2 =
					Math.abs(projected.surfaceArea - projected.area) > areaScaleTolerance
						? projected.surfaceArea / projected.area
						: 1;
				const chartId = chartOfPatch(
					planeGroup,
					patch,
					patches.patches,
					occurrence.mesh.ranges.length,
				);
				// Its own component keeps the light under glass from being smoothed into the area beside it.
				const component = `v1-comp:${path}:${sideName}:p${parity}${pi >= d1Count ? ':under-dielectric' : ''}`;
				const chartOwner = `${component}\0${chartId}`;
				const barrierGroup = encodeCanonicalTuple([
					'g4-v1-barrier/v1',
					path,
					sideName,
					component,
					String(parity),
				]);
				barrierGroups.add(barrierGroup);
				let chart = chartObjectByChartId.get(chartId);
				if (!chart) {
					chart = { kind: 's1-chart' as const, chartId };
					chartObjectByChartId.set(chartId, chart);
				}
				let chartKey = chartKeyByOwner.get(chartOwner);
				if (!chartKey) {
					chartKey = encodeCanonicalTuple([
						domainKey,
						path,
						sideName,
						component,
						's1-chart',
						chartId,
					]);
					chartKeyByOwner.set(chartOwner, chartKey);
				}
				const alphaMasked = material.coverage !== null;
				const fullRectBounds = !alphaMasked && outline.full;
				let coveredArea = projected.area;
				let supportError = 0;
				let spec: ReceiverLeafSpec;
				if (alphaMasked) {
					const classify = (rect: ReceiverBounds) =>
						classifyAlphaRect(
							rect,
							frame,
							projected.polygons,
							occurrence,
							material,
							materialIndex!,
						);
					const measured = measureQuadrature(bounds, classify, maxDepth);
					if (!(measured.coveredAreaM2 > 1e-12)) continue;
					coveredArea = measured.coveredAreaM2;
					supportError = measured.errorM2;
					alphaMaskedCellCount += 1;
					spec = {
						leaf: {
							leafId: nameCell(chartOwner, bounds, coveredArea),
							domainKey,
							occurrencePath: path,
							meshRevision: occurrence.record.mesh,
							side: sideName,
							component,
							chart,
							bounds,
							geometricAreaM2: boundsArea * chartAreaScaleM2,
							coveredAreaM2: coveredArea * chartAreaScaleM2,
							supportErrorM2: supportError * chartAreaScaleM2,
							coverageStatus: 'supported',
						},
						chartKey,
						chartAreaScaleM2,
						boundedQuadrature: { classify, maxDepth },
						barrierGroup,
					};
				} else if (cellSize !== undefined) {
					const children = cellsOfPiece(outline, cellSize);
					if (children.length === 0) continue;
					if (cells.length + children.length > maxLeaves)
						return {
							ok: false,
							reason: 'receiver-leaf-budget-exceeded',
							message: `Receiver geometry needs more than ${maxLeaves} leaves at ${cellSize} m.`,
						};
					const childSpecs: ReceiverLeafSpec[] = [];
					for (let ci = 0; ci < children.length; ci++) {
						if (
							ci > 0 &&
							(ci % 64 === 0 || clock.shouldYield()) &&
							!(await clock.checkpoint(shouldStop))
						)
							return cancelledV1Geometry();
						const child = children[ci]!;
						childSpecs.push({
							leaf: {
								leafId: nameCell(chartOwner, child.bounds, child.area),
								domainKey,
								occurrencePath: path,
								meshRevision: occurrence.record.mesh,
								side: sideName,
								component,
								chart,
								bounds: child.bounds,
								geometricAreaM2: child.boundsArea * chartAreaScaleM2,
								coveredAreaM2: child.area * chartAreaScaleM2,
								supportErrorM2: 0,
								coverageStatus: 'supported',
							},
							chartKey,
							chartAreaScaleM2,
							...(child.polygons ? { coveragePolygons: child.polygons } : {}),
							barrierGroup,
						});
					}
					cells.push(...childSpecs);
					for (const child of childSpecs) basePatchKeys.set(child.leaf.leafId, piece.key);
					if (cells.length > maxLeaves)
						return {
							ok: false,
							reason: 'receiver-leaf-budget-exceeded',
							message: `Receiver geometry needs more than ${maxLeaves} leaves at ${cellSize} m.`,
						};
					spec = childSpecs[0]!;
				} else {
					spec = {
						leaf: {
							leafId: nameCell(chartOwner, bounds, coveredArea),
							domainKey,
							occurrencePath: path,
							meshRevision: occurrence.record.mesh,
							side: sideName,
							component,
							chart,
							bounds,
							geometricAreaM2: boundsArea * chartAreaScaleM2,
							coveredAreaM2: coveredArea * chartAreaScaleM2,
							supportErrorM2: 0,
							coverageStatus: 'supported',
						},
						chartKey,
						chartAreaScaleM2,
						...(fullRectBounds ? {} : { coveragePolygons: projected.polygons }),
						barrierGroup,
					};
				}
				if (alphaMasked || cellSize === undefined) {
					cells.push(spec);
					basePatchKeys.set(spec.leaf.leafId, piece.key);
					if (cells.length > maxLeaves)
						return {
							ok: false,
							reason: 'receiver-leaf-budget-exceeded',
							message: `Receiver geometry needs more than ${maxLeaves} leaves.`,
						};
				}
				patchBindings.push({
					patchKey: piece.key,
					path,
					range: piece.range,
					side: piece.side,
					parity,
					material: material.id,
					chartId,
					chartKey,
					component,
					barrierGroup,
					chartAreaScaleM2,
					area: projected.area,
					...(pi >= d1Count ? { underDielectric: true as const } : {}),
					triangles: Array.from(piece.triangles),
					frame: {
						origin: [frame.origin[0], frame.origin[1], frame.origin[2]],
						uAxis: [frame.uAxis[0], frame.uAxis[1], frame.uAxis[2]],
						vAxis: [frame.vAxis[0], frame.vAxis[1], frame.vAxis[2]],
						normal: [frame.normal[0], frame.normal[1], frame.normal[2]],
						parity: frame.parity,
					},
				});
				coveredAreaM2 += coveredArea * chartAreaScaleM2;
			}
		}
		summaries.push(
			freezeContract({
				path,
				parity,
				determinantSign,
				sides: [...sides].sort(),
				patchCount,
				contactCutCount,
				alphaMaskedCellCount,
				coveredAreaM2,
				barrierGroups: [...barrierGroups].sort(),
			}),
		);
	}
	if (cells.length === 0)
		return {
			ok: false,
			reason: 'no-receiver-cells',
			message: 'V1 geometry produced no supported receiver cells.',
		};
	// Stage 3: cooperative receiver mesh construction.
	const built = await createReceiverMeshCooperative(
		{
			partitionGeneration: options.partitionGeneration,
			coverageRevision: options.coverageRevision,
			contactRevision: options.contactRevision,
			cells,
			provedSeams: [],
		},
		clock,
		shouldStop,
	);
	if (!built.ok)
		return {
			ok: false,
			reason: built.reason,
			message: built.message,
		};
	// Stage 4: leafPatchKeys, freeze and byte accounting.
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) return cancelledV1Geometry();
	const leafPatchKeys: Record<string, string> = {};
	for (let i = 0; i < built.mesh.cells.length; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop)))
			return cancelledV1Geometry();
		const cell = built.mesh.cells[i]!;
		if (cell.isLeaf) leafPatchKeys[cell.cellId] = basePatchKeys.get(cell.baseCellId)!;
	}
	for (let i = 0; i < patchBindings.length; i++) {
		if (i > 0 && i % 64 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return cancelledV1Geometry();
		if (!Object.isFrozen(patchBindings[i])) freezeOwned(patchBindings[i]);
	}
	Object.freeze(patchBindings);
	const result = {
		ok: true as const,
		mesh: built.mesh,
		occurrences: freezeContract(summaries),
		solids: freezeContract(solids.map((solid) => solid.path).sort()),
		seamPolicy: V1_SEAM_POLICY,
		patchBindings,
		leafPatchKeys: Object.freeze(leafPatchKeys),
	};
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) return cancelledV1Geometry();
	// The mesh says itself what it costs, whichever cells it took over from an earlier one.
	const wrapperAccountedBytes = await plainDataAccountedBytesCooperative(
		{ ...result, mesh: null },
		clock,
		shouldStop,
	);
	if (wrapperAccountedBytes === null) return cancelledV1Geometry();
	return {
		...result,
		wrapperAccountedBytes,
		accountedBytes: built.mesh.estimatedBytes + wrapperAccountedBytes,
	};
}

/** 2^-30 m (about 0.93 nm): exact in binary, far below any receiver feature. */
const EDGE_QUANTUM = 2 ** 30;
function snapEdge(value: number): number {
	return Math.round(value * EDGE_QUANTUM) / EDGE_QUANTUM;
}

/** Pieces that support may cut one piece of a cell into: some of them must be more than rounding. */
const SUPPORT_SPLITS = 16;

function subdivideLeaf(
	bounds: ReceiverBounds,
	polygons: readonly Polygon2[],
	cellSize: number,
): CutCell[] {
	const nu = Math.max(1, Math.ceil((bounds.uMax - bounds.uMin) / cellSize - 1e-9));
	const nv = Math.max(1, Math.ceil((bounds.vMax - bounds.vMin) / cellSize - 1e-9));
	const du = (bounds.uMax - bounds.uMin) / nu;
	const dv = (bounds.vMax - bounds.vMin) / nv;
	const out: CutCell[] = [];
	for (let j = 0; j < nv; j++)
		for (let i = 0; i < nu; i++) {
			// Neighbouring patches of one chart reach a shared edge through different
			// arithmetic; snapping every edge to a dyadic quantum makes those edges
			// bit-identical so half-open cells never overlap by rounding noise.
			const rect: ReceiverBounds = {
				uMin: snapEdge(bounds.uMin + i * du),
				uMax: snapEdge(i === nu - 1 ? bounds.uMax : bounds.uMin + (i + 1) * du),
				vMin: snapEdge(bounds.vMin + j * dv),
				vMax: snapEdge(j === nv - 1 ? bounds.vMax : bounds.vMin + (j + 1) * dv),
			};
			const pieces: Polygon2[] = [];
			let area = 0;
			for (const polygon of polygons) {
				const clipped = clipPolygonToRect(polygon, rect);
				if (clipped.length < 3) continue;
				const pieceArea = polygonArea(clipped);
				if (!(pieceArea > Math.max(1e-12, SUPPORT_SPLITS * roundingArea(clipped)))) continue;
				pieces.push(clipped);
				area += pieceArea;
			}
			if (!(area > 1e-12)) continue;
			out.push({
				bounds: rect,
				boundsArea: (rect.uMax - rect.uMin) * (rect.vMax - rect.vMin),
				area,
				polygons: pieces,
			});
		}
	return out;
}

/**
 * Split an exactly rectangular covered patch into the same snapped grid as
 * `subdivideLeaf`, without creating or clipping redundant coverage polygons.
 */
function subdivideRect(bounds: ReceiverBounds, cellSize: number): CutCell[] {
	const nu = Math.max(1, Math.ceil((bounds.uMax - bounds.uMin) / cellSize - 1e-9));
	const nv = Math.max(1, Math.ceil((bounds.vMax - bounds.vMin) / cellSize - 1e-9));
	const du = (bounds.uMax - bounds.uMin) / nu;
	const dv = (bounds.vMax - bounds.vMin) / nv;
	const out: CutCell[] = [];
	for (let j = 0; j < nv; j++)
		for (let i = 0; i < nu; i++) {
			const rect: ReceiverBounds = {
				uMin: snapEdge(bounds.uMin + i * du),
				uMax: snapEdge(i === nu - 1 ? bounds.uMax : bounds.uMin + (i + 1) * du),
				vMin: snapEdge(bounds.vMin + j * dv),
				vMax: snapEdge(j === nv - 1 ? bounds.vMax : bounds.vMin + (j + 1) * dv),
			};
			const boundsArea = (rect.uMax - rect.uMin) * (rect.vMax - rect.vMin);
			if (!(boundsArea > 1e-12)) continue;
			out.push({ bounds: rect, boundsArea, area: boundsArea });
		}
	return out;
}

/**
 * WS6 support registration for a V1 mesh built by either geometry entry point.
 * The support forest/index is built on first use; result fields and accounting
 * are unchanged.
 */
export function getV1ReceiverGeometrySupport(
	mesh: ReceiverMesh,
): ReceiverMeshSupportRegistration | null {
	return getRegisteredReceiverMeshSupport(mesh);
}

/** Convenience: total covered area of a receiver mesh. */
export function receiverMeshCoveredArea(mesh: ReceiverMesh): number {
	let total = 0;
	for (const cell of mesh.cells) if (cell.isLeaf) total += cell.coveredAreaM2;
	return total;
}

/** Convenience: polygon area helper for tests. */
export function receiverCellPolygonArea(cell: { readonly polygon: Polygon2 }): number {
	return polygonArea(cell.polygon);
}
