/**
 * Scene participation for one synchronous capture or snapshot unit.
 *
 * A capture face saves and restores everything it changes in the same turn:
 * analytic and local reflection inputs, emission, capture-root layers, light
 * layers and shadow-camera policy. No scene state is held across an idle yield,
 * so a presented frame between faces sees the accepted world unchanged.
 *
 * A Stage snapshot uses the same tag for a narrower purpose: the authored pane
 * and mirror are drawn for its own camera, and the live bindings are restored
 * before the packed copy is awaited.
 */
import type { Scene, Object3D, Material, Mesh } from 'three';
import { CAPTURE_RENDER_LAYER, LIFTED_RENDER_LAYER } from '../render-layers';
import { captureQuietOf } from './capture-fallback';

/** Where objects are by default. The capture camera does not see it; shadow cameras do. */
const DISPLAY_LAYER = 0;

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
 * Draw the authored response for one Stage snapshot: every stage occurrence goes
 * back to its authored material (a pane's lit sheet, a mirror's authored metal)
 * for the synchronous draw and is restored before the copy is awaited.
 *
 * A snapshot has its own camera and screen coordinates, so a bound occurrence
 * would sample the live frame's resolved sources at the wrong pixel. An authored
 * pane is opaque; this is the explicit snapshot fallback, never a stale sheet.
 * A tag with no authored material (an older cache) hides the occurrence instead.
 */
export function beginSnapshotScene(scene: Scene): () => void {
	const swapped: { mesh: Mesh; previous: Material; authored: Material }[] = [];
	const hidden: { mesh: Mesh; visible: boolean }[] = [];
	scene.traverse((object) => {
		const mesh = object as Object3D & { material?: unknown };
		if (Array.isArray(mesh.material) || mesh.material === null || mesh.material === undefined)
			return;
		const current = mesh.material as Material;
		const quiet = captureQuietOf(current);
		if (quiet === null) return;
		const authored = quiet.kind === 'hide' ? quiet.authored : quiet.material;
		if (authored === undefined) {
			hidden.push({ mesh: mesh as Mesh, visible: (mesh as Mesh).visible });
			(mesh as Mesh).visible = false;
			return;
		}
		if (authored === current) return;
		swapped.push({ mesh: mesh as Mesh, previous: current, authored });
		(mesh as Mesh).material = authored;
	});
	return () => {
		for (const record of hidden) record.mesh.visible = record.visible;
		// Restore only what this unit still owns: an owner that replaced the
		// material during the draw keeps its newer material.
		for (const record of swapped)
			if (record.mesh.material === record.authored) record.mesh.material = record.previous;
	};
}

/**
 * Save the scene state a face mutates, then apply that face's participation.
 * The returned restore is synchronous and must run before the next yield.
 *
 * What the capture does not draw still casts its shadow, as it does on screen. With
 * `shadowless` it casts none; then the caller has the display's shadow maps drawn anew.
 */
export function beginCaptureScene(
	scene: Scene,
	roots: readonly Object3D[],
	{ shadowless = false }: { readonly shadowless?: boolean } = {},
): () => void {
	const materials: MutedMaterial[] = [];
	const seen = new Set<unknown>();
	// A stage binding samples the primary frame at its own screen coordinates.
	// A capture camera has different coordinates, so a bound pane is hidden (the
	// capture sees the world it transmits) and the mirror draws its authored metal
	// for the whole synchronous unit. Only the capture camera loses sight of it: the
	// shadow maps drawn here stay on screen, and glass casts its shadow in them.
	const swapped: { mesh: Mesh; previous: Material }[] = [];
	const hidden: { mesh: Object3D; mask: number; visible: boolean }[] = [];
	scene.traverse((object) => {
		const mesh = object as Object3D & { material?: unknown };
		if (!Array.isArray(mesh.material)) {
			const quiet = captureQuietOf(mesh.material);
			const current = mesh.material as Material | null | undefined;
			if (quiet?.kind === 'hide') {
				hidden.push({ mesh, mask: mesh.layers.mask, visible: mesh.visible });
				if (shadowless) mesh.visible = false;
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
			camera.layers.mask |= 1 << DISPLAY_LAYER;
			camera.layers.mask |= 1 << CAPTURE_RENDER_LAYER;
			camera.layers.mask |= 1 << LIFTED_RENDER_LAYER;
		}
	});
	for (const root of roots) {
		root.traverse((object) => participate(object));
	}
	if (!shadowless) for (const { mesh } of hidden) mesh.layers.set(DISPLAY_LAYER);

	return () => {
		for (const record of swapped) record.mesh.material = record.previous;
		for (const record of materials) {
			if (record.envMapIntensity !== undefined)
				record.material.envMapIntensity = record.envMapIntensity;
			if (record.emissive !== undefined) record.material.emissive?.setHex(record.emissive);
			if (record.emissiveIntensity !== undefined)
				record.material.emissiveIntensity = record.emissiveIntensity;
		}
		for (const [object, mask] of layers) object.layers.mask = mask;
		for (const { mesh, mask, visible } of hidden) {
			mesh.layers.mask = mask;
			mesh.visible = visible;
		}
		for (const record of cameraLayers) record.layers.mask = record.mask;
		for (const record of shadowPolicies) {
			record.shadow.autoUpdate = record.autoUpdate;
			record.shadow.needsUpdate = record.needsUpdate;
		}
	};
}
