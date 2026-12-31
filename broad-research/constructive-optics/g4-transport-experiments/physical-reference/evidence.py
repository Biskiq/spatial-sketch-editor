"""Reads scored batches, or refuses them. A run counts only when it is whole: every light of the room, every frozen
sensor and every batch once, and every number finite. Anything else raises `Refused`, and nothing is judged."""
import os
from pathlib import Path
import numpy as np
W = np.array([.2126, .7152, .0722])
CLASSES, FIRSTS = 7, 10
class Refused(Exception): pass
def lights(room, inputs='inputs'):
    """The lights of a room, and those that reverse cannot find through glass (its suns and moons)."""
    rows = [l.split() for l in Path(inputs, room + '.txt').read_text().splitlines() if l.strip() and l.split()[0] in ('distant', 'point', 'sky')]
    if len(set(r[1] for r in rows)) != len(rows): raise Refused(f'{room}: duplicate light')
    if not rows: raise Refused(f'{room}: no lights')
    return [r[1] for r in rows], {r[1] for r in rows if r[0] == 'distant'}
def sensors(path):
    names = []
    for line in Path(path).read_text().splitlines():
        v = line.split('#')[0].split()
        if not v: continue
        if len(v) not in (8, 11): raise Refused(f'{path}: {line.strip()}')
        names += [v[0]] if len(v) == 8 else [v[0] + '.matte', v[0] + '.gloss']
    if not names: raise Refused(f'{path}: no sensors')
    if len(set(names)) != len(names): raise Refused(f'{path}: a sensor twice')
    return names
def batches(path, names, count):
    """{sensor: [batch, class]} as luma, with batches in the order of their ids."""
    if count != 8: raise Refused(f"{path}: expected 8 batches")
    if not os.path.exists(path): raise Refused(f'{path}: missing')
    got = {}
    for i, line in enumerate(Path(path).read_text().splitlines(), 1):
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
def modes(path, names, count, *, historical=False):
    """{sensor: [batch, class, first, (sum, positive roots, largest absolute root, absolute mass)]}; a history without a line was not met."""
    if not os.path.exists(path): raise Refused(f'{path}: missing')
    out = {n: np.zeros((count, CLASSES, FIRSTS, 4)) for n in names}; seen = set()
    for i, line in enumerate(Path(path).read_text().splitlines(), 1):
        v = line.split()
        where = f'{path}:{i}'
        try:
            b, n, c, f = int(v[0]), v[1], int(v[2]), int(v[3])
            total, hits, top = float(v[4]), int(v[5]), float(v[6])
            absolute = abs(total) if historical else float(v[7])
        except (ValueError, IndexError):
            raise Refused(f'{where}: malformed')
        if (len(v) != (7 if historical else 8) or not np.isfinite([total, top, absolute]).all()
                or n not in out or not 0 <= b < count or not 0 <= c < CLASSES or not 0 <= f < FIRSTS
                or top <= 0 or hits < 0 or hits > 2**53):
            raise Refused(f'{where}: malformed')
        if historical:
            if not hits or abs(total) > hits * top * (1 + 1e-9):
                raise Refused(f'{where}: impossible arrivals')
        else:
            # Positive and negative roots can cancel, so retain absolute mass.
            positive = (absolute + total) / 2
            if (max(top, abs(total)) > absolute * (1 + 1e-9)
                    or positive > hits * top + 1e-9 * absolute or (hits and positive <= 0)):
                raise Refused(f'{where}: inconsistent root statistics')
        x = (total, hits, top, absolute)
        if (n, b, c, f) in seen: raise Refused(f'{path}:{i}: twice')
        seen.add((n, b, c, f)); out[n][b, c, f] = x
    return out
def run(prefix, light, names, count, kinds=range(CLASSES), *, historical=False):
    """Batches and histories of one light, which must tell the same light."""
    x, m = batches(f'{prefix}.{light}.batches', names, count), modes(f'{prefix}.{light}.modes', names, count, historical=historical)
    for n in names:
        if any(x[n][:, c].any() or m[n][:, c].any() for c in range(CLASSES) if c not in kinds):
            raise Refused(f'{prefix}.{light}: unexpected class')
        for c in kinds:
            a, b = x[n][:, c], m[n][:, c, :, 0].sum(1)
            if np.abs(a - b).max() > 1e-6 * max(np.abs(a).max(), 1e-300) and np.abs(a - b).max() > 1e-12 * np.abs(x[n]).max(): raise Refused(f'{prefix}.{light}: {n} class {c} is not the sum of its histories')
    return x, m
