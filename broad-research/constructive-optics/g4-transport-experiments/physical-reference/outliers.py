"""Tiles that stand out: a bias or a tail? outliers.py <capture with tiles> <reference prefix> <light> <other captures>...

Production gives each tile eight replicates. Tiles that lie more than 5 of their own standard errors from
the reference are picked in the first capture, then looked at again in captures with other salts, which had
no part in the picking. A bias stays; a tail goes back to nothing."""
import sys, json
import numpy as np
W = np.array([.2126, .7152, .0722])
def field(folder, light):
    head = json.load(open(f'{folder}/field.json'))
    F = np.fromfile(f'{folder}/field.bin', 'f4').reshape(-1, head['width']).astype(float)
    k = 11 + 3 * head['sources'].index(light)
    return F, F[:, k:k + 3] @ W * F[:, 3], head
def main():
    first, reference, light = sys.argv[1:4]
    F, light_a, head = field(first, light)
    others = np.array([field(f, light)[1] for f in sys.argv[4:]])
    R = np.fromfile(f'{reference}.{light}.cells', 'f4').reshape(-1, 12).astype(float)
    ref, ref_se = R[:, 4:7] @ W, R[:, 7]
    key = lambda n, lo, hi: tuple(np.round([*n, *lo, *hi], 4) + 0.)
    row = {key(r[:3], r[4:7], r[7:10]): i for i, r in enumerate(F)}
    d = json.load(open(f'{first}/tiles.json'))
    at = np.array([row.get(key(t['normal'], t['lo'], t['hi']), -1) for t in d['tiles']])
    batches = np.zeros((len(at), 8))
    for q in d['techniques']:
        if q['sourceId'] == light: batches += np.einsum('tcb,c->tb', np.array([s[1] for s in q['slots']], float).reshape(-1, 3, 8), W)
    print(light, 'tiles', len(at), 'without a cell', (at < 0).sum())
    ok = at >= 0; at, batches = at[ok], batches[ok]
    mean = batches.mean(1); scale = light_a[at].sum() / mean.sum(); batches *= scale; mean = mean * scale
    print('replicates to field: scale %.5g, worst tile gap %.2g of the light of the brightest tile' % (scale, np.abs(mean - light_a[at]).max() / mean.max()))
    se = batches.std(1, ddof=1) / 8 ** .5
    r, rs = ref[at], ref_se[at]
    with np.errstate(all='ignore'): z = (mean - r) / np.hypot(se, rs)
    lit = np.isfinite(z) & (r > 0); out = lit & (np.abs(z) > 5)
    rounds = others[:, at]
    print('lit %d, beyond 5: %d (%d low, %d high); of them the batch spread is under half of the spread between captures in %d' % (lit.sum(), out.sum(), (out & (z < 0)).sum(), (out & (z > 0)).sum(), (se[out] * 8 ** .5 < .5 * np.array([rounds[:, i].std(ddof=1) * 8 ** .5 for i in np.where(out)[0]])).sum()))
    for name, pick in ('low', out & (z < 0)), ('high', out & (z > 0)):
        if not pick.any(): continue
        fresh = rounds[:, pick].sum(1)
        print(f'  {name}: reference {r[pick].sum():.6g} ±{np.sqrt((rs[pick]**2).sum()):.2g}; first capture {100*(mean[pick].sum()/r[pick].sum()-1):+.2f}%; others {100*(fresh.mean()/r[pick].sum()-1):+.2f}% ±{100*fresh.std(ddof=1)/len(fresh)**.5/r[pick].sum():.2f}')
    # the same in every tile by three fresh captures and the first
    every = np.vstack([light_a[at], rounds]); se4 = every.std(0, ddof=1) / len(every) ** .5
    share = r > np.quantile(r[lit], .5)
    print('  all tiles: production %.7g ±%.3g, reference %.7g ±%.3g' % (every.sum(1).mean(), every.sum(1).std(ddof=1) / len(every) ** .5, r.sum(), np.sqrt((rs ** 2).sum())))
    # Biggest standing differences over the four captures, by a t of three degrees
    gap = every.mean(0) - r; joint = np.hypot(np.maximum(se4, se / 2), rs)
    with np.errstate(all='ignore'): t = np.where(joint > 0, gap / joint, 0)
    best = np.argsort(-np.abs(t))[:0]
    from collections import defaultdict
    groups = defaultdict(lambda: [0, 0, 0, 0])
    for i, a in enumerate(at):
        g = groups[(json.loads(head['paths'][int(F[a, 10])])[1], tuple(F[a, :3].round().astype(int)))]
        g[0] += every[:, i]; g[1] += r[i]; g[2] += rs[i] ** 2; g[3] += F[a, 3]
    table = [(k, g[0].mean() - g[1], np.hypot(g[0].std(ddof=1) / 2, g[2] ** .5), g[1], g[3]) for k, g in groups.items()]
    table.sort(key=lambda t: -abs(t[1]))
    for k, gap, s, light_, area in table[:12]: print(f'  {k[0]:36s} {str(k[1]):11s} {area:7.2f} m2  reference {light_:10.4g}  gap {gap:+9.4g} ±{s:.2g}  {100*gap/light_ if light_ else 0:+.2f}%')
if __name__ == '__main__': main()
