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
import { prepareSkyQuadrature, radianceExponent } from '../skylight/atlas';
import { fogDepth } from '../weather/bounds';
import { localSky, skyCell } from '../weather/field';
import type { SkyInput } from '../skylight/atlas';
import { directions, IRRADIANCE_SIZE, paddedOctTile } from '../skylight/sampling';
import type { SurfaceLayout } from '../skylight/surface-layout';
import { chartNormals, chartPosition } from '../skylight/surface-layout';
import type { OpticalScene } from '../optics/scene';
import type { CastWork, PatchSet } from './exchange';
import { segmentHits, type Box } from './retention';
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
import { directionSet } from './directions';
import { chartSamples, recordedSamples } from './display-pages';
import { castPoint, type PointRays, staleRays } from './display-rays';
import {
	type CastRays,
	castPointsTogether,
	hemisphereOf,
	type DisplayPoint,
	type PointHelp,
} from './point-blocks';
import { packBank, packDirectBank } from './display-pack';
import { directTotalAt } from './direct-total';
import { stream } from './random';
import {
	type Gathered,
	RESIDENT_RAY_BYTES,
	ResidentLost,
	type ResidentPoint,
	type ResidentRays,
	type SkySeen,
} from './resident-rays';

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
	/** Linear RGB per (point, normal): sky, one reflection, further reflections,
	 * the installed settled direct correction, and the complete direct irradiance
	 * from every emitter family without bounce attribution. */
	components: {
		sky: Float32Array;
		bounceOne: Float32Array;
		remaining: Float32Array;
		direct: Float32Array;
		directTotal?: Float32Array;
		normals: number;
	} | null;
	stats: {
		rays: number;
		recast: number;
		retained: number;
		uncertain: number;
		points: number;
		bytes: number;
		/** Bytes of rays that stay on the device which cast them; `bytes` has none of them. */
		deviceBytes: number;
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

/** What one display point gathered: per normal, and what it adds to the counts. */
type Recorded = {
	readonly values: Float64Array;
	readonly direct: Float64Array;
	readonly parts: Float64Array | null;
	readonly peak: number;
	readonly uncertain: number;
	readonly lost: number;
};

/** The rays of a point in the patches of now, and which of them have yet to be cast anew. */
type Carried = { readonly rays: PointRays; stale: readonly number[] };

type DirectRows = Map<string, DirectRow>;
export type DisplayState = {
	/** Rays that the host holds: none where they are `resident`. */
	points: Map<string, PointRays>;
	/** Rays that stay on the device which cast them, and what the host holds of their points. */
	resident?: { readonly rays: ResidentRays; readonly direct: Map<string, DirectRows> };
	/**
	 * Points of an older scene that a stopped update did not get to, in the patches of `set`. Rays
	 * that it had yet to cast name no patch (`staleRays`). Nothing reads their light.
	 */
	unfinished?: ReadonlyMap<string, PointRays>;
	set: PatchSet | null;
	/** What the points gathered, and the solution they read. */
	recorded?: {
		readonly solution: Float64Array;
		readonly components: boolean;
		readonly points: Map<string, Recorded>;
	};
	/** Fog volumes of the solve that produced these rays (site integration attenuation). */
	fog?: import('../weather/bounds').Fog;
};

export const displayPointKey = (level: DisplayLevel, origin: Vec3, hemisphere: Vec3 | null) =>
	`${level}|${origin.map((v) => v.toFixed(6)).join(',')}|${hemisphere?.map((v) => v.toFixed(6)).join(',') ?? 'sphere'}`;
const pointKey = displayPointKey;

/** Bytes of what the points of a level gathered. */
export function recordedBytes(state: DisplayState): number {
	let bytes = 0;
	for (const { values, direct, parts } of state.recorded?.points.values() ?? [])
		bytes += values.byteLength + direct.byteLength + (parts?.byteLength ?? 0);
	return bytes;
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

/**
 * The display for a solution. Should the device lose the rays that it holds before it has gathered
 * along them, all is done again on the host.
 */
export async function gatherDisplay(
	...asked: Parameters<typeof gatherWith>
): ReturnType<typeof gatherWith> {
	try {
		return await gatherWith(...asked);
	} catch (error) {
		if (!(error instanceof ResidentLost)) throw error;
		const help = asked[HELP];
		asked[HELP] = help ? { ...help, display: null } : null;
		return gatherWith(...asked);
	}
}
/** Where `gatherWith` is told who helps. */
const HELP = 10;

async function gatherWith(
	scene: OpticalScene,
	set: PatchSet,
	solved: { x: Float64Array; first: Float64Array; fog?: import('../weather/bounds').Fog },
	request: DisplayRequest,
	retained: {
		state: DisplayState;
		previous: PatchSet | null;
		reused: ReadonlySet<string>;
		boxes: readonly Box[];
		/** The scene, its materials and its lights are those the state was gathered for. */
		same?: boolean;
		/**
		 * Takes a way to what was gathered so far, for when the update is stopped; `null` when that
		 * is no more than was known before.
		 */
		onStart?: (soFar: () => DisplayState | null) => void;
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
	/** Who may cast some of the rays. */
	help: PointHelp | null = null,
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
		deviceBytes: 0,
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
	const next: DisplayState = {
		points: new Map(),
		set,
		fog: solved.fog && solved.fog.length > 0 ? solved.fog : undefined,
		recorded: {
			solution: solved.x,
			components: request.components === true,
			points: new Map(),
		},
	};
	const before = retained.state.recorded;
	const known =
		retained.same &&
		before?.solution === solved.x &&
		before.components === (request.components === true)
			? before.points
			: null;
	const above = hemisphereOf(ds);
	const { previous, reused, boxes } = retained;
	const wide = set.patches.length > 0x7fff;

	/** Rays of new points that were cast together, by point. */
	const together = new Map<string, CastRays>();
	const asked = new Map<string, DisplayPoint>();
	/** Points known from before in the patches of now, and which of their rays are to be cast. */
	const refreshed = new Map<string, Carried>();
	/** The rays that are known of a point, finished or not. */
	const oldOf = (key: string) =>
		retained.state.points.get(key) ?? retained.state.unfinished?.get(key);
	const carry = (old: PointRays, was: PatchSet): Carried => {
		const rays = { ...old, transmission: new Map(old.transmission), direct: new Map() };
		return { rays, stale: staleRays(was, set, reused, boxes, ds, rays) };
	};
	/** The settled direct samples that are known of a point. */
	const directOf = (key: string): DirectRows | undefined =>
		retained.state.resident?.direct.get(key) ?? oldOf(key)?.direct;
	/** The points whose light is asked for, once each. */
	const wanted = new Map<string, ResidentPoint & { readonly normals: readonly Vec3[] }>();
	const tileNormals = paddedOctTile(IRRADIANCE_SIZE);
	const normals = new Map<object, ReturnType<typeof chartNormals>>();
	const normalsOf = (chart: Parameters<typeof chartNormals>[0]) =>
		normals.get(chart) ?? normals.set(chart, chartNormals(chart)).get(chart)!;
	if (help) {
		const want = (origin: Vec3, hemisphere: Vec3 | null, own: readonly Vec3[]) => {
			const key = pointKey(request.level, origin, hemisphere);
			if (!wanted.has(key)) wanted.set(key, { key, origin, hemisphere, normals: own });
		};
		for (const origin of request.sites) if (origin) want(origin, null, tileNormals);
		let seen = 0;
		if (request.charts)
			for (const [chart, x, y] of recordedSamples(request.charts)) {
				if (++seen % 256 === 0) await checkpoint();
				want(chartPosition(chart, x, y), chart.normal, normalsOf(chart));
			}
	}
	/** Whether it is known of every point that is asked for what it still lacks. */
	let looked = !help;
	retained.onStart?.(() => {
		if (next.resident) {
			// Direct samples are drawn again after an edit, and come out the same.
			if (previous && !boxes.length)
				for (const [key, rows] of retained.state.resident?.direct ?? [])
					if (!next.resident.direct.has(key)) next.resident.direct.set(key, rows);
			return next;
		}
		if (!looked) return null;
		// The points of an older scene that it did not come to, in the patches of this one.
		const unfinished = new Map<string, PointRays>();
		const older = previous !== set || boxes.length ? retained.state.points.keys() : [];
		for (const key of previous ? [...older, ...(retained.state.unfinished?.keys() ?? [])] : []) {
			if (next.points.has(key) || (help && !refreshed.has(key))) continue;
			const old = oldOf(key)!;
			const { rays, stale } = refreshed.get(key) ?? carry(old, previous!);
			// Direct samples are drawn again after an edit, and come out the same.
			const kept = { ...rays, direct: boxes.length ? new Map() : old.direct };
			if (stale.length) unfinished.set(key, kept);
			else next.points.set(key, kept);
		}
		if (unfinished.size) next.unfinished = unfinished;
		// Rays that were cast already, of points that came no further. Rays know no light.
		for (const [key, rays] of together) {
			if (next.points.has(key)) continue;
			const { origin, hemisphere } = asked.get(key)!;
			next.points.set(key, { origin, indices: above(hemisphere), ...rays, direct: new Map() });
		}
		return next;
	});
	const followed = await help?.display?.follow({
		stride,
		points: [...wanted.values()],
		previous:
			previous && retained.state.resident
				? { rays: retained.state.resident.rays, set: previous }
				: null,
		set,
		reused,
		boxes,
		checkpoint,
		work,
		onStart(rays) {
			next.resident = { rays, direct: new Map() };
		},
	});
	if (followed) {
		next.resident = { rays: followed.rays, direct: next.resident?.direct ?? new Map() };
		stats.recast = followed.recast;
		stats.retained = followed.retained;
	} else next.resident = undefined;
	/** Has the host cast what is stale or new, with whoever helps it. */
	const castHere = async () => {
		if (!help) return;
		const points: DisplayPoint[] = [];
		const keys: string[] = [];
		let seen = 0;
		for (const [key, { origin, hemisphere }] of wanted) {
			if (++seen % 256 === 0) await checkpoint();
			const old = previous && oldOf(key);
			if (old) {
				const known = carry(old, previous);
				refreshed.set(key, known);
				if (known.stale.length === 0) continue;
				points.push({ origin, hemisphere, only: Uint16Array.from(known.stale) });
			} else {
				points.push({ origin, hemisphere });
				asked.set(key, points.at(-1)!);
			}
			keys.push(key);
		}
		looked = true;
		await castPointsTogether({
			scene,
			occurrences: set.occurrences,
			points,
			stride,
			wide,
			help,
			checkpoint,
			work,
			onCast: (i, rays) => {
				const known = refreshed.get(keys[i]!);
				if (!known) return void together.set(keys[i]!, rays);
				for (const [n, k] of known.stale.entries()) {
					known.rays.target[k] = rays.target[n]!;
					known.rays.distance[k] = rays.distance[n]!;
					const left = rays.transmission.get(n);
					if (left) known.rays.transmission.set(k, left);
					else known.rays.transmission.delete(k);
				}
				stats.recast += known.stale.length;
				stats.retained -= known.stale.length;
				known.stale = [];
			},
		});
	};
	if (!followed) await castHere();

	/** The settled direct samples of a point; those that nothing changed are kept. */
	const directRows = (key: string, origin: Vec3, hemisphere: Vec3 | null): DirectRows => {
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
		const old = previous ? directOf(key) : undefined;
		const rows: DirectRows = new Map();
		for (const source of settled.sources) {
			if (source.kind !== 'rect') continue;
			const prior = old?.get(source.key);
			// A changed emitter frame invalidates every sample; an unchanged one
			// keeps them, and only blockers that cross a segment recast.
			if (prior === undefined || prior.frame !== directFrame(source, settled.fog)) {
				rows.set(source.key, rebuild(source, prior !== undefined));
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
			rows.set(source.key, row);
		}
		return rows;
	};
	/** The rays of a point where the host holds them. */
	const acquire = async (key: string, origin: Vec3, hemisphere: Vec3 | null) => {
		await checkpoint();
		const old = oldOf(key);
		let rays: PointRays;
		if (old && previous) {
			const { rays: known, stale: left } = refreshed.get(key) ?? carry(old, previous);
			refreshed.delete(key);
			rays = known;
			for (const k of left) castPoint(scene, set, ds, rays, k, work);
			stats.recast += left.length;
			stats.retained += rays.target.length - left.length;
		} else {
			const indices = above(hemisphere);
			const ahead = together.get(key);
			rays = {
				origin,
				indices,
				...(ahead ?? {
					target: wide ? new Int32Array(indices.length) : new Int16Array(indices.length),
					distance: new Float32Array(indices.length),
					transmission: new Map(),
				}),
				direct: new Map(),
			};
			if (!ahead) for (let k = 0; k < indices.length; k++) castPoint(scene, set, ds, rays, k, work);
		}
		for (const [source, row] of directRows(key, origin, hemisphere)) rays.direct.set(source, row);
		next.points.set(key, rays);
		return rays;
	};

	/** Radiance of every patch, and of the sky in every direction, where nothing is in the way. */
	const lit = Float64Array.from(
		solved.x,
		(x, i) => solved.first[i]! / Math.PI + (x - solved.first[i]!) / Math.PI,
	);
	const open = Float64Array.from(sky.flat());
	const clear = !request.components && !solved.fog?.length && !request.sky?.field.weather;
	/** The same as `radiance` for most points, whose rays meet no glass and no fog. */
	const plainRadiance = (rays: PointRays, total: Float64Array): void => {
		const { target, indices } = rays;
		for (let k = 0, at = 0; k < target.length; k++, at += 3) {
			const t = target[k]!;
			if (t < 0 && t !== ESCAPE) {
				if (t === UNCERTAIN) stats.uncertain++;
				else if (t === BURIED || t === REMOVED) stats.lost++;
				total[at] = total[at + 1] = total[at + 2] = 0;
				continue;
			}
			const from = t < 0 ? open : lit;
			const i = 3 * (t < 0 ? indices[k]! : t);
			total[at] = from[i]!;
			total[at + 1] = from[i + 1]!;
			total[at + 2] = from[i + 2]!;
		}
	};
	const totals = new Map<number, Float64Array>();
	/** Room for the radiance of a point, used again for the next. */
	const totalOf = (n: number): Float64Array =>
		totals.get(n) ?? totals.set(n, new Float64Array(3 * n)).get(n)!;

	/** Incident radiance per direction of a point: total, and its three components. */
	const radiance = (rays: PointRays) => {
		const n = rays.target.length;
		const total = totalOf(n);
		if (clear && rays.transmission.size === 0) {
			plainRadiance(rays, total);
			return { total, parts: null };
		}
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
			const trans = rays.transmission.get(k);
			for (let c = 0; c < 3; c++) {
				let s = 0;
				let f = 0;
				let r = 0;
				if (t >= 0) {
					// A chord through an admitted solid scales the patch radiance it reaches.
					const scale = trans?.[c] ?? 1;
					f = (solved.first[t * 3 + c]! / Math.PI) * scale;
					r = ((solved.x[t * 3 + c]! - solved.first[t * 3 + c]!) / Math.PI) * scale;
				} else if (t === ESCAPE) s = (local ?? sky[rays.indices[k]!]!)[c]! * (trans?.[c] ?? 1);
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

	/** Cosine and solid angle of the directions in front of a normal, and where their values are. */
	type Weights = { readonly at: Uint16Array; readonly weight: Float64Array };
	/** Once per set of normals and hemisphere. */
	const weightsOf = new WeakMap<
		readonly Vec3[],
		{ indices: Uint16Array; weights: readonly Weights[] }
	>();
	const weigh = (normals: readonly Vec3[], indices: Uint16Array): readonly Weights[] => {
		const before = weightsOf.get(normals);
		if (before?.indices === indices) return before.weights;
		const weights = normals.map((normal): Weights => {
			const at = new Uint16Array(indices.length);
			const weight = new Float64Array(indices.length);
			let count = 0;
			for (let k = 0; k < indices.length; k++) {
				const j = indices[k]!;
				const d = ds.direction[j]!;
				const cosine = normal[0] * d[0] + normal[1] * d[1] + normal[2] * d[2];
				const w = Math.max(0, cosine) * ds.omega[j]!;
				if (w === 0) continue;
				at[count] = 3 * k;
				weight[count++] = w;
			}
			return { at: at.slice(0, count), weight: weight.slice(0, count) };
		});
		weightsOf.set(normals, { indices, weights });
		return weights;
	};
	/** Irradiance of `values` for one normal, into `out`. */
	const integrate = (
		{ at: from, weight }: Weights,
		values: Float64Array,
		out: Float64Array,
		at: number,
	) => {
		let r = 0;
		let g = 0;
		let b = 0;
		for (let k = 0; k < weight.length; k++) {
			const w = weight[k]!;
			const v = from[k]!;
			r += w * values[v]!;
			g += w * values[v + 1]!;
			b += w * values[v + 2]!;
		}
		out[at] = r;
		out[at + 1] = g;
		out[at + 2] = b;
	};

	// Gather everything in linear float first; the exponent depends on the peak.
	const siteValues: (Float64Array | null)[] = [];
	const siteDirect: (Float64Array | null)[] = [];
	const chartValues: Float64Array[] = [];
	const chartDirect: Float64Array[] = [];
	const componentSky: number[] = [];
	const componentFirst: number[] = [];
	const componentRest: number[] = [];
	const componentDirect: number[] = [];
	const componentDirectTotal: number[] = [];
	let peak = 0;
	/** What a point gathers from its rays, by normal: all of it, then its three parts. */
	type Light = {
		readonly values: Float64Array;
		readonly split: readonly Float64Array[] | null;
		readonly peak: number;
		readonly uncertain: number;
		readonly lost: number;
	};
	const lightHere = (rays: PointRays, normals: readonly Vec3[]): Light => {
		const doubts = { uncertain: stats.uncertain, lost: stats.lost };
		const { total, parts } = radiance(rays);
		let peak = 0;
		for (let i = 0; i < total.length; i++) if (total[i]! > peak) peak = total[i]!;
		const weights = weigh(normals, rays.indices);
		const over = (values: Float64Array) => {
			const out = new Float64Array(3 * normals.length);
			for (const [i, own] of weights.entries()) integrate(own, values, out, 3 * i);
			return out;
		};
		return {
			values: over(total),
			split: parts && [over(parts.sky), over(parts.first), over(parts.rest)],
			peak,
			uncertain: stats.uncertain - doubts.uncertain,
			lost: stats.lost - doubts.lost,
		};
	};
	/** What points gathered on the device that holds their rays. */
	const gatheredThere = new Map<string, Light>();
	if (followed) {
		const missing = [...wanted.values()].filter(({ key }) => !known?.has(key));
		const field = request.sky?.field.weather ? request.sky.field : null;
		const skies = new Map<string, SkySeen>();
		const seen = (origin: Vec3): SkySeen => {
			const name = field ? skyCell(origin).join() : '';
			let own = skies.get(name);
			if (!own)
				skies.set(
					name,
					(own = {
						name,
						radiance: () => (field ? ds.direction.map((d) => localSky(field, d, origin)) : sky),
					}),
				);
			return own;
		};
		const gather = async (sent: Float64Array, open: boolean): Promise<Gathered[]> => {
			const out = missing.length
				? await followed.rays.gather({
						points: missing,
						sent,
						sky: open && request.sky ? seen : null,
						fog: solved.fog,
						checkpoint,
					})
				: [];
			if (!out) throw new ResidentLost();
			return out;
		};
		const all = await gather(lit, true);
		const split = request.components
			? [
					await gather(new Float64Array(lit.length), true),
					await gather(
						solved.first.map((f) => f / Math.PI),
						false,
					),
					await gather(
						solved.x.map((x, i) => (x - solved.first[i]!) / Math.PI),
						false,
					),
				]
			: null;
		for (const [i, { key }] of missing.entries()) {
			const { values, peak, uncertain, lost, unknown } = all[i]!;
			// Light that is no number must show in the product, as it does where the host gathers.
			if (unknown) values.fill(Number.NaN);
			gatheredThere.set(key, {
				values,
				split: split && split.map((part) => part[i]!.values),
				peak,
				uncertain,
				lost,
			});
			stats.uncertain += uncertain;
			stats.lost += lost;
		}
	}
	const record = (
		{ origin, direct: rows }: { readonly origin: Vec3; readonly direct: DirectRows },
		light: Light,
		normals: readonly Vec3[],
	): Recorded => {
		const before = stats.uncertain;
		const corrections = normals.map((normal) => {
			const correction: Rgb = [0, 0, 0];
			directCorrection(settled, rows, origin, normal, correction);
			return correction;
		});
		let fullDirect: Float64Array | null = null;
		if (request.components) {
			const totalWork: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
			fullDirect = directTotalAt(scene, lights, origin, normals, {
				offset,
				samples: directSamples,
				seed,
				key: `${request.level}:${origin.join(',')}:${normals.length}`,
				fog: solved.fog,
				weather: request.sky?.field.weather,
				work: totalWork,
			});
			work.rays += totalWork.rays;
			work.triangles += totalWork.triangles;
			stats.uncertain += totalWork.uncertain;
		}
		const direct = new Float64Array(3 * normals.length);
		for (const [i, correction] of corrections.entries()) direct.set(correction, i * 3);
		// Per normal: sky, one reflection, further reflections, direct, direct total.
		const split = light.split ? new Float64Array(15 * normals.length) : null;
		if (split && light.split)
			for (let i = 0; i < normals.length; i++) {
				for (const [part, values] of light.split.entries())
					split.set(values.subarray(3 * i, 3 * i + 3), i * 15 + 3 * part);
				split.set(corrections[i]!, i * 15 + 9);
				if (fullDirect) split.set(fullDirect.subarray(i * 3, i * 3 + 3), i * 15 + 12);
			}
		return {
			values: light.values,
			direct,
			parts: split,
			peak: light.peak,
			uncertain: light.uncertain + stats.uncertain - before,
			lost: light.lost,
		};
	};
	/** A point's light: what it gathered before when nothing it reads has changed. */
	const sample = async (
		origin: Vec3,
		hemisphere: Vec3 | null,
		normals: readonly Vec3[],
	): Promise<Recorded> => {
		const key = pointKey(request.level, origin, hemisphere);
		let recorded = known?.get(key);
		if (recorded) {
			const direct = directOf(key) ?? new Map();
			if (next.resident) next.resident.direct.set(key, direct);
			else {
				const rays = retained.state.points.get(key)!;
				next.points.set(key, rays);
				stats.retained += rays.target.length;
			}
			for (const row of direct.values()) stats.direct.retained += row.count;
			stats.uncertain += recorded.uncertain;
			stats.lost += recorded.lost;
		} else if (next.resident) {
			await checkpoint();
			const direct = directRows(key, origin, hemisphere);
			next.resident.direct.set(key, direct);
			recorded = record({ origin, direct }, gatheredThere.get(key)!, normals);
		} else {
			const rays = await acquire(key, origin, hemisphere);
			recorded = record(rays, lightHere(rays, normals), normals);
		}
		next.recorded!.points.set(key, recorded);
		peak = Math.max(peak, recorded.peak);
		stats.points++;
		return recorded;
	};
	// Components follow pack order, so a page's are its parent's, resampled like its values.
	const keep = (split: Float64Array | null) => {
		for (let at = 0; split && at < split.length; at += 15) {
			componentSky.push(...split.subarray(at, at + 3));
			componentFirst.push(...split.subarray(at + 3, at + 6));
			componentRest.push(...split.subarray(at + 6, at + 9));
			componentDirect.push(...split.subarray(at + 9, at + 12));
			componentDirectTotal.push(...split.subarray(at + 12, at + 15));
		}
	};
	for (const origin of request.sites) {
		const recorded = origin ? await sample(origin, null, tileNormals) : null;
		siteValues.push(recorded?.values ?? null);
		siteDirect.push(recorded?.direct ?? null);
		keep(recorded?.parts ?? null);
	}
	if (request.charts)
		for (const recorded of await chartSamples(
			request.charts,
			(chart, x, y) => sample(chartPosition(chart, x, y), chart.normal, normalsOf(chart)),
			checkpoint,
		)) {
			if (recorded.parts) await checkpoint();
			chartValues.push(recorded.values);
			chartDirect.push(recorded.direct);
			keep(recorded.parts);
		}
	// Pack exactly as LF6 does (bounce.ts integrateSites / integrateCharts).
	for (const rgb of sky) peak = Math.max(peak, ...rgb);
	const exponent = radianceExponent(peak);
	const packed = await packBank(
		siteValues,
		chartValues,
		request.sites.length,
		request.charts,
		exponent,
	);
	const irradiance = packed.irradiance;
	const surface = packed.surface;
	const direct = await packDirectBank(
		settled.sources.length > 0,
		siteDirect,
		chartDirect,
		request.sites.length,
		request.charts,
	);
	const countDirect = (rows: DirectRows) => {
		for (const row of rows.values()) {
			stats.bytes += directBytes(row);
			stats.direct.bytes += directBytes(row);
			for (const uncertain of row.uncertain) stats.direct.uncertain += uncertain;
		}
	};
	if (next.resident) {
		stats.deviceBytes = RESIDENT_RAY_BYTES * next.resident.rays.rays;
		for (const rows of next.resident.direct.values()) countDirect(rows);
	}
	const shared = new Set<Uint16Array>();
	for (const rays of next.points.values()) {
		if (!shared.has(rays.indices)) stats.bytes += rays.indices.byteLength;
		shared.add(rays.indices);
		stats.bytes += rays.target.byteLength + rays.distance.byteLength + 16 * rays.transmission.size;
		countDirect(rays.direct);
	}
	stats.bytes += recordedBytes(next);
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
						directTotal: Float32Array.from(componentDirectTotal),
						normals: componentSky.length / 3,
					}
				: null,
			stats,
		},
		state: next,
	};
}
