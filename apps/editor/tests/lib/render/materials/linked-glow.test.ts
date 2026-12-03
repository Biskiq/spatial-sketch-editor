/**
 * T2 P7 — linked Glow evaluation.
 *
 * The emitted value is computed once in linear light from the paired Point's
 * resolved colour and candela, then handed to the same standard material the
 * authored Glow uses. No extra light, texture, shader or pass exists, so these
 * witnesses pin the arithmetic, the ceiling, the zero case and the exact
 * linear value the constructor receives.
 */
import { describe, expect, it } from 'vitest';
import { Texture } from 'three/webgpu';
import {
	LINKED_GLOW_SCALE,
	linkedGlowEmission,
	srgbHexToLinear,
} from '$lib/render/materials/finish-glow';
import { createFinishMaterial } from '$lib/render/resources/finish-sampling';
import { materialKey } from '$lib/render/resources/material-descriptor';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';

function descriptor(overrides: Partial<StandardMaterialDescriptor> = {}): StandardMaterialDescriptor {
	return {
		kind: 'standard',
		color: '#c4b4a0',
		roughness: 0.6,
		metalness: 0.1,
		finish: {
			profile: 'pbr-glow/v1',
			entries: [
				{
					role: 'color',
					view: 'colour',
					uvSet: 0,
					origin: 'legacy',
					repeat: [1, 1],
					rotation: 0,
					offset: [0, 0],
				},
			],
			occlusionStrength: 1,
			normalScale: 1,
		},
		...overrides,
	};
}

describe('linked Glow — linear evaluation', () => {
	it('converts the canonical sRGB colour once', () => {
		expect(srgbHexToLinear('#ffffff')).toEqual([1, 1, 1]);
		expect(srgbHexToLinear('#000000')).toEqual([0, 0, 0]);
		const grey = srgbHexToLinear('#808080')[0]!;
		expect(grey).toBeCloseTo(0.2158605, 6);
	});

	it('applies the approved 0.35 · √(min(4, I/π)) factor', () => {
		const nominal = linkedGlowEmission('#ffffff', Math.PI);
		expect(nominal[0]).toBeCloseTo(LINKED_GLOW_SCALE, 12);
		expect(nominal[1]).toBeCloseTo(LINKED_GLOW_SCALE, 12);
		expect(nominal[2]).toBeCloseTo(LINKED_GLOW_SCALE, 12);
	});

	it('produces zero at zero intensity', () => {
		expect(linkedGlowEmission('#ffd9a0', 0)).toEqual([0, 0, 0]);
	});

	it('rises with intensity and saturates at the ceiling', () => {
		const stops = [1, 2, 4, 8, 16, 64].map((value) => linkedGlowEmission('#ffd9a0', value)[0]!);
		for (let index = 1; index < stops.length; index += 1) {
			expect(stops[index]!).toBeGreaterThanOrEqual(stops[index - 1]!);
		}
		const ceiling = linkedGlowEmission('#ffd9a0', 4 * Math.PI)[0]!;
		expect(linkedGlowEmission('#ffd9a0', 400)[0]!).toBeCloseTo(ceiling, 12);
	});

	it('keeps the emitter colour ratio in linear light', () => {
		const [r, g, b] = linkedGlowEmission('#ff0000', Math.PI);
		expect(r).toBeCloseTo(LINKED_GLOW_SCALE, 12);
		expect(g).toBe(0);
		expect(b).toBe(0);
	});
});

describe('linked Glow — descriptor and material', () => {
	it('keeps an unlinked key byte for byte', () => {
		expect(materialKey(descriptor())).toBe(
			materialKey({ ...descriptor(), emissiveLinear: undefined }),
		);
	});

	it('keeps the owner, not the emitted value, in the key', () => {
		const first = materialKey(
			descriptor({ glowKey: 'fixture:e', emissiveLinear: [0.1, 0.2, 0.3] }),
		);
		const second = materialKey(
			descriptor({ glowKey: 'fixture:e', emissiveLinear: [0.9, 0.8, 0.7] }),
		);
		// An emission edit is a uniform write on the surface that already exists.
		expect(first).toBe(second);
		expect(first).toContain('glow=fixture%3Ae');
		expect(first).not.toBe(materialKey(descriptor()));
	});

	it('sets the linear emission and leaves the authored intensity out of it', () => {
		const material = createFinishMaterial(
			descriptor({ emissiveLinear: [0.25, 0.5, 0.125], emissiveIntensity: 3 }),
			{ colour: new Texture() },
		);
		expect(material.emissive.r).toBeCloseTo(0.25, 12);
		expect(material.emissive.g).toBeCloseTo(0.5, 12);
		expect(material.emissive.b).toBeCloseTo(0.125, 12);
		expect(material.emissiveIntensity).toBe(1);
		material.dispose();
	});
});
