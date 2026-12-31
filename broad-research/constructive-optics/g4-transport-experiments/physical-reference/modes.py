"""Two runs by class and by what the light met first: modes.py <a> <b> <light> [least share, default .001]"""
import sys
import numpy as np
from collections import defaultdict
FIRST = ['x-', 'x+', 'y-', 'y+', 'z-', 'z+', 'panel', 'ball', 'cylinder', 'nothing']
def modes(path, batches=8):
    got = defaultdict(lambda: np.zeros((batches, 3)))
    for line in open(path):
        b, name, c, f, y, hits, top, absolute = line.split()
        got[name, int(c), int(f)][int(b)] = float(y), int(hits), float(top) / float(absolute)
    return got
def main():
    from pair import NAMES
    a, b, light = sys.argv[1:4]; least = float(sys.argv[4]) if len(sys.argv) > 4 else .001
    x, y = modes(f'{a}.{light}.modes'), modes(f'{b}.{light}.modes')
    for n in dict.fromkeys(k[0] for k in [*x, *y]):
        T = sum(v[:, 0].mean() for k, v in x.items() if k[0] == n)
        print(n, f'{T:.5g}')
        if not T:
            print('  no forward normalization')
            continue
        for k in sorted({k for k in [*x, *y] if k[0] == n}):
            p, q = x[k], y[k]
            if max(p[:, 0].mean(), q[:, 0].mean()) < least * T: continue
            d = 100 * (q[:, 0].mean() - p[:, 0].mean()) / T; e = 100 * np.hypot(p[:, 0].std(ddof=1), q[:, 0].std(ddof=1)) / 8 ** .5 / T
            print(f'  {NAMES[k[1]]:14s} {FIRST[k[2]]:9s} share {100 * p[:, 0].mean() / T:7.3f}% {100 * q[:, 0].mean() / T:7.3f}%  gap {d:+.3f} ±{e:.3f} of the total  {"**" if abs(d) > 3 * e else "  "} positive roots {p[:, 1].min():.0f}/{q[:, 1].min():.0f}  max root / stratum mass {100 * p[:, 2].max():.3f}%/{100 * q[:, 2].max():.3f}%')
if __name__ == '__main__': main()
