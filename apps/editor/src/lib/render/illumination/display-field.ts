/**
 * X1 · read-only illumination field over a D1 display product.
 *
 * The D1 display product carries separately attributable scene-linear terms at
 * LF's own receivers: sites (64 oriented normals per active lattice site) and
 * surface charts (9 oriented normals per chart texel). This module samples
 * those actual terms at a surface mark, read-only. It never evaluates lights,
 * never changes the product, and never enters an optical key.
 */
import type { Vec3 } from '../atmosphere/types';
import type { DisplayProduct } from '../diffuse/display';
import type { Site } from '../skylight/atlas';
import {
	chartNormals,
	SURFACE_NORMALS,
	type SurfaceChart,
	type SurfaceLayout,
} from '../skylight/surface-layout';
import { paddedOctTile, IRRADIANCE_SIZE, sitePosition, type SiteGrid } from '../skylight/sampling';
import { dot } from '../skylight/sampling';
import type { IlluminationField, IlluminationTerms, LinearRgb } from './field';
import { zeroTerms } from './field';

type Components = NonNullable<DisplayProduct['components']>;

type ChartRecord = {
	readonly chart: SurfaceChart;
	readonly base: number;
};

const SITE_NORMALS = paddedOctTile(IRRADIANCE_SIZE);

const tuple = (array: Float32Array, at: number): LinearRgb => {
	const x = array[at];
	const y = array[at + 1];
	const z = array[at + 2];
	return x !== undefined &&
		y !== undefined &&
		z !== undefined &&
		Number.isFinite(x) &&
		Number.isFinite(y) &&
		Number.isFinite(z)
		? [Math.max(0, x), Math.max(0, y), Math.max(0, z)]
		: [0, 0, 0];
};

const addScaled = (target: LinearRgb, source: LinearRgb, scale: number): void => {
	target[0] += source[0] * scale;
	target[1] += source[1] * scale;
	target[2] += source[2] * scale;
};

const nearestNormal = (normals: readonly Vec3[], normal: Vec3): number => {
	let best = 0;
	let bestDot = -Infinity;
	for (let i = 0; i < normals.length; i++) {
		const value = dot(normals[i]!, normal);
		if (value > bestDot) {
			bestDot = value;
			best = i;
		}
	}
	return best;
};

export function fieldFromDisplay(input: {
	readonly product: DisplayProduct;
	readonly grid: SiteGrid | null;
	readonly sites: readonly (Vec3 | null)[];
	readonly charts: SurfaceLayout | null;
	readonly key: string;
	readonly generation: number;
	readonly qualified: boolean;
	readonly source: string;
}): IlluminationField {
	const components: Components | null = input.product.components;
	const activeBase = new Map<number, number>();
	const chartRecords: ChartRecord[] = [];
	if (components) {
		let ordinal = 0;
		for (let index = 0; index < input.sites.length; index++) {
			const site = input.sites[index];
			if (site === null) continue;
			activeBase.set(index, ordinal);
			ordinal += SITE_NORMALS.length;
		}
		if (input.charts) {
			for (const chart of input.charts.charts) {
				if (chart.cuts === null) continue;
				chartRecords.push({ chart, base: ordinal });
				ordinal += chart.width * chart.height * SURFACE_NORMALS;
			}
		}
	}
	const direct = components?.directTotal ?? components?.direct ?? null;

	const sampleFrom = (base: number, normalIndex: number): IlluminationTerms => {
		if (!components) return zeroTerms();
		const at = (base + normalIndex) * 3;
		return {
			sky: tuple(components.sky, at),
			direct: direct ? tuple(direct, at) : [0, 0, 0],
			firstDiffuse: tuple(components.bounceOne, at),
			higherDiffuse: tuple(components.remaining, at),
			named: {},
		};
	};

	function sampleChart(position: Vec3, normal: Vec3): IlluminationTerms | null {
		if (!components) return null;
		for (const { chart, base } of chartRecords) {
			if (dot(chart.normal, normal) < 0.5) continue;
			const delta: Vec3 = [
				position[0] - chart.anchor[0],
				position[1] - chart.anchor[1],
				position[2] - chart.anchor[2],
			];
			if (Math.abs(dot(chart.normal, delta)) > 0.06) continue;
			const b = dot(delta, chart.inverseU);
			const c = dot(delta, chart.inverseV);
			const inside = chart.rectangle
				? b >= -1e-3 && c >= -1e-3 && b <= 1.001 && c <= 1.001
				: b >= -1e-3 && c >= -1e-3 && b + c <= 1.001;
			if (!inside) continue;
			const u = chart.rectangle ? b : b / Math.max(1e-5, 1 - c);
			const extentX = chart.width - 1;
			const extentY = chart.height - 1;
			const px = Math.min(extentX, Math.max(0, u * extentX));
			const py = Math.min(extentY, Math.max(0, c * extentY));
			const x0 = Math.floor(px);
			const y0 = Math.floor(py);
			const x1 = Math.min(extentX, x0 + 1);
			const y1 = Math.min(extentY, y0 + 1);
			const fx = px - x0;
			const fy = py - y0;
			const normals = chartNormals(chart);
			const normalIndex = nearestNormal(normals, normal);
			const taps: [number, number, number][] = [
				[x0, y0, (1 - fx) * (1 - fy)],
				[x1, y0, fx * (1 - fy)],
				[x0, y1, (1 - fx) * fy],
				[x1, y1, fx * fy],
			];
			const result = zeroTerms() as {
				-readonly [K in keyof IlluminationTerms]: IlluminationTerms[K];
			};
			const sky: LinearRgb = [0, 0, 0];
			const directRgb: LinearRgb = [0, 0, 0];
			const first: LinearRgb = [0, 0, 0];
			const higher: LinearRgb = [0, 0, 0];
			let weight = 0;
			for (const [tx, ty, w] of taps) {
				const local = (ty * chart.width + tx) * SURFACE_NORMALS + normalIndex;
				const terms = sampleFrom(base, local);
				addScaled(sky, terms.sky, w);
				addScaled(directRgb, terms.direct, w);
				addScaled(first, terms.firstDiffuse, w);
				addScaled(higher, terms.higherDiffuse, w);
				weight += w;
			}
			if (weight > 0) {
				result.sky = sky;
				result.direct = directRgb;
				result.firstDiffuse = first;
				result.higherDiffuse = higher;
				return result;
			}
		}
		return null;
	}

	function sampleSites(position: Vec3, normal: Vec3): IlluminationTerms {
		if (!components || !input.grid || activeBase.size === 0) return zeroTerms();
		const grid = input.grid;
		const [w, h] = grid.dimensions;
		const local: Vec3 = [
			(position[0] - grid.origin[0]) / grid.spacing,
			(position[1] - grid.origin[1]) / grid.spacing,
			(position[2] - grid.origin[2]) / grid.spacing,
		];
		const x0 = Math.min(w - 1, Math.max(0, Math.floor(local[0])));
		const y0 = Math.min(h - 1, Math.max(0, Math.floor(local[1])));
		const z0 = Math.min(grid.dimensions[2] - 1, Math.max(0, Math.floor(local[2])));
		const x1 = Math.min(w - 1, x0 + 1);
		const y1 = Math.min(h - 1, y0 + 1);
		const z1 = Math.min(grid.dimensions[2] - 1, z0 + 1);
		const fx = Math.min(1, Math.max(0, local[0] - x0));
		const fy = Math.min(1, Math.max(0, local[1] - y0));
		const fz = Math.min(1, Math.max(0, local[2] - z0));
		const normalIndex = nearestNormal(SITE_NORMALS, normal);
		const sky: LinearRgb = [0, 0, 0];
		const directRgb: LinearRgb = [0, 0, 0];
		const first: LinearRgb = [0, 0, 0];
		const higher: LinearRgb = [0, 0, 0];
		let total = 0;
		for (const [cx, cy, cz, weight] of [
			[x0, y0, z0, (1 - fx) * (1 - fy) * (1 - fz)],
			[x1, y0, z0, fx * (1 - fy) * (1 - fz)],
			[x0, y1, z0, (1 - fx) * fy * (1 - fz)],
			[x1, y1, z0, fx * fy * (1 - fz)],
			[x0, y0, z1, (1 - fx) * (1 - fy) * fz],
			[x1, y0, z1, fx * (1 - fy) * fz],
			[x0, y1, z1, (1 - fx) * fy * fz],
			[x1, y1, z1, fx * fy * fz],
		] as const) {
			if (weight <= 0) continue;
			const index = cx + w * (cy + h * cz);
			const base = activeBase.get(index);
			if (base === undefined) continue;
			const terms = sampleFrom(base, normalIndex);
			addScaled(sky, terms.sky, weight);
			addScaled(directRgb, terms.direct, weight);
			addScaled(first, terms.firstDiffuse, weight);
			addScaled(higher, terms.higherDiffuse, weight);
			total += weight;
		}
		if (total <= 0) return zeroTerms();
		return {
			sky: sky.map((v) => v / total) as LinearRgb,
			direct: directRgb.map((v) => v / total) as LinearRgb,
			firstDiffuse: first.map((v) => v / total) as LinearRgb,
			higherDiffuse: higher.map((v) => v / total) as LinearRgb,
			named: {},
		};
	}

	return {
		key: input.key,
		generation: input.generation,
		source: input.source,
		qualified: input.qualified,
		sample(position, normal) {
			return sampleChart(position, normal) ?? sampleSites(position, normal);
		},
	};
}
