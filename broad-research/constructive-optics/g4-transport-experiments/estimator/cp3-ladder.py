"""One forward stream's base-tile total at each root count, unchanged shipped code against the candidate."""
import os, sys, json, math, numpy as np
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from read import load
folder = sys.argv[1]
T = {3: 3.182, 7: 2.365, 15: 2.131}
def one(tag, name):
    r = load(folder, tag)
    start = np.cumsum([0] + [g[2] for g in r['goals']])
    k = r['names'].index(name)
    slots = {g[0]: r['mean'][k, start[i]] for i, g in enumerate(r['goals']) if g[1] == 'flux:base-tile'}
    roots = [s['roots'] for s in r['streams'] if s['sourceId'] + '|' + s['technique'] == name][0]
    return slots, sum(roots)
for w, name in (('h', 'sun|forward'), ('g', 'sky-ground|forward')):
    print('==', w, name)
    ids = sorted(one(f'{w}p_ship_1', name)[0])
    def total(tag):
        slots, roots = one(tag, name)
        return sum(slots[k] for k in ids), roots, len(set(slots) ^ set(ids))
    a, b = one(f'{w}i1' if False else f'{w}i_1', name), one(f'{w}s_cand_1', name)
    same = np.array([a[0][k] for k in ids]), np.array([b[0][k] for k in ids])
    print(f'   shipped code at the candidate count vs candidate, salt a1: roots {a[1]} vs {b[1]}, total B/A {same[1].sum()/same[0].sum():.6f}, identical tiles {100*(same[0]==same[1]).mean():.2f}%')
    levels = {
        'shipped count, salts a1-8': [f'{w}p_ship_{i}' for i in range(1, 9)],
        'shipped count, salts b1-8': [f'{w}l_{i}' for i in range(1, 9)],
        'candidate count, a1-8': [f'{w}s_cand_{i}' for i in range(1, 9)],
        '4x candidate, shipped code': [f'{w}x_{i}' for i in range(1, 5)],
    }
    levels['shipped count, all 16'] = levels['shipped count, salts a1-8'] + levels['shipped count, salts b1-8']
    got = {}
    for label, tags in levels.items():
        rows = [total(t) for t in tags]
        x = np.array([r[0] for r in rows]); got[label] = x
        se = x.std(ddof=1) / math.sqrt(len(x))
        print(f'   {label:28s} roots {rows[0][1]:>9d}  mean {x.mean():.6g}  salt CV {100*x.std(ddof=1)/x.mean():5.2f}%  95% +/- {100*T[len(x)-1]*se/x.mean():.2f}%  (goal mismatch {rows[0][2]})')
    ref = got['4x candidate, shipped code']
    for label in ('shipped count, salts a1-8', 'shipped count, salts b1-8', 'shipped count, all 16', 'candidate count, a1-8'):
        x = got[label]
        d = x.mean() / ref.mean() - 1
        se = math.sqrt(x.var(ddof=1) / len(x) + ref.var(ddof=1) / len(ref)) / ref.mean()
        print(f'   {label:28s} against 4x: {100*d:+.2f}% (standard error {100*se:.2f}, t {d/se:+.2f})')
