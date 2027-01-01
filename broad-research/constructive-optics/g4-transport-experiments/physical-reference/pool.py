"""Returned light alone. Keep all sensors for the historical gate and also test incident flux separately.
The same roots can hit multiple sensors. Some paths are shared by all lights of a mode. Sum within
batches before estimating spread, including the random forward denominator of each ratio."""
import sys
import numpy as np
from scipy import stats
import evidence

def pool(room, sensors, a, b, count=8, inputs='inputs', *, incident=False):
    names = evidence.sensors(sensors)
    selected = [n for n in names if not incident or not n.endswith(('.matte', '.gloss'))]
    lights, suns = evidence.lights(room, inputs)
    X, Y, raw, out = [], [], [], []
    def half(x, y):
        return stats.t.ppf(.975, count - 1) * np.hypot(x.std(ddof=1), y.std(ddof=1)) / count ** .5
    for light in lights:
        kinds = [4] if light in suns else [4, 6]
        def returned(prefix, kinds):
            v = evidence.batches(f'{prefix}.{light}.batches', names, count)
            return sum((v[n][:, kinds].sum(1) for n in selected), np.zeros(count))
        x, y = returned(a, [4, 6]), returned(b, kinds)
        if light in suns: glass = returned(b + '-glass', [6]) # a run of its own, so its spread adds
        m = x.mean()
        if not m > 0: raise evidence.Refused(f'{light}: no forward return for normalization')
        q = y.mean() / m
        # Keep the frozen difference interval as a floor on the ratio interval.
        raw.append((x - m) / m)
        X.append(q * raw[-1])
        Y.append((y - y.mean()) / m)
        if light in suns: Y[-1] = Y[-1] + (glass - glass.mean()) / m; q += glass.mean() / m; X[-1] = q * raw[-1]
        out.append((light, q - 1, max(half(X[-1], Y[-1]), half(raw[-1], Y[-1]))))
    out.append(('all lights alike', np.mean([row[1] for row in out]), max(half(np.mean(v, 0), np.mean(Y, 0)) for v in (X, raw))))
    if not np.isfinite([row[1:] for row in out]).all(): raise evidence.Refused('non-finite pool')
    return out

if __name__ == '__main__':
    try:
        failed = False
        for incident in (False, True):
            print('Incident flux only' if incident else 'Frozen all-sensor statistic (mixed units)')
            rows = pool(*sys.argv[1:5], int(sys.argv[5]) if len(sys.argv) > 5 else 8, incident=incident)
            for l, d, h in rows: print(f'{l:21s} returned light, reverse over forward {100*d:+6.2f}% ±{100*h:.2f}% (95%)')
            _, d, h = rows[-1]
            failed |= h >= .01 / 3 or abs(d) + h >= .01
        if 'holdout' in sys.argv[2] and failed:
            sys.exit('returned-light holdout gate failed')
    except evidence.Refused as why: print('REFUSED', why); sys.exit(2)
