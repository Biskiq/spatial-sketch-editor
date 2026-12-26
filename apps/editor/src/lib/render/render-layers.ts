/**
 * Render layers shared by the Stage's one Canvas and its snapshot host.
 *
 * The Stage camera's mask and the world layer live in `paper-plan.ts`
 * (`STAGE_WORLD_LAYER`, `STAGE_OVERLAY_LAYER`, `stageCameraLayerMask`). This
 * module exists so a **representation** can name the layer a session reading has
 * lifted a surface onto without importing the Paper Plan drawing module — a
 * retained Room must not depend on how Plan is inked.
 *
 * Layer 1 is the **optical capture** layer: only participants registered with the
 * World reflection scope are tagged with it, and a capture camera sees that layer
 * plus the lifted layer. Editor ink, helper fills, gizmos and staged session data
 * stay off it, so a captured cube can never include them. The Stage camera never
 * selects layer 1, so tagging a participant does not change what the editor shows.
 * Layer 2 is editor ink, and layer 5 is seen by shadow maps alone; layer 3 is this:
 */

/**
 * World content a session reading has lifted out of the Stage view and out of
 * rays. Snapshot cameras include it; the Stage camera and the default
 * `Raycaster` do not.
 *
 * **Shadow contract (T2 §10).** Lids cast under a geographic Sky, and a lifted one
 * still does: every light-store shadow camera enables this layer, and
 * `lift-shadow-eligibility.test.ts` refuses one that does not. The rule in r187 is that a caster is drawn into a shadow map only
 * when `object.layers.test(effectiveShadowLayers)`, where the effective mask is
 * the light's `shadow.camera.layers` when that mask has any bit other than 0 and
 * the viewing camera's layers otherwise. Lift moves a lid off the viewing
 * camera's mask, so a casting lid would silently stop shadowing without that
 * line.
 */
export const LIFTED_RENDER_LAYER = 3;

/**
 * The optical capture layer. Reserved and never selected by a presenting camera;
 * a capture camera selects exactly this layer and the lifted layer.
 */
export const CAPTURE_RENDER_LAYER = 1;

/**
 * The expressive presentation layer (X1). Marks and ink a style recipe lays on
 * the World are here, never on the World layer itself: a capture camera selects
 * layer 1 and the lifted layer only, a snapshot camera selects the World and
 * the lifted layer, and only the Stage and Preview cameras enable this one. A
 * style therefore cannot enter a reflection, a bounce, a shadow map, a
 * calibrated Artwork image or an optical product.
 *
 * A styled World is not a second World: the overlay is geometry derived from
 * the accepted surfaces, and it is absent when the presentation is physical.
 */
export const STYLE_RENDER_LAYER = 4;

/**
 * What only shadow maps see: sheets a little above the lids of Rooms, and the sides of Walls that
 * face the light. A lid has no thickness, and shadow maps hold the far sides of a Wall, so where
 * they meet a softened shadow would look past them and find light. The shadow cameras of the Sun and the Moon enable this layer, and no other camera does.
 */
export const SHADE_RENDER_LAYER = 5;

const presentationHidden = new WeakSet<import('three').Object3D>();

export const PRESENTATION_LAYERS = {
	world: 0,
	capture: CAPTURE_RENDER_LAYER,
	ink: 2,
	lifted: LIFTED_RENDER_LAYER,
	style: STYLE_RENDER_LAYER,
	shade: SHADE_RENDER_LAYER,
} as const;

/** Hiding a Wall for the session leaves its physical triangles in the World. */
export function setOpticalPresentationHidden(object: import('three').Object3D, hidden: boolean) {
	object.visible = !hidden;
	if (hidden) presentationHidden.add(object);
	else presentationHidden.delete(object);
}

export function opticalVisibility(object: import('three').Object3D): boolean {
	for (
		let current: import('three').Object3D | null = object;
		current !== null;
		current = current.parent
	) {
		if (!current.visible && !presentationHidden.has(current)) return false;
	}
	return true;
}
