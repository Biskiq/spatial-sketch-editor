"""The judge against evidence that is known to be bad: python3 test_judge.py"""
import os, shutil, tempfile, unittest
import numpy as np
import evidence, judge, pool
class Bad(unittest.TestCase):
    def setUp(s):
        s.d = tempfile.mkdtemp(); s.addCleanup(shutil.rmtree, s.d)
        open(f'{s.d}/room.txt', 'w').write('distant sun 0 1 0 .005 1 1 1\npoint lamp 0 1 0 1 1 1 9 1\n')
        open(f'{s.d}/sensors', 'w').write('# x\none 1 1 0 0 0 1 1\ntwo 1 1 0 0 0 1 1\n')
        for side in 'f', 'r', 'r-glass':
            for l in ('sun', 'lamp') if side != 'r-glass' else ('sun',): s.write(side, l)
    def write(s, side, light, size=1, noise=.001, hits=1000, top=1e-5, seed=None, kind=4, batches=8):
        r = np.random.default_rng(abs(hash((side, light))) % 9973 if seed is None else seed); k = 2 if side == 'r-glass' else kind
        with open(f'{s.d}/{side}.{light}.batches', 'w') as b, open(f'{s.d}/{side}.{light}.modes', 'w') as m:
            for i in range(batches):
                for n in ('one', 'two'):
                    v = size * (1 + noise * r.standard_normal()) * (.0001 if k == 2 else 1); row = np.zeros((7, 3)); row[k] = v
                    print(i, n, *map(repr, map(float, row.ravel())), file=b); print(i, n, k, 3, repr(float(v)), hits, top, file=m)
    def go(s): return judge.judge('room', f'{s.d}/sensors', f'{s.d}/f', f'{s.d}/r', 8, s.d)
    def verdicts(s): return {(r['light'], r['sensor']): r['verdict'] for r in s.go()}
    def refuses(s, text):
        with s.assertRaisesRegex(evidence.Refused, text): s.go()
    def lines(s, name, change):
        p = f'{s.d}/{name}'; l = open(p).read().splitlines(); change(l); open(p, 'w').write('\n'.join(l) + '\n')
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
    def test_shared_noise_widens_the_pool(s):
        s.write('f', 'lamp', noise=.0001); s.write('r', 'lamp', noise=.0001)
        both = np.random.default_rng(1).normal(1, .05, 8); rows = []
        for i in range(8):
            for n in ('one', 'two'): row = np.zeros((7, 3)); row[4] = both[i]; rows.append(' '.join([str(i), n, *map(repr, map(float, row.ravel()))]))
        open(f'{s.d}/r.lamp.batches', 'w').write('\n'.join(rows) + '\n')
        h = {l: h for l, d, h in pool.pool('room', f'{s.d}/sensors', f'{s.d}/f', f'{s.d}/r', 8, s.d)}['lamp']
        s.assertAlmostEqual(h, 2.3646 * both.std(ddof=1) / 8 ** .5, delta=.001) # and not a root of two less
if __name__ == '__main__': unittest.main()
