import {
	objectDefinitionBounds,
	objectDefinitionOf,
} from '@portfolio/project-model/scene-planning';
/**
 * The host facts qualified carry reads (§6.10), from the accepted envelope.
 *
 * `planArchitecturalMovement` is pure and cannot read resources, the fixture
 * admissions or the Wall an image hangs on. This module answers those three
 * questions from the same authorities placement already uses, so the Level
 * Card's preview and the planner's commit read one host and cannot disagree:
 *
 * - **Model contact:** `sceneModelContactMinY` (creator resource, curated
 *   fixture or verified catalogue record). Its local bounds are the approved
 *   footprint; no height is recorded for a model, so the bounds are flat at the
 *   contact plane and the model offers no top face (a named limit).
 * - **Ceiling fixture:** an admitted ceiling-mounted fixture, its mount datum as
 *   the top plane and its measured outline as the canopy.
 * - **Artwork:** the compiled Wall the image is hung on by the editor's own
 *   hung contact: back within `artworkIsHung`'s reach of a side face, facing
 *   out of it, with its whole frame over that Wall's solid spans.
 *
 * Kept in this neutral authoring module, as `model-contact` is, so the Layout
 * adapter needs no Scene-adapter dependency.
 */
import { subjectBaseReader, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { ArchitecturalMovementHost } from '@portfolio/project-model/scene-planning';
import type { SceneEntity } from '@portfolio/project-model/scene';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { curatedFixtureContactMinY } from '$lib/authoring/scene/fixture-definitions';
import { curatedFixtureVerification } from '$lib/content/fixture-verifications';
import { getAssetById } from '$lib/content/assets';
import { artworkFrameSamples, artworkOuterSize } from '$lib/authoring/artwork/artwork-wall-move';
import { sceneModelContactMinY } from './model-contact';

/** How square an image must face a Wall side to hang on it. */
const FACING_DOT = 0.995;

function modelFootprint(
	envelope: ProjectEnvelope,
	entity: Extract<SceneEntity, { kind: 'model' }>,
): { readonly width: number; readonly depth: number } | null {
	for (const resource of envelope.units.resources.data.resources) {
		if (resource.kind === 'model' && resource.id === entity.assetId && resource.model) {
			return resource.model.placement.footprint;
		}
	}
	const footprint = getAssetById(entity.assetId)?.footprint;
	return footprint === undefined ? null : { width: footprint.width, depth: footprint.depth };
}

/** How far the image's back may stand off the face and still hang: `artworkIsHung`'s reach plus the placement inset. */
const HUNG_REACH_METERS = 0.01 + 0.002;

type FacePoint = { readonly wallId: string; readonly distance: number; readonly gap: number };

/** Where `point` meets one compiled Wall's side face: its station and its gap off the face. */
function faceStations(
	wall: CompiledLayoutGeometry['walls'][number],
	point: readonly number[],
	facing: readonly [number, number],
): FacePoint[] {
	const hits: FacePoint[] = [];
	for (let index = 0; index + 1 < wall.samples.length; index += 1) {
		const a = wall.samples[index]!;
		const b = wall.samples[index + 1]!;
		const dx = b.point[0] - a.point[0];
		const dz = b.point[1] - a.point[1];
		const length = Math.hypot(dx, dz);
		if (length === 0) continue;
		const t = ((point[0]! - a.point[0]) * dx + (point[2]! - a.point[1]) * dz) / (length * length);
		if (t < 0 || t > 1) continue;
		const nx = -dz / length;
		const nz = dx / length;
		const offset = (point[0]! - a.point[0]) * nx + (point[2]! - a.point[1]) * nz;
		const side = Math.sign(offset) || 1;
		// The image looks out of the face it hangs on.
		if (facing[0] * nx * side + facing[1] * nz * side < FACING_DOT) continue;
		hits.push({
			wallId: wall.wallId,
			distance: a.distance + t * (b.distance - a.distance),
			gap: Math.abs(offset) - wall.thickness / 2,
		});
	}
	return hits;
}

/**
 * The Wall an image hangs on, by the editor's own hung contact (§6.10): its
 * back within `artworkIsHung`'s reach of one side face, facing out of it, and
 * its whole outer frame (`artworkFitsWall`'s nine samples) over that Wall's
 * solid material — so a frame over an Opening, past a Wall end or merely near
 * a centreline offset hangs on nothing and is never carried as Wall-hung.
 */
export function artworkHostWallId(
	geometry: Pick<CompiledLayoutGeometry, 'walls' | 'floors'>,
	entity: SceneEntity,
): string | null {
	if (entity.kind !== 'artwork') return null;
	if (Math.abs(entity.rotation[0]) > 1e-6 || Math.abs(entity.rotation[2]) > 1e-6) return null;
	const yaw = entity.rotation[1];
	const facing: readonly [number, number] = [Math.sin(yaw), Math.cos(yaw)];
	const frame = artworkFrameSamples(entity.position, yaw, artworkOuterSize(entity));
	const baseOf = subjectBaseReader(geometry);
	let best: FacePoint | null = null;
	for (const wall of geometry.walls) {
		const base = baseOf(wall);
		const solid = (point: readonly number[], distance: number) =>
			wall.solidSpans.some(
				(span) =>
					distance >= span.startDistance - 1e-6 &&
					distance <= span.endDistance + 1e-6 &&
					point[1]! >= base + span.bottomY - 1e-6 &&
					point[1]! <= base + span.topY + 1e-6,
			);
		for (const centre of faceStations(wall, entity.position, facing)) {
			if (centre.gap < -1e-3 || centre.gap > HUNG_REACH_METERS) continue;
			if (!solid(entity.position, centre.distance)) continue;
			const fits = frame.every((point) =>
				faceStations(wall, point, facing).some(
					(hit) =>
						Math.abs(hit.gap - centre.gap) <= HUNG_REACH_METERS && solid(point, hit.distance),
				),
			);
			if (fits && (best === null || centre.gap < best.gap)) best = centre;
		}
	}
	return best?.wallId ?? null;
}

/** The one carry host for an accepted envelope and its compiled geometry. */
export function architecturalMovementHost(
	envelope: ProjectEnvelope,
	geometry: Pick<CompiledLayoutGeometry, 'walls' | 'floors'>,
): ArchitecturalMovementHost {
	return {
		assemblyBounds(entity) {
			const definition = objectDefinitionOf(envelope, entity)?.objectDefinition;
			return definition === undefined ? null : objectDefinitionBounds(definition);
		},
		modelResource(entity) {
			if (entity.kind !== 'model') return null;
			const contactMinY = sceneModelContactMinY(envelope, entity);
			const footprint = modelFootprint(envelope, entity);
			if (contactMinY === null || footprint === null) return null;
			const halfX = footprint.width / 2;
			const halfZ = footprint.depth / 2;
			return {
				contactMinY,
				// No height is recorded for a model: flat at its contact plane.
				bounds: { min: [-halfX, contactMinY, -halfZ], max: [halfX, contactMinY, halfZ] },
			};
		},
		ceilingFixture(entity) {
			if (entity.kind !== 'model') return null;
			const record = curatedFixtureVerification(entity.assetId);
			if (record === undefined || record.mount !== 'ceiling') return null;
			if (curatedFixtureContactMinY(entity.assetId) === null) return null;
			return {
				top: record.mountDatum[1],
				canopy: record.footprint.outline.map(([px, pz]) => [px, pz] as [number, number]),
			};
		},
		artworkHostWallId: (entity) => artworkHostWallId(geometry, entity),
	};
}
