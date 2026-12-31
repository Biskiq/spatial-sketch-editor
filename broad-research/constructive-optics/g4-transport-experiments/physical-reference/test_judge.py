"""The judge against evidence that is known to be bad: python3 test_judge.py"""
import os, shutil, tempfile, unittest
import numpy as np
from pathlib import Path
import evidence, judge, pool, surfaces
class Bad(unittest.TestCase):
    def setUp(s):
        s.d = tempfile.mkdtemp(); s.addCleanup(shutil.rmtree, s.d)
        Path(s.d, 'room.txt').write_text('distant sun 0 1 0 .005 1 1 1\npoint lamp 0 1 0 1 1 1 9 1\n')
        Path(s.d, 'sensors').write_text('# x\none 1 1 0 0 0 1 1\ntwo 1 1 0 0 0 1 1\n')
        for side in 'f', 'r', 'r-glass':
            for l in ('sun', 'lamp') if side != 'r-glass' else ('sun',): s.write(side, l, size=int(side != 'r-glass'))
    def write(s, side, light, size=1, noise=.001, hits=1000, top=None, seed=None, kind=4, batches=8):
        r = np.random.default_rng(sum(map(ord, side + light)) if seed is None else seed); k = 2 if side == 'r-glass' else kind
        with open(f'{s.d}/{side}.{light}.batches', 'w') as b, open(f'{s.d}/{side}.{light}.modes', 'w') as m:
            for i in range(batches):
                for n in ('one', 'two'):
                    v = size * (1 + noise * r.standard_normal()) * (.0001 if k == 2 else 1); row = np.zeros((7, 3)); row[k] = v
                    print(i, n, *map(repr, map(float, row.ravel())), file=b)
                    if v: print(i, n, k, 3, repr(float(v)), hits, top if top is not None else 2 * v / hits, v, file=m)
    def go(s): return judge.judge('room', f'{s.d}/sensors', f'{s.d}/f', f'{s.d}/r', 8, s.d)
    def verdicts(s): return {(r['light'], r['sensor']): r['verdict'] for r in s.go()}
    def refuses(s, text):
        with s.assertRaisesRegex(evidence.Refused, text): s.go()
    def lines(s, name, change):
        p = Path(s.d, name); l = p.read_text().splitlines(); change(l); p.write_text('\n'.join(l) + '\n')
    def test_good(s): s.assertEqual(set(s.verdicts().values()), {'agrees'}); s.assertEqual(len(s.verdicts()), 4)
    def test_no_run(s): os.remove(f'{s.d}/r.lamp.batches'); s.refuses('missing')
    def test_no_glass_run(s): os.remove(f'{s.d}/r-glass.sun.batches'); s.refuses('missing')
    def test_no_histories(s): os.remove(f'{s.d}/f.sun.modes'); s.refuses('missing')
    def test_empty(s): open(f'{s.d}/f.sun.batches', 'w').close(); s.refuses('missing')
    def test_cut_short(s): s.lines('f.sun.batches', lambda l: l.pop()); s.refuses('missing')
    def test_broken_line(s): s.lines('r.lamp.batches', lambda l: l.__setitem__(3, l[3][:40])); s.refuses('fields')
    def test_not_a_number(s): s.lines('r.lamp.batches', lambda l: l.__setitem__(3, l[3].rsplit(' ', 1)[0] + ' nan')); s.refuses('finite')
    def test_twice(s): s.lines('r.lamp.batches', lambda l: l.append(l[0])); s.refuses('twice')
    def test_copied_batch(s): s.lines('r.lamp.batches', lambda l: [l.__setitem__(i, '1' + l[i - 2][1:]) for i in (2, 3)]); s.refuses('same batch|histories')
    def test_ninth_batch(s): s.write('f', 'sun', batches=9); s.refuses('batch 8')
    def test_unknown_sensor(s): s.lines('f.sun.batches', lambda l: l.append(l[0].replace('one', 'three'))); s.refuses('unknown')
    def test_histories_disagree(s): s.write('f', 'sun', seed=5); s.lines('f.sun.modes', lambda l: l.pop()); s.refuses('histories')
    def test_constant_disagreement(s):
        for side, v in (('f', 1), ('r', 1.02)): s.write(side, 'lamp', v, 0)
        s.assertEqual(s.verdicts()['lamp', 'one'], 'DIFFERS')
    def test_constant_agreement(s):
        for side in 'fr': s.write(side, 'lamp', 1, 0)
        s.assertEqual(s.verdicts()['lamp', 'one'], 'agrees')
    def test_one_side_dark(s): s.write('r', 'lamp', 0, 0, hits=0); s.assertEqual(s.verdicts()['lamp', 'one'], 'DIFFERS')
    def test_both_dark(s):
        for side in 'fr': s.write(side, 'lamp', 0, 0, hits=0)
        s.assertEqual(s.verdicts()['lamp', 'one'], 'dark')
    def test_few_hits_is_open(s): s.write('r', 'lamp', hits=9); s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_one_big_hit_is_open(s): s.write('r', 'lamp', top=.2); s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_history_of_one_side_is_charged(s):
        s.write('r', 'lamp', kind=3); r = s.go()[2]; s.assertGreater(r['system'], .99); s.assertEqual(r['verdict'], 'open')
    def test_unsupported_share_is_charged(s): s.write('f', 'sun', kind=6); s.assertNotEqual(s.verdicts()['sun', 'one'], 'agrees')
    def test_thin_never_excuses_a_difference(s): s.write('r', 'lamp', 1.05, hits=3); s.assertEqual(s.verdicts()['lamp', 'one'], 'DIFFERS')
    def test_per_batch_limit(s):
        s.write('r', 'lamp', top=.011)
        s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_rare_history_even_when_small(s):
        s.write('r-glass', 'sun')
        s.assertEqual(s.verdicts()['sun', 'one'], 'open')
    def test_unsupported_only_is_open(s):
        s.write('f', 'sun', kind=5)
        s.write('r', 'sun', size=0)
        s.assertEqual(s.verdicts()['sun', 'one'], 'open')
    def test_ignored_solar_classes(s):
        s.write('r', 'sun', kind=6)
        s.refuses('unexpected class')
    def test_impossible_counts(s):
        for hits in (1.5, -1, 2):
            s.write('r', 'lamp', hits=hits, top=.01)
            s.refuses('malformed|inconsistent')
    def test_legacy_arrivals_cannot_qualify(s):
        s.lines('f.sun.modes', lambda l: l.__setitem__(0, l[0].rsplit(' ', 1)[0]))
        s.refuses('malformed')
    def test_nan_mass(s):
        s.lines('r.lamp.modes', lambda l: l.__setitem__(0, l[0].rsplit(' ', 1)[0] + ' nan'))
        s.refuses('malformed')
    def test_room_family(s):
        def score(count):
            rows = [dict(dark=False, p=.0006 if i == 0 else 1, diff=.08, half=.04, sparse=True, system=0, aside=0) for i in range(count)]
            return judge.rank(rows)[0]['verdict']
        s.assertEqual(score(72), 'DIFFERS')
        s.assertEqual(score(168), 'open')
    def test_zero_forward_returns(s):
        s.write('f', 'lamp', size=0)
        with s.assertRaisesRegex(evidence.Refused, 'no forward'):
            pool.pool('room', f'{s.d}/sensors', f'{s.d}/f', f'{s.d}/r', 8, s.d)
    def test_paired_surfaces(s):
        a = np.arange(1., 9.)[:, None]
        (d, se), _ = surfaces.ratio(2 * a, a)
        s.assertEqual(d[0], 1)
        s.assertEqual(se[0], 0)
    def test_shared_noise_widens_the_pool(s):
        s.write('f', 'lamp', noise=.0001); s.write('r', 'lamp', noise=.0001)
        both = np.random.default_rng(1).normal(1, .05, 8); rows = []
        for i in range(8):
            for n in ('one', 'two'): row = np.zeros((7, 3)); row[4] = both[i]; rows.append(' '.join([str(i), n, *map(repr, map(float, row.ravel()))]))
        Path(s.d, 'r.lamp.batches').write_text('\n'.join(rows) + '\n')
        h = {l: h for l, d, h in pool.pool('room', f'{s.d}/sensors', f'{s.d}/f', f'{s.d}/r', 8, s.d)}['lamp']
        s.assertAlmostEqual(h, 2.3646 * both.std(ddof=1) / 8 ** .5, delta=.001) # and not a root of two less
if __name__ == '__main__': unittest.main()
