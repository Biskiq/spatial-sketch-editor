"""Run from this directory with Python 3 and NumPy. No renderer dependencies."""
import gzip
from time import perf_counter_ns
import csv
import sys
import numpy as np
from flux import CASES, solve
from reference import reference

SEEDS, REPS = 48, 8
ARMS = [('point', 8*4**k) for k in range(4, 8)] + [('flux', 8*4**k) for k in range(1, 7)]
ARMS += [('flux', 3200), ('flux', 12800), ('aim', 2048), ('aim', 8192), ('aim', 32768)]


def run():
    rows = []
    for j, (name, geometry) in enumerate(CASES.items()):
        truth = reference(geometry, True)
        delta = abs(reference(geometry, False)/truth-1)
        peak = np.unravel_index(truth.argmax(), truth.shape)
        print(name, 'reference peak', tuple(map(int, peak)), truth[peak], 'relative change peak, max',
              delta[peak], delta.max(), flush=True)
        # Interleave order, warm up once. Each arm has independent random streams.
        for seed in range(SEEDS+1):
            for key in np.random.default_rng([seed, j]).permutation(len(ARMS)):
                arm, n = ARMS[key]
                rng = np.random.default_rng([j, seed, int(key), 1701])
                start = perf_counter_ns()
                est = solve(geometry, n, rng, arm != 'point', REPS, arm == 'aim')
                ms = (perf_counter_ns()-start)*1e-6
                assert np.isfinite(est).all() and est.min() > -1e-12
                if seed:
                    err = (est/truth-1)*100
                    rows.append([name, arm, n, seed, ms, err[peak], np.mean(err**2),
                                 100*(est.sum()/truth.sum()-1), *err.ravel()])
    # One row per independent estimate. Grid errors in x-major, y-minor order.
    with gzip.open('runs.csv.gz', 'wt', newline='') as f:
        w = csv.writer(f, lineterminator='\n')
        w.writerow(['case','arm','roots','seed','ms','peak_pct','field_mse_pct2',
                    'total_pct']+[f'e{i}' for i in range(81)])
        for row in rows:
            w.writerow(row[:4]+[f'{v:.9g}' for v in row[4:]]+['']*(89-len(row)))


def rms(x, axis=0):
    return np.sqrt(np.mean(x*x, axis=axis))


def report():
    with gzip.open('runs.csv.gz', 'rt') as f:
        data = list(csv.reader(f))[1:]
    print('case arm roots  peakRMSE [bootstrap95%] mean±SE fieldRMSE worstCell totalRMSE medianMs [IQR]')
    for name in CASES:
        curves = {}
        for arm, n in sorted(ARMS, key=lambda item: ('point aim flux'.index(item[0]), item[1])):
            a = np.array([[float(v) for v in row[4:] if v] for row in data
                          if row[:3] == [name, arm, str(n)]])
            assert len(a) == SEEDS
            curves[arm, n] = a
            t, peak, mse, total = a[:, :4].T
            samples = np.random.default_rng(11).integers(0, SEEDS, (5000, SEEDS))
            lo, hi = np.percentile(rms(peak[samples], 1), [2.5, 97.5])
            q, m, r = np.percentile(t, [25, 50, 75])
            print(f'{name:6} {arm:5} {n:6} {rms(peak):7.3f} [{lo:.3f},{hi:.3f}] '
                  f'{peak.mean():+.3f}±{peak.std(ddof=1)/np.sqrt(SEEDS):.3f} '
                  f'{np.sqrt(mse.mean()):.3f} {rms(a[:, 4:]).max():.3f} {rms(total):.3f} '
                  f'{m:.3f} [{q:.3f},{r:.3f}]')

        old = curves['point', 131072]
        new = curves['flux', 32768 if name == 'sphere' else 3200]
        ratios = np.median(old[samples, 0], 1)/np.median(new[samples, 0], 1)
        speed = np.median(old[:, 0])/np.median(new[:, 0])
        print(name, 'median speed ratio', round(speed, 3), 'bootstrap 95%',
              np.percentile(ratios, [2.5, 97.5]).round(3), 'largest cell RMSE ratio',
              round(float(max(rms(new[:, 4:])/rms(old[:, 4:]))), 4))


if __name__ == '__main__':
    if '--report' not in sys.argv:
        run()
    report()
