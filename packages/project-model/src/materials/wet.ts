import type { CraftBsdf, Rgb } from './craft-bsdf';
export type Wettable = {
	readonly uptake: number;
	readonly porous: boolean;
	readonly saturation?: number;
};
export function saturation(w: Wettable, precipitation: number, exposure: number) {
	return w.saturation ?? Math.min(1, Math.max(0, precipitation * exposure * w.uptake));
}
export function wetDiffuse(a: number, external: number, internal: number) {
	return ((1 - external) * (1 - internal) * a) / (1 - internal * a);
}
/** C2 dielectric coupling owns the outer transmission. Only the internal
 * series goes into its body. Conductors retain F0 under a film. */
export function wetBsdf(dry: CraftBsdf, recipe: Wettable, coverage: number): CraftBsdf {
	if (!coverage) return dry;
	const film = { roughness: 0.12, anisotropy: 0, swap: false };
	const covered: CraftBsdf =
		recipe.porous && !dry.base.some((b) => b.kind === 'conductor')
			? {
					base: dry.base.map((b) => {
						if (b.kind === 'conductor') return b;
						return {
							kind: 'dielectric',
							weight: b.weight,
							eta: 1.333,
							lobe: film,
							diffuse: b.diffuse.map((a) => wetDiffuse(a, 0, 0.5)) as unknown as Rgb,
						};
					}),
				}
			: { base: dry.base, coat: { weight: 1, roughness: film.roughness, eta: 1.333 } };
	return coverage === 1 ? covered : { ...dry, film: { coverage, covered } };
}
