/**
 * C1 · Stateless TSL primitives for `solid-wood/v1`: periodic value noise with its
 * analytic gradient, and the point, box-filtered and derivative ring pulses. Each
 * lowers the same finite operation as its CPU twin in `solid-wood-noise.ts`.
 */
import { exp, float, floor, max, mix, select, smoothstep } from 'three/tsl';

// TSL fluent node type is intentionally broad; descriptor types are checked at the boundary.
type TslNode = any;

function mod256Tsl(v: TslNode): TslNode {
	return v.sub(floor(v.mul(0.00390625)).mul(256));
}

export function wrapPeriodicCoordTsl(coord: TslNode, freq: number, offsetNode: TslNode): TslNode {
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

export function valueNoise3DGradTsl(p: TslNode) {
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

function ringPulsePointTsl(phase: TslNode, tr: number, tp: number, tf: number): TslNode {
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

export function filteredRingPulseTsl(
	phaseFrac: TslNode,
	latewoodFraction: number,
	w: TslNode,
): TslNode {
	const { f, tr, tp, tf } = ringTrapezoidConstants(latewoodFraction);
	const wSafe = max(w, 1e-4);
	const box = ringPulseAntiderivativeTsl(phaseFrac.add(wSafe.mul(0.5)), f, tr, tp, tf)
		.sub(ringPulseAntiderivativeTsl(phaseFrac.sub(wSafe.mul(0.5)), f, tr, tp, tf))
		.div(wSafe);
	const pt = ringPulsePointTsl(phaseFrac, tr, tp, tf);
	const raw = (select as TslNode)(w.lessThanEqual(1e-4), pt, box);
	const nyquistBlend = smoothstep(1.0, 2.0, w);
	return mix(raw, float(f), nyquistBlend);
}

export function octaveAttenTsl(freq: number, width: TslNode): TslNode {
	const fw = width.mul(freq);
	return exp(fw.mul(fw).mul(-1.6449340668));
}

export function filteredRingDerivativeTsl(
	phaseFrac: TslNode,
	latewoodFraction: number,
	wPhi: TslNode,
	minWidth: number,
): TslNode {
	const { tr, tp, tf } = ringTrapezoidConstants(latewoodFraction);
	const w = max(wPhi, minWidth);
	const h = (w as TslNode).mul(0.5);
	return ringPulsePointTsl(phaseFrac.add(h), tr, tp, tf)
		.sub(ringPulsePointTsl(phaseFrac.sub(h), tr, tp, tf))
		.div(w);
}
