/**
 * LF3 · The qualified local reflection box.
 *
 * A local reflection is only meaningful where a physical interior actually
 * encloses the receiver: one closed Room, a rectangular plan with four straight
 * sides, and no other closed Room occupying the same vertical volume. This
 * module derives that box from the compiled Layout only — no renderer object,
 * camera or authored unit reader — so the acceptance can be tested as geometry.
 *
 * The box is an **oriented vertical prism**: a plan rectangle with Room-local
 * axes (a rotated Room keeps its own axes) and floor/ceiling elevations. The
 * same box drives three things:
 *
 * - the capture origin candidates and their clearance from occupied content;
 * - the receiver test (is this extent wholly inside the room?);
 * - the per-fragment exit in `resources/reflection-material.ts`, whose CPU twin is
 *   `localReflectionExit` here and is the independent reference for the Study's
 *   wall-marker comparison.
 */
import {
	LAYOUT_GEOMETRY_EPSILON,
	type CompiledLayoutGeometry,
	type CompiledRoom,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';

export type LocalVec3 = readonly [number, number, number];
export type LocalPlanAxis = readonly [number, number];
export type LocalBounds3 = {
	readonly min: LocalVec3;
	readonly max: LocalVec3;
};

export type LocalReflectionBox = {
	readonly roomId: string;
	/** Plan centre at mid-height, in world metres. */
	readonly center: LocalVec3;
	/** Room-local +X in world plan coordinates (unit, y = 0). */
	readonly axisX: LocalPlanAxis;
	/** Room-local +Z in world plan coordinates (unit, y = 0). */
	readonly axisZ: LocalPlanAxis;
	/** Half width, half height, half depth. */
	readonly halfExtents: LocalVec3;
	readonly floorElevation: number;
	readonly ceilingElevation: number;
	/** The Room's finished plan area, m². */
	readonly planArea: number;
};

export type LocalReflectionRoom = {
	readonly roomId: string;
	readonly box: LocalReflectionBox;
	/** Stable text for an unchanged accepted box; the epoch is the source identity. */
	readonly key: string;
};

const EPSILON = LAYOUT_GEOMETRY_EPSILON;

function closedRoom(room: CompiledRoom): boolean {
	return (
		room.overhead === 'closed' &&
		(room.cover === undefined || room.cover === 'closed') &&
		!room.openSides?.length &&
		room.floorPolygon.length >= 3 &&
		room.ceilingPolygon.length >= 3 &&
		room.ceilingElevation > room.floorElevation + EPSILON
	);
}

/** A rectangle's four corners, in polygon order, or null when it is not one. */
type PlanRectangle = {
	readonly corners: readonly LayoutVec2[];
	readonly axisX: LayoutVec2;
	readonly axisZ: LayoutVec2;
	readonly width: number;
	readonly depth: number;
	readonly center: LayoutVec2;
	readonly area: number;
};

function dedupeRing(points: readonly LayoutVec2[]): LayoutVec2[] {
	const unique: LayoutVec2[] = [];
	for (const point of points) {
		const last = unique.at(-1);
		if (last !== undefined && Math.hypot(last[0] - point[0], last[1] - point[1]) <= EPSILON)
			continue;
		unique.push([point[0], point[1]]);
	}
	if (unique.length > 1) {
		const first = unique[0]!;
		const last = unique.at(-1)!;
		if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= EPSILON) unique.pop();
	}
	return unique;
}

/** Drop a collinear vertex, so a wall-chain corner split is still a rectangle. */
function withoutCollinear(points: readonly LayoutVec2[]): LayoutVec2[] {
	const kept: LayoutVec2[] = [];
	for (let index = 0; index < points.length; index += 1) {
		const previous = points[(index - 1 + points.length) % points.length]!;
		const current = points[index]!;
		const next = points[(index + 1) % points.length]!;
		const ax = current[0] - previous[0];
		const az = current[1] - previous[1];
		const bx = next[0] - current[0];
		const bz = next[1] - current[1];
		const cross = ax * bz - az * bx;
		const length = Math.hypot(ax, az) * Math.hypot(bx, bz);
		if (length <= EPSILON || Math.abs(cross) <= EPSILON * length) continue;
		kept.push([current[0], current[1]]);
	}
	return kept;
}

function planRectangle(room: CompiledRoom): PlanRectangle | null {
	const ring = withoutCollinear(dedupeRing(room.floorPolygon));
	if (ring.length !== 4) return null;
	// The longest edge names the Room's own x axis; the opposite edge must be
	// parallel and equal, which the projection test below proves.
	let longest = 0;
	let length = 0;
	for (let index = 0; index < 4; index += 1) {
		const start = ring[index]!;
		const end = ring[(index + 1) % 4]!;
		const edge = Math.hypot(end[0] - start[0], end[1] - start[1]);
		if (edge > length + EPSILON) {
			length = edge;
			longest = index;
		}
	}
	if (length <= EPSILON) return null;
	const start = ring[longest]!;
	const end = ring[(longest + 1) % 4]!;
	const axisX: LayoutVec2 = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
	// Right-handed with world +Y: (x, z) → (z, −x).
	const axisZ: LayoutVec2 = [axisX[1], -axisX[0]];
	const along = ring.map((point) => point[0] * axisX[0] + point[1] * axisX[1]);
	const across = ring.map((point) => point[0] * axisZ[0] + point[1] * axisZ[1]);
	const minAlong = Math.min(...along);
	const maxAlong = Math.max(...along);
	const minAcross = Math.min(...across);
	const maxAcross = Math.max(...across);
	const width = maxAlong - minAlong;
	const depth = maxAcross - minAcross;
	if (width <= EPSILON || depth <= EPSILON) return null;
	// Every corner must sit on the rectangle's boundary: a projection-only fit
	// would accept a trapezium whose extents happen to match.
	for (let index = 0; index < ring.length; index += 1) {
		const a = along[index]!;
		const b = across[index]!;
		const onAlong = Math.abs(a - minAlong) <= EPSILON || Math.abs(a - maxAlong) <= EPSILON;
		const onAcross = Math.abs(b - minAcross) <= EPSILON || Math.abs(b - maxAcross) <= EPSILON;
		if (!onAlong || !onAcross) return null;
	}
	// Four corners only: a fit that uses two points for one corner is degenerate.
	const cornersOn = new Set(
		along.map((a, index) => {
			const b = across[index]!;
			const x = Math.abs(a - minAlong) <= EPSILON ? 'min' : 'max';
			const z = Math.abs(b - minAcross) <= EPSILON ? 'min' : 'max';
			return `${x}:${z}`;
		}),
	);
	if (cornersOn.size !== 4) return null;
	const alongCenter = (minAlong + maxAlong) / 2;
	const acrossCenter = (minAcross + maxAcross) / 2;
	const center: LayoutVec2 = [
		axisX[0] * alongCenter + axisZ[0] * acrossCenter,
		axisX[1] * alongCenter + axisZ[1] * acrossCenter,
	];
	// The polygon's own signed area proves the ring encloses the rectangle, not
	// just that its vertices touch it (the four-corner test above already fixes
	// a convex quad, so this is a cheap numerical confirmation).
	let doubleArea = 0;
	for (let index = 0; index < ring.length; index += 1) {
		const current = ring[index]!;
		const next = ring[(index + 1) % ring.length]!;
		doubleArea += current[0] * next[1] - next[0] * current[1];
	}
	const area = Math.abs(doubleArea) / 2;
	if (Math.abs(area - width * depth) > Math.max(1e-6, width * depth * 1e-5)) return null;
	return { corners: ring, axisX, axisZ, width, depth, center, area };
}

function verticalOverlap(left: CompiledRoom, right: CompiledRoom): boolean {
	return (
		Math.min(left.ceilingElevation, right.ceilingElevation) >
			Math.max(left.floorElevation, right.floorElevation) + EPSILON &&
		left.floorPolygon.length >= 3 &&
		right.floorPolygon.length >= 3
	);
}

/** Separating-axis test in plan for two oriented rectangles. */
function rectanglesOverlap(left: PlanRectangle, right: PlanRectangle): boolean {
	const axes: readonly LayoutVec2[] = [left.axisX, left.axisZ, right.axisX, right.axisZ];
	for (const axis of axes) {
		const project = (rectangle: PlanRectangle) => {
			const values = rectangle.corners.map((point) => point[0] * axis[0] + point[1] * axis[1]);
			return [Math.min(...values), Math.max(...values)] as const;
		};
		const a = project(left);
		const b = project(right);
		if (a[1] <= b[0] + EPSILON || b[1] <= a[0] + EPSILON) return false;
	}
	return true;
}

/**
 * Every Room that can own one classical mirror box.
 *
 * A candidate must be the only closed Room at its own vertical volume: two
 * storeys or a mezzanine overlap the same plan, and a captured cube would mix
 * their contents. Both candidates are refused rather than guessing.
 */
export function qualifiedLocalRooms(
	layout: CompiledLayoutGeometry | null,
): readonly LocalReflectionRoom[] {
	const candidates = (layout?.rooms ?? []).flatMap((room) => {
		if (!closedRoom(room)) return [];
		const rectangle = planRectangle(room);
		return rectangle === null ? [] : [{ room, rectangle }];
	});
	const qualified: LocalReflectionRoom[] = [];
	for (const candidate of candidates) {
		const ambiguous = candidates.some(
			(other) =>
				other !== candidate &&
				other.room.roomId !== candidate.room.roomId &&
				verticalOverlap(candidate.room, other.room) &&
				rectanglesOverlap(candidate.rectangle, other.rectangle),
		);
		if (ambiguous) continue;
		const { room, rectangle } = candidate;
		const center: LocalVec3 = [
			rectangle.center[0],
			(room.floorElevation + room.ceilingElevation) / 2,
			rectangle.center[1],
		];
		const box: LocalReflectionBox = {
			roomId: room.roomId,
			center,
			axisX: rectangle.axisX,
			axisZ: rectangle.axisZ,
			halfExtents: [
				rectangle.width / 2,
				(room.ceilingElevation - room.floorElevation) / 2,
				rectangle.depth / 2,
			],
			floorElevation: room.floorElevation,
			ceilingElevation: room.ceilingElevation,
			planArea: rectangle.area,
		};
		qualified.push({ roomId: room.roomId, box, key: boxKey(box) });
	}
	return qualified;
}

function rounded(value: number): string {
	return String(Math.round(value * 1e4) / 1e4);
}

/** A value key for the accepted box, not the source identity. */
export function boxKey(box: LocalReflectionBox): string {
	return [
		box.roomId,
		box.center.map(rounded).join(','),
		box.axisX.map(rounded).join(','),
		box.axisZ.map(rounded).join(','),
		box.halfExtents.map(rounded).join(','),
	].join('|');
}

/** Plan distance from the box centre, in Room-local axes. */
export function localPlanOffset(
	box: LocalReflectionBox,
	point: LocalVec3,
): readonly [number, number] {
	const x = point[0] - box.center[0];
	const z = point[2] - box.center[2];
	return [x * box.axisX[0] + z * box.axisX[1], x * box.axisZ[0] + z * box.axisZ[1]];
}

/** A world point inside the oriented prism, with a tolerance. */
export function localBoxContains(
	box: LocalReflectionBox,
	point: LocalVec3,
	tolerance = EPSILON,
): boolean {
	const [x, z] = localPlanOffset(box, point);
	const y = point[1] - box.center[1];
	return (
		Math.abs(x) <= box.halfExtents[0] + tolerance &&
		Math.abs(z) <= box.halfExtents[2] + tolerance &&
		Math.abs(y) <= box.halfExtents[1] + tolerance
	);
}

function boundsCorners(bounds: LocalBounds3): LocalVec3[] {
	const corners: LocalVec3[] = [];
	for (const x of [bounds.min[0], bounds.max[0]]) {
		for (const y of [bounds.min[1], bounds.max[1]]) {
			for (const z of [bounds.min[2], bounds.max[2]]) corners.push([x, y, z]);
		}
	}
	return corners;
}

/** The whole extent lies inside the prism; a spanning receiver is not qualified. */
export function localBoxContainsBounds(
	box: LocalReflectionBox,
	bounds: LocalBounds3,
	tolerance = EPSILON,
): boolean {
	return boundsCorners(bounds).every((corner) => localBoxContains(box, corner, tolerance));
}

/** The largest distance from `origin` to any corner of an accepted bound. */
export function boundsDistance(origin: LocalVec3, bounds: LocalBounds3): number {
	let farthest = 0;
	for (const corner of boundsCorners(bounds)) {
		farthest = Math.max(
			farthest,
			Math.hypot(corner[0] - origin[0], corner[1] - origin[1], corner[2] - origin[2]),
		);
	}
	return farthest;
}

/** A participant that occupies the capture volume but is not the shell. */
export type LocalCaptureOrigin = {
	/** Room-local offset choice, for diagnostics: `centre`, `+x+z`, … */
	readonly choice: 'centre' | '+x+z' | '+x-z' | '-x+z' | '-x-z';
	readonly origin: LocalVec3;
};

const QUARTER_CHOICES: readonly {
	readonly choice: Exclude<LocalCaptureOrigin['choice'], 'centre'>;
	readonly x: number;
	readonly z: number;
}[] = [
	{ choice: '+x+z', x: 1, z: 1 },
	{ choice: '+x-z', x: 1, z: -1 },
	{ choice: '-x+z', x: -1, z: 1 },
	{ choice: '-x-z', x: -1, z: -1 },
];

function worldPoint(box: LocalReflectionBox, along: number, y: number, across: number): LocalVec3 {
	return [
		box.center[0] + box.axisX[0] * along + box.axisZ[0] * across,
		y,
		box.center[2] + box.axisX[1] * along + box.axisZ[1] * across,
	];
}

/**
 * The capture origin: the box centre first, then four quarter-plan candidates at
 * mid-height in stable Room-local order. A candidate is clear when it is not
 * inside an occupied non-shell bound and keeps the near plane out of it.
 */
export function localCaptureOrigin(
	box: LocalReflectionBox,
	occupied: readonly LocalBounds3[],
	near: number,
): LocalCaptureOrigin | null {
	const clearance = Math.max(near, 0.02);
	const clear = (point: LocalVec3): boolean =>
		!occupied.some((bounds) => {
			const expanded: LocalBounds3 = {
				min: [bounds.min[0] - clearance, bounds.min[1] - clearance, bounds.min[2] - clearance],
				max: [bounds.max[0] + clearance, bounds.max[1] + clearance, bounds.max[2] + clearance],
			};
			return (
				point[0] >= expanded.min[0] &&
				point[0] <= expanded.max[0] &&
				point[1] >= expanded.min[1] &&
				point[1] <= expanded.max[1] &&
				point[2] >= expanded.min[2] &&
				point[2] <= expanded.max[2]
			);
		});
	const y = box.center[1];
	const centre: LocalVec3 = [box.center[0], y, box.center[2]];
	if (clear(centre)) return { choice: 'centre', origin: centre };
	// A quarter candidate still has to leave the near plane inside the box and
	// outside the occupied bound; the box half-extents are the hard limit.
	const along = box.halfExtents[0] / 2;
	const across = box.halfExtents[2] / 2;
	for (const candidate of QUARTER_CHOICES) {
		if (along < clearance || across < clearance) return null;
		const point = worldPoint(box, candidate.x * along, y, candidate.z * across);
		if (!localBoxContains(box, point, -clearance)) continue;
		if (clear(point)) return { choice: candidate.choice, origin: point };
	}
	return null;
}

/** Transform a world point into Room-local coordinates relative to the box centre. */
export function localBoxPoint(box: LocalReflectionBox, point: LocalVec3): LocalVec3 {
	const [x, z] = localPlanOffset(box, point);
	return [x, point[1] - box.center[1], z];
}

export type LocalReflectionExit = {
	/** The plan exit point on the nearest forward face, in world metres. */
	readonly exit: LocalVec3;
	/** The direction from the actual capture origin to that exit (unit). */
	readonly direction: LocalVec3;
	/** Distance along `direction` from the receiver point to the exit. */
	readonly distance: number;
};

/**
 * The independent CPU reference for the shader's box projection.
 *
 * `p + t·r` is clipped to the nearest forward face; a component parallel to a
 * face is unbounded on that axis. No finite forward exit (a point outside the
 * prism, or a degenerate direction) returns null, which the material renders as
 * the fallback rather than inventing a direction.
 */
export function localReflectionExit(
	box: LocalReflectionBox,
	origin: LocalVec3,
	point: LocalVec3,
	direction: LocalVec3,
): LocalReflectionExit | null {
	const [px, py, pz] = localBoxPoint(box, point);
	const originLocal = localBoxPoint(box, origin);
	const dx = direction[0] * box.axisX[0] + direction[2] * box.axisX[1];
	const dy = direction[1];
	const dz = direction[0] * box.axisZ[0] + direction[2] * box.axisZ[1];
	const local = [px, py, pz] as const;
	const dir = [dx, dy, dz] as const;
	const half = box.halfExtents;
	let nearest = Number.POSITIVE_INFINITY;
	for (let axis = 0; axis < 3; axis += 1) {
		const component = dir[axis]!;
		if (Math.abs(component) <= 1e-8) continue;
		const face = component > 0 ? half[axis]! : -half[axis]!;
		const distance = (face - local[axis]!) / component;
		if (distance > 0 && distance < nearest) nearest = distance;
	}
	if (!Number.isFinite(nearest)) return null;
	const exitLocal: LocalVec3 = [
		local[0] + dir[0] * nearest,
		local[1] + dir[1] * nearest,
		local[2] + dir[2] * nearest,
	];
	const exit = worldPoint(box, exitLocal[0], box.center[1] + exitLocal[1], exitLocal[2]);
	const sx = exitLocal[0] - originLocal[0];
	const sy = exitLocal[1] - originLocal[1];
	const sz = exitLocal[2] - originLocal[2];
	const length = Math.hypot(sx, sy, sz);
	if (length <= 1e-8) return null;
	const sampleDirection: LocalVec3 = [
		(box.axisX[0] * sx + box.axisZ[0] * sz) / length,
		sy / length,
		(box.axisX[1] * sx + box.axisZ[1] * sz) / length,
	];
	return { exit, direction: sampleDirection, distance: nearest };
}

/** A receiver's scored area contribution, already accepted on the canvas. */
export type LocalReceiverArea = {
	readonly roomId: string;
	readonly area: number;
};

/**
 * Choose the qualified Room carrying the greatest accepted receiver area. Ties
 * are broken by stable Room id; no score means no local reflection, because a
 * capture nobody reflects is work without a consumer.
 */
export function selectedLocalRoom(
	rooms: readonly LocalReflectionRoom[],
	receivers: readonly LocalReceiverArea[],
): LocalReflectionRoom | null {
	const totals = new Map<string, number>();
	for (const receiver of receivers) {
		if (!(receiver.area > 0) || !Number.isFinite(receiver.area)) continue;
		totals.set(receiver.roomId, (totals.get(receiver.roomId) ?? 0) + receiver.area);
	}
	let selection: LocalReflectionRoom | null = null;
	let best = 0;
	for (const room of rooms) {
		const area = totals.get(room.roomId) ?? 0;
		if (area <= 0) continue;
		if (
			selection === null ||
			area > best + 1e-9 ||
			(Math.abs(area - best) <= 1e-9 && room.roomId < selection.roomId)
		) {
			selection = room;
			best = area;
		}
	}
	return selection;
}
