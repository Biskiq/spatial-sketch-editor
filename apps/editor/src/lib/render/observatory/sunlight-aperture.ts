/**
 * E3 central aperture path.
 *
 * Identity and selected-point admission come from the compiled opening. A V1
 * clear path counts only when the central beam crosses that same finite
 * opening. The returned frame is reused by the finite-disc evaluation.
 */
import { rec709Luminance, type Vec3 } from '../atmosphere';
import { apertureCrossing, evaluateAperture, type ApertureFrame } from './aperture';
import type { ApertureCertificate, CertificationRequest } from './certify';
import { trace } from './sunlight-disc';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

export function certifyAperture(input: {
	readonly request: CertificationRequest;
	readonly authoredPoint: Vec3;
	readonly receiverSide: Vec3;
	readonly sunDirection: Vec3;
	readonly positionError: number;
	readonly work: { rays: number; triangles: number };
}): { certificate: ApertureCertificate; frame: ApertureFrame | null } {
	const { request, authoredPoint } = input;
	const evaluation = evaluateAperture(request.aperture);
	const frame = evaluation.status === 'qualified' ? evaluation.frame : null;
	const identity = request.aperture.id;
	const pointValid = evaluation.status === 'qualified';
	const base: ApertureCertificate = {
		status: evaluation.status === 'invalid' ? 'invalid' : 'unqualified',
		transmission: 0,
		...(evaluation.status === 'qualified' ? {} : { reason: evaluation.reason }),
		identity,
		pointValid,
		crossed: false,
		centreFrameQualified: evaluation.status === 'qualified' && evaluation.centreFrameQualified,
		tangentSpreadDegrees: evaluation.status === 'qualified' ? evaluation.tangentSpreadDegrees : 180,
		...(evaluation.status === 'qualified' && evaluation.centreFrameReason !== undefined
			? { centreFrameReason: evaluation.centreFrameReason }
			: {}),
	};
	const toward = sub(request.aperture.point, authoredPoint);
	const apertureDirection =
		length(toward) > 0
			? ([
					toward[0] / length(toward),
					toward[1] / length(toward),
					toward[2] / length(toward),
				] as Vec3)
			: input.sunDirection;
	if (!frame) return { certificate: base, frame: null };
	const centralCrossing = apertureCrossing(frame, authoredPoint, apertureDirection);
	if (!request.scene)
		return {
			certificate: { ...base, transmission: 1, crossed: centralCrossing !== null },
			frame,
		};
	const result = trace(
		request.scene,
		authoredPoint,
		input.receiverSide,
		apertureDirection,
		input.positionError,
		input.work,
		length(toward) + 1e-3,
	);
	if (!centralCrossing)
		return {
			certificate: {
				...base,
				status: 'blocked',
				reason: 'selected-opening',
				transmission: 0,
				identity,
				pointValid: true,
				crossed: false,
			},
			frame,
		};
	if (result.status === 'clear')
		return {
			certificate: {
				...base,
				status: 'clear',
				transmission: rec709Luminance(result.transmission),
				identity,
				pointValid: true,
				crossed: true,
			},
			frame,
		};
	return {
		certificate: { ...base, ...result, transmission: 0, identity, pointValid: true, crossed: true },
		frame,
	};
}
