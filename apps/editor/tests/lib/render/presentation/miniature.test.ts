/**
 * X2 · miniature material variant and artistic source helpers.
 *
 * The variant is derived from C1's metric plan and never mutates the authored
 * plan. At k = 1 (architectural) it returns the authored plan itself.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SOLID_WOOD_RECIPE } from '@portfolio/project-model/materials';
import { buildSolidWoodMaterialPlan } from '$lib/render/materials/solid-wood-plan';
import {
	artisticAreaAngularScale,
	miniatureLookScale,
	miniatureOf,
	miniatureSolidWoodPlan,
} from '$lib/render/presentation/miniature';

describe('X2 miniature helpers', () => {
	it('extracts the look-scale and artistic source departure from presentation records', () => {
		const miniature = {
			kind: 'miniature' as const,
			lookScale: 0.125,
			halo: 0.4,
			sourceAngularScale: { kind: 'artistic' as const, scale: 2 },
		};
		expect(miniatureOf(miniature)).toBe(miniature);
		expect(miniatureLookScale(miniature)).toBe(0.125);
		expect(artisticAreaAngularScale(miniature)).toBe(2);
		expect(miniatureOf(null)).toBeNull();
		expect(miniatureLookScale(null)).toBeNull();
		expect(artisticAreaAngularScale(null)).toBe(1);
	});

	it('scales perceived C1 detail and softens relief without editing the authored plan', () => {
		const plan = buildSolidWoodMaterialPlan({
			recipe: DEFAULT_SOLID_WOOD_RECIPE,
			memberKey: 'x2-variant',
			bevelShape: { kind: 'box', halfExtents: [0.3, 0.4, 0.5], center: [0, 0, 0] },
		});
		const before = JSON.stringify(plan);
		const variant = miniatureSolidWoodPlan(plan, 0.1);
		expect(JSON.stringify(plan)).toBe(before);
		expect(plan.presentationDetailScale).toBeUndefined();
		expect(variant.presentationDetailScale).toBe(0.1);
		expect(variant.grainNormalStrength).toBeCloseTo(plan.grainNormalStrength * (0.35 + 0.65 * 0.1), 12);
		expect(variant.bevelRadiusMeters).toBeGreaterThanOrEqual(plan.bevelRadiusMeters);
		expect(variant.bevelRadiusMeters).toBeLessThanOrEqual(0.4 * 0.3 + 1e-12);
		// Authored metric frame fields are carried through unchanged.
		expect(variant.invBasis).toEqual(plan.invBasis);
		expect(variant.originMeters).toEqual(plan.originMeters);
		expect(variant.metricScale).toEqual(plan.metricScale);
		// Architectural k = 1 returns the authored plan object itself.
		expect(miniatureSolidWoodPlan(plan, 1)).toBe(plan);
	});
});
