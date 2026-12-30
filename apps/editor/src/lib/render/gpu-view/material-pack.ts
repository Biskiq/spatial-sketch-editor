/** WS8 · the materials of the GPU view: one record each, in linear light. */
import { ggxLobeAlbedo } from '@portfolio/project-model/materials';
import { reflectsBroadly } from '../g4/reflected-gather';
import { diffuseResponseFamily } from '../g4/response-eval';
import type { OpticalMaterial, SurfaceShading } from '../optics/types';
import { effectiveEta, isLayered } from '../transport/surface';

/** Groups of four floats in one record. */
export const MATERIAL_ROWS = 8;
/** Maximum distinct surface label bits carried in row 7 (`gpu-photons/wgsl/photons.ts`). */
export const OPTICAL_SURFACE_LABELS = 24;

/** Which features a record's `flags` name. */
export const MATERIAL_FLAG = { filtered: 1, dispersive: 2, matte: 4, coupled: 8 } as const;

/** Cells of an albedo table by height and by azimuth, and its lowest height (`craft-albedo.ts`). */
const ALBEDO = { heights: 48, azimuths: 12, lowest: 1e-5 } as const;

/** Why the GPU cannot draw these materials, or `null`. */
export function materialRefusal(
	materials: readonly OpticalMaterial[],
	shading: ReadonlyMap<string, SurfaceShading>,
): string | null {
	for (const { id, drawableId, surface } of materials) {
		const s = shading.get(drawableId ?? id);
		if (!s) {
			if (surface.kind === 'opaque') return 'unshaded-material';
			continue;
		}
		if (isLayered(s)) return 'layered-material';
		if ((s.wetFilm?.coverage ?? 0) > 0) return 'wet-material';
		if (s.rho.some((v) => v > 0) && !diffuseResponseFamily(s)) return 'unsupported-response-family';
	}
	return null;
}

/** The share a lobe reflects under this Fresnel term, over the grid its own tables use. */
export function* bakeAlbedo(
	roughness: number,
	eta: Parameters<typeof ggxLobeAlbedo>[2],
): Generator<undefined, number[], undefined> {
	const out: number[] = [];
	for (let i = 0; i < ALBEDO.heights; i++) {
		yield;
		const mu = ALBEDO.lowest ** (1 - i / (ALBEDO.heights - 1));
		const s = Math.sqrt(1 - mu * mu);
		for (let j = 0; j < ALBEDO.azimuths; j++) {
			const phi = (Math.PI / 2) * (1 - j / (ALBEDO.azimuths - 1));
			out.push(ggxLobeAlbedo(roughness, 0, eta, [s * Math.cos(phi), s * Math.sin(phi), mu]).e);
		}
	}
	return out;
}

/** Writes what a record says of a sheet, and gives its flags. */
export function packSheet({ surface }: OpticalMaterial, out: Float32Array, at: number): number {
	if (surface.kind !== 'thin-sheet') return 0;
	out.set([...(surface.sheetColour ?? surface.transmission), surface.roughness], at + 12);
	return surface.sheetColour ? MATERIAL_FLAG.filtered : 0;
}

/** Writes what a record says of a solid's medium, and gives its flags. */
export function packMedium({ surface }: OpticalMaterial, out: Float32Array, at: number): number {
	if (surface.kind !== 'dielectric') return 0;
	const { transmittance, roughness, refraction, distance } = surface.medium;
	const [a, b] = refraction.kind === 'cauchy' ? [refraction.a, refraction.b] : [refraction.ior, 0];
	out.set([...transmittance, roughness, a, b, distance], at + 16);
	return b > 0 ? MATERIAL_FLAG.dispersive : 0;
}

/** Whether two Worlds shade their materials alike, by value. */
export const sameShading = (
	a: ReadonlyMap<string, SurfaceShading>,
	b: ReadonlyMap<string, SurfaceShading>,
): boolean =>
	a.size === b.size &&
	[...b].every(([id, own]) => {
		const other = a.get(id);
		return other === own || (!!other && JSON.stringify(other) === JSON.stringify(own));
	});

export type PackedOpticalMaterials = {
	readonly rows: Float32Array;
	/** What each bit of a path's labels says. */
	readonly labels: readonly string[];
};

/** What was packed last for the materials of a scene: view, photons, pilots, gather and exchange share it. */
const PACKS = new WeakMap<
	object,
	{
		readonly shading: ReadonlyMap<string, SurfaceShading>;
		readonly base: Float32Array;
		readonly optical: PackedOpticalMaterials | null;
	}
>();
const SHEETS = new WeakMap<object, Float32Array>();

/**
 * The canonical optical material records of a World, packed once for all consumers (view, photons,
 * pilots, gather, and patch rays). Returns `null` only when the scene exceeds `OPTICAL_SURFACE_LABELS`.
 */
export function* packOpticalMaterialsSteps(
	materials: readonly OpticalMaterial[],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<undefined, PackedOpticalMaterials | null, undefined> {
	const known = PACKS.get(materials);
	if (known && sameShading(known.shading, shading)) return known.optical;
	const built = yield* packBothSteps(materials, shading);
	PACKS.set(materials, { shading: new Map(shading), ...built });
	return built.optical;
}

/** The records of a World, packed once for whoever asks. Nobody may write to them. */
export function* packMaterialsSteps(
	materials: readonly OpticalMaterial[],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<undefined, Float32Array, undefined> {
	const known = PACKS.get(materials);
	if (known && sameShading(known.shading, shading)) return known.optical?.rows ?? known.base;
	const built = yield* packBothSteps(materials, shading);
	PACKS.set(materials, { shading: new Map(shading), ...built });
	return built.optical?.rows ?? built.base;
}

/** Returns the already-packed canonical material rows for this scene's materials, if any. */
export function knownMaterials(materials: readonly OpticalMaterial[]): Float32Array | null {
	const known = PACKS.get(materials);
	return known ? (known.optical?.rows ?? known.base) : null;
}

/** Sheet-only rows for consumers without shading; memoized per scene material list. */
export function packSheets(materials: readonly OpticalMaterial[]): Float32Array {
	const known = SHEETS.get(materials);
	if (known) return known;
	const out = new Float32Array(Math.max(1, materials.length) * MATERIAL_ROWS * 4);
	for (const [i, material] of materials.entries()) {
		const at = i * MATERIAL_ROWS * 4;
		out[at + 11] = packSheet(material, out, at);
	}
	SHEETS.set(materials, out);
	return out;
}

function* packBothSteps(
	materials: readonly OpticalMaterial[],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<
	undefined,
	{ readonly base: Float32Array; readonly optical: PackedOpticalMaterials | null },
	undefined
> {
	const base = yield* packAnewSteps(materials, shading);
	const optical = yield* extendOpticalSteps(base, materials, shading);
	return { base, optical };
}

function* extendOpticalSteps(
	base: Float32Array,
	materials: readonly OpticalMaterial[],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<undefined, PackedOpticalMaterials | null, undefined> {
	const packed = base.slice();
	const labels: string[] = [];
	const more: number[] = [];
	const tables = new Map<string, number>();
	const tableOf = function* (roughness: number, fresnel: 'schlick-rise' | null) {
		const key = `${roughness}|${fresnel}`;
		if (!tables.has(key)) {
			tables.set(key, (packed.length + more.length) / 4);
			more.push(...(yield* bakeAlbedo(roughness, fresnel)));
		}
		return tables.get(key)!;
	};
	for (const [i, { id, drawableId }] of materials.entries()) {
		const s = shading.get(drawableId ?? id);
		if (!s) continue;
		let bits = 0;
		for (const label of s.labels) {
			let bit = labels.indexOf(label);
			if (bit < 0) bit = labels.push(label) - 1;
			if (bit >= OPTICAL_SURFACE_LABELS) return null;
			bits += bits & (1 << bit) ? 0 : 1 << bit;
		}
		const metal = s.metalness > 0;
		packed.set(
			[
				metal ? yield* tableOf(s.roughness, null) : 0,
				metal ? yield* tableOf(s.roughness, 'schlick-rise') : 0,
				reflectsBroadly(s) ? 1 : 0,
				bits,
			],
			(i * MATERIAL_ROWS + MATERIAL_ROWS - 1) * 4,
		);
	}
	const rows = new Float32Array(packed.length + more.length);
	rows.set(packed);
	rows.set(more, packed.length);
	return { rows, labels };
}

/**
 * Rows: matte colour + roughness, mirror colour + metalness, emission + flags, a sheet's filter, a
 * solid's medium (two), a surface's albedo table. The tables follow the records.
 */
function* packAnewSteps(
	materials: readonly OpticalMaterial[],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<undefined, Float32Array, undefined> {
	const tables: number[] = [];
	const tableAt = new Map<string, number>();
	const out = new Float32Array(Math.max(1, materials.length) * MATERIAL_ROWS * 4);
	for (const [i, material] of materials.entries()) {
		const at = i * MATERIAL_ROWS * 4;
		const { surface } = material;
		const s = shading.get(material.drawableId ?? material.id);
		let flags = 0;
		if (s) {
			out.set([...s.rho, s.roughness, ...s.f0, s.metalness, ...s.emission], at);
			const family = diffuseResponseFamily(s);
			if (family)
				flags |= family === 'lambert-uncoupled' ? MATERIAL_FLAG.matte : MATERIAL_FLAG.coupled;
			const eta = s.metalness < 1 ? effectiveEta(s) : null;
			if (eta !== null) {
				const key = `${s.roughness}|${eta}`;
				if (!tableAt.has(key)) {
					tableAt.set(key, (out.length + tables.length) / 4);
					tables.push(...(yield* bakeAlbedo(s.roughness, eta)));
				}
				const { average } = ggxLobeAlbedo(s.roughness, 0, eta, [0, 0, 1]);
				out.set([tableAt.get(key)!, average, eta, 0], at + 24);
			}
		}
		flags |= packSheet(material, out, at);
		flags |= packMedium(material, out, at);
		out[at + 11] = flags;
	}
	const packed = new Float32Array(out.length + tables.length);
	packed.set(out);
	packed.set(tables, out.length);
	return packed;
}
