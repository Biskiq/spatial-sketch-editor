import type { PointerRay } from '@portfolio/camera-core/viewport';
import { pointInPolygon, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { routeCrossesWall } from '@portfolio/layout-core/world';
import type { Vec3 } from '@portfolio/project-model/scene';
import type { SceneRenderedHit } from '../scene/scene-pick-source';

export type ArtworkPose = { position: Vec3; rotation: Vec3; baseY?: number };

/**
 * A wall-hung image needs a *side* face. The wall mesh tags a free end's
 * terminal cap with the same `side` pick owner as the wall body, so the pick
 * normal alone cannot tell them apart; the compiled Wall's local centreline
 * tangent can. A side face's normal is perpendicular to that tangent, a cap's
 * is parallel to it. T1's compiled samples are the only wall geometry read
 * here; A1 adds no second wall representation.
 */
export function isArtworkWallFace(
	hit: SceneRenderedHit,
	geometry: CompiledLayoutGeometry | undefined,
): boolean {
	const normal = hit.wallNormal;
	if (!normal || Math.abs(normal[1]) >= 1e-4) return false;
	const nearest = nearestWallSample(hit, geometry);
	// Without compiled Wall geometry there is no cap attribution to read; the
	// pick's own `side` tag is the only fact, so keep the historical snap.
	if (!nearest) return true;
	return Math.abs(normal[0] * nearest.tangent[0] + normal[2] * nearest.tangent[1]) < 0.9;
}

function nearestWallSample(hit: SceneRenderedHit, geometry: CompiledLayoutGeometry | undefined) {
	const wall = geometry?.walls.find((entry) => entry.wallId === hit.wallId);
	if (!wall || wall.samples.length === 0) return undefined;
	const [x, , z] = hit.worldPoint;
	let nearest = wall.samples[0]!;
	let best = Infinity;
	for (const sample of wall.samples) {
		const dx = sample.point[0] - x;
		const dz = sample.point[1] - z;
		const squared = dx * dx + dz * dz;
		if (squared >= best) continue;
		best = squared;
		nearest = sample;
	}
	return nearest;
}

/**
 * The hung yaw reads the compiled Wall's local normal, with the pick choosing
 * only which side. The drawn triangle's normal is a render derivative: a sliver
 * left by cutaway or opening triangulation tilts it (the Grand Hall's
 * axis-aligned back Wall hung Atrium Study 0.38° askew).
 */
function hungYaw(
	hit: SceneRenderedHit,
	normal: readonly number[],
	geometry?: CompiledLayoutGeometry,
) {
	const sample = nearestWallSample(hit, geometry);
	if (!sample) return Math.atan2(normal[0]!, normal[2]!);
	const side = Math.sign(normal[0]! * sample.normal[0] + normal[2]! * sample.normal[1]) || 1;
	return Math.atan2(side * sample.normal[0], side * sample.normal[1]);
}

/**
 * Whether a free (unhosted) Artwork pose stands inside the compiled
 * architecture: over some Space's floor and not on the far side of a Wall
 * solid from the Camera. Wall volume a cutaway or Height Sheet is not drawing
 * still counts. A project with no compiled Spaces keeps the historical free
 * pose everywhere.
 */
export function artworkFreePoseAdmitted(
	origin: readonly number[],
	position: Vec3,
	geometry: CompiledLayoutGeometry | undefined,
): boolean {
	if (geometry === undefined || geometry.rooms.length === 0) return true;
	const plan = [position[0], position[2]] as const;
	if (!geometry.rooms.some((room) => pointInPolygon(plan, room.floorPolygon))) return false;
	return !routeCrossesWall({ samples: [[origin[0]!, origin[1]!, origin[2]!], position], geometry })
		.crosses;
}

/**
 * The placement pose for one pointer ray: a qualified Wall face hangs the
 * Artwork on it; a miss uses the free pose at eye line above `datum` (the
 * working Level), facing the Camera.
 *
 * The free pose is what the ghost shows, so an inadmissible one has no
 * placement rather than a pose the creator cannot read: from an elevated
 * Camera, a pointer just above a cut enclosure Wall otherwise meets the
 * eye-line plane metres outside the building.
 */
export function artworkPlacement(
	ray: PointerRay,
	hit: SceneRenderedHit | null,
	datum: number,
	cameraEye: readonly number[],
	cameraForward: readonly number[],
	geometry?: CompiledLayoutGeometry,
): ArtworkPose | null {
	const normal = hit?.wallNormal;
	if (hit && normal && isArtworkWallFace(hit, geometry)) {
		const yaw = hungYaw(hit, normal, geometry);
		const [x, y, z] = hit.worldPoint;
		return {
			position: [x + 0.002 * Math.sin(yaw), y, z + 0.002 * Math.cos(yaw)],
			rotation: [0, yaw, 0],
		};
	}
	const height = datum + 1.5;
	const elevation = (height - ray.origin[1]) / ray.direction[1];
	let distance = elevation;
	if (!Number.isFinite(elevation) || elevation <= 0) {
		const dot = ray.direction.reduce(
			(sum, component, index) => sum + component * cameraForward[index]!,
			0,
		);
		const projectedOrigin = ray.origin.reduce(
			(sum, component, index) => sum + (component - cameraEye[index]!) * cameraForward[index]!,
			0,
		);
		distance = (3 - projectedOrigin) / dot;
	}
	if (!Number.isFinite(distance) || distance <= 0) return null;
	const position: Vec3 = [
		ray.origin[0] + distance * ray.direction[0],
		ray.origin[1] + distance * ray.direction[1],
		ray.origin[2] + distance * ray.direction[2],
	];
	if (!artworkFreePoseAdmitted(ray.origin, position, geometry)) return null;
	const dx = cameraEye[0]! - position[0];
	const dz = cameraEye[2]! - position[2];
	const yaw =
		Math.hypot(dx, dz) < 1e-8
			? Math.atan2(-cameraForward[0]!, -cameraForward[2]!)
			: Math.atan2(dx, dz);
	return { position, rotation: [0, yaw, 0] };
}
