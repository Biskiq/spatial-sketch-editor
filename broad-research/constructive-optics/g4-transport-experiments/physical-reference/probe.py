"""Paired implementation checks on previously inspected cuts. No qualification decisions."""
import sys
import numpy as np
import evidence

def probe(folder):
    names = evidence.sensors(f'{folder}/cuts')
    for arm, light in [('f', 'sun'), ('r', 'sun'), ('r', 'moon'), ('r', 'sky'), ('r', 'sky-ground'),
                       ('r', 'gallery-light-centre'), ('r', 'gallery-light-east'), ('r', 'gallery-light-west')]:
        (old, arrivals), (new, roots) = (evidence.run(f'{folder}/{version}/{arm}', light, names, 8,
                                                      historical=version == 'before') for version in ('before', 'after'))
        for name in names:
            if light.startswith('sky') or (arm == 'f' and name in ('h-mirror-side', 'j-panel-floor')):
                np.testing.assert_array_equal(old[name], new[name])
                continue
            x, y = (v[name].sum(1) if arm == 'f' else v[name][:, 4] for v in (old, new))
            if not x.mean(): continue
            ratio = y.mean() / x.mean()
            se = (y - ratio * x).std(ddof=1) / (8 ** .5 * x.mean())
            print(f'{arm} {light:21s} {name:18s} {100*(ratio-1):+9.5f}% ±{100*se:.5f}')
            if (arm, light, name) in [('r', 'sun', 'j-panel-floor'), ('r', 'gallery-light-centre', 'h-mirror-side')]:
                if ratio >= .999: raise ValueError('missing spectral join correction')
            if arm == 'f' and name == 'j-eye-floor.matte' and ratio <= 1.0001:
                raise ValueError('missing spectral eye correction')
        if light == 'moon':
            n = 'h-mirror-side'
            a = arrivals[n][3, 4, 6, 1]
            _, hits, top, mass = roots[n][3, 4, 6]
            print(f'  {n}, batch 3, returned via flat panel: {a:.0f} arrivals, {hits:.0f} positive roots, largest {100*top/mass:.2f}% of absolute mass')
            if a < 10 * hits or top <= .01 * mass: raise ValueError('unexpected root counts or dominance')
    print('Both sky streams and both forward incident flux cuts unchanged in every batch.')

if __name__ == '__main__':
    print('Matched Gallery probe, 8 batches. Forward total or reverse class 4, change relative to v1 ± paired SE.')
    probe(sys.argv[1])
    print('G3 finite cone relative to spectral repair, maximum absolute batch change in ppm.')
    for arm, light in [('f', 'sun'), ('r', 'sun'), ('r', 'moon'), ('r', 'sky'), ('r', 'sky-ground')]:
        names = evidence.sensors(f'{sys.argv[1]}/cuts')
        a, b = (evidence.run(f'{sys.argv[1]}/{v}/{arm}', light, names, 8)[0] for v in ('after', 'cone'))
        if light.startswith('sky'):
            for n in names: np.testing.assert_array_equal(a[n], b[n])
            continue
        # For half-angle alpha the new/old density weight lies between
        # (1+cos alpha)/2 and (1+cos alpha)/(2 cos alpha).
        peak = max(np.max(np.abs(b[n].sum(1) / a[n].sum(1) - 1)) for n in names) * 1e6
        if not 0 < peak < 5.41: raise ValueError(f'cone calibration: {peak}')
        print(f'{arm} {light} {peak:.5f}')
