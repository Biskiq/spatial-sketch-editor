"""What another division of the same work would leave, from variances that probe.mjs measured.

  allocate.py <folder> <costs.json> <train tags, comma> <test tags, comma>

Variance of a stream falls as one over its samples. Plans are found on the train runs and judged on the
test runs, which share no random number with them. Work is GPU milliseconds of costs.json."""
import json, math, sys
import numpy as np
from read import load, missed, slots_of

folder, costs, train, test = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3].split(','), sys.argv[4].split(',')
pool = lambda tags: [load(folder, t) for t in tags]
A, B = pool(train), pool(test)
names, goals = A[0]['names'], A[0]['goals']
of, group, target = slots_of(goals)
mean_var = lambda runs: np.mean([r['var'] for r in runs], axis=0)
def noise_of(runs):
    """Squared field noise by stream; the two kinds of gathered light are asked for together."""
    out = np.zeros(len(names))
    for r in runs:
        for name, v in r['noise'].items():
            source, kind = name.split('|')
            out[names.index(source + '|' + {'direct': 'gather', 'reflected': 'gather'}.get(kind, kind))] += v / len(runs)
    return out
va, vb, fa, fb = mean_var(A), mean_var(B), noise_of(A), noise_of(B)
cost = np.array([costs.get(n, 0.0) for n in names])
free = [k for k, n in enumerate(names) if cost[k] > 0]
starts = np.flatnonzero(np.r_[True, of[1:] != of[:-1]])
aimed = target[of[starts]] > 0   # a goal without a target is unsupported, and no plan can meet it
STEPS = range(-3, 7)

def count(var, fld, scale):
    v = (var / scale[:, None]).sum(0)
    m, _, _, _ = missed(v, goals)
    return int(m.sum()), 100 * math.sqrt((fld / scale).sum())

def plan(budget, objective):
    """Doubles the stream whose doubling removes most of the objective for its cost, from the least of every one."""
    e = np.full(len(names), 0)
    e[free] = STEPS[0]
    v = (va / (2.0 ** e)[:, None])
    while True:
        spent = (cost * 2.0 ** e).sum()
        best, rate = -1, 0
        whole = v.sum(0)
        base = objective(whole, fa, e)
        for k in free:
            if e[k] >= STEPS[-1] or spent + cost[k] * 2.0 ** e[k] > budget * 1.0001: continue
            e2 = e.copy(); e2[k] += 1
            gain = (base - objective(whole - v[k] / 2, fa, e2)) / (cost[k] * 2.0 ** e[k])
            if gain > rate: best, rate = k, gain
        if best < 0: return e
        e[best] += 1; v[best] /= 2

def field(v, fld, e): return (fld / 2.0 ** e).sum()
def unmet(v, fld, e):
    """Goals missed, softly: x^2/(1+x^2) of x = the worst variance of a goal over its target squared."""
    x2 = (np.maximum.reduceat(v, starts)[aimed] / target[of[starts]][aimed] ** 2) ** 2
    return (x2 / (1 + x2)).sum()
if __name__ == '__main__':
    now = cost.sum()
    one = np.ones(len(names))
    print('work now %.0f ms' % now, '| shipped: missed %d, field %.3f%% on test' % count(vb, fb, one))
    for share in (0.25, 0.5, 0.75, 1, 1.5, 2, 4):
        for label, objective in (('field', field), ('goals', unmet)):
            e = plan(now * share, objective)
            s = 2.0 ** e
            print('%4.2fx %-6s missed %6d field %.3f%%  work %.2f  ' % (share, label, *count(vb, fb, s), (cost * s).sum() / now), {names[k]: int(e[k]) for k in free if e[k]})
    for share in (0.25, 0.5, 2, 4):
        s = np.where(cost > 0, share, 1.0)
        print('%4.2fx same   missed %6d field %.3f%%' % (share, *count(vb, fb, s)))
