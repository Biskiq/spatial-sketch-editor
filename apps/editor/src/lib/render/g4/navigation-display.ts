/**
 * G4 Stage 6b WS2 · navigation illumination raster term.
 *
 * The raster world surface carries the caustic term inside its own display
 * bank: local incident Q irradiance `E_c⁺` on the surface charts and the site
 * lattice (applied once by the material's direct diffuse response), plus, on the
 * charts, the light that comes back from the surfaces it lit: `B_c/π` of the
 * patches, gathered at each texel along the display's own rays as ordinary bounced
 * light is. A patch's own `(B_c − b_c)/π` is one number for half a metre of wall,
 * with the noise of that patch's rays in it. Everything is evaluated from the
 * retained D1 display rays and the resident caustic generation; no solve, no
 * new V1 rays and no world sampling run here.
 */
import type { Vec3 } from '../atmosphere/types';
import { directionSet } from '../diffuse/directions';
import { displayPointKey, type DisplayLevel, type DisplayState } from '../diffuse/display';
import type { PointRays } from '../diffuse/display-rays';
import { pageCorners, pageParents, recordedSamples } from '../diffuse/display-pages';
import { packBank, packChartBank, type PackCheckpoint } from '../diffuse/display-pack';
import type { PatchSet } from '../diffuse/exchange';
import { fogDepth } from '../weather/bounds';
import { radianceExponent } from '../skylight/atlas';
import { IRRADIANCE_SIZE, paddedOctTile } from '../skylight/sampling';
import {
	chartNormals,
	chartPosition,
	SURFACE_NORMALS,
	SURFACE_ORIGIN_OFFSET,
	type SurfaceChart,
	type SurfaceLayout,
} from '../skylight/surface-layout';
import type { Epoch } from '../optics/types';
import type { CausticCandidatePayload } from './caustic-producer';
import { createCausticBindingPointLookup, createCausticReceiverCellLookup } from './q-receiver';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { projectDisplayNonNegative } from './spectral-projection';

const PI = Math.PI;
/** Soft cooperative slice budget before yielding to the worker event loop.
 * Every loop ticks often enough to stay below the 16 ms watchdog. */
const SLICE_BUDGET_MS = 6;

/** Layout-stable navigation request from one installed D1 display level. */
export type CausticNavigationRequest = {
	readonly generationId: string;
	readonly epochKey: string;
	readonly level: DisplayLevel;
	readonly layoutKey: string;
	/** Active LF site origins by grid index (`null` when inactive). */
	readonly sites: readonly (Vec3 | null)[];
	/** LF surface chart layout the display bank was filled for. */
	readonly charts: SurfaceLayout | null;
};

export type CausticNavigationStats = {
	readonly level: DisplayLevel;
	readonly layoutKey: string;
	readonly generationId: string;
	readonly siteCount: number;
	readonly siteRays: number;
	readonly hitRays: number;
	/** Chart texels (not normals) evaluated and covered by a receiver binding. */
	readonly chartSamples: number;
	readonly mappedChartSamples: number;
	readonly unmappedChartSamples: number;
	readonly rawPeak: number;
	readonly returnPeak: number;
	readonly rawExponent: number;
	readonly returnDecode: number;
	readonly rawBytes: number;
	readonly returnBytes: number;
	readonly bytes: number;
	readonly zero: boolean;
};

/**
 * The two-channel navigation bank. `irradiance`/`surface` are the raw local
 * incident Q irradiance (shaded by the material's direct response once);
 * `returnSurface` is the irradiance that comes back from lit surfaces (charts only).
 */
export type CausticNavigationBank = {
	readonly level: DisplayLevel;
	readonly layoutKey: string;
	readonly generationId: string;
	readonly epochKey: string;
	readonly irradiance: Uint16Array;
	readonly exponent: number;
	readonly surface: { readonly values: Uint16Array; readonly decode: number } | null;
	readonly returnSurface: { readonly values: Uint16Array; readonly decode: number } | null;
	readonly stats: CausticNavigationStats;
	readonly labels: readonly string[];
};

export type CausticNavigationOutcome =
	| {
			readonly status: 'published';
			readonly epoch: Epoch;
			readonly generationId: string;
			readonly layoutKey: string;
			readonly level: DisplayLevel;
			readonly epochKey: string;
			readonly bank: CausticNavigationBank;
	  }
	| {
			readonly status: 'withheld';
			readonly epoch: Epoch;
			readonly reason: string;
			readonly labels: readonly string[];
	  }
	| { readonly status: 'cancelled' | 'superseded'; readonly epoch: Epoch; readonly reason: string };

export type CausticNavigationEvaluation = {
	readonly request: CausticNavigationRequest;
	readonly payload: CausticCandidatePayload;
	readonly display: { readonly state: DisplayState; readonly set: PatchSet | null } | null;
	readonly epoch: Epoch;
	readonly isLive: () => { readonly live: boolean; readonly reason?: string };
	readonly shouldStop: () => boolean;
	readonly pause: () => Promise<void>;
};

const nonEmpty = (value: unknown): value is string =>
	typeof value === 'string' && value.trim().length > 0;

/** Qualified readback differences subtract two solve terms. Their tolerance is
 * the absolute readback roundoff scaled by the cancelling magnitude, plus the
 * certified D1 error bound (doubled: the ordinary baseline solve carries its
 * own residual). */
const finiteNonNegativeScaled = (
	values: ArrayLike<number>,
	scales: ArrayLike<number> | undefined,
	length: number,
	solverBound = 0,
): boolean => {
	if (values.length !== length) return false;
	for (let i = 0; i < values.length; i++) {
		const value = values[i]!;
		const base = scales && scales.length === length ? Math.abs(scales[i]!) : 0;
		const tolerance = READBACK_ROUNDOFF * Math.max(1, base) + 2 * solverBound;
		if (!Number.isFinite(value) || value < -tolerance) return false;
	}
	return true;
};
/** Absorbs subtraction roundoff in qualified readback (for example
 * `total − firstResponse` for a patch with no return) without admitting a
 * genuinely negative radiance term. */
const READBACK_ROUNDOFF = 1e-9;

/** Spectral-first generations carry signed dual lanes; navigation projects them once for display. */
const isSpectralNavigationField = (field: {
	readonly channelSignedness?: readonly boolean[];
}): boolean => Array.isArray(field.channelSignedness) && field.channelSignedness.some(Boolean);

const finiteSignedScaled = (values: ArrayLike<number>, length: number): boolean => {
	if (values.length !== length) return false;
	for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i]!)) return false;
	return true;
};

/**
 * Project one signed or nonnegative triple to nonnegative display RGB (E2 once). Light that is
 * negative by less than `tolerance`, the error of the solves it is the difference of, is none.
 */
function projectNavigationTriple(
	values: ArrayLike<number>,
	offset: number,
	spectralFirst: boolean,
	tolerance?: number,
): [number, number, number] | null {
	const lane = [values[offset] ?? 0, values[offset + 1] ?? 0, values[offset + 2] ?? 0] as const;
	if (!lane.every(Number.isFinite)) return null;
	if (!spectralFirst) return [Math.max(0, lane[0]), Math.max(0, lane[1]), Math.max(0, lane[2])];
	const projection = projectDisplayNonNegative({ dual: lane }, 'rec709-display');
	if (projection.status !== 'feasible' || !projection.projectedRgb) {
		const size = Math.max(1, ...lane.map(Math.abs));
		return projection.yPre >= -(tolerance ?? READBACK_ROUNDOFF * size) ? [0, 0, 0] : null;
	}
	return [
		Math.max(0, projection.projectedRgb[0]),
		Math.max(0, projection.projectedRgb[1]),
		Math.max(0, projection.projectedRgb[2]),
	];
}

const withheld = (epoch: Epoch, reason: string, extra: readonly string[] = []) => ({
	status: 'withheld' as const,
	epoch,
	reason,
	labels: [...new Set([reason, 'g4-caustic-navigation', ...extra])].sort(),
});

const cancelled = (epoch: Epoch, reason: string) => ({
	status: 'cancelled' as const,
	epoch,
	reason,
});

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** Bindings whose plane can cover a chart (same oriented plane, generous tolerance). */
function chartCandidates(
	chart: SurfaceChart,
	bindings: readonly V1PatchChartBinding[],
): V1PatchChartBinding[] {
	const out: V1PatchChartBinding[] = [];
	for (const binding of bindings) {
		const { normal, origin } = binding.frame;
		if (dot(normal, chart.normal) <= 0.999) continue;
		const scale = Math.max(1, Math.sqrt(binding.area));
		const offset = Math.abs(dot(sub(chart.anchor, origin), normal));
		if (offset > 1e-3 * scale + 2 * SURFACE_ORIGIN_OFFSET) continue;
		out.push(binding);
	}
	return out.sort((a, b) => (a.patchKey < b.patchKey ? -1 : a.patchKey > b.patchKey ? 1 : 0));
}

/** How much light the two solves pass on whose difference is a readback, and their certified error. */
function solveErrorOf(
	{ ordinary, combined, provenance }: CausticCandidatePayload['readback'],
	channels: number,
) {
	const own = ordinary?.patches?.exitance;
	const both = combined?.patches?.exitance;
	const exitanceScale =
		own?.length === channels && both?.length === channels
			? Float64Array.from(own, (value, i) => Math.max(Math.abs(value), Math.abs(both[i]!)))
			: undefined;
	const certificate = provenance?.d1Certificate;
	const solverBound =
		certificate?.kind === 'd1-physical' &&
		Number.isFinite(certificate.bound) &&
		certificate.bound > 0
			? certificate.bound
			: 0;
	return { exitanceScale, solverBound };
}

/** What the luminance of patch `i` may fall below nothing by. */
const toleranceOf = (scales: ArrayLike<number> | undefined, i: number, solverBound: number) =>
	READBACK_ROUNDOFF *
		Math.max(1, scales?.[3 * i] ?? 0, scales?.[3 * i + 1] ?? 0, scales?.[3 * i + 2] ?? 0) +
	2 * solverBound;

export function validateCausticNavigationPayload(
	payload: CausticCandidatePayload,
	request: CausticNavigationRequest,
	epoch: Epoch,
): string | null {
	const { readback, field, mesh, bindings } = payload;
	if (!readback || readback.domain !== 'world') return 'q-readback-domain-mismatch';
	if (readback.causticStatus === 'off') return 'no-g4';
	if (readback.causticStatus === 'withheld') return 'd1-withheld';
	if (
		readback.causticStatus === 'provisional' ||
		readback.provenance?.fieldStatus === 'provisional'
	)
		return 'provisional-field-not-permitted';
	if (readback.causticStatus !== 'qualified' || !readback.qualified)
		return 'q-readback-unqualified';
	if (
		!readback.caustic.patches ||
		!readback.caustic.patches.bounce ||
		!readback.caustic.patches.total
	)
		return 'q-patch-return-unavailable';
	if (!field || field.status !== 'measured') return 'provisional-field-not-permitted';
	if (field.basisKey !== readback.provenance?.basisKey) return 'basis-key-mismatch';
	if (field.dimension !== 3) return 'invalid-caustic-navigation-dimension';
	const spectralFirst = isSpectralNavigationField(field);
	if (!mesh || !Array.isArray(mesh.cells)) return 'invalid-caustic-navigation-field';
	if (!Array.isArray(bindings) || bindings.length === 0)
		return 'invalid-caustic-navigation-bindings';
	const patchKeys = readback.ordinary?.patches?.keys;
	if (!Array.isArray(patchKeys) || patchKeys.length === 0) return 'patch-key-mismatch';
	const count = patchKeys.length;
	const channels = 3 * count;
	const total = readback.caustic.patches.total;
	const bounce = readback.caustic.patches.bounce;
	const firstResponse = readback.caustic.patches.firstResponse;
	const { exitanceScale, solverBound } = solveErrorOf(readback, channels);
	const bounceScale = new Float64Array(channels);
	for (let i = 0; i < channels; i++)
		bounceScale[i] = Math.max(
			exitanceScale?.[i] ?? 0,
			Math.abs(total[i] ?? 0),
			Math.abs(firstResponse?.[i] ?? 0),
		);
	if (spectralFirst) {
		if (!finiteSignedScaled(total, channels)) return 'invalid-caustic-navigation-total';
		if (!finiteSignedScaled(bounce, channels)) return 'invalid-caustic-navigation-bounce';
		for (let i = 0; i < count; i++) {
			const of = (scale: ArrayLike<number> | undefined) => toleranceOf(scale, i, solverBound);
			if (projectNavigationTriple(total, i * 3, true, of(exitanceScale)) === null)
				return 'invalid-caustic-navigation-total';
			if (projectNavigationTriple(bounce, i * 3, true, of(bounceScale)) === null)
				return 'invalid-caustic-navigation-bounce';
		}
	} else {
		if (!finiteNonNegativeScaled(total, exitanceScale, channels, solverBound))
			return 'invalid-caustic-navigation-total';
		if (!finiteNonNegativeScaled(bounce, bounceScale, channels, solverBound))
			return 'invalid-caustic-navigation-bounce';
	}
	if (!nonEmpty(request.layoutKey)) return 'stale-layout';
	if (!(request.level === 'coarse' || request.level === 'fine')) return 'invalid-display-level';
	if (!Array.isArray(request.sites)) return 'invalid-navigation-sites';
	void epoch;
	return null;
}

type LayoutValidation =
	| { readonly status: 'ok' }
	| { readonly status: 'stale-layout' }
	| { readonly status: 'stopped'; readonly outcome: CausticNavigationOutcome };

async function validateDisplayLayout(
	request: CausticNavigationRequest,
	display: { state: DisplayState; set: PatchSet | null } | null,
	expired: () => boolean,
	yieldSlice: () => Promise<CausticNavigationOutcome | null>,
): Promise<LayoutValidation> {
	if (!display || !display.set || display.set.patches.length === 0)
		return { status: 'stale-layout' };
	const { points: here, resident } = display.state;
	const points = resident?.rays ?? here;
	for (const origin of request.sites) {
		if (!origin) continue;
		if (expired()) {
			const stop = await yieldSlice();
			if (stop) return { status: 'stopped', outcome: stop };
		}
		if (!points.has(displayPointKey(request.level, origin, null)))
			return { status: 'stale-layout' };
	}
	if (request.charts) {
		// Page charts are resampled from their traced coarse parent (display-pages):
		// their own texel points are not in the retained display state.
		const parents = pageParents(request.charts);
		for (const [index, chart] of request.charts.charts.entries()) {
			if (chart.cuts === null || parents.has(index)) continue;
			for (let y = 0; y < chart.height; y++)
				for (let x = 0; x < chart.width; x++) {
					if (expired()) {
						const stop = await yieldSlice();
						if (stop) return { status: 'stopped', outcome: stop };
					}
					const position = chartPosition(chart, x, y);
					if (!points.has(displayPointKey(request.level, position, chart.normal)))
						return { status: 'stale-layout' };
				}
		}
	}
	return { status: 'ok' };
}

/**
 * Evaluate the navigation bank for one installed display layout from the
 * retained D1 display state and one qualified resident caustic generation.
 * Every loop yields on an elapsed-time slice budget and re-checks liveness, so
 * a released generation never packs and no worker task exceeds the watchdog.
 */
export async function evaluateCausticNavigation(
	evaluation: CausticNavigationEvaluation,
): Promise<CausticNavigationOutcome> {
	const { request, payload, display, epoch, isLive, shouldStop, pause } = evaluation;
	let sliceStart = performance.now();
	const expired = (): boolean => performance.now() - sliceStart >= SLICE_BUDGET_MS;

	const yieldSlice = async (): Promise<CausticNavigationOutcome | null> => {
		await pause();
		sliceStart = performance.now();
		if (shouldStop()) return cancelled(epoch, 'superseded');
		const live = isLive();
		if (!live.live) return withheld(epoch, live.reason ?? 'generation-released');
		return null;
	};
	const stopNow = async (): Promise<CausticNavigationOutcome | null> => {
		if (!expired()) return null;
		return yieldSlice();
	};

	const earlyLive = isLive();
	if (!earlyLive.live) return withheld(epoch, earlyLive.reason ?? 'generation-released');
	const invalid = validateCausticNavigationPayload(payload, request, epoch);
	if (invalid !== null) return withheld(epoch, invalid);
	const layoutCheck = await validateDisplayLayout(request, display, expired, yieldSlice);
	if (layoutCheck.status === 'stale-layout') return withheld(epoch, 'stale-layout');
	if (layoutCheck.status === 'stopped') return layoutCheck.outcome;

	const { readback, field, mesh, bindings } = payload;
	const spectralFirst = isSpectralNavigationField(field);
	const set = display!.set!;
	const state = display!.state;
	const patchKeys = readback.ordinary.patches.keys;
	const patchTotal = readback.caustic.patches!.total;
	const patchIndexByKey = new Map<string, number>();
	for (let i = 0; i < patchKeys.length; i++) {
		const key = patchKeys[i]!;
		if (patchIndexByKey.has(key)) return withheld(epoch, 'patch-key-mismatch');
		patchIndexByKey.set(key, i);
	}
	// Pre-indexed once per build: per-texel chart mapping allocates no arrays
	// and scans only the binding's own receiver cells and prepared triangles.
	const cellLookup = createCausticReceiverCellLookup(mesh);

	const stride = request.level === 'coarse' ? 2 : 1;
	const ds = directionSet(stride);
	const fog = state.fog ?? null;
	const siteValues: (Float64Array | null)[] = [];
	const chartRaw: Float64Array[] = [];
	const chartReturn: Float64Array[] = [];
	let siteRays = 0;
	let hitRays = 0;
	let rawPeak = 0;
	let returnPeak = 0;
	let chartSamples = 0;
	let mappedChartSamples = 0;

	/** What each patch sends on, as radiance; patches without an entry in the solve are `NaN`. */
	const sent = new Float64Array(3 * set.patches.length);
	const { exitanceScale, solverBound } = solveErrorOf(readback, patchTotal.length);
	for (const [target, patch] of set.patches.entries()) {
		const pi = patchIndexByKey.get(patch.key);
		const total =
			pi === undefined
				? null
				: spectralFirst
					? projectNavigationTriple(
							patchTotal,
							pi * 3,
							true,
							toleranceOf(exitanceScale, pi, solverBound),
						)
					: [patchTotal[pi * 3]!, patchTotal[pi * 3 + 1]!, patchTotal[pi * 3 + 2]!];
		if (pi !== undefined && total === null)
			return withheld(epoch, 'invalid-caustic-navigation-total');
		for (let c = 0; c < 3; c++) sent[target * 3 + c] = (total?.[c] ?? Number.NaN) / PI;
	}
	/** Cosine times solid angle of every direction, for the normals of a chart or of the lattice. */
	const weightsOf = new Map<string, Float64Array>();
	const weigh = (normal: Vec3): Float64Array => {
		const key = normal.join(',');
		let weights = weightsOf.get(key);
		if (weights === undefined) {
			weights = Float64Array.from(
				ds.direction,
				(d, j) => Math.max(0, dot(normal, d)) * ds.omega[j]!,
			);
			weightsOf.set(key, weights);
		}
		return weights;
	};
	const met = new Uint32Array(ds.direction.length);
	const light = new Float64Array(3 * ds.direction.length);
	/** Irradiance at a display point, for each normal, or null where it meets an unknown patch. */
	const gather = (rays: PointRays, normals: readonly Float64Array[]): Float64Array | null => {
		const count = rays.target.length;
		siteRays += count;
		let hits = 0;
		for (let k = 0; k < count; k++) {
			const target = rays.target[k]!;
			if (target < 0) continue;
			let red = sent[target * 3]!;
			let green = sent[target * 3 + 1]!;
			let blue = sent[target * 3 + 2]!;
			// A ray that names no patch of this solve reads NaN or nothing at all.
			if (!Number.isFinite(red)) return null;
			const j = rays.indices[k]!;
			if (fog && fog.length > 0) {
				const beer = Math.exp(-fogDepth(fog, rays.origin, ds.direction[j]!, rays.distance[k]!));
				red *= beer;
				green *= beer;
				blue *= beer;
			}
			const sheet = rays.transmission.size > 0 ? rays.transmission.get(k) : undefined;
			if (sheet) {
				red *= sheet[0];
				green *= sheet[1];
				blue *= sheet[2];
			}
			met[hits] = j;
			light[3 * hits] = red;
			light[3 * hits + 1] = green;
			light[3 * hits + 2] = blue;
			hits++;
		}
		hitRays += hits;
		const values = new Float64Array(3 * normals.length);
		for (let n = 0; n < normals.length; n++) {
			const weights = normals[n]!;
			let red = 0;
			let green = 0;
			let blue = 0;
			for (let h = 0; h < hits; h++) {
				const w = weights[met[h]!]!;
				red += w * light[3 * h]!;
				green += w * light[3 * h + 1]!;
				blue += w * light[3 * h + 2]!;
			}
			values[3 * n] = red;
			values[3 * n + 1] = green;
			values[3 * n + 2] = blue;
		}
		return values;
	};

	/** What points gathered on the device that holds their rays. */
	const there = new Map<string, Float64Array>();
	if (state.resident) {
		const points: { key: string; normals: readonly Vec3[] }[] = [];
		const tile = paddedOctTile(IRRADIANCE_SIZE);
		for (const origin of request.sites)
			if (origin) points.push({ key: displayPointKey(request.level, origin, null), normals: tile });
		const normals = new Map<object, readonly Vec3[]>();
		for (const [chart, x, y] of request.charts ? recordedSamples(request.charts) : []) {
			if (!normals.has(chart)) normals.set(chart, chartNormals(chart));
			const key = displayPointKey(request.level, chartPosition(chart, x, y), chart.normal);
			points.push({ key, normals: normals.get(chart)! });
			const stop = await stopNow();
			if (stop) return stop;
		}
		let stopped: CausticNavigationOutcome | null = null;
		const gathered = await state.resident.rays
			.gather({
				points,
				sent,
				sky: null,
				fog: fog ?? undefined,
				async checkpoint() {
					stopped = await stopNow();
					if (stopped) throw stopped;
				},
			})
			.catch((error) => {
				if (error !== stopped) throw error;
				return null;
			});
		if (stopped) return stopped;
		if (!gathered) return withheld(epoch, 'display-rays-lost');
		for (const [i, { values, hits, unknown }] of gathered.entries()) {
			if (unknown) return withheld(epoch, 'patch-key-mismatch');
			hitRays += hits;
			there.set(points[i]!.key, values);
		}
		siteRays += state.resident.rays.rays;
	}
	/** Light that came back to a point; a string says why there is none. */
	const cameTo = (key: string, normals: readonly Float64Array[]): Float64Array | string => {
		if (state.resident) return there.get(key) ?? 'stale-layout';
		const rays = state.points.get(key);
		return rays ? (gather(rays, normals) ?? 'patch-key-mismatch') : 'stale-layout';
	};

	// The site lattice: what comes back and what arrives are one incident irradiance there.
	const tileWeights = paddedOctTile(IRRADIANCE_SIZE).map(weigh);
	for (const origin of request.sites) {
		if (!origin) {
			siteValues.push(null);
			continue;
		}
		const stop = await stopNow();
		if (stop) return stop;
		const values = cameTo(displayPointKey(request.level, origin, null), tileWeights);
		if (typeof values === 'string') return withheld(epoch, values);
		for (const value of values) rawPeak = Math.max(rawPeak, value);
		siteValues.push(values);
	}

	// The surface charts: raw local incident irradiance at the texel, and what comes back to it.
	if (request.charts) {
		const layout = request.charts;
		// A page reads its parent's texels, as its ordinary light does.
		const parents = pageParents(layout);
		const traced = new Map<number, Float64Array[]>();
		for (const [index, chart] of layout.charts.entries()) {
			if (chart.cuts === null || parents.has(index)) continue;
			const own: Float64Array[] = [];
			const weights = chartNormals(chart).map(weigh);
			for (let y = 0; y < chart.height; y++)
				for (let x = 0; x < chart.width; x++) {
					const at = chartPosition(chart, x, y);
					if (expired()) {
						const stop = await yieldSlice();
						if (stop) return stop;
					}
					const values = cameTo(displayPointKey(request.level, at, chart.normal), weights);
					if (typeof values === 'string') return withheld(epoch, values);
					own.push(values);
				}
			traced.set(index, own);
		}
		const cameBack = (index: number, x: number, y: number): Float64Array => {
			const parent = parents.get(index);
			const chart = layout.charts[index]!;
			if (parent === undefined) return traced.get(index)![y * chart.width + x]!;
			const of = layout.charts[parent]!;
			const values = new Float64Array(3 * SURFACE_NORMALS);
			for (const [k, share] of pageCorners(of, chartPosition(chart, x, y))) {
				const from = traced.get(parent)![k]!;
				for (let i = 0; i < values.length; i++) values[i]! += share * from[i]!;
			}
			// The rim of a page lies outside its parent's outermost samples.
			return values.map((value) => Math.max(0, value));
		};
		for (const [index, chart] of layout.charts.entries()) {
			if (chart.cuts === null) continue;
			const candidates = chartCandidates(chart, bindings);
			const pointLookup = createCausticBindingPointLookup(candidates);
			const normals = chartNormals(chart);
			const offset: Vec3 = [
				chart.normal[0] * SURFACE_ORIGIN_OFFSET,
				chart.normal[1] * SURFACE_ORIGIN_OFFSET,
				chart.normal[2] * SURFACE_ORIGIN_OFFSET,
			];
			for (let y = 0; y < chart.height; y++)
				for (let x = 0; x < chart.width; x++) {
					const stop = await stopNow();
					if (stop) return stop;
					chartSamples++;
					const sampled = chartPosition(chart, x, y);
					const point: Vec3 = [
						sampled[0] - offset[0],
						sampled[1] - offset[1],
						sampled[2] - offset[2],
					];
					const raw = [0, 0, 0];
					let returnTiled = cameBack(index, x, y);
					const match = candidates.length > 0 ? pointLookup.find(point) : null;
					if (match) {
						const patchIndex = patchIndexByKey.get(match.binding.patchKey);
						// D1 has no patch under glass, so nothing returns there; only the light through it does.
						const underGlass = match.binding.underDielectric === true;
						if (patchIndex === undefined && !underGlass)
							return withheld(epoch, 'patch-key-mismatch');
						const cell = cellLookup.find(match.binding, match.point);
						if (cell) {
							const fieldCell = field.cells[cell.cellId];
							if (!fieldCell) return withheld(epoch, 'invalid-caustic-navigation-field');
							const combined = fieldCell.combinedValues;
							if (
								!Array.isArray(combined) ||
								combined.length !== 3 ||
								combined.some(
									(v) => !Number.isFinite(v) || (!spectralFirst && v < -READBACK_ROUNDOFF),
								)
							)
								return withheld(epoch, 'invalid-caustic-navigation-field');
							const combinedDisplay = projectNavigationTriple(combined, 0, spectralFirst);
							if (combinedDisplay === null)
								return withheld(epoch, 'invalid-caustic-navigation-field');
							mappedChartSamples++;
							raw[0] = combinedDisplay[0];
							raw[1] = combinedDisplay[1];
							raw[2] = combinedDisplay[2];
							for (const value of raw) rawPeak = Math.max(rawPeak, value);
						}
						if (underGlass) returnTiled = new Float64Array(3 * SURFACE_NORMALS);
					}
					const rawTiled = new Float64Array(3 * SURFACE_NORMALS);
					for (const value of returnTiled) returnPeak = Math.max(returnPeak, value);
					for (let i = 0; i < normals.length; i++) {
						rawTiled[i * 3] = raw[0]!;
						rawTiled[i * 3 + 1] = raw[1]!;
						rawTiled[i * 3 + 2] = raw[2]!;
					}
					chartRaw.push(rawTiled);
					chartReturn.push(returnTiled);
				}
		}
	} else if (request.sites.length === 0) {
		return withheld(epoch, 'empty-navigation-layout');
	}

	const prePackStop = await stopNow();
	if (prePackStop) return prePackStop;

	// Sites and charts integrate `patchTotal/π`; charts carry local raw `E_c⁺` apart from it.
	const rawExponent = radianceExponent(rawPeak);
	let halted: CausticNavigationOutcome | null = null;
	const packCheckpoint: PackCheckpoint = () => {
		if (!expired()) return false;
		return yieldSlice().then((stop) => {
			if (stop) halted = stop;
			return stop !== null;
		});
	};
	const packedRaw = await packBank(
		siteValues,
		chartRaw,
		request.sites.length,
		request.charts,
		rawExponent,
		packCheckpoint,
	);
	if (!packedRaw) return halted ?? cancelled(epoch, 'superseded');
	const returnExponent = radianceExponent(returnPeak);
	const packedReturn = await packChartBank(
		chartReturn,
		request.charts,
		returnExponent,
		packCheckpoint,
	);
	if (halted) return halted;
	const finalStop = shouldStop() ? cancelled(epoch, 'superseded') : null;
	if (finalStop) return finalStop;
	const finalLive = isLive();
	if (!finalLive.live) return withheld(epoch, finalLive.reason ?? 'generation-released');
	const rawBytes = packedRaw.irradiance.byteLength + (packedRaw.surface?.values.byteLength ?? 0);
	const returnBytes = packedReturn?.values.byteLength ?? 0;
	const zero = rawPeak === 0 && returnPeak === 0;
	const stats: CausticNavigationStats = {
		level: request.level,
		layoutKey: request.layoutKey,
		generationId: request.generationId,
		siteCount: request.sites.reduce((total, site) => total + (site ? 1 : 0), 0),
		siteRays,
		hitRays,
		chartSamples,
		mappedChartSamples,
		unmappedChartSamples: chartSamples - mappedChartSamples,
		rawPeak,
		returnPeak,
		rawExponent,
		returnDecode: returnExponent === 0 ? 1 : 2 ** -returnExponent,
		rawBytes,
		returnBytes,
		bytes: rawBytes + returnBytes,
		zero,
	};
	const labels = new Set<string>([
		'g4-caustic-navigation',
		'caustic-navigation-raster',
		'qualified',
		'raw-local-irradiance',
		'gathered-return',
	]);
	if (stats.unmappedChartSamples > 0) labels.add('navigation-partial-receiver-coverage');
	if (zero) labels.add('navigation-zero');
	if (spectralFirst) {
		labels.add('linear-spectral-first');
		labels.add('display-projection-e2');
	}
	const bank: CausticNavigationBank = {
		level: request.level,
		layoutKey: request.layoutKey,
		generationId: request.generationId,
		epochKey: request.epochKey,
		irradiance: packedRaw.irradiance,
		exponent: rawExponent,
		surface: packedRaw.surface,
		returnSurface: packedReturn,
		stats,
		labels: [...labels].sort(),
	};
	return {
		status: 'published',
		epoch,
		generationId: request.generationId,
		layoutKey: request.layoutKey,
		level: request.level,
		epochKey: request.epochKey,
		bank,
	};
}
