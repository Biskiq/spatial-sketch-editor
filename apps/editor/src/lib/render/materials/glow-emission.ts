/**
 * The linked-Glow display emission (T2 P7), as a pure function of an emitter's
 * colour and candela. `finish-glow.ts` applies it to linked fixture receivers;
 * a G1 Area's visible luminous face uses the same mapping of its peak candela,
 * so a panel and a linked fixture of equal peak read alike. Decorative: it
 * emits no light.
 *
 *   linear = srgbToLinear(color) × 0.35 × √(min(4, I / π))
 */

/** The approved conversion factor and intensity ceiling. */
export const LINKED_GLOW_SCALE = 0.35;
export const LINKED_GLOW_INTENSITY_CEILING = 4;

function channel(value: number): number {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * Convert one canonical `#rrggbb` colour to linear-light RGB.
 *
 * This is the standard IEC 61966-2-1 transfer, the same one Three's colour
 * management applies to a hex colour; it is spelled here so the linked value is
 * computed once, in linear light, without a renderer-side round trip.
 */
export function srgbHexToLinear(hex: string): readonly [number, number, number] {
	const match = /^#([0-9a-f]{6})$/i.exec(hex);
	if (match === null) throw new Error(`linked Glow colour "${hex}" is not #rrggbb`);
	const packed = Number.parseInt(match[1]!, 16);
	return [channel((packed >> 16) & 0xff), channel((packed >> 8) & 0xff), channel(packed & 0xff)];
}

/** The approved emitted linear RGB for one emitter colour and candela. */
export function linkedGlowEmission(
	color: string,
	intensityCandela: number,
): readonly [number, number, number] {
	if (!Number.isFinite(intensityCandela) || intensityCandela <= 0) return [0, 0, 0];
	const [r, g, b] = srgbHexToLinear(color);
	const factor =
		LINKED_GLOW_SCALE *
		Math.sqrt(Math.min(LINKED_GLOW_INTENSITY_CEILING, intensityCandela / Math.PI));
	return [r * factor, g * factor, b * factor];
}
