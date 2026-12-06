import type { Vec3 } from '@portfolio/project-model/scene';
import type { SceneCandidate, ScenePlacementSession } from './placement';

/**
 * The pose a refused pointer press shows: the armed saved assembly, form copy
 * or approved model at the pointer datum, otherwise the armed primitive above
 * the datum. Only the presentation uses this candidate; a refusal writes
 * nothing.
 */
export function placementRefusalCandidate(
	session: ScenePlacementSession,
	world: Vec3,
): SceneCandidate | null {
	const worldXZ: readonly [number, number] = [world[0], world[2]];
	const assembly = session.armedAssemblyCopy();
	if (assembly !== null) {
		return {
			kind: 'place',
			entityId: null,
			primitive: null,
			components: assembly.item.components,
			position: [world[0], world[1] - assembly.contactMinY, world[2]],
			rotation: [0, 0, 0],
			worldXZ,
			yaw: 0,
			scale: 1,
			snappedStep: null,
		};
	}
	const copy = session.armedFormCopy();
	if (copy !== null) {
		return {
			kind: 'place',
			entityId: null,
			primitive: null,
			position: [world[0], world[1] - copy.contactMinY, world[2]],
			rotation: [0, 0, 0],
			worldXZ,
			yaw: 0,
			scale: 1,
			snappedStep: null,
			form: copy.item.form,
		};
	}
	const model = session.armedModel();
	if (model !== null && model.definition.creationDefaults.kind === 'model') {
		const xs = model.definition.footprintMeters.map(([x]) => x);
		const zs = model.definition.footprintMeters.map(([, z]) => z);
		return {
			kind: 'place',
			entityId: null,
			primitive: null,
			position: [world[0], world[1] - model.definition.contactMinY, world[2]],
			rotation: [0, 0, 0],
			worldXZ,
			yaw: 0,
			scale: 1,
			snappedStep: null,
			modelContactMinY: model.definition.contactMinY,
			footprint: {
				width: Math.max(...xs) - Math.min(...xs),
				depth: Math.max(...zs) - Math.min(...zs),
			},
			modelAssetId: model.definition.creationDefaults.assetId,
		};
	}
	return {
		kind: 'place',
		entityId: null,
		primitive: session.placePrimitive(),
		position: [world[0], world[1] + 0.5, world[2]],
		rotation: [0, 0, 0],
		worldXZ,
		yaw: 0,
		scale: 1,
		snappedStep: null,
	};
}
