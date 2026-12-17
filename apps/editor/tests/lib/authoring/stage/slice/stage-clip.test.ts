/**
 * SL1 tests 5, 6, 7 and 9: the store option, shadows, no recompile, and `asBuilt`.
 *
 * These are one contract. The store hands every colour material the Canvas's
 * array **by reference** (5); nothing replaces that array or its planes when the
 * cut moves (7); a Slice changes no material, light or caster and never raises
 * `clipShadows` (6); and a snapshot sees the world as built while the reader
 * keeps the retreated values (9).
 */
import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, MeshBasicMaterial, MeshStandardMaterial, Plane, Vector3, type Material } from 'three';
import {
	createStageClip,
	materialUsesClip,
	STAGE_CLIP_KEEP_ALL_CONSTANT,
	STAGE_CLIP_PLANE_COUNT
} from '$lib/authoring/stage/slice/stage-clip';
import { hasSliceClipMask, NEVER_CUT_TOP_Y } from '$lib/render/clip/slice-clip-mask';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createLightStore } from '$lib/render/resources/light-store';
import { materialKey } from '$lib/render/resources/material-key';
import type { SpotLightDescriptor, SunLightDescriptor } from '$lib/render/resources/light-descriptor';

/** Whether any plane keeps this `y` out (the CPU side of the fragment test). */
function discardedAt(clip: ReturnType<typeof createStageClip>, y: number): boolean {
	return clip.planes.some((plane) => plane.distanceToPoint(new Vector3(0, y, 0)) < 0);
}

describe('test 5 — the store takes the Canvas clip by reference', () => {
	it('assigns one array to every colour kind, including an imported clone', () => {
		const clip = createStageClip();
		const planes = clip.planes as Plane[];
		const store = createMaterialStore({ clippingPlanes: planes });

		const standard = store.acquire({ kind: 'standard', color: '#ffffff', roughness: 0.5, metalness: 0 }).material;
		const lambert = store.acquire({ kind: 'lambert', color: '#ffffff' }).material;
		const basic = store.acquire({ kind: 'basic', color: '#ffffff' }).material;
		const source = new MeshStandardMaterial({ color: 0x224466 });
		const imported = store.acquire(
			{ kind: 'imported', asset: 'asset.glb', mesh: 0, slot: 0, wireframe: false },
			undefined,
			source
		).material;

		for (const material of [standard, lambert, basic, imported] as Material[]) {
			expect(material.clippingPlanes).toBe(planes);
			expect(materialUsesClip(material, clip)).toBe(true);
			// Three's own default: a clipped shadow map is what a Slice must not ask for.
			expect(material.clipShadows).toBe(false);
		}
		// The clone owns the array, not the asset's material.
		expect(imported).not.toBe(source);
		expect(source.clippingPlanes).toBeNull();
		store.dispose();
	});

	it('leaves a clip: false surface unclipped, as its own key', () => {
		const clip = createStageClip();
		const planes = clip.planes as Plane[];
		const store = createMaterialStore({ clippingPlanes: planes });

		const grounded = store.acquire({ kind: 'lambert', color: '#ffffff', clip: false });
		expect(grounded.material.clippingPlanes).toBeNull();
		expect(materialUsesClip(grounded.material, clip)).toBe(false);

		const clipped = store.acquire({ kind: 'lambert', color: '#ffffff' });
		expect(clipped.key).not.toBe(grounded.key);
		expect(materialKey({ kind: 'basic', color: '#ffffff' })).not.toBe(
			materialKey({ kind: 'basic', color: '#ffffff', clip: false })
		);
		// Two surfaces, not one material relabelled.
		expect(store.stats().created).toBe(2);
		store.dispose();
	});

	it('installs the one mask on colour kinds and none on an unclipped surface', () => {
		const clip = createStageClip();
		const planes = clip.planes as Plane[];
		const clippedStore = createMaterialStore({
			clippingPlanes: planes,
			clipMasks: (cutaway) => clip.clipMasks(cutaway)
		});
		const standard = clippedStore.acquire({ kind: 'standard', color: '#ffffff', roughness: 1, metalness: 0 }).material;
		expect(hasSliceClipMask(standard)).toBe(true);
		const unclipped = clippedStore.acquire({ kind: 'lambert', color: '#ffffff', clip: false }).material;
		expect(hasSliceClipMask(unclipped)).toBe(false);
		expect(unclipped.clippingPlanes).toBeNull();

		// The Preview Canvas passes no masks: its materials carry no clip graph at all.
		const preview = createMaterialStore();
		const material = preview.acquire({ kind: 'standard', color: '#ffffff', roughness: 1, metalness: 0 }).material;
		expect(material.clippingPlanes).toBeNull();
		expect(hasSliceClipMask(material)).toBe(false);
		clippedStore.dispose();
		preview.dispose();
	});
});

describe('test 6 — a Slice does not change a shadow', () => {
	const SUN: SunLightDescriptor = {
		kind: 'sun',
		castShadow: true,
		color: '#fff6df',
		intensity: 1.9,
		position: [5, 20, 8],
		target: [1, 0, 0.5],
		shadow: {
			mapSize: 2048,
			bias: -0.0004,
			normalBias: 0.02,
			radius: 3,
			camera: { left: -9, right: 9, top: 9, bottom: -9, near: 0.5, far: 54 }
		}
	};
	const SPOT: SpotLightDescriptor = {
		kind: 'spot',
		color: '#dbe9ff',
		intensity: 2 * Math.PI,
		distance: 0,
		decay: 2,
		angle: 0.4,
		penumbra: 0.25,
		castShadow: true
	};

	it('keeps every material, light and caster identical across enter, move and put back', () => {
		const clip = createStageClip();
		const planes = clip.planes as Plane[];
		const materials = createMaterialStore({ clippingPlanes: planes });
		const lights = createLightStore();

		const wall = materials.acquire({ kind: 'lambert', color: '#e8e2d8' }).material;
		const floor = materials.acquire({ kind: 'lambert', color: '#cfc9bf', clip: false }).material;
		const artwork = materials.acquire({
			kind: 'standard',
			color: '#ffffff',
			roughness: 0.6,
			metalness: 0
		}).material;
		const surface = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
		const sun = lights.acquire(SUN).light;
		const spot = lights.acquire(SPOT).light;
		surface.castShadow = true;
		surface.receiveShadow = true;
		surface.layers.set(2);
		spot.target.layers.set(1);

		const snapshot = () => ({
			castShadow: [sun.castShadow, spot.castShadow, surface.castShadow],
			receiveShadow: surface.receiveShadow,
			layers: [surface.layers.mask, spot.layers.mask, spot.target.layers.mask, sun.layers.mask],
			sun: {
				position: sun.position.toArray(),
				target: sun.target.position.toArray(),
				intensity: sun.intensity,
				mapSize: [sun.shadow.mapSize.x, sun.shadow.mapSize.y],
				camera: [sun.shadow.camera.left, sun.shadow.camera.right, sun.shadow.camera.top],
				bias: [sun.shadow.bias, sun.shadow.normalBias, sun.shadow.radius]
			},
			spot: {
				angle: spot.angle,
				penumbra: spot.penumbra,
				intensity: spot.intensity,
				target: spot.target.position.toArray()
			},
			materials: [wall.clippingPlanes === planes, floor.clippingPlanes, artwork.clippingPlanes === planes],
			clipShadows: [wall.clipShadows, floor.clipShadows, artwork.clipShadows],
			lightStats: lights.stats(),
			materialStats: materials.stats()
		});

		const before = snapshot();
		clip.apply({ kind: 'level', cutY: 1.2, lowerY: null });
		expect(snapshot()).toEqual(before);
		clip.apply({ kind: 'level', cutY: 1.2, lowerY: 0.5 });
		expect(snapshot()).toEqual(before);
		// The planes really are live, so the equality above is not vacuous.
		expect(clip.planes[0]!.constant).toBeCloseTo(1.2, 12);
		expect(clip.isActive()).toBe(true);
		clip.apply(null);
		expect(snapshot()).toEqual(before);

		for (const material of [wall, floor, artwork]) {
			expect(material.clipShadows).toBe(false);
			expect(material.shadowSide).toBeNull();
		}
		expect(materialUsesClip(wall, clip)).toBe(true);
		expect(materialUsesClip(floor, clip)).toBe(false);
		materials.dispose();
		lights.dispose();
	});

	it('does not touch clipShadows even when a reading is applied during a snapshot', () => {
		const clip = createStageClip();
		const store = createMaterialStore({ clippingPlanes: clip.planes as Plane[] });
		const material = store.acquire({ kind: 'basic', color: '#ffffff' }).material;
		clip.asBuilt(() => {
			clip.apply({ kind: 'level', cutY: 2, lowerY: null });
			expect(material.clipShadows).toBe(false);
		});
		expect(material.clipShadows).toBe(false);
		store.dispose();
	});
});

describe('test 7 — a reading never recompiles a program', () => {
	it('never resets the independently owned cutaway top', () => {
		const clip = createStageClip();
		clip.setCutawayTop(1);
		const readings = [
			{ kind: 'level' as const, cutY: 1.2, lowerY: null },
			{
				kind: 'drawn' as const,
				origin: [0, 0, 0] as [number, number, number],
				along: [1, 0, 0] as [number, number, number],
				hiddenNormal: [0, 0, 1] as [number, number, number],
				halfLength: 2,
				depthMeters: 1,
				hidden: 'right' as const,
				start: [-2, 0, 0] as [number, number, number],
				end: [2, 0, 0] as [number, number, number]
			},
			null
		];
		for (const reading of readings) {
			clip.apply(reading as never);
			expect(clip.cutawayTop()).toBe(1);
		}
		clip.setCutawayTop(null);
		expect(clip.cutawayTop()).toBe(NEVER_CUT_TOP_Y);
	});

	it('keeps one array of two Plane instances at rest and under every reading', () => {
		const clip = createStageClip();
		const planes = clip.planes as Plane[];
		const instances = [...planes];
		expect(clip.planes).toHaveLength(STAGE_CLIP_PLANE_COUNT);

		const readings = [
			null,
			{ kind: 'level' as const, cutY: 1.2, lowerY: null },
			{ kind: 'level' as const, cutY: 0.4, lowerY: null }
		];
		for (const reading of readings) {
			clip.apply(reading as never);
			expect(clip.planes).toBe(planes);
			expect(clip.planes).toHaveLength(STAGE_CLIP_PLANE_COUNT);
			expect(clip.planes[0]).toBe(instances[0]);
			expect(clip.planes[1]).toBe(instances[1]);
		}

		clip.asBuilt(() => {
			expect(clip.planes).toBe(planes);
			expect(clip.planes[0]).toBe(instances[0]);
			expect(clip.planes[1]).toBe(instances[1]);
		});
	});

	it('parks a no-op plane far enough that no Stage point is past it', () => {
		const clip = createStageClip();
		clip.apply(null);
		for (const y of [-1e3, 0, 1e3, STAGE_CLIP_KEEP_ALL_CONSTANT / 2]) {
			expect(discardedAt(clip, y)).toBe(false);
		}
	});
});

describe('test 9 — a snapshot renders the world as built', () => {
	it('makes every plane a no-op inside the callback and restores afterwards', () => {
		const clip = createStageClip();
		clip.apply({ kind: 'level', cutY: 1.2, lowerY: 0.5 });
		expect(discardedAt(clip, 3)).toBe(true);
		expect(discardedAt(clip, 0.2)).toBe(true);

		const seen: boolean[] = [];
		const result = clip.asBuilt(() => {
			seen.push(discardedAt(clip, 3), discardedAt(clip, 0.2), discardedAt(clip, 40));
			return 'as-built';
		});

		expect(result).toBe('as-built');
		expect(seen).toEqual([false, false, false]);
		expect(discardedAt(clip, 3)).toBe(true);
		expect(discardedAt(clip, 0.2)).toBe(true);
		expect(discardedAt(clip, 0.8)).toBe(false);
	});

	it('restores and rethrows when the callback throws', () => {
		const clip = createStageClip();
		clip.apply({ kind: 'level', cutY: 1.2, lowerY: null });
		expect(() =>
			clip.asBuilt(() => {
				throw new Error('renderer lost');
			})
		).toThrow('renderer lost');
		expect(discardedAt(clip, 2)).toBe(true);
	});

	it('restores only at the outermost call, and the newest reading wins on exit', () => {
		const clip = createStageClip();
		clip.apply({ kind: 'level', cutY: 2, lowerY: null });
		clip.asBuilt(() => {
			clip.asBuilt(() => {
				expect(discardedAt(clip, 5)).toBe(false);
			});
			// Still inside the outer call: the inner exit must not have restored yet.
			expect(discardedAt(clip, 5)).toBe(false);
			clip.apply({ kind: 'level', cutY: 1, lowerY: null });
		});
		// The reading applied during the snapshot wins; the snapshot's own values are gone.
		expect(discardedAt(clip, 0.5)).toBe(false);
		expect(discardedAt(clip, 5)).toBe(true);
	});

	it('renders exactly once and reports activity', () => {
		const clip = createStageClip();
		expect(clip.isActive()).toBe(false);
		const render = vi.fn(() => 7);
		expect(clip.asBuilt(render)).toBe(7);
		expect(render).toHaveBeenCalledTimes(1);
		clip.apply({ kind: 'level', cutY: 1, lowerY: null });
		expect(clip.isActive()).toBe(true);
		clip.apply(null);
		expect(clip.isActive()).toBe(false);
	});
});

describe('clipInk: editor ink is cut by both realizations', () => {
	it('shares the plane array and installs the drawn patch once', () => {
		const clip = createStageClip();
		const material = clip.clipInk(new MeshBasicMaterial());
		expect(materialUsesClip(material, clip)).toBe(true);
		expect(hasSliceClipMask(material)).toBe(true);
		// Re-attaching is idempotent for the material's identity, never a new graph.
		const masks = clip.clipMasks(false);
		clip.clipInk(material);
		expect(clip.clipMasks(false)).toBe(masks);
		material.dispose();
	});
});

describe('ML8 — a Level cut discards through the mask band (r187 ignores material planes)', () => {
	it('writes the band with the reading, parks it for a snapshot and restores it after', () => {
		const clip = createStageClip();
		const band = () => [clip.sliceUniforms.levelTopY.value, clip.sliceUniforms.levelBottomY.value];
		expect(band()).toEqual([NEVER_CUT_TOP_Y, -NEVER_CUT_TOP_Y]);
		clip.apply({ kind: 'level', cutY: 2.95, lowerY: 0 } as never);
		expect(band()).toEqual([2.95, 0]);
		clip.asBuilt(() => expect(band()).toEqual([NEVER_CUT_TOP_Y, -NEVER_CUT_TOP_Y]));
		expect(band()).toEqual([2.95, 0]);
		// A drawn cut or no Slice keeps every height in the band.
		clip.apply(null);
		expect(band()).toEqual([NEVER_CUT_TOP_Y, -NEVER_CUT_TOP_Y]);
	});
});
