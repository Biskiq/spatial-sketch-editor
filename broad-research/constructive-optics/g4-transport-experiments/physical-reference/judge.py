"""Judge two references at frozen sensors by the rules in README.md.
judge.py <room> <sensors file> <forward prefix> <reverse prefix> [batches, default 8]
Exits 2 without a verdict when the evidence is not whole, and 1 when a pair DIFFERS."""
import sys, math
import numpy as np
from scipy import stats
import evidence
TOLERANCE, THIRD = .03, .01
HITS, TOP = 32, .01 # fewer arrivals in a batch, or one arrival above this part of the total: a thin history
PANES = .0002 # light that more panes throw back than reverse follows (README, Limits)
def thin(p, size):
    """Histories [class, first] that a side met too seldom for the spread of its batches to tell the error."""
    met = p[..., 0].any(0) | (p[..., 1] > 0).any(0)
    return met & ((p[..., 1].min(0) < HITS) | (np.abs(p[..., 2]).max(0) / len(p) > TOP * size))
def pair(p, q, g, mp, mq, mg):
    """One light at one sensor. `g`, `mg`: reverse's run for glass, where the light is a sun or moon, else None."""
    total = p.sum(1).mean()
    aside = 0
    keep = np.ones(evidence.CLASSES, bool)
    p, q, mp, mq = p.copy(), q.copy(), mp.copy(), mq.copy()
    if g is not None: # through glass first: only forward can tell it
        left = p[:, 5:].sum(1); aside = left.mean() + (stats.t.ppf(.975, len(left) - 1) * left.std(ddof=1) / len(left) ** .5)
        p[:, 5:] = q[:, 5:] = 0; mp[:, 5:] = mq[:, 5:] = 0
        q[:, 2] = 0; mq[:, 2] = mg[:, 2]
    x, y = p.sum(1), q.sum(1)
    parts = [(x.var(ddof=1) / len(x), len(x)), (y.var(ddof=1) / len(y), len(y))]
    a, b = x.mean(), y.mean()
    if g is not None: z = g[:, 2]; b += z.mean(); parts.append((z.var(ddof=1) / len(z), len(z)))
    size = a or b
    if not size: return dict(forward=0, reverse=0, diff=0, half=0, p=1, system=0, aside=aside / total if total else 0, dark=not total)
    var = sum(v for v, _ in parts); diff = (b - a) / size
    if var: # Welch
        dof = var ** 2 / sum(v * v / (n - 1) for v, n in parts if v)
        half, chance = stats.t.ppf(.975, dof) * math.sqrt(var) / size, 2 * stats.t.sf(abs(b - a) / math.sqrt(var), dof)
    else: half, chance = 0, float(abs(diff) < 1e-9) # nothing varies: equal, or surely not
    seldom = thin(mp, size) | thin(mq, size) | ((mp[..., 1].sum(0) > 0) != (mq[..., 1].sum(0) > 0))
    system = np.maximum(mp[..., 0].mean(0), mq[..., 0].mean(0))[seldom].sum() / size + PANES
    return dict(forward=a, reverse=b, diff=diff, half=half, p=chance, system=system, aside=aside / (total or size), dark=False)
def judge(room, sensors, a, b, count=8, inputs='inputs'):
    names = evidence.sensors(sensors); lights, suns = evidence.lights(room, inputs)
    rows = []
    for light in lights:
        x, mx = evidence.run(a, light, names, count); y, my = evidence.run(b, light, names, count)
        glass, mg = evidence.run(b + '-glass', light, names, count, [2]) if light in suns else (None, None)
        for n in names: rows.append(dict(light=light, sensor=n, **pair(x[n], y[n], glass and glass[n], mx[n], my[n], mg and mg[n])))
    judged = [r for r in rows if not r['dark']]
    if not judged: raise evidence.Refused('no light anywhere')
    top = 0
    for k, r in enumerate(sorted(judged, key=lambda r: r['p'])): top = max(top, min(1, r['p'] * (len(judged) - k))); r['holm'] = top
    for r in rows:
        r['verdict'] = 'dark' if r['dark'] else 'DIFFERS' if r['holm'] < .05 and abs(r['diff']) > THIRD else \
            'agrees' if r['half'] < THIRD and abs(r['diff']) + r['half'] + r['system'] + r['aside'] < TOLERANCE else 'open'
    return rows
def main():
    room, sensors, a, b = sys.argv[1:5]
    try: rows = judge(room, sensors, a, b, int(sys.argv[5]) if len(sys.argv) > 5 else 8)
    except evidence.Refused as why: print('REFUSED', why); sys.exit(2)
    print(f'{"light":21s} {"sensor":18s} {"forward":>11s} {"reverse":>11s} {"diff":>8s} {"±95%":>7s} {"Holm p":>8s} {"thin":>7s} {"set aside":>9s}  verdict')
    for r in rows: print(f'{r["light"]:21s} {r["sensor"]:18s} {r["forward"]:11.5g} {r["reverse"]:11.5g} {100*r["diff"]:7.2f}% {100*r["half"]:6.2f}% {r.get("holm", 1):8.2g} {100*r["system"]:6.2f}% {100*r["aside"]:8.3f}%  {r["verdict"]}')
    count = {v: sum(r['verdict'] == v for r in rows) for v in ('agrees', 'open', 'DIFFERS', 'dark')}
    lit = [r for r in rows if not r['dark']]
    print(count, f'interval holds zero {sum(abs(r["diff"]) <= r["half"] for r in lit)}/{len(lit)}')
    sys.exit(1 if count['DIFFERS'] else 0)
if __name__ == '__main__': main()
