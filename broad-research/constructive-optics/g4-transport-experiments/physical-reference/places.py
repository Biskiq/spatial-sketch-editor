"""Is every sensor a bare surface, in the rooms of both references? places.py <forward> <reverse> <room> <sensors file>...
From 4 mm in front of 4,000 points a ray must meet the surface after 4 mm, facing the sensor's way; and an eye must see them.
And a holdout drawn by lot: places.py <forward> <reverse> <room> draw <seed> <count> > <sensors file>. Rays from places in the
air find surfaces; a rectangle about the place is kept if it is bare as above and clear of all older lists. No light is computed."""
import glob, subprocess, sys
import numpy as np

SIZE = {'gallery': (14, 3.2, 9), 'hall': (24, 8.5, 16)}


def trace(program, room, o, d):
    text = '\n'.join(' '.join(map(repr, map(float, r))) for r in np.hstack([o, d]))
    out = subprocess.run([program, room, 'audit', '1', '1', '1', 'x'], input=text, capture_output=True, text=True, check=True).stdout.split('\n')
    return np.array([l.split()[1:5] for l in out if l], float)


def bare(programs, room, c, count=4000):
    """Of the points of a sensor, the share that is bare (and seen by its eye), by program."""
    axis, sign, at, a0, b0, a1, b1, *to = int(c[1]), *map(float, c[2:]); i, j = [k for k in range(3) if k != axis]
    u = np.random.default_rng(3).random((count, 2)); p = np.empty((count, 3)); n = np.zeros(3); n[axis] = sign
    p[:, axis] = at; p[:, i] = a0 + u[:, 0] * (a1 - a0); p[:, j] = b0 + u[:, 1] * (b1 - b0); told = []
    for program in programs:
        h = trace(program, room, p + .004 * n, np.tile(-n, (count, 1))); told.append((np.abs(h[:, 0] - .004) < 1e-6) & (h[:, 1:] @ n > .999))
        if to:
            v = np.array(to) - p; far = np.linalg.norm(v, axis=1); h = trace(program, room, p + 1e-6 * n, v / far[:, None]); told.append((h[:, 0] < 0) | (h[:, 0] > far))
    return told


def rows(path):
    return [c for c in (line.split('#')[0].split() for line in open(path)) if c]


def draw(programs, room, seed, count):
    lot, size = np.random.default_rng(seed), np.array(SIZE[room])
    old = [(int(c[1]), int(c[2]), *map(float, c[3:8])) for path in glob.glob(f'sensors/{room}*.txt') if 'holdout-3' not in path for c in rows(path)]
    print(f'# drawn by places.py, seed {seed}; the last three also as seen by an eye'); kept = 0
    while kept < count:
        o = lot.random(3) * size; d = lot.normal(size=3); d /= np.linalg.norm(d); wide = lot.uniform(.4, 1, 2); eye = lot.random(3) * size
        t, *n = trace(programs[0], room, o[None], d[None])[0]; n = np.array(n)
        if t <= 0 or np.abs(n).max() < .999: continue
        axis = int(np.abs(n).argmax()); sign = int(np.sign(n[axis])); p = o + d * t; i, j = [k for k in range(3) if k != axis]
        a0, b0, a1, b1 = (round(float(v), 2) for v in (p[i] - wide[0] / 2, p[j] - wide[1] / 2, p[i] + wide[0] / 2, p[j] + wide[1] / 2)); at = round(float(p[axis]), 4)
        if any(axis == q[0] and sign == q[1] and abs(at - q[2]) < 1e-3 and a0 < q[5] and a1 > q[3] and b0 < q[6] and b1 > q[4] for q in old): continue
        to = [f'{v:.2f}' for v in eye] if kept >= count - 3 else []
        c = [f'k-{kept + 1}' + ('-eye' if to else ''), str(axis), str(sign), f'{at:g}', *(f'{v:g}' for v in (a0, b0, a1, b1)), *to]
        if not all(t.all() for t in bare(programs, room, c)): continue
        old.append((axis, sign, at, a0, b0, a1, b1)); kept += 1; print(*c, flush=True)


def main():
    programs, room = sys.argv[1:3], sys.argv[3]; bad = 0
    if sys.argv[4] == 'draw': return draw(programs, room, int(sys.argv[5]), int(sys.argv[6]))
    for path in sys.argv[4:]:
        for c in rows(path):
            told = bare(programs, room, c); ok = all(t.all() for t in told); bad += not ok
            print(f'{room:8s} {c[0]:18s} ' + ' '.join(f'{100 * t.mean():.1f}%' for t in told) + ('' if ok else '   NOT BARE'))
    return int(bad > 0)


if __name__ == '__main__': sys.exit(main())
