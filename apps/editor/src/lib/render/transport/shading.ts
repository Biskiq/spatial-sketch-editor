/**
 * G3 · main-thread adapter from the drawn World's materials to the opaque
 * surface response the worker integrator shades with.
 *
 * The Lambert share is D1's own admitted reflectance (`binding.ts`), entry for
 * entry, so the diffuse lobe G3 shades is the lobe D1 solved and the closure
 * matches it exactly. The specular lobe reads r187's metallic-roughness and
 * C2 physical layers (clearcoat, sheen, anisotropy, IOR) at their authored
 * factors. Spatially varying textures and procedural C1/C2 fields without a
 * worker spatial evaluator are explicitly labelled as approximate rather than
 * qualified.
 */
import type { Color, Material, MeshPhysicalMaterial } from 'three';
import type { participants } from '../skylight/participants';
import type { SurfaceShading, WetFilmShading } from '../optics/types';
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
		| 'ior'
		| 'clearcoat'
		| 'clearcoatRoughness'
		| 'sheen'
		| 'sheenColor'
		| 'sheenRoughness'
		| 'anisotropy'
		| 'map'
		| 'roughnessMap'
		| 'metalnessMap'
		| 'emissiveMap'
		| 'clearcoatMap'
		| 'clearcoatRoughnessMap'
		| 'sheenColorMap'
		| 'sheenRoughnessMap'
		| 'anisotropyMap'
		| 'normalMap'
	>
> & {
	userData?: {
		craftSurfaceProfile?: string;
		craftSubstrate?: string;
		solidWoodProfile?: string;
		dryClearcoat?: number;
		wetFilm?: unknown;
	};
};

const WET_INTERNAL_DIFFUSE = 0.5;
const WET_EXTERNAL_DIFFUSE = 0;
const WET_FILM_ETA = 1.333;
const WET_FILM_ROUGHNESS = 0.12;

/** Read optional C2 wet-film metadata; invalid input is ignored (dry fallback). */
function wetFilmOf(raw: unknown): WetFilmShading | undefined {
	if (raw === null || typeof raw !== 'object') return undefined;
	const candidate = raw as Record<string, unknown>;
	const coverage = candidate.coverage;
	const porous = candidate.porous;
	if (typeof coverage !== 'number' || !Number.isFinite(coverage) || coverage <= 0 || coverage > 1)
		return undefined;
	if (typeof porous !== 'boolean') return undefined;
	if (candidate.internalDiffuse !== WET_INTERNAL_DIFFUSE) return undefined;
	if (candidate.externalDiffuse !== WET_EXTERNAL_DIFFUSE) return undefined;
	if (candidate.filmEta !== WET_FILM_ETA) return undefined;
	if (candidate.filmRoughness !== WET_FILM_ROUGHNESS) return undefined;
	return {
		coverage,
		porous,
		internalDiffuse: WET_INTERNAL_DIFFUSE,
		externalDiffuse: WET_EXTERNAL_DIFFUSE,
		filmEta: WET_FILM_ETA,
		filmRoughness: WET_FILM_ROUGHNESS,
	};
}

const round = (v: number) => Number(v.toPrecision(9));
const rgbOf = (
	c: Color | undefined,
	fallback: [number, number, number],
): [number, number, number] => (c ? [c.r, c.g, c.b] : fallback);

export function surfaceShading(
	material: Material,
	rho: readonly [number, number, number],
): SurfaceShading {
	const m = material as Material & Physical;
	const labels: string[] = [];
	if (
		m.map ||
		m.roughnessMap ||
		m.metalnessMap ||
		m.emissiveMap ||
		m.clearcoatMap ||
		m.clearcoatRoughnessMap ||
		m.sheenColorMap ||
		m.sheenRoughnessMap ||
		m.anisotropyMap ||
		m.normalMap
	)
		labels.push('textured-shading-approximate');
	const substrate = m.userData?.craftSubstrate;
	if (m.userData?.solidWoodProfile || substrate === 'timber' || substrate === 'cloth')
		labels.push('procedural-shading-approximate');
	const metalness = Math.min(1, Math.max(0, m.metalness ?? 0));
	const roughness = Math.min(1, Math.max(0, m.roughness ?? 1));
	const colour = rgbOf(m.color, [1, 1, 1]);
	const ior =
		typeof m.ior === 'number' && Number.isFinite(m.ior) && m.ior >= 1 ? round(m.ior) : undefined;
	const f0Dielectric = ior !== undefined ? ((ior - 1) / (ior + 1)) ** 2 : 0.04;
	const si = m.specularIntensity ?? 1;
	const sc = rgbOf(m.specularColor, [1, 1, 1]);
	const f0 = [0, 1, 2].map((c) =>
		round(Math.min(1, f0Dielectric * si * sc[c]!) * (1 - metalness) + colour[c]! * metalness),
	) as [number, number, number];
	const e = rgbOf(m.emissive, [0, 0, 0]);
	const ei = m.emissiveIntensity ?? 1;
	const clearcoatRaw =
		typeof m.userData?.dryClearcoat === 'number' ? m.userData.dryClearcoat : (m.clearcoat ?? 0);
	const clearcoat = clearcoatRaw > 0 ? round(Math.min(1, clearcoatRaw)) : undefined;
	const clearcoatRoughness =
		clearcoat !== undefined
			? round(Math.min(1, Math.max(0, m.clearcoatRoughness ?? 0)))
			: undefined;
	const sheenWeight = Math.min(1, Math.max(0, m.sheen ?? 0));
	const sheenColor = rgbOf(m.sheenColor, [1, 1, 1]);
	const sheen =
		sheenWeight > 0
			? ([
					round(sheenWeight * sheenColor[0]),
					round(sheenWeight * sheenColor[1]),
					round(sheenWeight * sheenColor[2]),
				] as [number, number, number])
			: undefined;
	const sheenRoughness =
		sheen !== undefined ? round(Math.min(1, Math.max(0, m.sheenRoughness ?? 1))) : undefined;
	const anisotropy =
		typeof m.anisotropy === 'number' && Math.abs(m.anisotropy) > 1e-4
			? round(Math.min(0.99, Math.abs(m.anisotropy)))
			: undefined;
	const wetFilm = wetFilmOf(m.userData?.wetFilm);
	if (m.userData?.wetFilm !== undefined && wetFilm === undefined)
		labels.push('wet-film-metadata-invalid');
	return {
		rho: [rho[0], rho[1], rho[2]],
		f0,
		roughness: round(roughness),
		metalness: round(metalness),
		...(ior !== undefined ? { ior } : {}),
		...(anisotropy !== undefined ? { anisotropy } : {}),
		...(clearcoat !== undefined ? { clearcoat, clearcoatRoughness } : {}),
		...(sheen !== undefined ? { sheen, sheenRoughness } : {}),
		...(wetFilm !== undefined ? { wetFilm } : {}),
		emission: e.map((v) => round(v * ei)) as [number, number, number],
		labels,
	};
}

export type TransportShading = { table: [string, SurfaceShading][]; key: string };

export type TransportShadingMemoStats = {
	readonly builds: number;
	readonly reuses: number;
	readonly key: string | null;
};

export type TransportShadingMemo = ((
	entries: Entries,
	settled: Pick<D1Settled, 'reflectance'> & { readonly serial?: number },
) => TransportShading) & { stats(): TransportShadingMemoStats };

/** The shading table by drawable (material uuid), from D1's settled reflectance. */
export function transportShading(
	entries: Entries,
	settled: Pick<D1Settled, 'reflectance'>,
): TransportShading {
	const rho = new Map(settled.reflectance);
	const table: [string, SurfaceShading][] = [];
	const seen = new Set<string>();
	for (const { source } of entries)
		for (const material of source) {
			if (seen.has(material.uuid)) continue;
			seen.add(material.uuid);
			const entry = rho.get(material.uuid);
			table.push([material.uuid, surfaceShading(material, entry?.rho ?? [0, 0, 0])]);
		}
	return { table, key: JSON.stringify(table) };
}

/**
 * Everything `surfaceShading` reads, so a material edit changes the memo key
 * without recomputing the full response table or its JSON key every frame.
 */
function materialRevision(material: Material, rho: readonly number[]): string {
	const m = material as Material & Physical;
	const ior =
		typeof m.ior === 'number' && Number.isFinite(m.ior) && m.ior >= 1 ? round(m.ior) : null;
	const wetRaw = m.userData?.wetFilm;
	const wet = wetFilmOf(wetRaw);
	const wetKey = wet ? JSON.stringify(wet) : wetRaw !== undefined ? 'invalid' : null;
	return JSON.stringify([
		material.uuid,
		material.type,
		Boolean(
			m.map ||
				m.roughnessMap ||
				m.metalnessMap ||
				m.emissiveMap ||
				m.clearcoatMap ||
				m.clearcoatRoughnessMap ||
				m.sheenColorMap ||
				m.sheenRoughnessMap ||
				m.anisotropyMap ||
				m.normalMap,
		),
		m.userData?.craftSubstrate ?? null,
		m.userData?.solidWoodProfile ?? null,
		m.userData?.dryClearcoat ?? null,
		wetKey,
		rho[0],
		rho[1],
		rho[2],
		m.metalness ?? null,
		m.roughness ?? null,
		rgbOf(m.color, [1, 1, 1]),
		ior,
		m.specularIntensity ?? null,
		rgbOf(m.specularColor, [1, 1, 1]),
		rgbOf(m.emissive, [0, 0, 0]),
		m.emissiveIntensity ?? null,
		m.clearcoat ?? null,
		m.clearcoatRoughness ?? null,
		m.sheen ?? null,
		rgbOf(m.sheenColor, [1, 1, 1]),
		m.sheenRoughness ?? null,
		m.anisotropy ?? null,
	]);
}

/** Memoizes the shared transport shading table by roots/material revision and D1 serial/reflectance. */
export function createTransportShadingMemo(maxEntries = 8): TransportShadingMemo {
	const cache = new Map<string, TransportShading>();
	let builds = 0;
	let reuses = 0;
	let lastKey: string | null = null;
	const memo = ((
		entries: Entries,
		settled: Pick<D1Settled, 'reflectance'> & { readonly serial?: number },
	): TransportShading => {
		const rho = new Map(settled.reflectance);
		const seen = new Set<string>();
		const revisions: string[] = [];
		for (const { source } of entries)
			for (const material of source) {
				if (seen.has(material.uuid)) continue;
				seen.add(material.uuid);
				const entry = rho.get(material.uuid);
				revisions.push(materialRevision(material, entry?.rho ?? [0, 0, 0]));
			}
		const key = `${settled.serial ?? ''}\u0000${revisions.join('|')}`;
		const cached = cache.get(key);
		lastKey = key;
		if (cached) {
			reuses += 1;
			return cached;
		}
		const value = transportShading(entries, settled);
		builds += 1;
		cache.set(key, value);
		if (cache.size > maxEntries) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		return value;
	}) as TransportShadingMemo;
	memo.stats = () => ({ builds, reuses, key: lastKey });
	return memo;
}
