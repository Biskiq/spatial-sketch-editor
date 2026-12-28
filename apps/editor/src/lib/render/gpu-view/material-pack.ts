/** WS8 · the materials of the GPU view: one record each, in linear light. */
import { ggxLobeAlbedo } from '@portfolio/project-model/materials';
import { diffuseResponseFamily } from '../g4/response-eval';
import type { OpticalMaterial, SurfaceShading } from '../optics/types';
import { effectiveEta, isLayered } from '../transport/surface';

/** Groups of four floats in one record. */
export const MATERIAL_ROWS = 8;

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

/** What was packed last for the materials of a scene: the view and photons begin with the same rows. */
const PACKS = new WeakMap<
	object,
	{ readonly shading: ReadonlyMap<string, SurfaceShading>; readonly rows: Float32Array }
>();

/** The records of a World, packed once for whoever asks. Nobody may write to them. */
export function* packMaterialsSteps(
	materials: readonly OpticalMaterial[],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<undefined, Float32Array, undefined> {
	const known = PACKS.get(materials);
	if (known && sameShading(known.shading, shading)) return known.rows;
	const rows = yield* packAnewSteps(materials, shading);
	PACKS.set(materials, { shading: new Map(shading), rows });
	return rows;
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
