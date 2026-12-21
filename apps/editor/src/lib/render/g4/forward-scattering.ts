/**
 * G4 Stage 2a · Importance-mode physical scattering, shading-normal adjoint,
 * medium transitions and thin-sheet handlers (A4, A9, A10).
 *
 * Reuses `sampleDielectric(..., 'importance')`, `beerTransmittance`,
 * `refractiveIndex`, `sheetReflectance`, `sheetTransmissionLinear`,
 * `lobes`, `evaluateSurfaceSplit`, `hasSpecularLobe` and Stage 1's
 * `mixedSpecularContinuationFactor`.
 */
import {
	REFERENCE_WAVELENGTH_UM,
	ggxAlpha,
	ggxVndfReflectionPdf,
	refractiveIndex,
	sampleGgxVndf,
	sampleDielectric,
} from '@portfolio/project-model/materials';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { tangentFrame } from '../emitters/sampling';
import { SHEET_IOR, sheetReflectance, sheetTransmissionLinear } from '../optical/sheet-optics';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit, SolidMedium, SurfaceShading } from '../optics/types';
import { dot, luminance, neg, toLocal, toWorld, type From } from '../transport/context';
import { upsample } from '../transport/spectrum';
import { evaluateSurfaceSplit, hasSpecularLobe, lobes, sampleSurface } from '../transport/surface';
import { MAX_STACK } from '../transport/vertex';
import { freezeContract } from './contract';
import { mixedSpecularContinuationFactor } from './path';

type Dir = readonly [number, number, number];

export type ForwardMediumEntry = { readonly occurrencePath: string; readonly medium: SolidMedium };

export type MediumInitResult =
	| {
			readonly ok: true;
			readonly stack: readonly ForwardMediumEntry[];
			readonly queries: number;
			readonly triangles: number;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly queries: number;
			readonly triangles: number;
	  };

export type DielectricScatterResult =
	| {
			readonly outcome: 'scatter';
			readonly outgoingDirection: Vec3;
			readonly weight: number;
			/** BSDF-frame importance weight before the shading/geometric adjoint cosine ratio. */
			readonly bsdfWeight: number;
			readonly delta: boolean;
			readonly event: 'reflection' | 'transmission';
			readonly etap: number;
			readonly nextStack: readonly ForwardMediumEntry[];
	  }
	| { readonly outcome: 'absorbed'; readonly reason: 'shading-leak' | 'zero-sample' }
	| { readonly outcome: 'unresolved'; readonly reason: 'stack-mismatch' | 'stack-overflow' };

export type SheetScatterResult =
	| {
			readonly outcome: 'reflect';
			readonly outgoingDirection: Vec3;
			readonly weight: Rgb;
			readonly probability: number;
			readonly fallbackConstant: boolean;
	  }
	| {
			readonly outcome: 'transmit';
			readonly outgoingDirection: Vec3;
			readonly weight: Rgb;
			readonly probability: number;
			readonly breaksExchange: boolean;
			readonly fallbackConstant: boolean;
	  }
	| { readonly outcome: 'absorbed'; readonly reason: 'zero-sheet-transfer' | 'sheet-bounce-limit' };

export type OpaqueProposalMode = 'label-after-direction' | 'full-mixture' | 's-only-proposal';

export type OpaqueSpecularResult =
	| {
			readonly outcome: 'continue-specular';
			readonly outgoingDirection: Vec3;
			readonly weight: Rgb;
			readonly proposalMode: OpaqueProposalMode;
	  }
	| {
			readonly outcome: 'stop-diffuse-or-absorbed';
			readonly reason: 'no-specular-lobe' | 'diffuse-selected' | 'shading-leak' | 'zero-sample';
	  };

const COINCIDENT_RELATIVE = 1e-7;
const PROBE_DIR: Vec3 = [0.5372975341251752, 0.8285061752185466, 0.15776209128856436];

/** Tint an RGB vector into the active wavelength (or keep RGB in RGB-control mode). */
export function tintSpectralRgb(
	rgb: readonly [number, number, number],
	lambdaNm: number | null,
): Rgb {
	if (lambdaNm === null) return [rgb[0], rgb[1], rgb[2]];
	const s = upsample(rgb, lambdaNm);
	return [s, s, s];
}

/** Refractive index of `medium` (or air = 1) at `lambdaNm` (or reference wavelength in RGB mode). */
export function mediumIorAt(medium: SolidMedium | null, lambdaNm: number | null): number {
	if (!medium) return 1;
	return refractiveIndex(
		medium.refraction,
		lambdaNm === null ? REFERENCE_WAVELENGTH_UM : lambdaNm / 1000,
	);
}

/** Beer absorption coefficients σ_a (m⁻¹) for `medium` at `lambdaNm` (or RGB). */
export function mediumSigmaAt(medium: SolidMedium, lambdaNm: number | null): Rgb {
	const t = tintSpectralRgb(medium.transmittance, lambdaNm);
	return [
		t[0] <= 0 ? Number.POSITIVE_INFINITY : t[0] >= 1 ? 0 : -Math.log(t[0]) / medium.distance,
		t[1] <= 0 ? Number.POSITIVE_INFINITY : t[1] >= 1 ? 0 : -Math.log(t[1]) / medium.distance,
		t[2] <= 0 ? Number.POSITIVE_INFINITY : t[2] >= 1 ? 0 : -Math.log(t[2]) / medium.distance,
	];
}

/**
 * Initialize the enclosing medium stack at `origin` using V1 nearest queries,
 * ordered outermost-first by enclosed solid volume. Refuses if the traversal
 * or triangle budget is exhausted before reaching `clear`.
 */
export function initForwardMediumStack(
	scene: OpticalScene,
	origin: Vec3,
	options: { readonly maxProbeSteps?: number; readonly maxTriangleTests?: number } = {},
): MediumInitResult {
	const maxSteps = options.maxProbeSteps ?? 256;
	const maxTriangles = options.maxTriangleTests ?? Number.POSITIVE_INFINITY;
	const first = new Map<string, { inside: boolean; medium: SolidMedium; volume: number }>();
	let from: From | null = null;
	let o = origin;
	let queries = 0;
	let triangles = 0;
	let cleared = false;
	for (let i = 0; i < maxSteps; i += 1) {
		if (Number.isFinite(maxTriangles) && triangles >= maxTriangles) {
			return { ok: false, reason: 'triangle-budget', queries, triangles };
		}
		const remaining = Number.isFinite(maxTriangles)
			? Math.max(1, maxTriangles - triangles)
			: undefined;
		const r = queryOpticalScene(scene, {
			kind: 'nearest',
			ignoreRefusedDielectrics: true,
			ray: {
				origin: o,
				direction: PROBE_DIR,
				mip: 0,
				...(from ? { from } : {}),
				...(remaining !== undefined ? { maxTriangleTests: remaining } : {}),
			},
		});
		queries += 1;
		triangles += r.work.triangles;
		if (r.status === 'clear') {
			cleared = true;
			break;
		}
		if (r.status === 'uncertain') return { ok: false, reason: r.reason, queries, triangles };
		if (r.status !== 'hit')
			return { ok: false, reason: 'unexpected-query-status', queries, triangles };
		const hit = r.hit;
		if (hit.mediumInterface.kind === 'dielectric' && !first.has(hit.instancePath)) {
			const solid = scene.occurrences.get(hit.instancePath)?.solid;
			first.set(hit.instancePath, {
				inside: hit.side === 'back',
				medium: hit.mediumInterface.medium,
				volume: solid?.status === 'qualified' ? solid.volume : 0,
			});
		}
		o = hit.position;
		from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
	}
	if (!cleared) {
		return { ok: false, reason: 'medium-stack-probe-budget-exhausted', queries, triangles };
	}
	const stack = [...first]
		.filter(([, v]) => v.inside)
		.sort((a, b) => b[1].volume - a[1].volume)
		.map(([occurrencePath, v]) => ({ occurrencePath, medium: v.medium }));
	return { ok: true, stack, queries, triangles };
}

/**
 * Coincident-boundary duplicate crossing rule (identity connector `C`):
 * a re-hit on the same occurrence at numerically zero distance whose side
 * disagrees with the current stack state is the same crossing seen twice.
 */
export function isCoincidentDuplicateCrossing(
	lastPath: string | null,
	stack: readonly ForwardMediumEntry[],
	hit: OpticalHit,
): boolean {
	if (hit.instancePath !== lastPath) return false;
	const inside = stack.some((e) => e.occurrencePath === hit.instancePath);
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
 * Veach (1997) non-symmetric shading-normal adjoint cosine factor for forward
 * importance transport:
 *   `(|ns · wo| / |ng · wo|) * |ng · wi|`
 * Reduces identically to `|ns · wi|` when `ns === ng`.
 */
export function forwardAdjointCosine(
	wo: Vec3,
	wi: Vec3,
	shadingNormal: Vec3,
	geometricNormal: Vec3,
): number | null {
	const cosShadIn = Math.abs(dot(shadingNormal, wo));
	const cosGeoIn = Math.abs(dot(geometricNormal, wo));
	const cosGeoOut = Math.abs(dot(geometricNormal, wi));
	if (!(cosGeoIn > 1e-12) || !(cosShadIn > 1e-12) || !(cosGeoOut > 1e-12)) return null;
	if (Math.abs(dot(shadingNormal, geometricNormal)) > 1 - 1e-12) {
		return Math.abs(dot(shadingNormal, wi));
	}
	return (cosShadIn / cosGeoIn) * cosGeoOut;
}

/**
 * Importance-mode dielectric scattering at a qualified solid boundary (`A4`, `A10`):
 * calls `sampleDielectric(..., 'importance')` with zero `1/η²` radiance scaling
 * and updates the occurrence-keyed medium stack.
 */
export function scatterForwardDielectric(
	hit: OpticalHit,
	medium: SolidMedium,
	rayDirection: Vec3,
	stack: readonly ForwardMediumEntry[],
	lambdaNm: number | null,
	uChoice: number,
	u1: number,
	u2: number,
): DielectricScatterResult {
	const entering = hit.side === 'front';
	const at = entering ? -1 : stack.findLastIndex((e) => e.occurrencePath === hit.instancePath);
	if (!entering && at < 0) {
		return { outcome: 'unresolved', reason: 'stack-mismatch' };
	}
	const rest = entering ? stack : stack.filter((_, i) => i !== at);
	const outside = entering
		? (stack[stack.length - 1]?.medium ?? null)
		: (rest[rest.length - 1]?.medium ?? null);
	const inner = mediumIorAt(medium, lambdaNm);
	const outer = mediumIorAt(outside, lambdaNm);
	const surface = { eta: entering ? inner / outer : outer / inner, roughness: medium.roughness };

	const ns = hit.shading.normal as Vec3;
	const ng = hit.normal as Vec3;
	const wo = neg(rayDirection);
	if (dot(wo, ns) <= 0) return { outcome: 'absorbed', reason: 'shading-leak' };

	const [tx, bx] = tangentFrame(ns);
	const woL = toLocal(wo, tx, bx, ns) as Dir;
	const sample = sampleDielectric(surface, woL, uChoice, u1, u2, 'importance');
	if (!sample || !(sample.pdf > 0)) return { outcome: 'absorbed', reason: 'zero-sample' };

	const wi = toWorld(sample.wi as Vec3, tx, bx, ns);
	const crossedGeo = dot(wi, ng) * dot(wo, ng) < 0;
	if (crossedGeo !== (sample.event === 'transmission')) {
		return { outcome: 'absorbed', reason: 'shading-leak' };
	}
	const adjointCos = forwardAdjointCosine(wo, wi, ns, ng);
	if (adjointCos === null) return { outcome: 'absorbed', reason: 'shading-leak' };

	const weight = (sample.f * adjointCos) / sample.pdf;
	const bsdfWeight = (sample.f * Math.abs(sample.wi[2])) / sample.pdf;
	if (!Number.isFinite(weight) || weight < 0 || !Number.isFinite(bsdfWeight)) {
		return { outcome: 'absorbed', reason: 'zero-sample' };
	}

	let nextStack = stack;
	if (sample.event === 'transmission') {
		if (entering) {
			if (stack.length >= MAX_STACK) {
				return { outcome: 'unresolved', reason: 'stack-overflow' };
			}
			nextStack = [...stack, { occurrencePath: hit.instancePath, medium }];
		} else {
			nextStack = rest;
		}
	}
	return freezeContract({
		outcome: 'scatter',
		outgoingDirection: wi,
		weight,
		bsdfWeight,
		delta: sample.delta,
		event: sample.event,
		etap: sample.etap,
		nextStack,
	});
}

const MAX_ROUGH_SHEET_BOUNCES = 128;

function fallbackSheetRandom(seed: number): () => number {
	let state = (Math.floor(seed * 0xffffffff) ^ 0x9e3779b9) >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Rough thin-sheet scattering (A8): a zero-thickness sheet is two rough
 * dielectric interfaces with incoherent internal reflections. Each interface
 * uses the shared GGX VNDF + height-correlated Smith G2 + exact Fresnel
 * importance BSDF (`sampleDielectric`), so every path weight is the product of
 * per-interface `f |cos| / pdf` and total transferred energy is conserved
 * without any count renormalisation. Internal reflections continue until the
 * ray exits either face; the sheet colour filters transmitted light once.
 */
function scatterRoughForwardSheet(
	hit: OpticalHit,
	face: Extract<OpticalHit['mediumInterface'], { kind: 'thin-sheet' }>,
	rayDirection: Vec3,
	lambdaNm: number | null,
	uChoice: number,
	random: () => number,
): SheetScatterResult {
	const roughness = face.roughness;
	const ng = hit.normal as Vec3;
	const entrySide = dot(rayDirection, ng) >= 0 ? 1 : -1;
	const woEntry = neg(rayDirection);
	let normal: Vec3 = dot(woEntry, ng) >= 0 ? ng : neg(ng);
	let [tx, bx] = tangentFrame(normal);
	let woL = toLocal(woEntry, tx, bx, normal) as Dir;
	if (!(woL[2] > 0)) return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
	let direction = rayDirection;
	let eta = SHEET_IOR;
	let inside = false;
	let weight = 1;
	let uc = uChoice;
	for (let bounce = 0; bounce < MAX_ROUGH_SHEET_BOUNCES; bounce += 1) {
		const sample = sampleDielectric(
			{ eta, roughness },
			woL,
			uc,
			random(),
			random(),
			'importance',
		);
		if (!sample || !(sample.pdf > 0)) return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
		const wiLocal = sample.wi as Dir;
		const eventWeight = (sample.f * Math.abs(wiLocal[2])) / sample.pdf;
		if (!Number.isFinite(eventWeight) || eventWeight < 0)
			return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
		weight *= eventWeight;
		if (!(weight > 0)) return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
		const outgoingDirection = toWorld(wiLocal as Vec3, tx, bx, normal);
		if (sample.event === 'reflection') {
			if (!inside) {
				return freezeContract({
					outcome: 'reflect',
					outgoingDirection,
					weight: [weight, weight, weight],
					probability: 1,
					fallbackConstant: !face.sheetColour,
				});
			}
			// Internal reflection: stay in the sheet and approach the opposite
			// face, whose incident-glass normal is reversed.
			direction = outgoingDirection;
			normal = neg(normal);
			[tx, bx] = tangentFrame(normal);
			woL = toLocal(neg(direction), tx, bx, normal) as Dir;
			if (!(woL[2] > 0)) return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
			uc = random();
			continue;
		}
		if (!inside) {
			// Entered the glass: the exit face transmits into air, so the
			// relative index is the reciprocal and the incident frame is the same.
			inside = true;
			direction = outgoingDirection;
			eta = 1 / SHEET_IOR;
			woL = toLocal(neg(direction), tx, bx, normal) as Dir;
			if (!(woL[2] > 0)) return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
			uc = random();
			continue;
		}
		const outSide = dot(outgoingDirection, ng) >= 0 ? 1 : -1;
		if (outSide !== entrySide) {
			// Exited back through the incident face: this is sheet reflection
			// after one or more internal bounces, not transmission.
			return freezeContract({
				outcome: 'reflect',
				outgoingDirection,
				weight: [weight, weight, weight],
				probability: 1,
				fallbackConstant: !face.sheetColour,
			});
		}
		const filter = tintSpectralRgb(face.sheetColour ?? [1, 1, 1], lambdaNm);
		return freezeContract({
			outcome: 'transmit',
			outgoingDirection,
			weight: [weight * filter[0], weight * filter[1], weight * filter[2]],
			probability: 1,
			breaksExchange: true,
			fallbackConstant: !face.sheetColour,
		});
	}
	return { outcome: 'absorbed', reason: 'sheet-bounce-limit' };
}

/**
 * Qualified thin-sheet scattering (`A4`): smooth sheets use a single draw
 * between incoherent Fresnel reflection (`S`, delta) and straight-through
 * transmission (`T`); sheets with roughness > 0 use the A8 rough dielectric
 * sheet BSDF above.
 */
export function scatterForwardSheet(
	hit: OpticalHit,
	rayDirection: Vec3,
	lambdaNm: number | null,
	uChoice: number,
	random?: () => number,
): SheetScatterResult {
	const face = hit.mediumInterface as Extract<
		OpticalHit['mediumInterface'],
		{ kind: 'thin-sheet' }
	>;
	if ((face.roughness ?? 0) > 0) {
		return scatterRoughForwardSheet(
			hit,
			face,
			rayDirection,
			lambdaNm,
			uChoice,
			random ?? fallbackSheetRandom(uChoice),
		);
	}
	const ng = hit.normal as Vec3;
	const cos = Math.min(1, Math.abs(dot(rayDirection, ng)));
	const r = face.sheetColour ? sheetReflectance(cos) : 0;
	const fallbackConstant = !face.sheetColour;
	const rawT = face.sheetColour
		? sheetTransmissionLinear(cos, face.sheetColour)
		: face.transmission;
	const t = tintSpectralRgb(rawT, lambdaNm);
	const total = r + luminance(t);
	if (!(total > 0)) return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
	const pr = r / total;
	if (uChoice < pr && pr > 0) {
		const k = 2 * dot(rayDirection, ng);
		const outgoingDirection: Vec3 = [
			rayDirection[0] - k * ng[0],
			rayDirection[1] - k * ng[1],
			rayDirection[2] - k * ng[2],
		];
		const wr = r / pr;
		return freezeContract({
			outcome: 'reflect',
			outgoingDirection,
			weight: [wr, wr, wr],
			probability: pr,
			fallbackConstant,
		});
	}
	const pt = 1 - pr;
	if (!(pt > 0)) return { outcome: 'absorbed', reason: 'zero-sheet-transfer' };
	const isUnit =
		Math.abs(rawT[0] - 1) <= 1e-9 && Math.abs(rawT[1] - 1) <= 1e-9 && Math.abs(rawT[2] - 1) <= 1e-9;
	return freezeContract({
		outcome: 'transmit',
		outgoingDirection: [rayDirection[0], rayDirection[1], rayDirection[2]],
		weight: [t[0] / pt, t[1] / pt, t[2] / pt],
		probability: pt,
		breaksExchange: !isUnit,
		fallbackConstant,
	});
}

/**
 * Independent specular continuation on a mixed or specular opaque surface (`A9`, `A10`).
 * Never affects the already-scored incident observation at this vertex.
 */
export function scatterForwardOpaqueSpecular(
	hit: OpticalHit,
	shading: SurfaceShading,
	rayDirection: Vec3,
	lambdaNm: number | null,
	u0: number,
	u1: number,
	u2: number,
	u3: number,
	proposalMode: OpaqueProposalMode = 'label-after-direction',
): OpaqueSpecularResult {
	if (!hasSpecularLobe(shading)) {
		return { outcome: 'stop-diffuse-or-absorbed', reason: 'no-specular-lobe' };
	}
	const ns = hit.shading.normal as Vec3;
	const ng = hit.normal as Vec3;
	const wo = neg(rayDirection);
	if (dot(wo, ns) <= 0) {
		return { outcome: 'stop-diffuse-or-absorbed', reason: 'shading-leak' };
	}
	const side: Vec3 = dot(wo, ng) > 0 ? ng : neg(ng);
	const [tx, bx] = tangentFrame(ns);
	const woL = toLocal(wo, tx, bx, ns) as Dir;

	if (proposalMode === 's-only-proposal') {
		const sLobe = lobes(shading, woL, true);
		let wiL: Dir;
		let qS: number;
		let specF: Rgb;
		if (sLobe.craft) {
			const s = sampleSurface(sLobe, woL, u0, u1, u2, u3);
			if (!s || s.lobe !== 'specular' || !(s.pdf > 0)) {
				return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
			}
			wiL = s.wi;
			qS = s.pdf;
			specF = s.f;
		} else {
			const alpha = ggxAlpha(shading.roughness, 0);
			const m = sampleGgxVndf(woL, alpha, u1, u2);
			const d = 2 * (woL[0] * m[0] + woL[1] * m[1] + woL[2] * m[2]);
			wiL = [d * m[0] - woL[0], d * m[1] - woL[1], d * m[2] - woL[2]];
			if (wiL[2] <= 0) return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
			qS = ggxVndfReflectionPdf(wiL, woL, alpha);
			const split = evaluateSurfaceSplit(sLobe, woL, wiL);
			specF = split.specular;
		}
		const wi = toWorld(wiL as Vec3, tx, bx, ns);
		if (dot(wi, side) <= 0) {
			return { outcome: 'stop-diffuse-or-absorbed', reason: 'shading-leak' };
		}
		const adjointCos = forwardAdjointCosine(wo, wi, ns, ng);
		if (adjointCos === null) {
			return { outcome: 'stop-diffuse-or-absorbed', reason: 'shading-leak' };
		}
		const tinted = tintSpectralRgb(specF, lambdaNm);
		const weight: Rgb = [0, 0, 0];
		for (let c = 0; c < 3; c += 1) {
			const res = mixedSpecularContinuationFactor(tinted[c]! * adjointCos, {
				measure: 'direction-density',
				kind: 's-only-proposal',
				qS,
			});
			if (!res.ok) return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
			weight[c] = res.value;
		}
		return freezeContract({
			outcome: 'continue-specular',
			outgoingDirection: wi,
			weight,
			proposalMode,
		});
	}

	const fullLobe = lobes(shading, woL, false);
	const sampled = sampleSurface(fullLobe, woL, u0, u1, u2, u3);
	if (!sampled) return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
	const wi = toWorld(sampled.wi as Vec3, tx, bx, ns);
	if (dot(wi, side) <= 0) {
		return { outcome: 'stop-diffuse-or-absorbed', reason: 'shading-leak' };
	}
	const adjointCos = forwardAdjointCosine(wo, wi, ns, ng);
	if (adjointCos === null) {
		return { outcome: 'stop-diffuse-or-absorbed', reason: 'shading-leak' };
	}
	const { diffuse, specular, pdf } = evaluateSurfaceSplit(fullLobe, woL, sampled.wi);
	if (!(pdf > 0)) return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };

	if (proposalMode === 'full-mixture') {
		const tinted = tintSpectralRgb(specular, lambdaNm);
		if (!(tinted[0] > 0 || tinted[1] > 0 || tinted[2] > 0)) {
			return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
		}
		const weight: Rgb = [0, 0, 0];
		for (let c = 0; c < 3; c += 1) {
			const res = mixedSpecularContinuationFactor(tinted[c]! * adjointCos, {
				measure: 'direction-density',
				kind: 'full-mixture',
				q: pdf,
			});
			if (!res.ok) return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
			weight[c] = res.value;
		}
		return freezeContract({
			outcome: 'continue-specular',
			outgoingDirection: wi,
			weight,
			proposalMode,
		});
	}

	// label-after-direction
	if (sampled.lobe !== 'specular') {
		return { outcome: 'stop-diffuse-or-absorbed', reason: 'diffuse-selected' };
	}
	const lumD = luminance(diffuse);
	const lumS = luminance(specular);
	const lumTot = lumD + lumS;
	if (!(lumS > 0) || !(lumTot > 0)) {
		return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
	}
	const pS = lumS / lumTot;
	const tinted = tintSpectralRgb(specular, lambdaNm);
	const weight: Rgb = [0, 0, 0];
	for (let c = 0; c < 3; c += 1) {
		const res = mixedSpecularContinuationFactor(tinted[c]! * adjointCos, {
			measure: 'direction-density',
			kind: 'label-after-direction',
			q: pdf,
			pS,
		});
		if (!res.ok) return { outcome: 'stop-diffuse-or-absorbed', reason: 'zero-sample' };
		weight[c] = res.value;
	}
	return freezeContract({
		outcome: 'continue-specular',
		outgoingDirection: wi,
		weight,
		proposalMode,
	});
}
