"""Does each eye see the whole of its sensor? Forward does not test that, reverse does. eyes.py <reverse program>"""
import sys, subprocess
import numpy as np
for room in 'gallery', 'hall':
    for f in room, room + '-holdout':
        for line in open(f'sensors/{f}.txt'):
            c = line.split()
            if line[0] == '#' or len(c) < 11: continue
            axis, sign, at, a0, b0, a1, b1, *to = int(c[1]), *map(float, c[2:])
            i, j = [k for k in range(3) if k != axis]
            u = np.random.default_rng(5).random((20000, 2)); p = np.empty((20000, 3))
            p[:, axis] = at + sign * 1e-6; p[:, i] = a0 + u[:, 0] * (a1 - a0); p[:, j] = b0 + u[:, 1] * (b1 - b0)
            d = np.array(to) - p; far = np.linalg.norm(d, axis=1); d /= far[:, None]
            out = subprocess.run([sys.argv[1], room, 'audit', '1', '1', '1', 'x'], input='\n'.join(' '.join(map(repr, map(float, r))) for r in np.hstack([p, d])), capture_output=True, text=True).stdout.split('\n')
            t = np.array([float(l.split()[1]) for l in out if l])
            print(f'{f:16s} {c[0]:12s} {len(t)} views, blocked {100 * ((t > 0) & (t < far)).mean():.2f}%')
