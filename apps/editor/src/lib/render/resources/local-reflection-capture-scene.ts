/**
 * Scene participation for one synchronous capture unit.
 *
 * A capture face saves and restores everything it changes in the same turn:
 * analytic and local reflection inputs, emission, capture-root layers, light
 * layers and shadow-camera policy. No scene state is held across an idle yield,
 * so a presented frame between faces sees the accepted world unchanged.
 */
import type { Scene, Object3D, Material, Mesh } from 'three';
import { CAPTURE_RENDER_LAYER, LIFTED_RENDER_LAYER } from '../render-layers';
import { captureQuietOf } from './capture-fallback';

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

type ShadowPolicy = {
	readonly shadow: { autoUpdate: boolean; needsUpdate: boolean };
	readonly autoUpdate: boolean;
	readonly needsUpdate: boolean;
};

type CameraLayers = { readonly layers: { mask: number }; readonly mask: number };

/**
 * Save the scene state a face mutates, then apply that face's participation.
 * The returned restore is synchronous and must run before the next yield.
 */
export function beginCaptureScene(scene: Scene, roots: readonly Object3D[]): () => void {
	const materials: MutedMaterial[] = [];
	const seen = new Set<unknown>();
	// A stage binding samples the primary frame at its own screen coordinates.
	// A capture camera has different coordinates, so a bound pane is hidden (the
	// capture sees the world it transmits) and the mirror draws its authored metal
	// for the whole synchronous unit.
	const swapped: { mesh: Mesh; previous: Material }[] = [];
	const hidden: Mesh[] = [];
	scene.traverse((object) => {
		const mesh = object as Object3D & { material?: unknown };
		if (!Array.isArray(mesh.material)) {
			const quiet = captureQuietOf(mesh.material);
			const current = mesh.material as Material | null | undefined;
			if (quiet?.kind === 'hide') {
				hidden.push(mesh as unknown as Mesh);
				(mesh as unknown as Mesh).visible = false;
			} else if (
				quiet?.kind === 'material' &&
				current !== null &&
				current !== undefined &&
				quiet.material !== current
			) {
				swapped.push({ mesh: mesh as unknown as Mesh, previous: current });
				swapped[swapped.length - 1]!.mesh.material = quiet.material;
			}
		}
		const candidates = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
		for (const candidate of candidates) {
			if (candidate === undefined || candidate === null || seen.has(candidate)) continue;
			seen.add(candidate);
			const material = candidate as MutableMaterial;
			materials.push({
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

	const layers = new Map<Object3D, number>();
	const shadowPolicies: ShadowPolicy[] = [];
	const cameraLayers: CameraLayers[] = [];
	function participate(object: Object3D): void {
		if (!layers.has(object)) {
			layers.set(object, object.layers.mask);
			object.layers.enable(CAPTURE_RENDER_LAYER);
		}
	}

	scene.traverse((object) => {
		const light = object as Object3D & {
			isLight?: boolean;
			shadow?: {
				autoUpdate: boolean;
				needsUpdate: boolean;
				camera?: { layers?: { mask: number } };
			};
		};
		if (light.isLight !== true) return;
		participate(object);
		if (light.shadow === undefined) return;
		shadowPolicies.push({
			shadow: light.shadow,
			autoUpdate: light.shadow.autoUpdate,
			needsUpdate: light.shadow.needsUpdate,
		});
		// One refresh for this unit; the Stage's own policy is restored below.
		light.shadow.autoUpdate = false;
		light.shadow.needsUpdate = true;
		const camera = light.shadow.camera;
		if (camera?.layers !== undefined) {
			cameraLayers.push({ layers: camera.layers, mask: camera.layers.mask });
			camera.layers.mask |= 1;
			camera.layers.mask |= 1 << CAPTURE_RENDER_LAYER;
			camera.layers.mask |= 1 << LIFTED_RENDER_LAYER;
		}
	});
	for (const root of roots) {
		root.traverse((object) => participate(object));
	}

	return () => {
		for (const mesh of hidden) mesh.visible = true;
		for (const record of swapped) record.mesh.material = record.previous;
		for (const record of materials) {
			if (record.envMapIntensity !== undefined)
				record.material.envMapIntensity = record.envMapIntensity;
			if (record.emissive !== undefined) record.material.emissive?.setHex(record.emissive);
			if (record.emissiveIntensity !== undefined)
				record.material.emissiveIntensity = record.emissiveIntensity;
		}
		for (const [object, mask] of layers) object.layers.mask = mask;
		for (const record of cameraLayers) record.layers.mask = record.mask;
		for (const record of shadowPolicies) {
			record.shadow.autoUpdate = record.autoUpdate;
			record.shadow.needsUpdate = record.needsUpdate;
		}
	};
}
