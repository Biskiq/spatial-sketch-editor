/**
 * C1 · TSL realization of the `solid-wood/v1` parameter evaluator.
 *
 * Lowers the exact same finite mathematical operations as `solid-wood-eval.ts`
 * into Three r187 TSL nodes for `MaterialStore`. Constructs no materials; shares
 * the relief and filtering constants with the CPU evaluator.
 */
import type { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
	abs,
	cameraViewMatrix,
	clamp,
	cross,
	dFdx,
	dFdy,
	dot,
	float,
	floor,
	length,
	max,
	mix,
	modelViewMatrix,
	modelWorldMatrix,
	normalLocal,
	normalWorld,
	positionLocal,
	positionWorld,
	select,
	smoothstep,
	sqrt,
	transformNormalToView,
	uv,
	vec3,
} from 'three/tsl';
import type { SolidWoodMaterialPlan } from './material-descriptor';
import {
	wrapPeriodicCoordTsl,
	valueNoise3DGradTsl,
	filteredRingPulseTsl,
	octaveAttenTsl,
	filteredRingDerivativeTsl,
} from './solid-wood-tsl-noise';

// TSL fluent node type is intentionally broad; descriptor types are checked at the boundary.
type TslNode = any;
type Vec3Num = readonly [number, number, number];

export type SolidWoodChannel = 'unlit-color' | 'ring' | 'roughness' | 'tangent' | 'normal';
export type SolidWoodBuildOptions = {
	readonly filterMode?: 'filtered' | 'unfiltered';
};

function safeNormalizeTsl(v: TslNode): TslNode {
	return v.div(length(v).max(1e-8));
}

function mulInvBasis(inv: SolidWoodMaterialPlan['invBasis'], v: TslNode): TslNode {
	return vec3(
		v.x.mul(inv[0]).add(v.y.mul(inv[3])).add(v.z.mul(inv[6])),
		v.x.mul(inv[1]).add(v.y.mul(inv[4])).add(v.z.mul(inv[7])),
		v.x.mul(inv[2]).add(v.y.mul(inv[5])).add(v.z.mul(inv[8])),
	);
}

function mulInvBasisTranspose(inv: SolidWoodMaterialPlan['invBasis'], v: TslNode): TslNode {
	return vec3(
		v.x.mul(inv[0]).add(v.y.mul(inv[1])).add(v.z.mul(inv[2])),
		v.x.mul(inv[3]).add(v.y.mul(inv[4])).add(v.z.mul(inv[5])),
		v.x.mul(inv[6]).add(v.y.mul(inv[7])).add(v.z.mul(inv[8])),
	);
}

/** Invert column-major `invBasis` to recover forward `[radial, tangential]` stock axes. */
export function forwardRadialTangential(inv: SolidWoodMaterialPlan['invBasis']) {
	const r0: Vec3Num = [inv[0], inv[3], inv[6]];
	const r1: Vec3Num = [inv[1], inv[4], inv[7]];
	const r2: Vec3Num = [inv[2], inv[5], inv[8]];
	const cr = (a: Vec3Num, b: Vec3Num): Vec3Num => [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	];
	const c12 = cr(r1, r2);
	const c20 = cr(r2, r0);
	const det = r0[0] * c12[0] + r0[1] * c12[1] + r0[2] * c12[2];
	const invDet = Math.abs(det) > 1e-12 ? 1 / det : 1;
	return {
		radial: [c12[0] * invDet, c12[1] * invDet, c12[2] * invDet],
		tangential: [c20[0] * invDet, c20[1] * invDet, c20[2] * invDet],
	};
}

function axisBevelTsl(
	posCoord: TslNode,
	normalCoord: TslNode,
	halfExtent: number,
	radius: number,
): TslNode {
	const dist = max(0, float(halfExtent).sub(abs(posCoord)));
	const perp = float(1).sub(smoothstep(0.75, 0.95, abs(normalCoord)));
	const falloff = float(1).sub(smoothstep(0, radius, dist));
	const weight = perp.mul(falloff);
	const sgn = (select as TslNode)(posCoord.greaterThanEqual(0), float(1), float(-1));
	return weight.mul(sgn);
}

/** Shape-bevelled unit normal in component-local metric space, or null when no shape bevel applies. */
function bevelledLocalNormalTsl(
	plan: MaterialFrameTslPlan,
	pLocalScaled: TslNode,
	nLocalScaled: TslNode,
): TslNode | null {
	const shape = plan.bevelShape;
	const r = plan.bevelRadiusMeters;
	if (shape === undefined || !(r > 0)) return null;
	let delta: TslNode;
	if (shape.kind === 'box') {
		const c = shape.center ?? [0, 0, 0];
		delta = vec3(
			axisBevelTsl(pLocalScaled.x.sub(c[0]), nLocalScaled.x, shape.halfExtents[0], r),
			axisBevelTsl(pLocalScaled.y.sub(c[1]), nLocalScaled.y, shape.halfExtents[1], r),
			axisBevelTsl(pLocalScaled.z.sub(c[2]), nLocalScaled.z, shape.halfExtents[2], r),
		);
	} else {
		const wY = axisBevelTsl(pLocalScaled.y, nLocalScaled.y, shape.halfHeightMeters, r);
		const rXY = sqrt(pLocalScaled.x.mul(pLocalScaled.x).add(pLocalScaled.z.mul(pLocalScaled.z)));
		const dRad = max(0, float(shape.radiusMeters).sub(rXY));
		const onCap = smoothstep(0.6, 0.9, abs(nLocalScaled.y));
		const wRad = (select as TslNode)(
			rXY.greaterThan(1e-5),
			onCap.mul(float(1).sub(smoothstep(0, r, dRad))),
			float(0),
		);
		const invR = float(1).div(rXY.max(1e-5));
		delta = vec3(pLocalScaled.x.mul(invR).mul(wRad), wY, pLocalScaled.z.mul(invR).mul(wRad));
	}
	return safeNormalizeTsl(nLocalScaled.add(delta));
}

/** Squared length of row `row` of `invBasis` projected off `n` (∇q_row in the tangent plane). */
function projectedRowSqTsl(
	inv: SolidWoodMaterialPlan['invBasis'],
	row: 0 | 1 | 2,
	n: TslNode,
): TslNode {
	const g = vec3(inv[row], inv[row + 3], inv[row + 6]);
	const d = dot(g, n);
	return float(g.x.mul(g.x).add(g.y.mul(g.y)).add(g.z.mul(g.z))).sub(d.mul(d));
}

/** The frame fields a TSL stock-coordinate evaluation needs (C1, shared by C2). */
export type MaterialFrameTslPlan = Pick<
	SolidWoodMaterialPlan,
	| 'space'
	| 'metricScale'
	| 'originMeters'
	| 'invBasis'
	| 'fibreUnit'
	| 'tangentMode'
	| 'coordinateMode'
	| 'chainageSign'
	| 'bevelShape'
	| 'bevelRadiusMeters'
	| 'presentationDetailScale'
>;

/**
 * The fabrication tangent in evaluation space: the fibre (or circumferential)
 * direction projected into the surface, with a validity ramp that falls to
 * zero where the direction meets the surface head-on.
 */
export function frameTangentTsl(
	plan: MaterialFrameTslPlan,
	nE: TslNode,
	q: TslNode,
): { readonly tangentE: TslNode; readonly validity: TslNode } {
	const fallbackSeed = (select as TslNode)(abs(nE.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0));
	const fallbackTan = safeNormalizeTsl(cross(fallbackSeed, nE));
	let rawDir: TslNode = vec3(plan.fibreUnit[0], plan.fibreUnit[1], plan.fibreUnit[2]);
	if (plan.tangentMode === 'circumferential') {
		const { radial, tangential } = forwardRadialTangential(plan.invBasis);
		const rB = vec3(radial[0], radial[1], radial[2]);
		const tB = vec3(tangential[0], tangential[1], tangential[2]);
		const circ = rB.mul(q.y.negate()).add(tB.mul(q.x));
		rawDir = (select as TslNode)(
			length(circ).greaterThan(1e-6),
			safeNormalizeTsl(circ),
			vec3(0, 0, 0),
		);
	}
	const proj = rawDir.sub(nE.mul(dot(rawDir, nE)));
	const projLen = length(proj);
	const validity = plan.tangentMode === 'isotropic' ? float(0) : smoothstep(0.05, 0.35, projLen);
	const tangentE =
		plan.tangentMode === 'isotropic'
			? fallbackTan
			: (select as TslNode)(projLen.greaterThan(1e-4), proj.div(projLen.max(1e-8)), fallbackTan);

	return { tangentE, validity };
}

/**
 * Tangent, shaded normal and footprint roughness. All slope algebra runs in the
 * evaluation space (metric local, world, or developed Wall chart with normal +Z);
 * `toOutput` maps an evaluation-space direction into the space of `nOut`.
 */
function solidWoodTangentAndNormalTsl(
	plan: SolidWoodMaterialPlan,
	nE: TslNode,
	toOutput: (v: TslNode) => TslNode,
	q: TslNode,
	phaseFrac: TslNode,
	gradRhoQ: TslNode,
	wPhi: TslNode,
	poreAtten: TslNode,
	poreNoise: { readonly dx: TslNode; readonly dy: TslNode; readonly dz: TslNode },
	baseRoughness: TslNode,
	bevelledOutputNormal: TslNode,
	outputToView: (v: TslNode) => TslNode,
): {
	readonly roughness: TslNode;
	readonly normalView: TslNode;
	readonly tangentEval: TslNode;
	readonly tangentValidity: TslNode;
} {
	const { tangentE, validity: tanValidity } = frameTangentTsl(plan, nE, q);

	const ringAtten = float(1).sub(smoothstep(0.6, 1.8, wPhi));
	const gStr = plan.grainNormalStrength;
	const ringScale = gStr * plan.relief.ringRelief;
	const poreScale = gStr * plan.poreStrength * plan.relief.poreRelief;
	const ringDeriv: TslNode = ringAtten.mul(
		filteredRingDerivativeTsl(
			phaseFrac,
			plan.latewoodFraction,
			wPhi,
			plan.relief.ringDerivativeMinWidth,
		),
	);
	const gradHeightQ = vec3(
		ringDeriv.mul(gradRhoQ.x).mul(ringScale).sub(poreAtten.mul(poreNoise.dx).mul(poreScale)),
		ringDeriv.mul(gradRhoQ.y).mul(ringScale).sub(poreAtten.mul(poreNoise.dy).mul(poreScale)),
		ringDeriv
			.mul(gradRhoQ.z)
			.mul(ringScale)
			.sub(poreAtten.mul(poreNoise.dz).mul(poreScale * 0.1)),
	);
	const gradHeightE = mulInvBasisTranspose(plan.invBasis, gradHeightQ);
	const slopeRaw = gradHeightE.sub(nE.mul(dot(gradHeightE, nE)));
	const slopeLen = length(slopeRaw);
	const slopeE = slopeRaw.mul(float(plan.relief.slopeMax).div(max(slopeLen, plan.relief.slopeMax)));

	const hasRelief = gStr > 0;
	const outNormalView = safeNormalizeTsl(
		outputToView(hasRelief ? bevelledOutputNormal.sub(toOutput(slopeE)) : bevelledOutputNormal),
	);

	// Unresolved slope variance trace (basis-independent).
	const ringVar = float(1)
		.sub(ringAtten)
		.mul(ringScale * ringScale * plan.relief.ringDerivativeMeanSquare);
	const gRho = mulInvBasisTranspose(plan.invBasis, gradRhoQ);
	const gRhoN = dot(gRho, nE);
	const gRhoT2 = dot(gRho, gRho).sub(gRhoN.mul(gRhoN));
	const poreVar = float(1)
		.sub(poreAtten)
		.mul(poreScale * poreScale * plan.relief.noiseDerivativeVariance);
	const poreGeom = projectedRowSqTsl(plan.invBasis, 0, nE)
		.add(projectedRowSqTsl(plan.invBasis, 1, nE))
		.add(projectedRowSqTsl(plan.invBasis, 2, nE).mul(0.01));
	const trace = ringVar.mul(gRhoT2).add(poreVar.mul(poreGeom));
	const alphaBase = baseRoughness.mul(baseRoughness);
	const alphaEff = sqrt(clamp(alphaBase.mul(alphaBase).add(trace), 0, 1));
	const roughness = clamp(sqrt(alphaEff), 0.045, 1.0);

	return {
		roughness,
		normalView: outNormalView,
		tangentEval: toOutput(tangentE),
		tangentValidity: tanValidity,
	};
}

/**
 * Evaluation space of a material frame: the stock coordinate `q`, the
 * evaluation-space normal, and the maps from evaluation space to the output
 * space and from there to view space (normals and directions).
 */
export function frameEvaluationTsl(plan: MaterialFrameTslPlan) {
	const isWallDev = plan.coordinateMode === 'wall-development';
	const scaleVec = vec3(plan.metricScale[0], plan.metricScale[1], plan.metricScale[2]);
	const uv0 = uv() as TslNode;
	const pLocalScaled = (positionLocal as TslNode).mul(scaleVec);
	const nLocalScaled = safeNormalizeTsl((normalLocal as TslNode).div(scaleVec));
	const pEval = isWallDev
		? vec3(uv0.x.mul(scaleVec.x), uv0.y.mul(scaleVec.y), float(0))
		: plan.space === 'world'
			? positionWorld
			: pLocalScaled;
	const nWorld = safeNormalizeTsl(normalWorld as TslNode);
	const bevelLocal = isWallDev ? null : bevelledLocalNormalTsl(plan, pLocalScaled, nLocalScaled);
	const ident = (v: TslNode) => v;
	// Evaluation-space normal, the map from evaluation space to the output space, the
	// bevelled geometric normal in output space, and the output-to-view transform.
	let nE: TslNode;
	let toOutput: (v: TslNode) => TslNode = ident;
	let bevelledOutputNormal: TslNode;
	let outputToView: (v: TslNode) => TslNode;
	if (isWallDev) {
		// Developed chart: (chainage, height, 0) with normal +Z; J = [chainage, up, n].
		const chainage = safeNormalizeTsl(cross(nWorld, vec3(0, 1, 0))).mul(plan.chainageSign ?? 1);
		const up = vec3(0, 1, 0);
		nE = vec3(0, 0, 1);
		toOutput = (v) => chainage.mul(v.x).add(up.mul(v.y)).add(nWorld.mul(v.z));
		bevelledOutputNormal = nWorld;
		outputToView = (v) => (cameraViewMatrix as TslNode).transformDirection(v);
	} else if (plan.space === 'world') {
		nE = nWorld;
		// mat3(M)·(v / S) = R·v: rotate a local metric direction into world.
		bevelledOutputNormal =
			bevelLocal === null
				? nWorld
				: safeNormalizeTsl(
						(modelWorldMatrix as TslNode).transformDirection(bevelLocal.div(scaleVec)),
					);
		outputToView = (v) => (cameraViewMatrix as TslNode).transformDirection(v);
	} else {
		nE = nLocalScaled;
		bevelledOutputNormal = bevelLocal ?? nLocalScaled;
		outputToView = (v) => transformNormalToView(v.mul(scaleVec));
	}
	// A surface direction (not a normal) maps with the forward transform.
	const directionToView: (v: TslNode) => TslNode =
		isWallDev || plan.space === 'world'
			? outputToView
			: (v) => (modelViewMatrix as TslNode).transformDirection(v.div(scaleVec));

	const origin = vec3(plan.originMeters[0], plan.originMeters[1], plan.originMeters[2]);
	const qRaw = mulInvBasis(plan.invBasis, pEval.sub(origin));
	// X2 miniature variant: larger perceived fibre/ring size at smaller look-scale,
	// using the same C1 metric coordinate and field equations.
	const detailScale = plan.presentationDetailScale;
	const q = detailScale === undefined ? qRaw : qRaw.mul(detailScale);
	return {
		scaleVec,
		pLocalScaled,
		nE,
		toOutput,
		bevelledOutputNormal,
		outputToView,
		directionToView,
		q,
	};
}

export function buildSolidWoodGraph(
	plan: SolidWoodMaterialPlan,
	options?: SolidWoodBuildOptions,
): {
	readonly color: TslNode;
	readonly roughness: TslNode;
	readonly ring: TslNode;
	readonly normalView: TslNode;
	readonly tangentEval: TslNode;
	readonly tangentValidity: TslNode;
	readonly tangentView: TslNode;
} {
	const { nE, toOutput, bevelledOutputNormal, outputToView, directionToView, q } =
		frameEvaluationTsl(plan);
	const unfiltered = options?.filterMode === 'unfiltered';
	const dqdx = unfiltered ? vec3(0, 0, 0) : (dFdx(q) as TslNode);
	const dqdy = unfiltered ? vec3(0, 0, 0) : (dFdy(q) as TslNode);

	const wqA = sqrt(dqdx.x.mul(dqdx.x).add(dqdy.x.mul(dqdy.x)));
	const wqB = sqrt(dqdx.y.mul(dqdx.y).add(dqdy.y.mul(dqdy.y)));
	const wqC = sqrt(dqdx.z.mul(dqdx.z).add(dqdy.z.mul(dqdy.z)));

	const wf = plan.wobbleFrequency;
	const stretchInv = 1 / plan.fibreStretch;
	const offset = vec3(plan.noiseOffset[0], plan.noiseOffset[1], plan.noiseOffset[2]);

	const p1 = vec3(
		wrapPeriodicCoordTsl(q.x, wf, offset.x),
		wrapPeriodicCoordTsl(q.y, wf, offset.y),
		wrapPeriodicCoordTsl(q.z, wf * stretchInv, offset.z),
	);
	const w1Width = length(vec3(wqA.mul(wf), wqB.mul(wf), wqC.mul(wf * stretchInv)));
	const atten1 = octaveAttenTsl(1, w1Width);
	const n1 = valueNoise3DGradTsl(p1);

	const wf2 = wf * 2.13;
	const off2 = offset.mul(1.7);
	const p2 = vec3(
		wrapPeriodicCoordTsl(q.x, wf2, off2.x),
		wrapPeriodicCoordTsl(q.y, wf2, off2.y),
		wrapPeriodicCoordTsl(q.z, wf2 * stretchInv, off2.z),
	);
	const atten2 = octaveAttenTsl(1, w1Width.mul(2.13));
	const n2 = valueNoise3DGradTsl(p2);

	const amp = plan.ringWobbleMeters;
	const wobble = atten1
		.mul(n1.value.sub(0.5))
		.add(atten2.mul(n2.value.sub(0.5)).mul(0.45))
		.mul(amp);
	const gradWobbleQ = vec3(
		atten1
			.mul(n1.dx)
			.mul(wf)
			.add(atten2.mul(n2.dx).mul(wf2 * 0.45))
			.mul(amp),
		atten1
			.mul(n1.dy)
			.mul(wf)
			.add(atten2.mul(n2.dy).mul(wf2 * 0.45))
			.mul(amp),
		atten1
			.mul(n1.dz)
			.mul(wf * stretchInv)
			.add(atten2.mul(n2.dz).mul(wf2 * stretchInv * 0.45))
			.mul(amp),
	);

	const r = sqrt(q.x.mul(q.x).add(q.y.mul(q.y)).add(1e-10));
	const cosT = q.x.div(r);
	const sinT = q.y.div(r);
	const gradRQ = vec3(cosT, sinT, float(0));
	const invSpacing = 1 / plan.ringSpacingMeters;
	const phase = r.add(wobble).mul(invSpacing).add(plan.phaseOffset);
	const phaseFrac = phase.sub(floor(phase));
	const gradPhaseQ = vec3(
		gradRQ.x.add(gradWobbleQ.x).mul(invSpacing),
		gradRQ.y.add(gradWobbleQ.y).mul(invSpacing),
		gradWobbleQ.z.mul(invSpacing),
	);

	const dPhiDx = dot(gradPhaseQ, dqdx);
	const dPhiDy = dot(gradPhaseQ, dqdy);
	const wPhi = sqrt(dPhiDx.mul(dPhiDx).add(dPhiDy.mul(dPhiDy)));
	const ring = filteredRingPulseTsl(phaseFrac, plan.latewoodFraction, wPhi);

	// Pores & medullary rays.
	const poreWidth = length(vec3(wqA.mul(180), wqB.mul(180), wqC.mul(18)));
	const poreAtten = octaveAttenTsl(1, poreWidth);
	const pOff = offset.mul(3.1);
	const poreNoise = valueNoise3DGradTsl(
		vec3(
			wrapPeriodicCoordTsl(q.x, 180, pOff.x),
			wrapPeriodicCoordTsl(q.y, 180, pOff.y),
			wrapPeriodicCoordTsl(q.z, 18, pOff.z),
		),
	);
	const poreMask = mix(float(0.08), smoothstep(0.66, 0.86, poreNoise.value), poreAtten).mul(
		plan.poreStrength,
	);

	const rClamp = max(r, 0.01);
	const rayDx = sqrt(dqdx.x.mul(dqdx.x).add(dqdx.y.mul(dqdx.y)))
		.div(rClamp)
		.mul(28);
	const rayDy = sqrt(dqdy.x.mul(dqdy.x).add(dqdy.y.mul(dqdy.y)))
		.div(rClamp)
		.mul(28);
	const rayAtten = octaveAttenTsl(1, sqrt(rayDx.mul(rayDx).add(rayDy.mul(rayDy))));
	const rayNoise = valueNoise3DGradTsl(
		vec3(
			cosT.mul(28).add(offset.x),
			sinT.mul(28).add(offset.y),
			wrapPeriodicCoordTsl(q.z, 35, offset.z),
		),
	);
	const rayMask = mix(float(0.12), smoothstep(0.6, 0.85, rayNoise.value), rayAtten).mul(
		plan.rayStrength,
	);

	const ew = vec3(plan.earlywoodColor[0], plan.earlywoodColor[1], plan.earlywoodColor[2]);
	const lw = vec3(plan.latewoodColor[0], plan.latewoodColor[1], plan.latewoodColor[2]);
	const color = clamp(
		mix(ew, lw, ring)
			.mul(float(1).sub(poreMask.mul(0.35)).add(rayMask.mul(0.14)))
			.mul(1 + plan.colorShift),
		0,
		1,
	);
	const baseRoughness = clamp(
		mix(float(plan.roughness[0]), float(plan.roughness[1]), ring)
			.add(poreMask.mul(0.08))
			.add(plan.roughnessShift),
		0.045,
		1.0,
	);

	const gradRhoQ = vec3(gradRQ.x.add(gradWobbleQ.x), gradRQ.y.add(gradWobbleQ.y), gradWobbleQ.z);
	const tn = solidWoodTangentAndNormalTsl(
		plan,
		nE,
		toOutput,
		q,
		phaseFrac,
		gradRhoQ,
		wPhi,
		poreAtten,
		poreNoise,
		baseRoughness,
		bevelledOutputNormal,
		outputToView,
	);
	return { color, ring, ...tn, tangentView: safeNormalizeTsl(directionToView(tn.tangentEval)) };
}

export function applySolidWoodNodes(
	material: MeshStandardNodeMaterial,
	plan: SolidWoodMaterialPlan,
	options?: SolidWoodBuildOptions,
): void {
	const g = buildSolidWoodGraph(plan, options);
	material.colorNode = g.color;
	material.roughnessNode = g.roughness;
	material.normalNode = g.normalView;
	material.metalness = 0;
	material.userData.solidWoodProfile = plan.profile;
}

export function applySolidWoodChannelNodes(
	material: MeshBasicNodeMaterial,
	plan: SolidWoodMaterialPlan,
	channel: SolidWoodChannel,
	options?: SolidWoodBuildOptions,
): void {
	const g = buildSolidWoodGraph(plan, options);
	const byChannel: Record<SolidWoodChannel, TslNode> = {
		'unlit-color': g.color,
		ring: vec3(g.ring, g.ring, g.ring),
		roughness: vec3(g.roughness, g.roughness, g.roughness),
		tangent: g.tangentEval.mul(0.5).add(0.5),
		normal: g.normalView.mul(0.5).add(0.5),
	};
	material.colorNode = byChannel[channel];
}
