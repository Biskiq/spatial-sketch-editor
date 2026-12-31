"""Light that met polished metal first, or glass first, both references beside each other: histories.py <folder of scored runs> [holdout]
Percent of all light of the sensors together, ± standard error of the difference, and the number of standard errors.
"First" is counted from the light. `results/histories.txt` of v1 was made by the reader of its own commit."""
import sys
import numpy as np
import evidence

hold = sys.argv[2] if len(sys.argv) > 2 else 'holdout-3'
METAL = (6, 'flat panel'), (7, 'ball'), (8, 'cylinder')
for room in 'gallery', 'hall':
    for kind, q in ('frozen', room), ('holdout-3', f'{room}-{hold}'):
        names = evidence.sensors(f'sensors/{q}.txt'); lights, suns = evidence.lights(room)
        flux = [n for n in names if not n.endswith(('.matte', '.gloss'))]
        for l in lights:
            base = f'{sys.argv[1]}/{room}-{kind}-'
            (x, a), (_, b) = (evidence.run(base + s, l, names, 8) for s in 'FR')
            glass = evidence.run(base + 'R-glass', l, names, 8)[1] if l in suns else None
            whole = sum(x[n].sum(1).mean() for n in flux); out = []
            def tell(name, classes, firsts):
                u, v = (sum(m[n][:, classes][:, :, firsts, 0].sum((1, 2)) for n in flux) / whole * 100 for m in (a, b))
                e = [u, v]
                if glass: e.append(sum(glass[n][:, classes][:, :, firsts, 0].sum((1, 2)) for n in flux) / whole * 100)
                gap = sum(w.mean() for w in e[1:]) - u.mean(); se = (sum(w.var(ddof=1) for w in e) / 8) ** .5
                out.append(f'{name} {u.mean():.4f} / {u.mean() + gap:.4f} ({gap:+.4f} ±{se:.4f}, {gap / se if se else 0:+.1f})')
            for k, name in METAL: tell(name, [3, 4], [k])
            tell('glass first', [5, 6], list(range(10)))
            print(f'{room} {kind:9s} {l:21s} ' + '   '.join(out))
