"""Judge two references at frozen sensors by the rules in README.md.
judge.py <room> <sensors file> <forward prefix> <reverse prefix> [batches, default 8]
Exits 2 without a verdict when the evidence is not whole, and 1 when a pair DIFFERS."""
import sys, math
import numpy as np
from scipy import stats
import evidence
TOLERANCE, THIRD = .03, .01
HITS, TOP = 32, .01
PANES = .0002  # retain the frozen margin as a floor, never as a proof of support
def thin(p):
    """Per replicate and stratum, before combining batches. A screen only."""
    met = (p[..., 3] > 0).any(0)
    return met & ((p[..., 1] < HITS) | (p[..., 2] > TOP * p[..., 3])).any(0)

# The histories that a bound may have to cover are picked by the same data, so it holds for every choice of them at once. They fall in
# three groups of which one photon, before it forks, can land in one each: by class before anything opaque (3), and after gloss alone
# or after a matte bounce by whether glass came first and by the first surface (2 x 9 each). 1% is split over 1,000 pairs. Each pair
# has five sums over groups, two over branches, three chances of error for each sum, and one for the photons that fork again.
GROUPS = [([0, 1, 2], 3), ([3, 5], 18), ([4, 6], 18)]
PAIRS, CHANCE, ERRORS = 1000, .01, 7 * 3 + 1
ONE = CHANCE / PAIRS / ERRORS
def score(mean, square, most, log, photons):
    """The mean of a score X in [0, most] is at most this, from its sample mean and mean square, but for three chances of exp(-log).
    With most = 1: exp(-aX) <= 1 - aX + (aX)^2/2 gives E X <= mean + sqrt(2 E[X^2] log/n). The same of X^2, whose own square is no more
    than itself, bounds E[X^2]. And Chernoff's bound, n kl(mean, E X) <= log, is the better of the two where little was seen."""
    m, s, part = mean / most, square / most ** 2, log / photons
    spread = m + (math.sqrt(part / 2) + math.sqrt(s + part / 2)) * math.sqrt(2 * part)
    kl = lambda u: (m * math.log(m / u) if m else 0) - (1 - m) * (math.log1p(-u) - math.log1p(-m)) - part
    low, high = m, 1.
    for _ in range(200): # to the side of more
        mid = (low + high) / 2
        if mid >= 1 or kl(mid) > 0: high = mid
        else: low = mid
    return most * min(spread, high)
def enclosed(chosen, bound):
    """At most this much light is in the chosen histories, met or not, by forward's photons (WS6, bounded scores).
    A photon is worth no more than `most` whenever it lands. Whatever lands is followed on average by at most `back` of it, then `back`
    of that, so all from a second landing on is at most 1 / (1 - back) of the second landings. Before anything opaque there is no
    second. A surface may send a photon on twice: what the first and the second such branch land is bounded in the same way from their
    first landings over all histories. At a third fork at most four are on their way, each worth no more than `most`. None where there
    is no such bound."""
    (photons, most, back, eye), sums, forks, more = bound
    if eye < 0 or back >= 1: return None
    log = -math.log(ONE); first = later = 0
    for classes, size in GROUPS:
        for k in (0, 1):
            if k and classes[0] == 0: continue
            mean, square = sums[classes][:, :, k][chosen[classes]].sum(0); x = score(mean, square, most, log + size * math.log(2), photons)
            if k: later += x
            else: first += x
    later += sum(score(*f, most, log, photons) for f in forks) + 4 * most * stats.beta.isf(ONE, more + 1, photons - more)
    return eye * (first + later / (1 - back))

def welch(sides):
    """Difference and 95% half-width of two sums, each of independent runs: [[batches], ...] a side."""
    diff = sum(x.mean() for x in sides[1]) - sum(x.mean() for x in sides[0])
    parts = [(x.var(ddof=1) / len(x), len(x)) for side in sides for x in side]; var = sum(v for v, _ in parts)
    if not var: return diff, 0
    return diff, stats.t.ppf(.975, var ** 2 / sum(v * v / (n - 1) for v, n in parts if v)) * math.sqrt(var)

def pair(p, q, g, mp, mq, mg, historical=False, bound=None):
    """One light at one sensor. `g`, `mg`: reverse's run for glass, where the light is a sun or moon, else None.
    That run tells light through one glass body before anything opaque (2, 5, 6). Light through two bodies is in
    forward alone, so it counts as a difference. In v1 it told class 2 only, and forward's 5 and 6 were set aside."""
    total = p.sum(1).mean()
    aside = 0
    p, q, mp, mq = p.copy(), q.copy(), mp.copy(), mq.copy()
    late = [2] if historical else [2, 5, 6]
    if g is not None and historical: # through glass first: only forward can tell it
        left = p[:, 5:].sum(1); aside = left.mean() + (stats.t.ppf(.975, len(left) - 1) * left.std(ddof=1) / len(left) ** .5)
        p[:, 5:] = q[:, 5:] = 0; mp[:, 5:] = mq[:, 5:] = 0
    if g is not None: q[:, late] = 0; mq[:, late] = mg[:, late]
    x, y = p.sum(1), q.sum(1)
    parts = [(x.var(ddof=1) / len(x), len(x)), (y.var(ddof=1) / len(y), len(y))]
    a, b = x.mean(), y.mean()
    if g is not None: z = g[:, late].sum(1); b += z.mean(); parts.append((z.var(ddof=1) / len(z), len(z)))
    size = a or b
    if min(a, b, total) < 0 or (not size and (mp[..., 3].any() or mq[..., 3].any())):
        raise evidence.Refused('non-positive normalization with active histories')
    if not size:
        return dict(forward=0, reverse=0, diff=0, half=0, p=1, system=0,
                    aside=aside / total if total else 0, dark=not total, sparse=bool(total))
    var = sum(v for v, _ in parts); diff = (b - a) / size
    if var: # Welch
        dof = var ** 2 / sum(v * v / (n - 1) for v, n in parts if v)
        half, chance = stats.t.ppf(.975, dof) * math.sqrt(var) / size, 2 * stats.t.sf(abs(b - a) / math.sqrt(var), dof)
    else: half, chance = 0, float(abs(diff) < 1e-9) # nothing varies: equal, or surely not
    seldom = thin(mp) | thin(mq) | ((mp[..., 1].sum(0) > 0) != (mq[..., 1].sum(0) > 0))
    # Observed sparse mass is not an upper bound. No evidence of
    # unsampled histories can be inferred from either side recording zero.
    system = np.maximum(mp[..., 3].mean(0), mq[..., 3].mean(0))[seldom].sum() / size + PANES
    row = dict(forward=a, reverse=b, diff=diff, half=half, p=chance, system=system, aside=aside / (total or size), dark=False, sparse=bool(seldom.any() or aside))
    if historical: return row
    # A bound on the light of all that was met too seldom by either side, or never by one or both. It is charged whole, and the
    # rest must agree by itself too. Without a bound the pair stays open. So it does where one side meets a history well and the
    # other never does, or where reverse finds more than the bound allows: that is a missing path or a wrong bound, not bad luck.
    f, r = mp[..., 1].sum(0) > 0, mq[..., 1].sum(0) > 0
    chosen = seldom | ~(f & r)
    most = enclosed(chosen, bound) if bound else None
    missing = (f & ~r & ~thin(mp)) | (r & ~f & ~thin(mq))
    if most is None or missing.any() or mq[..., 0].mean(0)[chosen].sum() > most: return dict(row, sparse=True)
    met = max(most, mp[..., 3].mean(0)[chosen].sum(), mq[..., 3].mean(0)[chosen].sum())
    late = (np.arange(evidence.CLASSES)[:, None] == [2, 5, 6]).any(1) if g is not None else np.zeros(evidence.CLASSES, bool)
    def rest(m, classes): return np.where(chosen | ~classes[:, None], 0, m[..., 0]).sum((1, 2))
    d, h = welch([[rest(mp, late | ~late)], [rest(mq, ~late), *([rest(mq, late)] if g is not None else [])]])
    return dict(row, sparse=False, system=met / size + PANES, rest=(d / size, h / size))
def judge(room, sensors, a, b, count=8, inputs='inputs', *, replacements=None, historical=False):
    names = evidence.sensors(sensors); lights, suns = evidence.lights(room, inputs)
    rows = []
    replacements = replacements or {}
    if set(replacements) - set(lights): raise evidence.Refused('replacement for unknown light')
    def read(prefix, light, kinds=range(evidence.CLASSES)):
        return evidence.run(prefix, light, names, count, kinds, historical=historical)
    for light in lights:
        x, mx = read(replacements.get(light, a), light)
        bound = None if historical else evidence.bounds(replacements.get(light, a), light, names, count, mx)
        y, my = read(b, light, [0, 1, 3, 4] if light in suns else range(evidence.CLASSES))
        glass, mg = read(b + '-glass', light, [2] if historical else [2, 5, 6]) if light in suns else (None, None)
        for n in names: rows.append(dict(light=light, sensor=n, **pair(x[n], y[n], glass and glass[n], mx[n], my[n], mg and mg[n], historical, bound and bound[n])))
    return rank(rows, historical)

def rank(rows, historical=False):
    judged = [r for r in rows if not r['dark']]
    if not judged: raise evidence.Refused('no light anywhere')
    for r in judged:
        if not all(math.isfinite(r[k]) for k in ('p', 'diff', 'half', 'system', 'aside')):
            raise evidence.Refused('non-finite statistic')
    top = 0
    for k, r in enumerate(sorted(judged, key=lambda r: r['p'])): top = max(top, min(1, r['p'] * (len(judged) - k))); r['holm'] = top
    for r in rows:
        r['verdict'] = 'dark' if r['dark'] else 'DIFFERS' if r['holm'] < .05 and abs(r['diff']) > THIRD else \
            'agrees' if (not historical and not r['sparse'] and all(h < THIRD and abs(d) + h + r['system'] + r['aside'] < TOLERANCE
                         for d, h in ((r['diff'], r['half']), r['rest']))) else 'open'
    return rows
def main():
    room, sensors, a, b = sys.argv[1:5]
    try: rows = judge(room, sensors, a, b, int(sys.argv[5]) if len(sys.argv) > 5 else 8)
    except evidence.Refused as why: print('REFUSED', why); sys.exit(2)
    print(f'{"light":21s} {"sensor":18s} {"forward":>11s} {"reverse":>11s} {"diff":>8s} {"±95%":>7s} {"Holm p":>8s} {"rare":>7s} {"set aside":>9s}  verdict')
    for r in rows: print(f'{r["light"]:21s} {r["sensor"]:18s} {r["forward"]:11.5g} {r["reverse"]:11.5g} {100*r["diff"]:7.2f}% {100*r["half"]:6.2f}% {r.get("holm", 1):8.2g} {100*r["system"]:6.2f}% {100*r["aside"]:8.3f}%  {r["verdict"]}')
    count = {v: sum(r['verdict'] == v for r in rows) for v in ('agrees', 'open', 'DIFFERS', 'dark')}
    lit = [r for r in rows if not r['dark']]
    print(count, f'interval holds zero {sum(abs(r["diff"]) <= r["half"] for r in lit)}/{len(lit)}')
    if count['DIFFERS']: sys.exit(1)
    if 'holdout' in sensors and 10 * sum(abs(r['diff']) <= r['half'] for r in lit) < 9 * len(lit):
        sys.exit('holdout coverage below 90%')
if __name__ == '__main__': main()
