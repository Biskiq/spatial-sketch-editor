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
 * - **Artwork:** the compiled Wall whose side face the image's back lies on, by
 *   the hanging plane tolerance, facing out of that face, within its height.
 *
 * Kept in this neutral authoring module, as `model-contact` is, so the Layout
 * adapter needs no Scene-adapter dependency.
 */
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { ArchitecturalMovementHost } from '@portfolio/project-model/scene-planning';
import type { SceneEntity } from '@portfolio/project-model/scene';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { curatedFixtureContactMinY } from '$lib/authoring/scene/fixture-definitions';
import { curatedFixtureVerification } from '$lib/content/fixture-verifications';
import { getAssetById } from '$lib/content/assets';
import { ARTWORK_HANG_PLANE_TOLERANCE_METERS } from '$lib/authoring/artwork/artwork-hanging';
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

/**
 * The Wall an image hangs on: its back within the hanging tolerance of one side
 * face, facing out of it, and its centre within the Wall's run and height.
 */
export function artworkHostWallId(
	geometry: Pick<CompiledLayoutGeometry, 'walls'>,
	entity: SceneEntity,
): string | null {
	if (entity.kind !== 'artwork') return null;
	const [x, y, z] = entity.position;
	if (Math.abs(entity.rotation[0]) > 1e-6 || Math.abs(entity.rotation[2]) > 1e-6) return null;
	const yaw = entity.rotation[1];
	const facing: readonly [number, number] = [Math.sin(yaw), Math.cos(yaw)];
	let best: { readonly wallId: string; readonly gap: number } | null = null;
	for (const wall of geometry.walls) {
		if (y < wall.bounds3.min[1] - 1e-6 || y > wall.bounds3.max[1] + 1e-6) continue;
		for (let index = 0; index + 1 < wall.samples.length; index += 1) {
			const a = wall.samples[index]!.point;
			const b = wall.samples[index + 1]!.point;
			const dx = b[0] - a[0];
			const dz = b[1] - a[1];
			const length = Math.hypot(dx, dz);
			if (length === 0) continue;
			const t = ((x - a[0]) * dx + (z - a[1]) * dz) / (length * length);
			if (t < 0 || t > 1) continue;
			// Left normal of the run; a side face is either sign of it.
			const nx = -dz / length;
			const nz = dx / length;
			const offset = (x - a[0]) * nx + (z - a[1]) * nz;
			const side = Math.sign(offset) || 1;
			const gap = Math.abs(Math.abs(offset) - wall.thickness / 2);
			if (gap > ARTWORK_HANG_PLANE_TOLERANCE_METERS) continue;
			// The image looks out of the face it hangs on.
			if (facing[0] * nx * side + facing[1] * nz * side < FACING_DOT) continue;
			if (best === null || gap < best.gap) best = { wallId: wall.wallId, gap };
		}
	}
	return best?.wallId ?? null;
}

/** The one carry host for an accepted envelope and its compiled geometry. */
export function architecturalMovementHost(
	envelope: ProjectEnvelope,
	geometry: Pick<CompiledLayoutGeometry, 'walls'>,
): ArchitecturalMovementHost {
	return {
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
