/**
 * G4 Stage 2a · Forward photon emission sampling and directional PDF evaluation
 * across every admitted source family (A1, A2, A7).
 */
import type { Vec3 } from '../atmosphere/types';
import type { DiffuseLight, Rgb } from '../diffuse/types';
import { EMITTER_OFFSET, coneDirection, emitterPoint, tangentFrame } from '../emitters/sampling';
import { dot3, freezeContract } from './contract';
import { sampleApertureLaunch, type SceneAperture } from './forward-aperture';
import {
	pointDirectionalFactor,
	type AdmittedForwardSource,
	type PointProposalTable,
} from './forward-source-admission';

export type ForwardEmissionSample = {
	readonly origin: Vec3;
	readonly direction: Vec3;
	readonly scoreRgb: Rgb;
	readonly pdfPosition: number;
	readonly pdfDirection: number;
	readonly deltaPosition: boolean;
	readonly deltaDirection: boolean;
	readonly shadow: boolean;
	readonly cloud: boolean;
	readonly isDistant: boolean;
	readonly pointDistanceFalloffLight: Extract<DiffuseLight, { kind: 'point' }> | null;
};

function evaluatePointProposalPdf(table: PointProposalTable, direction: Vec3): number {
	const cosT = dot3(direction, table.axis);
	if (cosT < table.cosMin) return 0;
	const uniformPdf = 1 / table.omegaDomain;
	if (!(table.totalMass > 0)) return uniformPdf;
	const tx = dot3(direction, table.tangent);
	const ty = dot3(direction, table.bitangent);
	let phi = Math.atan2(ty, tx);
	if (phi < 0) phi += 2 * Math.PI;
	const dCos = (1 - table.cosMin) / table.rows;
	const dPhi = (2 * Math.PI) / table.cols;
	const j = Math.min(table.rows - 1, Math.max(0, Math.floor((1 - cosT) / dCos)));
	const i = Math.min(table.cols - 1, Math.max(0, Math.floor(phi / dPhi)));
	const cell = j * table.cols + i;
	const tabledPdf = table.mass[cell]! / (table.totalMass * table.omega[cell]!);
	return (1 - table.uniformShare) * tabledPdf + table.uniformShare * uniformPdf;
}

function samplePointProposal(
	table: PointProposalTable,
	uChoice: number,
	u1: number,
	u2: number,
): { readonly direction: Vec3; readonly pdf: number } {
	const tableShare = 1 - table.uniformShare;
	const uniformPdf = 1 / table.omegaDomain;
	const { axis, tangent, bitangent } = table;
	const dPhi = (2 * Math.PI) / table.cols;
	const dCos = (1 - table.cosMin) / table.rows;

	if (uChoice >= tableShare || !(table.totalMass > 0)) {
		const cosT = 1 - u1 * (1 - table.cosMin);
		const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
		const phi = 2 * Math.PI * u2;
		const x = sinT * Math.cos(phi);
		const y = sinT * Math.sin(phi);
		const direction: Vec3 = [
			x * tangent[0] + y * bitangent[0] + cosT * axis[0],
			x * tangent[1] + y * bitangent[1] + cosT * axis[1],
			x * tangent[2] + y * bitangent[2] + cosT * axis[2],
		];
		return { direction, pdf: evaluatePointProposalPdf(table, direction) };
	}

	const u = uChoice / tableShare;
	let lo = 0;
	let hi = table.cdf.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (table.cdf[mid]! <= u) lo = mid + 1;
		else hi = mid;
	}
	const j = Math.floor(lo / table.cols);
	const i = lo % table.cols;
	const c0 = 1 - j * dCos;
	const c1 = 1 - (j + 1) * dCos;
	const cosT = c0 + u1 * (c1 - c0);
	const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
	const phi = (i + u2) * dPhi;
	const x = sinT * Math.cos(phi);
	const y = sinT * Math.sin(phi);
	const direction: Vec3 = [
		x * tangent[0] + y * bitangent[0] + cosT * axis[0],
		x * tangent[1] + y * bitangent[1] + cosT * axis[1],
		x * tangent[2] + y * bitangent[2] + cosT * axis[2],
	];
	const tabledPdf = table.mass[lo]! / (table.totalMass * table.omega[lo]!);
	return { direction, pdf: tableShare * tabledPdf + table.uniformShare * uniformPdf };
}

function sampleCosineHemisphere(
	normal: Vec3,
	u1: number,
	u2: number,
): { readonly direction: Vec3; readonly cos: number } {
	const r = Math.sqrt(Math.max(0, Math.min(1, u1)));
	const phi = 2 * Math.PI * u2;
	const x = r * Math.cos(phi);
	const y = r * Math.sin(phi);
	const z = Math.sqrt(Math.max(0, 1 - u1));
	const [t, b] = tangentFrame(normal);
	return {
		direction: [
			x * t[0] + y * b[0] + z * normal[0],
			x * t[1] + y * b[1] + z * normal[1],
			x * t[2] + y * b[2] + z * normal[2],
		],
		cos: z,
	};
}

/**
 * Sample one forward photon launch from an admitted source.
 * Returns the conditional power score `scoreRgb` (before wavelength normalization).
 */
export function sampleForwardEmission(
	source: AdmittedForwardSource,
	aperture: SceneAperture,
	uPos1: number,
	uPos2: number,
	uDir1: number,
	uDir2: number,
	uChoice: number,
): ForwardEmissionSample {
	if (source.kind === 'rect' || source.kind === 'disc') {
		const pt = emitterPoint(source.emitter, uPos1, uPos2);
		const { direction, cos } = sampleCosineHemisphere(source.normal, uDir1, uDir2);
		const factor = Math.PI * source.area;
		return freezeContract({
			origin: [
				pt[0] + EMITTER_OFFSET * source.normal[0],
				pt[1] + EMITTER_OFFSET * source.normal[1],
				pt[2] + EMITTER_OFFSET * source.normal[2],
			],
			direction,
			scoreRgb: [
				source.radiance[0] * factor,
				source.radiance[1] * factor,
				source.radiance[2] * factor,
			],
			pdfPosition: 1 / source.area,
			pdfDirection: cos / Math.PI,
			deltaPosition: false,
			deltaDirection: false,
			shadow: source.shadow,
			cloud: false,
			isDistant: false,
			pointDistanceFalloffLight: null,
		});
	}

	if (source.kind === 'point') {
		const { light } = source;
		let direction: Vec3;
		let pdfDirection: number;
		if (source.proposal) {
			const sampled = samplePointProposal(source.proposal, uChoice, uDir1, uDir2);
			direction = sampled.direction;
			pdfDirection = sampled.pdf;
		} else if (light.cone) {
			const oneMinusCos = Math.max(0, 1 - light.cone.cosOuter);
			const cosT = 1 - uDir1 * oneMinusCos;
			const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
			const phi = 2 * Math.PI * uDir2;
			const [t, b] = tangentFrame(light.cone.axis);
			const x = sinT * Math.cos(phi);
			const y = sinT * Math.sin(phi);
			direction = [
				x * t[0] + y * b[0] + cosT * light.cone.axis[0],
				x * t[1] + y * b[1] + cosT * light.cone.axis[1],
				x * t[2] + y * b[2] + cosT * light.cone.axis[2],
			];
			pdfDirection = oneMinusCos > 0 ? 1 / (2 * Math.PI * oneMinusCos) : 0;
		} else {
			const cosT = 1 - 2 * uDir1;
			const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
			const phi = 2 * Math.PI * uDir2;
			direction = [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)];
			pdfDirection = 1 / (4 * Math.PI);
		}
		const dirFactor = pointDirectionalFactor(light, direction);
		const scale = pdfDirection > 0 ? dirFactor / pdfDirection : 0;
		return freezeContract({
			origin: [...light.position] as Vec3,
			direction,
			scoreRgb: [
				light.intensity[0] * scale,
				light.intensity[1] * scale,
				light.intensity[2] * scale,
			],
			pdfPosition: 1,
			pdfDirection,
			deltaPosition: true,
			deltaDirection: false,
			shadow: source.shadow,
			cloud: false,
			isDistant: false,
			pointDistanceFalloffLight: light,
		});
	}

	if (source.kind === 'distant') {
		if (source.cone.angularRadius === 0) {
			const launch = sampleApertureLaunch(aperture, source.cone.direction, uPos1, uPos2);
			return freezeContract({
				origin: launch.origin,
				direction: launch.direction,
				scoreRgb: [
					source.irradiance[0] * launch.area,
					source.irradiance[1] * launch.area,
					source.irradiance[2] * launch.area,
				],
				pdfPosition: launch.pdfPerp,
				pdfDirection: 1,
				deltaPosition: false,
				deltaDirection: true,
				shadow: true,
				cloud: source.cloud,
				isDistant: true,
				pointDistanceFalloffLight: null,
			});
		}
		const omegaDir = coneDirection(source.cone, uDir1, uDir2);
		const launch = sampleApertureLaunch(aperture, omegaDir, uPos1, uPos2);
		const invPdf = source.omega * launch.area;
		return freezeContract({
			origin: launch.origin,
			direction: launch.direction,
			scoreRgb: [
				source.radiance[0] * invPdf,
				source.radiance[1] * invPdf,
				source.radiance[2] * invPdf,
			],
			pdfPosition: launch.pdfPerp,
			pdfDirection: 1 / source.omega,
			deltaPosition: false,
			deltaDirection: false,
			shadow: true,
			cloud: source.cloud,
			isDistant: true,
			pointDistanceFalloffLight: null,
		});
	}

	if (source.kind === 'sky') {
		const s = source.sampler.sample(uChoice, uDir1, uDir2);
		const rad = source.radiance(s.direction);
		const launch = sampleApertureLaunch(aperture, s.direction, uPos1, uPos2);
		const invPdf = s.pdf > 0 ? launch.area / s.pdf : 0;
		return freezeContract({
			origin: launch.origin,
			direction: launch.direction,
			scoreRgb: [rad[0] * invPdf, rad[1] * invPdf, rad[2] * invPdf],
			pdfPosition: launch.pdfPerp,
			pdfDirection: s.pdf,
			deltaPosition: false,
			deltaDirection: false,
			shadow: true,
			cloud: false,
			isDistant: true,
			pointDistanceFalloffLight: null,
		});
	}

	// Normalized emissive mesh (A7 compare arm)
	let lo = 0;
	let hi = source.cdf.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (source.cdf[mid]! <= uChoice) lo = mid + 1;
		else hi = mid;
	}
	const tri = source.triangles[lo]!;
	const pTri = source.probabilities[lo]!;
	const su = Math.sqrt(Math.max(0, Math.min(1, uPos1)));
	const b0 = 1 - su;
	const b1 = su * uPos2;
	const b2 = 1 - b0 - b1;
	const pt: Vec3 = [
		b0 * tri.a[0] + b1 * tri.b[0] + b2 * tri.c[0],
		b0 * tri.a[1] + b1 * tri.b[1] + b2 * tri.c[1],
		b0 * tri.a[2] + b1 * tri.b[2] + b2 * tri.c[2],
	];
	const { direction, cos } = sampleCosineHemisphere(tri.normal, uDir1, uDir2);
	const factor = (Math.PI * tri.area) / pTri;
	return freezeContract({
		origin: [
			pt[0] + EMITTER_OFFSET * tri.normal[0],
			pt[1] + EMITTER_OFFSET * tri.normal[1],
			pt[2] + EMITTER_OFFSET * tri.normal[2],
		],
		direction,
		scoreRgb: [tri.radiance[0] * factor, tri.radiance[1] * factor, tri.radiance[2] * factor],
		pdfPosition: pTri / tri.area,
		pdfDirection: cos / Math.PI,
		deltaPosition: false,
		deltaDirection: false,
		shadow: true,
		cloud: false,
		isDistant: false,
		pointDistanceFalloffLight: null,
	});
}

/** Evaluable directional PDF `p_ω(direction)` for any admitted source family. */
export function evaluateForwardDirectionPdf(
	source: AdmittedForwardSource,
	direction: Vec3,
): number {
	if (source.kind === 'rect' || source.kind === 'disc') {
		const cos = dot3(direction, source.normal);
		return cos > 0 ? cos / Math.PI : 0;
	}
	if (source.kind === 'point') {
		if (source.proposal) return evaluatePointProposalPdf(source.proposal, direction);
		if (source.light.cone) {
			const cos = dot3(direction, source.light.cone.axis);
			const oneMinusCos = 1 - source.light.cone.cosOuter;
			return cos >= source.light.cone.cosOuter && oneMinusCos > 0
				? 1 / (2 * Math.PI * oneMinusCos)
				: 0;
		}
		return 1 / (4 * Math.PI);
	}
	if (source.kind === 'distant') {
		if (source.cone.angularRadius === 0) return 0;
		const sourceDir: Vec3 = [-direction[0], -direction[1], -direction[2]];
		const cos = dot3(sourceDir, source.cone.direction);
		return 1 - cos <= source.omega / (2 * Math.PI) ? 1 / source.omega : 0;
	}
	if (source.kind === 'sky') {
		const sourceDir: Vec3 = [-direction[0], -direction[1], -direction[2]];
		return source.sampler.pdf(sourceDir);
	}
	return 0;
}
