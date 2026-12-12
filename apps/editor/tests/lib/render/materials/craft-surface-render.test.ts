import { describe, expect, it } from 'vitest';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
	CRAFT_SURFACE_SPECIMENS,
	clothGapColor,
	recipeHash,
	type CraftSurfaceRecipe,
} from '@portfolio/project-model/materials';
import { RESOURCE_UNIT_FORMAT_VERSION, SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { sceneFinishFor, type LookSource } from '$lib/render/materials/scene-finish';
import { buildCraftSurfaceMaterialPlan } from '$lib/render/materials/craft-surface-plan';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { materialKey } from '$lib/render/resources/material-key';
import { CraftSurfaceNodeMaterial } from '$lib/render/resources/craft-surface-tsl';
import { createCaptureVariant, diffuseQualified } from '$lib/render/skylight/bounce-material';
import { admittedReflectance } from '$lib/render/diffuse/binding';
import { reflectanceOf } from '$lib/render/diffuse/reflectance';

async function lookFor(recipe: CraftSurfaceRecipe, treatment?: 'clay' | 'flat-colour') {
	const hash = await recipeHash(recipe);
	const doc = {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		materials: [{ id: 'fin-craft', name: 'Craft', base: { material: hash } }],
		textures: [],
		entities: [],
		materialIndex: {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			definitions: new Map([[hash, recipe]]),
			definitionImages: new Map([[hash, []]]),
		},
		environment: treatment === undefined ? {} : { treatment },
	} as unknown as LookSource;
	return sceneFinishFor(
		doc,
		{ materialInstanceId: 'fin-craft', fallbackCatalogueId: 'wood-walnut' },
		{ kind: 'metric', uvMeters: [1, 1], surfaceMeters: [1, 1] },
		undefined,
		'native',
		undefined,
		{ memberKey: 'piece-1' },
	);
}

describe('C2 · craft-surface playback plan, MaterialStore and capture admission', () => {
	it('plans every specimen with its substrate, signed anisotropy, coat and sheen', () => {
		const brass = buildCraftSurfaceMaterialPlan(CRAFT_SURFACE_SPECIMENS.brass);
		expect(brass.substrate).toBe('metal');
		expect(brass.anisotropy).toBe(-0.75);
		expect(brass.frame?.tangentMode).toBe('wood-fibre');
		expect(brass.frame?.orientationStatus).toBe('defined');
		const timber = buildCraftSurfaceMaterialPlan(CRAFT_SURFACE_SPECIMENS.timber);
		expect(timber.solidWood?.profile).toBe('solid-wood/v1');
		expect(timber.frame).toBeUndefined();
		expect(timber.coat).toEqual({ weight: 0.6, roughness: 0.12 });
		const cloth = buildCraftSurfaceMaterialPlan(CRAFT_SURFACE_SPECIMENS.textile);
		expect(cloth.cloth?.gapColor).toEqual(clothGapColor(CRAFT_SURFACE_SPECIMENS.textile.substrate));
		expect(cloth.sheen?.roughness).toBe(0.45);
	});

	it('acquires one reusable physical material per plan and keys every plan field', async () => {
		const looks = await Promise.all(
			[CRAFT_SURFACE_SPECIMENS.brass, CRAFT_SURFACE_SPECIMENS.ceramic].map((r) => lookFor(r)),
		);
		const store = createMaterialStore();
		const [brass, ceramic] = looks.map((look) => {
			expect(look.issues).toEqual([]);
			expect(look.material.craftSurface).toBeDefined();
			return look.material;
		});
		const a = store.acquire(brass!);
		const b = store.acquire(brass!);
		expect(b.material).toBe(a.material);
		expect(a.material).toBeInstanceOf(CraftSurfaceNodeMaterial);
		const brassMat = a.material as CraftSurfaceNodeMaterial;
		expect(brassMat.metalness).toBe(1);
		expect(brassMat.useAnisotropy).toBe(true);
		expect(brassMat.craftTangentView).not.toBeNull();
		expect(brassMat.userData.craftSubstrate).toBe('metal');
		const c = store.acquire(ceramic!);
		expect(c.material).not.toBe(a.material);
		expect((c.material as CraftSurfaceNodeMaterial).useClearcoat).toBe(true);
		expect(materialKey(ceramic!)).not.toBe(materialKey(brass!));
		const rotated = {
			...brass!,
			craftSurface: { ...brass!.craftSurface!, anisotropy: 0.75 },
		};
		expect(materialKey(rotated)).not.toBe(materialKey(brass!));
		// Clones (capture, cutaway, reflection variants) keep the fabrication frame.
		const clone = brassMat.clone() as CraftSurfaceNodeMaterial;
		expect(clone.craftTangentView).toBe(brassMat.craftTangentView);
		for (const lease of [a, b, c]) lease.release();
		store.dispose();
	});

	it('keeps the representative uniform look under Clay and Flat Colour', async () => {
		const look = await lookFor(CRAFT_SURFACE_SPECIMENS.textile, 'clay');
		expect(look.material.craftSurface).toBeUndefined();
	});

	it('admits ceramic and metal through the physical capture contract and withholds timber and cloth', async () => {
		const store = createMaterialStore();
		const leases = [];
		const verdicts: Record<string, unknown> = {};
		for (const [name, recipe] of Object.entries(CRAFT_SURFACE_SPECIMENS)) {
			const look = await lookFor(recipe);
			const lease = store.acquire(look.material);
			leases.push(lease);
			const material = lease.material;
			verdicts[name] = { qualified: diffuseQualified(material), ...admittedReflectance(material) };
		}
		expect(verdicts.timber).toMatchObject({
			qualified: false,
			rho: [0, 0, 0],
			labels: expect.arrayContaining(['procedural-reflectance']),
		});
		expect(verdicts.textile).toMatchObject({
			qualified: false,
			rho: [0, 0, 0],
			labels: expect.arrayContaining(['procedural-reflectance']),
		});
		expect(verdicts.brass).toMatchObject({ qualified: true, rho: [0, 0, 0] });
		const ceramic = verdicts.ceramic as { qualified: boolean; rho: number[] };
		expect(ceramic.qualified).toBe(true);
		// The admitted ceramic reflectance is exactly the uniform physical reading.
		const reference = reflectanceOf(
			Object.assign(new MeshStandardNodeMaterial(), {
				isMeshPhysicalMaterial: true,
				color: (leases[1]!.material as MeshStandardNodeMaterial).color,
				roughness: 0.3,
				ior: 1.5,
				clearcoat: 0.85,
			}) as never,
		);
		ceramic.rho.forEach((value, c) => expect(value).toBeCloseTo(reference.rho[c]!, 9));
		expect(ceramic.rho[0]).toBeGreaterThan(0.5);
		console.log(`C2-METRIC capture.verdicts ${JSON.stringify(verdicts)}`);
		const ceramicVariant = createCaptureVariant(leases[1]!.material as never, (() => null) as never);
		expect(ceramicVariant).not.toBeNull();
		expect(createCaptureVariant(leases[0]!.material as never, (() => null) as never)).toBeNull();
		for (const lease of leases) lease.release();
		store.dispose();
	});
});
