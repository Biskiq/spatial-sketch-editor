import { expect, it } from 'vitest';
import {
	CRAFT_SURFACE_SPECIMENS,
	evaluateCraftBsdf,
	evaluateCraftPoint,
	resolveMaterialFrame,
	type CraftBsdf,
	type CraftSurfaceRecipe,
} from '@portfolio/project-model/materials';
import { buildCraftSurfaceMaterialPlan } from '$lib/render/materials/craft-surface-plan';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { admittedReflectance } from '$lib/render/diffuse/binding';

/** Independent wet-material integration. The transport's fully wet ρ is
 * integrated from the raster's wet parameter set; the physical side is the
 * C2 wet BSDF, integrated by its own hemispherical quadrature. Each state is
 * compared absolutely; the dry D1 single-ρ spread is C2's measured limit. */
const point = (recipe: CraftSurfaceRecipe) =>
	evaluateCraftPoint({
		recipe,
		frame: resolveMaterialFrame(recipe.frame!, undefined),
		position: [0, 0, 0],
		normal: [0, 0, 1],
		dPdx: [1e-3, 0, 0],
		dPdy: [0, 1e-3, 0],
	}).bsdf;
const bodyless = (b: CraftBsdf): CraftBsdf => {
	const strip = (base: CraftBsdf['base']) =>
		base.map((c) => (c.kind === 'dielectric' ? { ...c, diffuse: [0, 0, 0] as const } : c));
	return {
		...b,
		base: strip(b.base),
		...(b.film ? { film: { ...b.film, covered: { ...b.film.covered, base: strip(b.film.covered.base) } } } : {}),
	};
};
/** White-sky diffuse albedo: ∫ 2μi dμi ∫ f_body μo dωo, per channel. */
function physicalBody(bsdf: CraftBsdf, n = 40, nodes = 12) {
	const empty = bodyless(bsdf);
	const sum = [0, 0, 0];
	for (let k = 0; k < nodes; k++) {
		const mu = Math.sqrt((k + 0.5) / nodes);
		const wi = [Math.sqrt(1 - mu * mu), 0, mu] as const;
		for (let a = 0; a < n; a++)
			for (let b = 0; b < n; b++) {
				const u = (a + 0.5) / n,
					phi = ((b + 0.5) / n) * 2 * Math.PI,
					s = Math.sqrt(u),
					wo = [s * Math.cos(phi), s * Math.sin(phi), Math.sqrt(1 - u)] as const;
				const full = evaluateCraftBsdf(bsdf, wi, wo),
					spec = evaluateCraftBsdf(empty, wi, wo);
				for (let c = 0; c < 3; c++) sum[c]! += (Math.PI * (full[c]! - spec[c]!)) / (n * n * nodes);
			}
	}
	return sum;
}

it('integrates the wet body independently of the dry ρ and matches the C2 wet BSDF', async () => {
	const store = createMaterialStore();
	const rows: Record<string, unknown> = {};
	let worstWet = 0,
		worstDry = 0;
	for (const [name, porous] of [
		['ceramic', true],
		['ceramic', false],
		['brass', false],
	] as const) {
		const base = CRAFT_SURFACE_SPECIMENS[name];
		const recipe = (saturation: number) => ({ ...base, wettable: { saturation, uptake: 1, porous } });
		const plan = buildCraftSurfaceMaterialPlan(recipe(1));
		const lease = store.acquire({
			kind: 'standard',
			color: '#ffffff',
			roughness: plan.roughness,
			metalness: name === 'brass' ? 1 : 0,
			craftSurface: plan,
		});
		const entry = admittedReflectance(lease.material);
		lease.release();
		const dry = physicalBody(point(recipe(0))),
			wet = physicalBody(point(recipe(1)));
		const transport = entry.wetRho!;
		const rel = (a: number, b: number) => (b > 1e-6 ? a / b - 1 : 0);
		const wetError = [0, 1, 2].map((c) => rel(transport[c]!, wet[c]!)),
			dryError = [0, 1, 2].map((c) => rel(entry.rho[c]!, dry[c]!));
		const key = `${name}.${porous ? 'porous' : 'impermeable'}`;
		rows[key] = { dryRho: entry.rho, wetRho: transport, physicalDry: dry, physicalWet: wet, wetError, dryError };
		worstWet = Math.max(worstWet, ...wetError.map(Math.abs));
		worstDry = Math.max(worstDry, ...dryError.map(Math.abs));
		expect(entry.wet).toBeDefined();
		if (name === 'brass') expect(transport).toEqual([0, 0, 0]);
		else if (porous) transport.forEach((v, c) => expect(v).toBeLessThan(entry.rho[c]!));
		// No fictitious pore darkening: an impermeable body loses only the coat's flux Fresnel.
		else transport.forEach((v, c) => expect(v / entry.rho[c]!).toBeGreaterThan(0.94));
	}
	store.dispose();
	console.log(`E2-METRIC wet.integration ${JSON.stringify({ worstWet, worstDry, rows })}`);
	// The wet body is integrated independently and lands on the C2 wet BSDF; the
	// dry side keeps C2's declared coated-ceramic capture spread (< 0.13).
	expect(worstWet).toBeLessThan(0.05);
	expect(worstDry).toBeLessThan(0.13);
}, 120_000);
