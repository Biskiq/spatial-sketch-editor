/**
 * G4 Stage 2a · Forward photon emission sampling and directional PDF evaluation
 * across every admitted source family (A1, A2, A7).
 */
import type { Vec3 } from '../atmosphere/types';
import type { DiffuseLight, Rgb } from '../diffuse/types';
import { profileFactor } from '../emitters/profile';
import {
	EMITTER_OFFSET,
	coneDirection,
	coneSolidAngle,
	emitterArea,
	emitterNormal,
	emitterPoint,
	tangentFrame,
} from '../emitters/sampling';
import { createSkySampler, type SkySampler } from '../transport/sky-sampler';
import { dot3, freezeContract } from './contract';
import { sampleApertureLaunch, type SceneAperture, type SkyCasterGuide } from './forward-aperture';
import type { AdmittedForwardSource, ForwardSkyField } from './forward-source-admission';
import {
	guidedScoreScale,
	isRegisteredLaunchGuide,
	sampleGuidedLaunch,
	type GuidedLaunchUniforms,
	type LaunchGuide,
	type LaunchTrace,
} from './launch-guide';

type PointProposalTable = {
	readonly cosMin: number;
	readonly omegaDomain: number;
	readonly rows: number;
	readonly cols: number;
	readonly uniformShare: number;
	readonly totalMass: number;
	readonly mass: Float64Array;
	readonly omega: Float64Array;
	readonly cdf: Float64Array;
	readonly axis: Vec3;
	readonly tangent: Vec3;
	readonly bitangent: Vec3;
};

const TYPE_C_ROWS = 32;
const TYPE_C_COLS = 64;
const TYPE_C_UNIFORM_SHARE = 0.05;

const lum = (c: readonly [number, number, number]): number =>
	0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

function smoothstep(a: number, b: number, x: number): number {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
}

/** Directional cone × pinned Type C profile factor along outgoing unit direction `d`. */
export function pointDirectionalFactor(
	light: Extract<DiffuseLight, { kind: 'point' }>,
	outgoing: Vec3,
): number {
	let factor = 1;
	if (light.cone) {
		const { axis, cosOuter, cosInner } = light.cone;
		const cos = dot3(outgoing, axis);
		factor *= cosInner > cosOuter ? smoothstep(cosOuter, cosInner, cos) : cos >= cosOuter ? 1 : 0;
		if (!(factor > 0)) return 0;
	}
	if (light.profile) {
		const { table, peak, axes } = light.profile;
		factor *= profileFactor(table, peak, axes, outgoing);
	}
	return Math.max(0, factor);
}

/**
 * Residual `d² × distanceFalloff(d)` applied once at the first physical
 * interaction of a punctual light to match Three.js floor, Reach and decay.
 */
export function pointDistanceFalloffResidual(
	light: Extract<DiffuseLight, { kind: 'point' }>,
	distance: number,
): number {
	if (!(distance > 0) || !Number.isFinite(distance)) return 0;
	const decay = light.decay ?? 2;
	let falloff = 1 / Math.max(distance ** decay, 0.01);
	if (light.range && light.range > 0) {
		const t = Math.min(1, Math.max(0, 1 - (distance / light.range) ** 4));
		falloff *= t * t;
	}
	return distance * distance * falloff;
}

function buildPointProposalTable(
	light: Extract<DiffuseLight, { kind: 'point' }>,
): PointProposalTable {
	const axis: Vec3 = light.cone ? light.cone.axis : [0, 1, 0];
	const [tangent, bitangent] = tangentFrame(axis);
	const cosMin = light.cone ? Math.max(-1, Math.min(1, light.cone.cosOuter)) : -1;
	const omegaDomain = 2 * Math.PI * (1 - cosMin);
	const n = TYPE_C_ROWS * TYPE_C_COLS;
	const mass = new Float64Array(n);
	const omega = new Float64Array(n);
	const dPhi = (2 * Math.PI) / TYPE_C_COLS;
	const dCos = (1 - cosMin) / TYPE_C_ROWS;
	let totalMass = 0;

	for (let j = 0; j < TYPE_C_ROWS; j += 1) {
		const c0 = 1 - j * dCos;
		const c1 = 1 - (j + 1) * dCos;
		for (let i = 0; i < TYPE_C_COLS; i += 1) {
			let fSum = 0;
			for (const a of [0.25, 0.75]) {
				const cosT = c0 + a * (c1 - c0);
				const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
				for (const b of [0.25, 0.75]) {
					const phi = (i + b) * dPhi;
					const x = sinT * Math.cos(phi);
					const y = sinT * Math.sin(phi);
					const dir: Vec3 = [
						x * tangent[0] + y * bitangent[0] + cosT * axis[0],
						x * tangent[1] + y * bitangent[1] + cosT * axis[1],
						x * tangent[2] + y * bitangent[2] + cosT * axis[2],
					];
					fSum += pointDirectionalFactor(light, dir);
				}
			}
			const cell = j * TYPE_C_COLS + i;
			omega[cell] = dPhi * (c0 - c1);
			mass[cell] = (fSum / 4) * omega[cell]!;
			if (!Number.isFinite(mass[cell]!)) mass[cell] = 0;
			totalMass += mass[cell]!;
		}
	}

	const cdf = new Float64Array(n);
	let running = 0;
	for (let k = 0; k < n; k += 1) {
		cdf[k] = totalMass > 0 ? (running += mass[k]!) / totalMass : (k + 1) / n;
	}
	return {
		cosMin,
		omegaDomain,
		rows: TYPE_C_ROWS,
		cols: TYPE_C_COLS,
		uniformShare: totalMass > 0 ? TYPE_C_UNIFORM_SHARE : 1,
		totalMass,
		mass,
		omega,
		cdf,
		axis,
		tangent,
		bitangent,
	};
}

const POINT_PROPOSALS = new WeakMap<AdmittedForwardSource, PointProposalTable | null>();

function pointProposalFor(
	source: Extract<AdmittedForwardSource, { kind: 'point' }>,
): PointProposalTable | null {
	const cached = POINT_PROPOSALS.get(source);
	if (cached !== undefined) return cached;
	const proposal = source.light.profile ? buildPointProposalTable(source.light) : null;
	POINT_PROPOSALS.set(source, proposal);
	return proposal;
}

export type ForwardEmissionSample = {
	readonly origin: Vec3;
	readonly direction: Vec3;
	readonly scoreRgb: Rgb;
	/** Independent scalar emission power (null when no explicit scalar power was declared). */
	readonly scorePower: number | null;
	readonly pdfPosition: number;
	readonly pdfDirection: number;
	readonly deltaPosition: boolean;
	readonly deltaDirection: boolean;
	readonly shadow: boolean;
	readonly cloud: boolean;
	readonly isDistant: boolean;
	readonly pointDistanceFalloffLight: Extract<DiffuseLight, { kind: 'point' }> | null;
	/** Conditional base/mixture launch PDFs when a launch guide was bound. */
	readonly launchTrace?: LaunchTrace;
};

export type GuidedForwardEmissionUniforms = {
	readonly pos1: number;
	readonly pos2: number;
	readonly dir1: number;
	readonly dir2: number;
	readonly choice: number;
	/** Independent `launch-fallback` slot, never `proposal-choice`. */
	readonly fallback: number;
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

type SkyTargetFace = {
	readonly center: Vec3;
	readonly u: Vec3;
	readonly v: Vec3;
	readonly normal: Vec3;
	readonly area: number;
};

const BOX_FACE_AXES: readonly {
	readonly name: string;
	readonly axis: 0 | 1 | 2;
	readonly sign: 1 | -1;
	readonly uAxis: 0 | 1 | 2;
	readonly vAxis: 0 | 1 | 2;
}[] = [
	{ name: 'px', axis: 0, sign: 1, uAxis: 1, vAxis: 2 },
	{ name: 'nx', axis: 0, sign: -1, uAxis: 1, vAxis: 2 },
	{ name: 'py', axis: 1, sign: 1, uAxis: 0, vAxis: 2 },
	{ name: 'ny', axis: 1, sign: -1, uAxis: 0, vAxis: 2 },
	{ name: 'pz', axis: 2, sign: 1, uAxis: 0, vAxis: 1 },
	{ name: 'nz', axis: 2, sign: -1, uAxis: 0, vAxis: 1 },
];

function skyGuideFaces(guide: SkyCasterGuide): readonly SkyTargetFace[] {
	const faces: SkyTargetFace[] = [];
	for (const box of guide.boxes) {
		const min = box.min;
		const max = box.max;
		for (const spec of BOX_FACE_AXES) {
			const a = spec.axis;
			const uA = spec.uAxis;
			const vA = spec.vAxis;
			const center: Vec3 = [
				0.5 * (min[0] + max[0]),
				0.5 * (min[1] + max[1]),
				0.5 * (min[2] + max[2]),
			];
			const c: [number, number, number] = [center[0], center[1], center[2]];
			c[a] = spec.sign > 0 ? max[a]! : min[a]!;
			const u: [number, number, number] = [0, 0, 0];
			const v: [number, number, number] = [0, 0, 0];
			const normal: [number, number, number] = [0, 0, 0];
			u[uA] = 0.5 * (max[uA]! - min[uA]!);
			v[vA] = 0.5 * (max[vA]! - min[vA]!);
			normal[a] = spec.sign;
			// A flat box's edge faces have no area: they are never chosen, so they
			// must not count towards the density of a crossing line either.
			const area = 4 * u[uA]! * v[vA]!;
			if (area > 0) faces.push({ center: c, u, v, normal, area });
		}
	}
	return faces;
}

const SKY_GUIDE_GEOMETRY = new WeakMap<SkyCasterGuide, ReturnType<typeof buildSkyGuideGeometry>>();

function skyGuideGeometry(guide: SkyCasterGuide) {
	const cached = SKY_GUIDE_GEOMETRY.get(guide);
	if (cached) return cached;
	const built = buildSkyGuideGeometry(guide);
	SKY_GUIDE_GEOMETRY.set(guide, built);
	return built;
}

function buildSkyGuideGeometry(guide: SkyCasterGuide) {
	const faces = skyGuideFaces(guide).map((face) => ({
		...face,
		uLengthSq: dot3(face.u, face.u),
		vLengthSq: dot3(face.v, face.v),
	}));
	const projectedWeights = new Float64Array(faces.length);
	return {
		faces,
		projectedWeights,
		projectedTotal(lightDirection: Vec3): number {
			let total = 0;
			for (let i = 0; i < faces.length; i += 1) {
				const face = faces[i]!;
				const weight = face.area * Math.max(0, dot3(face.normal, lightDirection));
				projectedWeights[i] = weight;
				total += weight;
			}
			return total;
		},
		/** Number of sky-side entry faces whose plane the ray line crosses inside the face. */
		countFaces(origin: Vec3, lightDirection: Vec3): number {
			let count = 0;
			for (const face of faces) {
				const cos = dot3(face.normal, lightDirection);
				if (!(cos > 1e-12)) continue;
				const numerator = dot3(face.normal, [
					origin[0] - face.center[0],
					origin[1] - face.center[1],
					origin[2] - face.center[2],
				]);
				const t = numerator / cos;
				if (!(t > 0)) continue;
				const p: Vec3 = [
					origin[0] - t * lightDirection[0],
					origin[1] - t * lightDirection[1],
					origin[2] - t * lightDirection[2],
				];
				const du = dot3(
					[p[0] - face.center[0], p[1] - face.center[1], p[2] - face.center[2]],
					face.u,
				);
				const dv = dot3(
					[p[0] - face.center[0], p[1] - face.center[1], p[2] - face.center[2]],
					face.v,
				);
				if (
					Math.abs(du) <= face.uLengthSq * (1 + 1e-9) &&
					Math.abs(dv) <= face.vLengthSq * (1 + 1e-9)
				)
					count += 1;
			}
			return count;
		},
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
	skyGuide: SkyCasterGuide | null = null,
	guideChoice?: number,
): ForwardEmissionSample {
	if (source.kind === 'rect' || source.kind === 'disc') {
		const normal = emitterNormal(source.emitter);
		const area = emitterArea(source.emitter);
		const pt = emitterPoint(source.emitter, uPos1, uPos2);
		const { direction, cos } = sampleCosineHemisphere(normal, uDir1, uDir2);
		const factor = Math.PI * area;
		return freezeContract({
			origin: [
				pt[0] + EMITTER_OFFSET * normal[0],
				pt[1] + EMITTER_OFFSET * normal[1],
				pt[2] + EMITTER_OFFSET * normal[2],
			],
			direction,
			scoreRgb: [
				source.radiance[0] * factor,
				source.radiance[1] * factor,
				source.radiance[2] * factor,
			],
			scorePower: source.radiancePower !== null ? source.radiancePower * factor : null,
			pdfPosition: 1 / area,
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
		const proposal = pointProposalFor(source);
		let direction: Vec3;
		let pdfDirection: number;
		if (proposal) {
			const sampled = samplePointProposal(proposal, uChoice, uDir1, uDir2);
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
			scorePower: source.intensityPower !== null ? source.intensityPower * scale : null,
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
				scorePower: source.irradiancePower !== null ? source.irradiancePower * launch.area : null,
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
		const { radiance, radiancePower, omega } = distantRadiometry(source);
		const omegaDir = coneDirection(source.cone, uDir1, uDir2);
		const launch = sampleApertureLaunch(aperture, omegaDir, uPos1, uPos2);
		const invPdf = omega * launch.area;
		return freezeContract({
			origin: launch.origin,
			direction: launch.direction,
			scoreRgb: [radiance[0] * invPdf, radiance[1] * invPdf, radiance[2] * invPdf],
			scorePower: radiancePower !== null ? radiancePower * invPdf : null,
			pdfPosition: launch.pdfPerp,
			pdfDirection: 1 / omega,
			deltaPosition: false,
			deltaDirection: false,
			shadow: true,
			cloud: source.cloud,
			isDistant: true,
			pointDistanceFalloffLight: null,
		});
	}

	if (source.kind === 'sky') {
		const s = skySamplerFor(source).sample(uChoice, uDir1, uDir2);
		const rad = evaluateForwardSkyField(source.field, s.direction);
		if (!skyGuide || skyGuide.boxes.length === 0) {
			const launch = sampleApertureLaunch(aperture, s.direction, uPos1, uPos2);
			const invPdf = s.pdf > 0 ? launch.area / s.pdf : 0;
			return freezeContract({
				origin: launch.origin,
				direction: launch.direction,
				scoreRgb: [rad.radiance[0] * invPdf, rad.radiance[1] * invPdf, rad.radiance[2] * invPdf],
				scorePower: rad.radiancePower !== null ? Math.max(0, rad.radiancePower) * invPdf : null,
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
		// Defensive caster-guided aperture mixture (A7, ADR §6): a base share of
		// the unguided sky-aperture proposal plus a target component sampling a
		// point on a sky-side caster-bounds face. Both draw the sky direction from
		// the same sampler; the mixture density is exact in
		// (perpendicular aperture area, solid angle), so the weight is unbiased.
		const guide = skyGuideGeometry(skyGuide);
		const baseShare = skyGuide.baseShare;
		const targetShare = 1 - baseShare;
		const choice = guideChoice ?? 0.5;
		const projectedTotal = guide.projectedTotal(s.direction);
		if (choice < baseShare || projectedTotal <= 0) {
			const launch = sampleApertureLaunch(aperture, s.direction, uPos1, uPos2);
			const count = guide.countFaces(launch.origin, s.direction);
			const targetDensity = projectedTotal > 0 ? count / projectedTotal : 0;
			const conditionalPositionPdf = baseShare * (1 / aperture.area) + targetShare * targetDensity;
			const invPdf =
				conditionalPositionPdf > 0 && s.pdf > 0 ? 1 / (s.pdf * conditionalPositionPdf) : 0;
			return freezeContract({
				origin: launch.origin,
				direction: launch.direction,
				scoreRgb: [rad.radiance[0] * invPdf, rad.radiance[1] * invPdf, rad.radiance[2] * invPdf],
				scorePower: rad.radiancePower !== null ? Math.max(0, rad.radiancePower) * invPdf : null,
				pdfPosition: conditionalPositionPdf,
				pdfDirection: s.pdf,
				deltaPosition: false,
				deltaDirection: false,
				shadow: true,
				cloud: false,
				isDistant: true,
				pointDistanceFalloffLight: null,
			});
		}
		// Conditional residual picks the sky-side face with projected-area weight:
		// P(face j | d) = A_j max(0, n_j·d) / Z(d). Sampling a point uniformly on
		// that face gives density count(u,d) / Z(d) in the aperture plane (one
		// preimage per crossed caster box face, summed for overlaps).
		const faceBudget = (choice - baseShare) / targetShare;
		let chosen = -1;
		let remaining = faceBudget * projectedTotal;
		for (let i = 0; i < guide.faces.length; i += 1) {
			const weight = guide.projectedWeights[i]!;
			if (weight <= 0) continue;
			if (remaining < weight) {
				chosen = i;
				break;
			}
			remaining -= weight;
		}
		if (chosen < 0) {
			for (let i = guide.faces.length - 1; i >= 0; i -= 1) {
				if (guide.projectedWeights[i]! > 0) {
					chosen = i;
					break;
				}
			}
		}
		const face = guide.faces[chosen]!;
		const q: Vec3 = [
			face.center[0] + (2 * uPos1 - 1) * face.u[0] + (2 * uPos2 - 1) * face.v[0],
			face.center[1] + (2 * uPos1 - 1) * face.u[1] + (2 * uPos2 - 1) * face.v[1],
			face.center[2] + (2 * uPos1 - 1) * face.u[2] + (2 * uPos2 - 1) * face.v[2],
		];
		// Launch far enough along +d that the origin lies outside the enclosing
		// sphere for every caster bounds point, preserving the exact ray line.
		const launchDistance = aperture.launchDistance + aperture.halfDiagonal;
		const origin: Vec3 = [
			q[0] + s.direction[0] * launchDistance,
			q[1] + s.direction[1] * launchDistance,
			q[2] + s.direction[2] * launchDistance,
		];
		const count = guide.countFaces(origin, s.direction);
		const targetDensity = projectedTotal > 0 ? count / projectedTotal : 0;
		const conditionalPositionPdf = baseShare * (1 / aperture.area) + targetShare * targetDensity;
		const invPdf =
			conditionalPositionPdf > 0 && s.pdf > 0 ? 1 / (s.pdf * conditionalPositionPdf) : 0;
		return freezeContract({
			origin,
			direction: [-s.direction[0], -s.direction[1], -s.direction[2]],
			scoreRgb: [rad.radiance[0] * invPdf, rad.radiance[1] * invPdf, rad.radiance[2] * invPdf],
			scorePower: rad.radiancePower !== null ? Math.max(0, rad.radiancePower) * invPdf : null,
			pdfPosition: conditionalPositionPdf,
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
	const derived = emissiveDerivedFor(source);
	let lo = 0;
	let hi = derived.cdf.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (derived.cdf[mid]! <= uChoice) lo = mid + 1;
		else hi = mid;
	}
	const tri = source.triangles[lo]!;
	const pTri = derived.probabilities[lo]!;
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
		scorePower:
			derived.hasIndependentPower && tri.radiancePower !== undefined
				? tri.radiancePower * factor
				: null,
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

/**
 * Sample one forward launch through a registered defensive launch guide.
 * The returned score rescales the physical numerator by `p(v|u)/q(v|u)` and
 * carries the immutable conditional PDFs in `launchTrace` for pilots/audits.
 * Refuses unsupported delta measures or numerically invalid mixtures instead
 * of dropping the root.
 */
export function sampleForwardEmissionWithGuide(
	source: AdmittedForwardSource,
	aperture: SceneAperture,
	uniforms: GuidedForwardEmissionUniforms,
	guide: LaunchGuide,
): ForwardEmissionSample {
	if (!isRegisteredLaunchGuide(guide))
		throw new Error('unregistered-launch-guide: Guided emission requires a registered guide.');
	const baseSampleFor = (u: GuidedLaunchUniforms) => {
		const sample = sampleForwardEmission(
			source,
			aperture,
			u.pos1,
			u.pos2,
			u.dir1,
			u.dir2,
			u.choice,
		);
		return {
			origin: sample.origin,
			direction: sample.direction,
			pdfPosition: sample.pdfPosition,
			pdfDirection: sample.pdfDirection,
			deltaPosition: sample.deltaPosition,
			deltaDirection: sample.deltaDirection,
		};
	};
	let guidedBase: Parameters<typeof sampleGuidedLaunch>[0]['base'];
	if (source.kind === 'distant' || source.kind === 'sky') {
		const center = aperture.center;
		const radius = aperture.radius;
		const launchDistance = aperture.launchDistance;
		const planePdf = 1 / (Math.PI * radius * radius);
		guidedBase = {
			kind: 'distant',
			aperture: { center, radius, launchDistance },
			sampleBase: baseSampleFor,
			evaluatePositionPdf(omega, origin) {
				const dx = origin[0] - center[0];
				const dy = origin[1] - center[1];
				const dz = origin[2] - center[2];
				const along = dx * omega[0] + dy * omega[1] + dz * omega[2];
				if (Math.abs(along - launchDistance) > 1e-7 * Math.max(1, launchDistance)) return 0;
				const px = dx - along * omega[0];
				const py = dy - along * omega[1];
				const pz = dz - along * omega[2];
				const radial = Math.hypot(px, py, pz);
				return radial <= radius + 1e-9 * Math.max(1, radius) ? planePdf : 0;
			},
		};
	} else if (source.kind === 'point' || source.kind === 'rect' || source.kind === 'disc') {
		// Area emitters keep their base surface point; only the direction is guided,
		// against the emitter's cosine-hemisphere density.
		const localSource = source;
		guidedBase = {
			kind: 'local',
			sampleBase: baseSampleFor,
			evaluateDirectionPdf(_origin, direction) {
				return evaluateForwardDirectionPdf(localSource, direction);
			},
		};
	} else {
		throw new Error(
			'unsupported-launch-guide-source: Launch guides are not defined for emissive mesh sources.',
		);
	}
	const base = sampleForwardEmission(
		source,
		aperture,
		uniforms.pos1,
		uniforms.pos2,
		uniforms.dir1,
		uniforms.dir2,
		uniforms.choice,
	);
	const guided = sampleGuidedLaunch({
		guide,
		uniforms: {
			pos1: uniforms.pos1,
			pos2: uniforms.pos2,
			dir1: uniforms.dir1,
			dir2: uniforms.dir2,
			choice: uniforms.choice,
			fallback: uniforms.fallback,
		},
		base: guidedBase,
	});
	if (!guided.ok) throw new Error(`guided-launch-refused (${guided.reason}): ${guided.message}`);
	const guidedDirection: Vec3 = [guided.direction[0], guided.direction[1], guided.direction[2]];
	let scoreRgb: [number, number, number];
	let scorePower: number | null;
	if (source.kind === 'point') {
		// A local target launch changes the direction, so the directional profile
		// or cone factor must be evaluated at the returned direction, not at the
		// base draw's direction.
		const { light } = source;
		const dirFactor = pointDirectionalFactor(light, guidedDirection);
		const factor = guided.pdfDirection > 0 ? dirFactor / guided.pdfDirection : 0;
		scoreRgb = [
			light.intensity[0] * factor,
			light.intensity[1] * factor,
			light.intensity[2] * factor,
		];
		scorePower = source.intensityPower !== null ? source.intensityPower * factor : null;
	} else if (source.kind === 'rect' || source.kind === 'disc') {
		// L · cos⁺(ω) / (p₀ · q(ω)): directions behind the emitter close at zero.
		const cos = Math.max(0, dot3(guidedDirection, emitterNormal(source.emitter)));
		const density = guided.pdfPosition * guided.pdfDirection;
		const factor = density > 0 ? cos / density : 0;
		scoreRgb = [
			source.radiance[0] * factor,
			source.radiance[1] * factor,
			source.radiance[2] * factor,
		];
		scorePower = source.radiancePower !== null ? source.radiancePower * factor : null;
	} else {
		// Distant and sky target launches keep the base direction and radiance;
		// only the aperture position density changes.
		const scale = guidedScoreScale(guided.trace);
		scoreRgb = [base.scoreRgb[0] * scale, base.scoreRgb[1] * scale, base.scoreRgb[2] * scale];
		scorePower = base.scorePower !== null ? base.scorePower * scale : null;
	}
	return freezeContract({
		origin: [guided.origin[0], guided.origin[1], guided.origin[2]],
		direction: guidedDirection,
		scoreRgb,
		scorePower,
		pdfPosition: guided.pdfPosition,
		pdfDirection: guided.pdfDirection,
		deltaPosition: guided.deltaPosition,
		deltaDirection: guided.deltaDirection,
		shadow: base.shadow,
		cloud: base.cloud,
		isDistant: base.isDistant,
		pointDistanceFalloffLight: base.pointDistanceFalloffLight,
		launchTrace: guided.trace,
	});
}

/** Evaluable directional PDF `p_ω(direction)` for any admitted source family. */
export function evaluateForwardDirectionPdf(
	source: AdmittedForwardSource,
	direction: Vec3,
): number {
	if (source.kind === 'rect' || source.kind === 'disc') {
		const cos = dot3(direction, emitterNormal(source.emitter));
		return cos > 0 ? cos / Math.PI : 0;
	}
	if (source.kind === 'point') {
		const proposal = pointProposalFor(source);
		if (proposal) return evaluatePointProposalPdf(proposal, direction);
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
		const omega = coneSolidAngle(source.cone.angularRadius);
		const sourceDir: Vec3 = [-direction[0], -direction[1], -direction[2]];
		const cos = dot3(sourceDir, source.cone.direction);
		return 1 - cos <= omega / (2 * Math.PI) ? 1 / omega : 0;
	}
	if (source.kind === 'sky') {
		const sourceDir: Vec3 = [-direction[0], -direction[1], -direction[2]];
		return skySamplerFor(source).pdf(sourceDir);
	}
	return 0;
}

type SkyGrid = Extract<ForwardSkyField, { kind: 'lat-long-grid' }>;
type SkySample = { readonly radiance: Rgb; readonly radiancePower: number | null };
function skyFieldCellOf(field: SkyGrid, d: Vec3): number {
	const theta = Math.acos(Math.min(1, Math.max(-1, d[1])));
	let phi = Math.atan2(d[2], d[0]);
	if (phi < 0) phi += 2 * Math.PI;
	const j = Math.min(field.rows - 1, Math.floor((theta / Math.PI) * field.rows));
	const i = Math.min(field.columns - 1, Math.floor(phi / ((2 * Math.PI) / field.columns)));
	return j * field.columns + i;
}

export function evaluateForwardSkyField(field: ForwardSkyField, direction: Vec3): SkySample {
	if (field.kind === 'uniform') {
		return {
			radiance: [field.radiance[0], field.radiance[1], field.radiance[2]],
			radiancePower: field.radiancePower ?? null,
		};
	}
	const cell = skyFieldCellOf(field, direction);
	const idx = cell * 3;
	return {
		radiance: [field.rgb[idx]!, field.rgb[idx + 1]!, field.rgb[idx + 2]!],
		radiancePower: field.power ? field.power[cell]! : null,
	};
}

const SKY_SAMPLERS = new WeakMap<AdmittedForwardSource, SkySampler>();

function skySamplerFor(source: Extract<AdmittedForwardSource, { kind: 'sky' }>): SkySampler {
	const cached = SKY_SAMPLERS.get(source);
	if (cached) return cached;
	const sampler = createSkySampler((d) => evaluateForwardSkyField(source.field, d).radiance);
	SKY_SAMPLERS.set(source, sampler);
	return sampler;
}

type EmissiveDerived = {
	readonly cdf: Float64Array;
	readonly probabilities: Float64Array;
	readonly hasIndependentPower: boolean;
};
const EMISSIVE_DERIVED = new WeakMap<AdmittedForwardSource, EmissiveDerived>();

function emissiveDerivedFor(
	source: Extract<AdmittedForwardSource, { kind: 'emissive-mesh' }>,
): EmissiveDerived {
	const cached = EMISSIVE_DERIVED.get(source);
	if (cached) return cached;
	const tris = source.triangles;
	const weights = new Float64Array(tris.length);
	let totalWeight = 0;
	for (let i = 0; i < tris.length; i += 1) {
		const t = tris[i]!;
		const powerWeight = t.radiancePower ?? lum(t.radiance);
		const w = t.area * Math.max(1e-12, powerWeight);
		weights[i] = w;
		totalWeight += w;
	}
	const probabilities = new Float64Array(tris.length);
	const cdf = new Float64Array(tris.length);
	let running = 0;
	for (let i = 0; i < tris.length; i += 1) {
		probabilities[i] = totalWeight > 0 ? weights[i]! / totalWeight : 0;
		cdf[i] = running += probabilities[i]!;
	}
	const derived: EmissiveDerived = {
		cdf,
		probabilities,
		hasIndependentPower:
			tris.length > 0 && tris.every((triangle) => triangle.radiancePower !== undefined),
	};
	EMISSIVE_DERIVED.set(source, derived);
	return derived;
}

function distantRadiometry(source: Extract<AdmittedForwardSource, { kind: 'distant' }>): {
	readonly radiance: Rgb;
	readonly radiancePower: number | null;
	readonly omega: number;
} {
	const a = source.cone.angularRadius;
	const omega = coneSolidAngle(a);
	const sinA = Math.sin(a);
	const denom = source.calibration === 'exact-normal-irradiance' ? Math.PI * sinA * sinA : omega;
	return {
		radiance: [
			source.irradiance[0] / denom,
			source.irradiance[1] / denom,
			source.irradiance[2] / denom,
		],
		radiancePower: source.irradiancePower !== null ? source.irradiancePower / denom : null,
		omega,
	};
}
