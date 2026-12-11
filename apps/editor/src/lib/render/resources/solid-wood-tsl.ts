/**
 * C1 · TSL realization of the `solid-wood/v1` parameter evaluator.
 *
 * Lowers the exact same finite mathematical operations as `solid-wood-eval.ts`
 * into Three r187 TSL nodes for `MaterialStore`. Constructs no materials and
 * imports only `three/tsl` and `./material-descriptor`.
 */
import type { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
	abs,
	atan,
	cameraViewMatrix,
	clamp,
	cross,
	dFdx,
	dFdy,
	dot,
	exp,
	float,
	floor,
	length,
	max,
	min,
	mix,
	normalLocal,
	normalView,
	normalWorld,
	positionLocal,
	positionWorld,
	select,
	sin,
	cos,
	smoothstep,
	sqrt,
	transformNormalToView,
	vec2,
	vec3,
} from 'three/tsl';
import type { SolidWoodMaterialPlan } from './material-descriptor';

// TSL fluent node type is intentionally broad; descriptor types are checked at the boundary.
type TslNode = any;

export type SolidWoodChannel = 'unlit-color' | 'ring' | 'roughness' | 'tangent' | 'normal';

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

function mod256Tsl(v: TslNode): TslNode {
	return v.sub(floor(v.mul(0.00390625)).mul(256));
}

function perm256Tsl(n: TslNode): TslNode {
	const x = mod256Tsl(n);
	return mod256Tsl(x.mul(34).add(1).mul(x).add(13));
}

function hash3DUnitTsl(ix: TslNode, iy: TslNode, iz: TslNode): TslNode {
	const p = perm256Tsl(perm256Tsl(perm256Tsl(ix).add(mod256Tsl(iy))).add(mod256Tsl(iz)));
	return p.mul(1 / 255);
}

function valueNoise3DGradTsl(p: TslNode): {
	readonly value: TslNode;
	readonly dx: TslNode;
	readonly dy: TslNode;
	readonly dz: TslNode;
} {
	const ix = floor(p.x);
	const iy = floor(p.y);
	const iz = floor(p.z);
	const fx = p.x.sub(ix);
	const fy = p.y.sub(iy);
	const fz = p.z.sub(iz);

	const sx = fx
		.mul(fx)
		.mul(fx)
		.mul(fx.mul(fx.mul(6).sub(15)).add(10));
	const sy = fy
		.mul(fy)
		.mul(fy)
		.mul(fy.mul(fy.mul(6).sub(15)).add(10));
	const sz = fz
		.mul(fz)
		.mul(fz)
		.mul(fz.mul(fz.mul(6).sub(15)).add(10));

	const dsx = fx.mul(fx).mul(30).mul(fx.sub(1)).mul(fx.sub(1));
	const dsy = fy.mul(fy).mul(30).mul(fy.sub(1)).mul(fy.sub(1));
	const dsz = fz.mul(fz).mul(30).mul(fz.sub(1)).mul(fz.sub(1));

	const c000 = hash3DUnitTsl(ix, iy, iz);
	const c100 = hash3DUnitTsl(ix.add(1), iy, iz);
	const c010 = hash3DUnitTsl(ix, iy.add(1), iz);
	const c110 = hash3DUnitTsl(ix.add(1), iy.add(1), iz);
	const c001 = hash3DUnitTsl(ix, iy, iz.add(1));
	const c101 = hash3DUnitTsl(ix.add(1), iy, iz.add(1));
	const c011 = hash3DUnitTsl(ix, iy.add(1), iz.add(1));
	const c111 = hash3DUnitTsl(ix.add(1), iy.add(1), iz.add(1));

	const k0 = c000;
	const k1 = c100.sub(c000);
	const k2 = c010.sub(c000);
	const k3 = c001.sub(c000);
	const k4 = c110.sub(c010).sub(c100).add(c000);
	const k5 = c101.sub(c001).sub(c100).add(c000);
	const k6 = c011.sub(c001).sub(c010).add(c000);
	const k7 = c111.sub(c011).sub(c101).sub(c110).add(c100).add(c010).add(c001).sub(c000);

	const value = k0
		.add(k1.mul(sx))
		.add(k2.mul(sy))
		.add(k3.mul(sz))
		.add(k4.mul(sx).mul(sy))
		.add(k5.mul(sx).mul(sz))
		.add(k6.mul(sy).mul(sz))
		.add(k7.mul(sx).mul(sy).mul(sz));
	const dx = dsx.mul(k1.add(k4.mul(sy)).add(k5.mul(sz)).add(k7.mul(sy).mul(sz)));
	const dy = dsy.mul(k2.add(k4.mul(sx)).add(k6.mul(sz)).add(k7.mul(sx).mul(sz)));
	const dz = dsz.mul(k3.add(k5.mul(sx)).add(k6.mul(sy)).add(k7.mul(sx).mul(sy)));
	return { value, dx, dy, dz };
}

function ringTrapezoidConstants(latewoodFraction: number): {
	readonly f: number;
	readonly tr: number;
	readonly tp: number;
	readonly tf: number;
} {
	const f = Math.max(1e-4, Math.min(1 - 1e-4, latewoodFraction));
	const m = Math.min(f, 1 - f);
	const tr = Math.min(0.12, 0.45 * m);
	const tf = Math.min(0.05, 0.45 * m);
	const tp = f - 0.5 * (tr + tf);
	return { f, tr, tp, tf };
}

function ringPulsePointTsl(phase: TslNode, f: number, tr: number, tp: number, tf: number): TslNode {
	const u = phase.sub(floor(phase));
	const s1 = u.div(tr);
	const s3 = float(1).sub(u.sub(tr + tp).div(tf));
	return (select as TslNode)(
		u.lessThan(tr),
		s1,
		(select as TslNode)(
			u.lessThan(tr + tp),
			float(1),
			(select as TslNode)(u.lessThan(tr + tp + tf), s3, float(0)),
		),
	);
}

function ringPulseAntiderivativeTsl(
	x: TslNode,
	f: number,
	tr: number,
	tp: number,
	tf: number,
): TslNode {
	const n = floor(x);
	const u = x.sub(n);
	const i1 = u.mul(u).mul(0.5 / tr);
	const i2 = float(0.5 * tr).add(u.sub(tr));
	const d = u.sub(tr + tp);
	const i3 = float(0.5 * tr + tp)
		.add(d)
		.sub(d.mul(d).mul(0.5 / tf));
	const unit = (select as TslNode)(
		u.lessThan(tr),
		i1,
		(select as TslNode)(
			u.lessThan(tr + tp),
			i2,
			(select as TslNode)(u.lessThan(tr + tp + tf), i3, float(f)),
		),
	);
	return n.mul(f).add(unit);
}

function filteredRingPulseTsl(phase: TslNode, latewoodFraction: number, w: TslNode): TslNode {
	const { f, tr, tp, tf } = ringTrapezoidConstants(latewoodFraction);
	const wSafe = max(w, 1e-4);
	const box = ringPulseAntiderivativeTsl(phase.add(wSafe.mul(0.5)), f, tr, tp, tf)
		.sub(ringPulseAntiderivativeTsl(phase.sub(wSafe.mul(0.5)), f, tr, tp, tf))
		.div(wSafe);
	const pt = ringPulsePointTsl(phase, f, tr, tp, tf);
	const raw = (select as TslNode)(w.lessThanEqual(1e-4), pt, box);
	const nyquistBlend = smoothstep(1.0, 2.0, w);
	return mix(raw, float(f), nyquistBlend);
}

function octaveAttenTsl(freq: number, width: TslNode): TslNode {
	const fw = width.mul(freq);
	return exp(fw.mul(fw).mul(-1.6449340668));
}

function buildSolidWoodGraph(plan: SolidWoodMaterialPlan): {
	readonly color: TslNode;
	readonly roughness: TslNode;
	readonly ring: TslNode;
	readonly normalView: TslNode;
	readonly tangentEval: TslNode;
	readonly tangentValidity: TslNode;
} {
	const scaleVec = vec3(plan.metricScale[0], plan.metricScale[1], plan.metricScale[2]);
	const pEval = plan.space === 'world' ? positionWorld : (positionLocal as TslNode).mul(scaleVec);
	const nEval =
		plan.space === 'world'
			? safeNormalizeTsl(normalWorld)
			: safeNormalizeTsl((normalLocal as TslNode).div(scaleVec));

	const origin = vec3(plan.originMeters[0], plan.originMeters[1], plan.originMeters[2]);
	const q = mulInvBasis(plan.invBasis, pEval.sub(origin));
	const dqdx = dFdx(q) as TslNode;
	const dqdy = dFdy(q) as TslNode;

	const wqA = sqrt(dqdx.x.mul(dqdx.x).add(dqdy.x.mul(dqdy.x)));
	const wqB = sqrt(dqdx.y.mul(dqdx.y).add(dqdy.y.mul(dqdy.y)));
	const wqC = sqrt(dqdx.z.mul(dqdx.z).add(dqdy.z.mul(dqdy.z)));

	const wf = plan.wobbleFrequency;
	const stretchInv = 1 / plan.fibreStretch;
	const offset = vec3(plan.noiseOffset[0], plan.noiseOffset[1], plan.noiseOffset[2]);

	const p1 = vec3(q.x.mul(wf), q.y.mul(wf), q.z.mul(wf * stretchInv)).add(offset);
	const w1Width = length(vec3(wqA.mul(wf), wqB.mul(wf), wqC.mul(wf * stretchInv)));
	const atten1 = octaveAttenTsl(1, w1Width);
	const n1 = valueNoise3DGradTsl(p1);

	const p2 = vec3(q.x.mul(wf * 2.13), q.y.mul(wf * 2.13), q.z.mul(wf * 2.13 * stretchInv)).add(
		offset.mul(1.7),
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
			.add(atten2.mul(n2.dx).mul(wf * 2.13 * 0.45))
			.mul(amp),
		atten1
			.mul(n1.dy)
			.mul(wf)
			.add(atten2.mul(n2.dy).mul(wf * 2.13 * 0.45))
			.mul(amp),
		atten1
			.mul(n1.dz)
			.mul(wf * stretchInv)
			.add(atten2.mul(n2.dz).mul(wf * 2.13 * stretchInv * 0.45))
			.mul(amp),
	);

	const r = sqrt(q.x.mul(q.x).add(q.y.mul(q.y)).add(1e-10));
	const gradRQ = vec3(q.x.div(r), q.y.div(r), float(0));
	const invSpacing = 1 / plan.ringSpacingMeters;
	const phase = r.add(wobble).mul(invSpacing).add(plan.phaseOffset);
	const gradPhaseQ = vec3(
		gradRQ.x.add(gradWobbleQ.x).mul(invSpacing),
		gradRQ.y.add(gradWobbleQ.y).mul(invSpacing),
		gradWobbleQ.z.mul(invSpacing),
	);

	const dPhiDx = dot(gradPhaseQ, dqdx);
	const dPhiDy = dot(gradPhaseQ, dqdy);
	const wPhi = sqrt(dPhiDx.mul(dPhiDx).add(dPhiDy.mul(dPhiDy)));
	const ring = filteredRingPulseTsl(phase, plan.latewoodFraction, wPhi);

	// Pores & medullary rays.
	const poreWidth = length(vec3(wqA.mul(180), wqB.mul(180), wqC.mul(18)));
	const poreAtten = octaveAttenTsl(1, poreWidth);
	const poreNoise = valueNoise3DGradTsl(
		vec3(q.x.mul(180), q.y.mul(180), q.z.mul(18)).add(offset.mul(3.1)),
	);
	const poreRaw = smoothstep(0.66, 0.86, poreNoise.value);
	const poreMask = mix(float(0.08), poreRaw, poreAtten).mul(plan.poreStrength);

	const theta = atan(q.y, q.x);
	const rClamp = max(r, 0.01);
	const rayDx = sqrt(dqdx.x.mul(dqdx.x).add(dqdx.y.mul(dqdx.y)))
		.div(rClamp)
		.mul(28);
	const rayDy = sqrt(dqdy.x.mul(dqdy.x).add(dqdy.y.mul(dqdy.y)))
		.div(rClamp)
		.mul(28);
	const rayAtten = octaveAttenTsl(1, sqrt(rayDx.mul(rayDx).add(rayDy.mul(rayDy))));
	const rayNoise = valueNoise3DGradTsl(
		vec3(cos(theta).mul(28), sin(theta).mul(28), q.z.mul(35)).add(offset),
	);
	const rayRaw = smoothstep(0.6, 0.85, rayNoise.value);
	const rayMask = mix(float(0.12), rayRaw, rayAtten).mul(plan.rayStrength);

	const ew = vec3(plan.earlywoodColor[0], plan.earlywoodColor[1], plan.earlywoodColor[2]);
	const lw = vec3(plan.latewoodColor[0], plan.latewoodColor[1], plan.latewoodColor[2]);
	const grainDarken = float(1).sub(poreMask.mul(0.35)).add(rayMask.mul(0.14));
	const color = clamp(
		mix(ew, lw, ring)
			.mul(grainDarken)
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

	// Surface tangent frame in evaluation space.
	const fibreUnit = vec3(plan.fibreUnit[0], plan.fibreUnit[1], plan.fibreUnit[2]);
	const fallbackSeed = (select as TslNode)(
		abs(nEval.y).lessThan(0.9),
		vec3(0, 1, 0),
		vec3(1, 0, 0),
	);
	const fallbackTan = safeNormalizeTsl(cross(fallbackSeed, nEval));

	let rawDir: TslNode = fibreUnit;
	if (plan.tangentMode === 'circumferential') {
		// Reconstruct circumferential in eval space around the pith axis: cross(fibreUnit, relPerp).
		const relPerp = pEval.sub(origin).sub(fibreUnit.mul(dot(pEval.sub(origin), fibreUnit)));
		const circ = cross(fibreUnit, relPerp);
		rawDir = (select as TslNode)(
			length(circ).greaterThan(1e-6),
			safeNormalizeTsl(circ),
			vec3(0, 0, 0),
		);
	}

	const proj = rawDir.sub(nEval.mul(dot(rawDir, nEval)));
	const projLen = length(proj);
	const tanValidity = plan.tangentMode === 'isotropic' ? float(0) : smoothstep(0.05, 0.35, projLen);
	const tangentEval =
		plan.tangentMode === 'isotropic'
			? fallbackTan
			: (select as TslNode)(projLen.greaterThan(1e-4), proj.div(projLen.max(1e-8)), fallbackTan);
	const bitangentEval = safeNormalizeTsl(cross(nEval, tangentEval)).mul(plan.transformParity);

	// Perturbed shading normal + unresolved micro-slope roughness AA.
	const ringAtten = float(1).sub(smoothstep(0.6, 1.8, wPhi));
	const { f, tr, tp, tf } = ringTrapezoidConstants(plan.latewoodFraction);
	const ringDeriv = ringAtten
		.mul(
			ringPulsePointTsl(phase.add(0.02), f, tr, tp, tf).sub(
				ringPulsePointTsl(phase.sub(0.02), f, tr, tp, tf),
			),
		)
		.mul(25);
	const gStr = plan.grainNormalStrength;
	const gradHeightQ = vec3(
		ringDeriv.mul(gradPhaseQ.x).sub(poreAtten.mul(poreNoise.dx).mul(0.15)).mul(gStr) as TslNode,
		ringDeriv.mul(gradPhaseQ.y).sub(poreAtten.mul(poreNoise.dy).mul(0.15)).mul(gStr) as TslNode,
		ringDeriv.mul(gradPhaseQ.z).sub(poreAtten.mul(poreNoise.dz).mul(0.015)).mul(gStr) as TslNode,
	);
	const gradHeightEval = mulInvBasisTranspose(plan.invBasis, gradHeightQ);
	const slopeT = clamp(dot(gradHeightEval, tangentEval), -0.75, 0.75);
	const slopeB = clamp(dot(gradHeightEval, bitangentEval), -0.75, 0.75);
	const nPerturbedEval = safeNormalizeTsl(
		nEval.sub(tangentEval.mul(slopeT)).sub(bitangentEval.mul(slopeB)),
	);

	const nShadedView =
		plan.space === 'world'
			? safeNormalizeTsl((cameraViewMatrix as TslNode).transformDirection(nPerturbedEval))
			: safeNormalizeTsl(transformNormalToView(nPerturbedEval.mul(scaleVec)));

	const unresolvedRing = float(1).sub(ringAtten);
	const unresolvedPore = float(1).sub(poreAtten);
	const ringSlopeVar = unresolvedRing.mul(gStr * gStr * 0.14 * f * (1 - f));
	const poreSlopeVar = unresolvedPore.mul(plan.poreStrength * gStr * gStr * 0.04);
	const alphaBase = baseRoughness.mul(baseRoughness);
	const alphaEff = sqrt(clamp(alphaBase.mul(alphaBase).add(ringSlopeVar).add(poreSlopeVar), 0, 1));
	const roughness = clamp(sqrt(alphaEff), 0.045, 1.0);

	return {
		color,
		roughness,
		ring,
		normalView: (select as TslNode)(
			float(gStr).greaterThan(0),
			nShadedView,
			safeNormalizeTsl(normalView),
		),
		tangentEval,
		tangentValidity: tanValidity,
	};
}

/** Attach `solid-wood/v1` TSL nodes onto a `MeshStandardNodeMaterial`. */
export function applySolidWoodNodes(
	material: MeshStandardNodeMaterial,
	plan: SolidWoodMaterialPlan,
): void {
	const g = buildSolidWoodGraph(plan);
	material.colorNode = g.color;
	material.roughnessNode = g.roughness;
	material.normalNode = g.normalView;
	material.metalness = 0;
}

/** Attach linear unlit inspection/diagnostic nodes onto a `MeshBasicNodeMaterial`. */
export function applySolidWoodChannelNodes(
	material: MeshBasicNodeMaterial,
	plan: SolidWoodMaterialPlan,
	channel: SolidWoodChannel,
): void {
	const g = buildSolidWoodGraph(plan);
	switch (channel) {
		case 'unlit-color':
			material.colorNode = g.color;
			break;
		case 'ring':
			material.colorNode = vec3(g.ring, g.ring, g.ring);
			break;
		case 'roughness':
			material.colorNode = vec3(g.roughness, g.roughness, g.roughness);
			break;
		case 'tangent':
			material.colorNode = g.tangentEval.mul(0.5).add(0.5);
			break;
		case 'normal':
			material.colorNode = g.normalView.mul(0.5).add(0.5);
			break;
	}
}
