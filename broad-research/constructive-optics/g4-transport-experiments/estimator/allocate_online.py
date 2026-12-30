"""Hardware-independent, decoupled online photon allocator (Phase 1: field-noise limit with margin;
Phase 2: minimize unmet regional goals under deterministic photon-work budget).

  python3 allocate_online.py <folder> <train tags, comma> <test tags, comma> [budget_mult=1.0,2.6,3.4]

Unlike allocate.py (which mixed gather and forward photons using hardware- and scene-specific GPU-ms
tables where sun|gather / forward already varied 7x between Gallery and Hall on the same M2), this
allocator governs ONLY forward photon root counts using a deterministic photon-work budget (roots,
or pilot meanWork per root in production). Adaptive direct gathering (IND_BYPLACE) runs independently
on its own local variance targets, keeping plans deterministic, replayable, and hardware-scalable.
"""
import math
import sys
import numpy as np
from read import load, missed, slots_of


def load_side(folder, tags):
    runs = [load(folder, t) for t in tags]
    names = runs[0]['names']
    goals = runs[0]['goals']
    var = np.mean([r['var'] for r in runs], axis=0)
    fld = np.zeros(len(names))
    for r in runs:
        for k, v in r['noise'].items():
            src, kind = k.split('|')
            mapped = src + '|' + {'direct': 'gather', 'reflected': 'gather'}.get(kind, kind)
            if mapped in names:
                fld[names.index(mapped)] += v / len(runs)
    return names, goals, var, fld


def allocate_photons(names, goals, var_train, fld_train, mult=3.0, field_margin=0.04, max_exp=3):
    """Allocate forward photon exponents e_i in {0..max_exp} (scale = 2^e_i, min 1x = 32,768 roots/rep).
    Phase 1: greedily double the source reducing squared field noise most per added root until
             predicted field RMS <= field_margin (4% margin for 5% limit).
    Phase 2: spend remaining root budget to minimize soft unmet goals x^2/(1+x^2).
    """
    of, _, target = slots_of(goals)
    starts = np.flatnonzero(np.r_[True, of[1:] != of[:-1]])
    aimed = target[of[starts]] > 0
    T2 = target[of[starts]][aimed] ** 2

    fwd = [k for k, n in enumerate(names) if n.endswith('|forward')]
    n_fwd = len(fwd)
    budget = mult * n_fwd
    e = np.zeros(len(names), dtype=int)

    def scale_of(exp_vec):
        return 2.0 ** exp_vec

    def pred_field_sq(exp_vec):
        return float((fld_train / scale_of(exp_vec)).sum())

    def soft_unmet(exp_vec):
        v = (var_train / scale_of(exp_vec)[:, None]).sum(0)
        x2 = (np.maximum.reduceat(v, starts)[aimed] / T2) ** 2
        return float((x2 / (1.0 + x2)).sum())

    # Phase 1: field-noise limit with margin
    while pred_field_sq(e) > field_margin ** 2:
        spent = float(sum(2 ** e[k] for k in fwd))
        best_k, best_gain = -1, 0.0
        base = pred_field_sq(e)
        for k in fwd:
            add = 2 ** e[k]
            if e[k] >= max_exp or spent + add > budget + 1e-9:
                continue
            e2 = e.copy()
            e2[k] += 1
            gain = (base - pred_field_sq(e2)) / add
            if gain > best_gain:
                best_k, best_gain = k, gain
        if best_k < 0:
            break
        e[best_k] += 1

    # Phase 2: minimize unmet goals with remaining deterministic photon-work budget
    while True:
        spent = float(sum(2 ** e[k] for k in fwd))
        best_k, best_gain = -1, 0.0
        base = soft_unmet(e)
        for k in fwd:
            add = 2 ** e[k]
            if e[k] >= max_exp or spent + add > budget + 1e-9:
                continue
            e2 = e.copy()
            e2[k] += 1
            gain = (base - soft_unmet(e2)) / add
            if gain > best_gain:
                best_k, best_gain = k, gain
        if best_k < 0:
            break
        e[best_k] += 1

    return e, fwd


if __name__ == '__main__':
    folder = sys.argv[1]
    train = sys.argv[2].split(',')
    test = sys.argv[3].split(',')
    mults = [float(x) for x in sys.argv[4].split(',')] if len(sys.argv) > 4 else [1.0, 2.0, 2.625, 3.43]
    names, goals, va, fa = load_side(folder, train)
    _, _, vb, fb = load_side(folder, test)
    base_m = int(missed(vb.sum(0), goals)[0].sum())
    print(f'Train={train} Test={test} | shipped test: missed={base_m}, field={100*math.sqrt(fb.sum()):.3f}%')
    for mult in mults:
        e, fwd = allocate_photons(names, goals, va, fa, mult=mult)
        s = 2.0 ** e
        m_test = int(missed((vb / s[:, None]).sum(0), goals)[0].sum())
        f_test = 100.0 * math.sqrt((fb / s).sum())
        spent = sum(2 ** int(e[k]) for k in fwd) / len(fwd)
        chosen = {names[k].split('|')[0]: int(e[k]) + 3 for k in fwd if e[k] > 0}
        print(f'  budget {mult:4.2f}x (used {spent:4.2f}x): pred test missed={m_test:6d}, field={f_test:.3f}% | exp={chosen}')
