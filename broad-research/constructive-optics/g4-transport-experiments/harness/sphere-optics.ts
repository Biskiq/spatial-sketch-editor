import { BoxGeometry, Mesh, MeshLambertMaterial, MeshStandardMaterial, SphereGeometry } from 'three';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { scatterForwardDielectric, scatterForwardOpaqueSpecular } from '$lib/render/g4/forward-scattering';
import { sampleDielectric } from '@portfolio/project-model/materials';
import { tangentFrame } from '$lib/render/emitters/sampling';
import { toLocal, toWorld } from '$lib/render/transport/context';
import { sampler } from '$lib/render/transport/random';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
const G = globalThis as any; const [w, h] = (process.env.SEG ?? '32x24').split('x').map(Number); const arm = process.env.ARM!;
const lam = new MeshLambertMaterial(); type V = [number, number, number]; const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V): V => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
async function mk(R: number, y: number, mat: any) { const ps: any = [[new BoxGeometry(12, 0.04, 12), lam, [0, -0.02, 0], 'floor'], [new SphereGeometry(R, w, h), mat, [0, y, 0], 'ball']];
  const roots = ps.map((q: any) => { const m = new Mesh(q[0], q[1]); m.uuid = q[3]; m.position.set(...(q[2] as V)); m.updateMatrixWorld(); return m; });
  const u = await createOpticalCapture()(roots, { project: 'g3', source: 1, assets: 0, acceptance: 1 }, null); const s = new OpticalScene(); s.install(u.update);
  if (arm === 'facet') G.__FACET = true; if (arm === 'exact') G.__SPH = new Map([...s.occurrences].filter(([p]) => p.includes('ball')).map(([, o]) => [o, { radius: R }])); return s; }
const sun = norm([-0.35, -1, -0.2]), [sx, sy] = tangentFrame(sun as any) as [V, V]; const E = 1;
const mirS: any = { rho: [0, 0, 0], f0: [0.7, 0.7, 0.7], roughness: 0, metalness: 1, emission: [0, 0, 0], labels: [] };
for (const kind of (process.env.KINDS ?? 'glass,metal').split(',')) {
  const R = kind === 'metal' ? 0.38 : 0.34, y = kind === 'metal' ? 0.5 : 0.46; const rough = kind === 'rough' ? 0.15 : 0;
  const mat = kind === 'metal' ? new MeshStandardMaterial({ metalness: 1, roughness: 0 }) : createOpticalSolidMaterial({ profile: 'optical-solid/v1', transmittance: [0.5, 0.5, 0.5], distance: 0.5, refraction: { kind: 'constant', ior: 1.5 }, roughness: rough } as any);
  const scene = await mk(R, y, mat); const N = +(process.env.N ?? 300000); let refused = 0, flux = 0, wmax = 0, w2 = 0, esc = 0, lenErr = 0, chords = 0, unc = 0; const land: number[][] = []; const tail = [0, 0, 0];
  const t0 = performance.now();
  for (let i = 0; i < N; i++) { const r = sampler(5, i, 0); const a = r.next(), b = r.next(); const m = Math.sqrt(N) | 0; const u = ((i % m) + a) / m, v = (Math.floor(i / m) + b) / m; if (i >= m * m) break;
    const X = (2 * u - 1) * R * 1.02, Y = (2 * v - 1) * R * 1.02; let o: V = [0 - 3 * sun[0] + X * sx[0] + Y * sy[0], y - 3 * sun[1] + X * sx[1] + Y * sy[1], -3 * sun[2] + X * sx[2] + Y * sy[2]];
    let d = sun, from: any, stack: any = [], W = 1, bounces = 0; const A = (2.04 * R) ** 2 / (m * m);
    for (let k = 0; k < 16; k++) { const q: any = queryOpticalScene(scene, { kind: 'nearest', ray: { origin: o, direction: d, mip: 0, ...(from ? { from } : {}) } });
      if (q.status === 'uncertain') { unc++; break; } if (q.status !== 'hit') { esc += W * A; break; } const hit = q.hit;
      if (stack.length) { W *= Math.pow(0.5, hit.distance / 0.5); }
      if (hit.instancePath.includes('floor')) { if (bounces) { flux += W * A; land.push([hit.position[0], hit.position[2], W * A]); w2 += W * W; if (W > wmax) wmax = W; for (const [j, c] of [2, 5, 10].entries()) if (W > c) tail[j]++; } break; }
      bounces++; let s: any;
      if (kind === 'metal') { s = scatterForwardOpaqueSpecular(hit, mirS, d, 550, r.next(), r.next(), r.next(), r.next()); if (s.outcome !== 'continue-specular') { if (s.reason === 'shading-leak') refused += W * A; break; } W *= s.weight[0]; }
      else { s = scatterForwardDielectric(hit, hit.mediumInterface.medium, d, stack, null, r.next(), r.next(), r.next()); if (s.outcome !== 'scatter') { if (s.reason === 'shading-leak') refused += W * A; break; } W *= s.weight; stack = s.nextStack; }
      d = s.outgoingDirection; o = hit.position; from = { position: hit.position, normal: hit.normal, positionError: hit.positionError }; } }
  const ms = performance.now() - t0; let cx = 0, cz = 0; for (const l of land) { cx += l[0]! * l[2]!; cz += l[1]! * l[2]!; } cx /= flux; cz /= flux;
  const c = 0.01, map = new Map<string, number>(); for (const l of land) { const k = `${Math.floor(l[0]! / c)},${Math.floor(l[1]! / c)}`; map.set(k, (map.get(k) ?? 0) + l[2]! / c / c); }
  const cells = [...map.values()].sort((a, b) => b - a); const half = cells.filter((q) => q > cells[0]! / 2).length;
  const rad = land.map((l) => [Math.hypot(l[0]! - cx, l[1]! - cz), l[2]!]).sort((a, b) => a[0]! - b[0]!); const med = []; let acc = 0; let gi = 0; for (const g of [0.25, 0.5, 0.75]) { while (acc < g * flux) acc += rad[gi++]![1]!; med.push(+(rad[gi - 1]![0]!).toFixed(4)); }
  // Backward: a 10 degree source, floor disc around the forward centroid, radiance-mode dielectric walk.
  let fwd = 0, bwd = 0, f2 = 0, b2 = 0; const cone = Math.cos(10 * Math.PI / 180), M = +(process.env.M ?? 150000); const RD = 0.15;
  for (let i = 0; i < M && kind !== 'metal'; i++) { const r = sampler(9, i, 1); const z = 1 - r.next() * (1 - cone), ph = 2 * Math.PI * r.next(), q = Math.sqrt(1 - z * z); const dd = toWorld([q * Math.cos(ph), q * Math.sin(ph), z] as any, sx as any, sy as any, sun as any) as V; const [ax, ay] = tangentFrame(dd as any) as [V, V];
    const X = (2 * r.next() - 1) * R * 1.02, Y = (2 * r.next() - 1) * R * 1.02; let o: V = [-3 * dd[0] + X * ax[0] + Y * ay[0], y - 3 * dd[1] + X * ax[1] + Y * ay[1], -3 * dd[2] + X * ax[2] + Y * ay[2]], d = dd, from: any, stack: any = [], W = 2 * Math.PI * (1 - cone) * (2.04 * R) ** 2, b = 0, res = 0;
    for (let k = 0; k < 16; k++) { const g: any = queryOpticalScene(scene, { kind: 'nearest', ray: { origin: o, direction: d, mip: 0, ...(from ? { from } : {}) } }); if (g.status !== 'hit') break; const hit = g.hit; if (stack.length) W *= Math.pow(0.5, hit.distance / 0.5);
      if (hit.instancePath.includes('floor')) { if (b && Math.hypot(hit.position[0] - cx, hit.position[2] - cz) < RD) res = W; break; } b++;
      const s: any = scatterForwardDielectric(hit, hit.mediumInterface.medium, d, stack, null, r.next(), r.next(), r.next()); if (s.outcome !== 'scatter') break; W *= s.weight; stack = s.nextStack; d = s.outgoingDirection; o = hit.position; from = { position: hit.position, normal: hit.normal, positionError: hit.positionError }; }
    fwd += res; f2 += res * res; }
  for (let i = 0; i < M * 2 && kind !== 'metal'; i++) { const r = sampler(11, i, 2); const rr = RD * Math.sqrt(r.next()), pp = 2 * Math.PI * r.next(); let o: V = [cx + rr * Math.cos(pp), 0, cz + rr * Math.sin(pp)];
    const z = Math.sqrt(1 - r.next()), ph = 2 * Math.PI * r.next(), q = Math.sqrt(1 - z * z); let d: V = [q * Math.cos(ph), z, q * Math.sin(ph)], from: any = { position: o, normal: [0, 1, 0], positionError: 4e-15 }, st: any[] = [], W = Math.PI * Math.PI * RD * RD, b = 0, res = 0;
    for (let k = 0; k < 16; k++) { const g: any = queryOpticalScene(scene, { kind: 'nearest', ray: { origin: o, direction: d, mip: 0, from } }); if (g.status !== 'hit') { if (b && -dot(d, sun) > cone) res = W; break; } const hit = g.hit; if (st.length) W *= Math.pow(0.5, hit.distance / 0.5); if (hit.instancePath.includes('floor')) break; b++;
      const ns = hit.shading.normal, ng = hit.normal, wo: V = [-d[0], -d[1], -d[2]]; if (dot(wo, ns) <= 0) break; const [tx, bx] = tangentFrame(ns); const ent = hit.side === 'front'; const s: any = sampleDielectric({ eta: ent ? 1.5 : 1 / 1.5, roughness: rough }, toLocal(wo, tx, bx, ns), r.next(), r.next(), r.next(), 'radiance'); if (!s) break;
      const wi = toWorld(s.wi, tx, bx, ns) as V; if (dot(wi, ng) * dot(wo, ng) < 0 !== (s.event === 'transmission')) break; W *= s.f * Math.abs(s.wi[2]) / s.pdf; if (s.event === 'transmission') { if (ent) st.push(1); else st.pop(); } d = wi; o = hit.position; from = { position: hit.position, normal: hit.normal, positionError: hit.positionError }; }
    bwd += res; b2 += res * res; }
  const se = (s: number, s2: number, n: number) => Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2) / n);
  console.log(JSON.stringify({ kind, arm, seg: `${w}x${h}`, flux: +flux.toFixed(6), refused: +refused.toExponential(2), unc, centroid: [+cx.toFixed(4), +cz.toFixed(4)], peak1cm: +cells[0]!.toFixed(2), halfCells: half, r25_50_75: med, wmax: +wmax.toFixed(1), over2_5_10: tail, usPerPath: +(ms * 1000 / N).toFixed(1), ...(kind === 'metal' ? {} : { fwd: +(fwd / M).toExponential(4), fse: +se(fwd, f2, M).toExponential(1), bwd: +(bwd / M / 2).toExponential(4), bse: +se(bwd, b2, 2 * M).toExponential(1) }) }));
}
process.exit(0);
