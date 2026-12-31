"""Judge two references at the frozen sensors by the rules in README.md.
judge.py <forward prefix> <reverse prefix> <light>... [> table]"""
import sys, math
import numpy as np
from scipy import stats
from pair import load
TOLERANCE, THIRD = .03, .01
def main():
    a, b, lights = sys.argv[1], sys.argv[2], sys.argv[3:]
    rows = []
    for light in lights:
        x, y, glass = load(f'{a}.{light}.batches'), load(f'{b}.{light}.batches'), load(f'{b}-glass.{light}.batches')
        for name in y:
            p, q = x[name].copy(), y[name].copy()
            left = 0
            if not p.any() and not q.any(): continue
            if glass: # a sun: what the reverse way cannot find is set aside and told
                left = p[:, 5:].sum(1).mean() / (p.sum(1).mean() or 1)
                p[:, 5:] = 0; q[:, 2] = 0
            p, q = p.sum(1), q.sum(1)
            vp, vq = p.var(ddof=1) / len(p), q.var(ddof=1) / len(q)
            parts = [(vp, len(p)), (vq, len(q))]
            mean = q.mean()
            if glass: g = glass[name][:, 2]; mean += g.mean(); parts.append((g.var(ddof=1) / len(g), len(g)))
            var = sum(v for v, _ in parts)
            size = p.mean() or mean # a side without light is judged, not passed over
            if not var or not size: continue
            dof = var ** 2 / sum(v * v / (n - 1) for v, n in parts if v)
            half = stats.t.ppf(.975, dof) * math.sqrt(var) / size
            diff = (mean - p.mean()) / size
            rows.append([light, name, p.mean(), mean, diff, half, 2 * stats.t.sf(abs(diff) / (math.sqrt(var) / size), dof), left])
    order = sorted(range(len(rows)), key=lambda i: rows[i][6]); top = 0
    for k, i in enumerate(order):
        top = max(top, min(1, rows[i][6] * (len(rows) - k))); rows[i].append(top)
    count = dict(agrees=0, open=0, DIFFERS=0)
    print(f'{"light":21s} {"sensor":18s} {"forward":>11s} {"reverse":>11s} {"diff":>8s} {"±95%":>7s} {"Holm p":>8s} {"set aside":>9s}  verdict')
    for light, name, p, q, d, h, _, left, holm in rows:
        v = 'DIFFERS' if holm < .05 and abs(d) > THIRD else 'agrees' if h < THIRD and abs(d) + h < TOLERANCE else 'open'
        count[v] += 1
        print(f'{light:21s} {name:18s} {p:11.5g} {q:11.5g} {100*d:7.2f}% {100*h:6.2f}% {holm:8.2g} {100*left:8.3f}%  {v}')
    print(count)
if __name__ == '__main__': main()
