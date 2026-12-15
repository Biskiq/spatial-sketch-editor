/**
 * X1 · the overlay's render-side contract: what it attaches to, where it may
 * draw, and what it must never join.
 */
import { describe, expect, it } from 'vitest';
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Raycaster } from 'three';
import type { ChartDomain } from '@portfolio/geometry-core';
import { createStyleOverlay, styleOverlayDraws } from '$lib/render/presentation/style/overlay';
import { chartStyleLayout } from '$lib/render/presentation/style/marks';
import { STYLE_PRESETS, normalizeStyleRecipe } from '$lib/render/presentation/style/recipe';
import { STYLE_RENDER_LAYER } from '$lib/render/render-layers';
import {
	stageCameraLayerMask,
	STAGE_OVERLAY_LAYER,
	STAGE_WORLD_LAYER
} from '$lib/authoring/stage/paper-plan';

const WALL: ChartDomain = {
	roleKey: 'wall-side:overlay-test',
	chart: [
		[[0, 0], [2, 0], [2, 1]],
		[[0, 0], [2, 1], [0, 1]]
	],
	world: [
		[[0, 0, 0], [2, 0, 0], [2, 1, 0]],
		[[0, 0, 0], [2, 1, 0], [0, 1, 0]]
	]
};

const illustrated = normalizeStyleRecipe({ ...STYLE_PRESETS.illustrated, markMeters: 0.2 });
const layout = chartStyleLayout([WALL], illustrated);

describe('X1 · style overlay', () => {
	it('draws exactly the qualified layout as one instanced mark mesh', () => {
		const overlay = createStyleOverlay();
		overlay.update(layout, illustrated);
		const marks = overlay.object3d.getObjectByName('StyleOverlayMarks') as Mesh;
		expect(marks).toBeInstanceOf(Mesh);
		const geometry = marks.geometry as InstancedBufferGeometry;
		expect(geometry.instanceCount).toBe(layout.marks.length);
		expect(overlay.stats().marks).toBe(layout.marks.length);
		expect(overlay.stats().segments).toBe(layout.counts.segments);
		expect(styleOverlayDraws(overlay.stats())).toBe(2);
		// Five vec4/vec3 instance streams: frame, tangent, normal, parameters and
		// pigment. The unit quad is the only per-vertex geometry.
		for (const name of ['aStyleFrame', 'aStyleFrame2', 'aStyleFrame3', 'aStyleParams', 'aStylePigment']) {
			expect(geometry.getAttribute(name)).toBeInstanceOf(InstancedBufferAttribute);
			expect((geometry.getAttribute(name) as InstancedBufferAttribute).count).toBe(layout.marks.length);
		}
		expect(overlay.stats().instanceBytes).toBe(layout.marks.length * 23 * 4 + layout.counts.segments * 4 * 12);
		overlay.dispose();
	});

	it('stays off every physical path: its own layer, no shadows, no picking', () => {
		const overlay = createStyleOverlay();
		overlay.update(layout, illustrated);
		for (const object of overlay.object3d.children) {
			expect(object.layers.mask).toBe(1 << STYLE_RENDER_LAYER);
			expect(object.castShadow).toBe(false);
			expect(object.receiveShadow).toBe(false);
			// The overlay is presentation, so an editor ray must pass through it.
			expect(object.raycast(new Raycaster(), [])).toBeUndefined();
			expect(object.renderOrder).toBeGreaterThan(0);
		}
		overlay.dispose();
	});

	it('clears to an invisible, zero-cost overlay and disposes safely twice', () => {
		const overlay = createStyleOverlay();
		overlay.update(layout, illustrated);
		overlay.clear();
		expect(overlay.object3d.visible).toBe(false);
		expect(overlay.stats().marks).toBe(0);
		expect(overlay.stats().segments).toBe(0);
		expect(overlay.object3d.children).toHaveLength(0);
		overlay.dispose();
		overlay.dispose();
		expect(overlay.object3d.removeFromParent).toBeTypeOf('function');
	});

	it('rebuilds for a different recipe without leaking a previous mesh', () => {
		const overlay = createStyleOverlay();
		overlay.update(layout, illustrated);
		const painterly = normalizeStyleRecipe(STYLE_PRESETS.painterly);
		const painted = chartStyleLayout([WALL], painterly);
		overlay.update(painted, painterly);
		expect(overlay.object3d.children.filter((child) => child.name === 'StyleOverlayMarks')).toHaveLength(1);
		expect(overlay.stats().marks).toBe(painted.marks.length);
		overlay.dispose();
	});

	it('shows the style on the World stage only, never over Paper', () => {
		expect(stageCameraLayerMask(true)).toEqual([STAGE_OVERLAY_LAYER]);
		expect(stageCameraLayerMask(false)).toContain(STYLE_RENDER_LAYER);
		expect(stageCameraLayerMask(false)).toContain(STAGE_WORLD_LAYER);
		expect(stageCameraLayerMask(true)).not.toContain(STYLE_RENDER_LAYER);
	});
});
