/**
 * LF display-bank packing: one half-float tile or chart texel per display point
 * and normal, laid out exactly as LF6 does (`bounce.ts` `integrateSites` /
 * `integrateCharts`). Presentation only: the direct estimator stays free of
 * atlas and surface-layout details.
 */
import { DataUtils } from 'three';
import { cosineWeights, radianceExponent, tileOffset } from '../skylight/atlas';
import { ATLAS_COLUMNS, IRRADIANCE_SIZE } from '../skylight/sampling';
import { SURFACE_NORMALS, type SurfaceLayout } from '../skylight/surface-layout';

const toHalf = DataUtils.toHalfFloat;

export type PackedBank = {
	irradiance: Uint16Array;
	surface: { values: Uint16Array; decode: number } | null;
};

/**
 * Pack one bank at a fixed exponent. The environment and the signed direct bank
 * share this shape and differ only in the peak each is scaled to.
 */
export function packBank(
	sites: readonly (Float64Array | null)[],
	charts: readonly Float64Array[],
	siteCount: number,
	layout: SurfaceLayout | null,
	exponent: number,
): PackedBank {
	const is = IRRADIANCE_SIZE + 2;
	const rows = Math.ceil(siteCount / ATLAS_COLUMNS);
	const irradiance = new Uint16Array(4 * ATLAS_COLUMNS * rows * is ** 2);
	sites.forEach((values, index) => {
		if (!values) return;
		for (let texel = 0; texel < cosineWeights.length; texel++) {
			const offset = 4 * tileOffset(index, texel, is);
			for (let c = 0; c < 3; c++)
				irradiance[offset + c] = toHalf(values[texel * 3 + c]! * 2 ** exponent);
			irradiance[offset + 3] = toHalf(1);
		}
	});
	let surface: PackedBank['surface'] = null;
	if (layout) {
		const values = new Uint16Array(4 * SURFACE_NORMALS * layout.samples);
		let cursor = 0;
		for (const chart of layout.charts) {
			if (chart.cuts === null) continue;
			for (let y = 0; y < chart.height; y++)
				for (let x = 0; x < chart.width; x++) {
					const sample = chart.offset + y * chart.width + x;
					const v = charts[cursor++]!;
					for (let i = 0; i < SURFACE_NORMALS; i++)
						for (let c = 0; c < 3; c++)
							values[4 * (SURFACE_NORMALS * sample + i) + c] = toHalf(
								v[i * 3 + c]! * 2 ** exponent,
							);
				}
		}
		surface = { values, decode: 2 ** -exponent };
	}
	return { irradiance, surface };
}

/** Pack chart values alone (no site lattice); `null` when no layout. */
export function packChartBank(
	charts: readonly Float64Array[],
	layout: SurfaceLayout | null,
	exponent: number,
): PackedBank['surface'] {
	if (!layout) return null;
	const values = new Uint16Array(4 * SURFACE_NORMALS * layout.samples);
	let cursor = 0;
	for (const chart of layout.charts) {
		if (chart.cuts === null) continue;
		for (let y = 0; y < chart.height; y++)
			for (let x = 0; x < chart.width; x++) {
				const sample = chart.offset + y * chart.width + x;
				const v = charts[cursor++]!;
				for (let i = 0; i < SURFACE_NORMALS; i++)
					for (let c = 0; c < 3; c++)
						values[4 * (SURFACE_NORMALS * sample + i) + c] = toHalf(
							v[i * 3 + c]! * 2 ** exponent,
						);
			}
	}
	return { values, decode: 2 ** -exponent };
}

/**
 * The settled direct correction is signed and can exceed the display bank (an
 * Area's occluded correction is negative and can exceed its open preview), so it
 * gets its own peak and exponent. `null` when no raster preview is replaced.
 */
export function packDirectBank(
	active: boolean,
	sites: readonly (Float64Array | null)[],
	charts: readonly Float64Array[],
	siteCount: number,
	layout: SurfaceLayout | null,
): (PackedBank & { exponent: number }) | null {
	if (!active) return null;
	let peak = 0;
	for (const values of sites)
		if (values) for (const v of values) peak = Math.max(peak, Math.abs(v));
	for (const values of charts) for (const v of values) peak = Math.max(peak, Math.abs(v));
	const exponent = radianceExponent(peak);
	return { ...packBank(sites, charts, siteCount, layout, exponent), exponent };
}
