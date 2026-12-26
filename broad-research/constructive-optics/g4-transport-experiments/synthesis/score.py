"""Zero observed fluctuations in named components on one fixed design."""
import collections
import gzip
import json
import math
import pathlib
import statistics
import sys

if len(sys.argv) == 1:
    with gzip.open(pathlib.Path(__file__).with_name('peaks.json.gz'), 'rt') as src:
        data = json.load(src)
else:
    data = json.loads((pathlib.Path(sys.argv[1])/'peaks.json').read_text())
groups = collections.defaultdict(list)
for o in data['peakRows']:
    groups[o['oi']].append(o)
print('roots, root-leaf rows, in peak supports', data['roots'], data['deposits'], data['n'])


def mask(label, source, first, second, third):
    if 'faint' in label and source not in ('sun', 'sky', 'sky-ground'):
        return True
    if 'east' in label and (source == 'sun' or 'all' in label) and 'pane-east' in first and 'exhibit-glass-block' in second:
        return 'twice' not in label or 'exhibit-glass-block' in third
    return 'trace' in label


def variance(xs):
    return statistics.variance(xs)/len(xs) if xs else 0.


print(len(groups), 'peak objectives')
for label in ('live', 'faint', 'trace', 'gather', 'direct', 'return', 'east twice',
              'east', 'east direct', 'east sun-direct', 'east twice direct', 'east gather', 'east all direct',
              *[f'east all direct /{d}' for d in (4,8,16,32)]):
    scale = 1/float(label.split('/')[-1]) if '/' in label else 0
    ratios = []
    for oi, oo in groups.items():
        o = oo[0]['o']
        target = max(o['fraction']*(sum(o['scaleBySource'])+sum(x['g'] for x in oo)),
                     o['floorFraction']*sum(o['floorBySource']))
        assert target > 0
        worst = 0
        for k in range(len(o['leaves'])):
            v = 0.
            for x, spec in zip(oo, data['sources'], strict=True):
                s = x['sourceId']
                assert spec['id'] == s and len(set(spec['n'])) == 1
                _, vt, vg, rows, direct, bounce = x['rows'][k]
                repl = [0.0]*8
                for path, r, second, third, z in rows:
                    factor = scale if mask(label, s, path, second, third) else 1
                    repl[r] += factor*z/spec['n'][r]
                actual = variance(repl)
                remove_direct = 'direct' in label and ('sun-direct' not in label or s == 'sun')
                remaining = variance([(scale*d if remove_direct else d) + (0 if label == 'return' else b)
                                      for d, b in zip(direct, bounce, strict=True)])
                if label == 'live':
                    assert math.isclose(actual, vt, rel_tol=1e-8, abs_tol=1e-12)
                    assert math.isclose(remaining, vg, rel_tol=1e-8, abs_tol=1e-12)
                v += actual
                if 'gather' not in label and not (label == 'faint' and mask(label, s, '', '', '')):
                    v += remaining
            worst = max(worst, math.sqrt(v))
        ratios.append((worst/target, oi, worst, target))
    print(label, sum(r > 1 for r, *_ in ratios), 'miss, worst', *[round(z, 4) for z in max(ratios)])
