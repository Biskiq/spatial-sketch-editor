/**
 * `scene-codec/canonical.ts` — clone helpers + deterministic serializer.
 *
 * Hosts the three entity-tree clones (`cloneWaypoint`, `cloneViewKeyframe`,
 * `cloneEntity`) used to copy user state while leaving the canonical
 * document untouched, plus `canonicalDocument` which is the JSON
 * round-trip assembly used by `validateSceneDocument` to surface the
 * stable serialization alongside the parsed shape.
 *
 * Tagged `@internal` — never imported outside `scene-codec/`.
 */
import { cloneFormSource, cloneSceneEntity } from '../scene';
import { cloneLightFlux, cloneLightProfile } from '../scene/light-sources';
import type {
	CameraFramingEnvelope,
	SceneCameraViewKeyframe,
	SceneEntity,
	SceneFormEntity,
	ScenePrimitiveEntity,
	SceneWaypoint,
} from '../scene';
import type { SceneDocument } from '../scene';

export function cloneWaypoint(value: SceneWaypoint): SceneWaypoint {
	return {
		position: [...value.position],
	};
}

export function cloneViewKeyframe(value: SceneCameraViewKeyframe): SceneCameraViewKeyframe {
	return {
		id: value.id,
		progress: value.progress,
		cameraTarget: [...value.cameraTarget],
		fov: value.fov,
		...(value.holdSeconds === undefined ? {} : { holdSeconds: value.holdSeconds }),
		...(value.easing === undefined ? {} : { easing: value.easing }),
	};
}

function cloneFramingEnvelope(value: CameraFramingEnvelope): CameraFramingEnvelope {
	return {
		enterStart: value.enterStart,
		enterEnd: value.enterEnd,
		exitStart: value.exitStart,
		exitEnd: value.exitEnd,
	};
}

export function cloneEntity(entity: SceneEntity): SceneEntity {
	if (entity.kind === 'artwork' || entity.kind === 'assembly') return cloneSceneEntity(entity);
	if (entity.kind === 'model') {
		return {
			kind: 'model',
			id: entity.id,
			name: entity.name,
			assetId: entity.assetId,
			fallback: entity.fallback,
			position: [...entity.position],
			rotation: [...entity.rotation],
			...(entity.scale === undefined ? {} : { scale: entity.scale }),
			...(entity.materialInstanceId === undefined
				? {}
				: { materialInstanceId: entity.materialInstanceId }),
			...(entity.materialFrame === undefined
				? {}
				: { materialFrame: structuredClone(entity.materialFrame) }),
			// The project-Scene link is part of the canonical entity bytes, so an
			// accepted Scene and its canonical spelling cannot disagree about it.
			...(entity.fixtureGlow === undefined
				? {}
				: { fixtureGlow: { emitterId: entity.fixtureGlow.emitterId } }),
		};
	}
	if (entity.kind === 'primitive') {
		return {
			kind: 'primitive',
			id: entity.id,
			name: entity.name,
			primitive: entity.primitive,
			dimensions: { ...entity.dimensions },
			materialId: entity.materialId,
			castShadow: entity.castShadow,
			receiveShadow: entity.receiveShadow,
			position: [...entity.position],
			rotation: [...entity.rotation],
			...(entity.scale === undefined ? {} : { scale: entity.scale }),
			...(entity.materialInstanceId === undefined
				? {}
				: { materialInstanceId: entity.materialInstanceId }),
			...(entity.materialFrame === undefined
				? {}
				: { materialFrame: structuredClone(entity.materialFrame) }),
		} as ScenePrimitiveEntity;
	}
	if (entity.kind === 'form') {
		return {
			kind: 'form',
			id: entity.id,
			name: entity.name,
			position: [...entity.position],
			rotation: [...entity.rotation],
			form: cloneFormSource(entity.form),
			materialId: entity.materialId,
			castShadow: entity.castShadow,
			receiveShadow: entity.receiveShadow,
			...(entity.materialInstanceId === undefined
				? {}
				: { materialInstanceId: entity.materialInstanceId }),
			...(entity.materialFrame === undefined
				? {}
				: { materialFrame: structuredClone(entity.materialFrame) }),
		} as SceneFormEntity;
	}
	if (entity.light === 'area') {
		return {
			kind: 'light',
			id: entity.id,
			name: entity.name,
			light: 'area',
			color: entity.color,
			width: entity.width,
			height: entity.height,
			flux: cloneLightFlux(entity.flux),
			castShadow: entity.castShadow,
			position: [...entity.position],
			rotation: [...entity.rotation],
		};
	}
	if (entity.light === 'spot') {
		return {
			kind: 'light',
			id: entity.id,
			name: entity.name,
			light: 'spot',
			color: entity.color,
			intensity: entity.intensity,
			angle: entity.angle,
			castShadow: entity.castShadow,
			position: [...entity.position],
			rotation: [...entity.rotation],
			...(entity.scale === undefined ? {} : { scale: entity.scale }),
			...(entity.range === undefined ? {} : { range: entity.range }),
			...(entity.penumbra === undefined ? {} : { penumbra: entity.penumbra }),
		};
	}
	return {
		kind: 'light',
		id: entity.id,
		name: entity.name,
		light: 'point',
		color: entity.color,
		intensity: entity.intensity,
		castShadow: entity.castShadow,
		position: [...entity.position],
		rotation: [...entity.rotation],
		...(entity.scale === undefined ? {} : { scale: entity.scale }),
		...(entity.range === undefined ? {} : { range: entity.range }),
		...(entity.profile === undefined ? {} : { profile: cloneLightProfile(entity.profile) }),
	};
}

/**
 * Clone one normalized Finish. `readFinish` already dropped unknown keys and
 * pruned empty override containers, so this is a structural copy of the
 * portable grammar: the canonical serializer sorts keys for identity.
 */
function cloneFinish(
	finish: SceneDocument['materials'][number],
): SceneDocument['materials'][number] {
	return {
		id: finish.id,
		name: finish.name,
		base:
			'catalogue' in finish.base
				? { catalogue: finish.base.catalogue }
				: { material: finish.base.material },
		...(finish.overrides === undefined
			? {}
			: {
					overrides: JSON.parse(JSON.stringify(finish.overrides)) as NonNullable<
						typeof finish.overrides
					>,
				}),
	};
}

export function canonicalDocument(document: SceneDocument): SceneDocument {
	return {
		// The current-format discriminator is part of the canonical bytes: a
		// serialized document always says which format it is.
		formatVersion: document.formatVersion,
		textures: document.textures.map((texture) => ({
			id: texture.id,
			name: texture.name,
			uri: texture.uri,
		})),
		materials: document.materials.map(cloneFinish),
		entities: document.entities.map(cloneEntity),
		...(document.clusters === undefined
			? {}
			: {
					clusters: document.clusters.map((cluster) => ({
						id: cluster.id,
						name: cluster.name,
						memberIds: [...cluster.memberIds],
					})),
				}),
		navigationNodes: document.navigationNodes.map((node) => ({
			id: node.id,
			label: node.label,
			position: [...node.position],
			cameraTarget: [...node.cameraTarget],
			fov: node.fov,
			connectedNodeIds: [...node.connectedNodeIds],
		})),
		connections: document.connections.map((connection) => ({
			id: connection.id,
			fromNodeId: connection.fromNodeId,
			toNodeId: connection.toNodeId,
			clearance: connection.clearance,
			positionPath: {
				kind: connection.positionPath.kind,
				anchors: connection.positionPath.anchors.map((anchor) => ({
					id: anchor.id,
					...cloneWaypoint(anchor),
				})),
			},
			...(connection.viewTracks === undefined
				? {}
				: {
						viewTracks: {
							forward: connection.viewTracks.forward.map(cloneViewKeyframe),
							reverse: connection.viewTracks.reverse.map(cloneViewKeyframe),
							...(connection.viewTracks.framingEnvelope?.forward === undefined &&
							connection.viewTracks.framingEnvelope?.reverse === undefined
								? {}
								: {
										framingEnvelope: {
											...(connection.viewTracks.framingEnvelope.forward === undefined
												? {}
												: {
														forward: cloneFramingEnvelope(
															connection.viewTracks.framingEnvelope.forward,
														),
													}),
											...(connection.viewTracks.framingEnvelope.reverse === undefined
												? {}
												: {
														reverse: cloneFramingEnvelope(
															connection.viewTracks.framingEnvelope.reverse,
														),
													}),
										},
									}),
						},
					}),
			...(connection.targetWaypoints === undefined
				? {}
				: { targetWaypoints: connection.targetWaypoints.map(cloneWaypoint) }),
			...(connection.timing === undefined
				? {}
				: {
						timing: {
							...(connection.timing.forward === undefined
								? {}
								: { forward: { ...connection.timing.forward } }),
							...(connection.timing.reverse === undefined
								? {}
								: { reverse: { ...connection.timing.reverse } }),
						},
					}),
		})),
	};
}
