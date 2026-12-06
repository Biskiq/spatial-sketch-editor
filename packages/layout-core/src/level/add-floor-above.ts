import type { LayoutVec2 } from '../geometry/coordinates';
import { LAYOUT_GEOMETRY_EPSILON } from '../geometry/openings';
import { overheadRegionRisesAbove } from '../geometry/overhead-region';
import { ringOverlapArea } from '../geometry/surface-stage/contact-area';
import type { CompiledLayoutGeometry, CompiledPhysicalWall, CompiledRoom } from '../geometry/types';
import type { LayoutIdCapture } from '../plan/id-capture';
import { allocateCapturedId } from '../plan/id-capture';
import { cloneRoomEnclosure } from '../plan/duplicate/rooms';
import { resolveRoomCopyEnclosure } from '../room/isolation';
import { MAX_LAYOUT_REGION_POINTS } from '../room/region-validation';
import { polygonContainsPolygon } from '../room/space-outline';
import type { LayoutDocument, LayoutRegion } from '../wall/types';
import {
	gateLevelCandidate,
	guardedLevelPlan,
	insertLevel,
	levelReject,
	type LevelPlan,
} from './planners';

/** The default slab thickness of `Add a floor above` (§6.9). */
export const FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS = 0.25;
/** A Level whose datum lies this close to the new one is reused, never duplicated. */
export const FLOOR_ABOVE_LEVEL_REUSE_METERS = 0.001;

export type OverheadOverRoomChoice = 'lift' | 'leave';

function shoelace(ring: readonly LayoutVec2[]): number {
	let area = 0;
	for (let i = 0; i < ring.length; i++) {
		const [ax, az] = ring[i]!;
		const [bx, bz] = ring[(i + 1) % ring.length]!;
		area += ax * bz - bx * az;
	}
	return area / 2;
}

function distanceToPolyline(point: LayoutVec2, line: readonly LayoutVec2[]): number {
	let best = Infinity;
	for (let i = 0; i + 1 < line.length; i++) {
		const [ax, az] = line[i]!;
		const [bx, bz] = line[i + 1]!;
		const dx = bx - ax;
		const dz = bz - az;
		const len2 = dx * dx + dz * dz;
		const t =
			len2 === 0
				? 0
				: Math.max(0, Math.min(1, ((point[0] - ax) * dx + (point[1] - az) * dz) / len2));
		best = Math.min(best, Math.hypot(point[0] - (ax + t * dx), point[1] - (az + t * dz)));
	}
	return best;
}

/**
 * A Room's outer envelope (§6.9): its compiled centerline outline with every
 * edge pushed out to the outer face of the boundary Wall that owns it, the
 * corners meeting as the compiled Junction corners do (mitred). Only the Room's
 * own boundary Walls (`boundaryWallIds`) can own an edge: an unrelated Wall on
 * the Level never widens it. A stated open side has no Wall and stays on its
 * centerline.
 */
export function roomOuterEnvelope(
	room: CompiledRoom,
	walls: readonly CompiledPhysicalWall[],
	boundaryWallIds: readonly string[],
): LayoutVec2[] {
	const owned = new Set(boundaryWallIds);
	const levelWalls = walls.filter(
		(wall) => wall.floorId === room.floorId && owned.has(wall.wallId),
	);
	const outline = room.floorPolygon;
	const n = outline.length;
	if (n < 3) return [];
	const sign = shoelace(outline) > 0 ? 1 : -1;
	const lines = outline.map((a, i) => {
		const b = outline[(i + 1) % n]!;
		const dx = b[0] - a[0];
		const dz = b[1] - a[1];
		const len = Math.hypot(dx, dz);
		const mid: LayoutVec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
		let half = 0;
		let nearest = Infinity;
		for (const wall of levelWalls) {
			const distance = distanceToPolyline(
				mid,
				wall.samples.map(({ point }) => point),
			);
			if (distance < nearest) {
				nearest = distance;
				half = wall.thickness / 2;
			}
		}
		if (!(nearest <= half)) half = 0;
		// Outward normal of a counterclockwise (shoelace-positive) ring.
		const nx = len === 0 ? 0 : (sign * dz) / len;
		const nz = len === 0 ? 0 : (-sign * dx) / len;
		return {
			a: [a[0] + nx * half, a[1] + nz * half] as LayoutVec2,
			b: [b[0] + nx * half, b[1] + nz * half] as LayoutVec2,
		};
	});
	return lines.map((line, i) => {
		const previous = lines[(i + n - 1) % n]!;
		const [p1, p2] = [previous.a, previous.b];
		const [q1, q2] = [line.a, line.b];
		const d1: LayoutVec2 = [p2[0] - p1[0], p2[1] - p1[1]];
		const d2: LayoutVec2 = [q2[0] - q1[0], q2[1] - q1[1]];
		const cross = d1[0] * d2[1] - d1[1] * d2[0];
		const scale = Math.hypot(...d1) * Math.hypot(...d2);
		// Collinear neighbours (a sampled curve or a straight continuation) meet
		// at the shared offset point.
		if (scale === 0 || Math.abs(cross) <= 1e-9 * scale) return q1;
		const t = ((q1[0] - p1[0]) * d2[1] - (q1[1] - p1[1]) * d2[0]) / cross;
		return [p1[0] + t * d1[0], p1[1] + t * d1[1]] as LayoutVec2;
	});
}

const snap = (value: number): number => Math.round(value * 1e9) / 1e9 + 0;

/** Positive area, by the stage's own measure (ML4). */
const POSITIVE_AREA = LAYOUT_GEOMETRY_EPSILON * LAYOUT_GEOMETRY_EPSILON;

function boundaryWallIdsOf(document: LayoutDocument, roomId: string): string[] {
	const room = document.rooms.find((candidate) => candidate.id === roomId);
	return room === undefined ? [] : room.boundary.map(({ wallId }) => wallId);
}

/**
 * The overhead Regions over a Room on its Level, each with its default (§6.9):
 * `lift` when its footprint lies inside the Room's outer envelope, else `leave`.
 * A Region is over the Room only when its footprint shares positive area with
 * the envelope and its underside rises above the Room's floor there.
 */
export function overheadRegionsOverRoom(
	document: LayoutDocument,
	geometry: CompiledLayoutGeometry,
	roomId: string,
): readonly {
	readonly regionId: string;
	readonly choice: OverheadOverRoomChoice;
}[] {
	const room = geometry.rooms.find((candidate) => candidate.roomId === roomId);
	if (room === undefined) return [];
	const envelope = roomOuterEnvelope(room, geometry.walls, boundaryWallIdsOf(document, roomId));
	const compiledRegions = new Map(geometry.regions.map((region) => [region.regionId, region]));
	return document.regions
		.filter((region) => region.levelId === room.floorId && region.role === 'overhead')
		.filter((region) => ringOverlapArea(envelope, region.footprint.points) > POSITIVE_AREA)
		.filter(({ id }) => {
			const region = compiledRegions.get(id);
			return (
				region !== undefined && overheadRegionRisesAbove(region, envelope, room.floorElevation)
			);
		})
		.map((region) => ({
			regionId: region.id,
			choice: polygonContainsPolygon(envelope, region.footprint.points) ? 'lift' : 'leave',
		}));
}

/**
 * `Room → Add a floor above` (§6.9): one document operation.
 *
 * - The new datum is the Room's compiled `ceilingElevation` plus the slab
 *   thickness; a Level within 1 mm is reused, otherwise one is inserted in order.
 *   On a reused Level the slab's effective thickness is that Level's datum less
 *   the ceiling, so no gap or overlap opens against either contact.
 * - The slab is a floor Region on that Level at elevation 0, with the Room's outer
 *   envelope as its footprint, so the Room's Walls meet its underside and the
 *   underside claims the Room's lid (ML4). Thickness 0 means no slab.
 * - The enclosure is copied at the destination datum without Openings or
 *   Objects. Its Wall sides, floor and lid carry their Finishes by lineage.
 * - An overhead Region over the Room is lifted onto the new Level (its
 *   floor-relative elevation unchanged) or left, per `overhead` or its default.
 */
export function planAddFloorAbove(
	document: LayoutDocument,
	geometry: CompiledLayoutGeometry,
	intent: {
		readonly roomId: string;
		readonly slabThickness?: number;
		readonly overhead?: Readonly<Record<string, OverheadOverRoomChoice>>;
	},
	capture: LayoutIdCapture,
): LevelPlan {
	const room = geometry.rooms.find((candidate) => candidate.roomId === intent.roomId);
	const source = document.rooms.find((candidate) => candidate.id === intent.roomId);
	if (room === undefined || source === undefined) {
		return levelReject('unknown_room', `Unknown room '${intent.roomId}'`);
	}
	// SP3: a floor-backed Space has no Walls to carry a storey.
	if (source.floorRegionId !== undefined) {
		return levelReject('space_follows_floor', 'Add a floor above needs a room bounded by walls.');
	}
	const thickness = intent.slabThickness ?? FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS;
	if (!Number.isFinite(thickness) || thickness < 0) {
		return levelReject('invalid_value', 'A slab thickness must be 0 or more metres');
	}
	const requestedDatum = room.ceilingElevation + thickness;
	const envelope = roomOuterEnvelope(
		room,
		geometry.walls,
		source.boundary.map(({ wallId }) => wallId),
	);
	if (envelope.length < 3) {
		return levelReject('invalid_room_outline', `Room '${intent.roomId}' has no usable outline`);
	}
	if (envelope.length > MAX_LAYOUT_REGION_POINTS) {
		return levelReject(
			'region_point_count',
			`Room '${intent.roomId}' outline has ${envelope.length} points; a slab stores at most ${MAX_LAYOUT_REGION_POINTS}`,
		);
	}
	// No Object is copied, so a read-only profile Object is not this operation's concern.
	const enclosure = resolveRoomCopyEnclosure(document, intent.roomId, { objects: false });
	if (enclosure.kind === 'rejected') {
		return levelReject(enclosure.rejection.code, enclosure.rejection.message);
	}
	const defaults = overheadRegionsOverRoom(document, geometry, intent.roomId);
	for (const regionId of Object.keys(intent.overhead ?? {})) {
		if (!defaults.some((entry) => entry.regionId === regionId)) {
			return levelReject('invalid_value', `Region '${regionId}' is not over this room`);
		}
	}

	return guardedLevelPlan(() => {
		let candidate = document;
		const reused = document.levels.find(
			(level) => Math.abs(level.elevation - requestedDatum) <= FLOOR_ABOVE_LEVEL_REUSE_METERS,
		);
		let levelId: string;
		// The slab spans exactly from the Room's ceiling to the Level datum, so a
		// reused Level within 1 mm keeps both contacts: the copied floor stands on
		// the slab top and the slab underside claims the Room's lid.
		let slabThickness = thickness;
		if (reused !== undefined) {
			if (reused.id === room.floorId) {
				return levelReject('level_order', 'A floor above needs a slab or a room with height');
			}
			if (thickness > 0) {
				slabThickness = snap(reused.elevation - room.ceilingElevation);
				if (!(slabThickness > 0)) {
					return levelReject(
						'level_order',
						`Level '${reused.id}' does not leave room for a slab above this room`,
					);
				}
			}
			levelId = reused.id;
		} else {
			const inserted = insertLevel(candidate, requestedDatum, capture);
			candidate = inserted.document;
			levelId = inserted.level.id;
		}

		let slabRegionId: string | undefined;
		if (thickness > 0) {
			slabRegionId = allocateCapturedId(
				new Set(candidate.regions.map(({ id }) => id)),
				`${intent.roomId}-slab`,
				capture,
			);
			const slab: LayoutRegion = {
				id: slabRegionId,
				levelId,
				role: 'floor',
				elevation: 0,
				thickness: slabThickness,
				// Stored source carries no float residue from the corner solve.
				footprint: {
					kind: 'polygon',
					points: envelope.map(([x, z]) => [snap(x), snap(z)]),
				},
				form: { kind: 'flat' },
				intendedGaps: [],
				name: `${source.name} floor`,
			};
			candidate = { ...candidate, regions: [...candidate.regions, slab] };
		}

		const lifted = defaults
			.filter((entry) => (intent.overhead?.[entry.regionId] ?? entry.choice) === 'lift')
			.map((entry) => entry.regionId);
		if (lifted.length > 0) {
			const liftedSet = new Set(lifted);
			candidate = {
				...candidate,
				regions: candidate.regions.map((region) =>
					liftedSet.has(region.id) ? { ...region, levelId } : region,
				),
			};
		}

		const cloned = cloneRoomEnclosure(
			candidate,
			enclosure.enclosure.room,
			enclosure.enclosure.wallIds,
			[0, 0],
			capture,
			{ openings: false, objects: false, levelId },
		);
		return gateLevelCandidate(cloned.candidate as LayoutDocument, levelId, cloned.surfaceLineage, {
			floorAbove: {
				levelCreated: reused === undefined,
				roomId: cloned.createdRoomId,
				...(slabRegionId !== undefined ? { slabRegionId } : {}),
				liftedRegionIds: lifted,
				createdWallIds: cloned.createdWallIds,
				createdJunctionIds: cloned.createdJunctionIds,
			},
		});
	});
}
