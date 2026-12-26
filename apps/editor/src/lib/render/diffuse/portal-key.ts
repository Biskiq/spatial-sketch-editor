import type { Vec3 } from '../atmosphere/types';
import type { OpticalAperture } from '../optics/types';
import type { PortalEntry } from './portal-types';

/** Share of cell selection that is uniform over the side (never zero). */
export const PORTAL_FLOOR = 0.02;
/** The cosine baseline's minimum share of the mixture after normalisation. */
export const MIN_COSINE_SHARE = 0.25;
/** Direction bins per hemisphere axis (4 × 4 = 16). */
export const PORTAL_BINS = 4;
export const PORTAL_DIRECTIONS = PORTAL_BINS * PORTAL_BINS;

/** The side's own outward normal. */
export const portalSideNormal = ({ normal }: Pick<PortalEntry, 'normal'>, side: 0 | 1): Vec3 =>
	side === 0 ? normal : [-normal[0], -normal[1], -normal[2]];

/** The axis of the direction bins beside the tangent. */
export const portalAcross = (t: Vec3, h: Vec3): Vec3 => [
	h[1] * t[2] - h[2] * t[1],
	h[2] * t[0] - h[0] * t[2],
	h[0] * t[1] - h[1] * t[0],
];

/** Direction bin of the two components of a direction in the opening's plane. */
export function portalBinOf(u: number, v: number): number {
	const i = Math.min(PORTAL_BINS - 1, Math.max(0, Math.floor(((u + 1) / 2) * PORTAL_BINS)));
	const j = Math.min(PORTAL_BINS - 1, Math.max(0, Math.floor(((v + 1) / 2) * PORTAL_BINS)));
	return j * PORTAL_BINS + i;
}

/** Incoming-direction bin for the side's hemisphere, or −1 outside it. */
export function portalDirectionBin(
	entry: Pick<PortalEntry, 'tangent' | 'normal'>,
	side: 0 | 1,
	direction: Vec3,
): number {
	const h = portalSideNormal(entry, side);
	const dn = direction[0] * h[0] + direction[1] * h[1] + direction[2] * h[2];
	if (!(dn > 0)) return -1;
	const t = entry.tangent;
	const b = portalAcross(t, h);
	return portalBinOf(
		direction[0] * t[0] + direction[1] * t[1] + direction[2] * t[2],
		direction[0] * b[0] + direction[1] * b[1] + direction[2] * b[2],
	);
}

/**
 * Exact canonical geometry identity. `JSON.stringify` of finite JS numbers is
 * the shortest decimal string that round-trips to the same double, so two equal
 * strings mean equal inputs, not merely equal six-decimal rounding. The aperture
 * id and list order still matter as authored geometry inputs.
 */
export function apertureKey(apertures: readonly OpticalAperture[]) {
	return JSON.stringify(
		apertures.map((a) => [
			a.id,
			a.center,
			a.tangent,
			a.normal,
			a.width,
			a.height,
			a.profile ? a.profile.map(([x, y]) => [x, y]) : null,
		]),
	);
}

/** Exact canonical content of the measured histogram bins. */
export function contentKey(portals: readonly PortalEntry[]) {
	return JSON.stringify(
		portals.map((entry) => [
			Array.from(entry.measured[0]),
			Array.from(entry.measured[1]),
			Array.from(entry.samples[0]),
			Array.from(entry.samples[1]),
		]),
	);
}

/**
 * Exact canonical proposal-table identity. It includes every value the guide
 * reads to score, sample or evaluate density: cell support and area, geometry
 * used for crossing lookup, and the measured bins and counts for a histogram.
 * Derived CDFs and lookup tables are omitted because they are deterministic
 * functions of these values. No rounded digest is used to establish equality.
 */
export function tableKey(
	geometry: string,
	mode: 'area' | 'histogram',
	resolution: number,
	portals: readonly PortalEntry[],
) {
	return JSON.stringify([
		geometry,
		mode,
		resolution,
		portals.map((entry) => [
			entry.center,
			entry.tangent,
			entry.normal,
			entry.width,
			entry.height,
			entry.profile ? entry.profile.map(([x, y]) => [x, y]) : null,
			entry.columns,
			entry.rows,
			entry.cells.map((cell) => [
				cell.x0,
				cell.x1,
				cell.y0,
				cell.y1,
				cell.area,
				cell.segments.map((segment) => [
					segment.x0,
					segment.x1,
					segment.y0,
					segment.top0,
					segment.top1,
					segment.area,
				]),
			]),
			entry.area,
			mode === 'histogram'
				? [
						Array.from(entry.measured[0]),
						Array.from(entry.measured[1]),
						Array.from(entry.samples[0]),
						Array.from(entry.samples[1]),
					]
				: null,
		]),
	]);
}

/** Exact canonical mixture identity after normalization and sky-source gating. */
export function guideKey(
	table: string,
	shares: { portal: number; sky: number; cosine: number },
	sourceKey: string | null,
) {
	return JSON.stringify([table, shares.portal, shares.sky, shares.cosine, sourceKey]);
}
