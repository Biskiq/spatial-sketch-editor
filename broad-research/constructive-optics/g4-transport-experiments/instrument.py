"""Turn a scratch checkout of the G4 kernel into an experiment build.

    python3 instrument.py <repository checkout at 29cecee35>

Recovered from the WS6 session log. The replacements are the ones used on 2026-12-22, gathered in
one file. Each asserts the exact source text it replaces, so any other revision fails loudly.
Never run this on a working branch.
"""
import os
import sys

os.chdir(os.path.join(sys.argv[1], 'apps/editor'))

# --- Silhouette attribution, triangle normals (__FACET) and ideal spheres (__SPH) ---
p='src/lib/render/g4/eye-transport.ts'; t=open(p).read()
parts=t.split("labels.add('shading-leak');"); assert len(parts)==5
sites=["'d-in'","'d-out'","'o-in'","'o-out'"]
o=parts[0]
for s,q in zip(sites,parts[1:]):
    wi="wi" if 'out' in s else "null"; ev="sample!.event" if s=="'d-out'" else "'reflection'"
    o+="labels.add('shading-leak');\n(globalThis as any).__leak={site:%s,path:hit.instancePath,side:hit.side,ns,ng,wo,wi:%s,event:%s,step};"%(s,wi,ev)+q
open(p,'w').write(o)
p='src/lib/render/optics/query.ts'; t=open(p).read()
a="		for (const range of occurrence.mesh.ranges) {\n"
assert t.count(a)==1
t=t.replace(a,"""		const sph = (globalThis as any).__SPH?.get(occurrence);
		if (sph) {
			const mat = occurrence.materials[occurrence.mesh.ranges[0]!.range.materialIndex]!;
			const R = sph.radius, d = local.direction, b = origin.dot(d);
			const perp = origin.clone().addScaledVector(d, -b).lengthSq();
			const disc = (R * R - perp);
			if (disc > 0) {
				const q = Math.sqrt(disc);
				const c0 = (origin.length() - R) * (origin.length() + R);
				const far1 = b > 0 ? -b - q : -b + q;
				const roots = far1 === 0 ? [0] : [far1, c0 / far1].sort((x, y) => x - y);
				for (const s of roots) {
					const distance = s / scale;
					if (distance < near || distance >= far || distance > bound()) continue;
					if (mat.surface.kind === 'dielectric' && occurrence.solid?.status !== 'qualified') return exhausted;
					const at = origin.clone().addScaledVector(d, s); at.multiplyScalar(R / at.length());
					const n = at.clone().applyMatrix3(occurrence.normal).normalize();
					const front = n.dot(ray.direction) < 0;
					if (!front) n.negate();
					const world = at.clone().applyMatrix4(occurrence.world).toArray();
					add({ distance, position: world, positionError: 16 * Number.EPSILON * Math.max(1, ...world.map((v) => 2 * Math.abs(v))), instancePath: occurrence.record.path, identity: occurrence.record.identity, meshRevision: occurrence.record.mesh, sourceTriangle: 0, groupIndex: 0, materialIndex: 0, materialId: mat.drawableId ?? mat.id, localRole: null, vertices: [0, 1, 2], barycentric: [1, 0, 0], side: front ? 'front' : 'back', receives: true, normal: n.toArray(), windingParity: 1, shading: { normal: n.toArray(), basis: { kind: 'sampling', axis: [1, 0, 0] } }, uv: {}, coverage: { opacity: 1, mip: 0 }, mediumInterface: mat.surface } as any);
				}
			}
			return exhausted;
		}
"""+a)
open(p,'w').write(t)
p='src/lib/render/optics/hit.ts'; t=open(p).read()
a="	if (!front) shading.negate();\n"; assert t.count(a)==1
t=t.replace(a,"	if ((globalThis as any).__FACET) shading.copy(normal);\n"+a); open(p,'w').write(t)

# --- Scrambled Sobol for estimation roots: RQMC=owen | burley, unset = independent paths ---
p='src/lib/render/g4/forward-rng.ts'; t=open(p).read()
a="	const draw = drawCheck.value;\n"; assert t.count(a)==1
t=t.replace(a,a+"""	const MODE = process.env.RQMC;
	if (MODE && draw.purpose === 'estimation') {
		const seq = seqFor(plan, draw);
		const at = (lane: number, anc: readonly number[], rej: number, dim: number) => {
			let s = seq.base;
			if (lane || anc.length || rej) { s = fmix32(s ^ Math.imul(lane + 1, 0x9e3779b9)); for (const x of anc) s = fmix32(s ^ Math.imul(x + 0x51, 0x85ebca6b)); s = fmix32(s ^ Math.imul(rej + 0x1f3, 0xc2b2ae35)); }
			return fastSobol(draw.ordinal, dim, fmix32(s ^ Math.imul(dim + 1, 0x9e3779b9)), MODE === 'burley');
		};
		return Object.freeze({ replicateId, ordinal,
			launch: (slot: any, lane = 0, rej = 0) => at(lane, [], rej, launchDimension(slot)),
			bounce: (b: number, slot: any, o: any = {}) => at(o.lane ?? 0, o.splitAncestry ?? [], o.rejectionAttempt ?? 0, bounceDimension(b, slot)),
		}) as any;
	}
""")
t+="""
const SEQS = new WeakMap<SamplingPlan, Map<string, { base: number }>>();
function seqFor(plan: SamplingPlan, draw: ResolvedDraw) { let m = SEQS.get(plan); if (!m) SEQS.set(plan, (m = new Map())); const k = draw.replicateId; let s = m.get(k); if (!s) { const h = sequencePrefix(plan, draw, 'bounce'); m.set(k, (s = { base: fmix32(h.h1 ^ fmix32(h.h2)) })); } return s; }
"""
open(p,'w').write(t.replace("import { createRqmcRootStream } from","import { createRqmcRootStream, fastSobol } from"))
p='src/lib/render/g4/sampling-rqmc.ts'; t=open(p).read()
t+="""
const rev = (x: number) => { x = ((x >>> 1) & 0x55555555) | ((x & 0x55555555) << 1); x = ((x >>> 2) & 0x33333333) | ((x & 0x33333333) << 2); x = ((x >>> 4) & 0x0f0f0f0f) | ((x & 0x0f0f0f0f) << 4); x = ((x >>> 8) & 0x00ff00ff) | ((x & 0x00ff00ff) << 8); return ((x >>> 16) | (x << 16)) >>> 0; };
export function fastSobol(index: number, dimension: number, seed: number, burley: boolean): number {
	const dirs = directionNumbers(dimension); let v = 0; for (let n = index, b = 0; n !== 0; n >>>= 1, b++) if (n & 1) v ^= dirs[b]!;
	v >>>= 0; if (!burley) return owenScramble(v, seed) * INV_2_POW_32;
	v = rev(v); v ^= Math.imul(v, 0x3d20adea); v = (v + seed) | 0; v = Math.imul(v, (seed >>> 16) | 1); v ^= Math.imul(v, 0x05526c56); v ^= Math.imul(v, 0x53a22864); return rev(v >>> 0) * INV_2_POW_32;
}
"""
open(p,'w').write(t)

# --- Split scores: COV=1 | trace, DOUBT=<standard errors>; SHARE=<base share of the cells> ---
S='src/lib/render/g4/'
p=S+'ws6-partition-choice.ts'; t=open(p).read()
def sub(a,b):
    global t
    assert t.count(a)==1,(t.count(a),a); t=t.replace(a,b)
sub("	private readonly open = new Float64Array(5);","	readonly cross = new Float64Array(16);\n	private readonly open = new Float64Array(5);")
sub("""	close(): void {
""","""	close(): void {
		for (let i = 0; i < 4; i++) if (this.open[i] !== 0) for (let j = 0; j < 4; j++) this.cross[4 * i + j]! += this.open[i]! * this.open[j]!;
""")
sub("		const childSamples: Sample[][] = [[], [], [], []];","		const childSamples: Sample[][] = [[], [], [], []];\n		const V = new Float64Array(16);")
sub("			for (let k = 0; k < 4; k++)\n				if (split[k]","""			for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
				const m = (moments[0]!.cross[4 * i + j]! + moments[1]!.cross[4 * i + j]!) / (2 * roots);
				const mi = (moments[0]!.sums[i]! + moments[1]!.sums[i]!) / (2 * roots), mj = (moments[0]!.sums[j]! + moments[1]!.sums[j]!) / (2 * roots);
				V[4 * i + j]! += (m - mi * mj) / roots;
			}
			for (let k = 0; k < 4; k++)
				if (split[k]""")
sub("		return {\n			cellId,\n			gain: removed - Math.sqrt(uncertainty),","""		if (process.env.COV) {
			const H = (i: number, j: number) => (i === j ? 1 / (areaM2 * Math.max(1e-3, fractions[i]!)) : 0) - 1 / areaM2;
			const HV = new Float64Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) HV[4 * i + j]! += H(i, k) * V[4 * k + j]!;
			let tr = 0; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) tr += HV[4 * i + j]! * HV[4 * j + i]!;
			const g = [0, 1, 2, 3].map((i) => { let s = 0; for (let k = 0; k < 4; k++) s += H(i, k) * (mean[0][k]! + mean[1][k]!) / 2; return s; });
			let lin = 0; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) lin += g[i]! * V[4 * i + j]! * g[j]!;
			uncertainty = Math.max(0, tr) + (process.env.COV === 'trace' ? 0 : 2 * Math.max(0, lin));
		}
		return {
			cellId,
			gain: removed - Number(process.env.DOUBT ?? 1) * Math.sqrt(uncertainty),""")
open(p,'w').write(t)
p=S+'ws6-caustic-continuation.ts'; t=open(p).read()
sub("const BASE_LEAF_SHARE = 0.5;","const BASE_LEAF_SHARE = Number(process.env.SHARE ?? 0.5);"); open(p,'w').write(t)
