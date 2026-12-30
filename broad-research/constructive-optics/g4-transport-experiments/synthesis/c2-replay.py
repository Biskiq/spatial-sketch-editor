"""Fixed-design sensitivity of the archived peaks. Run with Python 3.10+.

A tag is an occurrence in peaks.cjs, never a physical event classification.
Scale centered contributions, keeping targets, means and all other draws fixed.
"""
import collections
import gzip
import json
import math
import pathlib
import statistics

with gzip.open(pathlib.Path(__file__).with_name('peaks.json.gz'), 'rt') as src:
    data = json.load(src)
groups = collections.defaultdict(list)
for row in data['peakRows']:
    groups[row['oi']].append(row)

BLOCK, PLINTH, WALL = 'exhibit-glass-block', 'plinth-glass-block', 'wall-chain'
EAST = (BLOCK, PLINTH, WALL)
SUN_SKY = ('sun', 'sky')
ALL = tuple(s['id'] for s in data['sources'])


def coefficients(rest, selected, recorded):
    """Variance of the R8 mean of rest + x*selected, including covariance."""
    if not rest and not selected:
        assert recorded == 0
        return 0., 0., 0.
    assert len(rest) == len(selected) == 8
    a, b = statistics.fmean(rest), statistics.fmean(selected)
    pairs = [(r-a, s-b) for r, s in zip(rest, selected, strict=True)]
    c = sum(r*r for r, s in pairs)/56
    l = 2*sum(r*s for r, s in pairs)/56
    q = sum(s*s for r, s in pairs)/56
    assert math.isclose(c+l+q, recorded, rel_tol=1e-8, abs_tol=1e-12)
    return c, l, q


def model(tags=EAST, forward=SUN_SKY, gather=ALL):
    slots = collections.defaultdict(list)
    for oi, group in groups.items():
        o = group[0]['o']
        target = max(o['fraction']*(sum(o['scaleBySource']) + sum(x['g'] for x in group)),
                     o['floorFraction']*sum(o['floorBySource']))
        assert target > 0
        for k in range(len(o['leaves'])):
            terms = []
            for x, spec in zip(group, data['sources'], strict=True):
                source = x['sourceId']
                assert spec['id'] == source
                _, vt, vg, rows, direct, bounce = x['rows'][k]
                rest, selected = [0.]*8, [0.]*8
                for first, r, second, third, score in rows:
                    east = 'pane-east' in first and BLOCK in second
                    if east:
                        assert source in SUN_SKY and sum(t in third for t in EAST) == 1
                    take = east and source in forward and any(t in third for t in tags)
                    (selected if take else rest)[r] += score/spec['n'][r]
                cf, lf, qf = coefficients(rest, selected, vt)
                if source not in gather:
                    bounce = [d+b for d, b in zip(direct, bounce, strict=True)]
                    direct = [0.]*len(bounce)
                cg, lg, qg = coefficients(bounce, direct, vg)
                terms.append((cf+cg, lf, qf, lg, qg))
            slots[oi].append(tuple(sum(v)/target**2 for v in zip(*terms)))

    def rank(f, g):
        # Only the independent streams of this recording may be added this way.
        return sorted(((math.sqrt(max(c + f*(lf+f*qf) + g*(lg+g*qg)
                                      for c, lf, qf, lg, qg in leaves)), oi)
                       for oi, leaves in slots.items()), reverse=True)
    return rank


def report(label, rows):
    misses = [oi for ratio, oi in rows if ratio > 1]
    worst, oi = rows[0]
    print(f'{label:30} {len(misses):2}/{len(rows)}  worst {worst:.6f} at {oi}', misses[:8])


rank = model()
report('observed', rank(1, 1))
report('east alone', rank(0, 1))
report('direct alone', rank(1, 0))
report('block + direct', model((BLOCK,))(0, 0))
report('block, wall + direct', model((BLOCK, WALL))(0, 0))
report('block, plinth + direct', model((BLOCK, PLINTH))(0, 0))
report('solar east + direct', model(forward=('sun',))(0, 0))
report('east + solar direct', model(gather=('sun',))(0, 0))
report('east + sun and sky direct', model(gather=SUN_SKY)(0, 0))
report('east + all direct', rank(0, 0))

# The maximum normalized variance is convex along each of these lines.
# Feasible at zero and infeasible at one implies a single upper boundary.
for label, line in [('common', lambda x: (x, x)), ('direct', lambda x: (0, x)),
                    ('forward', lambda x: (x, 0)), ('direct if F/16', lambda x: (1/16, x)),
                    ('forward if D/16', lambda x: (x, 1/16))]:
    lo, hi = 0., 1.
    assert rank(*line(lo))[0][0] <= 1 < rank(*line(hi))[0][0]
    for _ in range(40):
        mid = (lo+hi)/2
        if rank(*line(mid))[0][0] <= 1:
            lo = mid
        else:
            hi = mid
    print(f'{label:20} remaining amplitude {lo:.6f} (divide by {1/lo:.3f})')
