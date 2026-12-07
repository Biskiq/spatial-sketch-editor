/**
 * Scene participation for one local capture unit: mute analytic inputs and
 * emission, tag only registered optical participants, and include the capture
 * and lifted layers on lights and their shadow cameras.
 */
import { Scene, type Object3D } from 'three';
import { CAPTURE_RENDER_LAYER, LIFTED_RENDER_LAYER } from '../render-layers';

type MutableMaterial = {
	envMapIntensity?: number;
	emissive?: { getHex(): number; setHex(value: number): void };
	emissiveIntensity?: number;
};

type MutedMaterial = {
	readonly material: MutableMaterial;
	readonly envMapIntensity?: number;
	readonly emissive?: number;
	readonly emissiveIntensity?: number;
};

/**
 * Mute every analytic reflection input and every emission lobe in the capture.
 * The furnishing stays visible with its base colour and direct light; what is
 * removed is exactly the signal that would otherwise brighten itself or stand in
 * for the direct source that is already present.
 */
export function muteReflectionInputs(scene: Scene): { mute: () => void; restore: () => void } {
	const saved: MutedMaterial[] = [];
	const seen = new Set<unknown>();
	scene.traverse((object) => {
		const mesh = object as Object3D & { material?: unknown };
		const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
		for (const candidate of materials) {
			if (candidate === undefined || candidate === null || seen.has(candidate)) continue;
			seen.add(candidate);
			const material = candidate as MutableMaterial;
			saved.push({
				material,
				envMapIntensity:
					typeof material.envMapIntensity === 'number' ? material.envMapIntensity : undefined,
				emissive: material.emissive === undefined ? undefined : material.emissive.getHex(),
				emissiveIntensity:
					typeof material.emissiveIntensity === 'number' ? material.emissiveIntensity : undefined,
			});
			if (typeof material.envMapIntensity === 'number') material.envMapIntensity = 0;
			material.emissive?.setHex(0x000000);
			if (typeof material.emissiveIntensity === 'number') material.emissiveIntensity = 0;
		}
	});
	const apply = (envMapIntensity: number, emissive: number, emissiveIntensity: number): void => {
		for (const record of saved) {
			if (record.envMapIntensity !== undefined) record.material.envMapIntensity = envMapIntensity;
			if (record.emissive !== undefined) record.material.emissive?.setHex(emissive);
			if (record.emissiveIntensity !== undefined)
				record.material.emissiveIntensity = emissiveIntensity;
		}
	};
	return {
		mute: () => apply(0, 0x000000, 0),
		restore: () => {
			for (const record of saved) {
				if (record.envMapIntensity !== undefined)
					record.material.envMapIntensity = record.envMapIntensity;
				if (record.emissive !== undefined) record.material.emissive?.setHex(record.emissive);
				if (record.emissiveIntensity !== undefined)
					record.material.emissiveIntensity = record.emissiveIntensity;
			}
		},
	};
}

/** Enable the capture layer on every participant of a registered root. */
export function tagCaptureRoots(roots: readonly Object3D[]): void {
	for (const root of roots) {
		root.traverse((object) => {
			object.layers.enable(CAPTURE_RENDER_LAYER);
		});
	}
}

/**
 * Lights are selected by `light.layers.test(camera.layers)`, so a capture camera
 * that only sees the World would otherwise light nothing: the capture must
 * include the same accepted direct and sky illumination as the presented frame.
 * Enable the capture layer on the lights for the unit and restore every mask.
 *
 * A shadow camera is a second camera: tag it too, and refresh its map once in
 * the capture unit. Stage invalidation may have left `autoUpdate` off after the
 * presented frame; reusing that map without the capture's caster would silently
 * remove the physical shell shadow from every face.
 */
export function tagCaptureLights(scene: Scene): () => void {
	const saved: { object: Object3D; mask: number }[] = [];
	const cameraMasks: { layers: { mask: number }; mask: number }[] = [];
	const shadowPolicies: {
		shadow: { autoUpdate: boolean; needsUpdate: boolean };
		autoUpdate: boolean;
	}[] = [];
	scene.traverse((object) => {
		if ((object as Object3D & { isLight?: boolean }).isLight !== true) return;
		saved.push({ object, mask: object.layers.mask });
		object.layers.enable(CAPTURE_RENDER_LAYER);
		const light = object as Object3D & {
			shadow?: {
				autoUpdate: boolean;
				needsUpdate: boolean;
				camera?: { layers?: { mask: number } };
			};
		};
		if (light.shadow !== undefined) {
			shadowPolicies.push({ shadow: light.shadow, autoUpdate: light.shadow.autoUpdate });
			// One refresh for the capture unit; leave the Stage's policy alone so
			// six faces do not each rebuild the same map.
			light.shadow.needsUpdate = true;
			const camera = light.shadow.camera;
			if (camera?.layers !== undefined) {
				cameraMasks.push({ layers: camera.layers, mask: camera.layers.mask });
				camera.layers.mask |= 1;
				camera.layers.mask |= 1 << CAPTURE_RENDER_LAYER;
				camera.layers.mask |= 1 << LIFTED_RENDER_LAYER;
			}
		}
	});
	return () => {
		for (const record of saved) record.object.layers.mask = record.mask;
		for (const record of cameraMasks) record.layers.mask = record.mask;
		for (const record of shadowPolicies) record.shadow.autoUpdate = record.autoUpdate;
	};
}
