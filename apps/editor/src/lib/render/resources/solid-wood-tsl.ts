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
	mix,
	normalLocal,
	normalView,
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
function forwardRadialTangential(inv: SolidWoodMaterialPlan['invBasis']) {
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

function mod256Tsl(v: TslNode): TslNode {
	return v.sub(floor(v.mul(0.00390625)).mul(256));
}

function wrapPeriodicCoordTsl(coord: TslNode, freq: number, offsetNode: TslNode): TslNode {
	const period = 256 / freq;
	const wrapped = coord.sub(floor(coord.div(period)).mul(period));
	return wrapped.mul(freq).add(mod256Tsl(offsetNode));
}

function perm256Tsl(n: TslNode): TslNode {
	const x = mod256Tsl(n);
	return mod256Tsl(x.mul(34).add(1).mul(x).add(13));
}

function hash3DUnitTsl(ix: TslNode, iy: TslNode, iz: TslNode): TslNode {
	const p = perm256Tsl(perm256Tsl(perm256Tsl(ix).add(mod256Tsl(iy))).add(mod256Tsl(iz)));
	return p.mul(1 / 255);
}

function valueNoise3DGradTsl(p: TslNode) {
	const ix = floor(p.x);
	const iy = floor(p.y);
	const iz = floor(p.z);
	const fx = p.x.sub(ix);
	const fy = p.y.sub(iy);
	const fz = p.z.sub(iz);

	const smooth = (t: TslNode) =>
		t
			.mul(t)
			.mul(t)
			.mul(t.mul(t.mul(6).sub(15)).add(10));
	const dSmooth = (t: TslNode) => t.mul(t).mul(30).mul(t.sub(1)).mul(t.sub(1));
	const sx = smooth(fx);
	const sy = smooth(fy);
	const sz = smooth(fz);
	const dsx = dSmooth(fx);
	const dsy = dSmooth(fy);
	const dsz = dSmooth(fz);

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

function ringTrapezoidConstants(latewoodFraction: number) {
	const f = Math.max(1e-4, Math.min(1 - 1e-4, latewoodFraction));
	const m = Math.min(f, 1 - f);
	const tr = Math.min(0.12, 0.45 * m);
	const tf = Math.min(0.05, 0.45 * m);
	const tp = f - 0.5 * (tr + tf);
	return { f, tr, tp, tf };
}

function tslSelect(cond: TslNode, a: TslNode, b: TslNode): TslNode {
	return (select as TslNode)(cond, a, b);
}

function ringPulsePointTsl(phase: TslNode, f: number, tr: number, tp: number, tf: number): TslNode {
	const u = phase.sub(floor(phase));
	const s1 = u.div(tr);
	const s3 = float(1).sub(u.sub(tr + tp).div(tf));
	return tslSelect(
		u.lessThan(tr),
		s1,
		tslSelect(u.lessThan(tr + tp), float(1), tslSelect(u.lessThan(tr + tp + tf), s3, float(0))),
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
	const unit = tslSelect(
		u.lessThan(tr),
		i1,
		tslSelect(u.lessThan(tr + tp), i2, tslSelect(u.lessThan(tr + tp + tf), i3, float(f))),
	);
	return n.mul(f).add(unit);
}

function filteredRingPulseTsl(phaseFrac: TslNode, latewoodFraction: number, w: TslNode): TslNode {
	const { f, tr, tp, tf } = ringTrapezoidConstants(latewoodFraction);
	const wSafe = max(w, 1e-4);
	const box = ringPulseAntiderivativeTsl(phaseFrac.add(wSafe.mul(0.5)), f, tr, tp, tf)
		.sub(ringPulseAntiderivativeTsl(phaseFrac.sub(wSafe.mul(0.5)), f, tr, tp, tf))
		.div(wSafe);
	const pt = ringPulsePointTsl(phaseFrac, f, tr, tp, tf);
	const raw = (select as TslNode)(w.lessThanEqual(1e-4), pt, box);
	const nyquistBlend = smoothstep(1.0, 2.0, w);
	return mix(raw, float(f), nyquistBlend);
}

function octaveAttenTsl(freq: number, width: TslNode): TslNode {
	const fw = width.mul(freq);
	return exp(fw.mul(fw).mul(-1.6449340668));
}

function axisBevelTsl(
	posCoord: TslNode,
	normalCoord: TslNode,
	halfExtent: number,
	radius: number,
): TslNode {
	const dist = max(0, float(halfExtent).sub(abs(posCoord)));
	const perp = smoothstep(0.95, 0.75, abs(normalCoord));
	const falloff = float(1).sub(smoothstep(0, radius, dist));
	const weight = perp.mul(falloff);
	const sgn = (select as TslNode)(posCoord.greaterThanEqual(0), float(1), float(-1));
	return weight.mul(sgn);
}

function bevelDeltaTsl(
	plan: SolidWoodMaterialPlan,
	pLocalScaled: TslNode,
	nLocalScaled: TslNode,
	uvNode: TslNode,
): TslNode | null {
	const shape = plan.bevelShape;
	const r = plan.bevelRadiusMeters;
	if (shape === undefined || !(r > 0)) return null;
	if (shape.kind === 'box') {
		return vec3(
			axisBevelTsl(pLocalScaled.x, nLocalScaled.x, shape.halfExtents[0], r),
			axisBevelTsl(pLocalScaled.y, nLocalScaled.y, shape.halfExtents[1], r),
			axisBevelTsl(pLocalScaled.z, nLocalScaled.z, shape.halfExtents[2], r),
		);
	}
	if (shape.kind === 'extrude') {
		const hx = Math.max(1e-4, 0.5 * (shape.boundsMax[0] - shape.boundsMin[0]));
		const hy = Math.max(1e-4, 0.5 * (shape.boundsMax[1] - shape.boundsMin[1]));
		const hz = Math.max(1e-4, 0.5 * (shape.boundsMax[2] - shape.boundsMin[2]));
		const cx = 0.5 * (shape.boundsMin[0] + shape.boundsMax[0]);
		const cy = 0.5 * (shape.boundsMin[1] + shape.boundsMax[1]);
		const cz = 0.5 * (shape.boundsMin[2] + shape.boundsMax[2]);
		return vec3(
			axisBevelTsl(pLocalScaled.x.sub(cx), nLocalScaled.x, hx, r),
			axisBevelTsl(pLocalScaled.y.sub(cy), nLocalScaled.y, hy, r),
			axisBevelTsl(pLocalScaled.z.sub(cz), nLocalScaled.z, hz, r),
		);
	}
	if (shape.kind === 'cylinder') {
		const wY = axisBevelTsl(pLocalScaled.y, nLocalScaled.y, shape.halfHeightMeters, r);
		const rXY = sqrt(pLocalScaled.x.mul(pLocalScaled.x).add(pLocalScaled.z.mul(pLocalScaled.z)));
		const dRad = max(0, float(shape.radiusMeters).sub(rXY));
		const onCap = smoothstep(0.6, 0.9, abs(nLocalScaled.y));
		const wRad = onCap.mul(float(1).sub(smoothstep(0, r, dRad)));
		const invR = float(1).div(rXY.max(1e-5));
		return vec3(pLocalScaled.x.mul(invR).mul(wRad), wY, pLocalScaled.z.mul(invR).mul(wRad));
	}
	const hy = Math.max(1e-4, 0.5 * shape.heightMeters);
	const wY = axisBevelTsl(uvNode.y.sub(hy), nLocalScaled.y, hy, r);
	return vec3(float(0), wY, float(0));
}

function solidWoodTangentAndNormalTsl(
	plan: SolidWoodMaterialPlan,
	isWallDev: boolean,
	scaleVec: TslNode,
	uv0: TslNode,
	pLocalScaled: TslNode,
	nLocalScaled: TslNode,
	nEval: TslNode,
	q: TslNode,
	phaseFrac: TslNode,
	gradPhaseQ: TslNode,
	wPhi: TslNode,
	poreAtten: TslNode,
	poreNoise: { readonly dx: TslNode; readonly dy: TslNode; readonly dz: TslNode },
	baseRoughness: TslNode,
): {
	readonly roughness: TslNode;
	readonly normalView: TslNode;
	readonly tangentEval: TslNode;
	readonly tangentValidity: TslNode;
} {
	const fallbackSeed = (select as TslNode)(
		abs(nEval.y).lessThan(0.9),
		vec3(0, 1, 0),
		vec3(1, 0, 0),
	);
	const fallbackTan = safeNormalizeTsl(cross(fallbackSeed, nEval));
	const fibreUnit = vec3(plan.fibreUnit[0], plan.fibreUnit[1], plan.fibreUnit[2]);
	const worldChainage = isWallDev
		? safeNormalizeTsl(cross(nEval, vec3(0, 1, 0))).mul(plan.chainageSign ?? 1)
		: vec3(1, 0, 0);
	const worldHeight = vec3(0, 1, 0);

	let rawDir: TslNode = isWallDev
		? worldChainage.mul(fibreUnit.x).add(worldHeight.mul(fibreUnit.y)).add(nEval.mul(fibreUnit.z))
		: fibreUnit;
	if (plan.tangentMode === 'circumferential') {
		const { radial, tangential } = forwardRadialTangential(plan.invBasis);
		const rB = vec3(radial[0], radial[1], radial[2]);
		const tB = vec3(tangential[0], tangential[1], tangential[2]);
		const circStock = rB.mul(q.y.negate()).add(tB.mul(q.x));
		const circ = isWallDev
			? worldChainage.mul(circStock.x).add(worldHeight.mul(circStock.y)).add(nEval.mul(circStock.z))
			: circStock;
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

	const ringAtten = float(1).sub(smoothstep(0.6, 1.8, wPhi));
	const { f, tr, tp, tf } = ringTrapezoidConstants(plan.latewoodFraction);
	const ringDeriv = ringAtten
		.mul(
			ringPulsePointTsl(phaseFrac.add(0.02), f, tr, tp, tf).sub(
				ringPulsePointTsl(phaseFrac.sub(0.02), f, tr, tp, tf),
			),
		)
		.mul(25);
	const gStr = plan.grainNormalStrength;
	const gradHeightQ = vec3(
		ringDeriv.mul(gradPhaseQ.x).sub(poreAtten.mul(poreNoise.dx).mul(0.15)).mul(gStr) as TslNode,
		ringDeriv.mul(gradPhaseQ.y).sub(poreAtten.mul(poreNoise.dy).mul(0.15)).mul(gStr) as TslNode,
		ringDeriv.mul(gradPhaseQ.z).sub(poreAtten.mul(poreNoise.dz).mul(0.015)).mul(gStr) as TslNode,
	);
	const gradDev = mulInvBasisTranspose(plan.invBasis, gradHeightQ);
	const gradHeightEval = isWallDev
		? worldChainage.mul(gradDev.x).add(worldHeight.mul(gradDev.y)).add(nEval.mul(gradDev.z))
		: gradDev;
	const slopeT = clamp(dot(gradHeightEval, tangentEval), -0.75, 0.75);
	const slopeB = clamp(dot(gradHeightEval, bitangentEval), -0.75, 0.75);
	const grainOffset = tangentEval.mul(slopeT).add(bitangentEval.mul(slopeB));

	const bevelDeltaLocal = bevelDeltaTsl(plan, pLocalScaled, nLocalScaled, uv0);
	const hasBevel = bevelDeltaLocal !== null;
	let outNormalView: TslNode;
	if (plan.space !== 'world' && !isWallDev) {
		const nBev = hasBevel ? safeNormalizeTsl(nEval.add(bevelDeltaLocal)) : nEval;
		const nPerturbed = safeNormalizeTsl(nBev.sub(grainOffset));
		outNormalView = safeNormalizeTsl(transformNormalToView(nPerturbed.mul(scaleVec)));
	} else {
		const nBevView = hasBevel
			? safeNormalizeTsl(transformNormalToView(nLocalScaled.add(bevelDeltaLocal).mul(scaleVec)))
			: safeNormalizeTsl(normalView);
		const grainView = (cameraViewMatrix as TslNode).transformDirection(grainOffset);
		outNormalView = safeNormalizeTsl(nBevView.sub(grainView));
	}

	const unresolvedRing = float(1).sub(ringAtten);
	const unresolvedPore = float(1).sub(poreAtten);
	const ringSlopeVar = unresolvedRing.mul(gStr * gStr * 0.14 * f * (1 - f));
	const poreSlopeVar = unresolvedPore.mul(plan.poreStrength * gStr * gStr * 0.04);
	const alphaBase = baseRoughness.mul(baseRoughness);
	const alphaEff = sqrt(clamp(alphaBase.mul(alphaBase).add(ringSlopeVar).add(poreSlopeVar), 0, 1));
	const roughness = clamp(sqrt(alphaEff), 0.045, 1.0);

	return {
		roughness,
		normalView: gStr > 0 || hasBevel ? outNormalView : safeNormalizeTsl(normalView),
		tangentEval,
		tangentValidity: tanValidity,
	};
}

function buildSolidWoodGraph(
	plan: SolidWoodMaterialPlan,
	options?: SolidWoodBuildOptions,
): {
	readonly color: TslNode;
	readonly roughness: TslNode;
	readonly ring: TslNode;
	readonly normalView: TslNode;
	readonly tangentEval: TslNode;
	readonly tangentValidity: TslNode;
} {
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
	const nEval = plan.space === 'world' || isWallDev ? safeNormalizeTsl(normalWorld) : nLocalScaled;

	const origin = vec3(plan.originMeters[0], plan.originMeters[1], plan.originMeters[2]);
	const q = mulInvBasis(plan.invBasis, pEval.sub(origin));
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

	const tn = solidWoodTangentAndNormalTsl(
		plan,
		isWallDev,
		scaleVec,
		uv0,
		pLocalScaled,
		nLocalScaled,
		nEval,
		q,
		phaseFrac,
		gradPhaseQ,
		wPhi,
		poreAtten,
		poreNoise,
		baseRoughness,
	);
	return { color, ring, ...tn };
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
