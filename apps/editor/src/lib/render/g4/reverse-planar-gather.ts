/**
 * G4 · CP3C.2 reverse planar direct-gather integral (C2a/C2b).
 *
 * The forward planar cohort (`planar-integrator.ts`) integrates the source ->
 * smooth sheet -> solid footprint in launch coordinates. This module is the
 * reverse counterpart for direct distant/sky light through one flat thin sheet:
 * for every sampled source direction (and, on rough sheets, every sampled
 * scatter direction) it clips the covered receiver footprint in the receiver
 * plane against the shared sheet aperture support and integrates the receiver
 * area analytically instead of sampling receiver points.
 *
 * Ownership comes from the frozen shared aperture discovery and source -> sheet
 * prefix. Only certified flat receiver cells with a single flat thin sheet and
 * no other scene occurrence, fog, weather shadow or rect emitter are integrated;
 * every unproved or heterogeneous case returns `certified: false` with a reason
 * so the caller can keep that cell on the general gather route. Smooth sheets
 * (`isPlanarSheetEligible`, roughness <= 0.045) use the exact frozen sheet law
 * and both deterministic branches; rough sheets use the production rough sheet
 * scatter. Sky emission is split into its halo and even parts with the same
 * `skySplit` as `receiver-gather.ts`.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { tangentFrame } from '../emitters/sampling';
import type { FlatSheet } from '../optics/flat-sheet';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit } from '../optics/types';
import { evaluateForwardSkyField, skyFieldCellOf } from './forward-emission';
import { scatterForwardSheet } from './forward-scattering';
import { isPlanarSheetEligible, smoothSheetTransfer } from './planar-sheet';
import {
	clipAffinePolygonBySupportPlanes,
	planarPrefixId,
	sheetSupportPlanes,
	type Point2,
	type Poly2,
	type SheetApertureSupport,
} from './planar-support';
import { clipPolyHalfPlane, poly2SignedArea } from './planar-words';
import {
	gatherStream,
	sampleDistant,
	skySplit,
	type GatheredSource,
	type GatherSheets,
	type ReceiverGatherContext,
} from './receiver-gather';

type SkySource = Extract<GatheredSource, { readonly kind: 'sky' }>;
import {
	receiverCellCoveredTriangles,
	type ReceiverCell,
	type ReceiverMesh,
} from './receiver-coverage';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';
import {
	SPECTRAL_BUNDLE_LANES,
	SpectralLanes,
	projectSpectralBundle,
	type SpectralBundlePayload,
} from './wavelength-lanes';

export type ReverseGatherReceiver = {
	readonly cellId: string;
	/** Scene occurrence path of the receiver surface; null refuses certification. */
	readonly occurrencePath: string | null;
	/** Unit receiver normal. */
	readonly normal: Vec3;
	/** World-space covered triangles, three corners each. */
	readonly triangles: readonly (readonly [Vec3, Vec3, Vec3])[];
	/** Covered surface area, m². */
	readonly coveredAreaM2: number;
};

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];

const norm = (a: Vec3): Vec3 | null => {
	const l = length(a);
	if (!Number.isFinite(l) || !(l > 0)) return null;
	return [a[0] / l, a[1] / l, a[2] / l];
};

/** Build the world-space reverse-gather receiver from a production mesh cell. */
export function prepareReverseGatherCell(
	mesh: ReceiverMesh,
	cell: ReceiverCell,
	binding: V1PatchChartBinding,
): ReverseGatherReceiver {
	const { origin, uAxis, vAxis, normal } = binding.frame;
	const triangles = receiverCellCoveredTriangles(mesh, cell).map(
		(tri) =>
			tri.corners.map(
				([u, v]): Vec3 => [
					origin[0] + u * uAxis[0] + v * vAxis[0],
					origin[1] + u * uAxis[1] + v * vAxis[1],
					origin[2] + u * uAxis[2] + v * vAxis[2],
				],
			) as unknown as readonly [Vec3, Vec3, Vec3],
	);
	let coveredAreaM2 = 0;
	for (const [a, b, c] of triangles) coveredAreaM2 += 0.5 * length(cross(sub(b, a), sub(c, a)));
	return {
		cellId: cell.cellId,
		occurrencePath: cell.occurrencePath,
		normal: [normal[0], normal[1], normal[2]],
		triangles,
		coveredAreaM2,
	};
}

type PlaneFrame = {
	readonly origin: Vec3;
	readonly eu: Vec3;
	readonly ev: Vec3;
	readonly normal: Vec3;
	readonly triangles: readonly Poly2[];
	/** Sum of the covered triangle areas in the receiver plane, m². */
	readonly areaM2: number;
};

function planeFrameOf(
	receiver: ReverseGatherReceiver,
):
	| { readonly ok: true; readonly frame: PlaneFrame }
	| { readonly ok: false; readonly reason: string } {
	if (!receiver.triangles.length) return { ok: false, reason: 'empty-receiver-cell' };
	const normal = norm(receiver.normal);
	if (!normal) return { ok: false, reason: 'invalid-receiver-normal' };
	const origin = receiver.triangles[0]![0];
	for (const tri of receiver.triangles)
		for (const v of tri)
			if (!v.every(Number.isFinite)) return { ok: false, reason: 'non-finite-receiver-cell' };
	const [eu, ev] = tangentFrame(normal);
	let extent = 0;
	for (const tri of receiver.triangles)
		for (const v of tri) extent = Math.max(extent, length(sub(v, origin)));
	const tolerance = 1e-6 * Math.max(1, extent);
	const triangles: Poly2[] = [];
	let areaM2 = 0;
	for (const tri of receiver.triangles) {
		for (const v of tri)
			if (Math.abs(dot(sub(v, origin), normal)) > tolerance)
				return { ok: false, reason: 'non-planar-receiver-cell' };
		const poly: Point2[] = tri.map(
			(v) => [dot(sub(v, origin), eu), dot(sub(v, origin), ev)] as const,
		);
		const twice = Math.abs(
			(poly[1]![0] - poly[0]![0]) * (poly[2]![1] - poly[0]![1]) -
				(poly[2]![0] - poly[0]![0]) * (poly[1]![1] - poly[0]![1]),
		);
		const area = twice / 2;
		if (area > 1e-12) {
			areaM2 += area;
			triangles.push(poly);
		}
	}
	if (!(areaM2 > 0)) return { ok: false, reason: 'degenerate-receiver-cell' };
	if (
		Number.isFinite(receiver.coveredAreaM2) &&
		receiver.coveredAreaM2 > 0 &&
		Math.abs(areaM2 - receiver.coveredAreaM2) > 1e-3 * Math.max(1, receiver.coveredAreaM2)
	)
		return { ok: false, reason: 'receiver-area-mismatch' };
	return { ok: true, frame: { origin, eu, ev, normal, triangles, areaM2 } };
}

function clipPolygonToSheet(
	frame: PlaneFrame,
	sheet: FlatSheet,
	rawDirection: Vec3,
): { readonly areaM2: number; readonly pieces: number } {
	const direction = norm(rawDirection);
	if (!direction) return { areaM2: 0, pieces: 0 };
	const ns = sheet.normal;
	const denom = dot(ns, direction);
	if (Math.abs(denom) < 1e-9) return { areaM2: 0, pieces: 0 };
	const planes = sheetSupportPlanes(sheet);
	// Affine map from receiver-plane chart (u, v) to the sheet hit point:
	// q(u, v) = p(u, v) + t(u, v) * direction, with t affine.
	const t0 = (dot(ns, sheet.centre) - dot(ns, frame.origin)) / denom;
	const tU = -dot(ns, frame.eu) / denom;
	const tV = -dot(ns, frame.ev) / denom;
	const q0 = add(frame.origin, scale(direction, t0));
	const qU = add(frame.eu, scale(direction, tU));
	const qV = add(frame.ev, scale(direction, tV));
	let areaM2 = 0;
	let pieces = 0;
	for (const tri of frame.triangles) {
		let poly = clipAffinePolygonBySupportPlanes(tri, planes, q0, qU, qV);
		if (poly.length < 3) continue;
		// Keep only receiver points whose sheet hit is in front of the sheet plane.
		poly = clipPolyHalfPlane(poly, tU, tV, t0 - 1e-7);
		if (poly.length < 3) continue;
		const area = Math.abs(poly2SignedArea(poly));
		if (area > 1e-12) {
			areaM2 += area;
			pieces += 1;
		}
	}
	return { areaM2, pieces };
}

/**
 * Exact receiver-plane area whose ray along `direction` meets `sheet` inside
 * the shared flat-sheet support. `direction` points from receiver to sheet;
 * non-unit directions are normalized. Pure clipping; no sampling.
 */
export function receiverSheetFootprintArea(
	receiver: ReverseGatherReceiver,
	sheet: FlatSheet,
	direction: Vec3,
): { readonly areaM2: number; readonly fraction: number; readonly pieces: number } {
	const built = planeFrameOf(receiver);
	if (!built.ok) return { areaM2: 0, fraction: 0, pieces: 0 };
	const clipped = clipPolygonToSheet(built.frame, sheet, direction);
	return {
		areaM2: clipped.areaM2,
		fraction: clipped.areaM2 / built.frame.areaM2,
		pieces: clipped.pieces,
	};
}

export type ReversePlanarDeposit = {
	readonly replicate: number;
	readonly sample: number;
	readonly payload: SpectralBundlePayload;
	/** Incoming irradiance direction at the receiver (toward the sheet). */
	readonly direction: Vec3;
	readonly sheetPath: string;
};

export type ReversePlanarGatherOptions = {
	readonly scene: OpticalScene;
	readonly receiver: ReverseGatherReceiver;
	readonly sheets: GatherSheets;
	readonly sheetPath: string;
	readonly source: GatheredSource;
	readonly replicates: number;
	readonly samplesPerReplicate: number;
	readonly seed: number;
	/** Scatter draws per source-direction sample on rough sheets (> 0.045). Default 8. */
	readonly roughScatterDraws?: number;
	/** Share of sky draws sampled from the halo split when a split exists. Default 0.5. */
	readonly skyHaloFraction?: number;
	readonly fog?: ReceiverGatherContext['fog'];
	readonly weather?: ReceiverGatherContext['weather'];
	readonly rectEmitters?: ReceiverGatherContext['rectEmitters'];
	/**
	 * Optional production deposit stream: each positive branch of each source
	 * draw, with the exact spectral payload already divided over the sampled
	 * receiver footprint. The caller must keep the same draw cadence: one
	 * `sample` index per source draw, grouped per `replicate`.
	 */
	readonly onDeposit?: (deposit: ReversePlanarDeposit) => void;
};

/** Whether this cell/sheet/source combination can use the reverse integral. */
export function certifyReversePlanarGather(options: ReversePlanarGatherOptions): {
	readonly certified: boolean;
	readonly reason: string | null;
	readonly prefixId: string | null;
} {
	const certified = certify(options);
	return certified.ok
		? { certified: true, reason: null, prefixId: certified.value.prefixId }
		: { certified: false, reason: certified.reason, prefixId: null };
}

export type ReversePlanarGatherResult = {
	readonly contract: 'g4-reverse-planar-gather/v1';
	readonly sourceId: string;
	readonly sheetPath: string;
	readonly prefixId: string | null;
	readonly certified: boolean;
	readonly reason: string | null;
	readonly replicates: number;
	readonly samplesPerReplicate: number;
	/** Source-direction samples processed (including both sky splits). */
	readonly sourceSamples: number;
	/** Rough-sheet scatter samples processed. */
	readonly scatterSamples: number;
	/** Footprint pieces with positive receiver area. */
	readonly footprintOverlaps: number;
	/** Draws abandoned because certification failed mid-sampling. */
	readonly fallbackDraws: number;
	/** Cell-average irradiance RGB per replicate. */
	readonly replicateRgb: readonly (readonly [number, number, number])[];
	readonly meanRgb: readonly [number, number, number];
	readonly standardErrorRgb: readonly [number, number, number];
	/** Mean cell-average irradiance times the covered cell area. */
	readonly fluxRgb: readonly [number, number, number];
};

type Certified = {
	readonly frame: PlaneFrame;
	readonly support: SheetApertureSupport;
	readonly prefixId: string;
	readonly face: Extract<OpticalHit['mediumInterface'], { readonly kind: 'thin-sheet' }>;
	readonly centroid: Vec3;
};

function certify(
	options: ReversePlanarGatherOptions,
):
	| { readonly ok: true; readonly value: Certified }
	| { readonly ok: false; readonly reason: string } {
	const { scene, receiver, sheets, sheetPath, source } = options;
	if (source.kind !== 'distant' && source.kind !== 'sky')
		return { ok: false, reason: 'unsupported-source-kind' };
	const plane = planeFrameOf(receiver);
	if (!plane.ok) return { ok: false, reason: plane.reason };
	const discovery = sheets.apertures;
	if (!discovery) return { ok: false, reason: 'missing-shared-aperture-discovery' };
	if (!sheets.byPath.has(sheetPath)) return { ok: false, reason: 'unknown-sheet-support' };
	const support = discovery.byPath.get(sheetPath) ?? sheets.supports?.get(sheetPath);
	if (!support) return { ok: false, reason: 'unknown-sheet-support' };
	if (receiver.occurrencePath === null) return { ok: false, reason: 'unknown-receiver-occurrence' };
	if (!scene.occurrences.has(receiver.occurrencePath))
		return { ok: false, reason: 'unknown-receiver-occurrence' };
	if (receiver.occurrencePath === sheetPath) return { ok: false, reason: 'sheet-is-receiver' };
	const prefixId = planarPrefixId(source.sourceId, sheetPath);
	if (!discovery.prefixes.has(prefixId)) return { ok: false, reason: 'missing-shared-prefix' };
	// Conservative clearance certificate: any other scene occurrence could
	// occlude the receiver->sheet segment or the sheet->source visibility and
	// make the integrated weight position-dependent. Keep it with the general
	// route instead of claiming a constant weight over the clipped footprint.
	for (const path of scene.occurrences.keys())
		if (path !== receiver.occurrencePath && path !== sheetPath)
			return { ok: false, reason: 'scene-has-other-occurrences' };
	const occurrence = scene.occurrences.get(receiver.occurrencePath)!;
	const min: Vec3 = [occurrence.bounds.min.x, occurrence.bounds.min.y, occurrence.bounds.min.z];
	const max: Vec3 = [occurrence.bounds.max.x, occurrence.bounds.max.y, occurrence.bounds.max.z];
	const extent = length(sub(max, min));
	const thickness = Math.abs(dot(sub(max, min), plane.frame.normal));
	if (thickness > Math.max(1e-3, 1e-4 * extent))
		return { ok: false, reason: 'receiver-occurrence-not-flat' };
	if ((options.fog?.length ?? 0) > 0 || (options.rectEmitters?.length ?? 0) > 0)
		return { ok: false, reason: 'heterogeneous-medium-or-occluders' };
	if (source.kind === 'distant' && source.cloud && options.weather)
		return { ok: false, reason: 'cloud-shadow-not-certified' };
	if (
		source.kind === 'sky' &&
		(!source.field || (source.field.kind !== 'uniform' && source.field.kind !== 'lat-long-grid'))
	)
		return { ok: false, reason: 'unsupported-sky-field' };
	const face = support.sheet.hits[0].mediumInterface;
	if (face.kind !== 'thin-sheet') return { ok: false, reason: 'sheet-not-thin' };
	let centroid: Vec3 = [0, 0, 0];
	let areaSum = 0;
	for (const tri of receiver.triangles) {
		const area = 0.5 * length(cross(sub(tri[1], tri[0]), sub(tri[2], tri[0])));
		areaSum += area;
		centroid = add(centroid, scale(add(add(tri[0], tri[1]), tri[2]), area / 3));
	}
	centroid = areaSum > 0 ? scale(centroid, 1 / areaSum) : plane.frame.origin;
	return {
		ok: true,
		value: { frame: plane.frame, support, prefixId, face, centroid },
	};
}

function hash32(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	return h >>> 0;
}

type SkySplit = NonNullable<ReturnType<typeof skySplit>>;

function evenSkyRadiance(source: SkySource, split: SkySplit | null, direction: Vec3): Rgb {
	const radiance = evaluateForwardSkyField(source.field, direction).radiance as Rgb;
	const { field } = source;
	if (!split || field.kind !== 'lat-long-grid') return [radiance[0], radiance[1], radiance[2]];
	const k = split.dim[skyFieldCellOf(field, direction)]!;
	return [k * radiance[0], k * radiance[1], k * radiance[2]];
}

/** Same halo draw and estimator as `receiver-gather.ts` (value = halo radiance / pdf). */
function sampleSkyHalo(
	source: SkySource,
	split: SkySplit,
	u0: number,
	u1: number,
	u2: number,
): { readonly direction: Vec3; readonly value: Rgb } | null {
	const { field } = source;
	if (field.kind !== 'lat-long-grid' || !(split.total > 0)) return null;
	const { columns, rows, rgb } = field;
	const target = u0 * split.total;
	let low = 0;
	let high = split.cdf.length - 1;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (split.cdf[mid]! > target) high = mid;
		else low = mid + 1;
	}
	const row = Math.floor(low / columns);
	const top = Math.cos((row * Math.PI) / rows);
	const y = top + u1 * (Math.cos(((row + 1) * Math.PI) / rows) - top);
	const phi = ((low - row * columns + u2) * 2 * Math.PI) / columns;
	const r = Math.sqrt(Math.max(0, 1 - y * y));
	const red = rgb[3 * low]!;
	const green = rgb[3 * low + 1]!;
	const blue = rgb[3 * low + 2]!;
	const lum = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
	if (!(lum > 0)) return null;
	const k = split.total / lum;
	return {
		direction: [r * Math.cos(phi), y, r * Math.sin(phi)],
		value: [k * red, k * green, k * blue],
	};
}

type Accumulator = {
	rgb: [number, number, number];
	footprintOverlaps: number;
	scatterSamples: number;
};

function accumulateBranch(
	state: Accumulator,
	frame: PlaneFrame,
	support: SheetApertureSupport,
	sourceDir: Vec3,
	sourceValue: Rgb,
	entry: number,
	direction: Vec3,
	weight: Rgb,
	heroU: number,
	factorScale: number,
	emit?: (payload: SpectralBundlePayload, direction: Vec3) => void,
): string | null {
	const cosR = dot(direction, frame.normal);
	if (!(cosR > 0)) return null;
	const exit = dot(direction, support.sheet.normal);
	if (Math.abs(exit) <= 1e-9) return null;
	// The ray from the sheet back toward the source must not enter the
	// receiver's half-space: if it does, a finite receiver occurrence can
	// occlude it and the constant-weight certificate fails.
	if (dot(sourceDir, frame.normal) < -1e-9) return 'source-below-receiver-plane';
	const clipped = clipPolygonToSheet(frame, support.sheet, direction);
	if (!(clipped.areaM2 > 1e-12)) return null;
	state.footprintOverlaps += clipped.pieces;
	const areaFraction = clipped.areaM2 / frame.areaM2;
	const k = (entry * cosR) / Math.abs(exit);
	const factor = areaFraction * factorScale * k;
	if (!(factor > 0)) return null;
	const lanes = new SpectralLanes(SPECTRAL_BUNDLE_LANES, heroU);
	lanes.scale(weight);
	lanes.scale(sourceValue);
	lanes.scale([factor, factor, factor]);
	if (lanes.mean > 0) {
		const payload = lanes.payload(DEFAULT_SPECTRAL_BASIS.basisId, SPECTRAL_MEASURE_TAG);
		emit?.(payload, direction);
		const rgb = projectSpectralBundle(payload);
		state.rgb[0] += rgb[0]!;
		state.rgb[1] += rgb[1]!;
		state.rgb[2] += rgb[2]!;
	}
	return null;
}

function refusedResult(
	options: ReversePlanarGatherOptions,
	reason: string,
	prefixId: string | null,
): ReversePlanarGatherResult {
	const replicates = Math.max(0, Math.trunc(options.replicates));
	const zeroReplicates: [number, number, number][] = Array.from({ length: replicates }, () => [
		0, 0, 0,
	]);
	return {
		contract: 'g4-reverse-planar-gather/v1',
		sourceId: options.source.sourceId,
		sheetPath: options.sheetPath,
		prefixId,
		certified: false,
		reason,
		replicates,
		samplesPerReplicate: Math.max(0, Math.trunc(options.samplesPerReplicate)),
		sourceSamples: 0,
		scatterSamples: 0,
		footprintOverlaps: 0,
		fallbackDraws: 1,
		replicateRgb: zeroReplicates,
		meanRgb: [0, 0, 0],
		standardErrorRgb: [0, 0, 0],
		fluxRgb: [0, 0, 0],
	};
}

/**
 * Integrate direct distant/sky light through `sheetPath` onto a certified flat
 * receiver cell. The receiver point is integrated analytically in the plane;
 * source direction, rough-sheet scatter and hero wavelength remain sampled with
 * deterministic counter-based streams.
 */
export function integrateReversePlanarGather(
	options: ReversePlanarGatherOptions,
): ReversePlanarGatherResult {
	const replicates = Math.trunc(options.replicates);
	const samples = Math.trunc(options.samplesPerReplicate);
	if (!(replicates >= 1) || !(samples >= 1))
		return refusedResult(options, 'invalid-sampling-counts', null);
	const certified = certify(options);
	if (!certified.ok) return refusedResult(options, certified.reason, null);
	const { frame, support, prefixId, face, centroid } = certified.value;
	const { source, sheetPath, receiver } = options;
	const ns = support.sheet.normal;
	const roughScatterDraws = Math.max(1, Math.trunc(options.roughScatterDraws ?? 8));
	const haloFraction = Math.min(1, Math.max(0, options.skyHaloFraction ?? 0.5));
	const base = [
		hash32(source.sourceId),
		hash32(sheetPath),
		hash32(receiver.cellId),
		options.seed >>> 0,
	] as const;
	const replicateRgb: [number, number, number][] = [];
	let sourceSamples = 0;
	let scatterSamples = 0;
	let footprintOverlaps = 0;
	let fallbackDraws = 0;

	for (let r = 0; r < replicates; r++) {
		const heroBase = gatherStream(base[0] ^ 0x7f4a7c15, base[1], base[2], base[3] ^ r)();
		const split = source.kind === 'sky' ? skySplit(source) : null;
		const useSplit =
			source.kind === 'sky' &&
			split !== null &&
			split.total > 0 &&
			source.field.kind === 'lat-long-grid';
		const haloCount =
			useSplit && samples >= 2
				? Math.min(samples - 1, Math.max(1, Math.round(samples * haloFraction)))
				: 0;
		const evenCount = samples - haloCount;
		const mixedSingle = useSplit && samples === 1;
		const state: Accumulator = { rgb: [0, 0, 0], footprintOverlaps: 0, scatterSamples: 0 };
		let sampleIndex = 0;
		const emit = options.onDeposit
			? (payload: SpectralBundlePayload, direction: Vec3): void =>
					options.onDeposit!({ replicate: r, sample: sampleIndex, payload, direction, sheetPath })
			: undefined;

		const processSource = (
			sourceDir: Vec3,
			sourceValue: Rgb,
			compWeight: number,
			rng: () => number,
			heroU: number,
			branchEmit?: (payload: SpectralBundlePayload, direction: Vec3) => void,
		): string | null => {
			if (!(sourceValue[0] + sourceValue[1] + sourceValue[2] > 0)) return null;
			const entry = Math.abs(dot(sourceDir, ns));
			if (!(entry > 1e-9)) return null;
			if (dot(sourceDir, frame.normal) < -1e-9) return 'source-below-receiver-plane';
			const smooth =
				face.kind === 'thin-sheet' && isPlanarSheetEligible(face)
					? smoothSheetTransfer(entry, face.roughness ?? 0, face.sheetColour ?? null, null)
					: null;
			if (smooth?.smooth) {
				if (smooth.transmitProb > 0) {
					const reason = accumulateBranch(
						state,
						frame,
						support,
						sourceDir,
						sourceValue,
						entry,
						sourceDir,
						smooth.transmitWeight,
						heroU,
						compWeight,
						branchEmit,
					);
					if (reason) return reason;
				}
				if (smooth.reflectProb > 0) {
					const dn = dot(sourceDir, ns);
					const reflected = sub(sourceDir, scale(ns, 2 * dn));
					const reason = accumulateBranch(
						state,
						frame,
						support,
						sourceDir,
						sourceValue,
						entry,
						reflected,
						[smooth.reflectProb, smooth.reflectProb, smooth.reflectProb],
						heroU,
						compWeight,
						branchEmit,
					);
					if (reason) return reason;
				}
				return null;
			}
			const photon = neg(sourceDir);
			const template = support.sheet.hits[dot(photon, ns) < 0 ? 0 : 1]!;
			const share = compWeight / roughScatterDraws;
			for (let j = 0; j < roughScatterDraws; j++) {
				const scattered = scatterForwardSheet(template, photon, null, rng(), rng);
				state.scatterSamples += 1;
				if (scattered.outcome === 'absorbed') continue;
				const direction = neg(scattered.outgoingDirection);
				const reason = accumulateBranch(
					state,
					frame,
					support,
					sourceDir,
					sourceValue,
					entry,
					direction,
					scattered.weight,
					heroU,
					share,
					branchEmit,
				);
				if (reason) return reason;
			}
			return null;
		};

		for (let k = 0; k < samples; k++) {
			sourceSamples += 1;
			sampleIndex = k;
			const rng = gatherStream(
				base[0] ^ Math.imul(k + 1, 0x9e3779b1),
				base[1] ^ Math.imul(r + 1, 0x85ebca6b),
				base[2],
				base[3],
			);
			const heroU = (heroBase + k / samples) % 1;
			let failure: string | null = null;
			if (source.kind === 'distant') {
				const s = sampleDistant(source, centroid, rng(), rng());
				if (!s) continue;
				failure = processSource(s.direction, s.value, 1, rng, heroU, emit);
			} else if (!useSplit) {
				const u1 = rng();
				const u2 = rng();
				const y = 2 * u1 - 1;
				const rxy = Math.sqrt(Math.max(0, 1 - y * y));
				const phi = 2 * Math.PI * u2;
				const dir: Vec3 = [rxy * Math.cos(phi), y, rxy * Math.sin(phi)];
				const radiance = evenSkyRadiance(source, null, dir);
				if (!(radiance[0] + radiance[1] + radiance[2] > 0)) continue;
				failure = processSource(dir, scale4Pi(radiance), 1, rng, heroU, emit);
			} else if (mixedSingle) {
				const halo = rng() < haloFraction;
				if (halo) {
					const s = sampleSkyHalo(source, split!, rng(), rng(), rng());
					if (!s) continue;
					failure = processSource(
						s.direction,
						s.value,
						haloFraction > 0 ? 1 / haloFraction : 0,
						rng,
						heroU,
						emit,
					);
				} else {
					const u1 = rng();
					const u2 = rng();
					const y = 2 * u1 - 1;
					const rxy = Math.sqrt(Math.max(0, 1 - y * y));
					const phi = 2 * Math.PI * u2;
					const dir: Vec3 = [rxy * Math.cos(phi), y, rxy * Math.sin(phi)];
					const radiance = evenSkyRadiance(source, split, dir);
					if (!(radiance[0] + radiance[1] + radiance[2] > 0)) continue;
					failure = processSource(
						dir,
						scale4Pi(radiance),
						haloFraction < 1 ? 1 / (1 - haloFraction) : 0,
						rng,
						heroU,
						emit,
					);
				}
			} else if (k < haloCount) {
				const s = sampleSkyHalo(source, split!, rng(), rng(), rng());
				if (!s) continue;
				failure = processSource(s.direction, s.value, samples / haloCount, rng, heroU, emit);
			} else {
				const u1 = rng();
				const u2 = rng();
				const y = 2 * u1 - 1;
				const rxy = Math.sqrt(Math.max(0, 1 - y * y));
				const phi = 2 * Math.PI * u2;
				const dir: Vec3 = [rxy * Math.cos(phi), y, rxy * Math.sin(phi)];
				const radiance = evenSkyRadiance(source, split, dir);
				if (!(radiance[0] + radiance[1] + radiance[2] > 0)) continue;
				failure = processSource(
					dir,
					scale4Pi(radiance),
					evenCount > 0 ? samples / evenCount : 0,
					rng,
					heroU,
					emit,
				);
			}
			if (failure) {
				fallbackDraws += 1;
				return refusedResult(options, failure, prefixId);
			}
		}
		const inv = 1 / samples;
		const rep: [number, number, number] = [
			state.rgb[0] * inv,
			state.rgb[1] * inv,
			state.rgb[2] * inv,
		];
		replicateRgb.push(rep);
		footprintOverlaps += state.footprintOverlaps;
		scatterSamples += state.scatterSamples;
	}

	const meanRgb: [number, number, number] = [0, 0, 0];
	for (const rep of replicateRgb) {
		meanRgb[0] += rep[0] / replicates;
		meanRgb[1] += rep[1] / replicates;
		meanRgb[2] += rep[2] / replicates;
	}
	const standardErrorRgb: [number, number, number] = [0, 0, 0];
	if (replicates >= 2) {
		for (let c = 0; c < 3; c++) {
			let squares = 0;
			for (const rep of replicateRgb) squares += (rep[c]! - meanRgb[c]!) ** 2;
			standardErrorRgb[c] = Math.sqrt(squares / (replicates * (replicates - 1)));
		}
	}
	return {
		contract: 'g4-reverse-planar-gather/v1',
		sourceId: source.sourceId,
		sheetPath,
		prefixId,
		certified: true,
		reason: null,
		replicates,
		samplesPerReplicate: samples,
		sourceSamples,
		scatterSamples,
		footprintOverlaps,
		fallbackDraws,
		replicateRgb,
		meanRgb,
		standardErrorRgb,
		fluxRgb: [meanRgb[0] * frame.areaM2, meanRgb[1] * frame.areaM2, meanRgb[2] * frame.areaM2],
	};
}

const scale4Pi = (radiance: Rgb): Rgb => [
	radiance[0] * 4 * Math.PI,
	radiance[1] * 4 * Math.PI,
	radiance[2] * 4 * Math.PI,
];
