"""Paired comparison of shipped and candidate runs. python3 -B paired.py <runs folder> timing|misses|edits
Runs are probe.mjs folders tagged <g|h><t|p|e>_<ship|cand>_<salt>: scene, then timing, pooled or edits."""
import json, math, os, sys
import numpy as np
HERE = os.path.abspath(sys.argv[1])
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
from read import load, slots_of

T95 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365}
arm = lambda tag: json.load(open(f'{HERE}/{tag}/arm.json'))
ready = lambda tag: os.path.exists(f'{HERE}/{tag}/arm.json')
FALLBACK = ('fallback', 'light-budget', 'brought', 'refused')

def paired(a, b):
    d = np.array(b) - np.array(a)
    half = T95[len(d) - 1] * d.std(ddof=1) / math.sqrt(len(d)) if len(d) > 1 else float('nan')
    return f'ship {np.mean(a):.2f}  cand {np.mean(b):.2f}  diff {d.mean():+.2f} [{d.mean()-half:+.2f}, {d.mean()+half:+.2f}]  cand faster {int((d < 0).sum())}/{len(d)}'

def flags(tag):
    return sorted({l for r in arm(tag)['raw'] for l in json.dumps(r.get('told') or {}).split('"') if any(f in l for f in FALLBACK) and len(l) < 80})

mode = sys.argv[2]
for w, s in (('gallery', 'g'), ('hall', 'h')):
    print('==', w)
    if mode == 'timing':
        ids = [i for i in range(1, 9) if ready(f'{s}t_ship_{i}') and ready(f'{s}t_cand_{i}')]
        for key, of in (('lit s', lambda r: r['clocks']['lit']), ('total s', lambda r: r['timingsMs']['total'] / 1000)):
            print(' ', key, paired(*[[of(arm(f'{s}t_{a}_{i}')['raw'][0]) for i in ids] for a in ('ship', 'cand')]))
        for a in ('ship', 'cand'):
            runs = [arm(f'{s}t_{a}_{i}') for i in ids]
            print(' ', a, 'field %', [round(100 * r['raw'][0]['fieldNoise']['relativeRms'], 2) for r in runs],
                  'roots', sorted({r['raw'][0]['stages'].get('rootsTraced') for r in runs}),
                  'heads', sorted({(r['head'][:9], r['changed']) for r in runs}),
                  'flags', sorted({f for i in ids for f in flags(f'{s}t_{a}_{i}')}))
    elif mode == 'misses':
        ids = [i for i in range(1, 9) if ready(f'{s}p_ship_{i}') and ready(f'{s}p_cand_{i}')]
        print('  salts', ids)
        for a in ('ship', 'cand'):
            runs = [load(HERE, f'{s}p_{a}_{i}') for i in ids]
            K = len(runs)
            names = [{g[0]: i for i, g in enumerate(r['goals'])} for r in runs]
            common = [k for k in names[0] if all(k in n for n in names)]
            goals = [runs[0]['goals'][names[0][k]] for k in common]
            target = np.array([g[3] for g in goals])
            worst_pool, means, told = [], [], []
            M, V = [], []
            for r, n in zip(runs, names):
                start = np.cumsum([0] + [g[2] for g in r['goals']])
                take = np.concatenate([np.arange(start[n[k]], start[n[k] + 1]) for k in common])
                M.append(r['mean'].sum(0)[take]); V.append(r['var'].sum(0)[take])
                told.append([r['goals'][n[k]][4] for k in common])
            M, V = np.array(M), np.array(V)
            pool = (7 * K * V.mean(0) + (K - 1) * M.var(0, ddof=1)) / (8 * K - 1)
            of = np.repeat(np.arange(len(goals)), [g[2] for g in goals])
            def most(x):
                out = np.zeros(len(goals)); np.maximum.at(out, of, x); return out
            ratio = np.sqrt(most(pool)) / np.maximum(target, 1e-300)
            light = most(M.mean(0))
            told = np.array(told)
            severe = ratio > 2
            collapse = (light > 0) & np.array([most(M[i]) == 0 for i in range(K)])
            bad = severe[None, :] | collapse
            false = (told == 'met') & bad
            gray = (ratio > 1) & (ratio <= 1.5)
            print(f'  {a}: pooled SE>2T {int(severe.sum())}, zero-hit collapses per solve {collapse.sum(1).tolist()}, '
                  f'false passes {int(false.sum())} of {int(bad.sum())} severe goal-solves ({100*false.sum()/max(bad.sum(),1):.2f}%); '
                  f'1<SE/T<=1.5: {int(gray.sum())} goals, told met in {int(((told=="met") & gray[None,:]).sum())} of {int(gray.sum())*K}')
            print(f'    told met/solve {(told=="met").sum(1).tolist()}  field % {[round(100*math.sqrt(sum(r["noise"].values())),2) for r in runs]}')
    elif mode == 'edits':
        ids = [i for i in range(1, 4) if ready(f'{s}e_ship_{i}') and ready(f'{s}e_cand_{i}')]
        for at, step in enumerate(('cold', 'relight', 'move', 'undo')):
            print(' ', step.ljust(8), paired(*[[arm(f'{s}e_{a}_{i}')['raw'][at]['clocks']['lit'] for i in ids] for a in ('ship', 'cand')]))
            for a in ('ship', 'cand'):
                print('     ', a, 'roots', [arm(f'{s}e_{a}_{i}')['raw'][at]['stages'].get('rootsTraced') for i in ids])
