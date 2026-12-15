import type { Vec3 } from '../atmosphere/types';
import type { OpticalAperture } from '../optics/types';

/** Share of cell selection that is uniform over the side (never zero). */
export const PORTAL_FLOOR = 0.02;
/** The cosine baseline's minimum share of the mixture after normalisation. */
export const MIN_COSINE_SHARE = 0.25;
/** Direction bins per hemisphere axis (4 × 4 = 16). */
export const PORTAL_BINS = 4;
export const PORTAL_DIRECTIONS = PORTAL_BINS * PORTAL_BINS;

/** Incoming-direction bin for the side's hemisphere, or −1 outside it. */
export function portalDirectionBin(
	entry: Pick<{ tangent: Vec3; normal: Vec3 }, 'tangent' | 'normal'>,
	side: 0 | 1,
	direction: Vec3,
): number {
	const h: Vec3 =
		side === 0 ? entry.normal : [-entry.normal[0], -entry.normal[1], -entry.normal[2]];
	const dn = direction[0] * h[0] + direction[1] * h[1] + direction[2] * h[2];
	if (!(dn > 0)) return -1;
	const t = entry.tangent;
	const b: Vec3 = [h[1] * t[2] - h[2] * t[1], h[2] * t[0] - h[0] * t[2], h[0] * t[1] - h[1] * t[0]];
	const u = direction[0] * t[0] + direction[1] * t[1] + direction[2] * t[2];
	const v = direction[0] * b[0] + direction[1] * b[1] + direction[2] * b[2];
	const i = Math.min(PORTAL_BINS - 1, Math.max(0, Math.floor(((u + 1) / 2) * PORTAL_BINS)));
	const j = Math.min(PORTAL_BINS - 1, Math.max(0, Math.floor(((v + 1) / 2) * PORTAL_BINS)));
	return j * PORTAL_BINS + i;
}

/** Small stable digest for proposal identity; not a cryptographic hash. */
export function digest(text: string) {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

const rounded = (values: readonly number[]) =>
	values.map((v) => Math.round(v * 1e6) / 1e6).join(',');

/** Geometry-only aperture identity, without measured table content. */
export function apertureKey(apertures: readonly OpticalAperture[]) {
	return digest(
		apertures
			.map((a) =>
				[
					a.id,
					rounded(a.center),
					rounded(a.tangent),
					rounded(a.normal),
					a.width,
					a.height,
					a.profile ? rounded(a.profile.flat()) : 'rect',
				].join(':'),
			)
			.join('|'),
	);
}
