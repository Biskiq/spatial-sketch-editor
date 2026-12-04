import { Euler, Vector3 } from 'three';
import type { PointerRay } from '@portfolio/camera-core/viewport';
import {
	ARTWORK_MIN_METERS,
	ARTWORK_MAX_METERS,
	artworkFrameBorderMeters,
	artworkHeight,
} from '@portfolio/project-model/artwork';
import type { SceneArtworkEntity } from '@portfolio/project-model/scene';

export type ArtworkCorner = readonly [x: -1 | 1, y: -1 | 1];
export const ARTWORK_CORNERS: readonly ArtworkCorner[] = [
	[-1, -1],
	[-1, 1],
	[1, 1],
	[1, -1],
];

function orientation(entity: SceneArtworkEntity): Euler {
	return new Euler(...entity.rotation);
}

export function artworkCornerPoint(entity: SceneArtworkEntity, [x, y]: ArtworkCorner) {
	return new Vector3(
		(x * entity.widthMeters) / 2,
		(y * artworkHeight(entity.widthMeters, entity.source, entity.trim)) / 2,
		0,
	)
		.applyEuler(orientation(entity))
		.add(new Vector3(...entity.position));
}

/** The manipulation grip sits on the generated outer frame edge, not the image. */
export function artworkHandlePoint(entity: SceneArtworkEntity, [x, y]: ArtworkCorner) {
	const border = artworkFrameBorderMeters(entity.frame);
	return new Vector3(
		(x * (entity.widthMeters + 2 * border)) / 2,
		(y * (artworkHeight(entity.widthMeters, entity.source, entity.trim) + 2 * border)) / 2,
		0,
	)
		.applyEuler(orientation(entity))
		.add(new Vector3(...entity.position));
}

export function resizeArtworkAtRay(
	entity: SceneArtworkEntity,
	[x, y]: ArtworkCorner,
	ray: PointerRay,
) {
	const rotation = orientation(entity);
	const normal = new Vector3(0, 0, 1).applyEuler(rotation);
	const direction = new Vector3(...ray.direction);
	const origin = new Vector3(...ray.origin);
	const opposite = artworkCornerPoint(entity, [-x as -1 | 1, -y as -1 | 1]);
	const divisor = normal.dot(direction);
	if (Math.abs(divisor) < 1e-8) return null;
	const distance = normal.dot(opposite.clone().sub(origin)) / divisor;
	if (!(distance > 0)) return null;
	const aspect = artworkHeight(1, entity.source, entity.trim);
	const diagonal = new Vector3(x, y * aspect, 0).applyEuler(rotation);
	// The pointer addresses the outer grip. Pull it back by the generated border
	// so the image corner follows while the opposite image corner stays fixed.
	const border = artworkFrameBorderMeters(entity.frame);
	const imageTarget = origin
		.addScaledVector(direction, distance)
		.sub(new Vector3(x * border, y * border, 0).applyEuler(rotation));
	const width = imageTarget.sub(opposite).dot(diagonal) / diagonal.lengthSq();
	const widthMeters = Math.max(
		ARTWORK_MIN_METERS / Math.min(1, aspect),
		Math.min(width, ARTWORK_MAX_METERS / Math.max(1, aspect)),
	);
	const position = opposite.addScaledVector(diagonal, widthMeters / 2).toArray();
	return { ...entity, widthMeters, position };
}

export function artworkPlanePoint(entity: SceneArtworkEntity, ray: PointerRay): Vector3 | null {
	const origin = new Vector3(...ray.origin);
	const direction = new Vector3(...ray.direction);
	const normal = new Vector3(0, 0, 1).applyEuler(orientation(entity));
	const divisor = normal.dot(direction);
	if (Math.abs(divisor) < 1e-8) return null;
	const distance = normal.dot(new Vector3(...entity.position).sub(origin)) / divisor;
	return distance > 0 ? origin.addScaledVector(direction, distance) : null;
}
