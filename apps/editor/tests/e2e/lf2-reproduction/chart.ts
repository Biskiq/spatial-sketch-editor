/**
 * The LF2 witness's content, in one place so the canvas and the snapshot draw the
 * same patches.
 *
 * Everything is unlit `MeshBasicNodeMaterial`: the colour written is exactly the
 * scene-linear value named here, so the oracle is arithmetic, not a lighting rig.
 * Lit behaviour (a real Lambert surface under real lights) is held by the LF1
 * Study before/after pairs, not by this page.
 */
import { Color, DoubleSide, Group, Mesh, PlaneGeometry } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';

/** The five-patch proof of the plan: mid-grey, 1, 2, 4, 8 scene-linear. */
export const HOT_VALUES = [0.2158605, 1, 2, 4, 8] as const;

/** Neutral Lambert-style chart: 16 sRGB mid-tones at unit gain, then 4× and 8× highlights. */
export const PATCH_SRGB = [20, 36, 52, 68, 84, 100, 116, 132, 148, 164, 180, 196, 212, 228, 240, 250] as const;
export const PATCH_LINEAR: readonly number[] = [
	...PATCH_SRGB.map((code) => {
		const c = code / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}),
	4,
	8,
];

export const INK_LAYER = 2;

/** Canvas pixel → world: the harness camera is orthographic with 1 world unit = 1 CSS px. */
export type Rect = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

type MarkOptions = {
	readonly z?: number;
	readonly rotation?: number;
	readonly opacity?: number;
	readonly ink?: boolean;
	readonly depthTest?: boolean;
};

export function mark(
	unit: number,
	cx: number,
	cy: number,
	w: number,
	h: number,
	linear: readonly [number, number, number],
	options: MarkOptions = {},
): Mesh {
	const material = new MeshBasicNodeMaterial({ side: DoubleSide, toneMapped: true });
	material.color = new Color().setRGB(linear[0], linear[1], linear[2]);
	if (options.opacity !== undefined && options.opacity < 1) {
		material.transparent = true;
		material.opacity = options.opacity;
		material.depthWrite = false;
	}
	if (options.depthTest === false) material.depthTest = false;
	const mesh = new Mesh(new PlaneGeometry(w * unit, h * unit), material);
	mesh.position.set(cx * unit, cy * unit, (options.z ?? 0) * unit);
	mesh.rotation.z = options.rotation ?? 0;
	if (options.ink === true) mesh.layers.set(INK_LAYER);
	return mesh;
}

const grey = (v: number): [number, number, number] => [v, v, v];

/** Where each reading is taken, in canvas CSS px (origin top-left, 960 × 600). */
export const REGIONS = {
	hot: HOT_VALUES.map((_, i): Rect => ({ x: 480 - 400 + i * 200 - 20, y: 130 - 20, w: 40, h: 40 })),
	patch: PATCH_LINEAR.map((_, i): Rect => ({ x: 55 + i * 50 - 10, y: 420 - 20, w: 20, h: 40 })),
	// Ink scene (canvas px; world centre = (480, 300))
	worldMid: { x: 160, y: 205, w: 20, h: 15 } as Rect, // 0.5, below the knee
	worldHot: { x: 100, y: 340, w: 20, h: 20 } as Rect, // 4, above it
	aaOverWorld: { x: 112, y: 200, w: 136, h: 78 } as Rect, // antialiased ink over the sub-knee World
	aaOverBlack: { x: 495, y: 425, w: 230, h: 110 } as Rect, // antialiased ink over black
	inkSolid: { x: 660, y: 130, w: 60, h: 30 } as Rect,
	inkTranslucent: { x: 150, y: 300, w: 60, h: 20 } as Rect, // 50% ink over the hot patch
	occluder: { x: 610, y: 270, w: 30, h: 20 } as Rect, // the nearer World quad
	hiddenInk: { x: 660, y: 285, w: 40, h: 20 } as Rect, // ink behind it
	frontWorld: { x: 790, y: 270, w: 10, h: 20 } as Rect,
	frontInk: { x: 820, y: 288, w: 20, h: 14 } as Rect, // ink in front of a World quad
};

/** The linear colours the ink and the occluder carry (display-range values: ink is ungraded). */
export const INK_RED: readonly [number, number, number] = [0.8, 0.05, 0.05];
export const INK_TRANSLUCENT: readonly [number, number, number] = [0.9, 0.9, 0.1];
export const OCCLUDER_VALUE = 2;
export const FRONT_WORLD_VALUE = 0.5;

/**
 * The chart group in world units of `unit` per canvas px. `ink` adds the editor-mark
 * layer (layer 2); without it the group is World content only.
 */
export function buildGroup(unit: number, scene: 'chart' | 'ink'): Group {
	const group = new Group();
	// Black ground behind everything, so a graded frame has a defined background.
	group.add(mark(unit, 0, 0, 1000, 640, grey(0), { z: -50 }));
	if (scene === 'chart') {
		HOT_VALUES.forEach((v, i) => group.add(mark(unit, -400 + i * 200, 170, 150, 180, grey(v))));
		PATCH_LINEAR.forEach((v, i) => group.add(mark(unit, -425 + i * 50, -120, 46, 120, grey(v))));
		return group;
	}
	// World: a sub-knee region and a hot region.
	group.add(mark(unit, -300, 80, 200, 80, grey(0.5), { z: 0 }));
	group.add(mark(unit, -300, -30, 200, 100, grey(4), { z: 0 }));
	// Solid ink over black ground.
	group.add(mark(unit, 200, 150, 200, 100, INK_RED, { ink: true, z: 5 }));
	// Thin diagonal ink: antialiased silhouettes over black and over the sub-knee World.
	group.add(mark(unit, 130, -180, 260, 6, INK_RED, { ink: true, rotation: 0.4, z: 5 }));
	group.add(mark(unit, -300, 60, 150, 6, INK_RED, { ink: true, rotation: -0.5, z: 5 }));
	// Translucent ink over the hot World region.
	group.add(mark(unit, -300, -10, 120, 40, INK_TRANSLUCENT, { ink: true, opacity: 0.5, z: 6 }));
	// Depth: a nearer World occluder hides ink behind it; ink in front of a World quad shows.
	group.add(mark(unit, 200, 5, 160, 60, grey(OCCLUDER_VALUE), { z: 20 }));
	group.add(mark(unit, 200, 5, 80, 30, INK_RED, { ink: true, z: 10 }));
	group.add(mark(unit, 350, 5, 100, 60, grey(FRONT_WORLD_VALUE), { z: 0 }));
	group.add(mark(unit, 350, 5, 40, 30, INK_RED, { ink: true, z: 30 }));
	return group;
}
