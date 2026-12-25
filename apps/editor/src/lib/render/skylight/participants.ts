import type { InstancedMesh, Mesh, Object3D, Texture } from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { opticalVisibility } from '../render-layers';
import { captureQuietOf } from '../resources/capture-fallback';
import { exactSurfaceOf } from '../resources/exact-surface-material';

export type SourceMaterial = MeshStandardNodeMaterial & {
	readonly isShadowMaterial?: boolean;
	readonly transmission?: number;
};

/**
 * The physical surface material an occurrence draws. Frame optics replaces an
 * admitted pane or mirror with a presentation binding whose material carries the
 * capture tag; the World's physical surface is the authored material the tag
 * names. Every capture and shading table then keys the same material whether or
 * not a binding is currently shown, so camera-driven admission changes never
 * restart physical work.
 */
export function physicalMaterial(material: SourceMaterial): SourceMaterial {
	const quiet = captureQuietOf(material);
	if (quiet === null) return material;
	const authored = quiet.kind === 'hide' ? quiet.authored : quiet.material;
	return (authored as SourceMaterial | undefined) ?? material;
}

export function uncertainCoverage(material: SourceMaterial): boolean {
	// A G3 optical solid's coverage is its V1 dielectric boundary, not raster transmission.
	if (material.visible && material.userData.biskiqOpticalSolid) return false;
	return (
		material.visible &&
		Boolean(
			material.transparent ||
				material.alphaHash ||
				material.alphaToCoverage ||
				material.wireframe ||
				material.transmission ||
				material.displacementMap ||
				material.positionNode ||
				material.fragmentNode ||
				!/^Mesh(?:Basic|Lambert|Standard|Physical)(?:Node)?Material$/.test(material.type),
		)
	);
}

export function participants(roots: readonly Object3D[]) {
	const visited = new Set<Object3D>();
	const meshes: { mesh: Mesh; source: SourceMaterial[]; uncertain: boolean }[] = [];
	for (const root of roots) {
		root.updateWorldMatrix(true, true);
		root.traverse((object) => {
			const mesh = object as Mesh;
			if (!mesh.isMesh || visited.has(mesh) || !opticalVisibility(mesh)) return;
			// A G3 tile overlay is a renderer-owned full-view pass, not World
			// geometry: it must never enter a capture, visibility scene or shading table.
			if (mesh.userData.g3Overlay === true) return;
			// A G1 Area's luminous face is the emitter itself, not a surface: its
			// light is sampled from the source, and its panel never occludes it.
			if (mesh.userData.emitterPanel === true) return;
			visited.add(mesh);
			const source = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(
				(material) => physicalMaterial(material as SourceMaterial),
			);
			if (source.every((material) => !material.visible || material.isShadowMaterial)) return;
			const deformation = mesh as Mesh & { isSkinnedMesh?: boolean; isBatchedMesh?: boolean };
			const uncertain = Boolean(
				source.some(uncertainCoverage) ||
					deformation.isSkinnedMesh ||
					deformation.isBatchedMesh ||
					mesh.morphTargetInfluences?.length,
			);
			meshes.push({ mesh, source, uncertain });
		});
	}
	return meshes;
}

function textureKey(texture: Texture | null | undefined): string {
	if (!texture) return '-';
	return [
		texture.uuid,
		texture.version,
		texture.source.version,
		texture.channel,
		...texture.offset.toArray(),
		...texture.repeat.toArray(),
		texture.rotation,
		...texture.center.toArray(),
		texture.wrapS,
		texture.wrapT,
		texture.flipY,
		texture.minFilter,
		texture.magFilter,
		...(!texture.matrixAutoUpdate ? texture.matrix.elements : []),
	].join(',');
}

/** A broad LF3 notification can include light or colour-only edits. Retain LF5's
 * mask unless a participant's actual geometry or coverage changed. */
export function coverageKey(entries: ReturnType<typeof participants>): string {
	return entries
		.map(({ mesh, source, uncertain }) => {
			const { geometry } = mesh;
			const instanced = mesh as InstancedMesh;
			const materials = source
				.map((material) => {
					if (!material.visible || material.isShadowMaterial) return 'hidden';
					if (uncertainCoverage(material)) return 'uncertain';
					if (!(material.alphaTest > 0) && !material.alphaTestNode)
						return `opaque:${material.side}:${exactSurfaceOf(material)?.key ?? 'mesh'}`;
					return [
						material.alphaTest,
						material.side,
						material.opacity,
						material.vertexColors,
						textureKey(material.map),
						textureKey(material.alphaMap),
						material.colorNode?.uuid,
						material.opacityNode?.uuid,
						material.alphaTestNode?.uuid,
					].join(',');
				})
				.join(';');
			const attributes = Object.entries(geometry.attributes).map(([key, attribute]) =>
				[
					key,
					'version' in attribute ? attribute.version : attribute.data.version,
					attribute.count,
				].join(':'),
			);
			return [
				mesh.uuid,
				geometry.uuid,
				...mesh.matrixWorld.elements,
				geometry.index?.version,
				geometry.drawRange.start,
				geometry.drawRange.count,
				geometry.groups
					.map((group) => [group.start, group.count, group.materialIndex].join(','))
					.join(';'),
				attributes.join(';'),
				materials,
				uncertain,
				instanced.isInstancedMesh
					? [instanced.count, instanced.instanceMatrix.version, instanced.instanceColor?.version]
					: '',
			].join('|');
		})
		.join('\n');
}
