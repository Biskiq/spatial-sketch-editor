"""Returned light surface by surface, in one unit on both sides: lumens that arrive (luma of W/m2 over the area).
surfaces.py sum <capture> <out.npz> <run prefix>...     the cells of runs with separate seeds, summed by surface
surfaces.py table <capture whose first run froze the support> <full.npz> <capture or npz>...

A surface is a plane of one element at one coordinate. Its cells share photons, so they are summed within a run and
the spread is taken over runs. **Support, frozen on the full reference before anything is compared**: one material,
extent equal within 2%, a patch that sends on in all channels, and returned light above 30% of all that arrives."""
import json, sys, os
from collections import defaultdict
import numpy as np
W = np.array([.2126, .7152, .0722])
def surface(path, normal, at):
    k = int(np.abs(normal).argmax())
    return (json.loads(path)[1] if isinstance(path, str) else path[1]), k, int(np.sign(normal[k])), round(at[k], 2)
def field(folder):
    head = json.load(open(f'{folder}/field.json'))
    F = np.fromfile(f'{folder}/field.bin', 'f4').reshape(-1, head['width']).astype(float)
    return head, F, [surface(head['paths'][int(r[10])], r[:3], r[4:7]) if r[10] >= 0 else None for r in F]
def exchange(folder):
    """What production's exchange has arriving on each surface, returned light only, and what the surfaces are made of."""
    d = json.load(open(f'{folder}/patches.json')); n = len(d['patches'])
    if d.get('status') != 'converged': raise ValueError(f'{folder}: unconverged exchange')
    arrays = [np.array(d[k], float).reshape(n, 3) for k in ('rho', 'send', 'exitance', 'caustic', 'h0')]
    if not np.isfinite(arrays).all(): raise ValueError(f'{folder}: non-finite exchange')
    rho, send, x, caustic, h0 = arrays
    got, area, laws = defaultdict(float), defaultdict(float), defaultdict(set)
    for i, p in enumerate(d['patches']):
        k = surface(p['path'], p['normal'], p['mid'])
        laws[k].add((*np.round(rho[i], 4), *np.round(send[i], 4))); area[k] += p['area']
        # exitance is first light by rho and returned light by send; `h0` is kept as light that arrives
        if (send[i] > 0).all(): got[k] += ((x[i] - caustic[i] - h0[i] * rho[i]) / send[i]) @ W * p['area']
    return got, area, laws
def total(folder, prefixes, out):
    head, F, keys = field(folder); names = sorted({k for k in keys if k}); at = {k: i for i, k in enumerate(names)}
    index = np.array([at.get(k, -1) for k in keys]); ok = index >= 0
    S = np.zeros((len(prefixes), len(names), 2))
    for j, p in enumerate(prefixes):
        for l in head['sources']:
            v = np.fromfile(f'{p}.{l}.cells', 'f4').reshape(-1, 12).astype(float)
            if len(v) != len(F) or not np.isfinite(v).all(): raise ValueError(f'{p}.{l}: invalid cells')
            for c, part in ((0, v[:, :3] + v[:, 4:7]), (1, v[:, 8:11])): np.add.at(S[j, :, c], index[ok], (part @ W)[ok])
    area = np.zeros(len(names)); np.add.at(area, index[ok], F[ok, 3])
    np.savez_compressed(out, names=np.array([json.dumps(k) for k in names]), sums=S, area=area)
def read(npz):
    with np.load(npz) as z:
        names, sums, area = [tuple(json.loads(k)) for k in z['names']], z['sums'], z['area']
    if (len(set(names)) != len(names) or sums.shape != (8, len(names), 2) or area.shape != (len(names),)
            or not np.isfinite(sums).all() or not np.isfinite(area).all() or (area <= 0).any()):
        raise ValueError(f'{npz}: invalid or incomplete surface evidence')
    return names, sums, area
def support(capture, full):
    names, S, area = read(full); got, size, laws = exchange(capture); m = S.mean(0)
    return [i for i, k in enumerate(names) if k in got and len(laws[k]) == 1 and min(next(iter(laws[k]))[3:]) > 0 and abs(size[k] / area[i] - 1) < .02 and m[i, 1] > .3 * m[i].sum()]
def runs(what, names, area, use):
    if what.endswith('.npz'):
        n, S, sizes = read(what)
        if n != names or not np.array_equal(area, sizes): raise ValueError(f'{what}: surfaces changed')
        return S[:, use, 1]
    got, size, laws = exchange(what)
    for i in use:
        k = names[i]
        if (k not in got or len(laws[k]) != 1 or min(next(iter(laws[k]))[3:]) <= 0
                or not abs(size[k] / area[i] - 1) < .02):
            raise ValueError(f'{what}: support changed at {k}')
    return np.array([[got[names[i]] for i in use]])
def ratio(a, b):
    """a over b - 1 of the totals and by surface, with standard errors over the runs of each side."""
    # mechanisms.sh always uses seeds 7001..7008 in order for each arm.
    # A single production observation is held fixed across all eight runs.
    if len(a) not in (1, len(b)) or len(b) < 2 or not b.shape[1]:
        raise ValueError('missing or unpaired surface runs')
    def r(x, y):
        if not (y.mean(0) > 0).all(): raise ValueError('no reference return')
        q = x.mean(0) / y.mean(0)
        influence = (x - q * y) / y.mean(0)
        return q - 1, influence.std(0, ddof=1) / len(y) ** .5
    return r(a.sum(1, keepdims=True), b.sum(1, keepdims=True)), r(a, b)
def table(capture, full, others, show):
    names, S, area = read(full); use = support(capture, full); ref = S[:, use, 1]
    print(f'support: {len(use)} of {len(names)} surfaces, {area[use].sum():.0f} m2, {ref.mean(0).sum():.6g} lm of returned light ±{100 * ref.sum(1).std(ddof=1) / len(ref) ** .5 / ref.sum(1).mean():.2f}%')
    base = runs(capture, names, area, use)
    for o in [full, *others]:
        x = runs(o, names, area, use); npz = o.endswith('.npz')
        (t, te), (d, de) = ratio(x, ref) if o != full else ((np.zeros(1), np.zeros(1)), (np.zeros(len(use)), np.zeros(len(use))))
        (g, ge), (h, he) = ratio(base, x) if npz else ((t, te), (d, de))
        q = np.average(np.abs(h), weights=ref.mean(0))
        print(f'{os.path.basename(o)[:26]:26s} ' + (f'moves the reference {100*t[0]:+7.3f}% ±{100*te[0]:.3f}  leaves production {100*g[0]:+7.3f}% ±{100*ge[0]:.3f}' if npz else f'{"":36s}  production       {100*g[0]:+7.3f}% ±{100*ge[0]:.3f}') + f'   mean gap of a surface {100*q:5.2f}%, {int((np.abs(h) > 3 * he + .03).sum())} of {len(use)} over 3% by 3 errors')
    if show:
        print('surface by surface, against the full reference')
        (_, _), (h, he) = ratio(base, ref)
        for i in np.argsort(-ref.mean(0)): print(f'  {names[use[i]][0][-34:]:34s} {"xyz"[names[use[i]][1]]}{"-+"[names[use[i]][2] > 0]} {names[use[i]][3]:6.2f} {area[use[i]]:7.2f} m2  reference {ref.mean(0)[i]:10.5g} lm ±{100 * ref[:, i].std(ddof=1) / len(ref) ** .5 / ref.mean(0)[i]:.2f}%   production {100*h[i]:+7.2f}% ±{100*he[i]:.2f}')
if __name__ == '__main__':
    if sys.argv[1] == 'sum': total(sys.argv[2], sys.argv[4:], sys.argv[3])
    else: table(sys.argv[2], sys.argv[3], [a for a in sys.argv[4:] if a != 'all'], 'all' in sys.argv)
