/**
 * Production reflectance adapter: a World material's effective diffuse reflectance
 * ρ, read through the same lobe contract LF6 captures (bounce-material.ts), so
 * D1 and the display agree on what a surface keeps and what it reflects.
 *
 *   ρ = albedo · (1 − ∫ (FssEss + Fms·Ems)(μ) 2μ dμ) · (1 − c·CLEARCOAT_FLUX_FRESNEL)
 *
 * with albedo = colour·(1 − metalness) and the flux integral over three.js's DFG
 * table at LF6's four Gauss–Legendre nodes. Authored colour is never changed: ρ is
 * derived, and anything this adapter cannot read as one uniform Lambert lobe is
 * labelled so the product is not qualified:
 * - `mean-reflectance`: an image or vertex colour read as its measured area mean
 *   (mean-appearance.ts), so the reflected flux is right and its pattern averaged;
 * - `textured-reflectance`, `vertex-colour`: a varying albedo with no readable mean
 *   (colour factor used);
 * - `metallic`: partially metallic diffuse (exact here, but outside uniform-Lambert qualification);
 * - `unqualified-lobe`: sheen, iridescence, rough-diffuse or retroreflection (ρ = 0, as LF6);
 * - `emissive`: emission is not a D1 source (G1);
 * - `transmissive`: transmission/thin sheets (G2);
 * - `unlit`: a material without diffuse response (ρ = 0).
 * Declared loss, not a label: one ρ serves every incident direction, so direct light
 * uses the flux-mean interface factor instead of LF6's per-light 1 − F̄(μ_l). Over
 * r187's roughness range and any μ_l the ratio stays within ±4.8 % for ior ≤ 1.5
 * (f0 ≤ 0.04) but reaches +9.2 % at ior 2.0 (f0 = 0.111, r = 1, μ_l = 0.01), as
 * measured in `craft-surface-render.test.ts`. For C2 coated ceramic, the capture
 * itself is r187 playback, not the physical layering (see the C2 qualification).
 */
import { Color, type Material } from 'three';
import { wetDiffuse, type Wettable } from '@portfolio/project-model/materials';
import { CLEARCOAT_FLUX_FRESNEL, FLUX_NODES } from '../skylight/bounce-material';
import { meanAppearance, type MeanAppearance } from './mean-appearance';

export type Reflectance = {
	wet?: Wettable;
	/** Fully wet ρ, integrated from the wet parameter set itself (never a scale of the dry ρ). */
	wetRho?: [number, number, number];
	rho: [number, number, number];
	/** What a dull surface reflects besides ρ, off its interface: see `DULL_ROUGHNESS`. */
	gloss?: [number, number, number];
	labels: string[];
};

/**
 * three r187 DFG LUT (16 roughness columns, [scale, bias] pairs) sampled at each
 * FLUX_NODES μ with the texture's linear filtering; `reflectance.test.ts` checks it
 * against `three/src/renderers/shaders/DFGLUTData.js`.
 */
export const DFG_AT_FLUX: readonly (readonly number[])[] = [
	[
		0.294677, 0.704991, 0.304533, 0.67335, 0.346998, 0.581996, 0.4232, 0.47598, 0.515768, 0.377047,
		0.605332, 0.294349, 0.680801, 0.227955, 0.738338, 0.176182, 0.778596, 0.136623, 0.804666,
		0.106766, 0.818801, 0.084307, 0.824229, 0.067393, 0.822415, 0.054642, 0.816802, 0.044949,
		0.80788, 0.03748, 0.79573, 0.031668,
	],
	[
		0.86296, 0.137109, 0.862472, 0.137001, 0.859864, 0.135419, 0.854327, 0.130389, 0.842871,
		0.11917, 0.825975, 0.102204, 0.806246, 0.08305, 0.789887, 0.065188, 0.773791, 0.050196,
		0.756133, 0.038415, 0.734139, 0.029366, 0.70656, 0.022506, 0.673776, 0.017342, 0.63649,
		0.013441, 0.596548, 0.010494, 0.554653, 0.008245,
	],
	[
		0.995761, 0.004131, 0.995761, 0.004189, 0.994296, 0.0044, 0.991093, 0.004864, 0.982519, 0.00554,
		0.965966, 0.006158, 0.938182, 0.0065, 0.898953, 0.006399, 0.849256, 0.005875, 0.793221,
		0.005096, 0.732304, 0.004235, 0.668623, 0.003416, 0.603966, 0.002699, 0.539035, 0.002106,
		0.47592, 0.001633, 0.415813, 0.001263,
	],
	[
		1, 0.000004, 1, 0.000005, 0.999213, 0.000011, 0.997559, 0.000025, 0.992567, 0.000052, 0.982015,
		0.000095, 0.962566, 0.000145, 0.931099, 0.000198, 0.885282, 0.000239, 0.824247, 0.000262,
		0.750923, 0.000265, 0.669217, 0.00025, 0.584499, 0.000224, 0.501246, 0.000194, 0.423107,
		0.000162, 0.352821, 0.000133,
	],
];

/** Linear filtering along roughness with clamp-to-edge texel centres. */
function dfg(node: number, roughness: number): [number, number] {
	const row = DFG_AT_FLUX[node]!;
	const u = Math.min(15, Math.max(0, roughness * 16 - 0.5));
	const x0 = Math.floor(u);
	const x1 = Math.min(15, x0 + 1);
	const t = u - x0;
	return [
		(1 - t) * row[2 * x0]! + t * row[2 * x1]!,
		(1 - t) * row[2 * x0 + 1]! + t * row[2 * x1 + 1]!,
	];
}

/** 1 − flux mean of three.js's multiscatter specular for one channel (LF6 `indirect`). */
export function interfaceTransmission(f0: number, f90: number, roughness: number): number {
	const favg = f0 + (1 - f0) / 21;
	let scattered = 0;
	FLUX_NODES.forEach(([, weight], node) => {
		const [a, b] = dfg(node, roughness);
		const single = f0 * a + f90 * b;
		const ems = 1 - (a + b);
		const multiple = (single * favg) / (1 - favg * ems);
		scattered += (single + multiple * ems) * weight;
	});
	return 1 - scattered;
}

type Readable = Material & {
	color?: Color;
	vertexColors?: boolean;
	metalness?: number;
	roughness?: number;
	emissive?: Color;
	emissiveIntensity?: number;
	emissiveMap?: unknown;
	ior?: number;
	specularIntensity?: number;
	specularColor?: Color;
	clearcoat?: number;
	transmission?: number;
	sheen?: number;
	iridescence?: number;
	isMeshStandardMaterial?: boolean;
	isMeshPhysicalMaterial?: boolean;
	isMeshLambertMaterial?: boolean;
	isMeshPhongMaterial?: boolean;
	useSheen?: boolean;
	useIridescence?: boolean;
	useDiffuseRoughness?: boolean;
	useRetroreflection?: boolean;
};

const pow2 = (v: number) => v * v;

/**
 * From here on a reflection is so broad (α ≥ 0.1, as `BOUNCE_MIN_BREADTH`) that light between
 * surfaces may go on as if it had left a matte one. Four percent at each bounce seem little, but in
 * a room of light walls they are a fifth of all bounced light.
 */
export const DULL_ROUGHNESS = Math.sqrt(0.1);

/**
 * Effective diffuse reflectance of one display material (linear working colour
 * space). `vertexColor` is the drawing geometry's mean, when it carries one.
 */
export function reflectanceOf(
	material: Material,
	appearance: MeanAppearance = meanAppearance(material),
	vertexColor: readonly [number, number, number] | null = null,
): Reflectance {
	const m = material as Readable;
	const labels = new Set<string>();
	const standard = !!m.isMeshStandardMaterial;
	const physical = !!m.isMeshPhysicalMaterial;
	if (!standard && !m.isMeshLambertMaterial && !m.isMeshPhongMaterial)
		return { rho: [0, 0, 0], labels: ['unlit'] };
	if (appearance.color === null || (standard && appearance.roughness === null))
		labels.add('textured-reflectance');
	else if (appearance.sampled) labels.add('mean-reflectance');
	if (m.vertexColors) labels.add(vertexColor ? 'mean-reflectance' : 'vertex-colour');
	if (
		m.emissiveMap ||
		(m.emissive && (m.emissiveIntensity ?? 1) > 0 && m.emissive.r + m.emissive.g + m.emissive.b > 0)
	)
		labels.add('emissive');
	if ((m.transmission ?? 0) > 0 || (m.transparent && m.opacity < 1)) labels.add('transmissive');
	if (
		physical &&
		(m.useSheen ||
			m.useIridescence ||
			m.useDiffuseRoughness ||
			m.useRetroreflection ||
			(m.sheen ?? 0) > 0 ||
			(m.iridescence ?? 0) > 0)
	) {
		labels.add('unqualified-lobe');
		return { rho: [0, 0, 0], labels: [...labels] };
	}
	const color = m.color ?? new Color(1, 1, 1);
	const image = appearance.color ?? [1, 1, 1];
	const vertex = (m.vertexColors && vertexColor) || [1, 1, 1];
	const base: [number, number, number] = [
		color.r * image[0] * vertex[0],
		color.g * image[1] * vertex[1],
		color.b * image[2] * vertex[2],
	];
	if (!standard) {
		if (m.isMeshPhongMaterial) labels.add('unqualified-lobe');
		return { rho: base, labels: [...labels] };
	}
	if (appearance.metalness === null) labels.add('textured-reflectance');
	const metalness = Math.min(1, Math.max(0, (m.metalness ?? 0) * (appearance.metalness ?? 1)));
	if (metalness > 0) labels.add('metallic');
	// three.js PhysicalLightingModel: roughness floor 0.0525 (geometry roughness ≈ 0 on flat World faces).
	const roughness = Math.min(1, Math.max(0.0525, (m.roughness ?? 1) * (appearance.roughness ?? 1)));
	const gloss: [number, number, number] = [0, 0, 0];
	const rho = base.map((albedo, c) => {
		let f0: number;
		let f90: number;
		if (physical) {
			const ior = m.ior ?? 1.5;
			const tint = m.specularColor
				? [m.specularColor.r, m.specularColor.g, m.specularColor.b][c]!
				: 1;
			const intensity = m.specularIntensity ?? 1;
			const dielectric = Math.min(pow2((ior - 1) / (ior + 1)) * tint, 1) * intensity;
			f0 = dielectric * (1 - metalness) + albedo * metalness;
			f90 = intensity * (1 - metalness) + metalness;
		} else {
			f0 = 0.04 * (1 - metalness) + albedo * metalness;
			f90 = 1;
		}
		const through = interfaceTransmission(f0, f90, roughness);
		let value = albedo * (1 - metalness) * through;
		if (roughness >= DULL_ROUGHNESS) gloss[c] = 1 - through;
		if (physical && (m.clearcoat ?? 0) > 0) value *= 1 - m.clearcoat! * CLEARCOAT_FLUX_FRESNEL;
		return value;
	}) as [number, number, number];
	return { rho, ...(gloss.some((v) => v > 0) ? { gloss } : {}), labels: [...labels] };
}

/**
 * Dry and fully wet ρ of a wettable material, each integrated from its own
 * parameter set as the raster plays it (`craft-surface-tsl`). A porous body
 * takes the internal series under a 1.333 film at roughness 0.12 that displaces
 * any coat; an impermeable body keeps its colour under a full coat, losing only
 * the coat's flux Fresnel and no fictitious pore darkening. Coverage blends the
 * two. The raster enables an impermeable film with a static clearcoat of 1, so
 * the dry state reads its authored weight from `userData.dryClearcoat`.
 */
export function wettableReflectance(material: Material, wet: Wettable) {
	const appearance = meanAppearance(material);
	const c = (material as Readable).color ?? new Color(1, 1, 1);
	const [r, g, b] = appearance.color ?? [1, 1, 1];
	const value = (v: unknown) => ({ value: v });
	const dryCoat = material.userData.dryClearcoat as number | undefined;
	const dry =
		dryCoat === undefined ? material : Object.create(material, { clearcoat: value(dryCoat) });
	const wetView: Material = Object.create(
		material,
		wet.porous
			? {
					color: value(
						new Color(
							wetDiffuse(c.r * r, 0, 0.5),
							wetDiffuse(c.g * g, 0, 0.5),
							wetDiffuse(c.b * b, 0, 0.5),
						),
					),
					roughness: value(0.12),
					ior: value(1.333),
					clearcoat: value(0),
				}
			: { clearcoat: value(1) },
	);
	// The film has its own roughness, and its colour above already holds the image mean.
	const film: MeanAppearance = { ...appearance, color: [1, 1, 1], roughness: 1 };
	const { rho, gloss } = reflectanceOf(dry, appearance);
	return {
		rho,
		...(gloss ? { gloss } : {}),
		wetRho: reflectanceOf(wetView, wet.porous ? film : appearance).rho,
	};
}
