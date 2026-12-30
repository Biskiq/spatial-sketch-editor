"""Reads what probe.mjs wrote. Usage: read.py <folder> <tag> [<tag> ...]; several tags are pooled as independent runs."""
import collections, json, math, os, sys
import numpy as np

def load(folder, tag):
    base = f'{folder}/{tag}/'
    head = json.load(open(base + 'slots.json'))
    raw = np.fromfile(base + 'slots.bin', dtype=np.float32).astype(float)
    n, k = head['slots'], len(head['streams'])
    raw = raw.reshape(k, n, 2)
    names = [s['sourceId'] + '|' + s['technique'] for s in head['streams']]
    if os.path.exists(base + 'noise.json'): noise = json.load(open(base + 'noise.json'))['parts']
    else:  # Light that left the GPU is reconstructed elsewhere, and only its whole noise is known.
        noise = {'all|all': json.load(open(base + 'arm.json'))['raw'][0]['fieldNoise']['relativeRms'] ** 2}
    return dict(names=names, mean=raw[:, :, 0], var=raw[:, :, 1], goals=head['goals'], noise=noise, streams=head['streams'])

def slots_of(goals):
    """The goal of every slot, the group of every goal and its target."""
    of = np.repeat(np.arange(len(goals)), [g[2] for g in goals])
    return of, np.array([g[1] for g in goals]), np.array([g[3] for g in goals])

def missed(var, goals):
    """Goals whose largest slot variance is over the target: the shipped test, which divides se by target."""
    of, group, target = slots_of(goals)
    worst = np.zeros(len(goals))
    np.maximum.at(worst, of, var)
    return worst > target ** 2, group, worst, target

if __name__ == '__main__':
    folder, tags = sys.argv[1], sys.argv[2:]
    runs = [load(folder, t) for t in tags]
    names = runs[0]['names']
    assert all(r['names'] == names and len(r['goals']) == len(runs[0]['goals']) for r in runs)
    var = np.mean([r['var'] for r in runs], axis=0)
    for t, r in zip(tags, runs):
        m, group, _, _ = missed(r['var'].sum(0), r['goals'])
        told = collections.Counter(g[4] for g in r['goals'])
        print(t, 'field %.3f%%' % (100 * math.sqrt(sum(r['noise'].values()))), 'missed', int(m.sum()), dict(collections.Counter(group[m])), 'told', dict(told))
    parts = collections.defaultdict(list)
    for r in runs:
        for name, v in r['noise'].items(): parts[name].append(v)
    total = sum(np.mean(v) for v in parts.values())
    print('\nfield noise by stream: share of squares, and the spread of that part between runs')
    for name, v in sorted(parts.items(), key=lambda kv: -np.mean(kv[1])):
        print(f'  {name:34s} {np.mean(v)/total:8.4f}  {np.std(v)/max(np.mean(v),1e-300):.2f}')
    goals = runs[0]['goals']
    m, group, worst, target = missed(var.sum(0), goals)
    of, _, _ = slots_of(goals)
    print('\npooled variance over', len(runs), 'runs: missed', int(m.sum()), 'of', len(goals), dict(collections.Counter(group[m])))
    # For every missed goal its worst slot, and which streams make its variance.
    total_slot = var.sum(0)
    order = np.lexsort((-total_slot, of))
    first = order[np.r_[True, of[order][1:] != of[order][:-1]]]
    at = first[m]
    share = var[:, at] / total_slot[at]
    print('\nof missed goals: mean share of the variance, dominant in, and goals met if this stream alone were exact')
    for k, name in enumerate(names):
        if share[k].mean() < 5e-4: continue
        cured = (total_slot[at] - var[k, at] <= target[m] ** 2).sum()
        print(f'  {name:34s} {share[k].mean():7.3f} {(share.argmax(0) == k).sum():6d} {cured:6d}')
    ratio = np.sqrt(worst[m]) / target[m]
    print('  se over target of missed goals, quantiles 10 50 90 99 100:', np.round(np.quantile(ratio, [.1, .5, .9, .99, 1]), 2))
