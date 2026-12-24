/**
 * G3 · the unidirectional path integrator over V1.
 *
 * One camera (or receiver) sample is traced through the actual evaluated
 * scene: V1 nearest queries for every segment, the exact resolved interface at
 * each hit, and next-event estimation over one selected source combined with
 * BSDF sampling by the power heuristic.
 *
 * ## Interfaces
 *
 * - **Dielectric** (an admitted `optical-solid/v1` boundary): the oriented
 *   frame is V1's arrival-side shading normal; `η = n_solid/n_outside`
 *   where "outside" is the medium the stack says surrounds the boundary. A
 *   front hit enters the occurrence, a back hit leaves it, and the stack is
 *   keyed by occurrence path, so nested solids of one recipe stay distinct.
 *   Smooth faces are Snell/Fresnel deltas with total internal reflection;
 *   rough faces sample visible normals with the generalized half vector
 *   (`materials/dielectric.ts`). A sampled direction that does not cross (or
 *   stay on) the geometric face as the event requires is a shading-normal
 *   leak, counted and terminated.
 * - **Thin sheet** (a G2 pane): an incoherent R_sheet/T_sheet delta with the
 *   pane's colour filter on the transmitted branch, at the actual incidence.
 * - **Opaque**: D1's Lambert share plus the r187 specular lobe
 *   (`surface.ts`); decorative emission is added on arrival.
 *
 * ## Ownership of energy
 *
 * - Direct light and sky at every non-delta vertex: next-event with MIS.
 * - An emitter, the Sun disc or the sky reached by a BSDF ray: weighted by
 *   the power heuristic against next-event, or weight 1 after a delta event.
 * - A next-event segment that would cross a dielectric is G4's caustic class
 *   (`refracted-path-required`): it contributes nothing here and is counted.
 * - A continuation from a non-delta vertex that lands on a diffuse-dominant
 *   opaque receiver closes on D1's retained `B/π` there (when the closure
 *   matches this epoch and source key) and stops: G3 never re-traces what D1
 *   holds and never adds it twice. Without a closure the path keeps tracing
 *   and the result is labelled `traced-indirect`.
 *
 * ## Media and spectrum
 *
 * Beer attenuation `exp(−σ_a d)` over the metric length of every segment in a
 * solid; E2 fog by `march` on segments in air. A path is RGB until its first
 * dispersive refraction, then carries one stratified wavelength (`spectrum.ts`)
 * and projects its contributions back to linear Rec.709.
 *
 * Russian roulette starts after three interactions with survival from the
 * throughput times the accumulated η² (radiance mode); a hard depth cap and a
 * per-path triangle budget report truncation.
 */
import { beerTransmittance } from '@portfolio/project-model/materials';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import type { OpticalHit, QueryResult, SolidMedium } from '../optics/types';
import { powerHeuristic } from '../emitters/sampling';
import type { EyeBounce } from './bounce-filter';
import {
	Band,
	airSegment,
	nearest,
	uncertain,
	type From,
	type StackEntry,
	type TraceContext,
} from './context';
import { lobeShare } from './broad-guide';
import type { Sampler } from './random';
import {
	dielectricVertex,
	opaqueVertex,
	settleAim,
	sheetVertex,
	type BroadVertex,
	type PathState,
} from './vertex';

export { newStats, type StackEntry, type TraceContext, type TraceStats } from './context';
export const MAX_DEPTH = 48;
export const ROULETTE_DEPTH = 3;
export { MAX_STACK } from './vertex';
/** Per-sample V1 triangle tests before the path is truncated. */
export const PATH_TRIANGLE_BUDGET = 4_000_000;

/**
 * The medium stack at `origin`: every admitted solid that contains it, from
 * the side of its first boundary along a fixed probe ray, outermost first
 * (largest volume).
 */
export function mediumStackAt(ctx: TraceContext, origin: Vec3): StackEntry[] | 'uncertain' {
	const direction: Vec3 = [0.5372975341251752, 0.8285061752185466, 0.15776209128856436];
	const first = new Map<string, { inside: boolean; medium: SolidMedium; volume: number }>();
	let from: From | null = null;
	let o = origin;
	for (let i = 0; i < 256; i++) {
		const r = nearest(ctx, o, direction, from);
		if (r.status === 'clear') break;
		if (r.status !== 'hit') return 'uncertain';
		const hit = r.hit;
		const face = hit.mediumInterface;
		if (face.kind === 'dielectric' && !first.has(hit.instancePath)) {
			const solid = ctx.scene.occurrences.get(hit.instancePath)?.solid;
			first.set(hit.instancePath, {
				inside: hit.side === 'back',
				medium: face.medium,
				volume: solid?.status === 'qualified' ? solid.volume : 0,
			});
		}
		o = hit.position;
		from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	}
	return [...first]
		.filter(([, v]) => v.inside)
		.sort((a, b) => b[1].volume - a[1].volume)
		.map(([path, v]) => ({ path, medium: v.medium }));
}

export type PathInput = {
	origin: Vec3;
	direction: Vec3;
	stack: readonly StackEntry[];
	/** This sample's index in its pixel's wavelength sequence (dispersive paths only). */
	stratum: number;
	/** The pixel's fixed rotation of that sequence, uniform in [0, 1). */
	rotation: number;
	/** Leave the broad bounces of the first surface to the caller, who gathers it. */
	leaveBroad?: boolean;
	/** Go on with a ray that left a broad surface and has met `first`. */
	resume?: ResumedRay;
};

/** A ray on its way after a broad bounce, at a surface that its owner cannot answer for. */
export type ResumedRay = {
	readonly first: Extract<QueryResult, { status: 'hit' }>;
	/** Its throughput by then. */
	readonly beta: Rgb;
	/** Whether it left in the matte lobe, and whether a pane has since made its light G4's. */
	readonly matte: boolean;
	readonly causticPrefix: boolean;
};

export type PathSample = {
	radiance: Rgb;
	/** False when any uncertain intersection, stack failure or non-finite throughput occurred. */
	qualified: boolean;
	/** What the camera ray met, for another estimator that starts with the same ray. */
	first: QueryResult | null;
	/** The first broad bounce, and the light that reaches the eye through it. */
	bounce: EyeBounce | null;
	bouncedLight: Rgb;
	/** The surface whose broad bounces were left to the caller. */
	left: BroadVertex | null;
};

/** Trace one path, distinguishing qualified radiance from unresolved terminations. */
export function tracePathSample(ctx: TraceContext, input: PathInput, rng: Sampler): PathSample {
	const { stats, lights } = ctx;
	const { resume } = input;
	if (!resume) stats.paths++;
	const p: PathState = {
		out: [0, 0, 0],
		band: new Band(),
		beta: resume ? [...resume.beta] : [1, 1, 1],
		etaScale: 1,
		origin: input.origin,
		direction: input.direction,
		from: null,
		stack: [...input.stack],
		delta: true,
		neeEligible: false,
		neeOrigin: input.origin,
		bsdfPdf: 0,
		continuation: resume !== undefined,
		seenDiffuse: resume?.matte ?? false,
		causticPrefix: resume?.causticPrefix ?? false,
		qualified: true,
		lastPath: null,
		stratum: input.stratum,
		rotation: input.rotation,
		bounced: resume !== undefined,
		bounce: null,
		outBeforeBounce: [0, 0, 0],
		aim: null,
		leaveBroad: input.leaveBroad === true,
		left: null,
	};
	const triangles0 = stats.triangles;
	let first: QueryResult | null = null;
	for (let depth = 0; ; depth++) {
		if (depth >= MAX_DEPTH) {
			stats.truncatedDepth++;
			break;
		}
		if (stats.triangles - triangles0 > PATH_TRIANGLE_BUDGET) {
			stats.truncatedWork++;
			break;
		}
		const resumed = depth === 0 && resume !== undefined;
		const result = resumed ? resume.first : nearest(ctx, p.origin, p.direction, p.from);
		first ??= result;
		if (result.status === 'uncertain') {
			uncertain(ctx, result.reason);
			p.qualified = false;
			break;
		}
		const hit: OpticalHit | null = result.status === 'hit' ? result.hit : null;
		const far = hit ? hit.distance : Infinity;
		const top = p.stack[p.stack.length - 1] ?? null;
		const { band, beta, out } = p;
		// Still unset only on the first way after the bounce.
		if (p.bounce && hit) p.bounce.inverseReach ||= 1 / Math.max(1e-6, p.bounce.breadth * far);
		// A G1 Area in air, nearer than the surface (V1 excludes its panel).
		const rect = top || resumed ? null : lights.rectHit(p.origin, p.direction, far, p.neeOrigin);
		// A ray that passes a sheet may still meet the patch it was aimed at behind it.
		const passing = p.aim !== null && !rect && hit?.mediumInterface.kind === 'thin-sheet';
		if (p.aim && !passing && !settleAim(ctx, p, rect ? null : hit)) break;
		if (rect) {
			if (p.causticPrefix) {
				stats.causticOmitted++;
				break;
			}
			const t = airSegment(ctx, band, beta, p.origin, p.direction, rect.distance, out);
			const w = p.neeEligible ? powerHeuristic(p.bsdfPdf, rect.pdf) : 1;
			const l = band.tint(rect.value);
			band.add(out, [0, 1, 2].map((c) => beta[c]! * t[c]! * l[c]! * w) as Rgb);
			break;
		}
		if (top) {
			// Inside a closed boundary nothing escapes: the stack is inconsistent.
			if (!hit) {
				stats.stackMismatch++;
				p.qualified = false;
				break;
			}
			const sigma = band.sigma(top.medium);
			for (let c = 0; c < 3; c++) beta[c] = beta[c]! * beerTransmittance(sigma[c]!, far);
		} else {
			// Fog on the way to a sheet is a light of its own, which only the lobe's rays gather.
			const lit = passing ? lobeShare(p.aim!) : 1;
			const seen = lit === 1 ? beta : (beta.map((v) => v * lit) as Rgb);
			const t = airSegment(ctx, band, seen, p.origin, p.direction, far, out);
			for (let c = 0; c < 3; c++) beta[c] = beta[c]! * t[c]!;
		}
		if (!hit) {
			if (p.causticPrefix) {
				stats.causticOmitted++;
				break;
			}
			const sky = lights.escape(p.direction, p.origin);
			const ws = p.neeEligible ? powerHeuristic(p.bsdfPdf, sky.pdf) : 1;
			const wd = p.neeEligible ? powerHeuristic(p.bsdfPdf, sky.distantPdf) : 1;
			const l = band.tint(sky.value);
			const d = band.tint(sky.distant);
			band.add(out, [0, 1, 2].map((c) => beta[c]! * (l[c]! * ws + d[c]! * wd)) as Rgb);
			break;
		}
		stats.vertices++;
		const face = hit.mediumInterface;
		const next =
			face.kind === 'thin-sheet'
				? sheetVertex(ctx, p, hit, rng)
				: face.kind === 'dielectric'
					? dielectricVertex(ctx, p, hit, face.medium, rng)
					: opaqueVertex(ctx, p, hit, rng);
		p.leaveBroad = false;
		if (!next) break;
		if (!(p.beta[0] > 0 || p.beta[1] > 0 || p.beta[2] > 0)) break;
		if (!p.beta.every(Number.isFinite)) {
			uncertain(ctx, 'non-finite-throughput');
			p.qualified = false;
			break;
		}
		if (depth + 1 >= ROULETTE_DEPTH) {
			const q = Math.min(0.95, Math.max(...p.beta) * p.etaScale);
			if (rng.next() >= q) {
				stats.roulette++;
				break;
			}
			for (let c = 0; c < 3; c++) p.beta[c] = p.beta[c]! / q;
		}
	}
	return {
		radiance: p.out,
		qualified: p.qualified && p.out.every(Number.isFinite),
		first,
		bounce: p.bounce,
		bouncedLight: p.out.map((v, c) => v - p.outBeforeBounce[c]!) as Rgb,
		left: p.left,
	};
}

/** Trace one path; returns its linear RGB radiance estimate. */
export function tracePath(ctx: TraceContext, input: PathInput, rng: Sampler): Rgb {
	return tracePathSample(ctx, input, rng).radiance;
}
