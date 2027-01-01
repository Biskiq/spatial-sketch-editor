"""One flight of production's own exitance: does its exchange operator carry light as the reference's rooms do?
flight.py write <capture> <file> [first]   triangles for forward's patches=: all that they send out, or the first light only
flight.py read <capture> <reference prefix>
The operator's answer is (exitance - first light) / send; the reference's is what lands, cell by cell."""
import os, sys, json
from collections import defaultdict
import numpy as np
W = np.array([.2126, .7152, .0722])
what, folder, to = sys.argv[1:4]
d = json.load(open(f'{folder}/patches.json')); n = len(d['patches'])
rho, send, x, caustic, h0 = (np.array(d[k], float).reshape(n, 3) for k in ('rho', 'send', 'exitance', 'caustic', 'h0'))
def name(path, normal, at):
    k = int(np.abs(normal).argmax())
    return (json.loads(path)[1] if isinstance(path, str) else path[1]), k, int(np.sign(normal[k])), round(at[k], 2)
if what == 'write':
    rows, sizes, out = [], [], rho * h0 + caustic if sys.argv[4:] == ['first'] else x
    for i, p in enumerate(d['patches']):
        t = np.array(p['triangles'], float).reshape(-1, 3, 3)
        whole = np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1).sum() / 2
        sizes.append(p['area'] / whole)
        for a, b, c in t: rows.append([*a, *(b - a), *(c - a), *p['normal'], *(out[i] * p['area'] / whole), i])
    np.array(rows).tofile(to); print(len(rows), 'triangles; patch area over its triangles', min(sizes), max(sizes)); sys.exit()
field = os.environ.get('CELLS', folder) # the capture whose cells the reference was run on
head = json.load(open(f'{field}/field.json'))
F = np.fromfile(f'{field}/field.bin', 'f4').reshape(-1, head['width']).astype(float)
v = np.fromfile(f'{to}.patches.cells', 'f4').reshape(-1, 12).astype(float)
got, ref, area = defaultdict(lambda: np.zeros(4)), defaultdict(lambda: np.zeros(4)), defaultdict(float)
for i, p in enumerate(d['patches']):
    if not send[i].all(): continue
    got[name(p['path'], p['normal'], p['mid'])] += np.array([*((x[i] - caustic[i] - rho[i] * h0[i]) / send[i]), 1]) * p['area']
for r, c in zip(F, v):
    if r[10] >= 0: ref[name(head['paths'][int(r[10])], r[:3], r[4:7])] += [*c[8:11], c[11] ** 2]; area[name(head['paths'][int(r[10])], r[:3], r[4:7])] += r[3]
rows = [(k, got[k][:3] @ W, ref[k][:3] @ W, ref[k][3] ** .5, got[k][3]) for k in got if k in area and abs(got[k][3] / area[k] - 1) < .02 and ref[k][:3] @ W > 0]
a, b = sum(r[1] for r in rows), sum(r[2] for r in rows)
print(f'{len(rows)} surfaces, landed light: operator {a:.6g}, reference {b:.6g} ±{sum(r[3]**2 for r in rows)**.5:.2g}, {100*(a/b-1):+.2f}%')
for k, a, b, e, s in sorted(rows, key=lambda r: -r[2])[:26]: print(f'  {k[0][-34:]:34s} {"xyz"[k[1]]}{"-+"[k[2] > 0]} {k[3]:6.2f} {s:7.2f} m2  {a:10.5g} / {b:10.5g} ±{e:.2g} {100 * (a / b - 1):+7.2f}%')
