"""Compare two sets of batches at the sensors by class: pair.py <a> <b> <light>... [k=a,b] [all]"""
import sys, math, os
import numpy as np
from scipy import stats
W = np.array([.2126, .7152, .0722])
NAMES = ['direct', 'sheet', 'solid', 'gloss', 'returned', 'glass-gloss', 'glass-returned']
def load(path):
    got = {}
    if not os.path.exists(path): return got
    for line in open(path):
        f = line.split()
        if len(f) == 23: got.setdefault(f[1], []).append(np.array(f[2:], float).reshape(7, 3) @ W)
    return {k: np.array(v) for k, v in got.items()}
def main():
    a, b = sys.argv[1:3]; lights = [x for x in sys.argv[3:] if x != 'all']; every = 'all' in sys.argv
    # `through`: only what reached glass or a pane before any matte surface, gloss put together
    through = 'through' in sys.argv; lights = [x for x in lights if x != 'through']
    rows = []
    for light in lights:
        x, y = load(f'{a}.{light}.batches'), load(f'{b}.{light}.batches')
        glass = load(f'{b}-glass.{light}.batches')
        for name in y:
            if name not in x: continue
            total = x[name].mean(0).sum()
            if through:
                x[name], y[name] = (np.stack([0 * v[:, 0], v[:, 1], v[:, 2], v[:, 3] + v[:, 5], *3 * [0 * v[:, 0]]], 1) for v in (x[name], y[name]))
            for c, kind in enumerate(NAMES):
                p, q = x[name][:, c], (glass if c == 2 and glass else y)[name][:, c]
                if not p.any() and not q.any(): continue
                if glass and c > 4: continue
                va, vb = p.var(ddof=1) / len(p), q.var(ddof=1) / len(q)
                se = math.sqrt(va + vb)
                if se == 0: continue
                dof = se ** 4 / (va ** 2 / (len(p) - 1) + vb ** 2 / (len(q) - 1))
                t = (p.mean() - q.mean()) / se
                rows.append((2 * stats.t.sf(abs(t), dof), light, name, kind, p.mean(), q.mean(), se, t, total))
    rows.sort()
    worst = np.array([r[0] for r in rows]); n = len(worst)
    holm = np.maximum.accumulate(np.minimum(1, worst * (n - np.arange(n))))
    print(f'{n} comparisons; mean t^2 {np.mean([r[7]**2 for r in rows]):.2f}; differing after Holm at 5%: {(holm < .05).sum()}')
    for r, h in zip(rows, holm) if every else list(zip(rows, holm))[:12]:
        print(f'{r[1]:14s} {r[2]:15s} {r[3]:14s} {r[4]:11.5g} {r[5]:11.5g} diff {100*(r[4]/r[5]-1) if r[5] else float("nan"):8.3f}% ±{100*r[6]/abs(r[5]) if r[5] else float("nan"):.3f}%  t {r[7]:6.2f}  Holm p {h:.3g}  of sensor {100*r[6]/r[8]:.3f}%')
if __name__ == '__main__': main()
