/**
 * The Stage snapshot's one scene draw.
 *
 * A snapshot draws the as-built world at an authored View pose. The frame
 * stage's occurrence materials are bound to the **live** camera's resolved
 * sources, so drawing them at another pose would sample the wrong pixel. This
 * seam puts every stage occurrence back on its authored response for the
 * synchronous draw — a pane is the lit sheet, a mirror is its authored metal —
 * and restores the live bindings before the packed copy is awaited.
 *
 * It is a plain module so the snapshot host and the G2 probe call the same
 * function: the probe's pixel witness is the snapshot's real path, not a copy of
 * it. The production host passes the presentation owner's `drawSnapshot` scope
 * as its draw route, so the facade's ordinary `draw` cannot prepare optics at
 * the snapshot pose. The scene state change is synchronous; no renderer state is
 * touched here.
 */
import type { Camera, Scene } from 'three';
import { beginSnapshotScene } from '../../../render/resources/local-reflection-capture-scene';

export function drawStageSnapshotScene(
	scene: Scene,
	camera: Camera,
	draw: (scene: Scene, camera: Camera) => void,
	asBuilt: (<T>(render: () => T) => T) | null,
): void {
	const restore = beginSnapshotScene(scene);
	try {
		if (asBuilt === null) draw(scene, camera);
		else asBuilt(() => draw(scene, camera));
	} finally {
		restore();
	}
}
