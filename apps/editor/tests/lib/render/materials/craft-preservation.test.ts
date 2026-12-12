/**
 * C2 · Existing looks are preserved through the production path.
 *
 * Every catalogue Finish (image-mapped Artwork-class surfaces, cutout, Glow and
 * solid wood) is resolved by `sceneFinishFor` across geometry and treatment and
 * its canonical material key is compared with the snapshot taken on main before
 * C2 (`__fixtures__/c2-preserved-keys.json`). A craft surface also carries a
 * linked Glow emission like every other standard Finish.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CRAFT_SURFACE_SPECIMENS } from '@portfolio/project-model/materials';
import { RESOURCE_UNIT_FORMAT_VERSION, SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { materials } from '$lib/content/materials';
import { sceneFinishFor, type LookSource } from '$lib/render/materials/scene-finish';
import { materialKey } from '$lib/render/resources/material-key';
import { createFinishMaterial } from '$lib/render/resources/finish-sampling';
import { buildCraftSurfaceMaterialPlan } from '$lib/render/materials/craft-surface-plan';

const SNAPSHOT = new URL('./__fixtures__/c2-preserved-keys.json', import.meta.url);

function catalogueKeys(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const treatment of [undefined, 'clay', 'flat-colour'] as const) {
		const doc = {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			materials: [],
			textures: [],
			entities: [],
			materialIndex: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				definitions: new Map(),
				definitionImages: new Map(),
			},
			environment: treatment === undefined ? {} : { treatment },
		} as unknown as LookSource;
		for (const material of materials) {
			for (const geometry of [
				{ kind: 'metric', uvMeters: [1, 1], surfaceMeters: [2, 1] },
				{ kind: 'legacy', uvSets: [0, 1], normalFrameSets: [0, 1] },
			] as const) {
				const look = sceneFinishFor(
					doc,
					{ materialInstanceId: null, fallbackCatalogueId: material.id },
					geometry,
					undefined,
					'native',
					undefined,
					{ memberKey: 'piece-1' },
				);
				out[`${material.id}|${geometry.kind}|${treatment ?? 'natural'}`] = materialKey(look.material);
			}
		}
	}
	return out;
}

describe('C2 · preservation of existing looks', () => {
	it('keeps every catalogue Finish key byte-identical to main', () => {
		const keys = catalogueKeys();
		if (process.env.C2_WRITE_KEYS === '1') writeFileSync(SNAPSHOT, `${JSON.stringify(keys, null, '\t')}\n`);
		const pinned = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Record<string, string>;
		expect(Object.keys(pinned).length).toBeGreaterThan(100);
		expect(keys).toEqual(pinned);
	});

	it('gives a craft surface the linked Glow emission of any standard Finish', () => {
		const material = createFinishMaterial({
			kind: 'standard',
			color: '#ffffff',
			roughness: 0.4,
			metalness: 0,
			craftSurface: buildCraftSurfaceMaterialPlan(CRAFT_SURFACE_SPECIMENS.ceramic),
			glowKey: 'fixture:craft',
			emissiveLinear: [0.25, 0.5, 0.125],
		});
		expect([material.emissive.r, material.emissive.g, material.emissive.b]).toEqual([0.25, 0.5, 0.125]);
		material.dispose();
	});
});
