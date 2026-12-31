"""Reads scored batches, or refuses them. A run counts only when it is whole: every light of the room, every frozen
sensor and every batch once, and every number finite. Anything else raises `Refused`, and nothing is judged."""
import os
import numpy as np
W = np.array([.2126, .7152, .0722])
CLASSES, FIRSTS = 7, 10
class Refused(Exception): pass
def lights(room, inputs='inputs'):
    """The lights of a room, and those that reverse cannot find through glass (its suns and moons)."""
    rows = [l.split() for l in open(f'{inputs}/{room}.txt') if l.strip() and l.split()[0] in ('distant', 'point', 'sky')]
    if not rows: raise Refused(f'{room}: no lights')
    return [r[1] for r in rows], {r[1] for r in rows if r[0] == 'distant'}
def sensors(path):
    names = []
    for line in open(path):
        v = line.split('#')[0].split()
        if not v: continue
        if len(v) not in (8, 11): raise Refused(f'{path}: {line.strip()}')
        names += [v[0]] if len(v) == 8 else [v[0] + '.matte', v[0] + '.gloss']
    if len(set(names)) != len(names): raise Refused(f'{path}: a sensor twice')
    return names
def batches(path, names, count):
    """{sensor: [batch, class]} as luma, with batches in the order of their ids."""
    if not os.path.exists(path): raise Refused(f'{path}: missing')
    got = {}
    for i, line in enumerate(open(path), 1):
        v = line.split()
        if len(v) > 1 and v[1] in ('all', 'ledger'): continue # forward's own sums
        where = f'{path}:{i}'
        if len(v) != 2 + 3 * CLASSES: raise Refused(f'{where}: {len(v)} fields')
        try: b, x = int(v[0]), np.array(v[2:], float)
        except ValueError: raise Refused(f'{where}: not a number')
        if not np.isfinite(x).all(): raise Refused(f'{where}: not finite')
        if v[1] not in names: raise Refused(f'{where}: unknown sensor {v[1]}')
        if not 0 <= b < count: raise Refused(f'{where}: batch {b}')
        if (v[1], b) in got: raise Refused(f'{where}: {v[1]} batch {b} twice')
        got[v[1], b] = x.reshape(CLASSES, 3) @ W
    lost = [f'{n} {b}' for n in names for b in range(count) if (n, b) not in got]
    if lost: raise Refused(f'{path}: {len(lost)} missing, first {lost[0]}')
    out = {n: np.array([got[n, b] for b in range(count)]) for n in names}
    for n, v in out.items():
        if count > 1 and v.any() and len(np.unique(v.sum(1))) < count and (v != 0).any(1).all() and v.sum(1).std() > 0:
            raise Refused(f'{path}: {n} has the same batch under two ids')
    return out
def modes(path, names, count):
    """{sensor: [batch, class, first, (sum, hits, largest)]}; a history without a line was not met."""
    if not os.path.exists(path): raise Refused(f'{path}: missing')
    out = {n: np.zeros((count, CLASSES, FIRSTS, 3)) for n in names}; seen = set()
    for i, line in enumerate(open(path), 1):
        v = line.split()
        try: b, n, c, f = int(v[0]), v[1], int(v[2]), int(v[3]); x = np.array(v[4:], float); assert len(x) == 3 and np.isfinite(x).all() and n in out and 0 <= b < count and 0 <= c < CLASSES and 0 <= f < FIRSTS
        except (ValueError, IndexError, AssertionError): raise Refused(f'{path}:{i}: malformed')
        if (n, b, c, f) in seen: raise Refused(f'{path}:{i}: twice')
        seen.add((n, b, c, f)); out[n][b, c, f] = x
    return out
def run(prefix, light, names, count, kinds=range(CLASSES)):
    """Batches and histories of one light, which must tell the same light."""
    x, m = batches(f'{prefix}.{light}.batches', names, count), modes(f'{prefix}.{light}.modes', names, count)
    for n in names:
        for c in kinds:
            a, b = x[n][:, c], m[n][:, c, :, 0].sum(1)
            if np.abs(a - b).max() > 1e-6 * max(np.abs(a).max(), 1e-300) and np.abs(a - b).max() > 1e-12 * np.abs(x[n]).max(): raise Refused(f'{prefix}.{light}: {n} class {c} is not the sum of its histories')
    return x, m
