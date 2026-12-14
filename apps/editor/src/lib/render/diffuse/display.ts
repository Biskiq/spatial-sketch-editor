/**
 * D1 display products: the solved World field at LF's own receivers.
 *
 * LF owns where light is read (its visibility-aware site lattice for movable and
 * unchartered receivers, and its sided surface charts) and how it is packed (padded
 * octahedral irradiance tiles, nine oriented normals per chart texel, one decode
 * exponent). D1 replaces only what fills them: each site or chart texel casts V1
 * covered rays along LF's cube quadrature directions (`directions`, the same ones
 * LF5 and LF6 integrate), and each direction's incident radiance is
 * - the solved reflected exitance B/π of the receiving patch it first meets,
 * - LF's sky radiance for that direction times any admitted sheet transmission
 *   when it escapes,
 * - zero for a non-receiving side, an opaque surface behind a sheet, or uncertainty
 *   (counted).
 * The display bank therefore carries unreflected sky plus every diffuse reflection.
 * The G1 **settled direct correction** of the raster Area whose LTC open term it
 * replaces (`direct.ts`) travels in a second, signed bank: the raster Area's
 * open term stays the one open term, and the correction adds only the difference
 * to the settled finite-source result, so raster direct light is never counted
 * twice. A profiled Point needs no correction: its light color node applies the
 * Type C factor before the shadow map. The correction has its own bank because
 * it must take the **direct** diffuse response; the environment bank takes the
 * indirect response, and mixing them would shade the correction as bounce.
 *
 * `stride` 2 merges 2×2 blocks per cube face; `stride` 1 is the full quadrature.
 * Hits are retained compactly (target and distance per direction; directions are
 * implicit) so repaint and source edits re-evaluate without tracing, and a geometric
 * change recasts only segments that meet its bounds. The settled direct samples are
 * retained the same way, one row per replaced source.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	cosineWeights,
	prepareSkyQuadrature,
	radianceExponent,
	tileOffset,
} from '../skylight/atlas';
import { fogDepth } from '../weather/bounds';
import { localSky } from '../weather/field';
import type { SkyInput } from '../skylight/atlas';
import { directions, FACE_SIZE, IRRADIANCE_SIZE, paddedOctTile, unit } from '../skylight/sampling';
import type { SurfaceLayout } from '../skylight/surface-layout';
import { chartNormals, chartPosition } from '../skylight/surface-layout';
import type { OpticalScene } from '../optics/scene';
import { castRay, classify, countHit, type CastWork, type PatchSet } from './exchange';
import { samePatch, segmentHits, type Box } from './retention';
import { ENVELOPE } from './sources';
import { BURIED, ESCAPE, REMOVED, type DiffuseLight, type Rgb, UNCERTAIN } from './types';
import {
	castDirectSample,
	chooseDirectBranch,
	cloneDirectRow,
	directBytes,
	directCorrection,
	directFrame,
	DIRECT_STRIDE,
	emptyDirectRow,
	settledDirect,
	type DirectBranch,
	type DirectRow,
	type SettledDirect,
	type SettledRectSource,
} from './direct';
import { packBank, packDirectBank } from './display-pack';
import { stream } from './random';

const UP_NORMAL: Vec3 = [0, 1, 0];

export type DisplayLevel = 'coarse' | 'fine';

export type DisplayRequest = {
	level: DisplayLevel;
	/** LF site lattice: origins of active sites by grid index (`null` when inactive). */
	sites: (Vec3 | null)[];
	/** LF surface charts (`SurfaceLayout`, cuts as published). */
	charts: SurfaceLayout | null;
	/** LF4 sky (null at night/interior). */
	sky: SkyInput | null;
	/** Also return the separable components (Laboratory). */
	components?: boolean;
};

export type DisplayProduct = {
	weather?: import('../weather/bake').WeatherBank;
	level: DisplayLevel;
	/** LF6 `BounceResult` layout: padded octahedral tiles for the lattice. */
	irradiance: Uint16Array;
	exponent: number;
	surface: { values: Uint16Array; decode: number } | null;
	/**
	 * The settled direct correction as its own packed, signed bank (irradiance,
	 * its own exponent) plus the same values per display point and normal for the
	 * Laboratory. `null` when no raster preview is replaced.
	 */
	direct: {
		irradiance: Uint16Array;
		exponent: number;
		surface: { values: Uint16Array; decode: number } | null;
	} | null;
	/** Linear RGB per (point, normal): sky, one reflection, further reflections, and
	 * the installed settled direct correction. */
	components: {
		sky: Float32Array;
		bounceOne: Float32Array;
		remaining: Float32Array;
		direct: Float32Array;
		normals: number;
	} | null;
	stats: {
		rays: number;
		recast: number;
		retained: number;
		uncertain: number;
		points: number;
		bytes: number;
		/** Directions (over every retained and new ray) that met cut-away or buried area. */
		lost: number;
		/** Packed half texels that are ±Inf or NaN; any one makes the product invalid. */
		nonFinite: number;
		/**
		 * The settled direct correction installed in this bank: which raster previews
		 * it replaces, the samples it retained and recast.
		 */
		direct: {
			points: number;
			/** V1 rays drawn, including the independent pilot in fog. */
			rays: number;
			/** Pilot samples drawn in fog to choose each row's estimator. */
			pilot: number;
			/** Retained rows whose pilot was re-run after a blocker crossed samples. */
			repilots: number;
			/** Rows built with each estimator (the pilot's choice). */
			branches: { plain: number; control: number };
			recast: number;
			retained: number;
			sources: number;
			uncertain: number;
			/** Retained direct bytes (rows only; the pilot is not retained). */
			bytes: number;
		};
	};
};

/** Half floats with an all-ones exponent (±Inf, NaN). */
function nonFiniteHalves(values: Uint16Array | undefined): number {
	let count = 0;
	if (values) for (const h of values) if ((h & 0x7c00) === 0x7c00) count++;
	return count;
}

type DirectionSet = {
	direction: Vec3[];
	omega: Float64Array;
	members: number[][];
};

const sets = new Map<number, DirectionSet>();

/** LF's directions, optionally merged into stride × stride blocks per cube face. */
export function directionSet(stride: number): DirectionSet {
	let set = sets.get(stride);
	if (set) return set;
	const direction: Vec3[] = [];
	const omega: number[] = [];
	const members: number[][] = [];
	for (let face = 0; face < 6; face++)
		for (let row = 0; row < FACE_SIZE; row += stride)
			for (let column = 0; column < FACE_SIZE; column += stride) {
				const block: number[] = [];
				for (let r = row; r < row + stride; r++)
					for (let c = column; c < column + stride; c++)
						block.push(face * FACE_SIZE ** 2 + r * FACE_SIZE + c);
				const sum = [0, 0, 0];
				let w = 0;
				for (const j of block) {
					const d = directions[j]!;
					for (let k = 0; k < 3; k++) sum[k] += d.direction[k]! * d.omega;
					w += d.omega;
				}
				direction.push(
					stride === 1 ? directions[block[0]!]!.direction : unit(sum as unknown as Vec3),
				);
				omega.push(w);
				members.push(block);
			}
	set = { direction, omega: Float64Array.from(omega), members };
	sets.set(stride, set);
	return set;
}

/** Retained hits of one display point along its direction subset. */
type PointRays = {
	origin: Vec3;
	indices: Int32Array;
	target: Int32Array;
	distance: Float32Array;
	transmission: Map<number, Vec3>;
	/** Retained finite-emitter samples of each replaced G1 source. */
	direct: Map<string, DirectRow>;
};

export type DisplayState = {
	points: Map<string, PointRays>;
	set: PatchSet | null;
};

const pointKey = (level: DisplayLevel, origin: Vec3, hemisphere: Vec3 | null) =>
	`${level}|${origin.map((v) => v.toFixed(6)).join(',')}|${hemisphere?.map((v) => v.toFixed(6)).join(',') ?? 'sphere'}`;

function castPoint(
	scene: OpticalScene,
	set: PatchSet,
	ds: DirectionSet,
	rays: PointRays,
	k: number,
	work: CastWork,
) {
	const d = ds.direction[rays.indices[k]!]!;
	const hit = classify(set, castRay(scene, rays.origin, d, work));
	countHit(work, hit.target);
	rays.target[k] = hit.target;
	rays.distance[k] = hit.distance;
	if (hit.target === ESCAPE && hit.transmission.some((t) => t !== 1))
		rays.transmission.set(k, hit.transmission);
	else rays.transmission.delete(k);
}

/**
 * Remap retained targets into `set`; recast records whose target patch was rebuilt or
 * whose segment meets a changed box.
 */
function refresh(
	scene: OpticalScene,
	previous: PatchSet,
	set: PatchSet,
	reused: ReadonlySet<string>,
	boxes: readonly Box[],
	ds: DirectionSet,
	rays: PointRays,
	work: CastWork,
) {
	let recast = 0;
	const d = new Float64Array(3);
	const o = Float64Array.from(rays.origin);
	for (let k = 0; k < rays.target.length; k++) {
		const t = rays.target[k]!;
		let stale = t === UNCERTAIN;
		if (t >= 0) {
			const patch = previous.patches[t]!;
			const mapped = samePatch(set, patch, reused);
			if (mapped === undefined) stale = true;
			else rays.target[k] = mapped;
		}
		if (!stale && boxes.length) {
			d.set(ds.direction[rays.indices[k]!]!);
			const length = Number.isFinite(rays.distance[k]!) ? rays.distance[k]! : ENVELOPE;
			stale = segmentHits(boxes, o, d, 0, length);
		}
		if (stale) {
			castPoint(scene, set, ds, rays, k, work);
			recast++;
		}
	}
	return recast;
}

/** Samples whose segment meets a changed box, or whose answer V1 could not certify. */
function staleDirect(row: DirectRow, start: Vec3, boxes: readonly Box[]): number[] {
	const stale: number[] = [];
	const d = new Float64Array(3);
	for (let k = 0; k < row.count; k++) {
		if (row.uncertain[k]) {
			stale.push(k);
			continue;
		}
		if (!boxes.length) continue;
		const at = k * DIRECT_STRIDE;
		if (Number.isNaN(row.data[at]!)) continue;
		const length = row.data[at + 3]!;
		if (!(length > 0)) continue;
		d[0] = row.data[at]!;
		d[1] = row.data[at + 1]!;
		d[2] = row.data[at + 2]!;
		if (segmentHits(boxes, start, d, 0, length)) stale.push(k);
	}
	return stale;
}

export async function gatherDisplay(
	scene: OpticalScene,
	set: PatchSet,
	solved: { x: Float64Array; first: Float64Array; fog?: import('../weather/bounds').Fog },
	request: DisplayRequest,
	retained: {
		state: DisplayState;
		previous: PatchSet | null;
		reused: ReadonlySet<string>;
		boxes: readonly Box[];
	},
	checkpoint: () => Promise<void>,
	/** Every physical source: the eligible raster previews are found here (`direct.ts`). */
	lights: readonly DiffuseLight[],
	/** Receiver-end geometric offset, metres (the engine's `options.offset`). */
	offset: number,
	/** Finite-emitter samples per display point per replaced source. */
	directSamples: number,
	/** Sample seed (the engine's `options.seed`). */
	seed: number,
): Promise<{ product: DisplayProduct; state: DisplayState }> {
	const stride = request.level === 'coarse' ? 2 : 1;
	const ds = directionSet(stride);
	const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	const directWork: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	const settled: SettledDirect = settledDirect(lights, solved.fog);
	// G1's auto pilot default. Fog only; the same 32 independent samples decide
	// every row at production's 32 measured samples, so settlement cost doubles
	// for the replaced previews and retained memory does not change.
	const pilotSamples = Math.min(32, directSamples);
	const stats = {
		rays: 0,
		recast: 0,
		retained: 0,
		uncertain: 0,
		points: 0,
		bytes: 0,
		lost: 0,
		nonFinite: 0,
		direct: {
			points: 0,
			rays: 0,
			pilot: 0,
			repilots: 0,
			branches: { plain: 0, control: 0 },
			recast: 0,
			retained: 0,
			sources: settled.sources.length,
			uncertain: 0,
			bytes: 0,
		},
	};
	// Sky per (merged) direction: LF's own quadrature samples, block-averaged.
	const lfSky = request.sky ? prepareSkyQuadrature(request.sky).samples : null;
	const sky = ds.members.map((block) => {
		const out = [0, 0, 0];
		if (!lfSky) return out as unknown as Vec3;
		let w = 0;
		for (const j of block) {
			const omega = directions[j]!.omega;
			for (let c = 0; c < 3; c++) out[c] += lfSky[j]![c]! * omega;
			w += omega;
		}
		return out.map((v) => v / w) as unknown as Vec3;
	});
	const next: DisplayState = { points: new Map(), set };
	const { previous, reused, boxes } = retained;

	const acquire = async (origin: Vec3, hemisphere: Vec3 | null) => {
		await checkpoint();
		const key = pointKey(request.level, origin, hemisphere);
		// The settled direct samples start off the receiver's own surface, exactly as
		// D1's shadow rays do; a site in open air needs no offset.
		const start: Vec3 = hemisphere
			? [
					origin[0] + hemisphere[0] * offset,
					origin[1] + hemisphere[1] * offset,
					origin[2] + hemisphere[2] * offset,
				]
			: origin;
		const sampleOf = (source: string) => stream(seed, `${key}#direct:${source}`);
		// Fog chooses plain or control per row from an independent pilot, with the
		// combined medium × V1 transmittance. The pilot is not retained; it only
		// decides which estimator the measured batch uses. A blocker edit re-runs
		// it for every retained row, so the branch never outlives the geometry.
		const pilotBranch = (source: SettledRectSource) => {
			const pilot = emptyDirectRow(directFrame(source, settled.fog), pilotSamples);
			const uv = stream(seed, `${key}#direct:${source.key}#pilot`);
			for (let k = 0; k < pilot.count; k++)
				castDirectSample(scene, source, start, pilot, k, uv, directWork);
			stats.direct.pilot += pilot.count;
			return chooseDirectBranch(source, pilot, start, hemisphere ?? UP_NORMAL, settled.fog);
		};
		/** A fresh row: every sample drawn in the current emitter frame. */
		const rebuild = (source: SettledRectSource, recast: boolean) => {
			const branch: DirectBranch =
				settled.volumetric && pilotSamples > 1 ? pilotBranch(source) : 'control';
			const row = emptyDirectRow(directFrame(source, settled.fog), directSamples, branch);
			stats.direct.branches[branch]++;
			const uv = sampleOf(source.key);
			for (let k = 0; k < row.count; k++)
				castDirectSample(scene, source, start, row, k, uv, directWork);
			if (recast) stats.direct.recast += row.count;
			stats.direct.points++;
			return row;
		};
		const old = retained.state.points.get(key);
		if (old && previous) {
			const rays: PointRays = {
				...old,
				target: old.target.slice(),
				distance: old.distance.slice(),
				transmission: new Map(old.transmission),
				direct: new Map(),
			};
			const recast = refresh(scene, previous, set, reused, boxes, ds, rays, work);
			stats.recast += recast;
			stats.retained += rays.target.length - recast;
			for (const source of settled.sources) {
				if (source.kind !== 'rect') continue;
				const prior = old.direct.get(source.key);
				// A changed emitter frame invalidates every sample; an unchanged one
				// keeps them, and only blockers that cross a segment recast.
				if (prior === undefined || prior.frame !== directFrame(source, settled.fog)) {
					rays.direct.set(source.key, rebuild(source, prior !== undefined));
					continue;
				}
				let row = cloneDirectRow(prior);
				const stale = staleDirect(row, start, boxes);
				const uv = sampleOf(source.key);
				for (const k of stale) castDirectSample(scene, source, start, row, k, uv, directWork);
				// Any blocker edit can change which branch has the lower variance,
				// even when it crosses no measured sample. Re-run the independent
				// pilot for every retained shadowed fog row on the same stream, so a
				// warm partial move matches a cold solve and the measured batch still
				// never selects its own branch.
				if (settled.volumetric && source.shadow && pilotSamples > 1 && boxes.length > 0) {
					stats.direct.repilots++;
					row = { ...row, branch: pilotBranch(source) };
				}
				stats.direct.recast += stale.length;
				stats.direct.retained += row.count - stale.length;
				rays.direct.set(source.key, row);
			}
			next.points.set(key, rays);
			return rays;
		}
		const indices: number[] = [];
		ds.direction.forEach((d, j) => {
			if (!hemisphere || d[0] * hemisphere[0] + d[1] * hemisphere[1] + d[2] * hemisphere[2] > 0)
				indices.push(j);
		});
		const rays: PointRays = {
			origin,
			indices: Int32Array.from(indices),
			target: new Int32Array(indices.length),
			distance: new Float32Array(indices.length),
			transmission: new Map(),
			direct: new Map(),
		};
		for (let k = 0; k < indices.length; k++) castPoint(scene, set, ds, rays, k, work);
		for (const source of settled.sources) {
			if (source.kind !== 'rect') continue;
			rays.direct.set(source.key, rebuild(source, false));
		}
		next.points.set(key, rays);
		return rays;
	};

	/** Incident radiance per direction of a point: total, and its three components. */
	const radiance = (rays: PointRays) => {
		const n = rays.target.length;
		const total = new Float64Array(3 * n);
		const parts = request.components
			? {
					sky: new Float64Array(3 * n),
					first: new Float64Array(3 * n),
					rest: new Float64Array(3 * n),
				}
			: null;
		for (let k = 0; k < n; k++) {
			const t = rays.target[k]!;
			const local =
				t === ESCAPE && request.sky?.field.weather
					? localSky(request.sky.field, ds.direction[rays.indices[k]!]!, rays.origin)
					: null;
			const beer = solved.fog?.length
				? Math.exp(
						-fogDepth(
							solved.fog,
							rays.origin,
							ds.direction[rays.indices[k]!]!,
							t >= 0 ? rays.distance[k]! : Infinity,
						),
					)
				: 1;
			if (t === UNCERTAIN) stats.uncertain++;
			else if (t === BURIED || t === REMOVED) stats.lost++;
			for (let c = 0; c < 3; c++) {
				let s = 0;
				let f = 0;
				let r = 0;
				if (t >= 0) {
					f = solved.first[t * 3 + c]! / Math.PI;
					r = (solved.x[t * 3 + c]! - solved.first[t * 3 + c]!) / Math.PI;
				} else if (t === ESCAPE)
					s = (local ?? sky[rays.indices[k]!]!)[c]! * (rays.transmission.get(k)?.[c] ?? 1);
				s *= beer;
				f *= beer;
				r *= beer;
				total[k * 3 + c] = s + f + r;
				if (parts) {
					parts.sky[k * 3 + c] = s;
					parts.first[k * 3 + c] = f;
					parts.rest[k * 3 + c] = r;
				}
			}
		}
		return { total, parts };
	};

	const integrate = (rays: PointRays, values: Float64Array, normal: Vec3) => {
		const out = [0, 0, 0];
		for (let k = 0; k < rays.target.length; k++) {
			const j = rays.indices[k]!;
			const d = ds.direction[j]!;
			const w = Math.max(0, normal[0] * d[0] + normal[1] * d[1] + normal[2] * d[2]) * ds.omega[j]!;
			if (w === 0) continue;
			for (let c = 0; c < 3; c++) out[c] += w * values[k * 3 + c]!;
		}
		return out;
	};

	// Gather everything in linear float first; the exponent depends on the peak.
	const tileNormals = paddedOctTile(IRRADIANCE_SIZE);
	const siteValues: (Float64Array | null)[] = [];
	const siteDirect: (Float64Array | null)[] = [];
	const chartValues: Float64Array[] = [];
	const chartDirect: Float64Array[] = [];
	const componentSky: number[] = [];
	const componentFirst: number[] = [];
	const componentRest: number[] = [];
	const componentDirect: number[] = [];
	let peak = 0;
	const record = (rays: PointRays, normals: readonly Vec3[]) => {
		const { total, parts } = radiance(rays);
		const corrections = normals.map((normal) => {
			const correction: Rgb = [0, 0, 0];
			directCorrection(settled, rays.direct, rays.origin, normal, correction);
			return correction;
		});
		for (const v of total) peak = Math.max(peak, v);
		const out = new Float64Array(3 * normals.length);
		const direct = new Float64Array(3 * normals.length);
		normals.forEach((n, i) => {
			out.set(integrate(rays, total, n), i * 3);
			direct.set(corrections[i]!, i * 3);
		});
		if (parts)
			normals.forEach((n, i) => {
				componentSky.push(...integrate(rays, parts.sky, n));
				componentFirst.push(...integrate(rays, parts.first, n));
				componentRest.push(...integrate(rays, parts.rest, n));
				componentDirect.push(...corrections[i]!);
			});
		stats.points++;
		return { values: out, direct };
	};
	for (const origin of request.sites) {
		const recorded = origin ? record(await acquire(origin, null), tileNormals) : null;
		siteValues.push(recorded?.values ?? null);
		siteDirect.push(recorded?.direct ?? null);
	}
	if (request.charts)
		for (const chart of request.charts.charts) {
			if (chart.cuts === null) continue;
			const normals = chartNormals(chart);
			for (let y = 0; y < chart.height; y++)
				for (let x = 0; x < chart.width; x++) {
					const recorded = record(await acquire(chartPosition(chart, x, y), chart.normal), normals);
					chartValues.push(recorded.values);
					chartDirect.push(recorded.direct);
				}
		}
	// Pack exactly as LF6 does (bounce.ts integrateSites / integrateCharts).
	for (const rgb of sky) peak = Math.max(peak, ...rgb);
	const exponent = radianceExponent(peak);
	const packed = packBank(siteValues, chartValues, request.sites.length, request.charts, exponent);
	const irradiance = packed.irradiance;
	const surface = packed.surface;
	const direct = packDirectBank(
		settled.sources.length > 0,
		siteDirect,
		chartDirect,
		request.sites.length,
		request.charts,
	);
	for (const rays of next.points.values()) {
		stats.bytes +=
			rays.indices.byteLength +
			rays.target.byteLength +
			rays.distance.byteLength +
			16 * rays.transmission.size;
		for (const row of rays.direct.values()) {
			stats.bytes += directBytes(row);
			stats.direct.bytes += directBytes(row);
			for (const uncertain of row.uncertain) stats.direct.uncertain += uncertain;
		}
	}
	work.rays += directWork.rays;
	work.triangles += directWork.triangles;
	stats.direct.rays = directWork.rays;
	stats.rays = work.rays;
	// A settled-direct sample V1 could not certify is an uncertain ray like any other.
	stats.uncertain += directWork.uncertain;
	stats.nonFinite =
		nonFiniteHalves(irradiance) +
		nonFiniteHalves(surface?.values) +
		nonFiniteHalves(direct?.irradiance) +
		nonFiniteHalves(direct?.surface?.values);
	return {
		product: {
			level: request.level,
			irradiance,
			exponent,
			surface,
			direct,
			components: request.components
				? {
						sky: Float32Array.from(componentSky),
						bounceOne: Float32Array.from(componentFirst),
						remaining: Float32Array.from(componentRest),
						direct: Float32Array.from(componentDirect),
						normals: componentSky.length / 3,
					}
				: null,
			stats,
		},
		state: next,
	};
}
