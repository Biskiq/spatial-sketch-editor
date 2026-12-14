/**
 * C2 · `craft-surface/v1` family admission: closed grammar, canonical identity,
 * role-specific refusals, override semantics, binding, frame planning, Library
 * transfer and the Resources version refusal that admitting a new persisted
 * profile requires.
 */
import { describe, expect, it } from 'vitest';
import {
	ADMITTED_MATERIAL_PROFILES,
	CRAFT_SURFACE_SPECIMENS,
	DEFAULT_CRAFT_SURFACE_RECIPE,
	DEFAULT_SOLID_WOOD_RECIPE,
	MATERIAL_CRAFT_SURFACE_CAPABILITY,
	MATERIAL_CRAFT_SURFACE_PROFILE,
	NEUTRAL_RECIPE,
	bindFinish,
	craftSurfaceRepresentativeSummary,
	clothAreaFractions,
	expectedMaterialLockCapability,
	finishAlignmentEligibility,
	isProceduralRecipe,
	materialFamily,
	materialFamilyCapability,
	readRecipe,
	readRecipeWithHash,
	resolveFinish,
	shippedImageIndex,
	type CraftSurfaceRecipe,
} from '../../src/materials';
import { composeFinishLibraryRecipe, readMaterialLibraryPayload } from '../../src/library';
import { applyFinishPatch } from '../../src/scene-planning/finish/patch';
import { RESOURCE_UNIT_FORMAT_VERSION } from '../../src/units';
import { validateResourcePayload } from '../../src/units/validate';

function clone(
	recipe: CraftSurfaceRecipe,
	mutate?: (draft: Record<string, unknown>) => void,
): Record<string, unknown> {
	const copy = JSON.parse(JSON.stringify(recipe)) as Record<string, unknown>;
	mutate?.(copy);
	return copy;
}

function issuesOf(input: unknown): [string, string][] {
	const read = readRecipe(input);
	return read.success ? [] : read.issues.map((issue) => [issue.code, issue.path]);
}

const native = {
	subject: 'stool',
	facts: {
		subject: 'stool',
		geometryRevision: 'rev-1',
		representation: 'native' as const,
		draws: [{ drawKey: 'main', uvSets: [], normalFrameSets: [] }],
	},
};

describe('C2 · craft-surface/v1 family admission', () => {
	it('is a closed family with its own lock capability', () => {
		expect(ADMITTED_MATERIAL_PROFILES).toContain(MATERIAL_CRAFT_SURFACE_PROFILE);
		expect(materialFamily(MATERIAL_CRAFT_SURFACE_PROFILE)).toBe('craft-surface');
		expect(materialFamily('craft-surface/v2')).toBeNull();
		expect(expectedMaterialLockCapability(MATERIAL_CRAFT_SURFACE_PROFILE)).toEqual(
			MATERIAL_CRAFT_SURFACE_CAPABILITY,
		);
		expect(materialFamilyCapability(MATERIAL_CRAFT_SURFACE_PROFILE)).toEqual(
			MATERIAL_CRAFT_SURFACE_CAPABILITY,
		);
	});

	it('reads the default and every specimen to an identical frozen canonical recipe', async () => {
		for (const recipe of [DEFAULT_CRAFT_SURFACE_RECIPE, ...Object.values(CRAFT_SURFACE_SPECIMENS)]) {
			const a = await readRecipeWithHash(recipe);
			const b = await readRecipeWithHash(clone(recipe as CraftSurfaceRecipe));
			expect(a.success, JSON.stringify(a)).toBe(true);
			if (!a.success || !b.success) throw new Error('expected success');
			expect(a.recipe).toEqual(recipe);
			expect(a.hash).toBe(b.hash);
			expect(Object.isFrozen(a.recipe)).toBe(true);
			expect(isProceduralRecipe(a.recipe)).toBe(true);
		}
	});

	it('pins the embedded wood by value: a different wood is a different definition', async () => {
		const walnut = await readRecipeWithHash(CRAFT_SURFACE_SPECIMENS.timber);
		const other = await readRecipeWithHash(
			clone(CRAFT_SURFACE_SPECIMENS.timber, (d) => {
				(d.substrate as { wood: { seed: number } }).wood.seed = 7;
			}),
		);
		if (!walnut.success || !other.success) throw new Error('expected success');
		expect(walnut.hash).not.toBe(other.hash);
	});

	it('refuses out-of-domain values at their own path', () => {
		expect(issuesOf(clone(DEFAULT_CRAFT_SURFACE_RECIPE, (d) => (d.anisotropy = 0.95)))).toContainEqual([
			'out-of-range',
			'$.anisotropy',
		]);
		expect(
			issuesOf(
				clone(DEFAULT_CRAFT_SURFACE_RECIPE, (d) => ((d.substrate as { ior: number }).ior = 2.5)),
			).map(([, path]) => path),
		).toContain('$.substrate.ior');
		expect(
			issuesOf(
				clone(CRAFT_SURFACE_SPECIMENS.textile, (d) => {
					(d.substrate as { pitchMeters: number[] }).pitchMeters = [0.0001, 0.002];
				}),
			).map(([, path]) => path),
		).toContain('$.substrate.pitchMeters[0]');
		expect(
			issuesOf(clone(CRAFT_SURFACE_SPECIMENS.ceramic, (d) => (d.coat = { weight: 0, roughness: 0.1 }))).map(
				([, path]) => path,
			),
		).toContain('$.coat.weight');
		expect(
			issuesOf(
				clone(CRAFT_SURFACE_SPECIMENS.textile, (d) => (d.sheen = { color: [0.3, 0.3, 0.3], roughness: 0.05 })),
			).map(([, path]) => path),
		).toContain('$.sheen.roughness');
		expect(
			issuesOf(
				clone(DEFAULT_CRAFT_SURFACE_RECIPE, (d) => {
					(d.frame as { tangential: number[] }).tangential = [1, 0, 0];
				}),
			).length,
		).toBeGreaterThan(0);
	});

	it('refuses role-specific keys outside their owning substrate', () => {
		const paths = (input: unknown) => issuesOf(input).map(([, path]) => path);
		// Sheen belongs to cloth; a coat never covers cloth.
		expect(
			paths(clone(DEFAULT_CRAFT_SURFACE_RECIPE, (d) => (d.sheen = { color: [0.3, 0.3, 0.3], roughness: 0.5 }))),
		).toContain('$.sheen');
		expect(
			paths(clone(CRAFT_SURFACE_SPECIMENS.textile, (d) => (d.coat = { weight: 0.5, roughness: 0.1 }))),
		).toContain('$.coat');
		// Timber owns frame, tangent and roughness through its wood source.
		for (const key of ['frame', 'tangent', 'roughness'] as const) {
			const value = DEFAULT_CRAFT_SURFACE_RECIPE[key];
			expect(paths(clone(CRAFT_SURFACE_SPECIMENS.timber, (d) => (d[key] = value)))).toContain(`$.${key}`);
		}
		// Non-timber substrates require them.
		expect(paths(clone(DEFAULT_CRAFT_SURFACE_RECIPE, (d) => delete d.roughness))).toContain('$.roughness');
		// Cloth's warp follows the fibre axis.
		expect(
			paths(clone(CRAFT_SURFACE_SPECIMENS.textile, (d) => (d.tangent = 'circumferential'))),
		).toContain('$.tangent');
		// Substrate keys of another kind are unknown.
		expect(
			paths(clone(DEFAULT_CRAFT_SURFACE_RECIPE, (d) => ((d.substrate as Record<string, unknown>).f0 = [1, 1, 1]))),
		).toContain('$.substrate.f0');
		// A nested wood's own issue reports under the substrate path.
		expect(
			paths(
				clone(CRAFT_SURFACE_SPECIMENS.timber, (d) => {
					(d.substrate as { wood: { ringSpacingMeters: number } }).wood.ringSpacingMeters = 0;
				}),
			),
		).toContain('$.substrate.wood.ringSpacingMeters');
		expect(
			paths(
				clone(CRAFT_SURFACE_SPECIMENS.timber, (d) => {
					(d.substrate as { wood: unknown }).wood = NEUTRAL_RECIPE;
				}),
			),
		).toContain('$.substrate.wood.profile');
	});

	it('refuses the previous Resources payload version', () => {
		expect(RESOURCE_UNIT_FORMAT_VERSION).toBe(12);
		const old = validateResourcePayload({ formatVersion: 9, resources: [] });
		expect(old.success).toBe(false);
		if (!old.success) expect(old.issues[0]?.code).toBe('unsupported_format_version');
	});
});

describe('C2 · craft-surface/v1 resolve, bind and transfer', () => {
	it('summarises each substrate for flat readers (metal is a conductor)', () => {
		expect(craftSurfaceRepresentativeSummary(CRAFT_SURFACE_SPECIMENS.brass).metalness).toBe(1);
		expect(craftSurfaceRepresentativeSummary(CRAFT_SURFACE_SPECIMENS.ceramic).metalness).toBe(0);
		const area = clothAreaFractions([0.9, 0.85]);
		expect(area.warp + area.weft + area.gap).toBeCloseTo(1, 12);
	});

	it('applies colour and roughness overrides to the owning substrate and refuses the rest', () => {
		const brass = resolveFinish(
			{ material: CRAFT_SURFACE_SPECIMENS.brass },
			{ color: '#c0c0c0', roughness: 0.1 },
			undefined,
			shippedImageIndex(),
		);
		expect(brass.issues).toEqual([]);
		if (brass.inputs?.profile !== MATERIAL_CRAFT_SURFACE_PROFILE) throw new Error('expected craft');
		expect(brass.inputs.metalness).toBe(1);
		expect(brass.inputs.craftSurface.roughness).toBe(0.1);
		const f0 = (brass.inputs.craftSurface.substrate as { f0: readonly number[] }).f0;
		expect(f0[0]).toBeCloseTo(0.527, 2);
		// Brushing direction and anisotropy are owned by the recipe, not the override.
		expect(brass.inputs.craftSurface.anisotropy).toBe(-0.75);

		const timber = resolveFinish(
			{ material: CRAFT_SURFACE_SPECIMENS.timber },
			{ roughness: 0.2 },
			undefined,
			shippedImageIndex(),
		);
		if (timber.inputs?.profile !== MATERIAL_CRAFT_SURFACE_PROFILE) throw new Error('expected craft');
		const wood = (timber.inputs.craftSurface.substrate as unknown as { wood: { roughness: number[] } }).wood;
		expect(wood.roughness).not.toEqual(DEFAULT_SOLID_WOOD_RECIPE.roughness);

		const refused = resolveFinish(
			{ material: CRAFT_SURFACE_SPECIMENS.ceramic },
			{ metalness: 1, normalScale: 2 },
			undefined,
			shippedImageIndex(),
		);
		expect(refused.issues.map((issue) => issue.path).sort()).toEqual([
			'$.overrides.metalness',
			'$.overrides.normalScale',
		]);
		const patch = applyFinishPatch(
			{ id: 'f', name: 'Glaze', base: { material: 'sha256-x' } },
			[{ field: 'metalness', op: 'set', value: 1 }],
			CRAFT_SURFACE_SPECIMENS.ceramic,
		);
		expect(patch.ok).toBe(false);
	});

	it('binds without UVs, refuses imported draws and P4 Align, and admits a 3D frame', () => {
		const resolution = resolveFinish(
			{ material: CRAFT_SURFACE_SPECIMENS.textile },
			undefined,
			undefined,
			shippedImageIndex(),
		);
		const bound = bindFinish(resolution, {
			...native,
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0.3, 0] },
		});
		expect(bound.issues).toEqual([]);
		expect(bound.bound?.profile).toBe(MATERIAL_CRAFT_SURFACE_PROFILE);
		const imported = bindFinish(resolution, {
			...native,
			facts: { ...native.facts, representation: 'imported' },
		});
		expect(imported.bound).toBeNull();
		expect(imported.issues[0]?.code).toBe('unsupported-representation');
		expect(finishAlignmentEligibility(CRAFT_SURFACE_SPECIMENS.textile, undefined).kind).toBe(
			'refused',
		);
	});

	it('captures the effective craft source into a strict Library payload', () => {
		const composed = composeFinishLibraryRecipe({
			name: 'Brushed brass',
			base: { material: CRAFT_SURFACE_SPECIMENS.brass },
			overrides: { roughness: 0.2 },
			imageIndex: shippedImageIndex(),
		});
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		expect(composed.images).toEqual([]);
		expect(composed.recipe.profile).toBe(MATERIAL_CRAFT_SURFACE_PROFILE);
		expect((composed.recipe as CraftSurfaceRecipe).roughness).toBe(0.2);
		expect(readMaterialLibraryPayload(composed.payload).success).toBe(true);
	});
});
