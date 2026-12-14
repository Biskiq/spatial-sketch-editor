/**
 * E3 finite-disc and V1 path evaluation.
 *
 * Kept separate from certificate assembly so the one-pass certificate stays a
 * readable composition. Every sample is a G1 cone sample whose path must cross
 * the selected finite opening before V1 may count it.
 */
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import { rec709Luminance, type LocalFrame, type Rgb, type Vec3 } from '../atmosphere';
import { apertureCrossing, type ApertureFrame } from './aperture';
import { sampleEmitter, type ConeEmitter } from '../emitters/sampling';
import type { ApertureCertificate, CertificationRequest } from './certify';
import { receiverNormal } from './receiver';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export type DiscCertificate = {
	readonly fraction: number;
	readonly samples: number;
	readonly visible: number;
	readonly blocked: number;
	readonly uncertain: number;
	/** Clear samples whose path also crossed the selected opening. */
	readonly outsideOpening: number;
	/** Visible fraction interval implied by uncertain samples. */
	readonly fractionLower: number;
	readonly fractionUpper: number;
	/** Mean V1 transmission luminance over the visible samples. */
	readonly meanTransmission: number;
	readonly threshold: number;
	readonly passed: boolean;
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
	const sampleCount = discSamplesOf(request.discSamples);
	const threshold = Math.min(1, Math.max(0, request.clearFraction));
	const sampleTransmission = request.sampleTransmission ?? 0.01;
	const receiverSide = receiverNormal(request.receiver);
	let visible = 0;
	let blocked = 0;
	let uncertain = 0;
	let outsideOpening = 0;
	let transmissionSum = 0;
	if (request.scene) {
		const emitter: ConeEmitter = {
			kind: 'cone',
			direction: sunDirection,
			angularRadius: angularRadiusRadians,
		};
		for (let y = 0; y < sampleCount.side; y++) {
			for (let x = 0; x < sampleCount.side; x++) {
				const sample = sampleEmitter(
					emitter,
					authoredPoint,
					(x + 0.5) / sampleCount.side,
					(y + 0.5) / sampleCount.side,
				);
				if (!sample) {
					blocked++;
					continue;
				}
				if (dot(sample.direction, frame.up) <= 0) {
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
					request.scene,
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
	}
	const apertureClear = aperture.status !== 'blocked' && aperture.status !== 'uncertain';
	const qualified = request.scene !== undefined && apertureFrame !== null;
	const apertureTransmission = aperture.status === 'clear' ? aperture.transmission : 1;
	const fraction = request.scene
		? visible / sampleCount.total
		: geometricFraction * (apertureClear ? apertureTransmission : 0);
	const fractionLower = request.scene ? visible / sampleCount.total : fraction;
	const fractionUpper = request.scene ? (visible + uncertain) / sampleCount.total : fraction;
	return {
		fraction,
		samples: request.scene ? sampleCount.total : 0,
		visible,
		blocked,
		uncertain,
		outsideOpening,
		fractionLower,
		fractionUpper,
		meanTransmission: visible > 0 ? transmissionSum / visible : 0,
		threshold,
		// An unresolved or unqualified disc is never a pass, even at fraction 1.
		// A zero-clear disc is a negative even at a zero threshold.
		passed: qualified && visible > 0 && fraction >= threshold - 1e-12,
		qualified,
	};
}
