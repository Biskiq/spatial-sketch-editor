import { BoxGeometry, Mesh, MeshLambertMaterial, MeshStandardMaterial, PerspectiveCamera, SphereGeometry } from 'three';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { traceEyePathSample } from '$lib/render/g4/eye-transport';
import { sampler } from '$lib/render/transport/random';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
const glass = { profile: 'optical-solid/v1', transmittance: [1, 1, 1], distance: 1, refraction: { kind: 'constant', ior: 1.5 }, roughness: 0 } as any;
const lam = new MeshLambertMaterial(), mir = new MeshStandardMaterial({ metalness: 1, roughness: 0.03 }), gm = createOpticalSolidMaterial(glass);
async function world(w: number, h: number) { const g = (r: number) => new SphereGeometry(r, w, h);
  const parts: any[] = [[new BoxGeometry(9, 0.04, 6.75), lam, [3, 0.02, 3], 'floor'], [g(0.38), mir, [3.4, 0.5, 2.4], 'metal'], [new BoxGeometry(0.05, 1.5, 1), mir, [1.6, 0.85, 3.2], 'panel'], [g(0.34), gm, [3.2, 0.46, 3.7], 'glass']];
  const roots = parts.map((q) => { const m = new Mesh(q[0], q[1]); m.uuid = q[3]; m.position.set(...(q[2] as [number, number, number])); m.updateMatrixWorld(); return m; });
  const u = await createOpticalCapture()(roots, { project: 'g3', source: 1, assets: 0, acceptance: 1 }, null); const scene = new OpticalScene(); scene.install(u.update); return scene; }
const cam = new PerspectiveCamera(40, 1.6, 0.05, 100); cam.position.set(3.6, 2.6, 6); cam.lookAt(2.8, 0.1, 3.1); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
const base = { emission: [0, 0, 0], labels: [] };
const shading: any = new Map([[lam.uuid, { ...base, rho: [0.7, 0.7, 0.7], f0: [0, 0, 0], roughness: 1, metalness: 0 }], [mir.uuid, { ...base, rho: [0, 0, 0], f0: [0.7, 0.7, 0.7], roughness: 0.03, metalness: 1 }]]);
const provider: any = { contract: 'g4-caustic-q-provider/v1', isAvailable: () => true, query: () => ({ ok: true, radiance: [1, 1, 1], localExitance: [1, 1, 1], bounceExitance: [0, 0, 0], totalExitance: [1, 1, 1], patchKey: 'p', patchIndex: 0, cellId: 'c', chartKey: 'k', chartPoint: [0, 0], labels: [], qualified: true }) };
const arm = process.env.ARM!; const [w, h] = (process.env.SEG ?? '32x24').split('x').map(Number);
const scene = await world(w!, h!); const G = globalThis as any;
if (arm === 'facet') G.__FACET = true;
if (arm.startsWith('exact')) { G.__SPH = new Map(); for (const [p, o] of scene.occurrences) { if (p.includes('glass')) G.__SPH.set(o, { radius: 0.34 }); if (arm === 'exact2' && p.includes('metal')) G.__SPH.set(o, { radius: 0.38 }); } }
const W = 480, H = 300, N = +(process.env.N ?? 16); const tally: any = {}; const px = new Set<number>(), byObj: any = {}; let n = 0, lost = 0, sum = 0, tri = 0; const t0 = performance.now(); const other: any = {}; let owned = 0; const angs: number[] = [];
for (let p = 0; p < W * H; p++) { let own = false; for (let s = 0; s < N; s++) {
  const r = sampler(1, p, s); const v = cam.position.clone().set(((p % W + r.next()) / W) * 2 - 1, 1 - ((Math.floor(p / W) + r.next()) / H) * 2, 0.5).unproject(cam).sub(cam.position).normalize();
  G.__leak = null; const e: any = traceEyePathSample({ ctx: { scene, shading, fog: [], medium: null } as any, origin: cam.position.toArray(), direction: v.toArray(), sampler: r, pixelOwner: 'x', pathTag: 'x', stratum: s, rotation: 0.3, qProvider: provider } as any);
  n++; sum += e.radiance[0]; if (e.qualified) continue;
  if (e.termination.reason !== 'shading-leak') { other[e.termination.reason] = (other[e.termination.reason] ?? 0) + 1; continue; }
  const l = G.__leak, o = /metal|panel|glass|floor/.exec(l.path)![0], k = `${o} ${l.site} ${l.site === 'd-out' ? l.event : ''} ${l.side} ${l.step === 1 ? 'primary' : 'later'}`;
  const d = (a: number[], b: number[]) => a.reduce((q, x, i) => q + x * b[i]!, 0);
  angs.push(Math.acos(Math.min(1, Math.abs(d(l.ns, l.ng)))) * 57.29578); (tally[k] ??= { n: 0, beta: 0 }).n++; tally[k].beta += e.termination.omittedMassBound; lost += e.termination.omittedMassBound; px.add(p); (byObj[o] ??= new Set()).add(p); } }
angs.sort((a, b) => a - b);
console.log(JSON.stringify({ arm, seg: [w, h], samples: n, leakSamples: angs.length, leakPixels: px.size, byObj: Object.fromEntries(Object.entries(byObj).map(([k, v]: any) => [k, v.size])), lostOverScored: lost / sum, mean: sum / n, angP50P95: [angs[angs.length >> 1], angs[(angs.length * 0.95) | 0]], other, ms: Math.round(performance.now() - t0) }));
for (const [k, v] of Object.entries(tally).sort((a: any, b: any) => b[1].n - a[1].n) as any) console.log('   ', k, v.n, 'loss share', (v.beta / lost).toFixed(3));
process.exit(0);
