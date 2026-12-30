/**
 * G4 Stage 6b WS8 · light gathered at the receiver.
 *
 * Photons carry light well when it is concentrated: glass and polished metal throw caustics that
 * no walk from the receiver would find. They carry daylight behind a flat frosted pane badly:
 * it covers whole rooms, so few photons reach a cell and each one is far too strong. Seen from
 * the receiver, the same light is one known pane away.
 *
 * The path class is split by path, so every path has exactly one estimator and nothing is
 * weighted between the two. The receivers own light of the sky or a distant source that
 * scatters once, in a flat rough sheet, meets nothing but smooth sheets before it, and nothing
 * at all after it. Everything else stays with the photons. The gathered quantity is the photons'
 * own: spectral irradiance on the receiver.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { sampleEmitter } from '../emitters/sampling';
import { queryOpticalScene } from '../optics/query';
import type { FlatSheet } from '../optics/flat-sheet';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit } from '../optics/types';
import { neg } from '../transport/context';
import { fogDepth } from '../weather/bounds';
import { shadow as cloudShadow } from '../weather/clouds';
import { dot3 as dot } from './contract';
import { evaluateForwardSkyField, skyFieldCellOf } from './forward-emission';
import { scatterForwardSheet } from './forward-scattering';
import { isPlanarSheetEligible, smoothSheetTransfer } from './planar-sheet';
import {
	discoverPlanarApertures,
	raySheetSupportHit,
	type PlanarApertureDiscovery,
	type SheetApertureSupport,
} from './planar-support';
import type { AdmittedForwardSource } from './forward-source-admission';
import { nearestRectEmitterHit, type ForwardTransportContext } from './forward-surface-address';
import {
	receiverCellCoveredTriangles,
	type ReceiverCell,
	type ReceiverMesh,
} from './receiver-coverage';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { SPECTRAL_BUNDLE_LANES, SpectralLanes } from './wavelength-lanes';

export const MAX_SHEETS = 32;
const FAR = 1e4;

export type DistantSource = Extract<AdmittedForwardSource, { kind: 'distant' }>;
type SkySource = Extract<AdmittedForwardSource, { kind: 'sky' }>;
/** A source part of whose light the receivers gather. */
export type GatheredSource = DistantSource | SkySource;

export const isGatheredSource = (source: AdmittedForwardSource): source is GatheredSource =>
	source.kind === 'sky' || source.kind === 'distant';

export type ReceiverGatherContext = Pick<
	ForwardTransportContext,
	'fog' | 'weather' | 'rectEmitters'
> & { readonly scene: OpticalScene };

export type GatherPoint = {
	readonly position: Vec3;
	/** Unit normal of the lit side. */
	readonly normal: Vec3;
	readonly positionError: number;
};

export type GatherWork = { queries: number; triangles: number; unresolved: number };
export const newGatherWork = (): GatherWork => ({ queries: 0, triangles: 0, unresolved: 0 });

/** A flat rough sheet: its rectangle, and one of its own hits for each side light comes from. */
export type GatherSheet = FlatSheet;

/** Sheets of one material and one orientation: a single scattering serves them all. */
export type GatherSheetGroup = readonly GatherSheet[];

export type GatherSheets = {
	readonly byPath: ReadonlyMap<string, GatherSheet>;
	readonly groups: readonly GatherSheetGroup[];
	/** Shared sheet aperture supports from the planar discovery pass. */
	readonly supports?: ReadonlyMap<string, SheetApertureSupport>;
	/** Full shared aperture discovery (supports and prefix identities). */
	readonly apertures?: PlanarApertureDiscovery;
};

/** Every flat rough sheet of the scene. */
export function* gatherSheetsSteps(
	scene: OpticalScene,
	sources: readonly { readonly sourceId: string }[] = [],
): Generator<void, GatherSheets, void> {
	// Share aperture discovery with forward planar transport. Gather keeps every
	// rough flat sheet, including ones above the smooth-delta planar limit, and
	// owns the same source -> sheet prefixes when sources are supplied.
	const apertures = discoverPlanarApertures(scene, sources);
	const byPath = new Map<string, GatherSheet>();
	const groups = new Map<string, GatherSheet[]>();
	for (const support of apertures.supports) {
		if (!(support.roughness > 0)) continue;
		yield;
		const sheet = support.sheet;
		byPath.set(support.path, sheet);
		const key = `${sheet.normal.join()}|${sheet.hits[0].materialId}`;
		const group = groups.get(key);
		if (group) group.push(sheet);
		else groups.set(key, [sheet]);
	}
	return {
		byPath,
		groups: [...groups.values()],
		supports: apertures.byPath,
		apertures,
	};
}

/** Fog and area lights between two points, as light travelling from `b` to `a` meets them. */
/** Sheet paths owned for a source through the shared source -> sheet prefixes. */
export function gatheredSheetPathsForSource(sheets: GatherSheets, sourceId: string): string[] {
	const discovery = sheets.apertures;
	if (!discovery) return [...sheets.byPath.keys()].sort();
	const owned = new Set<string>();
	for (const prefix of discovery.prefixes.values()) {
		if (prefix.sourceId !== sourceId || prefix.sheetPath === null) continue;
		if (sheets.byPath.has(prefix.sheetPath)) owned.add(prefix.sheetPath);
	}
	return [...owned].sort();
}

export function airTransmission(
	ctx: ReceiverGatherContext,
	a: Vec3,
	direction: Vec3,
	distance: number,
): number {
	if (ctx.rectEmitters?.length) {
		const d = Math.min(distance, FAR);
		const b: Vec3 = [a[0] + d * direction[0], a[1] + d * direction[1], a[2] + d * direction[2]];
		if (nearestRectEmitterHit(ctx.rectEmitters, b, neg(direction), d) !== null) return 0;
	}
	return ctx.fog?.length ? Math.exp(-fogDepth(ctx.fog, a, direction, distance)) : 1;
}

/** Light arriving along the returned direction, per unit area across it. */
type SourceSample = { readonly direction: Vec3; readonly value: Rgb };

export function sampleDistant(
	source: DistantSource,
	at: Vec3,
	u1: number,
	u2: number,
): SourceSample | null {
	const s = sampleEmitter(source.cone, at, u1, u2);
	if (!s) return null;
	const angle = source.cone.angularRadius;
	// The photons' own calibration: radiance times the cone's solid angle.
	const scale =
		angle > 0 && source.calibration === 'exact-normal-irradiance'
			? (2 * Math.PI * (1 - Math.cos(angle))) / (Math.PI * Math.sin(angle) ** 2)
			: 1;
	const e = source.irradiance;
	return { direction: s.direction, value: [e[0] * scale, e[1] * scale, e[2] * scale] };
}

/**
 * The sky as a dim, even part and the bright halo above it. A receiver sees the even part well
 * through a pane at any angle. The halo spans a few degrees, so its light is sampled at the
 * halo, like the sun's.
 */
type SkySplit = {
	/** Factor on each cell's radiance that keeps its dim part. */
	readonly dim: Float64Array;
	readonly cdf: Float64Array;
	readonly total: number;
};
const HALO_CONTRAST = 2;
const SKY_SPLITS = new WeakMap<object, SkySplit | null>();

export function skySplit(source: SkySource): SkySplit | null {
	const known = SKY_SPLITS.get(source);
	if (known !== undefined) return known;
	const { field } = source;
	let split: SkySplit | null = null;
	if (field.kind === 'lat-long-grid') {
		const { columns, rows, rgb } = field;
		const lum = new Float64Array(columns * rows);
		const solid = (j: number) =>
			((2 * Math.PI) / columns) *
			(Math.cos((j * Math.PI) / rows) - Math.cos(((j + 1) * Math.PI) / rows));
		for (let i = 0; i < lum.length; i++)
			lum[i] = 0.2126 * rgb[3 * i]! + 0.7152 * rgb[3 * i + 1]! + 0.0722 * rgb[3 * i + 2]!;
		// The level half of the sky lies under, or of the ground where that is the source.
		const horizon = Math.ceil(rows / 2) * columns;
		const ground = lum.subarray(0, horizon).every((l) => l === 0);
		const order = Array.from(lum.keys())
			.filter((i) => i >= horizon === ground)
			.sort((a, b) => lum[a]! - lum[b]!);
		let half = 0;
		let level = 0;
		for (const i of order) {
			half += solid(Math.floor(i / columns));
			level = lum[i]!;
			if (half >= Math.PI) break;
		}
		const limit = HALO_CONTRAST * level;
		const dim = new Float64Array(lum.length);
		const cdf = new Float64Array(lum.length);
		let total = 0;
		for (let i = 0; i < lum.length; i++) {
			dim[i] = lum[i]! > limit ? limit / lum[i]! : 1;
			total += (1 - dim[i]!) * lum[i]! * solid(Math.floor(i / columns));
			cdf[i] = total;
		}
		split = { dim, cdf, total };
	}
	SKY_SPLITS.set(source, split);
	return split;
}

function evenSky(source: SkySource, direction: Vec3): Rgb {
	const radiance = evaluateForwardSkyField(source.field, direction).radiance as Rgb;
	const split = skySplit(source);
	if (!split || source.field.kind !== 'lat-long-grid') return radiance;
	const k = split.dim[skyFieldCellOf(source.field, direction)]!;
	return [k * radiance[0], k * radiance[1], k * radiance[2]];
}

function sampleHalo(source: SkySource, u0: number, u1: number, u2: number): SourceSample | null {
	const split = skySplit(source);
	const { field } = source;
	if (!split || field.kind !== 'lat-long-grid' || !(split.total > 0)) return null;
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
	const [red, green, blue] = [rgb[3 * low]!, rgb[3 * low + 1]!, rgb[3 * low + 2]!];
	const lum = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
	// Drawn in proportion to halo luminance: radiance over density leaves the colour times the total.
	const k = split.total / lum;
	return {
		direction: [r * Math.cos(phi), y, r * Math.sin(phi)],
		value: [k * red, k * green, k * blue],
	};
}

/** Transmission of the way from a surface to its source: only smooth sheets let light through. */
export function sourceVisibility(
	ctx: ReceiverGatherContext,
	hit: Pick<OpticalHit, 'position' | 'normal' | 'positionError'>,
	direction: Vec3,
	random: () => number,
	work: GatherWork,
): Rgb | null {
	let origin = hit.position as Vec3;
	let from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	const through: Rgb = [1, 1, 1];
	for (let step = 0; step < MAX_SHEETS; step++) {
		const result = queryOpticalScene(ctx.scene, {
			kind: 'nearest',
			ignoreRefusedDielectrics: true,
			ray: { origin, direction, mip: 0, blockBackfaces: true, from },
		});
		work.queries += 1;
		work.triangles += result.work.triangles;
		if (result.status === 'uncertain') {
			work.unresolved += 1;
			return null;
		}
		const next = result.status === 'hit' ? result.hit : null;
		if (!next) {
			const air = airTransmission(ctx, origin, direction, Infinity);
			return air > 0 ? [through[0] * air, through[1] * air, through[2] * air] : null;
		}
		const face = next.mediumInterface;
		if (face.kind !== 'thin-sheet' || (face.roughness ?? 0) > 0) return null;
		const air = airTransmission(ctx, origin, direction, next.distance);
		if (!(air > 0)) return null;
		const passed = scatterForwardSheet(next, direction, null, random());
		if (passed.outcome !== 'transmit') return null;
		for (let c = 0; c < 3; c++) through[c]! *= air * passed.weight[c]!;
		origin = next.position as Vec3;
		from = { position: next.position, normal: next.normal, positionError: next.positionError };
	}
	work.unresolved += 1;
	return null;
}

/** The sheet of `group` the receiver sees along `direction`, with its transmission up to there. */
function seenSheet(
	ctx: ReceiverGatherContext,
	point: GatherPoint,
	direction: Vec3,
	group: GatherSheetGroup,
	work: GatherWork,
): { readonly hit: OpticalHit; readonly air: number } | null {
	const { position } = point;
	const result = queryOpticalScene(ctx.scene, {
		kind: 'nearest',
		ignoreRefusedDielectrics: true,
		ray: { origin: position, direction, mip: 0, blockBackfaces: true, from: point },
	});
	work.queries += 1;
	work.triangles += result.work.triangles;
	if (result.status === 'uncertain') work.unresolved += 1;
	if (result.status !== 'hit') return null;
	const { hit } = result;
	if (!group.some((sheet) => sheet.path === hit.instancePath)) return null;
	const air = airTransmission(ctx, position, direction, hit.distance);
	return air > 0 ? { hit, air } : null;
}

export type GatherDeposit = (light: SpectralLanes, direction: Vec3, sheetPath?: string) => void;
/** What light from `direction`, leaving a sheet at cosine `exit`, is worth; null to drop it. */
export type GatherWeigh = (direction: Vec3, exit: number) => Rgb | null;

/**
 * One sample of the light of a distant source, or of the halo of the sky, behind one group of
 * sheets. The scattered direction is drawn as a photon draws it, and the sheet point follows
 * from it. A bundle of cross-section `dA cos(receiver)` leaves `dA cos(receiver) / cos(exit)` of
 * the sheet, so the weight is a photon's times that ratio.
 */
function gatherFromSource(
	ctx: ReceiverGatherContext,
	sheets: GatherSheets,
	source: GatheredSource,
	point: GatherPoint,
	group: GatherSheetGroup,
	lanes: () => SpectralLanes,
	random: () => number,
	work: GatherWork,
	deposit: GatherDeposit,
	weigh?: GatherWeigh,
): void {
	const s =
		source.kind === 'sky'
			? sampleHalo(source, random(), random(), random())
			: sampleDistant(source, point.position, random(), random());
	if (!s) return;
	const n = group[0]!.normal;
	const entry = Math.abs(dot(s.direction, n));
	if (!(entry > 1e-9)) return;
	const photon = neg(s.direction);
	const template = group[0]!.hits[dot(photon, n) < 0 ? 0 : 1];
	const face = template.mediumInterface;
	// Use the shared planar eligibility so a synthetic unfiltered constant sheet is
	// never given the Fresnel law here; it stays with the general sheet sampler.
	const smooth =
		face.kind === 'thin-sheet' && isPlanarSheetEligible(face)
			? smoothSheetTransfer(entry, face.roughness ?? 0, face.sheetColour ?? null, null)
			: null;

	const emitBranch = (direction: Vec3, weight: Rgb): void => {
		const cos = dot(direction, point.normal);
		const exit = dot(direction, n);
		if (!(cos > 0) || Math.abs(exit) < 1e-9) return;
		if (!group.some((sheet) => crosses(sheets, sheet, point.position, direction, exit))) return;
		const worth = weigh?.(direction, exit);
		if (worth === null) return;
		const seen = seenSheet(ctx, point, direction, group, work);
		if (!seen) return;
		const through = sourceVisibility(ctx, seen.hit, s.direction, random, work);
		if (!through) return;
		const cloud =
			source.kind === 'distant' && source.cloud && ctx.weather
				? cloudShadow(ctx.weather.layer, seen.hit.position as Vec3, s.direction)
				: 1;
		const k = (seen.air * cloud * entry * cos) / Math.abs(exit);
		const light = lanes();
		light.scale(weight);
		light.scale(through);
		light.scale(s.value);
		light.scale([k, k, k]);
		if (worth) light.scale(worth);
		if (light.mean > 0) deposit(light, direction, seen.hit.instancePath);
	};

	if (smooth?.smooth) {
		if (smooth.transmitProb > 0) emitBranch(s.direction, smooth.transmitWeight);
		if (smooth.reflectProb > 0) {
			const dn = dot(s.direction, n);
			const refl: Vec3 = [
				s.direction[0] - 2 * dn * n[0],
				s.direction[1] - 2 * dn * n[1],
				s.direction[2] - 2 * dn * n[2],
			];
			emitBranch(refl, [smooth.reflectProb, smooth.reflectProb, smooth.reflectProb]);
		}
		return;
	}
	const scattered = scatterForwardSheet(template, photon, null, random(), random);
	if (scattered.outcome === 'absorbed') return;
	emitBranch(neg(scattered.outgoingDirection), scattered.weight);
}

/** Below this solid angle the rectangle is flat to rounding, and an even draw over it will do. */
export const FLAT_SOLID_ANGLE = 1e-4;

/**
 * A direction drawn evenly over the solid angle of a sheet (Ureña, Fajardo and King 2013), and
 * `1 / pdf`. An even draw over its area would blow up on a window reveal, which touches the pane.
 */
export function aimAtSheet(
	sheet: GatherSheet,
	at: Vec3,
	a: number,
	b: number,
): { readonly direction: Vec3; readonly solidAngle: number } | null {
	const { centre, u, v, normal } = sheet;
	const c: Vec3 = [centre[0] - at[0], centre[1] - at[1], centre[2] - at[2]];
	const [lu, lv] = [Math.sqrt(dot(u, u)), Math.sqrt(dot(v, v))];
	const [cx, cy, cz] = [dot(c, u) / lu, dot(c, v) / lv, dot(c, normal)];
	const [x0, x1, y0, y1] = [cx - lu, cx + lu, cy - lv, cy + lv];
	const z0 = -Math.abs(cz);
	if (!(z0 < -1e-9)) return null;
	const unit = (y: number, z: number): readonly [number, number] => {
		const l = Math.hypot(y, z);
		return [y / l, z / l];
	};
	// Inward normals of the four side planes: (0, n0), (n1, 0), (0, n2), (n3, 0) in (x or y, z).
	const n0 = unit(z0, -y0);
	const n1 = unit(-z0, x1);
	const n2 = unit(-z0, y1);
	const n3 = unit(z0, -x0);
	const g0 = Math.acos(-n0[1] * n1[1]);
	const g1 = Math.acos(-n1[1] * n2[1]);
	const g2 = Math.acos(-n2[1] * n3[1]);
	const g3 = Math.acos(-n3[1] * n0[1]);
	let solidAngle = g0 + g1 + g2 + g3 - 2 * Math.PI;
	let x: number;
	let y: number;
	if (solidAngle > FLAT_SOLID_ANGLE) {
		const [b0, b1] = [n0[1], n2[1]];
		const au = a * solidAngle + 2 * Math.PI - g2 - g3;
		const fu = (Math.cos(au) * b0 - b1) / Math.sin(au);
		const cu = Math.min(1, Math.max(-1, (fu > 0 ? 1 : -1) / Math.sqrt(fu * fu + b0 * b0)));
		x = Math.min(x1, Math.max(x0, (-cu * z0) / Math.sqrt(Math.max(1e-30, 1 - cu * cu))));
		const d = Math.hypot(x, z0);
		const h0 = y0 / Math.hypot(d, y0);
		const h1 = y1 / Math.hypot(d, y1);
		const h = h0 + b * (h1 - h0);
		y = Math.min(y1, Math.max(y0, (h * d) / Math.sqrt(Math.max(1e-30, 1 - h * h))));
	} else {
		x = x0 + a * (x1 - x0);
		y = y0 + b * (y1 - y0);
		solidAngle = (sheet.area * -z0) / Math.hypot(x, y, z0) ** 3;
	}
	const [p, q] = [(x - cx) / lu, (y - cy) / lv];
	const to: Vec3 = [
		c[0] + p * u[0] + q * v[0],
		c[1] + p * u[1] + q * v[1],
		c[2] + p * u[2] + q * v[2],
	];
	const d = Math.hypot(to[0], to[1], to[2]);
	return { direction: [to[0] / d, to[1] / d, to[2] / d], solidAngle };
}

/** One sample of the even sky behind one sheet, in the direction `(a, b)` picks. */
function gatherEvenSky(
	ctx: ReceiverGatherContext,
	source: SkySource,
	point: GatherPoint,
	sheet: GatherSheet,
	a: number,
	b: number,
	lanes: () => SpectralLanes,
	random: () => number,
	work: GatherWork,
	deposit: GatherDeposit,
): void {
	const aimed = aimAtSheet(sheet, point.position, a, b);
	if (!aimed) return;
	const { direction } = aimed;
	const cos = dot(direction, point.normal);
	if (!(cos > 0)) return;
	const seen = seenSheet(ctx, point, direction, [sheet], work);
	if (!seen) return;
	const face = seen.hit.mediumInterface;
	const entryCos = Math.abs(dot(direction, seen.hit.normal as Vec3));
	const smooth =
		face.kind === 'thin-sheet' && isPlanarSheetEligible(face)
			? smoothSheetTransfer(entryCos, face.roughness ?? 0, face.sheetColour ?? null, null)
			: null;

	const emitSkyBranch = (outDir: Vec3, weight: Rgb, full: boolean): void => {
		const radiance = full
			? (evaluateForwardSkyField(source.field, outDir).radiance as Rgb)
			: evenSky(source, outDir);
		if (!(radiance[0] + radiance[1] + radiance[2] > 0)) return;
		const through = sourceVisibility(ctx, seen.hit, outDir, random, work);
		if (!through) return;
		const k = seen.air * cos * aimed.solidAngle;
		const light = lanes();
		light.scale(weight);
		light.scale(through);
		light.scale(radiance);
		light.scale([k, k, k]);
		if (light.mean > 0) deposit(light, direction, sheet.path);
	};

	if (smooth?.smooth) {
		if (smooth.transmitProb > 0) emitSkyBranch(direction, smooth.transmitWeight, true);
		if (smooth.reflectProb > 0) {
			const sn = seen.hit.normal as Vec3;
			const dn = dot(direction, sn);
			const refl: Vec3 = [
				direction[0] - 2 * dn * sn[0],
				direction[1] - 2 * dn * sn[1],
				direction[2] - 2 * dn * sn[2],
			];
			emitSkyBranch(refl, [smooth.reflectProb, smooth.reflectProb, smooth.reflectProb], true);
		}
		return;
	}
	const scattered = scatterForwardSheet(seen.hit, direction, null, random(), random);
	if (scattered.outcome === 'absorbed') return;
	emitSkyBranch(scattered.outgoingDirection, scattered.weight, false);
}

/**
 * Draws at a point that a sheet stands between it and the source. A pane passes a ray or turns it
 * back, and that choice is most of the noise.
 */
export const AIMED_DRAWS = 8;
/** Points this share beyond the edge of a sheet's light still count as behind it. */
export const AIMED_MARGIN = 1.2;

/** The light of a distant source at one point. How often it draws depends on the point alone. */
export function gatherAtPoint(
	ctx: ReceiverGatherContext,
	sheets: GatherSheets,
	source: DistantSource,
	point: GatherPoint,
	lanes: () => SpectralLanes,
	random: () => number,
	work: GatherWork,
	deposit: GatherDeposit,
	weigh?: GatherWeigh,
): void {
	const towards = source.cone.direction;
	for (const group of sheets.groups) {
		const exit = dot(towards, group[0]!.normal);
		const face = group[0]!.hits[0].mediumInterface;
		const isSmooth =
			face.kind === 'thin-sheet' &&
			isPlanarSheetEligible(face) &&
			smoothSheetTransfer(1, face.roughness ?? 0, null, null).smooth;
		const aimed =
			!isSmooth &&
			Math.abs(exit) > 1e-9 &&
			dot(towards, point.normal) > 0 &&
			group.some((sheet) => crosses(sheets, sheet, point.position, towards, exit, AIMED_MARGIN));
		const draws = aimed ? AIMED_DRAWS : 1;
		const share = 1 / draws;
		for (let draw = 0; draw < draws; draw++)
			gatherFromSource(
				ctx,
				sheets,
				source,
				point,
				group,
				lanes,
				random,
				work,
				(light, direction, sheetPath) => {
					light.scale([share, share, share]);
					deposit(light, direction, sheetPath);
				},
				weigh,
			);
	}
}

/** Whether the ray meets the shared sheet support; a hair too large, as the query decides. */
function crosses(
	sheets: GatherSheets,
	sheet: GatherSheet,
	at: Vec3,
	direction: Vec3,
	exit: number,
	slack = 1 + 1e-6,
): boolean {
	const support = sheets.supports?.get(sheet.path);
	if (support) return raySheetSupportHit(support, at, direction, slack) !== null;
	const x = sheet.centre[0] - at[0];
	const y = sheet.centre[1] - at[1];
	const z = sheet.centre[2] - at[2];
	const { normal: n, u, v } = sheet;
	const t = (x * n[0] + y * n[1] + z * n[2]) / exit;
	if (!(t > 0)) return false;
	const q: Vec3 = [t * direction[0] - x, t * direction[1] - y, t * direction[2] - z];
	return Math.abs(dot(q, u)) <= dot(u, u) * slack && Math.abs(dot(q, v)) <= dot(v, v) * slack;
}

/** Draws, and where they stand: four words say all that is to come. */
export type GatherStream = (() => number) & {
	mark(into: Int32Array, at: number): void;
	isAt(from: Int32Array, at: number): boolean;
	goTo(from: Int32Array, at: number): void;
};

/** `sfc32`, seeded by integers; each seed is its own stream. */
export function gatherStream(a: number, b: number, c: number, d: number): GatherStream {
	let [x, y, z, w] = [a | 0, b | 0, c | 0, d | 0];
	const next = (): number => {
		const t = (((x + y) | 0) + w) | 0;
		w = (w + 1) | 0;
		x = y ^ (y >>> 9);
		y = (z + (z << 3)) | 0;
		z = (z << 21) | (z >>> 11);
		z = (z + t) | 0;
		return (t >>> 0) / 4294967296;
	};
	for (let i = 0; i < 12; i++) next();
	return Object.assign(next, {
		mark(into: Int32Array, at: number) {
			into[at] = x;
			into[at + 1] = y;
			into[at + 2] = z;
			into[at + 3] = w;
		},
		isAt: (from: Int32Array, at: number) =>
			from[at] === x && from[at + 1] === y && from[at + 2] === z && from[at + 3] === w,
		goTo(from: Int32Array, at: number) {
			[x, y, z, w] = [from[at]!, from[at + 1]!, from[at + 2]!, from[at + 3]!];
		},
	});
}

/** A receiver cell, prepared for sampling points on it. */
export type GatherCell = {
	readonly normal: Vec3;
	/**
	 * World-space triangles of its surface, three corners each. The light of a cell is spread over
	 * its surface only, so a point next to an edge or in a hole must not count.
	 */
	readonly corners: readonly Vec3[];
	/** Area of the triangles up to and with each. */
	readonly cumulativeArea: Float64Array;
};

/** Rounding of a point computed from its chart. */
const POSITION_ERROR_M = 4e-7;

export function prepareGatherCell(
	mesh: ReceiverMesh,
	cell: ReceiverCell,
	{ frame }: Pick<V1PatchChartBinding, 'frame'>,
): GatherCell {
	const { origin, uAxis, vAxis, normal } = frame;
	const triangles = receiverCellCoveredTriangles(mesh, cell);
	const corners = triangles.flatMap((triangle) =>
		triangle.corners.map(
			([u, v]): Vec3 => [
				origin[0] + u * uAxis[0] + v * vAxis[0],
				origin[1] + u * uAxis[1] + v * vAxis[1],
				origin[2] + u * uAxis[2] + v * vAxis[2],
			],
		),
	);
	let area = 0;
	const cumulativeArea = Float64Array.from(triangles, ({ chartArea }) => (area += chartArea));
	return { normal, corners, cumulativeArea };
}

export function pointOn(cell: GatherCell, u0: number, u1: number, u2: number): GatherPoint {
	const { cumulativeArea: areas, corners } = cell;
	const target = u0 * areas[areas.length - 1]!;
	let i = 0;
	while (i < areas.length - 1 && target >= areas[i]!) i++;
	const r = Math.sqrt(u1);
	const [a, b, c] = [1 - r, r * (1 - u2), r * u2];
	const [p, q, s] = [corners[3 * i]!, corners[3 * i + 1]!, corners[3 * i + 2]!];
	return {
		position: [
			a * p[0] + b * q[0] + c * s[0],
			a * p[1] + b * q[1] + c * s[1],
			a * p[2] + b * q[2] + c * s[2],
		],
		normal: cell.normal,
		positionError: POSITION_ERROR_M,
	};
}

/** Steps of Roberts' additive lattice in four dimensions. */
export const LATTICE = [
	0.8566748838545029, 0.733891856627126, 0.6287067210378087, 0.5385972572236101,
];

/**
 * `count` samples of one source on one cell. They are spread over the cell and over each sheet
 * by one randomly shifted lattice: their mean is unbiased, but only separate calls are
 * independent.
 */
export function gatherCell(
	ctx: ReceiverGatherContext,
	sheets: GatherSheets,
	source: GatheredSource,
	cell: GatherCell,
	count: number,
	random: () => number,
	work: GatherWork,
	deposit: GatherDeposit,
	onDrawEnd?: () => void,
): void {
	if (cell.cumulativeArea.length === 0) return;
	const shift = LATTICE.map(() => random());
	const spread = (d: number, k: number) => (shift[d]! + k * LATTICE[d]!) % 1;
	const hero = random();
	// Use an area-preserving 2D stratified grid (Eric Heitz reflection map on each triangle)
	// when `count >= 16` so 1D shadow edges across rectangular cells converge at O(N^{-3/2})!
	const triCount = cell.cumulativeArea.length;
	const perTri = count >= 16 && triCount <= 4 ? Math.floor(count / triCount) : 0;
	const gridX = perTri >= 4 ? Math.max(2, Math.floor(Math.sqrt(perTri))) : 0;
	const gridY = gridX > 0 ? Math.floor(perTri / gridX) : 0;
	const totalA = cell.cumulativeArea[triCount - 1]!;
	// Every triangle gets as many points as the next, so they all have to be of one size.
	const alike = cell.cumulativeArea.every(
		(sum, t) =>
			Math.abs((sum - (cell.cumulativeArea[t - 1] ?? 0)) * triCount - totalA) <= 1e-4 * totalA,
	);
	const useGrid = alike && gridX * gridY * triCount === count && count >= 16;
	for (let k = 0; k < count; k++) {
		let point: GatherPoint;
		if (useGrid) {
			const ti = Math.floor(k / perTri);
			const m = k - ti * perTri;
			const ix = m % gridX;
			const iy = Math.floor(m / gridX);
			let u = (ix + random()) / gridX;
			let v = (iy + random()) / gridY;
			if (u + v > 1) {
				u = 1 - u;
				v = 1 - v;
			}
			const w = 1 - u - v;
			const [p, q, s] = [
				cell.corners[3 * ti]!,
				cell.corners[3 * ti + 1]!,
				cell.corners[3 * ti + 2]!,
			];
			point = {
				position: [
					w * p[0] + u * q[0] + v * s[0],
					w * p[1] + u * q[1] + v * s[1],
					w * p[2] + u * q[2] + v * s[2],
				],
				normal: cell.normal,
				positionError: POSITION_ERROR_M,
			};
		} else {
			point = pointOn(cell, (k + random()) / count, spread(0, k), spread(1, k));
		}
		const lanes = () => new SpectralLanes(SPECTRAL_BUNDLE_LANES, (hero + k / count) % 1);
		if (source.kind !== 'sky') {
			gatherAtPoint(ctx, sheets, source, point, lanes, random, work, deposit);
			onDrawEnd?.();
			continue;
		}
		for (const group of sheets.groups) {
			let anyFront = false;
			for (const sheet of group) {
				const scx = sheet.centre[0] - point.position[0];
				const scy = sheet.centre[1] - point.position[1];
				const scz = sheet.centre[2] - point.position[2];
				if (
					scx * point.normal[0] +
						scy * point.normal[1] +
						scz * point.normal[2] +
						Math.abs(dot(sheet.u, point.normal)) +
						Math.abs(dot(sheet.v, point.normal)) >
					0
				) {
					anyFront = true;
					break;
				}
			}
			if (!anyFront) continue;
			const firstFace = group[0]!.hits[0].mediumInterface;
			const isSmoothGroup =
				firstFace.kind === 'thin-sheet' &&
				isPlanarSheetEligible(firstFace) &&
				smoothSheetTransfer(1, firstFace.roughness ?? 0, null, null).smooth;
			if (!isSmoothGroup)
				gatherFromSource(ctx, sheets, source, point, group, lanes, random, work, deposit);
			const [a, b] = [spread(2, k), spread(3, k)];
			for (const sheet of group)
				gatherEvenSky(ctx, source, point, sheet, a, b, lanes, random, work, deposit);
		}
		onDrawEnd?.();
	}
}
