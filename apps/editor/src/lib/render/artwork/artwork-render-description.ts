import {
	artworkFrameAppearance,
	artworkFrameGeometry,
	artworkHeight,
	artworkTrimUv,
	type ArtworkTrim,
} from '@portfolio/project-model/artwork';
import type { SceneArtworkEntity } from '@portfolio/project-model/scene';
import {
	geometryKeyOf,
	type GeometrySpec,
	type SceneArtworkItem,
	type SceneVec3,
} from '../resources/scene-render-item';

/**
 * One Artwork's resolved item: the frame layout evaluated once.
 *
 * Exported because the Stage's placement ghost is the same handler over one
 * item; it is still this one conversion, not a second reading of the frame.
 */
export function describeSceneArtwork(
	entity: SceneArtworkEntity,
	trim: ArtworkTrim | undefined = entity.trim,
): SceneArtworkItem {
	const { assetId, pixelWidth, pixelHeight } = entity.source;
	const width = entity.widthMeters;
	const height = artworkHeight(width, entity.source, trim);
	const layout = artworkFrameGeometry(width, height, entity.frame);
	const appearance = artworkFrameAppearance(layout, entity.frame?.color);
	const frame =
		layout.faceMeters > 0 && appearance.frameColor !== null
			? ({
					geometry: {
						kind: 'artwork-frame',
						outerWidth: layout.outerWidth,
						outerHeight: layout.outerHeight,
						faceMeters: layout.faceMeters,
						depth: layout.depth,
					},
					color: appearance.frameColor,
					z: 0,
				} as const)
			: null;
	const mat =
		layout.mat !== null
			? ({
					geometry: {
						kind: 'artwork-mat',
						width: layout.mat.width,
						height: layout.mat.height,
						innerWidth: layout.mat.innerWidth,
						innerHeight: layout.mat.innerHeight,
					},
					color: appearance.matColor,
					z: layout.mat.z,
				} as const)
			: null;
	const backing =
		layout.backing !== null && appearance.backingColor !== null
			? ({
					geometry: {
						kind: 'artwork-backing',
						width: layout.backing.width,
						height: layout.backing.height,
					},
					color: appearance.backingColor,
					z: layout.backing.z,
				} as const)
			: null;
	const position: SceneVec3 = [entity.position[0], entity.position[1], entity.position[2]];
	const rotation: SceneVec3 = [entity.rotation[0], entity.rotation[1], entity.rotation[2]];
	const body = (part: { geometry: GeometrySpec; color: string; z: number } | null): string =>
		part === null ? '-' : `${geometryKeyOf(part.geometry)}@${part.z}`;
	const imageGeometry =
		trim === undefined
			? undefined
			: ({
					kind: 'artwork-image',
					uv: [
						...artworkTrimUv(entity.source, trim, 0, 0),
						...artworkTrimUv(entity.source, trim, 1, 0),
						...artworkTrimUv(entity.source, trim, 0, 1),
						...artworkTrimUv(entity.source, trim, 1, 1),
					],
				} as const);
	return {
		id: entity.id,
		image: { assetId, pixelWidth, pixelHeight },
		sourceKey: `${assetId}/${pixelWidth}/${pixelHeight}`,
		bodyKey: [
			width,
			height,
			body(frame),
			body(mat),
			body(backing),
			imageGeometry?.uv.join('/'),
		].join('|'),
		appearanceKey: [frame?.color, mat?.color, backing?.color].join('|'),
		imageGeometry,
		placementKey: [...position, ...rotation].join('|'),
		position,
		rotation,
		imageSize: [width, height],
		frame,
		mat,
		backing,
	};
}
