/**
 * G3 · one scattering vertex of a path, per interface kind (see `path.ts` for
 * the ownership and media rules). Each handler updates the path state in
 * place and returns false when the path ends here.
 */
import {
	dielectricPdf,
	evaluateDielectric,
	isDispersive,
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
import type { Sampler } from './random';
import { sampleWavelength, upsample } from './spectrum';
import { evaluateSurface, lobes, sampleSurface, specularOwned } from './surface';

export const MAX_STACK = 8;

export type PathState = {
	out: Rgb;
	band: Band;
	beta: Rgb;
	/** Accumulated η² of transmissions (radiance mode), for roulette. */
	etaScale: number;
	origin: Vec3;
	direction: Vec3;
	from: From | null;
	stack: StackEntry[];
	/** The previous scattering vertex was a delta event (or the camera). */
	delta: boolean;
	/** BSDF solid-angle density of the current ray, for MIS at an emitter hit. */
	bsdfPdf: number;
	/** The current ray continues a non-delta lobe: a closure point may end it. */
	continuation: boolean;
	/** The occurrence of the previous scattering vertex (coincident-boundary rule). */
	lastPath: string | null;
	stratum: number;
	rotation: number;
};

function scale(beta: Rgb, f: readonly number[], k: number) {
	for (let c = 0; c < 3; c++) beta[c] = beta[c]! * f[c]! * k;
}

function continueFrom(p: PathState, hit: OpticalHit, direction: Vec3, delta: boolean, pdf: number) {
	p.direction = direction;
	p.origin = hit.position;
	p.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	p.delta = delta;
	p.bsdfPdf = pdf;
	p.continuation = !delta;
	p.lastPath = hit.instancePath;
}

/**
 * A boundary of the occurrence just scattered at, met again at (numerically)
 * zero distance: the ray is at an edge or vertex shared by two of its faces.
 * The second face is a genuine crossing when its side agrees with the stack
 * (a front entry while outside, a back exit while inside: the ray leaves or
 * enters through the neighbouring face at the same point). A double entry or
 * an exit without an entry is the same crossing seen twice, so the ray
 * continues unchanged.
 */
const COINCIDENT_RELATIVE = 1e-7;
function duplicateCrossing(p: PathState, hit: OpticalHit): boolean {
	if (hit.instancePath !== p.lastPath) return false;
	const inside = p.stack.some((e) => e.path === hit.instancePath);
	if ((hit.side === 'front') !== inside) return false;
	const scale = Math.max(
		1,
		Math.abs(hit.position[0]),
		Math.abs(hit.position[1]),
		Math.abs(hit.position[2]),
	);
	return hit.distance <= Math.max(COINCIDENT_RELATIVE * scale, 64 * hit.positionError);
}

/**
 * Next-event estimation at a non-delta vertex: one selected source, its
 * segment through V1 (sheets attenuate; a dielectric refuses, counted as G4's
 * caustic class), MIS by the power heuristic against the vertex's BSDF.
 */
function nextEvent(
	ctx: TraceContext,
	p: PathState,
	hit: OpticalHit,
	side: Vec3,
	bsdf: (wi: Vec3) => { f: readonly number[]; pdf: number; cos: number } | null,
	rng: Sampler,
) {
	const { lights } = ctx;
	if (!lights.lights.length) return;
	const ls = lights.sample(hit.position, rng.next(), rng.next(), rng.next());
	if (!ls || dot(ls.direction, side) <= 0) return;
	const response = bsdf(ls.direction);
	if (!response || !response.f.some((v) => v > 0)) return;
	const from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	const vis = ls.shadow
		? visibility(ctx, hit.position, from, ls.direction, ls.end, ls.cloud)
		: ([1, 1, 1] as Rgb);
	if (!vis) return;
	const w = ls.delta ? 1 : powerHeuristic(ls.pdf, response.pdf);
	const k = (response.cos * w) / (ls.delta ? lights.probability[ls.light]! : ls.pdf);
	const { band, beta } = p;
	const l = band.tint(ls.value);
	const v = band.tint(vis);
	band.add(p.out, [0, 1, 2].map((c) => beta[c]! * response.f[c]! * l[c]! * v[c]! * k) as Rgb);
}

/** A G2 pane: an incoherent R/T delta at the actual incidence. */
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
	// A constant (unqualified) sheet keeps V1's straight-through attenuation only.
	const r = face.sheetColour ? sheetReflectance(cos) : 0;
	if (!face.sheetColour) ctx.stats.labels.add('sheet-constant-fallback');
	const t = p.band.tint(
		face.sheetColour ? sheetTransmissionLinear(cos, face.sheetColour) : face.transmission,
	);
	const pr = r + luminance(t) > 0 ? r / (r + luminance(t)) : 1;
	let direction = p.direction;
	if (rng.next() < pr) {
		const k = 2 * dot(p.direction, ng);
		direction = [
			p.direction[0] - k * ng[0],
			p.direction[1] - k * ng[1],
			p.direction[2] - k * ng[2],
		];
		scale(p.beta, [r, r, r], 1 / pr);
	} else scale(p.beta, t, 1 / (1 - pr));
	ctx.stats.labels.add('pane-delta-roughness');
	continueFrom(p, hit, direction, true, 0);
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
	const [tx, bx] = tangentFrame(n);
	const wo = neg(p.direction);
	const woL = toLocal(wo, tx, bx, n);
	const sample = sampleDielectric(surface, woL, rng.next(), rng.next(), rng.next(), 'radiance');
	if (!sample) return false;
	const wi = toWorld(sample.wi, tx, bx, n);
	if (dot(wi, ng) * dot(wo, ng) < 0 !== (sample.event === 'transmission')) {
		stats.shadingLeak++;
		return false;
	}
	// Next-event only from air on the reflected side: any other segment
	// re-crosses a boundary and belongs to the refracted (G4) class.
	if (!sample.delta && entering && p.stack.length === 0)
		nextEvent(
			ctx,
			p,
			hit,
			ng,
			(d) => {
				const l = toLocal(d, tx, bx, n);
				const f = evaluateDielectric(surface, woL, l, 'radiance');
				return { f: [f, f, f], pdf: dielectricPdf(surface, woL, l), cos: Math.abs(l[2]) };
			},
			rng,
		);
	const weight = (sample.f * Math.abs(sample.wi[2])) / sample.pdf;
	scale(p.beta, [weight, weight, weight], 1);
	if (sample.event === 'transmission') {
		p.etaScale *= sample.etap * sample.etap;
		if (entering) {
			if (p.stack.length >= MAX_STACK) {
				stats.stackOverflow++;
				return false;
			}
			p.stack.push({ path: hit.instancePath, medium });
		} else p.stack = rest;
	}
	continueFrom(p, hit, wi, sample.delta, sample.pdf);
	return true;
}

/** An opaque surface: emission, the D1 closure, next-event, then one lobe sample. */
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
		if (!shading) uncertain(ctx, 'unshaded-material');
		return false;
	}
	if (shading.emission.some((e) => e > 0)) {
		const e = band.tint(shading.emission);
		band.add(p.out, [0, 1, 2].map((c) => p.beta[c]! * e[c]!) as Rgb);
	}
	// A continuation landing on a diffuse-dominant receiver closes on D1.
	if (p.continuation && !specularOwned(shading)) {
		if (ctx.closure) {
			const b = ctx.closure.radiance(hit);
			if (b) {
				stats.closures++;
				const l = band.tint(b);
				band.add(p.out, [0, 1, 2].map((c) => p.beta[c]! * l[c]!) as Rgb);
				return false;
			}
			stats.closureMisses++;
		} else stats.tracedIndirect++;
	}
	// V1's shading normal is on the arrival side (the geometric one is outward).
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
	const lobe = lobes(shading, woL);
	nextEvent(
		ctx,
		p,
		hit,
		side,
		(d) => {
			const l = toLocal(d, tx, bx, n);
			if (l[2] <= 0) return null;
			const { f, pdf } = evaluateSurface(lobe, woL, l);
			return { f: band.tint(f), pdf, cos: l[2] };
		},
		rng,
	);
	const sample = sampleSurface(lobe, woL, rng.next(), rng.next(), rng.next());
	if (!sample) return false;
	const wi = toWorld(sample.wi, tx, bx, n);
	if (dot(wi, side) <= 0) {
		stats.shadingLeak++;
		return false;
	}
	scale(p.beta, band.tint(sample.f), sample.wi[2] / sample.pdf);
	continueFrom(p, hit, wi, false, sample.pdf);
	return true;
}
