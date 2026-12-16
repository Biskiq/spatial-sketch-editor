/**
 * X2 · production Scene finish integration of the miniature material variant.
 *
 * The authored Scene document and material source stay untouched; only the
 * derived render descriptor (and its material key) changes while the miniature
 * presentation is accepted with no inspection treatment.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SOLID_WOOD_RECIPE, recipeHash } from '@portfolio/project-model/materials';
import { RESOURCE_UNIT_FORMAT_VERSION, SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { sceneFinishFor, type LookSource } from '$lib/render/materials/scene-finish';
import { materialKey } from '$lib/render/resources/material-key';
import { createMaterialStore } from '$lib/render/resources/material-store';

async function documentWith(environment: Record<string, unknown>): Promise<LookSource> {
	const hash = await recipeHash(DEFAULT_SOLID_WOOD_RECIPE);
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		palette: [],
		materials: [{ id: 'fin-wood', name: 'Walnut', base: { material: hash } }],
		textures: [],
		entities: [],
		materialIndex: {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
			definitionImages: new Map([[hash, []]]),
		},
		environment,
	} as unknown as LookSource;
}

const TARGET = { materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' } as const;
const METRIC = { kind: 'metric' as const, uvMeters: [1, 1] as const, surfaceMeters: [1, 1] as const };

describe('X2 miniature material variant through sceneFinishFor', () => {
	it('derives a distinct C1 plan and material key, while Treatment and k = 1 keep the authored plan', async () => {
		const physical = await documentWith({});
		const bytes = JSON.stringify(physical);
		const base = sceneFinishFor(physical, TARGET, METRIC);
		expect(base.issues).toEqual([]);
		expect(base.material.solidWood).toBeDefined();
		expect(base.material.solidWood!.presentationDetailScale).toBeUndefined();

		const miniature = await documentWith({
			presentation: {
				kind: 'miniature',
				lookScale: 0.1,
				aperture: 2.8,
				halo: 0.3,
				sourceAngularScale: { kind: 'artistic', scale: 1.8 },
			},
		});
		const miniatureBytes = JSON.stringify(miniature);
		const variant = sceneFinishFor(miniature, TARGET, METRIC);
		expect(variant.issues).toEqual([]);
		expect(JSON.stringify(miniature)).toBe(miniatureBytes);
		expect(variant.material.solidWood!.presentationDetailScale).toBe(0.1);
		expect(variant.material.solidWood!.grainNormalStrength).toBeCloseTo(
			base.material.solidWood!.grainNormalStrength * (0.35 + 0.65 * 0.1),
			12,
		);
		expect(materialKey(variant.material)).not.toBe(materialKey(base.material));

		// k = 1 (architectural scale) leaves the C1 plan untouched.
		const architectural = await documentWith({
			presentation: { kind: 'miniature', lookScale: 1, aperture: 0, halo: 0 },
		});
		const architecturalLook = sceneFinishFor(architectural, TARGET, METRIC);
		expect(architecturalLook.material.solidWood).toEqual(base.material.solidWood);
		expect(materialKey(architecturalLook.material)).toBe(materialKey(base.material));

		// An inspection treatment wins: no miniature variant.
		const clay = await documentWith({
			treatment: 'clay',
			presentation: { kind: 'miniature', lookScale: 0.1, aperture: 2.8, halo: 0.3 },
		});
		expect(sceneFinishFor(clay, TARGET, METRIC).material.solidWood).toBeUndefined();

		// The material store realizes the derived plan on the renderer path.
		const store = createMaterialStore();
		const lease = store.acquire(variant.material);
		expect(lease.material).toBeDefined();
		lease.release();
		store.dispose();
		// The authored LookSource was never mutated by the variant.
		expect(JSON.stringify(physical)).toBe(bytes);
	});
});
