"""Production's flux by source beside the reference, at two counts: ladder.py <reference prefix> <captures at the shipped count>... -- <captures at more>...
Every capture has its own salt. Its flux is one draw; errors come from the spread between captures."""
import sys, math
import json
import numpy as np
from scipy import stats
from outliers import field, W
split = sys.argv.index('--')
prefix, arms = sys.argv[1], (sys.argv[2:split], sys.argv[split + 1:])
print(f'{"source":20s} {"reference":>20s}   ' + '   '.join(f'{len(a)} captures, gap to the reference (95%)   ' for a in arms) + 'more against shipped')
for l in json.load(open(f'{arms[0][0]}/field.json'))['sources']:
    b = np.array([np.array(x.split()[2:], float).reshape(7, 3) @ W for x in open(f'{prefix}.{l}.batches') if x.split()[1] == 'all'])[:, [1, 2, 3, 5]].sum(1)
    ref, se = b.mean(), b.std(ddof=1) / len(b) ** .5
    got = [np.array([field(f, l)[1].sum() for f in a]) for a in arms]
    line = f'{l:20s} {ref:12.7g} ±{se / ref:.3%}  '
    for g in got:
        s = g.std(ddof=1) / len(g) ** .5
        both = math.hypot(s, se); dof = both ** 4 / (s ** 4 / (len(g) - 1) + se ** 4 / (len(b) - 1))
        t = (g.mean() - ref) / both
        line += f' {g.mean():12.7g} {(g.mean() / ref - 1):+8.3%} ±{stats.t.ppf(.975, dof) * both / ref:.3%} p {2 * stats.t.sf(abs(t), dof):.2g}  '
    print(line + f' {got[1].mean() / got[0].mean() - 1:+.3%}')
