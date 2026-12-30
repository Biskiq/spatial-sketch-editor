/**
 * G4 Stage 6b WS8 · light that crosses one flat rough sheet and reflects once off a broad
 * surface before it lands.
 *
 * A photon reaches a given cell on this path very rarely, and is bright when it does. Two
 * estimators replace it, and the balance heuristic weighs every path by how likely each was to
 * draw it (Veach and Guibas 1995):
 *
 * - photons traced from the sheets to the surfaces they light, each then joined to many cells.
 *   They are steady across a room, and blow up in a corner;
 * - a direction drawn at the cell, whose surface then gathers from the sheets. It is steady in a
 *   corner, and rarely looks at a small bright patch.
 *
 * Both draw the scattering at the sheet alike, so its density cancels from the weights.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { queryOpticalScene } from '../optics/query';
import type { OpticalHit, SurfaceShading } from '../optics/types';
import { cosineDirection } from '../diffuse/random';
import { tangentFrame } from '../emitters/sampling';
import { luminance, neg, toLocal } from '../transport/context';
import { evaluateSurfaceSplit, hasSpecularLobe, lobes } from '../transport/surface';
import { shadow as cloudShadow } from '../weather/clouds';
import { dot3 as dot } from './contract';
import { forwardAdjointCosine, scatterForwardSheet } from './forward-scattering';
import {
	airTransmission,
	gatherAtPoint,
	sampleDistant,
	sourceVisibility,
	type DistantSource,
	type GatherStream,
	type GatherDeposit,
	type GatheredSource,
	type GatherPoint,
	type GatherSheetGroup,
	type GatherSheets,
	type GatherWork,
	type ReceiverGatherContext,
} from './receiver-gather';
import { SPECTRAL_BUNDLE_LANES, SpectralLanes } from './wavelength-lanes';

/** Below this the reflection is a narrow beam, which photons follow better than cells find it. */
const BROAD_ROUGHNESS = 0.3;

/** Whether receivers gather what this surface reflects. Photons and receivers both ask here. */
export const reflectsBroadly = (shading: SurfaceShading): boolean =>
	hasSpecularLobe(shading) &&
	shading.roughness >= BROAD_ROUGHNESS &&
	!shading.wetFilm &&
	!((shading.clearcoat ?? 0) > 0) &&
	!((shading.anisotropy ?? 0) !== 0) &&
	!shading.sheen?.some((v) => v > 0);

/** A source this much dimmer than the brightest is left to photons; nobody could see its noise. */
const FAINT = 1e-4;

/** The sources whose once-reflected light receivers gather, given what the surfaces are made of. */
export function reflectedSourcesOf(
	sources: readonly GatheredSource[],
	shading: Iterable<SurfaceShading>,
): ReadonlySet<string> {
	const distant = sources.filter((source): source is DistantSource => source.kind === 'distant');
	const brightest = Math.max(0, ...distant.map((source) => luminance([...source.irradiance])));
	if (![...shading].some(reflectsBroadly)) return new Set();
	return new Set(
		distant
			.filter((source) => luminance([...source.irradiance]) > FAINT * brightest)
			.map((source) => source.sourceId),
	);
}

export type ReflectedGatherContext = ReceiverGatherContext & {
	/** By the material id of a hit, as photons look it up. */
	readonly shading: ReadonlyMap<string, SurfaceShading>;
};

type LitSurface = Pick<OpticalHit, 'position' | 'normal' | 'instancePath' | 'materialId'> & {
	readonly shading: Pick<OpticalHit['shading'], 'normal'>;
};

/** A photon from a sheet, stopped where it lands. */
type LitPoint = {
	readonly hit: LitSurface;
	readonly shading: SurfaceShading;
	/** The way the photon travels. */
	readonly direction: Vec3;
	/** Occurrence path of the sheet this photon crossed. */
	readonly sheetPath: string;
	readonly light: SpectralLanes;
	readonly mean: number;
	/** Photons per unit area of the surface it lands on. */
	readonly density: number;
};
export type LitPoints = { readonly points: readonly LitPoint[]; readonly traced: number };

/** Words of a stream, and numbers of a way: the sheet, out into the room, how far, to the source. */
const [MARK, WAY] = [4, 11];
/**
 * How each photon went. One whose rays kept clear of all that changed, and whose draws began alike,
 * would land in the same place with the same light to the last digit.
 */
export type LitTrail = {
	/** Where the draws stood before each photon, and after the last. */
	readonly marks: Int32Array;
	readonly ways: Float32Array;
	/** Of each photon its point, or -1. */
	readonly pointOf: Int32Array;
};
/** Bytes of the trail of `count` photons. */
export const litTrailBytes = (count: number): number =>
	4 * (MARK * (count + 1) + (WAY + 1) * count);
export type LitBefore = LitPoints & {
	readonly trail: LitTrail;
	/** Whether nothing changed near this ray, which goes `far` along `direction`. */
	readonly clear: (ways: Float32Array, origin: number, direction: number, far: number) => boolean;
};

/** Photons traced between two pauses, about 2 ms. */
const TRACE_STEP = 64;

const areaOf = (group: GatherSheetGroup): number =>
	group.reduce((sum, sheet) => sum + sheet.area, 0);

/** Light per unit solid angle that `shading` sends along `out`, over the light that lands. */
function reflection(
	hit: LitSurface,
	shading: SurfaceShading,
	incoming: Vec3,
	out: Vec3,
): Rgb | null {
	const ns = hit.shading.normal as Vec3;
	const ng = hit.normal as Vec3;
	const wo = neg(incoming);
	if (dot(wo, ns) <= 0 || dot(out, ns) <= 0 || dot(wo, ng) * dot(out, ng) <= 0) return null;
	const cos = forwardAdjointCosine(wo, out, ns, ng);
	if (cos === null) return null;
	const [t, b] = tangentFrame(ns);
	const woL = toLocal(wo, t, b, ns);
	const { specular } = evaluateSurfaceSplit(
		lobes(shading, woL, false),
		woL,
		toLocal(out, t, b, ns),
	);
	return [specular[0] * cos, specular[1] * cos, specular[2] * cos];
}

/** Trace `count` photons of a distant source from the sheets to the first surface they meet. */
export function* litPointsSteps(
	ctx: ReflectedGatherContext,
	sheets: GatherSheets,
	source: DistantSource,
	count: number,
	random: GatherStream,
	work: GatherWork,
	before: LitBefore | null = null,
	/** Whether to say how each photon went. */
	trailed = true,
): Generator<void, LitPoints & { readonly trail: LitTrail | null; readonly kept: number }, void> {
	const points: LitPoint[] = [];
	const marks = new Int32Array(trailed ? MARK * (count + 1) : 0);
	const ways = new Float32Array(trailed ? WAY * count : 0);
	const pointOf = new Int32Array(trailed ? count : 0).fill(-1);
	let kept = 0;
	const known = before?.traced === count ? before : null;
	const isKnown = (i: number): boolean => {
		if (!known?.trail || !random.isAt(known.trail.marks, MARK * i)) return false;
		const own = known.trail.ways;
		const at = WAY * i;
		return (
			(own[at + 6] === 0 || known.clear(own, at, at + 3, own[at + 6]!)) &&
			(own[at + 10] === 0 || known.clear(own, at, at + 7, Number.POSITIVE_INFINITY))
		);
	};
	const total = sheets.groups.reduce((sum, group) => sum + areaOf(group), 0);
	for (let i = 0; i < count; i++) {
		if (i % TRACE_STEP === 0) yield;
		if (trailed) random.mark(marks, MARK * i);
		if (isKnown(i)) {
			const { trail } = known!;
			const own = trail.pointOf[i]!;
			if (trailed) ways.set(trail.ways.subarray(WAY * i, WAY * (i + 1)), WAY * i);
			if (own >= 0) pointOf[i] = points.push(known!.points[own]!) - 1;
			random.goTo(trail.marks, MARK * (i + 1));
			kept++;
			continue;
		}
		const hero = random();
		let target = ((i + random()) / count) * total;
		let group = sheets.groups[0]!;
		let sheet = group[0]!;
		search: for (group of sheets.groups)
			for (sheet of group) {
				if (target < sheet.area) break search;
				target -= sheet.area;
			}
		const [a, b] = [2 * Math.min(1, Math.max(0, target / sheet.area)) - 1, 2 * random() - 1];
		const at = sheet.centre.map((x, c) => x + a * sheet.u[c]! + b * sheet.v[c]!) as unknown as Vec3;
		const s = sampleDistant(source, at, random(), random());
		if (!s) continue;
		const entry = Math.abs(dot(s.direction, sheet.normal));
		if (!(entry > 1e-9)) continue;
		const photon = neg(s.direction);
		const template = sheet.hits[dot(photon, sheet.normal) < 0 ? 0 : 1];
		const scattered = scatterForwardSheet(template, photon, null, random(), random);
		if (scattered.outcome === 'absorbed') continue;
		const direction = scattered.outgoingDirection;
		const exit = Math.abs(dot(direction, sheet.normal));
		if (exit < 1e-9) continue;
		const from: GatherPoint = {
			position: at,
			normal: template.normal as Vec3,
			positionError: template.positionError,
		};
		const landed = queryOpticalScene(ctx.scene, {
			kind: 'nearest',
			ignoreRefusedDielectrics: true,
			ray: { origin: at, direction, mip: 0, blockBackfaces: true, from },
		});
		const way = WAY * i;
		if (trailed) {
			ways.set(at, way);
			ways.set(direction, way + 3);
		}
		ways[way + 6] = landed.status === 'hit' ? landed.hit.distance : Number.POSITIVE_INFINITY;
		work.queries += 1;
		work.triangles += landed.work.triangles;
		if (landed.status === 'uncertain') work.unresolved += 1;
		if (landed.status !== 'hit') continue;
		const { hit } = landed;
		const shading = ctx.shading.get(hit.materialId);
		if (hit.mediumInterface.kind !== 'opaque' || !hit.receives) continue;
		if (!shading || !reflectsBroadly(shading)) continue;
		const cos = Math.abs(dot(direction, hit.normal as Vec3));
		if (!(cos > 1e-9)) continue;
		const air = airTransmission(ctx, at, direction, hit.distance);
		if (!(air > 0)) continue;
		if (trailed) ways.set(s.direction, way + 7);
		ways[way + 10] = 1;
		const through = sourceVisibility(ctx, from, s.direction, random, work);
		if (!through) continue;
		const cloud = source.cloud && ctx.weather ? cloudShadow(ctx.weather.layer, at, s.direction) : 1;
		const k = air * cloud * entry * total;
		const light = new SpectralLanes(SPECTRAL_BUNDLE_LANES, hero);
		light.scale(scattered.weight);
		light.scale(through);
		light.scale(s.value);
		light.scale([k, k, k]);
		if (!(light.mean > 0)) continue;
		// The photon could have left any sheet of its group; the chance of that one is its area.
		pointOf[i] = points.length;
		points.push({
			hit: {
				position: hit.position,
				normal: hit.normal,
				instancePath: hit.instancePath,
				materialId: hit.materialId,
				shading: { normal: hit.shading.normal },
			},
			shading,
			direction,
			sheetPath: sheet.path,
			light,
			mean: light.mean,
			density: cos / (exit * total),
		});
	}
	if (!trailed) return { points, traced: count, trail: null, kept };
	random.mark(marks, MARK * count);
	return { points, traced: count, trail: { marks, ways, pointOf }, kept };
}

/** Photons weighed for each one that is joined to the cell. */
export const CANDIDATES = 8;
/** How many ordinary draws one such join counts for in the balance. Any value is unbiased. */
export const JOIN_DRAWS = 4;
/** Paths a direction draw is this unlikely to own are kept at random, not traced every time. */
export const RARE_SHARE = 0.25;

/** One sample of the light that `source` sends to `point` by way of one sheet and one surface. */
export function gatherReflected(
	ctx: ReflectedGatherContext,
	sheets: GatherSheets,
	source: DistantSource,
	lit: LitPoints,
	point: GatherPoint,
	random: () => number,
	work: GatherWork,
	deposit: GatherDeposit,
): void {
	const { position: x, normal: n } = point;
	/** Chance that a joined photon, not a direction, supplies this path. */
	const joinedShare = (density: number, cosX: number, cosP: number, r2: number): number => {
		const joined = JOIN_DRAWS * density;
		return joined / (joined + (cosX * cosP) / (Math.PI * r2));
	};

	if (lit.points.length > 0) {
		let sum = 0;
		let kept: { p: LitPoint; to: Vec3; r: number; value: Rgb; weight: number } | null = null;
		for (let i = 0; i < CANDIDATES; i++) {
			const p =
				lit.points[Math.min(lit.points.length - 1, Math.floor(random() * lit.points.length))]!;
			const pick = random();
			const at = p.hit.position;
			const d: Vec3 = [at[0] - x[0], at[1] - x[1], at[2] - x[2]];
			const r2 = dot(d, d);
			if (!(r2 > 1e-12)) continue;
			const r = Math.sqrt(r2);
			const to: Vec3 = [d[0] / r, d[1] / r, d[2] / r];
			const cosX = dot(to, n);
			if (!(cosX > 0)) continue;
			const f = reflection(p.hit, p.shading, p.direction, neg(to));
			if (!f) continue;
			const cosP = Math.abs(dot(to, p.hit.normal as Vec3));
			const k = (joinedShare(p.density, cosX, cosP, r2) * cosX) / r2;
			const value: Rgb = [f[0] * k, f[1] * k, f[2] * k];
			const weight = p.mean * luminance(value);
			if (!(weight > 0)) continue;
			sum += weight;
			if (pick * sum < weight) kept = { p, to, r, value, weight };
		}
		if (kept) {
			const { p, to, r, value, weight } = kept;
			const seen = queryOpticalScene(ctx.scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: { origin: x, direction: to, mip: 0, blockBackfaces: true, from: point },
			});
			work.queries += 1;
			work.triangles += seen.work.triangles;
			if (seen.status === 'uncertain') work.unresolved += 1;
			if (
				seen.status === 'hit' &&
				seen.hit.instancePath === p.hit.instancePath &&
				Math.abs(seen.hit.distance - r) <= 1e-4 * (1 + r)
			) {
				const air = airTransmission(ctx, x, to, r);
				const k = ((sum / (CANDIDATES * weight)) * lit.points.length * air) / lit.traced;
				const light = p.light.clone();
				light.scale([value[0] * k, value[1] * k, value[2] * k]);
				if (light.mean > 0) deposit(light, to, p.sheetPath);
			}
		}
	}

	const [t, b] = tangentFrame(n);
	const to = cosineDirection(n, [t, b], random(), random());
	const cosX = dot(to, n);
	if (!(cosX > 0)) return;
	const hero = random();
	const found = queryOpticalScene(ctx.scene, {
		kind: 'nearest',
		ignoreRefusedDielectrics: true,
		ray: { origin: x, direction: to, mip: 0, blockBackfaces: true, from: point },
	});
	work.queries += 1;
	work.triangles += found.work.triangles;
	if (found.status === 'uncertain') work.unresolved += 1;
	if (found.status !== 'hit') return;
	const { hit } = found;
	if (hit.mediumInterface.kind !== 'opaque' || !hit.receives) return;
	const shading = ctx.shading.get(hit.materialId);
	if (!shading || !reflectsBroadly(shading)) return;
	const out = neg(to);
	const cosP = dot(out, hit.normal as Vec3);
	if (!(Math.abs(cosP) > 1e-9)) return;
	const facing = (cosP > 0 ? hit.normal : neg(hit.normal as Vec3)) as Vec3;
	const air = airTransmission(ctx, x, to, hit.distance);
	if (!(air > 0)) return;
	const total = sheets.groups.reduce((sum, group) => sum + areaOf(group), 0);
	gatherAtPoint(
		ctx,
		sheets,
		source,
		{ position: hit.position as Vec3, normal: facing, positionError: hit.positionError },
		() => new SpectralLanes(SPECTRAL_BUNDLE_LANES, hero),
		random,
		work,
		(light, _dir, sheetPath) => deposit(light, to, sheetPath),
		(towardsSheet, exit) => {
			const f = reflection(hit, shading, neg(towardsSheet), out);
			if (!f) return null;
			const density = dot(towardsSheet, facing) / (Math.abs(exit) * total);
			const share = 1 - joinedShare(density, cosX, Math.abs(cosP), hit.distance ** 2);
			if (share < RARE_SHARE && random() * RARE_SHARE >= share) return null;
			const k = (Math.max(share, RARE_SHARE) * Math.PI * air) / Math.abs(cosP);
			return [f[0] * k, f[1] * k, f[2] * k];
		},
	);
}
