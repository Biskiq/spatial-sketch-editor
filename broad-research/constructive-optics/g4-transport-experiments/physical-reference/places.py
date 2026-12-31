"""Is every sensor a bare surface, in the rooms of both references? places.py <forward> <reverse> <room> <sensors file>...
From 4 mm in front of 4,000 points a ray must meet the surface after 4 mm, facing the sensor's way; and an eye must see them."""
import subprocess, sys
import numpy as np
forward, reverse, room = sys.argv[1:4]; bad = 0
def trace(program, o, d):
    text = '\n'.join(' '.join(map(repr, map(float, r))) for r in np.hstack([o, d]))
    out = subprocess.run([program, room, 'audit', '1', '1', '1', 'x'], input=text, capture_output=True, text=True).stdout.split('\n')
    return np.array([l.split()[1:5] for l in out if l], float)
for path in sys.argv[4:]:
    for line in open(path):
        c = line.split('#')[0].split()
        if not c: continue
        axis, sign, at, a0, b0, a1, b1, *to = int(c[1]), *map(float, c[2:]); i, j = [k for k in range(3) if k != axis]
        u = np.random.default_rng(3).random((4000, 2)); p = np.empty((4000, 3)); n = np.zeros(3); n[axis] = sign
        p[:, axis] = at; p[:, i] = a0 + u[:, 0] * (a1 - a0); p[:, j] = b0 + u[:, 1] * (b1 - b0); told = []
        for program in forward, reverse:
            h = trace(program, p + .004 * n, np.tile(-n, (4000, 1))); told.append((np.abs(h[:, 0] - .004) < 1e-6) & (h[:, 1:] @ n > .999))
            if to:
                v = np.array(to) - p; far = np.linalg.norm(v, axis=1); h = trace(program, p + 1e-6 * n, v / far[:, None]); told.append((h[:, 0] < 0) | (h[:, 0] > far))
        ok = all(t.all() for t in told); bad += not ok
        print(f'{room:8s} {c[0]:18s} ' + ' '.join(f'{100 * t.mean():.1f}%' for t in told) + ('' if ok else '   NOT BARE'))
sys.exit(bad > 0)
