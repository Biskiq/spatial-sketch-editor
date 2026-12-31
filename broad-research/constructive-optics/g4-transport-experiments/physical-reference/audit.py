"""Fires random rays at the captured triangles and at a hand-written room: `audit.py <capture> <room> <binary>`.

Both must meet the same thing at the same place. Round bodies are compared with a looser tolerance,
since the capture holds them as triangles; production traces them as true spheres and cylinders.
"""
import json, subprocess, sys
import numpy as np

folder, room, binary = sys.argv[1:4]
rays = int(sys.argv[4]) if len(sys.argv) > 4 else 60000
data = json.load(open(f'{folder}/input.json'))
scene, shading = data['scene'], dict(data['shading'])
meshes = {m['key']: m for m in scene['meshes']}
materials = {m['id']: m for m in scene['materials']}
A, B, C, side, rho, f0, kind, rounded, name = [], [], [], [], [], [], [], [], []
for o in scene['changed']:
    m = meshes[o['mesh']]
    M = np.array(o['world']).reshape(4, 4)
    p = np.c_[np.array(m['position']).reshape(-1, 3), np.ones(len(m['position']) // 3)] @ M
    for r in m['ranges']:
        slot = o['materials'][r['materialIndex']]
        if slot is None: continue
        mat = materials[slot]; s = shading[mat['drawableId']]
        t = np.array((m['index'] or range(len(m['position']) // 3))[r['start'] : r['start'] + r['count']]).reshape(-1, 3)
        A.append(p[t[:, 0], :3]); B.append(p[t[:, 1], :3]); C.append(p[t[:, 2], :3])
        k = {'opaque': 1, 'thin-sheet': 2}.get(mat['surface']['kind'], 3)
        for out, v in [(side, mat['side']), (rho, s['rho'][1]), (f0, s['f0'][1]), (kind, k), (rounded, bool(m.get('analytic'))), (name, len(name))]:
            out.append(np.full(len(t), v))
A, B, C = map(np.concatenate, (A, B, C)); side, rho, f0, kind, rounded = map(np.concatenate, (side, rho, f0, kind, rounded))
rng = np.random.default_rng(5)
lo, hi = A.min(0), A.max(0)
o = lo - .5 + (hi - lo + 1) * rng.random((rays, 3))
d = rng.normal(size=(rays, 3)); d /= np.linalg.norm(d, axis=1)[:, None]
E1, E2 = B - A, C - A
N = np.cross(E1, E2)
best = np.full(rays, np.inf); who = np.full(rays, -1)
for i in range(0, rays, 500):
    O, D = o[i : i + 500, None], d[i : i + 500, None]
    P = np.cross(D, E2[None]); det = (P * E1).sum(-1)
    with np.errstate(all='ignore'):
        T = O - A; u = (T * P).sum(-1) / det; Q = np.cross(T, E1[None]); v = (D * Q).sum(-1) / det; t = (E2 * Q).sum(-1) / det
    ok = (np.abs(det) > 1e-14) & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-9)
    t = np.where(ok, t, np.inf); k = t.argmin(1)
    best[i : i + 500] = t[np.arange(len(k)), k]; who[i : i + 500] = np.where(np.isfinite(best[i : i + 500]), k, -1)
text = '\n'.join(' '.join(repr(float(x)) for x in row) for row in np.c_[o, d])
got = np.array([[float(x) for x in l.split()] for l in subprocess.run([binary, room, 'audit', '0', '0', '0', 'x'], input=text, capture_output=True, text=True).stdout.splitlines()])
front = (d * N[who]).sum(1) < 0
# A ray that began within something, or that met a lid from above, says nothing about the light.
inside = (got[:, 7] == 1) | ((who >= 0) & (kind[who] == 1) & ~front)
use = ~inside
their = np.where(who < 0, 0, np.where(kind[who] == 2, 2, np.where((kind[who] == 3) | rounded[who], 3, 1)))
same = their == got[:, 0]
# Across the face: the capture is in single precision, and a grazing ray stretches its rounding.
gap = np.where(who >= 0, np.abs(best - got[:, 1]) * np.abs((d * N[who]).sum(1)) / np.linalg.norm(N[who], axis=1), 0)
flat = use & same & ~rounded[who]
colour = flat & (their == 1) & ((np.abs(rho[who] - got[:, 5]) > 1e-6) | (np.abs(f0[who] - got[:, 6]) > 1e-6))
bad = use & (~same | (flat & (gap > 2e-6)) | colour)
near = use & same & rounded[who] & (their == 3)
print(json.dumps({'room': room, 'rays': rays, 'began within matter or met a back': int(inside.sum()), 'compared': int(use.sum()), 'different': int(bad.sum()),
    'largest gap on flat faces (m)': float(gap[flat & ~bad].max()), 'largest gap on round bodies (m)': float(gap[near].max()) if near.any() else None}))
for i in np.nonzero(bad)[0][:12]:
    print('  at', np.round(o[i] + d[i] * min(best[i], 99), 4), 'theirs', their[i], round(best[i], 5), rho[who[i]] if who[i] >= 0 else '', 'ours', got[i, :2], got[i, 5], 'from', np.round(o[i], 3))
