/**
 * G2 · the qualified thin-sheet optical coefficients.
 *
 * One model, one place. The renderer's pane material, V1's straight-segment
 * attenuation and D1's incident term all read these numbers, so a pane cannot
 * acquire a second attenuation from a shader, a label or a solver shortcut.
 *
 * ## The sheet
 *
 * A colourless, smooth, zero-thickness sheet has two parallel interfaces. Light
 * crossing it is reflected and transmitted **incoherently**: each interface has
 * the dielectric Fresnel reflectance `F` at the ray's incidence inside the
 * sheet's material, and the series of internal bounces sums to
 *
 *     R_sheet = 2F / (1 + F)        T_sheet = (1 − F) / (1 + F)
 *
 * so `R_sheet + T_sheet = 1` for every incidence. At normal incidence with
 * IOR 1.5, `F = 1/25`, `R_sheet = 1/13` and `T_sheet = 12/13` — the plan's
 * normal-incidence witness.
 *
 * A qualified pane's authored colour is an **optical filter**: it multiplies the
 * transmitted radiance once, in linear light. The reflected lobe is colourless
 * (a dielectric has no coloured reflection); its only filter is the resolved
 * roughness, applied by the caller's lobe filter.
 *
 * The module is dependency-free so the worker, the renderer, the probe and the
 * tests evaluate exactly the same function.
 */

/** The fixed IOR of the qualified P7 recipe. The recipe has no IOR key. */
export const SHEET_IOR = 1.5;

/** The qualified pane roughness ceiling (`[0, 0.2]` by the family grammar). */
export const SHEET_MAX_ROUGHNESS = 0.2;

/** The most reflected views one frame adds for panes; panes in one plane share theirs. */
export const MAX_PANE_REFLECTIONS = 2;

export type Rgb = [number, number, number];

/** sRGB `#rrggbb` to linear-light RGB in [0, 1]. */
export function srgbToLinear(hex: string): Rgb {
	const value = Number.parseInt(hex.slice(1), 16);
	if (!Number.isFinite(value)) return [0, 0, 0];
	const channel = (shift: number) => {
		const c = ((value >> shift) & 0xff) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return [channel(16), channel(8), channel(0)];
}

/**
 * Unpolarized dielectric Fresnel reflectance for one interface.
 *
 * `cosIncident` is the positive cosine between the incoming direction and the
 * interface normal; it is clamped at zero, so a grazing ray reflects fully and a
 * total-internal-reflection ray (only reachable when `n1 > n2`) also reflects
 * fully. The closed form is evaluated in the sine form so both sides of the
 * interface use the same code.
 */
export function dielectricFresnel(cosIncident: number, n1 = 1, n2 = SHEET_IOR): number {
	const cos = Math.min(1, Math.max(0, Math.abs(cosIncident)));
	if (!(n1 > 0) || !(n2 > 0)) return 1;
	const eta = n1 / n2;
	const sin2 = eta * eta * (1 - cos * cos);
	if (sin2 >= 1) return 1;
	const cosTransmitted = Math.sqrt(1 - sin2);
	const rs = (n1 * cos - n2 * cosTransmitted) / (n1 * cos + n2 * cosTransmitted);
	const rp = (n2 * cos - n1 * cosTransmitted) / (n2 * cos + n1 * cosTransmitted);
	return Math.min(1, Math.max(0, (rs * rs + rp * rp) / 2));
}

/** The incoherent two-interface coefficients for one interface reflectance. */
export function sheetCoefficients(interfaceReflectance: number): {
	readonly reflected: number;
	readonly transmitted: number;
} {
	const f = Math.min(1, Math.max(0, interfaceReflectance));
	const denominator = 1 + f;
	return { reflected: (2 * f) / denominator, transmitted: (1 - f) / denominator };
}

/** The sheet's reflected and transmitted fractions at an incidence cosine. */
export function sheetAt(cosIncident: number, n1 = 1, n2 = SHEET_IOR) {
	return sheetCoefficients(dielectricFresnel(cosIncident, n1, n2));
}

/** `T_sheet` in linear light. A pane never darkens more than this. */
export function sheetTransmittance(cosIncident: number): number {
	return sheetAt(cosIncident).transmitted;
}

/** `R_sheet` in linear light. */
export function sheetReflectance(cosIncident: number): number {
	return sheetAt(cosIncident).reflected;
}

/**
 * The transmitted RGB for a pane of authored sRGB `colour` at one incidence.
 *
 * The colour is a filter on the transmitted path only, evaluated in linear
 * light. The returned vector is what V1 multiplies into a crossing segment and
 * what the renderer multiplies into the resolved background.
 */
export function sheetTransmission(cosIncident: number, colour: string): Rgb {
	return sheetTransmissionLinear(cosIncident, srgbToLinear(colour));
}

/** The transmitted RGB for a pane whose filter is already in linear light. */
export function sheetTransmissionLinear(
	cosIncident: number,
	linear: readonly [number, number, number],
): Rgb {
	const t = sheetTransmittance(cosIncident);
	return [t * linear[0], t * linear[1], t * linear[2]];
}

/** The pane family grammar's roughness domain. */
export function isQualifiedSheetRoughness(roughness: number): boolean {
	return Number.isFinite(roughness) && roughness >= 0 && roughness <= SHEET_MAX_ROUGHNESS;
}

/**
 * The per-face transmission a straight V1 segment applies when it crosses a
 * qualified sheet.
 *
 * A segment can meet the sheet from either face; `side` is the hit's evaluated
 * side and is not otherwise needed because the two faces are symmetric. The
 * function takes the segment direction and the oriented geometric normal so the
 * caller cannot pass an unrelated cosine.
 */
export function segmentSheetTransmission(
	direction: readonly [number, number, number],
	normal: readonly [number, number, number],
	colour: string,
): Rgb {
	const length = Math.hypot(direction[0], direction[1], direction[2]);
	const normalLength = Math.hypot(normal[0], normal[1], normal[2]);
	if (!(length > 0) || !(normalLength > 0)) return [0, 0, 0];
	const cosine = Math.abs(
		(direction[0] * normal[0] + direction[1] * normal[1] + direction[2] * normal[2]) /
			(length * normalLength),
	);
	return sheetTransmission(cosine, colour);
}
