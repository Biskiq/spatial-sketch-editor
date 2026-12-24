/**
 * G3 · one scattering vertex of a path, per interface kind (see `path.ts` for
 * the ownership and media rules). Each handler updates the path state in
 * place and returns false when the path ends here.
 *
 * Scattering measure (`delta`) is tracked separately from competing-technique
 * availability (`neeEligible`, `neeOrigin`, `bsdfPdf`):
 *
 * - Straight-through thin-sheet transmission preserves the originating vertex's
 *   `neeEligible`, `neeOrigin`, `bsdfPdf` and `continuation`, because NEE's
 *   straight shadow segment (`visibility`) traverses the same sheet with
 *   `T_sheet`. Sheet reflection bends the ray and is therefore a delta event
 *   with `neeEligible = false`.
 * - Rough dielectric vertices run air-side NEE *before* sampling the BSDF
 *   continuation (eliminating conditioning bias), on the reflected air
 *   hemisphere when entering from air and on the transmitted air hemisphere
 *   when exiting into air. `neeEligible` is set true only when the sampled
 *   continuation actually leaves into air where NEE competed.
 * - Opaque vertices with a matching D1 closure add D1's `B/π` for the diffuse
 *   lobe alone and continue with the remaining specular/coat/sheen lobes (never
 *   dropping glossy dielectric highlights and never duplicating diffuse energy).
 */
import {
	dielectricPdf,
	evaluateDielectric,
	ggxAlpha,
	isDispersive,
	isMatchedIndex,
	isSmoothDielectric,
	sampleDielectric,
} from '@portfolio/project-model/materials';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import type { OpticalHit, SolidMedium } from '../optics/types';
import { sheetReflectance, sheetTransmissionLinear } from '../optical/sheet-optics';
import { powerHeuristic, tangentFrame } from '../emitters/sampling';
import {
	dot,
	luminance,
	neg,
	toLocal,
	toWorld,
	uncertain,
	visibility,
	type Band,
	type From,
	type StackEntry,
	type TraceContext,
} from './context';
import { BOUNCE_MIN_BREADTH, type EyeBounce } from './bounce-filter';
import { AIMED_SHARE, aimBounce, resolveAim, turnAim, type Aim } from './broad-guide';
import type { LightSample } from './lights';
import type { Sampler } from './random';
import { sampleWavelength, upsample } from './spectrum';
import {
	broadShare,
	diffuseClosureScale,
	evaluateSurfaceSplit,
	hasSpecularLobe,
	lobes,
	sampleSurface,
	scatterSurface,
	type SurfaceLobes,
} from './surface';

export const MAX_STACK = 8;

export type PathState = {
	out: Rgb;
	band: Band;
	beta: Rgb;
	/** What roulette leaves out of the throughput: η² of transmissions and the aims' weights. */
	etaScale: number;
	origin: Vec3;
	direction: Vec3;
	from: From | null;
	stack: StackEntry[];
	/** Whether the previous scattering event was a Dirac delta measure. */
	delta: boolean;
	/** Whether NEE at `neeOrigin` competes with this ray on emitter/sky hits. */
	neeEligible: boolean;
	/** World origin of the vertex whose NEE competes with this ray. */
	neeOrigin: Vec3;
	/** BSDF solid-angle density at `neeOrigin`, for MIS at an emitter hit. */
	bsdfPdf: number;
	/** The current ray continues from an earlier vertex: diffuse lobe may close on D1. */
	continuation: boolean;
	/** Eye-to-light history: true once a diffuse lobe has been sampled on this path. */
	seenDiffuse: boolean;
	/**
	 * G4 caustic path-class flag (`L S+ D ... E` in light-to-eye order): true
	 * when a designated specular/dielectric event follows a diffuse lobe. Both
	 * NEE and BSDF-sampled emitter/sky hits are excluded while true.
	 */
	causticPrefix: boolean;
	/** False if this path encountered any uncertain intersection or stack failure. */
	qualified: boolean;
	/** The occurrence of the previous scattering vertex (coincident-boundary rule). */
	lastPath: string | null;
	stratum: number;
	rotation: number;
	/** Whether the path has left a surface in a broad lobe. */
	bounced: boolean;
	/** The first time it did, unless it carries one wavelength there. */
	bounce: EyeBounce | null;
	/** Set while the density of the last bounce still waits for what the ray meets. */
	aim: Aim | null;
	/** What the path had gathered by then, without the sky that vertex saw. */
	outBeforeBounce: Rgb;
	/** Leave the broad bounces of the first surface to the caller (`bounce-gather.ts`). */
	leaveBroad: boolean;
	/** That surface, when its broad bounces were left. */
	left: BroadVertex | null;
};

/** A matte or dull surface that a ray from the eye meets, with all that its bounces need. */
export type BroadVertex = {
	readonly hit: OpticalHit;
	/** Geometric normal on the side that is seen, and the shading frame. */
	readonly side: Vec3;
	readonly frame: readonly [Vec3, Vec3, Vec3];
	readonly wo: Vec3;
	readonly lobe: SurfaceLobes;
	/** Width of its reflection. */
	readonly breadth: number;
	/** Part of the bounces that may be aimed, and the part that next-event competed with. */
	readonly share: number;
	readonly own: number;
};

type LightResponse = (
	wi: Vec3,
	deltaLight: boolean,
	lightPdf: number,
) => {
	f: readonly number[];
	/** The part of `f` that a matte lobe scatters. */
	diffuse?: Rgb;
	pdf: number;
	cos: number;
	weighted?: boolean;
} | null;

type NextRay = {
	delta: boolean;
	neeEligible: boolean;
	bsdfPdf: number;
	continuation: boolean;
};

function scale(beta: Rgb, f: readonly number[], k: number) {
	for (let c = 0; c < 3; c++) beta[c] = beta[c]! * f[c]! * k;
}

function continueFrom(p: PathState, hit: OpticalHit, direction: Vec3, next: NextRay) {
	p.direction = direction;
	p.origin = hit.position;
	p.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	p.delta = next.delta;
	p.neeEligible = next.neeEligible;
	p.neeOrigin = hit.position;
	p.bsdfPdf = next.neeEligible ? next.bsdfPdf : 0;
	p.continuation = next.continuation;
	p.lastPath = hit.instancePath;
}

/**
 * A boundary of the occurrence just scattered at, met again at (numerically)
 * zero distance: the ray is at an edge or vertex shared by two of its faces.
 * The second face is a genuine crossing when its side agrees with the stack
 * (a front entry while outside, a back exit while inside). A double entry or
 * an exit without an entry is the same crossing seen twice, so the ray
 * continues unchanged.
 */
const COINCIDENT_RELATIVE = 1e-7;
function duplicateCrossing(p: PathState, hit: OpticalHit): boolean {
	if (hit.instancePath !== p.lastPath) return false;
	const inside = p.stack.some((e) => e.path === hit.instancePath);
	if ((hit.side === 'front') !== inside) return false;
	const s = Math.max(
		1,
		Math.abs(hit.position[0]),
		Math.abs(hit.position[1]),
		Math.abs(hit.position[2]),
	);
	return hit.distance <= Math.max(COINCIDENT_RELATIVE * s, 64 * hit.positionError);
}

/**
 * Next-event estimation at a non-delta vertex: one far and one near source, each
 * segment through V1 (sheets attenuate; a dielectric refuses, counted as G4's
 * caustic class), MIS by the power heuristic against the vertex's BSDF.
 */
function nextEvent(
	ctx: TraceContext,
	p: PathState,
	hit: OpticalHit,
	side: Vec3,
	bsdf: LightResponse,
	rng: Sampler,
): Rgb {
	const { lights } = ctx;
	const draw = (): [number, number, number] => [rng.next(), rng.next(), rng.next()];
	let sky: Rgb = [0, 0, 0];
	if (lights.hasFar) {
		const far = lights.sampleFar(hit.position, ...draw());
		const added = addLight(ctx, p, hit, side, bsdf, far);
		if (far && added && lights.lights[far.light]!.kind === 'sky') sky = added;
	}
	if (lights.hasNear) addLight(ctx, p, hit, side, bsdf, lights.sampleNear(hit.position, ...draw()));
	return sky;
}

/** Adds one source's light to the path, and returns it. */
function addLight(
	ctx: TraceContext,
	p: PathState,
	hit: OpticalHit,
	side: Vec3,
	bsdf: LightResponse,
	ls: LightSample | null,
): Rgb | null {
	if (!ls || dot(ls.direction, side) <= 0) return null;
	const response = bsdf(ls.direction, ls.delta, ls.pdf);
	if (!response || !response.f.some((v) => v > 0)) return null;
	const from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	const seen = (afterDiffuse: boolean) =>
		visibility(
			ctx,
			hit.position,
			from,
			ls.direction,
			ls.end,
			ls.cloud,
			() => {
				p.qualified = false;
			},
			afterDiffuse,
		);
	let f = response.f;
	let vis: Rgb | 'caustic' | null = [1, 1, 1];
	if (ls.shadow) {
		const { diffuse } = response;
		vis = seen(diffuse !== undefined && diffuse.some((v) => v > 0));
		if (vis === 'caustic') {
			// G4 brings this light to the matte lobe; the mirror lobe still sees it here.
			f = response.f.map((v, c) => Math.max(0, v - diffuse![c]!));
			vis = f.some((v) => v > 0) ? seen(false) : null;
		}
	}
	if (!vis || vis === 'caustic') return null;
	const w = response.weighted ? 1 : ls.delta ? 1 : powerHeuristic(ls.pdf, response.pdf);
	const k = (response.cos * w) / (ls.delta ? ls.selection : ls.pdf);
	const { band, beta } = p;
	const l = band.tint(ls.value);
	const v = band.tint(vis);
	const added = [0, 1, 2].map((c) => beta[c]! * f[c]! * l[c]! * v[c]! * k) as Rgb;
	band.add(p.out, added);
	return added;
}

/** Divide by the full density of the last bounce, now that it is known what the ray meets. */
export function settleAim(ctx: TraceContext, p: PathState, hit: OpticalHit | null): boolean {
	const factor = resolveAim(ctx.guide!, p.aim!, p.direction, hit);
	p.aim = null;
	if (!(factor > 0)) return false;
	for (let c = 0; c < 3; c++) p.beta[c] = p.beta[c]! * factor;
	// Roulette goes by what the surfaces reflect. A well aimed ray carries little, and one that
	// survived on that little would come back at full weight and light a single pixel.
	p.etaScale /= factor;
	return true;
}

/**
 * A G2 pane: an incoherent R_sheet/T_sheet interface at the actual incidence.
 * Straight-through transmission preserves the preceding vertex's MIS provenance
 * (`neeEligible`, `neeOrigin`, `bsdfPdf`, `continuation`), because NEE's
 * shadow segment crosses the same sheet with `T_sheet`. Light a matte vertex would
 * receive through a rough sheet belongs to G4, as in D1 (`g4-owned-zero`).
 */
export function sheetVertex(
	ctx: TraceContext,
	p: PathState,
	hit: OpticalHit,
	rng: Sampler,
): boolean {
	const face = hit.mediumInterface as Extract<
		OpticalHit['mediumInterface'],
		{ kind: 'thin-sheet' }
	>;
	const ng = hit.normal as Vec3;
	const cos = Math.min(1, Math.abs(dot(p.direction, ng)));
	const r = face.sheetColour ? sheetReflectance(cos) : 0;
	if (!face.sheetColour) ctx.stats.labels.add('sheet-constant-fallback');
	const t = p.band.tint(
		face.sheetColour ? sheetTransmissionLinear(cos, face.sheetColour) : face.transmission,
	);
	const total = r + luminance(t);
	const pr = total > 0 ? r / total : 1;
	ctx.stats.labels.add('pane-delta-roughness');
	const turned = p.aim
		? turnAim(ctx.guide!, p.aim, hit.instancePath, hit.distance, pr, rng)
		: rng.next() < pr;
	if (turned) {
		if (!(pr > 0)) return false;
		const k = 2 * dot(p.direction, ng);
		const direction: Vec3 = [
			p.direction[0] - k * ng[0],
			p.direction[1] - k * ng[1],
			p.direction[2] - k * ng[2],
		];
		if (p.aim) {
			// Only the first pane that turns a ray, and only a flat one, shows images to aim at.
			const mirror = ctx.guide!.mirrorOf(hit.instancePath);
			if (p.aim.mirror < 0 && mirror >= 0) p.aim.mirror = mirror;
			else if (!settleAim(ctx, p, null)) return false;
		}
		scale(p.beta, [r, r, r], 1 / pr);
		p.causticPrefix = p.seenDiffuse;
		continueFrom(p, hit, direction, {
			delta: true,
			neeEligible: false,
			bsdfPdf: 0,
			continuation: true,
		});
		return true;
	}
	if (!(1 - pr > 0)) return false;
	scale(p.beta, t, 1 / (1 - pr));
	// A rough sheet scatters, so what a matte surface receives through it is G4's.
	if ((face.roughness ?? 0) > 0 && p.seenDiffuse) p.causticPrefix = true;
	// Straight-through transmission: keep direction, delta, neeEligible, neeOrigin, bsdfPdf, continuation.
	p.origin = hit.position;
	p.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	p.lastPath = hit.instancePath;
	return true;
}

/** An admitted solid's boundary: Snell/Fresnel or rough GGX, with the medium stack. */
export function dielectricVertex(
	ctx: TraceContext,
	p: PathState,
	hit: OpticalHit,
	medium: SolidMedium,
	rng: Sampler,
): boolean {
	const { stats } = ctx;
	const { band } = p;
	if (duplicateCrossing(p, hit)) {
		stats.coincident++;
		p.origin = hit.position;
		p.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
		return true;
	}
	const entering = hit.side === 'front';
	const at = entering ? -1 : p.stack.findLastIndex((e) => e.path === hit.instancePath);
	if (!entering && at < 0) {
		stats.stackMismatch++;
		p.qualified = false;
		return false;
	}
	const rest = entering ? p.stack : p.stack.filter((_, i) => i !== at);
	const outside = entering
		? (p.stack[p.stack.length - 1]?.medium ?? null)
		: (rest[rest.length - 1]?.medium ?? null);
	// The first dispersive index step fixes this path's wavelength.
	if (
		band.lambda === null &&
		(isDispersive(medium.refraction) || (outside !== null && isDispersive(outside.refraction)))
	) {
		band.lambda = sampleWavelength(p.rotation, p.stratum);
		const s = upsample(p.beta, band.lambda);
		p.beta = [s, s, s];
		stats.spectral++;
	}
	// dielectric.ts: η = n(−z)/n(+z); V1's shading normal is on the arrival side (+z).
	const inner = band.ior(medium);
	const outer = band.ior(outside);
	const surface = { eta: entering ? inner / outer : outer / inner, roughness: medium.roughness };
	const n = hit.shading.normal as Vec3;
	const ng = hit.normal as Vec3;
	const wo = neg(p.direction);
	if (dot(wo, n) <= 0) {
		stats.shadingLeak++;
		return false;
	}
	const [tx, bx] = tangentFrame(n);
	const woL = toLocal(wo, tx, bx, n);
	const rough = !isSmoothDielectric(surface) && !isMatchedIndex(surface);

	// A dielectric event following a diffuse lobe enters G4's caustic class
	// (L S+ D ... E): exclude both NEE here and subsequent BSDF emitter hits.
	const caustic = p.seenDiffuse;
	// Air-side next-event runs BEFORE BSDF sampling (zero conditioning bias):
	// - entering from air: reflection hemisphere (l[2] > 0, dot(d, ng) > 0);
	// - exiting into air: transmission hemisphere (l[2] < 0, dot(d, ng) > 0).
	const airReflectionNee = !caustic && rough && entering && p.stack.length === 0;
	const airExitNee = !caustic && rough && !entering && rest.length === 0;
	if (caustic && rough && ((entering && p.stack.length === 0) || (!entering && rest.length === 0)))
		stats.causticOmitted++;
	if (airReflectionNee || airExitNee) {
		const wantPositiveZ = airReflectionNee;
		nextEvent(
			ctx,
			p,
			hit,
			ng,
			(d) => {
				const l = toLocal(d, tx, bx, n);
				if (wantPositiveZ ? l[2] <= 0 : l[2] >= 0) return null;
				const f = evaluateDielectric(surface, woL, l, 'radiance');
				if (!(f > 0)) return null;
				return { f: [f, f, f], pdf: dielectricPdf(surface, woL, l), cos: Math.abs(l[2]) };
			},
			rng,
		);
	}

	const sample = sampleDielectric(surface, woL, rng.next(), rng.next(), rng.next(), 'radiance');
	if (!sample) return false;
	const wi = toWorld(sample.wi, tx, bx, n);
	if (dot(wi, ng) * dot(wo, ng) < 0 !== (sample.event === 'transmission')) {
		stats.shadingLeak++;
		return false;
	}
	const weight = (sample.f * Math.abs(sample.wi[2])) / sample.pdf;
	scale(p.beta, [weight, weight, weight], 1);
	if (sample.event === 'transmission') {
		p.etaScale *= sample.etap * sample.etap;
		if (entering) {
			if (p.stack.length >= MAX_STACK) {
				stats.stackOverflow++;
				p.qualified = false;
				return false;
			}
			p.stack.push({ path: hit.instancePath, medium });
		} else p.stack = rest;
	}
	const neeEligible = sample.event === 'reflection' ? airReflectionNee : airExitNee;
	p.causticPrefix = caustic;
	continueFrom(p, hit, wi, {
		delta: sample.delta,
		neeEligible,
		bsdfPdf: sample.pdf,
		continuation: true,
	});
	return true;
}

/** An opaque surface: emission, D1 diffuse closure, next-event, then one lobe sample. */
export function opaqueVertex(
	ctx: TraceContext,
	p: PathState,
	hit: OpticalHit,
	rng: Sampler,
): boolean {
	const { stats } = ctx;
	const { band } = p;
	const shading = ctx.shading.get(hit.materialId);
	if (!shading || !hit.receives) {
		if (!shading) {
			uncertain(ctx, 'unshaded-material');
			p.qualified = false;
		}
		return false;
	}
	for (const label of shading.labels) stats.labels.add(label);
	if (shading.emission.some((e) => e > 0)) {
		if (p.causticPrefix) stats.causticOmitted++;
		else {
			const e = band.tint(shading.emission);
			band.add(p.out, [0, 1, 2].map((c) => p.beta[c]! * e[c]!) as Rgb);
		}
	}
	const n = hit.shading.normal as Vec3;
	const ng = hit.normal as Vec3;
	const wo = neg(p.direction);
	if (dot(wo, n) <= 0) {
		stats.shadingLeak++;
		return false;
	}
	const side: Vec3 = dot(wo, ng) > 0 ? ng : neg(ng);
	const [tx, bx] = tangentFrame(n);
	const woL = toLocal(wo, tx, bx, n);
	// Close the diffuse lobe on D1's retained B/π scaled by G3's directional exit
	// transmission κ(wo); preserve any remaining specular/coat/sheen lobe without
	// duplicating diffuse energy.
	let diffuseClosed = false;
	const hasDiffuse = shading.rho[0] > 0 || shading.rho[1] > 0 || shading.rho[2] > 0;
	if (p.continuation && hasDiffuse) {
		if (ctx.closure) {
			const b = ctx.closure.radiance(hit);
			if (b) {
				stats.closures++;
				const { scale: k, approximate } = diffuseClosureScale(shading, woL);
				if (approximate) stats.labels.add('closure-directional-coupling');
				const l = band.tint(b);
				band.add(p.out, [0, 1, 2].map((c) => p.beta[c]! * l[c]! * k) as Rgb);
				diffuseClosed = true;
				if (!hasSpecularLobe(shading)) return false;
			} else {
				stats.closureMisses++;
			}
		} else stats.tracedIndirect++;
	}
	const lobe = lobes(shading, woL, diffuseClosed);
	const broad = ctx.guide ? AIMED_SHARE * broadShare(lobe) : 0;
	const place = broad > 0 ? ctx.guide!.at(hit.position as Vec3, side) : null;
	const share = place ? broad : 0;
	// Only the lobe's own rays find lamps and sky, so next-event competes with that many.
	const own = 1 - share;
	const inAir = p.stack.length === 0;
	const dullness = ggxAlpha(shading.roughness, 0).y;
	const leaves = hasDiffuse || dullness >= BOUNCE_MIN_BREADTH;
	if (p.leaveBroad && leaves && inAir && !diffuseClosed && band.lambda === null) {
		const share = AIMED_SHARE * broadShare(lobe);
		p.left = { hit, side, frame: [tx, bx, n], wo: woL, lobe, breadth: dullness, share, own };
	}
	const sky = nextEvent(
		ctx,
		p,
		hit,
		side,
		(d, deltaLight, lightPdf) => {
			const l = toLocal(d, tx, bx, n);
			if (l[2] <= 0) return null;
			const { diffuse, specular, pdf } = evaluateSurfaceSplit(lobe, woL, l);
			if (!(pdf > 0)) return null;
			const lumD = luminance(diffuse);
			const lumS = luminance(specular);
			const lumTot = lumD + lumS;
			if (!(lumTot > 0)) return null;
			const pD = lumD / lumTot;
			const pS = lumS / lumTot;
			if (p.seenDiffuse && lumS > 0) stats.causticOmitted++;
			const wD = lumD > 0 ? (deltaLight ? 1 : powerHeuristic(lightPdf, own * pD * pdf)) : 0;
			const wS =
				!p.seenDiffuse && lumS > 0
					? deltaLight
						? 1
						: powerHeuristic(lightPdf, own * pS * pdf)
					: 0;
			const fWeighted: Rgb = [
				diffuse[0] * wD + specular[0] * wS,
				diffuse[1] * wD + specular[1] * wS,
				diffuse[2] * wD + specular[2] * wS,
			];
			const matte = band.tint([diffuse[0] * wD, diffuse[1] * wD, diffuse[2] * wD]);
			return { f: band.tint(fWeighted), diffuse: matte, pdf: 0, cos: l[2], weighted: true };
		},
		rng,
	);
	const aimed = place ? aimBounce(ctx.guide!, place, hit.position as Vec3, share, rng) : null;
	const sample = aimed?.direction
		? scatterSurface(lobe, woL, toLocal(aimed.direction, tx, bx, n), rng.next())
		: sampleSurface(lobe, woL, rng.next(), rng.next(), rng.next(), rng.next());
	if (!sample) return false;
	const wi = toWorld(sample.wi, tx, bx, n);
	if (dot(wi, side) <= 0) {
		if (!aimed?.direction) stats.shadingLeak++;
		return false;
	}
	scale(p.beta, band.tint(sample.f), sample.wi[2] / sample.pdf);
	if (aimed && place) {
		const { route } = aimed;
		const { proposal: lobePdf } = sample;
		p.aim = { place, route, share, lobePdf, travelled: 0, mirror: -1, odds: 1 };
	}
	const breadth = sample.lobe === 'diffuse' ? 1 : dullness;
	if (!p.bounced && breadth >= BOUNCE_MIN_BREADTH) {
		p.bounced = true;
		if (band.lambda === null) {
			p.bounce = {
				surface: `${hit.instancePath}|${hit.materialId}|${sample.lobe}`,
				position: hit.position as Vec3,
				normal: n,
				weight: [...p.beta],
				eyeOrder: 0,
				breadth,
				inverseReach: 0,
			};
			// The sky is as broad as a bounce, and rays through the bounce bring the rest of it.
			p.outBeforeBounce = p.out.map((v, c) => v - sky[c]!) as Rgb;
		}
	}
	if (p.leaveBroad && p.left && breadth >= BOUNCE_MIN_BREADTH) return false;
	const specularCaustic = sample.lobe === 'specular' && p.seenDiffuse;
	if (sample.lobe === 'diffuse') {
		p.seenDiffuse = true;
		p.causticPrefix = false;
	} else {
		p.causticPrefix = p.seenDiffuse;
	}
	continueFrom(p, hit, wi, {
		delta: false,
		neeEligible: inAir && !specularCaustic,
		bsdfPdf: own * sample.pdf,
		continuation: true,
	});
	return true;
}
