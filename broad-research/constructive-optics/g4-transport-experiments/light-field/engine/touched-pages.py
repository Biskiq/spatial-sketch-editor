"""Which cells and pages hold a deposit that an edit changed? Compares the same named paths before and after it."""
import collections
import json
import sys
from math import floor


def load(name):
    out = {}
    for source, rows in json.load(open(f'{sys.argv[1]}/{name}.json')).items():
        out[source] = collections.defaultdict(list)
        for root, chart, cell, u, v, w in rows:
            out[source][root].append((chart, cell, u, v, w))
    return out


def place(deposit, size):
    chart, cell, u, v, _ = deposit
    return (chart, floor(u / size), floor(v / size)) if size else (chart, cell)


before = load('before')
print('Nothing moved: every deposit is the same:', before == load('again'))
print(f'{"moved 0.5 m":14}{"source":8}{"paths that land":>16}{"changed":>9}{"12.5 cm cells":>15}{"touched":>9}{"0.5 m pages":>13}{"touched":>9}{"1 m pages":>11}{"touched":>9}')
for name in ('bench-west', 'bench-centre', 'plinth', 'glass-orb'):
    after, total = load(name), collections.Counter()
    rows = []
    for source in before:
        a, b = before[source], after[source]
        paths = set(a) | set(b)
        changed = [r for r in paths if a.get(r) != b.get(r)]
        row = [len(paths), len(changed)]
        for size in (0, 0.5, 1.0):
            lit = {place(d, size) for x in (a, b) for l in x.values() for d in l}
            touched = {place(d, size) for r in changed for d in set(a.get(r, [])) ^ set(b.get(r, []))}
            row += [len(lit), len(touched)]
        rows.append((source, row))
        total.update(dict(enumerate(row)))
    for source, r in rows + [('all', [total[i] for i in range(8)])]:
        cell = lambda i, w: f'{r[i]:{w}}{100 * r[i + 1] / max(1, r[i]):8.1f}%'
        print(f'{name:14}{source:8}' + cell(0, 16) + cell(2, 15) + cell(4, 13) + cell(6, 11))
