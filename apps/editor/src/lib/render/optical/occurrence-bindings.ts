/**
 * G2 · occurrence bindings owned by the frame stage.
 *
 * The material store owns one **recipe** per pane look and the authored metal of
 * every mirror. This module owns the per-occurrence materials the stage draws:
 *
 * - a pane occurrence is the optical sheet built by the recipe, with fresh
 *   uniforms, so identical recipes on distinct panes never share a source;
 * - the mirror occurrence is a node clone of the authored metal with the
 *   resolved reflected view attached.
 *
 * Both occurrences carry a capture tag: a capture hides an admitted pane (it
 * then sees the world the pane transmits) and draws the mirror's authored metal.
 * Neither ever samples a stale screen-space source. Releasing restores the
 * authored material exactly once; a mesh whose material was replaced by its
 * owner in the meantime is never overwritten.
 */
import type { Mesh, Material } from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { prepareReflectionMaterial } from '../resources/reflection-material';
import { tagCaptureQuiet } from '../resources/capture-fallback';
import {
	paneRecipeOf,
	type OpticalPaneSurface,
	type PaneOccurrenceMaterial,
} from '../resources/thin-pane-material';
import { attachMirrorRadiance } from './mirror-radiance';

export type PaneBinding = {
	readonly mesh: Mesh;
	readonly original: Material;
	readonly occurrence: PaneOccurrenceMaterial;
	/** Remove the capture tag; set when the occurrence is disposed. */
	readonly untag: () => void;
};

export type MirrorBinding = {
	readonly mesh: Mesh;
	readonly original: Material;
	readonly clone: MeshStandardNodeMaterial;
	readonly radiance: { setSource(texture: import('three').Texture | null): void; dispose(): void };
	readonly untag: () => void;
};

/** Create the occurrence for one authored pane material, or null. */
export function createPaneBinding(mesh: Mesh, surface: OpticalPaneSurface): PaneBinding | null {
	if (Array.isArray(mesh.material)) return null;
	const authored = mesh.material as Material | null;
	if (!authored) return null;
	const recipe = paneRecipeOf(authored);
	if (!recipe) return null;
	const occurrence = recipe.instantiate();
	// A capture sees the world the sheet transmits, as the background pass does;
	// a Stage snapshot swaps this story's authored sheet back instead. Both read
	// the one tag, so a snapshot cannot draw a stale screen-space sample.
	const untag = tagCaptureQuiet(occurrence.material, { kind: 'hide', authored });
	mesh.material = occurrence.material;
	return { mesh, original: authored, occurrence, untag };
}

/**
 * Re-assert a live binding on its mesh. A binding survives while the authored
 * material or the occurrence is what the mesh draws; after an owner replaced the
 * material and put it back, the occurrence must be re-applied rather than
 * silently dropped.
 */
export function reassertPaneBinding(binding: PaneBinding): void {
	if (binding.mesh.material !== binding.occurrence.material)
		binding.mesh.material = binding.occurrence.material;
}

export function releasePaneBinding(binding: PaneBinding): void {
	if (binding.mesh.material === binding.occurrence.material)
		binding.mesh.material = binding.original;
	binding.untag();
	binding.occurrence.dispose();
}

/**
 * The authored recipe stays shared and untouched. The occurrence draws a node
 * clone, so a polished chair using the same recipe keeps its own response. A
 * classic store material is converted by the same helper the local-reflection
 * path uses; the conversion is a fresh material, so it is already this
 * occurrence's clone.
 */
export function createMirrorBinding(mesh: Mesh, original: Material): MirrorBinding | null {
	const node = prepareReflectionMaterial(original);
	if (node === null) return null;
	const clone = node === original ? node.clone() : node;
	clone.name = `${original.name || 'mirror'}.occurrence`;
	const radiance = attachMirrorRadiance(clone);
	const untag = tagCaptureQuiet(clone, { kind: 'material', material: original });
	mesh.material = clone;
	return { mesh, original, clone, radiance, untag };
}

export function releaseMirrorBinding(binding: MirrorBinding): void {
	if (binding.mesh.material === binding.clone) binding.mesh.material = binding.original;
	binding.untag();
	binding.radiance.dispose();
	binding.clone.dispose();
}
