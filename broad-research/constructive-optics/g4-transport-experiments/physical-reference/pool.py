"""Do the two references agree on returned light alone? pool.py <room> <sensors file> <forward> <reverse> [batches]
For each light, returned light summed over every frozen sensor, a batch at a time: sensors that share photons or paths
vary together, and the spread of the sums holds that. No pair is left out and no weight comes from the noise. The mean over
the lights is taken a batch at a time too, since reverse uses one path for all lights of a mode."""
import sys
import numpy as np
from scipy import stats
import evidence
def pool(room, sensors, a, b, count=8, inputs='inputs'):
    names = evidence.sensors(sensors); lights, suns = evidence.lights(room, inputs); X, Y, out = [], [], []
    for l in lights:
        x, y = evidence.batches(f'{a}.{l}.batches', names, count), evidence.batches(f'{b}.{l}.batches', names, count)
        kinds = [4] if l in suns else [4, 6]
        x, y = (sum(v[n][:, kinds].sum(1) for n in names) for v in (x, y))
        if not x.mean(): continue
        m = x.mean(); X.append(x / m); Y.append(y / m)
        out.append((l, y.mean() / m - 1, stats.t.ppf(.975, count - 1) * np.hypot(x.std(ddof=1), y.std(ddof=1) * 1) / count ** .5 / m))
    x, y = np.mean(X, 0), np.mean(Y, 0)
    out.append(('all lights alike', y.mean() - x.mean(), stats.t.ppf(.975, count - 1) * np.hypot(x.std(ddof=1), y.std(ddof=1)) / count ** .5))
    return out
if __name__ == '__main__':
    try:
        for l, d, h in pool(*sys.argv[1:5], int(sys.argv[5]) if len(sys.argv) > 5 else 8): print(f'{l:21s} returned light, reverse over forward {100*d:+6.2f}% ±{100*h:.2f}% (95%)')
    except evidence.Refused as why: print('REFUSED', why); sys.exit(2)
