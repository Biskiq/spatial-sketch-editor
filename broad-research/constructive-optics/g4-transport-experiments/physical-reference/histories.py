"""Light that met polished metal first, or glass first, both references beside each other. histories.py <folder of score.sh runs>
Percent of all light of the sensors together, ± standard error; reverse has no glass-first light, so forward's 95% bound stands there."""
import sys
import numpy as np
import evidence
from scipy import stats
for room in 'gallery', 'hall':
    for kind, q in ('frozen', room), ('holdout-2', room + '-holdout-2'):
        names = evidence.sensors(f'sensors/{q}.txt'); lights, suns = evidence.lights(room, 'inputs')
        flux = [n for n in names if not n.endswith(('.matte', '.gloss'))]
        for l in lights:
            (x, a), (y, b) = (evidence.run(f'{sys.argv[1]}/{room}-{kind}-{s}', l, names, 8) for s in 'FR')
            T = sum(x[n].sum(1).mean() for n in flux); out = []
            for k, name in (6, 'flat panel'), (7, 'ball'), (8, 'cylinder'):
                u, v = (sum(m[n][:, [3, 4], k, 0].sum(1) for n in flux) / T * 100 for m in (a, b))
                e = np.hypot(u.std(ddof=1), v.std(ddof=1)) / 8 ** .5; out.append(f'{name} {u.mean():.4f} / {v.mean():.4f} ({v.mean() - u.mean():+.4f} ±{e:.4f})')
            if l in suns:
                g = sum(x[n][:, 5:].sum(1) for n in flux) / T * 100; out.append(f'glass first {g.mean():.4f}, below {g.mean() + stats.t.ppf(.975, 7) * g.std(ddof=1) / 8 ** .5:.4f}')
            print(f'{room} {kind:9s} {l:21s} ' + '   '.join(out))
