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
import { drawableIdOf } from '../optics/drawable-id';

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
	// A Lambert display material has no interface lobe, so it transports none.
	const lambert = (m as { isMeshLambertMaterial?: boolean }).isMeshLambertMaterial === true;
	const f0Dielectric = lambert ? 0 : ior !== undefined ? ((ior - 1) / (ior + 1)) ** 2 : 0.04;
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
			if (seen.has(drawableIdOf(material))) continue;
			seen.add(drawableIdOf(material));
			const entry = rho.get(drawableIdOf(material));
			table.push([drawableIdOf(material), surfaceShading(material, entry?.rho ?? [0, 0, 0])]);
		}
	return { table, key: JSON.stringify(table) };
}

const shadingNumberBits = new Float64Array(1);
const shadingNumberWords = new Uint32Array(shadingNumberBits.buffer);
const WHITE_RGB: readonly [number, number, number] = [1, 1, 1];
const BLACK_RGB: readonly [number, number, number] = [0, 0, 0];
const ZERO_RHO: readonly number[] = [0, 0, 0];
type ShadingDigest = { a: number; b: number };

function shadeInt(digest: ShadingDigest, value: number): void {
	digest.a = Math.imul(digest.a ^ (value | 0), 0x01000193);
	digest.b = Math.imul(digest.b ^ (value | 0), 0x85ebca6b);
}

function shadeNumber(digest: ShadingDigest, value: number): void {
	shadingNumberBits[0] = value;
	shadeInt(digest, shadingNumberWords[0]!);
	shadeInt(digest, shadingNumberWords[1]!);
}

function shadeString(digest: ShadingDigest, value: string): void {
	shadeInt(digest, value.length);
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		digest.a = Math.imul(digest.a ^ code, 0x01000193);
		digest.b = Math.imul(digest.b ^ code, 0x85ebca6b);
	}
}

function shadeTag(digest: ShadingDigest, tag: number): void {
	shadeInt(digest, tag);
}

function shadeOptionalString(digest: ShadingDigest, value: string | null | undefined): void {
	if (value === null || value === undefined) {
		shadeTag(digest, 0);
		return;
	}
	shadeTag(digest, 1);
	shadeString(digest, value);
}

function shadeNullableNumber(digest: ShadingDigest, value: number | null | undefined): void {
	if (value === null || value === undefined) {
		shadeTag(digest, 0);
		return;
	}
	shadeTag(digest, 1);
	shadeNumber(digest, value);
}

function shadeColor(
	digest: ShadingDigest,
	color: Color | undefined,
	fallback: readonly [number, number, number],
): void {
	shadeNumber(digest, color ? color.r : fallback[0]);
	shadeNumber(digest, color ? color.g : fallback[1]);
	shadeNumber(digest, color ? color.b : fallback[2]);
}

/**
 * Everything `surfaceShading` reads, mixed into a fixed-size digest without
 * per-material JSON strings or array allocations so memo hits stay cheap.
 */
function digestMaterial(digest: ShadingDigest, material: Material, rho: readonly number[]): void {
	const m = material as Material & Physical;
	shadeString(digest, drawableIdOf(material));
	shadeString(digest, material.type);
	shadeInt(
		digest,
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
			? 1
			: 0,
	);
	shadeOptionalString(digest, m.userData?.craftSubstrate);
	shadeOptionalString(digest, m.userData?.solidWoodProfile);
	shadeNullableNumber(digest, m.userData?.dryClearcoat);
	const wetRaw = m.userData?.wetFilm;
	const wet = wetFilmOf(wetRaw);
	if (wet) {
		shadeTag(digest, 2);
		shadeNumber(digest, wet.coverage);
		shadeInt(digest, wet.porous ? 1 : 0);
		shadeNumber(digest, wet.internalDiffuse);
		shadeNumber(digest, wet.externalDiffuse);
		shadeNumber(digest, wet.filmEta);
		shadeNumber(digest, wet.filmRoughness);
	} else if (wetRaw !== undefined) shadeTag(digest, 1);
	else shadeTag(digest, 0);
	shadeNumber(digest, rho[0] ?? 0);
	shadeNumber(digest, rho[1] ?? 0);
	shadeNumber(digest, rho[2] ?? 0);
	shadeNullableNumber(digest, m.metalness);
	shadeNullableNumber(digest, m.roughness);
	shadeColor(digest, m.color, WHITE_RGB);
	const ior =
		typeof m.ior === 'number' && Number.isFinite(m.ior) && m.ior >= 1 ? round(m.ior) : null;
	shadeNullableNumber(digest, ior);
	shadeNullableNumber(digest, m.specularIntensity);
	shadeColor(digest, m.specularColor, WHITE_RGB);
	shadeColor(digest, m.emissive, BLACK_RGB);
	shadeNullableNumber(digest, m.emissiveIntensity);
	shadeNullableNumber(digest, m.clearcoat);
	shadeNullableNumber(digest, m.clearcoatRoughness);
	shadeNullableNumber(digest, m.sheen);
	shadeColor(digest, m.sheenColor, WHITE_RGB);
	shadeNullableNumber(digest, m.sheenRoughness);
	shadeNullableNumber(digest, m.anisotropy);
}

/** Memoizes the shared transport shading table by roots/material revision and D1 serial/reflectance. */
export function createTransportShadingMemo(maxEntries = 8): TransportShadingMemo {
	const cache = new Map<string, TransportShading>();
	// Reused across calls: no per-frame Map/Set allocations on cache hits.
	const rhoByMaterial = new Map<
		string,
		{ readonly rho: readonly number[]; readonly labels?: readonly string[] }
	>();
	const seen = new Set<string>();
	let builds = 0;
	let reuses = 0;
	let lastKey: string | null = null;
	const memo = ((
		entries: Entries,
		settled: Pick<D1Settled, 'reflectance'> & { readonly serial?: number },
	): TransportShading => {
		rhoByMaterial.clear();
		for (const [id, entry] of settled.reflectance) rhoByMaterial.set(id, entry);
		seen.clear();
		const digest: ShadingDigest = { a: 0x811c9dc5, b: 0x9e3779b9 };
		shadeNullableNumber(digest, settled.serial);
		for (const { source } of entries)
			for (const material of source) {
				if (seen.has(drawableIdOf(material))) continue;
				seen.add(drawableIdOf(material));
				const entry = rhoByMaterial.get(drawableIdOf(material));
				digestMaterial(digest, material, entry?.rho ?? ZERO_RHO);
			}
		const key = `${(digest.a >>> 0).toString(16).padStart(8, '0')}${(digest.b >>> 0).toString(16).padStart(8, '0')}`;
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
