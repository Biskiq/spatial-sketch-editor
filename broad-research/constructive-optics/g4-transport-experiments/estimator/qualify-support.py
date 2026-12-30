"""Which support rule may call a goal met? python3 -B qualify-support.py <runs folder> <tag prefix, e.g. gq_cand_> <count>

Judges each rule on the same runs: statuses of one solve against the pooled standard error of all of them.
`strict` must reproduce what the solve itself said, or the capture cannot be trusted.
"""
import json
import os
import sys

import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from read import load

folder, prefix, K = sys.argv[1], sys.argv[2], int(sys.argv[3])
tags = [f'{prefix}{i}' for i in range(1, K + 1)]
runs = [load(folder, t) for t in tags]
support = [json.load(open(f'{folder}/{t}/support.json')) for t in tags]
names = [{g[0]: i for i, g in enumerate(r['goals'])} for r in runs]
common = [k for k in names[0] if all(k in n for n in names)]
target = np.array([runs[0]['goals'][names[0][k]][3] for k in common])
n = len(common)
M, V = [], []
for r, at in zip(runs, names):
    start = np.cumsum([0] + [g[2] for g in r['goals']])
    take = np.concatenate([np.arange(start[at[k]], start[at[k] + 1]) for k in common])
    M.append(r['mean'].sum(0)[take])
    V.append(r['var'].sum(0)[take])
M, V = np.array(M), np.array(V)
pool = (7 * K * V.mean(0) + (K - 1) * M.var(0, ddof=1)) / (8 * K - 1)
of = np.repeat(np.arange(n), [runs[0]['goals'][names[0][k]][2] for k in common])


def most(x):
    out = np.zeros(n)
    np.maximum.at(out, of, x)
    return out


ratio = np.sqrt(most(pool)) / np.maximum(target, 1e-300)
severe = ratio > 2
light = most(M.mean(0))

rules = {
    # A source cannot vouch for a goal it lights by fewer than `floor` roots in some replicate.
    'strict (32 roots)': 32,
    'collapse only': 1,
}
totals = {name: {} for name in rules}
for k, (r, at, sup) in enumerate(zip(runs, names, support)):
    index = np.array([at[c] for c in common])
    goals = r['goals']
    status = np.array([goals[i][4] for i in index])
    se = np.array([np.nan if goals[i][5] is None else goals[i][5] for i in index])
    dark = most(M[k]) == 0
    collapse = (light > 0) & dark
    fewest = np.full(n, np.inf)
    for s in sup.values():
        lit = np.array(s['out'][0::2])[index]
        fewest = np.minimum(fewest, np.where(lit >= 0, lit, np.inf))
    subsets = {
        'severe or collapsed': severe | collapse,
        'collapsed (no light seen)': collapse,
        'severe with light': severe & ~dark,
        'severe, light, under 32 roots': severe & ~dark & (fewest < 32),
        'boundary 1<SE/T<=1.5': (ratio > 1) & (ratio <= 1.5),
    }
    for name, floor in rules.items():
        unproven = np.zeros(n, bool)
        for s in sup.values():
            lit = np.array(s['out'][0::2])[index]
            expected = np.array(s['out'][1::2])[index] > 0
            unproven |= (lit >= 0) & (lit < floor)
            if not (s['counted'] and s['elsewhere']):
                unproven |= expected & (lit < 0)
        # As the solve tells it: over target is missed; within, a goal that is unproven is unsupported.
        told = status.copy()
        judged = np.isin(status, ['met', 'unsupported']) & (target > 0) & (se <= target)
        told[judged] = np.where(unproven[judged], 'unsupported', 'met')
        if name.startswith('strict'):
            differs = int((told != status).sum())
            print(f'{tags[k]}: strict rule differs from the solve on {differs} goals; '
                  f'collapsed {int(collapse.sum())}')
        out = totals[name]
        for word in ('met', 'missed', 'unsupported', 'limited'):
            out.setdefault(word, []).append(int((told == word).sum()))
        for subset, among in subsets.items():
            own = out.setdefault(subset, [0, 0])
            own[0] += int((among & (told == 'met')).sum())
            own[1] += int(among.sum())

for name, out in totals.items():
    print(f'\n== {name}')
    for word in ('met', 'missed', 'unsupported', 'limited'):
        print(f'  {word:12s} per solve {out[word]}')
    for subset, value in out.items():
        if subset in ('met', 'missed', 'unsupported', 'limited'):
            continue
        false, of_all = value
        rate = 100 * false / max(of_all, 1)
        gate = '' if subset.startswith('boundary') else ('  PASS' if rate < 5 else '  FAIL')
        print(f'  false passes, {subset:32s} {false:7d} of {of_all:7d}  {rate:6.2f}%{gate}')
