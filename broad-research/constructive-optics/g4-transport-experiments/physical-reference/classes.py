"""Where the gap in returned light comes from: production's diffuse exchange beside runs of the forward reference.
classes.py <capture> <reference prefix>...  (runs with cells= for every light, some of them with d1=)

What reaches a surface as returned light is what a patch sends out less its share of first light, over `send`. It is
taken from the solver's own exitance, so nothing of publication or display is in it. In lumens, surfaces of one
material and equal extent on both sides."""
import os, sys, json
from collections import defaultdict
import numpy as np
W = np.array([.2126, .7152, .0722])
folder, prefixes = sys.argv[1], sys.argv[2:]
field = os.environ.get('CELLS', folder) # the capture whose cells the reference was run on
head = json.load(open(f'{field}/field.json'))
F = np.fromfile(f'{field}/field.bin', 'f4').reshape(-1, head['width']).astype(float)
d = json.load(open(f'{folder}/patches.json')); n = len(d['patches'])
rho, send, x, caustic, h0 = (np.array(d[k], float).reshape(n, 3) for k in ('rho', 'send', 'exitance', 'caustic', 'h0'))
h0 = h0 * rho # it was kept as light that arrives
def name(path, normal, at):
    k = int(np.abs(normal).argmax())
    return (json.loads(path)[1] if isinstance(path, str) else path[1]), k, int(np.sign(normal[k])), round(at[k], 2)
got = defaultdict(lambda: np.zeros(4)); laws = defaultdict(set)
for i, p in enumerate(d['patches']):
    k = name(p['path'], p['normal'], p['mid'])
    laws[k].add((*np.round(rho[i], 4), *np.round(send[i], 4)))
    first = rho[i] / np.where(send[i] > 0, send[i], 1)
    back = np.where(send[i] > 0, (x[i] - caustic[i] - h0[i]) / np.where(send[i] > 0, send[i], 1), 0) # incident, returned
    got[k] += np.array([(h0[i]) @ W, caustic[i] @ W, back @ W, 1]) * p['area']
keys = [name(head['paths'][int(r[10])], r[:3], r[4:7]) if r[10] >= 0 else None for r in F]
area = defaultdict(float)
for k, r in zip(keys, F): area[k] += r[3]
use = [k for k in got if len(laws[k]) == 1 and k in area and abs(got[k][3] / area[k] - 1) < .02 and max(max(laws[k])) > 0]
at = {k: i for i, k in enumerate(use)}
mine = np.array([got[k] for k in use])
for prefix in prefixes:
    ref, err = np.zeros((len(use), 3)), np.zeros(len(use))
    for l in head['sources']:
        v = np.fromfile(f'{prefix}.{l}.cells', 'f4').reshape(-1, 12).astype(float)
        for i, k in enumerate(keys):
            if k not in at: continue
            r = np.array(next(iter(laws[k]))[:3])
            ref[at[k]] += [(r * v[i, :3]) @ W, (r * v[i, 4:7]) @ W, v[i, 8:11] @ W]; err[at[k]] += v[i, 11] ** 2
    big = ref[:, 2] > 0
    inside = np.array([mine[i, 2] > 0 and ref[i, 2] * 1 > .3 * (ref[i, 0] + ref[i, 1]) for i in range(len(use))])
    a, b = mine[inside, 2], ref[inside, 2]
    print(f'{prefix.split("/")[-1]:14s} surfaces {inside.sum():3d}  returned light {a.sum():9.6g} for {b.sum():9.6g} ±{(err[inside].sum()) ** .5:.2g}  {100 * (a.sum() / b.sum() - 1):+6.2f}%   median {100 * np.median(a / b - 1):+6.2f}%   middle half {100 * np.quantile(a / b - 1, .25):+6.2f}..{100 * np.quantile(a / b - 1, .75):+6.2f}%   first light {100 * (mine[inside, :2].sum() / ref[inside, :2].sum() - 1):+.2f}%')
if len(prefixes) == 1:
    for i in np.argsort(-ref[:, 2]):
        if inside[i]: print(f'  {use[i][0][-34:]:34s} {"xyz"[use[i][1]]}{"-+"[use[i][2] > 0]} {use[i][3]:6.2f}  returned {mine[i, 2]:9.5g} / {ref[i, 2]:9.5g} {100 * (mine[i, 2] / ref[i, 2] - 1):+7.2f}%   direct {mine[i, 0]:9.5g} / {ref[i, 0]:9.5g}   caustic {mine[i, 1]:9.5g} / {ref[i, 1]:9.5g}')
