/**
 * G4 · CP3C.2 reverse planar direct-gather integral (C2a/C2b).
 *
 * The forward planar cohort (`planar-integrator.ts`) integrates source -> smooth sheet -> solid in
 * launch coordinates. This is its reverse for light that a smooth flat sheet hands straight to a
 * receiver: at each drawn source direction the covered part of the cell is clipped against the
 * shared sheet support, so its area is integrated and no point on it is drawn.
 *
 * What makes that right is a constant weight over the clipped footprint. `certifyReverseGather`
 * proves it for one source and one whole cell before anything is drawn, or says why it cannot:
 *
 * - every gathered sheet that can reach the cell is proved covered (`flatSheet`) and smooth, so its
 *   law is the exact two-branch transfer; above the 0.045 boundary the point route keeps the cell;
 * - nothing of the scene touches the swept volume from the cell to the sheet and on to the source,
 *   for every direction of a distant disc and for both branches;
 * - no fog, cloud or area lamp varies along it.
 *
 * The sky has no bounded sweep, so it is only certified where the scene holds nothing else.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { tangentFrame } from '../emitters/sampling';
import type { FlatSheet } from '../optics/flat-sheet';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit } from '../optics/types';
import { evaluateForwardSkyField, skyFieldCellOf } from './forward-emission';
import { isPlanarSheetEligible, smoothSheetTransfer } from './planar-sheet';
import {
	clipAffinePolygonBySupportPlanes,
	planarPrefixId,
	sheetSupportPlanes,
	type Point2,
	type Poly2,
	type SheetApertureSupport,
} from './planar-support';
import {
	buildSceneBlockerIndex,
	clipPolyHalfPlane,
	poly2SignedArea,
	type SceneBlockerOccurrence,
} from './planar-words';
import {
	gatherStream,
	sampleDistant,
	skySplit,
	type DistantSource,
	type GatheredSource,
	type GatherSheets,
	type ReceiverGatherContext,
} from './receiver-gather';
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

type SkySource = Extract<GatheredSource, { readonly kind: 'sky' }>;

export type ReverseGatherReceiver = {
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
		occurrencePath: cell.occurrencePath,
		normal: [normal[0], normal[1], normal[2]],
		triangles,
		coveredAreaM2,
	};
}

export type PlaneFrame = {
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

/** What certification reads of the scene; built once and shared by every cell. */
export type ReverseGatherScene = {
	readonly scene: OpticalScene;
	readonly sheets: GatherSheets;
	readonly blockers: readonly SceneBlockerOccurrence[];
	readonly fog: ReceiverGatherContext['fog'];
	readonly weather: ReceiverGatherContext['weather'];
	readonly rectEmitters: ReceiverGatherContext['rectEmitters'];
};

export const openReverseGather = (
	ctx: ReceiverGatherContext,
	sheets: GatherSheets,
): ReverseGatherScene => ({
	scene: ctx.scene,
	sheets,
	blockers: buildSceneBlockerIndex(ctx.scene, ctx.rectEmitters ?? []),
	fog: ctx.fog,
	weather: ctx.weather,
	rectEmitters: ctx.rectEmitters,
});

export type ReverseGatherRefusal =
	| 'unsupported-source'
	| 'receiver-not-planar'
	| 'missing-shared-prefix'
	| 'sheet-not-smooth'
	| 'heterogeneous-medium'
	| 'grazing-sheet'
	| 'beam-not-clear'
	| 'sky-beam-unbounded'
	| 'no-sheet-in-reach';

export type ReverseGatherCertificate = {
	readonly certified: true;
	readonly frame: PlaneFrame;
	readonly centroid: Vec3;
	/** Every sheet that can hand light of the source to the cell. */
	readonly sheets: readonly SheetApertureSupport[];
	readonly prefixIds: readonly string[];
};
export type ReverseGatherCertification =
	| ReverseGatherCertificate
	| { readonly certified: false; readonly reason: ReverseGatherRefusal };

const refuse = (reason: ReverseGatherRefusal): ReverseGatherCertification => ({
	certified: false,
	reason,
});

/** Slack on every separating test, metres: a touch counts as an overlap. */
const CLEAR_M = 1e-4;

/** Whether two convex point sets, each grown by its share of `pad`, stay apart along some axis. */
function apart(a: Poly2, b: Poly2, pad: number): boolean {
	for (const poly of [a, b])
		for (let i = 0; i < poly.length; i++) {
			const p = poly[i]!;
			const q = poly[(i + 1) % poly.length]!;
			const [x, y] = [q[1] - p[1], p[0] - q[0]];
			const l = Math.hypot(x, y);
			if (!(l > 1e-12)) continue;
			const span = (points: Poly2) => {
				let [lo, hi] = [Infinity, -Infinity];
				for (const [u, v] of points) {
					const s = (u * x + v * y) / l;
					lo = Math.min(lo, s);
					hi = Math.max(hi, s);
				}
				return [lo, hi] as const;
			};
			const [a0, a1] = span(a);
			const [b0, b1] = span(b);
			if (a0 > b1 + pad || b0 > a1 + pad) return true;
		}
	return false;
}

const mirrored = (d: Vec3, n: Vec3): Vec3 => sub(d, scale(n, 2 * dot(d, n)));

const cornersOf = ({ minX, minY, minZ, maxX, maxY, maxZ }: SceneBlockerOccurrence): Vec3[] =>
	[minX, maxX].flatMap((x) =>
		[minY, maxY].flatMap((y) => [minZ, maxZ].map((z): Vec3 => [x, y, z])),
	);

/** Convex hull of points in a plane, by Andrew's monotone chain. */
function hull(points: readonly Point2[]): Point2[] {
	const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
	const half = (list: readonly Point2[]) => {
		const out: Point2[] = [];
		for (const p of list) {
			while (out.length >= 2) {
				const [a, b] = [out.at(-2)!, out.at(-1)!];
				if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
				out.pop();
			}
			out.push(p);
		}
		out.pop();
		return out;
	};
	return [...half(sorted), ...half(sorted.toReversed())];
}

/**
 * Whether anything of the scene meets the light that leaves `from` along `axis`, or up to `spread`
 * radians off it, before the plane of `until` where there is one. `within` narrows the beam to what
 * also passes a sheet. False only when a separating line proves each triangle out of the beam.
 */
function beamMeetsScene(
	blockers: readonly SceneBlockerOccurrence[],
	from: readonly Vec3[],
	axis: Vec3,
	spread: number,
	within: SheetApertureSupport,
	until: boolean,
	/** Triangles wholly at or under this plane cannot be met by light that leaves it upwards. */
	floor: { readonly normal: Vec3; readonly at: number } | null,
): boolean {
	const [tx, bx] = tangentFrame(axis);
	const flat = (p: Vec3): Point2 => [dot(p, tx), dot(p, bx)];
	const beam = hull(from.map(flat));
	const gate = within.corners.map(flat);
	const near = Math.min(...from.map((p) => dot(p, axis)));
	const gateNear = Math.min(...within.corners.map((p) => dot(p, axis)));
	const gateFar = Math.max(...within.corners.map((p) => dot(p, axis)));
	const far = until ? gateFar : Infinity;
	const slope = Math.tan(spread);
	const met = (points: readonly Vec3[]): boolean => {
		if (floor && points.every((p) => dot(p, floor.normal) <= floor.at + 1e-6)) return false;
		let [lo, hi] = [Infinity, -Infinity];
		for (const p of points) {
			const s = dot(p, axis);
			lo = Math.min(lo, s);
			hi = Math.max(hi, s);
		}
		if (hi < near - CLEAR_M || lo > far + CLEAR_M) return false;
		const poly = hull(points.map(flat));
		if (poly.length < 2) return true;
		const reach = Math.max(0, hi - near) * slope + CLEAR_M;
		if (apart(poly, beam, reach)) return false;
		// How far off the axis a ray may drift between the triangle and the sheet.
		const off = Math.max(hi - gateNear, gateFar - lo, 0);
		return !apart(poly, gate, off * slope + CLEAR_M);
	};
	for (const occurrence of blockers) {
		if (occurrence.occurrencePath === within.path || !met(cornersOf(occurrence))) continue;
		for (const { verts } of occurrence.triangles) if (!verts || met(verts)) return true;
	}
	return false;
}

/** Whether light along `axis` ± `spread` can join the cell and the sheet at all. */
function inReach(
	points: readonly Vec3[],
	support: SheetApertureSupport,
	axis: Vec3,
	spread: number,
): boolean {
	const [tx, bx] = tangentFrame(axis);
	const flat = (p: Vec3): Point2 => [dot(p, tx), dot(p, bx)];
	const depth = (list: readonly Vec3[]) => list.map((p) => dot(p, axis));
	const cell = depth(points);
	const sheet = depth(support.corners);
	if (Math.max(...sheet) < Math.min(...cell) - CLEAR_M) return false;
	const reach = Math.max(0, Math.max(...sheet) - Math.min(...cell)) * Math.tan(spread) + CLEAR_M;
	return !apart(hull(points.map(flat)), hull(support.corners.map(flat)), reach);
}

/** Every direction of the sky's light is above the horizon, so none can come from below the cell. */
function onlyAbove(source: SkySource): boolean {
	const { field } = source;
	if (field.kind !== 'lat-long-grid' || field.rows % 2 !== 0) return false;
	for (let i = (field.rows / 2) * field.columns; i < field.rows * field.columns; i++)
		if (field.rgb[3 * i]! !== 0 || field.rgb[3 * i + 1]! !== 0 || field.rgb[3 * i + 2]! !== 0)
			return false;
	return true;
}

/** Proves the reverse integral for all direct light of `source` on one cell, before any draw. */
export function certifyReverseGather(
	ctx: ReverseGatherScene,
	source: GatheredSource,
	receiver: ReverseGatherReceiver,
): ReverseGatherCertification {
	const plane = planeFrameOf(receiver);
	if (!plane.ok || receiver.occurrencePath === null) return refuse('receiver-not-planar');
	const { frame } = plane;
	const discovery = ctx.sheets.apertures;
	if (!discovery) return refuse('missing-shared-prefix');
	if ((ctx.fog?.length ?? 0) > 0) return refuse('heterogeneous-medium');
	if (source.kind === 'distant' && source.cloud && ctx.weather)
		return refuse('heterogeneous-medium');
	const points = receiver.triangles.flat();
	const floor = { normal: frame.normal, at: dot(frame.origin, frame.normal) };
	const reached: SheetApertureSupport[] = [];
	const prefixIds: string[] = [];
	for (const path of ctx.sheets.byPath.keys()) {
		const support = discovery.byPath.get(path);
		if (!support) return refuse('missing-shared-prefix');
		// A sheet wholly at or behind the cell's plane shows it nothing.
		if (support.corners.every((p) => dot(p, floor.normal) <= floor.at + 1e-9)) continue;
		const { sheet } = support;
		// A rough sheet scatters towards every cell in front of it.
		if (!isPlanarSheetEligible(sheet.hits[0].mediumInterface)) return refuse('sheet-not-smooth');
		if (source.kind === 'distant') {
			const { direction, angularRadius } = source.cone;
			const reflected = mirrored(direction, sheet.normal);
			if (Math.abs(dot(direction, sheet.normal)) <= Math.sin(angularRadius) + 1e-6)
				return refuse('grazing-sheet');
			const branches = [direction, reflected].filter(
				(d) =>
					dot(d, frame.normal) > -Math.sin(angularRadius) &&
					inReach(points, support, d, angularRadius),
			);
			if (branches.length === 0) continue;
			for (const d of branches) {
				if (beamMeetsScene(ctx.blockers, points, d, angularRadius, support, true, floor))
					return refuse('beam-not-clear');
				// From the lit part of the sheet on to the source; the whole sheet stands in for it.
				if (
					beamMeetsScene(
						ctx.blockers,
						support.corners,
						direction,
						angularRadius,
						support,
						false,
						null,
					)
				) {
					if (d === reflected) return refuse('beam-not-clear');
					if (beamMeetsScene(ctx.blockers, points, d, angularRadius, support, false, floor))
						return refuse('beam-not-clear');
				}
			}
		} else {
			if (source.field.kind !== 'lat-long-grid' && source.field.kind !== 'uniform')
				return refuse('unsupported-source');
			if (
				ctx.blockers.some(
					({ occurrencePath }) =>
						occurrencePath !== path && occurrencePath !== receiver.occurrencePath,
				)
			)
				return refuse('sky-beam-unbounded');
			const own = ctx.blockers.find(
				({ occurrencePath }) => occurrencePath === receiver.occurrencePath,
			);
			if (
				!own ||
				!(frame.normal[1] >= 1 - 1e-9) ||
				!onlyAbove(source) ||
				!cornersOf(own).every((p) => dot(p, floor.normal) <= floor.at + 1e-6)
			)
				return refuse('sky-beam-unbounded');
		}
		const prefixId = planarPrefixId(source.sourceId, path);
		if (!discovery.prefixes.has(prefixId)) return refuse('missing-shared-prefix');
		reached.push(support);
		prefixIds.push(prefixId);
	}
	if (reached.length === 0) return refuse('no-sheet-in-reach');
	return {
		certified: true,
		frame,
		centroid: centroidOf(receiver, frame),
		sheets: reached,
		prefixIds,
	};
}

function centroidOf(receiver: ReverseGatherReceiver, frame: PlaneFrame): Vec3 {
	let centroid: Vec3 = [0, 0, 0];
	let sum = 0;
	for (const [a, b, c] of receiver.triangles) {
		const area = 0.5 * length(cross(sub(b, a), sub(c, a)));
		sum += area;
		centroid = add(centroid, scale(add(add(a, b), c), area / 3));
	}
	return sum > 0 ? scale(centroid, 1 / sum) : frame.origin;
}

export type ReverseGatherDeposit = {
	/** Its draw: branches and sheets of one draw are one root. */
	readonly sample: number;
	readonly payload: SpectralBundlePayload;
	/** Incoming irradiance direction at the receiver (toward the sheet). */
	readonly direction: Vec3;
	readonly sheetPath: string;
};

export type ReverseGatherWork = {
	/** Clipped polygons, whether or not anything was left of them. */
	clips: number;
	/** Pieces with area. */
	pieces: number;
};

/** One drawn source direction with its radiance over its density. */
type SourceDraw = { readonly direction: Vec3; readonly value: Rgb };

function drawSky(
	source: SkySource,
	k: number,
	samples: number,
	rng: () => number,
): SourceDraw | null {
	const split = skySplit(source);
	const halo = split !== null && split.total > 0;
	// One draw takes one part of the sky at random; the point route draws both every time.
	const share = halo ? 0.5 : 0;
	if (halo && (k + rng()) / samples < share) {
		const s = sampleSkyHalo(source, split, rng(), rng(), rng());
		return s && { direction: s.direction, value: scaled(s.value, 1 / share) };
	}
	const y = 2 * rng() - 1;
	const r = Math.sqrt(Math.max(0, 1 - y * y));
	const phi = 2 * Math.PI * rng();
	const direction: Vec3 = [r * Math.cos(phi), y, r * Math.sin(phi)];
	const radiance = evenSkyRadiance(source, split, direction);
	return radiance[0] + radiance[1] + radiance[2] > 0
		? { direction, value: scaled(radiance, (4 * Math.PI) / (1 - share)) }
		: null;
}

const scaled = (rgb: Rgb, k: number): Rgb => [rgb[0] * k, rgb[1] * k, rgb[2] * k];

/**
 * Direct light of `source` on a certified cell: `samples` source directions, each integrated over
 * the cell. The deposits of all draws, divided by `samples`, are the irradiance of the cell. A draw
 * without light deposits nothing and still counts.
 */
export function integrateReverseGather(
	certificate: ReverseGatherCertificate,
	source: GatheredSource,
	samples: number,
	random: () => number,
	deposit: (entry: ReverseGatherDeposit) => void,
	work: ReverseGatherWork = { clips: 0, pieces: 0 },
): void {
	const { frame, centroid, sheets } = certificate;
	const hero = random();
	for (let k = 0; k < samples; k++) {
		const s: SourceDraw | null =
			source.kind === 'distant'
				? sampleDistant(source as DistantSource, centroid, random(), random())
				: drawSky(source, k, samples, random);
		if (!s) continue;
		const heroU = (hero + k / samples) % 1;
		for (const { path, sheet } of sheets) {
			const face = sheet.hits[0].mediumInterface as Extract<
				OpticalHit['mediumInterface'],
				{ readonly kind: 'thin-sheet' }
			>;
			const entry = Math.abs(dot(s.direction, sheet.normal));
			if (!(entry > 1e-9)) continue;
			const law = smoothSheetTransfer(entry, face.roughness ?? 0, face.sheetColour ?? null, null);
			const { reflectProb } = law;
			for (const [direction, weight] of [
				[s.direction, law.transmitWeight],
				[mirrored(s.direction, sheet.normal), [reflectProb, reflectProb, reflectProb]],
			] as const) {
				const cosR = dot(direction, frame.normal);
				if (!(cosR > 0) || !(weight[0] + weight[1] + weight[2] > 0)) continue;
				work.clips++;
				const clipped = clipPolygonToSheet(frame, sheet, direction);
				if (!(clipped.areaM2 > 0)) continue;
				work.pieces += clipped.pieces;
				// Entry and exit cosines of a smooth sheet are one: only the receiver's is left.
				const share = (clipped.areaM2 / frame.areaM2) * cosR;
				const lanes = new SpectralLanes(SPECTRAL_BUNDLE_LANES, heroU);
				lanes.scale(weight);
				lanes.scale(s.value);
				lanes.scale([share, share, share]);
				if (lanes.mean > 0)
					deposit({
						sample: k,
						payload: lanes.payload(DEFAULT_SPECTRAL_BASIS.basisId, SPECTRAL_MEASURE_TAG),
						direction,
						sheetPath: path,
					});
			}
		}
	}
}

/** Independent replicate means of the integral, for comparison with another estimator. */
export function reverseGatherReplicates(
	certificate: ReverseGatherCertificate,
	source: GatheredSource,
	options: {
		readonly replicates: number;
		readonly samples: number;
		readonly seed: number;
		readonly name?: number;
	},
): readonly (readonly [number, number, number])[] {
	return Array.from({ length: options.replicates }, (_, r) => {
		const sum: [number, number, number] = [0, 0, 0];
		integrateReverseGather(
			certificate,
			source,
			options.samples,
			gatherStream(options.seed, options.name ?? 0, r, 0),
			({ payload }) => {
				const rgb = projectSpectralBundle(payload);
				for (let c = 0; c < 3; c++) sum[c]! += rgb[c]! / options.samples;
			},
		);
		return sum;
	});
}
