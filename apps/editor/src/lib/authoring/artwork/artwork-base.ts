import { subjectBaseY } from '@portfolio/layout-core/geometry';
import type { StageReadSnapshot } from '../stage/stage-adapter-host';
import { artworkBackWallHit, type ArtworkWallRayPicker } from './artwork-wall-move';
import type { SceneArtworkEntity } from '@portfolio/project-model/scene';

export function artworkBaseY(
	snapshot: StageReadSnapshot,
	wallId?: string,
	levelBase?: number,
): number {
	const { geometry, levels } = snapshot.domain;
	const wall = geometry.walls.find((candidate) => candidate.wallId === wallId);
	const wallBase = wall === undefined ? null : subjectBaseY(geometry, wall);
	if (wallBase !== null) return wallBase;
	return levelBase ?? levels[0]?.elevationMeters ?? 0;
}

export function acceptedArtworkBaseY(
	snapshot: StageReadSnapshot | undefined,
	entity: SceneArtworkEntity,
	pick: ArtworkWallRayPicker,
	levelBase?: number,
): number {
	if (snapshot === undefined) return 0;
	const yawOnly = Math.abs(entity.rotation[0]) < 1e-6 && Math.abs(entity.rotation[2]) < 1e-6;
	const back = yawOnly ? artworkBackWallHit(entity.position, entity.rotation[1], pick) : null;
	return artworkBaseY(
		snapshot,
		back && back.distanceMeters <= 0.01 ? back.wallId : undefined,
		levelBase,
	);
}
