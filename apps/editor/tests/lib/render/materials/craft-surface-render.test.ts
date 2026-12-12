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
import { interfaceTransmission, reflectanceOf } from '$lib/render/diffuse/reflectance';
import { evaluateCraftBsdf, type CraftBsdf } from '@portfolio/project-model/materials';
import { CLEARCOAT_FLUX_FRESNEL, GRAZING_POWER, GRAZING_SCALE } from '$lib/render/skylight/bounce-material';
import { runtimeLocalSurface } from '$lib/render/resources/reflection-material';
import type { MaterialDescriptor } from '$lib/render/resources/material-descriptor';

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

	it('reads a craft surface as roughness-mapped for local reflection on an imported remap, as on a standard one', async () => {
		const look = await lookFor(CRAFT_SURFACE_SPECIMENS.ceramic);
		const { kind: _kind, ...remap } = look.material as Extract<MaterialDescriptor, { kind: 'standard' }>;
		expect(remap.craftSurface).toBeDefined();
		const store = createMaterialStore();
		const lease = store.acquire(look.material);
		const imported: MaterialDescriptor = {
			kind: 'imported',
			asset: '/models/one.glb',
			mesh: 0,
			slot: 0,
			wireframe: false,
			remap,
		};
		expect(runtimeLocalSurface(look.material, lease.material)?.roughnessMapped).toBe(true);
		expect(runtimeLocalSurface(imported, lease.material)?.roughnessMapped).toBe(true);
		lease.release();
		store.dispose();
	});

	/**
	 * Declared losses of the uniform ceramic capture, measured rather than
	 * estimated: (1) D1's one ρ against LF6's per-light interface factor over the
	 * admitted ior range and r187's roughness range; (2) the capture lobe (r187
	 * playback) against the physical coated BSDF's diffuse flux.
	 */
	it('measures the D1 single-ρ spread and the ceramic capture against the physical BSDF', async () => {
		const lf6Keep = (f0: number, mu: number) => 1 - (f0 + (1 - f0) * GRAZING_SCALE * (1 - mu) ** GRAZING_POWER);
		const spread: Record<string, { min: number; max: number; at: string }> = {};
		for (const ior of [1.3, 1.5, 2.0]) {
			const f0 = ((ior - 1) / (ior + 1)) ** 2;
			const row = { min: Infinity, max: -Infinity, at: '' };
			for (let ri = 0; ri <= 20; ri += 1) {
				const r = 0.0525 + ((1 - 0.0525) * ri) / 20;
				const d1 = interfaceTransmission(f0, 1, r);
				for (let mi = 1; mi <= 100; mi += 1) {
					const ratio = d1 / lf6Keep(f0, mi / 100) - 1;
					if (ratio > row.max) Object.assign(row, { max: ratio, at: `r${r.toFixed(3)} μ${mi / 100}` });
					row.min = Math.min(row.min, ratio);
				}
			}
			spread[`ior${ior}`] = row;
		}
		console.log(`C2-METRIC d1.single-rho-spread ${JSON.stringify(spread)}`);
		expect(spread['ior1.5']!.max).toBeLessThan(0.05);
		expect(spread['ior2']!.max).toBeLessThan(0.095);

		const recipe = CRAFT_SURFACE_SPECIMENS.ceramic;
		const ior = (recipe.substrate as { ior: number }).ior;
		const f0 = ((ior - 1) / (ior + 1)) ** 2;
		const lobe = { roughness: recipe.roughness!, anisotropy: 0, swap: false };
		const coated = (diffuse: number): CraftBsdf => ({
			base: [{ kind: 'dielectric', weight: 1, diffuse: [diffuse, diffuse, diffuse], eta: ior, lobe }],
			coat: recipe.coat!,
		});
		const white = coated(1);
		const black = coated(0);
		// Diffuse flux per unit irradiance at incidence μ: ∫ f_d μo dωo, with f_d the
		// part of the coated BSDF that scales with the body colour.
		const physicalAt = (mu: number) => {
			const wi = [Math.sqrt(1 - mu * mu), 0, mu] as const;
			const n = 128;
			let flux = 0;
			for (let a = 0; a < n; a += 1) {
				const u = (a + 0.5) / n;
				const sinT = Math.sqrt(u);
				const cosT = Math.sqrt(1 - u);
				for (let b = 0; b < n; b += 1) {
					const phi = ((b + 0.5) / n) * 2 * Math.PI;
					const wo = [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT] as const;
					flux += evaluateCraftBsdf(white, wi, wo)[1] - evaluateCraftBsdf(black, wi, wo)[1];
				}
			}
			return (flux * Math.PI) / (n * n);
		};
		const captureAt = (mu: number) => lf6Keep(f0, mu) * (1 - recipe.coat!.weight * CLEARCOAT_FLUX_FRESNEL);
		const directional: [number, number][] = [];
		let physicalFlux = 0;
		let captureFlux = 0;
		const nodes = 24;
		for (let k = 0; k < nodes; k += 1) {
			// Yield between quadratures so the vitest worker's RPC heartbeat runs.
			await new Promise((resolve) => setTimeout(resolve, 0));
			const mu = (k + 0.5) / nodes;
			const physical = physicalAt(mu);
			const capture = captureAt(mu);
			directional.push([Number(mu.toFixed(3)), capture / physical - 1]);
			// Uniform-radiance (hemispherical) weighting 2μ dμ.
			physicalFlux += (2 * mu * physical) / nodes;
			captureFlux += (2 * mu * capture) / nodes;
		}
		const hemispherical = captureFlux / physicalFlux - 1;
		const normal = captureAt(1) / physicalAt(1) - 1;
		console.log(
			`C2-METRIC capture.coated-ceramic-vs-physical ${JSON.stringify({ hemispherical, normal, directional })}`,
		);
		// The capture is r187 playback, not the physical layering: it keeps more
		// diffuse flux, overall by a bounded margin and most at grazing incidence.
		expect(hemispherical).toBeGreaterThan(0);
		expect(hemispherical).toBeLessThan(0.13);
	}, 60000);
});
