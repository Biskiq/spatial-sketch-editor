/**
 * G3 · main-thread adapter from the drawn World's materials to the opaque
 * surface response the worker integrator shades with.
 *
 * The Lambert share is D1's own admitted reflectance (`binding.ts`), entry for
 * entry, so the diffuse lobe G3 shades is the lobe D1 solved and the closure
 * matches it exactly. The specular lobe is r187's metallic-roughness model at
 * its uniform factors: `f0 = mix(0.04·specularIntensity·specularColor, colour,
 * metalness)`, GGX at the authored roughness. Emission is the decorative
 * `emissive × emissiveIntensity` the raster draws. Textured factors are read
 * at their uniform values and labelled `textured-shading`.
 */
import type { Material, MeshPhysicalMaterial } from 'three';
import type { participants } from '../skylight/participants';
import type { SurfaceShading } from '../optics/types';
import type { D1Settled } from '../skylight/bounce-d1';

type Entries = ReturnType<typeof participants>;
type Physical = Partial<
	Pick<
		MeshPhysicalMaterial,
		| 'color'
		| 'metalness'
		| 'roughness'
		| 'emissive'
		| 'emissiveIntensity'
		| 'specularIntensity'
		| 'specularColor'
		| 'map'
		| 'roughnessMap'
		| 'metalnessMap'
		| 'emissiveMap'
	>
>;

const round = (v: number) => Number(v.toPrecision(9));

export function surfaceShading(
	material: Material,
	rho: readonly [number, number, number],
): SurfaceShading {
	const m = material as Material & Physical;
	const labels: string[] = [];
	if (m.map || m.roughnessMap || m.metalnessMap || m.emissiveMap) labels.push('textured-shading');
	const metalness = Math.min(1, Math.max(0, m.metalness ?? 0));
	const roughness = Math.min(1, Math.max(0, m.roughness ?? 1));
	const colour = m.color ? [m.color.r, m.color.g, m.color.b] : [1, 1, 1];
	const si = m.specularIntensity ?? 1;
	const sc = m.specularColor
		? [m.specularColor.r, m.specularColor.g, m.specularColor.b]
		: [1, 1, 1];
	const f0 = [0, 1, 2].map((c) =>
		round(Math.min(1, 0.04 * si * sc[c]!) * (1 - metalness) + colour[c]! * metalness),
	) as [number, number, number];
	const e = m.emissive ? [m.emissive.r, m.emissive.g, m.emissive.b] : [0, 0, 0];
	const ei = m.emissiveIntensity ?? 1;
	return {
		rho: [rho[0], rho[1], rho[2]],
		f0,
		roughness: round(roughness),
		metalness: round(metalness),
		emission: e.map((v) => round(v * ei)) as [number, number, number],
		labels,
	};
}

/** The shading table by drawable (material uuid), from D1's settled reflectance. */
export function transportShading(
	entries: Entries,
	settled: D1Settled,
): { table: [string, SurfaceShading][]; key: string } {
	const rho = new Map(settled.reflectance);
	const table: [string, SurfaceShading][] = [];
	for (const { source } of entries)
		for (const material of source) {
			const entry = rho.get(material.uuid);
			table.push([material.uuid, surfaceShading(material, entry?.rho ?? [0, 0, 0])]);
		}
	return { table, key: JSON.stringify(table) };
}
