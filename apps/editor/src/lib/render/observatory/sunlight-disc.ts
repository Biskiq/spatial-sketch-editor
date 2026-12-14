/**
 * E3 finite-disc and V1 path evaluation.
 *
 * Kept separate from certificate assembly so the one-pass certificate stays a
 * readable composition. Every sample is a G1 cone sample whose path must cross
 * the selected finite opening before V1 may count it.
 *
 * The disc has two distinct uncertainties:
 * - sampled-ray uncertainty: V1 returned `uncertain` for a sampled direction;
 * - quadrature uncertainty: the finite grid's own area resolution, estimated
 *   by the one-cell floor and the coarse/fine fraction change.
 *
 * Both widen the threshold interval. A decision that still straddles the
 * caller threshold refines the grid, bounded by `MAX_DISC_REFINEMENTS`. At the
 * cap the decision stays `unresolved`; it is never reported as a pass.
 */
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import { rec709Luminance, type LocalFrame, type Rgb, type Vec3 } from '../atmosphere';
import { apertureCrossing, type ApertureFrame } from './aperture';
import { sampleEmitter, type ConeEmitter } from '../emitters/sampling';
import type { ApertureCertificate, CertificationRequest } from './certify';
import { receiverNormal } from './receiver';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const MAX_DISC_REFINEMENTS = 2;

export type DiscThresholdDecision = 'pass' | 'fail' | 'unresolved';

export type DiscRefinement = {
	/** Samples requested by the caller, before any near-threshold refinement. */
	readonly initialSamples: number;
	/** Samples actually evaluated at the final grid. */
	readonly samples: number;
	readonly levels: number;
	readonly refined: boolean;
	/** True when the refinement cap was reached with the threshold unresolved. */
	readonly capped: boolean;
};

export type DiscCertificate = {
	readonly fraction: number;
	readonly samples: number;
	readonly visible: number;
	readonly blocked: number;
	/** Sampled directions whose V1 path stayed unresolved. */
	readonly uncertain: number;
	/** Clear samples whose path also crossed the selected opening. */
	readonly outsideOpening: number;
	/** Visible fraction implied only by sampled-ray uncertainty. */
	readonly sampledFractionLower: number;
	readonly sampledFractionUpper: number;
	/** Grid resolution and coarse/fine convergence, as an absolute fraction. */
	readonly quadratureUncertainty: number;
	/** Combined sampled-ray and quadrature interval. */
	readonly fractionLower: number;
	readonly fractionUpper: number;
	/** Mean V1 transmission luminance over the visible samples. */
	readonly meanTransmission: number;
	readonly threshold: number;
	readonly thresholdDecision: DiscThresholdDecision;
	readonly passed: boolean;
	readonly refinement: DiscRefinement;
	/** False when no V1 scene was supplied and only the horizon fraction is known. */
	readonly qualified: boolean;
};

export type Trace =
	| { readonly status: 'clear'; readonly transmission: Rgb }
	| { readonly status: 'blocked'; readonly reason: 'surface' | 'opaque-sheet' }
	| { readonly status: 'uncertain'; readonly reason: string };

export function trace(
	scene: OpticalScene,
	origin: Vec3,
	normal: Vec3,
	direction: Vec3,
	positionError: number,
	work: { rays: number; triangles: number },
	far?: number,
): Trace {
	const side = dot(normal, direction) >= 0 ? 1 : -1;
	const shift = 2 * positionError * side;
	const start: Vec3 = [
		origin[0] + normal[0] * shift,
		origin[1] + normal[1] * shift,
		origin[2] + normal[2] * shift,
	];
	const result = queryOpticalScene(scene, {
		kind: 'incident',
		ray: {
			origin: start,
			direction,
			mip: 0,
			blockBackfaces: true,
			...(far === undefined ? {} : { far }),
		},
	});
	work.rays++;
	work.triangles += result.work.triangles;
	if (result.status === 'uncertain') return { status: 'uncertain', reason: result.reason };
	if (result.status !== 'incident')
		return { status: 'uncertain', reason: `unexpected-${result.status}` };
	if (result.termination === 'surface') return { status: 'blocked', reason: 'surface' };
	const luminance = rec709Luminance(result.transmission);
	return luminance > 0
		? { status: 'clear', transmission: result.transmission }
		: { status: 'blocked', reason: 'opaque-sheet' };
}

function discSamplesOf(count: number): { side: number; total: number } {
	const side = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, Math.floor(count)))));
	return { side, total: side * side };
}

type GridResult = {
	readonly samples: number;
	readonly visible: number;
	readonly blocked: number;
	readonly uncertain: number;
	readonly outsideOpening: number;
	readonly transmissionSum: number;
};

function sampleGrid(
	request: CertificationRequest,
	authoredPoint: Vec3,
	frame: LocalFrame,
	emitter: ConeEmitter,
	apertureFrame: ApertureFrame | null,
	receiverSide: Vec3,
	side: number,
	work: { rays: number; triangles: number },
): GridResult {
	const total = side * side;
	let visible = 0;
	let blocked = 0;
	let uncertain = 0;
	let outsideOpening = 0;
	let transmissionSum = 0;
	const sampleTransmission = request.sampleTransmission ?? 0.01;
	for (let y = 0; y < side; y++) {
		for (let x = 0; x < side; x++) {
			const sample = sampleEmitter(emitter, authoredPoint, (x + 0.5) / side, (y + 0.5) / side);
			if (!sample || dot(sample.direction, frame.up) <= 0) {
				blocked++;
				continue;
			}
			// A clear V1 path through another hole is not passage through the
			// authored opening. Count only paths that cross this finite frame.
			if (apertureFrame && !apertureCrossing(apertureFrame, authoredPoint, sample.direction)) {
				outsideOpening++;
				blocked++;
				continue;
			}
			const result = trace(
				request.scene!,
				authoredPoint,
				receiverSide,
				sample.direction,
				request.positionError ?? 1e-7,
				work,
			);
			if (result.status === 'clear') {
				const luminance = rec709Luminance(result.transmission);
				if (luminance >= sampleTransmission) {
					visible++;
					transmissionSum += luminance;
				} else blocked++;
			} else if (result.status === 'blocked') blocked++;
			else uncertain++;
		}
	}
	return { samples: total, visible, blocked, uncertain, outsideOpening, transmissionSum };
}

function boundsOf(
	grid: GridResult,
	quadratureUncertainty: number,
): {
	readonly sampledLower: number;
	readonly sampledUpper: number;
	readonly lower: number;
	readonly upper: number;
} {
	const sampledLower = grid.samples > 0 ? grid.visible / grid.samples : 0;
	const sampledUpper = grid.samples > 0 ? (grid.visible + grid.uncertain) / grid.samples : 0;
	return {
		sampledLower,
		sampledUpper,
		lower: Math.max(0, sampledLower - quadratureUncertainty),
		upper: Math.min(1, sampledUpper + quadratureUncertainty),
	};
}

function decisionOf(lower: number, upper: number, threshold: number): DiscThresholdDecision {
	if (lower >= threshold - 1e-12) return 'pass';
	if (upper < threshold - 1e-12) return 'fail';
	return 'unresolved';
}

function nearThreshold(
	lower: number,
	upper: number,
	threshold: number,
	quadratureUncertainty: number,
): boolean {
	const decision = decisionOf(lower, upper, threshold);
	if (decision === 'unresolved') return true;
	const margin = Math.min(Math.abs(lower - threshold), Math.abs(upper - threshold));
	return margin <= quadratureUncertainty + 1e-12;
}

export function certifyDisc(
	request: CertificationRequest,
	authoredPoint: Vec3,
	frame: LocalFrame,
	sunDirection: Vec3,
	angularRadiusRadians: number,
	aperture: ApertureCertificate,
	apertureFrame: ApertureFrame | null,
	geometricFraction: number,
	work: { rays: number; triangles: number },
): DiscCertificate {
	const initial = discSamplesOf(request.discSamples);
	const threshold = Math.min(1, Math.max(0, request.clearFraction));
	const apertureClear = aperture.status !== 'blocked' && aperture.status !== 'uncertain';
	const qualified = request.scene !== undefined && apertureFrame !== null;
	const apertureTransmission = aperture.status === 'clear' ? aperture.transmission : 1;

	if (!request.scene) {
		const fraction = geometricFraction * (apertureClear ? apertureTransmission : 0);
		return {
			fraction,
			samples: 0,
			visible: 0,
			blocked: 0,
			uncertain: 0,
			outsideOpening: 0,
			sampledFractionLower: fraction,
			sampledFractionUpper: fraction,
			quadratureUncertainty: 0,
			fractionLower: fraction,
			fractionUpper: fraction,
			meanTransmission: 0,
			threshold,
			thresholdDecision: 'unresolved',
			passed: false,
			refinement: {
				initialSamples: 0,
				samples: 0,
				levels: 0,
				refined: false,
				capped: false,
			},
			qualified: false,
		};
	}

	const receiverSide = receiverNormal(request.receiver);
	const emitter: ConeEmitter = {
		kind: 'cone',
		direction: sunDirection,
		angularRadius: angularRadiusRadians,
	};
	const maxSide = Math.max(initial.side, 64);
	let side = initial.side;
	let grid = sampleGrid(
		request,
		authoredPoint,
		frame,
		emitter,
		apertureFrame,
		receiverSide,
		side,
		work,
	);
	let previousFraction = grid.visible / grid.samples;
	let quadratureUncertainty = 1 / grid.samples;
	let levels = 0;
	while (levels < MAX_DISC_REFINEMENTS && side < maxSide) {
		const bounds = boundsOf(grid, quadratureUncertainty);
		if (!nearThreshold(bounds.lower, bounds.upper, threshold, quadratureUncertainty)) break;
		const nextSide = Math.min(maxSide, side * 2);
		if (nextSide === side) break;
		const next = sampleGrid(
			request,
			authoredPoint,
			frame,
			emitter,
			apertureFrame,
			receiverSide,
			nextSide,
			work,
		);
		const nextFraction = next.visible / next.samples;
		quadratureUncertainty = Math.max(1 / next.samples, Math.abs(nextFraction - previousFraction));
		previousFraction = nextFraction;
		grid = next;
		side = nextSide;
		levels++;
	}

	const bounds = boundsOf(grid, quadratureUncertainty);
	const thresholdDecision = decisionOf(bounds.lower, bounds.upper, threshold);
	const reachedCap =
		thresholdDecision === 'unresolved' && (levels >= MAX_DISC_REFINEMENTS || side >= maxSide);
	return {
		fraction: grid.visible / grid.samples,
		samples: grid.samples,
		visible: grid.visible,
		blocked: grid.blocked,
		uncertain: grid.uncertain,
		outsideOpening: grid.outsideOpening,
		sampledFractionLower: bounds.sampledLower,
		sampledFractionUpper: bounds.sampledUpper,
		quadratureUncertainty,
		fractionLower: bounds.lower,
		fractionUpper: bounds.upper,
		meanTransmission: grid.visible > 0 ? grid.transmissionSum / grid.visible : 0,
		threshold,
		thresholdDecision,
		// An unresolved threshold is never a pass, even at fraction 1.
		// A zero-clear disc is a negative even at a zero threshold.
		passed: qualified && grid.visible > 0 && thresholdDecision === 'pass',
		refinement: {
			initialSamples: initial.total,
			samples: grid.samples,
			levels,
			refined: levels > 0,
			capped: reachedCap,
		},
		qualified,
	};
}
