/**
 * G4 Stage 6b WS8 · the light that a matte or dull surface in view receives from the rest of the scene.
 *
 * The ordinary path and the path of caustic light each followed one ray from such a surface, with
 * all their bookkeeping, only to read solved light where it landed. Here a ray finds the next
 * surface and reads what both solutions hold there. That is so much cheaper that a sample can
 * afford several.
 *
 * Some rays aim at ordinary light. They alone bring it, so it is the same to the last bit whether
 * or not there is caustic light. The others aim at caustic light, which all rays bring, weighted
 * by the chance that any of them had to go this way (Veach and Guibas 1995).
 *
 * What no solution holds (reflections, solids of glass, surfaces without patches) comes from the
 * full paths, resumed where the ray landed: always when nothing is stored there, else now and
 * then, for the difference alone. So the mean is that of the full paths, whatever the chance.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import type { OpticalHit, QueryResult } from '../optics/types';
import { powerHeuristic, tangentFrame } from '../emitters/sampling';
import { sheetReflectance, sheetTransmissionLinear } from '../optical/sheet-optics';
import type { CausticClosure, EyePathSample } from '../g4/eye-transport';
import { diffuseResponseFamily } from '../g4/response-eval';
import { BOUNCE_MIN_BREADTH, type EyeBounce } from './bounce-filter';
import {
	aimBounce,
	behindSheet,
	turnAim,
	type Aim,
	type BroadGuide,
	type GuidePlace,
} from './broad-guide';
import {
	dot,
	luminance,
	nearest,
	neg,
	toLocal,
	toWorld,
	uncertain,
	type From,
	type TraceContext,
} from './context';
import { tracePathSample, type ResumedRay } from './path';
import type { Sampler } from './random';
import { diffuseClosureScale, hasSpecularLobe, sampleSurface, scatterSurface } from './surface';
import type { BroadVertex } from './vertex';

/** Chance of a full path for a reflection as strong as the light that fell on it. */
const REFLECTED_CHANCE = 0.4;
const LEAST_CHANCE = 0.004;
const MAX_SEGMENTS = 16;

/** What the rays of one lobe brought of one kind of light. */
export type LobeLight = {
	/** One colour for ordinary light; for caustic light Q, then U. */
	readonly light: number[];
	/** Throughput just after the bounce. */
	readonly weight: Rgb;
	/** Part of the rays that left in this lobe, and their sum of 1 / (breadth × way). */
	part: number;
	inverseReach: number;
};
type Lobes = { readonly diffuse: LobeLight; readonly specular: LobeLight };
export const LOBES = ['diffuse', 'specular'] as const;

export type GatheredLight = {
	readonly ordinary: Lobes;
	readonly caustic: Lobes;
	/** False when the light of a ray could not be told. */
	ordinaryQualified: boolean;
	causticQualified: boolean;
	/** The caustic paths that were resumed. */
	readonly resumed: EyePathSample[];
};

export type GatherSetup = {
	/** Its guide aims at ordinary light. */
	readonly ctx: TraceContext;
	readonly caustic: {
		/** Aims at caustic light, on the same patches. */
		readonly guide: BroadGuide;
		readonly closure: CausticClosure;
		/** The full path of caustic light from a surface that a ray has met. */
		resume(
			origin: Vec3,
			direction: Vec3,
			first: QueryResult,
			beta: Rgb,
			stratum: number,
			rng: Sampler,
		): EyePathSample;
	} | null;
};

/** Rays that bring both kinds of light, and more that bring caustic light alone. */
export type GatherRays = { readonly shared: number; readonly caustic: number };

const add = (out: number[], w: Rgb, light: readonly number[], k = 1, at = 0) => {
	for (let c = 0; c < 3; c++) out[at + c]! += w[c]! * light[c]! * k;
};
const scale = (w: Rgb, by: (c: number) => number) => {
	for (let c = 0; c < 3; c++) w[c]! *= by(c);
};
const fromOf = (hit: OpticalHit): From => ({
	position: hit.position as Vec3,
	normal: hit.normal as Vec3,
	positionError: hit.positionError,
});
const none = (colours: number): LobeLight => ({
	light: new Array<number>(3 * colours).fill(0),
	weight: [0, 0, 0],
	part: 0,
	inverseReach: 0,
});

/** What a lobe's rays brought, as the bounce that neighbours share; `null` when it had none. */
export function bounceOf(
	vertex: BroadVertex,
	lobe: (typeof LOBES)[number],
	{ weight, part, inverseReach }: LobeLight,
): EyeBounce | null {
	if (!(part > 0)) return null;
	return {
		surface: `${vertex.hit.instancePath}|${vertex.hit.materialId}|${lobe}`,
		position: vertex.hit.position as Vec3,
		normal: vertex.frame[2],
		weight,
		eyeOrder: 0,
		breadth: lobe === 'diffuse' ? 1 : vertex.breadth,
		inverseReach: inverseReach / part,
	};
}

/** The caustic path that left its bounce here, with the light that was gathered for it. */
export function joinGathered(eye: EyePathSample, gathered: GatheredLight): EyePathSample {
	const { diffuse, specular } = gathered.caustic;
	const all = [eye, ...gathered.resumed];
	const sum = (own: Rgb, at: number) =>
		own.map((v, c) => v + diffuse.light[at + c]! + specular.light[at + c]!) as Rgb;
	const retainedQ = sum(eye.ownership.retainedQ, 0);
	const explicitU = sum(eye.ownership.explicitU, 3);
	const radiance = retainedQ.map((v, c) => v + explicitU[c]!) as Rgb;
	const count = (key: 'shadingLeak' | 'stackMismatch' | 'stackOverflow') =>
		all.reduce((n, path) => n + path.stats[key], 0);
	return {
		...eye,
		radiance,
		ownership: { ...eye.ownership, retainedQ, explicitU, total: radiance },
		omissions: all.flatMap((path) => path.omissions),
		labels: [...new Set(all.flatMap((path) => path.labels))],
		fallback: {
			...eye.fallback,
			terminal: all.some(
				(path) => path.fallback.terminal || path.termination.terminalApproximation,
			),
		},
		qualified: gathered.causticQualified && all.every((path) => path.qualified),
		stats: {
			...eye.stats,
			shadingLeak: count('shadingLeak'),
			stackMismatch: count('stackMismatch'),
			stackOverflow: count('stackOverflow'),
		},
	};
}

/** A guide at the surface, the part of its rays that it aims, and its part of all rays. */
type Aimer = {
	readonly guide: BroadGuide | null;
	readonly place: GuidePlace | null;
	readonly share: number;
	readonly part: number;
};
/** Where a guide knows no patch, the lobe draws every ray. */
const NOWHERE: GuidePlace = { pick: () => -1, chance: () => 0, bytes: 0 };

/** The mean over all rays from a surface that is seen in air, without fog. */
export function gatherBounce(
	setup: GatherSetup,
	vertex: BroadVertex,
	rays: GatherRays,
	/** Two streams for each ray: for its way and ordinary light, and for caustic light. */
	streamOf: (ray: number, kind: 'shared' | 'caustic') => Sampler,
	stratum: number,
	rotation: number,
): GatheredLight {
	const { ctx, caustic } = setup;
	const count = rays.shared + (caustic ? rays.caustic : 0);
	const aimer = (guide: BroadGuide | null, part: number): Aimer => {
		const place =
			vertex.share > 0 ? (guide?.at(vertex.hit.position as Vec3, vertex.side) ?? null) : null;
		return { guide, place, share: place ? vertex.share : 0, part };
	};
	const aimers = [aimer(ctx.guide ?? null, rays.shared / count)];
	if (caustic) aimers.push(aimer(caustic.guide, rays.caustic / count));
	const total: GatheredLight = {
		ordinary: { diffuse: none(1), specular: none(1) },
		caustic: { diffuse: none(2), specular: none(2) },
		ordinaryQualified: true,
		causticQualified: true,
		resumed: [],
	};
	for (let ray = 0; ray < count && total.ordinaryQualified; ray++) {
		const shared = ray < rays.shared;
		follow(
			setup,
			vertex,
			aimers,
			aimers[shared ? 0 : 1]!,
			{
				ordinary: shared ? 1 / rays.shared : 0,
				caustic: caustic ? 1 / count : 0,
				rng: streamOf(ray, 'shared'),
				causticRng: streamOf(ray, 'caustic'),
				stratum: stratum * rays.shared + ray,
				causticStratum: stratum * count + ray,
				rotation,
			},
			total,
		);
	}
	return total;
}

type Ray = {
	/** What it counts for in the mean of ordinary and of caustic light. */
	readonly ordinary: number;
	readonly caustic: number;
	readonly rng: Sampler;
	readonly causticRng: Sampler;
	readonly stratum: number;
	readonly causticStratum: number;
	readonly rotation: number;
};

function follow(
	{ ctx, caustic }: GatherSetup,
	vertex: BroadVertex,
	aimers: readonly Aimer[],
	{ guide, place, share }: Aimer,
	ray: Ray,
	sum: GatheredLight,
): void {
	const { lights } = ctx;
	const { rng } = ray;
	const [tx, bx, n] = vertex.frame;
	const start = vertex.hit.position as Vec3;
	const aimed = place ? aimBounce(guide!, place, start, share, rng) : null;
	const { lobe, wo: seen } = vertex;
	const sample = aimed?.direction
		? scatterSurface(lobe, seen, toLocal(aimed.direction, tx, bx, n), rng.next())
		: sampleSurface(lobe, seen, rng.next(), rng.next(), rng.next(), rng.next());
	// A sharp reflection is left to the path that came here.
	if (!sample || (sample.lobe === 'specular' && vertex.breadth < BOUNCE_MIN_BREADTH)) return;
	let direction = toWorld(sample.wi, tx, bx, n);
	if (dot(direction, vertex.side) <= 0) return;
	const isMatte = sample.lobe === 'diffuse';
	const breadth = isMatte ? 1 : vertex.breadth;
	/** Density that next-event at the surface weighed itself against. */
	const against = vertex.own * sample.pdf;
	const k0 = sample.wi[2] / sample.pdf;
	const total = { ordinary: sum.ordinary[sample.lobe], caustic: sum.caustic[sample.lobe] };
	/** Throughput for each kind of light, with the ray's part in its mean. */
	const w = {
		ordinary: sample.f.map((v) => v * k0 * ray.ordinary) as Rgb,
		caustic: sample.f.map((v) => v * k0 * ray.caustic) as Rgb,
	};
	for (const kind of ['ordinary', 'caustic'] as const) {
		add(total[kind].weight, w[kind], [1, 1, 1]);
		total[kind].part += ray[kind];
	}
	let aim: Aim | null = {
		place: place ?? NOWHERE,
		route: aimed?.route ?? -1,
		share,
		lobePdf: sample.proposal,
		travelled: 0,
		mirror: -1,
		odds: 1,
	};
	const mirrors = ctx.guide ?? null;

	/**
	 * What the throughputs change by once the ray has met `hit`, or has left every route: they were
	 * divided by the chances of the lobe alone. `null` when it was aimed at a patch it does not see.
	 */
	const settled = (hit: OpticalHit | null, travelled = 0) => {
		if (!aim) return { ordinary: 1, caustic: 1 };
		const target = hit && mirrors ? mirrors.targetOf(hit) : -1;
		const route = target < 0 ? -1 : mirrors!.routeOf(target, aim.mirror);
		if (aim.route >= 0 && route !== aim.route) return null;
		const lobePdf = aim.lobePdf * aim.odds;
		const way = aim.travelled + travelled + (hit?.distance ?? 0);
		const cos = hit ? Math.abs(dot(direction, hit.normal as Vec3)) : 0;
		const chances = aimers.map(
			({ guide, place, share }) =>
				(1 - share) * lobePdf +
				(place && route >= 0 ? share * guide!.density(place, route, way, cos) : 0),
		);
		return {
			ordinary: lobePdf / chances[0]!,
			caustic: lobePdf / chances.reduce((all, chance, i) => all + aimers[i]!.part * chance, 0),
		};
	};

	const resumeCaustic = (origin: Vec3, first: QueryResult, beta: Rgb): EyePathSample => {
		const { causticStratum, causticRng } = ray;
		const path = caustic!.resume(origin, direction, first, beta, causticStratum, causticRng);
		sum.resumed.push(path);
		return path;
	};

	let origin = start;
	let from = fromOf(vertex.hit);
	/** Whose light is still to be found along the ray. */
	let ordinary = ray.ordinary > 0;
	let g4 = caustic !== null;
	/** Lamps and sky behind a pane that turned or scattered the ray are G4's. */
	let causticPrefix = false;
	for (let segment = 0; segment < MAX_SEGMENTS && (ordinary || g4); segment++) {
		const met = nearest(ctx, origin, direction, from);
		if (met.status === 'uncertain') {
			uncertain(ctx, met.reason);
			if (ordinary) sum.ordinaryQualified = false;
			if (g4) sum.causticQualified = false;
			return;
		}
		const hit = met.status === 'hit' ? met.hit : null;
		if (segment === 0 && hit)
			for (const kind of ['ordinary', 'caustic'] as const)
				total[kind].inverseReach += ray[kind] / Math.max(1e-6, breadth * hit.distance);
		const rect =
			ordinary && lights.rectHit(origin, direction, hit ? hit.distance : Infinity, start);
		if (rect) {
			const k = causticPrefix ? null : settled(null);
			if (k)
				add(
					total.ordinary.light,
					w.ordinary,
					rect.value,
					k.ordinary * powerHeuristic(against, rect.pdf),
				);
			ordinary = false;
		}
		if (!hit) {
			const k = ordinary && !causticPrefix ? settled(null) : null;
			if (!k) return;
			const sky = lights.escape(direction, origin);
			const { light } = total.ordinary;
			add(light, w.ordinary, sky.value, k.ordinary * powerHeuristic(against, sky.pdf));
			add(light, w.ordinary, sky.distant, k.ordinary * powerHeuristic(against, sky.distantPdf));
			return;
		}
		const face = hit.mediumInterface;
		if (face.kind === 'thin-sheet') {
			const rough = (face.roughness ?? 0) > 0;
			if (rough && g4) {
				// A rough sheet scatters caustic light; ordinary light goes straight through.
				const behind = behindSheet(ctx.scene, hit, direction);
				const k = settled(behind && { ...behind.hit, distance: behind.distance }, hit.distance);
				if (k) {
					const { ownership } = resumeCaustic(
						origin,
						met,
						w.caustic.map((v) => v * k.caustic) as Rgb,
					);
					add(total.caustic.light, [1, 1, 1], ownership.retainedQ);
					add(total.caustic.light, [1, 1, 1], ownership.explicitU, 1, 3);
				}
				g4 = false;
				if (!ordinary) return;
			}
			const normal = hit.normal as Vec3;
			const across = dot(direction, normal);
			const cos = Math.min(1, Math.abs(across));
			const r = face.sheetColour ? sheetReflectance(cos) : 0;
			const t = face.sheetColour
				? sheetTransmissionLinear(cos, face.sheetColour)
				: face.transmission;
			const whole = r + luminance(t as Rgb);
			if (!(whole > 0)) return;
			const chance = r / whole;
			const turned =
				aim && mirrors
					? turnAim(mirrors, aim, hit.instancePath, hit.distance, chance, rng)
					: rng.next() < chance;
			if (turned) {
				if (!(chance > 0)) return;
				if (aim) {
					const mirror = mirrors?.mirrorOf(hit.instancePath) ?? -1;
					if (aim.mirror < 0 && mirror >= 0) aim.mirror = mirror;
					else {
						const k = settled(null);
						if (!k) return;
						scale(w.ordinary, () => k.ordinary);
						scale(w.caustic, () => k.caustic);
						aim = null;
					}
				}
				direction = [
					direction[0] - 2 * across * normal[0],
					direction[1] - 2 * across * normal[1],
					direction[2] - 2 * across * normal[2],
				];
			} else if (!(chance < 1)) return;
			const passed = (c: number) => (turned ? r / chance : t[c]! / (1 - chance));
			scale(w.ordinary, passed);
			scale(w.caustic, passed);
			if (isMatte && (turned || rough)) causticPrefix = true;
			origin = hit.position as Vec3;
			from = fromOf(hit);
			continue;
		}
		const k = settled(hit);
		if (!k) return;
		scale(w.ordinary, () => k.ordinary);
		scale(w.caustic, () => k.caustic);
		land(met as ResumedRay['first'], hit);
		return;
	}

	/** At a surface that is no pane: what is stored there, and full paths for the rest. */
	function land(first: ResumedRay['first'], hit: OpticalHit): void {
		const shading =
			hit.mediumInterface.kind === 'opaque' ? ctx.shading.get(hit.materialId) : undefined;
		const wo = neg(direction);
		const normal = hit.shading.normal as Vec3;
		const stored = shading && hit.receives && dot(wo, normal) > 0 ? shading : null;
		const matte = stored !== null && stored.rho.some((v) => v > 0);
		const woL = toLocal(wo, ...tangentFrame(normal), normal);
		const shown = stored ? diffuseClosureScale(stored, woL).scale : 0;
		/** Chance of the full path for light with this throughput, when `known` is stored. */
		const chanceOf = (known: boolean, throughput: number): number => {
			if (!stored || (matte && !known)) return 1;
			if (!hasSpecularLobe(stored)) return 0;
			if (!matte) return 1;
			const f0 = Math.max(...stored.f0, stored.clearcoat ? 0.04 : 0);
			const sheen = stored.sheen ? Math.max(...stored.sheen) : 0;
			const mirror = f0 + (1 - f0) * (1 - Math.min(1, woL[2])) ** 5 + sheen;
			return Math.min(1, Math.max(LEAST_CHANCE, REFLECTED_CHANCE * mirror * throughput));
		};
		if (ordinary) {
			const bounce = matte ? (ctx.closure?.radiance(hit) ?? null) : null;
			const had: Rgb = [0, 0, 0];
			if (bounce) add(had, w.ordinary, bounce, shown);
			if (stored && !causticPrefix) add(had, w.ordinary, stored.emission);
			const { light } = total.ordinary;
			add(light, [1, 1, 1], had);
			const chance = chanceOf(bounce !== null, luminance(w.ordinary) / ray.ordinary);
			if (chance === 1 || rng.next() < chance) {
				const { stratum, rotation } = ray;
				const resume = { first, beta: w.ordinary, matte: isMatte, causticPrefix };
				const path = tracePathSample(
					ctx,
					{ origin, direction, stack: [], stratum, rotation, resume },
					rng,
				);
				if (!path.qualified) sum.ordinaryQualified = false;
				for (let c = 0; c < 3; c++) light[c]! += (path.radiance[c]! - had[c]!) / chance;
			}
		}
		if (g4) {
			const family = matte ? diffuseResponseFamily(stored!) : null;
			const solved = family ? caustic!.closure.radiance(hit) : null;
			const at = family === 'lambert-uncoupled' ? 0 : 3;
			const { light } = total.caustic;
			const had = [0, 0, 0, 0, 0, 0];
			if (solved) add(had, w.caustic, solved, shown, at);
			for (let c = 0; c < 6; c++) light[c]! += had[c]!;
			const chance = chanceOf(solved !== null, luminance(w.caustic) / ray.caustic);
			if (chance === 1 || ray.causticRng.next() < chance) {
				const { ownership } = resumeCaustic(origin, first, w.caustic);
				const brought = [...ownership.retainedQ, ...ownership.explicitU];
				for (let c = 0; c < 6; c++) light[c]! += (brought[c]! - had[c]!) / chance;
			}
		}
	}
}
