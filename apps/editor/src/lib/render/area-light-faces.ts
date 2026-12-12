/**
 * G1 · the retained luminous faces of authored Area lights.
 *
 * The light store realizes an Area's `RectAreaLight`; its visible face is a world
 * surface, so it is drawn here with a MaterialStore lease, beside the light
 * representation rather than inside it. Each face is parented to its realized
 * light, so the two share one placement and one source id (`userData.sourceId`).
 * The face is one-sided (it looks down the light's local −Z), unit-sized and
 * scaled to the authored width × height.
 *
 * It is decorative: its colour is the approved linked-Glow display mapping of the
 * panel's peak candela (`AreaLightDescriptor.panel`), it emits nothing, casts and
 * receives no shadow, is not pickable, and is outside optics
 * (`userData.emitterPanel`, read by the skylight participants), so a sampled
 * emitter point never shadows itself.
 *
 * Retained like every family: an unchanged face touches nothing, a resize scales
 * it, a colour change swaps its material lease, and a replaced light (another
 * kind, or released) takes the face with it.
 */
import { Color, LinearSRGBColorSpace, Mesh, PlaneGeometry, type Object3D } from 'three';
import type { AreaLightDescriptor } from './resources/light-descriptor';
import type { BasicMaterialDescriptor } from './resources/material-descriptor';
import type { MaterialLease, MaterialStore } from './resources/material-store';
import type { SceneLightDescription } from './scene-light-description';

/** The one name of an Area's luminous face. */
export const AREA_LIGHT_FACE_NAME = 'AreaLightFace';

/** The face's material: an unlit colour equal to the panel's linear display emission. */
export function areaFaceMaterial(descriptor: AreaLightDescriptor): BasicMaterialDescriptor {
	const [r, g, b] = descriptor.panel;
	return { kind: 'basic', color: new Color().setRGB(r, g, b, LinearSRGBColorSpace).getHex() };
}

export type AreaLightFaces = {
	/**
	 * Patch faces to the description. `lightOf` is the light representation's
	 * lookup of the realized light for an entity id.
	 */
	update(description: SceneLightDescription, lightOf: (id: string) => Object3D | null): void;
	/** The face drawn for this entity, or null. Observation only. */
	faceOf(id: string): Mesh | null;
	/** Release every face. Idempotent. */
	dispose(): void;
};

type Face = {
	readonly mesh: Mesh;
	readonly geometry: PlaneGeometry;
	readonly host: Object3D;
	lease: MaterialLease;
};

export function createAreaLightFaces(options: {
	readonly materials: MaterialStore;
}): AreaLightFaces {
	const { materials } = options;
	const faces = new Map<string, Face>();
	let disposed = false;

	function release(face: Face): void {
		face.mesh.removeFromParent();
		face.geometry.dispose();
		face.lease.release();
	}

	function build(id: string, host: Object3D, descriptor: AreaLightDescriptor): Face {
		const lease = materials.acquire(areaFaceMaterial(descriptor));
		const geometry = new PlaneGeometry(1, 1);
		const mesh = new Mesh(geometry, lease.material);
		mesh.name = AREA_LIGHT_FACE_NAME;
		// A plane faces +Z; the luminous face looks down −Z with the light.
		mesh.rotation.set(0, Math.PI, 0);
		mesh.castShadow = false;
		mesh.receiveShadow = false;
		mesh.userData.emitterPanel = true;
		mesh.userData.sourceId = id;
		mesh.raycast = () => {};
		host.add(mesh);
		return { mesh, geometry, host, lease };
	}

	return {
		update(description, lightOf) {
			if (disposed) throw new Error('area light faces are disposed');
			const seen = new Set<string>();
			for (const item of description.items) {
				if (item.light.kind !== 'area') continue;
				const host = lightOf(item.id);
				if (host === null) continue;
				seen.add(item.id);
				let face = faces.get(item.id);
				if (face !== undefined && face.host !== host) {
					release(face);
					face = undefined;
				}
				if (face === undefined) {
					face = build(item.id, host, item.light);
					faces.set(item.id, face);
				} else {
					const next = materials.acquire(areaFaceMaterial(item.light));
					if (next.key === face.lease.key) next.release();
					else {
						face.mesh.material = next.material;
						face.lease.release();
						face.lease = next;
					}
				}
				face.mesh.scale.set(item.light.width, item.light.height, 1);
			}
			for (const [id, face] of faces) {
				if (seen.has(id)) continue;
				release(face);
				faces.delete(id);
			}
		},
		faceOf(id) {
			return faces.get(id)?.mesh ?? null;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			for (const face of faces.values()) release(face);
			faces.clear();
		},
	};
}
