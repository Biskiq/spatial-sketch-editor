/**
 * X1 · the overlay's render-side contract: surface-clipped geometry, where it
 * may draw, and what it must never join.
 */
import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, Mesh, Raycaster } from 'three';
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

/** A wall with a real hole: the right half is absent from the chart. */
const WALL_WITH_HOLE: ChartDomain = {
	roleKey: 'wall-side:hole',
	chart: [
		[[0, 0], [1, 0], [1, 1]],
		[[0, 0], [1, 1], [0, 1]]
	],
	world: [
		[[0, 0, 0], [1, 0, 0], [1, 1, 0]],
		[[0, 0, 0], [1, 1, 0], [0, 1, 0]]
	]
};

const illustrated = normalizeStyleRecipe({ ...STYLE_PRESETS.illustrated, markMeters: 0.2 });
const layout = chartStyleLayout([WALL], illustrated);

describe('X1 · style overlay', () => {
	it('draws the clipped layout as one vertex-attributed mark mesh', () => {
		const overlay = createStyleOverlay();
		overlay.update(layout, illustrated);
		const marks = overlay.object3d.getObjectByName('StyleOverlayMarks') as Mesh;
		expect(marks).toBeInstanceOf(Mesh);
		const geometry = marks.geometry as BufferGeometry;
		const stats = overlay.stats();
		expect(stats.marks).toBe(layout.marks.length);
		expect(stats.fragments).toBe(
			layout.marks.reduce((total, mark) => total + mark.footprints.length, 0)
		);
		expect(stats.vertices).toBe(
			layout.marks.reduce(
				(total, mark) =>
					total + mark.footprints.reduce((sum, part) => sum + part.vertices.length, 0),
				0
			)
		);
		expect(geometry.getAttribute('position').count).toBe(stats.vertices);
		for (const name of [
			'position',
			'normal',
			'aStyleUv',
			'aStylePigment',
			'aStyleParams',
			'aStylePhase'
		]) {
			expect(geometry.getAttribute(name)).toBeInstanceOf(BufferAttribute);
			expect(geometry.getAttribute(name).count).toBe(stats.vertices);
		}
		expect(geometry.index?.count).toBe(
			(stats.vertices - stats.fragments * 2) * 3
		);
		expect(stats.levels).toEqual([...new Set(layout.marks.map((mark) => mark.level))].sort((a, b) => a - b));
		expect(stats.instanceBytes).toBeGreaterThan(0);
		expect(styleOverlayDraws(stats)).toBe(2);
		overlay.dispose();
	});

	it('never draws pigment outside the owning chart, even across an opening', () => {
		const holeLayout = chartStyleLayout([WALL_WITH_HOLE], illustrated);
		expect(holeLayout.marks.length).toBeGreaterThan(0);
		for (const mark of holeLayout.marks) {
			for (const footprint of mark.footprints) {
				for (const vertex of footprint.vertices) {
					expect(vertex.position[0]).toBeGreaterThanOrEqual(-1e-6);
					expect(vertex.position[0]).toBeLessThanOrEqual(1 + 1e-6);
					expect(Math.abs(vertex.position[2])).toBeLessThan(1e-9);
				}
			}
		}
		const overlay = createStyleOverlay();
		overlay.update(holeLayout, illustrated);
		const geometry = (overlay.object3d.getObjectByName('StyleOverlayMarks') as Mesh)
			.geometry as BufferGeometry;
		const positions = geometry.getAttribute('position');
		for (let index = 0; index < positions.count; index += 1) {
			expect(positions.getX(index)).toBeGreaterThanOrEqual(-1e-6);
			expect(positions.getX(index)).toBeLessThanOrEqual(1 + 1e-6);
		}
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
