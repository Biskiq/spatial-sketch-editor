/**
 * D1's display values for LF's surface charts in pack order (I2).
 *
 * D1 casts display rays for the complete coarse field only. A resident fine
 * page is optional presentation detail of LF's sky visibility: its D1 bounce and
 * settled-direct values are bilinear in its coarse parent, the field its
 * eviction reveals, so page residency never changes D1's ray work or retained
 * display state. A page without a traced parent is recorded like any chart.
 */
import type { Vec3 } from '../atmosphere/types';
import type { SurfaceChart, SurfaceLayout } from '../skylight/surface-layout';
import { chartPosition } from '../skylight/surface-layout';

type Recorded = { values: Float64Array; direct: Float64Array; parts: Float64Array | null };

/** Each resident page's coarse parent chart index (`parent|i,j` → `parent|cN`). */
export function pageParents(layout: SurfaceLayout): Map<number, number> {
	const coarse = new Map<string, number>();
	layout.charts.forEach((chart, index) => {
		if (chart.key && chart.cuts !== null) coarse.set(chart.key, index);
	});
	const parents = new Map<number, number>();
	for (const page of layout.pages) {
		const key = page.key.slice(0, page.key.lastIndexOf('|'));
		const parent = coarse.get(`${key}|c${layout.coarseLevel}`);
		if (parent !== undefined) parents.set(page.chart, parent);
	}
	return parents;
}

/** Grid coordinates of a world point on a chart (inverse of `chartPosition`). */
function gridOf(chart: SurfaceChart, p: Vec3): [number, number] {
	const d = [p[0] - chart.anchor[0], p[1] - chart.anchor[1], p[2] - chart.anchor[2]];
	const dot = (a: Vec3) => d[0]! * a[0] + d[1]! * a[1] + d[2]! * a[2];
	// Linear across the parent's 0.1% perimeter margin (a page's edge samples sit in it).
	const clamp = (t: number) => Math.min(1.002, Math.max(-0.002, (t - 0.001) / 0.998));
	const v = dot(chart.inverseV);
	const u = dot(chart.inverseU) / (chart.rectangle || v >= 1 ? 1 : 1 - v);
	return [clamp(u) * (chart.width - 1), clamp(v) * (chart.height - 1)];
}

/** The samples of a chart around a point and their shares, which add up to one. */
export function pageCorners(chart: SurfaceChart, p: Vec3): [sample: number, share: number][] {
	if (chart.width < 2 || chart.height < 2) return [[0, 1]];
	const [gx, gy] = gridOf(chart, p);
	const x0 = Math.max(0, Math.min(Math.floor(gx), chart.width - 2));
	const y0 = Math.max(0, Math.min(Math.floor(gy), chart.height - 2));
	const [fx, fy] = [gx - x0, gy - y0];
	const at = y0 * chart.width + x0;
	return [
		[at, (1 - fx) * (1 - fy)],
		[at + 1, fx * (1 - fy)],
		[at + chart.width, (1 - fx) * fy],
		[at + chart.width + 1, fx * fy],
	];
}

function bilinear(chart: SurfaceChart, own: readonly Recorded[], p: Vec3): Recorded {
	const corners = pageCorners(chart, p).map(([k, w]) => [own[k]!, w] as const);
	// The perimeter margin extrapolates slightly: irradiance channels clamp at
	// zero, while direct corrections (settled minus raster) keep their sign.
	const blend = (pick: (r: Recorded) => Float64Array | null, signed: (i: number) => boolean) => {
		const out = new Float64Array(pick(own[0]!)!.length);
		for (const [r, w] of corners)
			if (w !== 0) for (let i = 0; i < out.length; i++) out[i] += w * pick(r)![i]!;
		for (let i = 0; i < out.length; i++) if (!signed(i)) out[i] = Math.max(0, out[i]!);
		return out;
	};
	return {
		values: blend(
			(r) => r.values,
			() => false,
		),
		direct: blend(
			(r) => r.direct,
			() => true,
		),
		// Per normal, 15 floats: sky, first, rest, direct correction (9..11), direct total.
		parts:
			own[0]!.parts &&
			blend(
				(r) => r.parts,
				(i) => i % 15 >= 9 && i % 15 < 12,
			),
	};
}

/** The chart samples that `chartSamples` records, in its order. */
export function* recordedSamples(layout: SurfaceLayout): Generator<[SurfaceChart, number, number]> {
	const parents = pageParents(layout);
	for (const [index, chart] of layout.charts.entries()) {
		if (chart.cuts === null || parents.has(index)) continue;
		for (let y = 0; y < chart.height; y++)
			for (let x = 0; x < chart.width; x++) yield [chart, x, y];
	}
}

/**
 * Every traced chart sample's display values in pack order: coarse charts (and
 * pages without a parent) recorded, pages resampled from their parent.
 */
export async function chartSamples(
	layout: SurfaceLayout,
	record: (chart: SurfaceChart, x: number, y: number) => Promise<Recorded>,
	checkpoint: () => Promise<void> = async () => {},
): Promise<Recorded[]> {
	const parents = pageParents(layout);
	const recorded = new Map<number, Recorded[]>();
	for (const [index, chart] of layout.charts.entries()) {
		if (chart.cuts === null || parents.has(index)) continue;
		const own: Recorded[] = [];
		for (let y = 0; y < chart.height; y++)
			for (let x = 0; x < chart.width; x++) own.push(await record(chart, x, y));
		recorded.set(index, own);
	}
	const out: Recorded[] = [];
	for (const [index, chart] of layout.charts.entries()) {
		if (chart.cuts === null) continue;
		const parent = parents.get(index);
		if (parent === undefined) {
			out.push(...recorded.get(index)!);
			continue;
		}
		const of = layout.charts[parent]!;
		const own = recorded.get(parent)!;
		for (let y = 0; y < chart.height; y++) {
			await checkpoint();
			for (let x = 0; x < chart.width; x++)
				out.push(
					of.width > 1 && of.height > 1 ? bilinear(of, own, chartPosition(chart, x, y)) : own[0]!,
				);
		}
	}
	return out;
}
