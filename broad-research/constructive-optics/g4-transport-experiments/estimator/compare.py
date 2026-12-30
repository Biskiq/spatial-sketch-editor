"""Two ways to spend a solve, judged alike: exact pooled variance (within + between runs) on common frozen targets,
plus per-stream spatial agreement on base tiles (so localized spatial biases cannot hide behind room-wide sums).

  compare.py <folder> <runs of A, comma> <runs of B, comma>

Exact 1x-solve variance pooled over K independent R=8 runs (df = 8K - 1):
  v_pool = (7*K * mean(v_within) + (K - 1) * var_between(run_means)) / (8*K - 1)
"""
import math, sys
import numpy as np
from read import load, missed, slots_of


def arm(folder, tags):
    runs = [load(folder, t) for t in tags]
    sets = [{g[0]: i for i, g in enumerate(r['goals'])} for r in runs]
    alone = [int(missed(r['var'].sum(0), r['goals'])[0].sum()) for r in runs]
    return runs, sets, alone, [math.sqrt(sum(r['noise'].values())) for r in runs]


folder, a, b = sys.argv[1], sys.argv[2].split(','), sys.argv[3].split(',')
assert len(a) == len(b), 'as many runs of each'
K = len(a)
A, B = arm(folder, a), arm(folder, b)
common = [k for k in A[1][0] if all(k in s for s in A[1] + B[1])]


def extract(side):
    means, vars_, s_means, s_vars = [], [], [], []
    for r, at in zip(side[0], side[1]):
        start = np.cumsum([0] + [g[2] for g in r['goals']])
        rows = [at[k] for k in common]
        first, size = start[rows], np.array([r['goals'][i][2] for i in rows])
        take = np.concatenate([np.arange(f, f + n) for f, n in zip(first, size)]) if (size > 1).any() else first
        means.append(r['mean'].sum(0)[take])
        vars_.append(r['var'].sum(0)[take])
        s_means.append(r['mean'][:, take])
        s_vars.append(r['var'][:, take])
    M = np.array(means)      # (K, slots)
    V = np.array(vars_)      # (K, slots)
    m_bar = M.mean(0)
    v_within = V.mean(0)
    if K > 1:
        v_between = ((M - m_bar) ** 2).sum(0) / (K - 1)
        v_pool = (7 * K * v_within + (K - 1) * v_between) / (8 * K - 1)
    else:
        v_pool = v_within
    goals = [side[0][0]['goals'][side[1][0][k]] for k in common]
    return v_pool, m_bar, goals, np.array(s_means), np.array(s_vars)


va, ma, ga, sma, sva = extract(A)
vb, mb, gb, smb, svb = extract(B)
print('common goals', len(common), 'of', len(A[0][0]['goals']), 'and', len(B[0][0]['goals']))
for name, side, tags in (('A', A, a), ('B', B, b)):
    print(name, tags, 'each run says missed', side[2], 'field', ['%.3f%%' % (100 * f) for f in side[3]])

# Judge both arms on the SAME common frozen target (ga, from arm A[0]) to prevent target drift
ha, group, _, _ = missed(va, ga)
hb, _, _, _ = missed(vb, ga)
print(f'missed by exact {8*K-1}-df pooled noise (common target): A {int(ha.sum())}  B {int(hb.sum())} ({100*(hb.sum()-ha.sum())/max(ha.sum(),1):+.1f}%)')
for g in sorted(set(group)):
    na, nb = int(ha[group == g].sum()), int(hb[group == g].sum())
    print(f'  {g:26s} {na:6d} {nb:6d}  ({100*(nb-na)/max(na,1):+5.1f}%)   of {int((group == g).sum())}')

se = np.sqrt((va + vb) / K)
ok = se > 1e-12
z = (mb - ma)[ok] / se[ok]
print('z of all goals (B-A): mean %+.3f, rms %.3f, beyond 4: %d of %d; whole light B/A %.5f' % (
    z.mean(), math.sqrt((np.clip(z, -10, 10) ** 2).mean()), int((abs(z) > 4).sum()), len(z), mb.sum() / ma.sum()))

# Per-stream spatial agreement on base tiles (catches localized spatial bias like non-equal-triangle mapping)
of, _, _ = slots_of(ga)
bt_slots = np.where(np.array([g[1] == 'flux:base-tile' for g in ga])[of])[0]
print('per-stream spatial agreement on base-tiles (B vs A):')
for s_idx, sname in enumerate(A[0][0]['names']):
    msa, msb = sma[:, s_idx, bt_slots].mean(0), smb[:, s_idx, bt_slots].mean(0)
    vsa, vsb = sva[:, s_idx, bt_slots].mean(0) / K, svb[:, s_idx, bt_slots].mean(0) / K
    se_s = np.sqrt(vsa + vsb)
    ok_s = (se_s > 1e-12) & ((msa > 0) | (msb > 0))
    if ok_s.sum() < 100:
        continue
    zs = (msb[ok_s] - msa[ok_s]) / se_s[ok_s]
    print(f'  {sname:28s} sum B/A={msb[ok_s].sum()/max(msa[ok_s].sum(),1e-30):.5f} | '
          f'z_mean={zs.mean():+.3f} z_med={np.median(zs):+.3f} z_rms={math.sqrt((np.clip(zs,-10,10)**2).mean()):.3f} |z|>5:{int((abs(zs)>5).sum()):4d}')
