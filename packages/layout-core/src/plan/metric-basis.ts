/**
 * The metric chart of one certified Layout surface.
 *
 * Align never reconstructs a surface's parametrisation. This module is the one
 * geometry-owned read that says where a surface's native metre chart starts,
 * which way its U and V axes point, how far it extends and which Level datum
 * lifts its V origin. The editor's Align overlay, `materials/bind.ts` and the
 * retained Warehouse/Room/Region builders all consume these facts; none of them
 * derives a second endpoint or floor axis.
 *
 * Two concrete charts exist:
 *
 * - a **Wall side**: `u` is chainage along the compiled centreline from the
 *   Wall's start (the same arc distance the face builder emits as vertex `u`),
 *   `v` is height above the Wall's own subject base (`subjectBaseY`, C1). U
 *   increases from the authored start on both sides.
 * - a **horizontal face** (Room floor, Region top): `u` is world `x`, `v` is
 *   world `−z`, at the published face elevation. World phase means a claimed
 *   piece keeps continuous phase across a seam (C6, C11), and a Level elevation
 *   edit needs no correspondence witness.
 *
 * A chart is admitted only when it is a single affine chart over the exposed
 * face: every contributing compiled station must lie on the chord within the
 * Layout geometry tolerance and its chainage must be affine in position along
 * that chord. A curved Wall, a mitred closed seam or a degenerate face refuses
 * with a code instead of returning a chart that would silently slide.
 */
import type {
	CompiledLayoutGeometry,
	CompiledPhysicalWall,
	CompiledRegion,
} from '../geometry/types';
import type { LayoutVec2 } from '../geometry/coordinates';
import { LAYOUT_GEOMETRY_EPSILON } from '../geometry/openings';
import { subjectBaseY } from '../geometry/subject-base';
import type { Vec3 } from '../kernel/types';
import { legJoinsByWall } from '../wall/junction/joins';
import {
	wallFaceCornerFromJoin,
	wallFaceEndOpen,
	wallFaceSampleAt,
	wallFaceStationPoint,
	squareWallFaceCorner,
} from '../wall/face-station';
import type { LayoutSurfaceRef } from './surface-reference';

/** The two admitted chart families. */
export type MetricChartKind = 'wall-side' | 'horizontal';

export type MetricSurfaceBasis = {
	readonly kind: 'basis';
	readonly surface: LayoutSurfaceRef;
	readonly chart: MetricChartKind;
	/** World point at chart (0, 0): the side station at the Wall start on its base, or the world origin at the face elevation. */
	readonly origin: Vec3;
	/** World unit vector along +u. */
	readonly uAxis: Vec3;
	/** World unit vector along +v. */
	readonly vAxis: Vec3;
	/** Metres per native chart unit. Layout charts are metre charts. */
	readonly uvMeters: readonly [number, number];
	/** U extents in chart units (metres along `uAxis` from `origin`). */
	readonly uMeters: readonly [number, number];
	/** V extents in chart units (metres along `vAxis` from `origin`). */
	readonly vMeters: readonly [number, number];
	/** World Y the V axis is measured from: the Wall's subject base, or the face elevation. */
	readonly baseY: number;
	/**
	 * The admitted planar run a Wall side proves: the world point and chainage at
	 * both ends of the exposed domain. The point at chainage `u` is
	 * `p0 + (p1 − p0)·(u − u0)/(u1 − u0)`; invert by projecting onto `p1 − p0`.
	 */
	readonly run: {
		readonly u0: number;
		readonly u1: number;
		readonly p0: Vec3;
		readonly p1: Vec3;
	} | null;
};

export type MetricSurfaceBasisRefusalCode =
	| 'missing-surface'
	| 'not-compiled'
	| 'unsupported-face'
	| 'non-planar'
	| 'degenerate';

export type MetricSurfaceBasisRefusal = {
	readonly kind: 'refused';
	readonly surface: LayoutSurfaceRef;
	readonly code: MetricSurfaceBasisRefusalCode;
	readonly message: string;
};

export type MetricSurfaceBasisResult = MetricSurfaceBasis | MetricSurfaceBasisRefusal;

/** The reference the horizontal chart of one compiled face reads. */
function horizontalBasis(
	surface: LayoutSurfaceRef,
	points: readonly LayoutVec2[],
	elevation: number,
): MetricSurfaceBasisResult {
	if (points.length < 3 || !Number.isFinite(elevation)) {
		return {
			kind: 'refused',
			surface,
			code: 'degenerate',
			message: 'That face has no finite published polygon.',
		};
	}
	let minX = Infinity;
	let maxX = -Infinity;
	let minZ = Infinity;
	let maxZ = -Infinity;
	for (const [x, z] of points) {
		if (!Number.isFinite(x) || !Number.isFinite(z)) {
			return {
				kind: 'refused',
				surface,
				code: 'degenerate',
				message: 'That face has a non-finite point.',
			};
		}
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minZ = Math.min(minZ, z);
		maxZ = Math.max(maxZ, z);
	}
	if (!(maxX - minX > LAYOUT_GEOMETRY_EPSILON) || !(maxZ - minZ > LAYOUT_GEOMETRY_EPSILON)) {
		return {
			kind: 'refused',
			surface,
			code: 'degenerate',
			message: 'That face has no finite plan extent.',
		};
	}
	return {
		kind: 'basis',
		surface,
		chart: 'horizontal',
		origin: [0, elevation, 0],
		uAxis: [1, 0, 0],
		vAxis: [0, 0, -1],
		uvMeters: [1, 1],
		uMeters: [minX, maxX],
		vMeters: [-maxZ, -minZ],
		baseY: elevation,
		run: null,
	};
}

/** Which sign of the compiled station normal names the authored side. */
export function wallSideSign(side: 'left' | 'right'): 1 | -1 {
	return side === 'left' ? 1 : -1;
}

/**
 * The Wall side's admitted metre chart, or a refusal when its exposed stations
 * do not share one planar run.
 */
function wallBasis(
	compiled: CompiledLayoutGeometry,
	wall: CompiledPhysicalWall,
	surface: LayoutSurfaceRef & { readonly kind: 'wall-side' },
): MetricSurfaceBasisResult {
	const samples = wall.samples;
	if (samples.length < 2 || !(wall.thickness > 0) || !(wall.length > LAYOUT_GEOMETRY_EPSILON)) {
		return {
			kind: 'refused',
			surface,
			code: 'degenerate',
			message: 'That Wall has no usable compiled length or thickness.',
		};
	}
	const baseY = subjectBaseY(compiled, wall);
	if (baseY === null) {
		return {
			kind: 'refused',
			surface,
			code: 'degenerate',
			message: 'That Wall has no Level datum to measure its height from.',
		};
	}
	const half = wall.thickness / 2;
	const sign = wallSideSign(surface.side);
	const first = samples[0]!;
	const last = samples.at(-1)!;
	const ends = legJoinsByWall(compiled.junctions).get(wall.wallId) ?? {
		start: null,
		end: null,
	};
	const corners = {
		start: wallFaceCornerFromJoin(
			ends.start,
			squareWallFaceCorner(first.point, first.normal, half),
		),
		end: wallFaceCornerFromJoin(ends.end, squareWallFaceCorner(last.point, last.normal, half)),
	};
	const startOpen = wallFaceEndOpen(ends.start);
	const endOpen = wallFaceEndOpen(ends.end);
	const u0 = ends.start?.clipDistance ?? first.distance;
	const u1 =
		ends.end?.clipDistance === undefined ? last.distance : last.distance - ends.end.clipDistance;
	const span = u1 - u0;
	if (!(span > LAYOUT_GEOMETRY_EPSILON)) {
		return {
			kind: 'refused',
			surface,
			code: 'degenerate',
			message: 'That Wall has no exposed chainage span.',
		};
	}
	const stationPoint = (distance: number): LayoutVec2 =>
		wallFaceStationPoint({
			samples,
			sample: wallFaceSampleAt(samples, distance),
			offset: half * sign,
			startCorner: corners.start,
			endCorner: corners.end,
			startOpen,
			endOpen,
		});
	const start = stationPoint(u0);
	const end = stationPoint(u1);
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const length = Math.hypot(dx, dz);
	if (!(length > LAYOUT_GEOMETRY_EPSILON)) {
		return {
			kind: 'refused',
			surface,
			code: 'non-planar',
			message: 'That Wall side closes on itself; Align needs an open run.',
		};
	}
	const ux = dx / length;
	const uz = dz / length;
	// A single affine chart requires every contributing emitted station to sit
	// on the chord and its chainage to be affine in position along that chord.
	// Curved, mitered or closed-seam runs fail here rather than sliding under
	// Align. The station point is the builder's own corner/reach rule, so this
	// proves the chart against emitted vertices rather than a second endpoint.
	const tolerance = Math.max(LAYOUT_GEOMETRY_EPSILON, wall.length * 1e-9);
	const stations = [u0, u1];
	for (const sample of samples) {
		if (
			sample.distance > u0 + LAYOUT_GEOMETRY_EPSILON &&
			sample.distance < u1 - LAYOUT_GEOMETRY_EPSILON
		)
			stations.push(sample.distance);
	}
	for (const distance of stations) {
		const point = stationPoint(distance);
		const rx = point[0] - start[0];
		const rz = point[1] - start[1];
		const along = rx * ux + rz * uz;
		const across = rx * -uz + rz * ux;
		if (Math.abs(across) > tolerance) {
			return {
				kind: 'refused',
				surface,
				code: 'non-planar',
				message: 'That Wall side is curved; Align needs one planar run.',
			};
		}
		const expected = ((distance - u0) / span) * length;
		if (Math.abs(along - expected) > tolerance) {
			return {
				kind: 'refused',
				surface,
				code: 'non-planar',
				message:
					'That Wall side has emitted stations off its chainage; Align needs one planar run.',
			};
		}
	}
	const vMax = Math.max(0.01, wall.bounds3.max[1] - baseY);
	// `origin` is chart (0, 0), not the emitted start vertex. When the start
	// emits a nonzero chainage `u0`, chainage zero lies `u0` behind it; otherwise
	// `worldToBasis(start)` would report `u0` and a clipped wall's overlay would
	// disagree with the vertex it points at.
	const origin: Vec3 = [start[0] - u0 * ux, baseY, start[1] - u0 * uz];
	return {
		kind: 'basis',
		surface,
		chart: 'wall-side',
		origin,
		uAxis: [ux, 0, uz],
		vAxis: [0, 1, 0],
		uvMeters: [1, 1],
		uMeters: [u0, u1],
		vMeters: [0, vMax],
		baseY,
		run: {
			u0,
			u1,
			p0: [start[0], baseY, start[1]],
			p1: [end[0], baseY, end[1]],
		},
	};
}

function regionTopBasis(
	region: CompiledRegion,
	surface: LayoutSurfaceRef & { readonly kind: 'region-face' },
): MetricSurfaceBasisResult {
	if (surface.face !== 'top') {
		return {
			kind: 'refused',
			surface,
			code: 'unsupported-face',
			message: 'Align is admitted on a Region top only.',
		};
	}
	const faces = region.faces.filter((face) => face.surface === 'top' && face.ref === undefined);
	if (faces.length === 0) {
		return {
			kind: 'refused',
			surface,
			code: 'missing-surface',
			message: 'That Region has no compiled top face.',
		};
	}
	const points: LayoutVec2[] = [];
	for (const face of faces) for (const point of face.polygon) points.push([point[0], point[2]]);
	const elevation = region.topY;
	return horizontalBasis(surface, points, elevation);
}

/**
 * Read one certified surface's metric chart from compiled Layout geometry.
 *
 * This is the only geometry-owned source of a surface's chart. A caller that
 * gets a refusal keeps the current assignment and reports why; it never falls
 * back to a second reconstruction.
 */
export function metricSurfaceBasis(
	compiled: CompiledLayoutGeometry,
	reference: LayoutSurfaceRef,
): MetricSurfaceBasisResult {
	switch (reference.kind) {
		case 'wall-side': {
			const wall = compiled.walls.find((candidate) => candidate.wallId === reference.wallId);
			if (wall === undefined) {
				return {
					kind: 'refused',
					surface: reference,
					code: 'missing-surface',
					message: `Wall "${reference.wallId}" is not part of this compiled Layout.`,
				};
			}
			return wallBasis(compiled, wall, reference);
		}
		case 'room-floor': {
			const room = compiled.rooms.find((candidate) => candidate.roomId === reference.roomId);
			if (room === undefined) {
				return {
					kind: 'refused',
					surface: reference,
					code: 'missing-surface',
					message: `Space "${reference.roomId}" is not part of this compiled Layout.`,
				};
			}
			const rings = room.floorRings ?? [room.floorPolygon];
			return horizontalBasis(reference, rings.flat(), room.floorElevation);
		}
		case 'room-lid':
			return {
				kind: 'refused',
				surface: reference,
				code: 'unsupported-face',
				message: 'Align is not admitted on a Space lid.',
			};
		case 'region-face': {
			const region = compiled.regions.find(
				(candidate) => candidate.regionId === reference.regionId,
			);
			if (region === undefined) {
				return {
					kind: 'refused',
					surface: reference,
					code: 'missing-surface',
					message: `Region "${reference.regionId}" is not part of this compiled Layout.`,
				};
			}
			return regionTopBasis(region, reference);
		}
	}
}

/** Chart (u, v) metres → world point. */
export function basisToWorld(basis: MetricSurfaceBasis, u: number, v: number): Vec3 {
	return [
		basis.origin[0] + basis.uAxis[0] * u + basis.vAxis[0] * v,
		basis.origin[1] + basis.uAxis[1] * u + basis.vAxis[1] * v,
		basis.origin[2] + basis.uAxis[2] * u + basis.vAxis[2] * v,
	];
}

/**
 * World point → chart (u, v) metres. Null when the basis has no world affine
 * (never today) or the point is non-finite.
 */
export function worldToBasis(basis: MetricSurfaceBasis, point: Vec3): [number, number] | null {
	if (!point.every(Number.isFinite)) return null;
	const rx = point[0] - basis.origin[0];
	const ry = point[1] - basis.origin[1];
	const rz = point[2] - basis.origin[2];
	const u = rx * basis.uAxis[0] + ry * basis.uAxis[1] + rz * basis.uAxis[2];
	const v = rx * basis.vAxis[0] + ry * basis.vAxis[1] + rz * basis.vAxis[2];
	return Number.isFinite(u) && Number.isFinite(v) ? [u, v] : null;
}
