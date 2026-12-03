import { Mesh, type Group } from 'three';
import type { GeometryLease, GeometryStore } from '../resources/geometry-store';
import type { MaterialLease, MaterialStore } from '../resources/material-store';
import type { LambertMaterialDescriptor } from '../resources/material-descriptor';
import type { SceneArtworkItem } from '../resources/scene-render-item';
import type { ArtworkImageLoad } from '../scene-artwork-representation';

/** The drawn meshes of one Artwork and the leases they hold. */
export type ArtworkBody = {
	readonly image: Mesh;
	readonly geometries: GeometryLease[];
	readonly materials: MaterialLease[];
};

/** The ghost's translucency, as the component drew it. */
const GHOST_OPACITY = 0.65;
/** The shadow silhouette threshold of the retained alpha exception. */
const SHADOW_ALPHA_TEST = 0.5;

/** A plain (untextured) body surface: frame, Mat or backing. */
function plain(color: string, ghost: boolean): LambertMaterialDescriptor {
	return {
		kind: 'lambert',
		color,
		transparent: ghost,
		opacity: ghost ? GHOST_OPACITY : 1,
		depthWrite: !ghost,
		...(ghost ? { fog: false as const } : {}),
	};
}

export function buildArtworkBody(
	group: Group,
	item: SceneArtworkItem,
	loaded: ArtworkImageLoad,
	store: MaterialStore,
	geometry: GeometryStore,
	ghost: boolean,
): ArtworkBody {
	const geometries: GeometryLease[] = [];
	const materials: MaterialLease[] = [];
	const maps = { map: loaded.texture };
	const mapKey = `artwork:${loaded.texture.uuid}`;
	const mesh = (
		name: string,
		lease: GeometryLease,
		material: MaterialLease,
		z: number,
		castShadow: boolean,
	): Mesh => {
		geometries.push(lease);
		materials.push(material);
		const drawn = new Mesh(lease.geometry, material.material);
		drawn.name = `${name}:${item.id}`;
		drawn.position.z = z;
		drawn.castShadow = castShadow && !ghost;
		drawn.receiveShadow = !ghost;
		group.add(drawn);
		return drawn;
	};

	const image = mesh(
		'SceneArtworkImage',
		geometry.acquire(item.imageGeometry ?? { kind: 'unit', shape: 'plane' }),
		store.acquire(
			{
				kind: 'lambert',
				map: mapKey,
				transparent: loaded.transparent || ghost,
				depthWrite: !loaded.transparent && !ghost,
				opacity: ghost ? GHOST_OPACITY : 1,
				...(ghost ? { fog: false as const } : {}),
				...(loaded.transparent && !ghost ? { shadowAlpha: SHADOW_ALPHA_TEST } : {}),
			},
			maps,
		),
		0,
		true,
	);
	image.scale.set(item.imageSize[0], item.imageSize[1], 1);
	if (item.frame !== null) {
		mesh(
			'SceneArtworkFrame',
			geometry.acquire(item.frame.geometry),
			store.acquire(plain(item.frame.color, ghost)),
			item.frame.z,
			true,
		);
	}
	if (item.mat !== null) {
		mesh(
			'SceneArtworkMat',
			geometry.acquire(item.mat.geometry),
			store.acquire(plain(item.mat.color, ghost)),
			item.mat.z,
			false,
		);
	}
	if (item.backing !== null) {
		mesh(
			'SceneArtworkBacking',
			geometry.acquire(item.backing.geometry),
			store.acquire(plain(item.backing.color, ghost)),
			item.backing.z,
			false,
		);
	}
	return { image, geometries, materials };
}

export function updateArtworkAppearance(
	body: ArtworkBody,
	group: Group,
	item: SceneArtworkItem,
	store: MaterialStore,
	ghost: boolean,
): void {
	const parts = [item.frame, item.mat, item.backing];
	let meshIndex = 1; // The image material remains bound to its existing source.
	for (const part of parts) {
		if (part === null) continue;
		const mesh = group.children[meshIndex] as Mesh;
		const next = store.acquire(plain(part.color, ghost));
		const previous = body.materials[meshIndex];
		mesh.material = next.material;
		body.materials[meshIndex++] = next;
		previous.release();
	}
}

export function releaseArtworkBody(body: ArtworkBody): void {
	// Materials go back before the image lease that owns their texture.
	for (const lease of body.materials) lease.release();
	for (const lease of body.geometries) lease.release();
}
