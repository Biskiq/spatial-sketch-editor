"""The judge against evidence that is known to be bad: python3 test_judge.py"""
import copy, io, json, os, shutil, tempfile, unittest
import numpy as np
from pathlib import Path
from unittest import mock
import evidence, judge, pool, qualify, scope, surfaces
class Bad(unittest.TestCase):
    def setUp(s):
        s.d = tempfile.mkdtemp(); s.addCleanup(shutil.rmtree, s.d)
        Path(s.d, 'room.txt').write_text('distant sun 0 1 0 .005 1 1 1\npoint lamp 0 1 0 1 1 1 9 1\n')
        Path(s.d, 'sensors').write_text('# x\none 1 1 0 0 0 1 1\ntwo 1 1 0 0 0 1 1\n')
        for side in 'f', 'r', 'r-glass':
            for l in ('sun', 'lamp') if side != 'r-glass' else ('sun',): s.write(side, l, size=int(side != 'r-glass'))
    def write(s, side, light, size=1, noise=.001, hits=1000, top=None, seed=None, kind=4, batches=8):
        r = np.random.default_rng(sum(map(ord, side + light)) if seed is None else seed); k = kind if side != 'r-glass' else kind if kind in (5, 6) else 2
        with open(f'{s.d}/{side}.{light}.batches', 'w') as b, open(f'{s.d}/{side}.{light}.modes', 'w') as m:
            for i in range(batches):
                for n in ('one', 'two'):
                    v = size * (1 + noise * r.standard_normal()) * (.0001 if side == 'r-glass' and k == 2 else 1); row = np.zeros((7, 3)); row[k] = v
                    print(i, n, *map(repr, map(float, row.ravel())), file=b)
                    if v: print(i, n, k, 3, repr(float(v)), hits, top if top is not None else 2 * v / hits, v, file=m)
        if side == 'f': s.bound(light, size * (.0001 if k == 2 else 1), k, batches)
    def bound(s, light, first, kind=4, batches=8, photons=10**9, most=50., back=.8, eye=1):
        with open(f'{s.d}/f.{light}.bounds', 'w') as f:
            for n in ('one', 'two'):
                print('cap', n, photons, most, back, eye, file=f)
                for i in range(batches): print('fork', n, i, 0, 0, 0, 0, 0, 0, 0, file=f)
                if first: [print(i, n, kind, 3, first, first * most / 2, photons // batches // 4, 0, 0, 0, file=f) for i in range(batches)]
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
    def test_glass_first_on_one_side_is_seen(s): s.write('f', 'sun', kind=6); s.write('r', 'sun', size=0); s.assertEqual(s.verdicts()['sun', 'one'], 'DIFFERS')
    def test_glass_first_agrees(s):
        for k in (5, 6):
            s.write('f', 'sun', kind=k); s.write('r', 'sun', size=0); s.write('r-glass', 'sun', kind=k)
            s.assertEqual(s.verdicts()['sun', 'one'], 'agrees')
    def test_glass_run_holds_only_its_classes(s):
        s.write('r-glass', 'sun', kind=6); s.lines('r-glass.sun.batches', lambda l: l.__setitem__(0, ' '.join(l[0].split()[:2] + ['1'] * 3 + l[0].split()[5:])))
        s.refuses('unexpected class')
    def test_thin_never_excuses_a_difference(s): s.write('r', 'lamp', 1.05, hits=3); s.assertEqual(s.verdicts()['lamp', 'one'], 'DIFFERS')
    def test_per_batch_limit(s):
        s.write('r', 'lamp', top=.011)
        s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_rare_history_even_when_small(s):
        s.write('r-glass', 'sun') # .01%, met 1,000 times by reverse and never by forward
        s.assertEqual(s.verdicts()['sun', 'one'], 'open')
        s.write('r-glass', 'sun', hits=9); s.bound('sun', 1, most=500.) # met a few times: chance, and inside the bound
        s.assertEqual(s.verdicts()['sun', 'one'], 'agrees')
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
    def test_no_bound_is_open(s): os.remove(f'{s.d}/f.lamp.bounds'); v = s.verdicts(); s.assertEqual(v['lamp', 'one'], 'open'); s.assertEqual(v['sun', 'one'], 'agrees')
    def test_defect_run_has_no_bound(s): open(f'{s.d}/f.lamp.bounds', 'w').close(); s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_landings_must_match_histories(s): # a removed line once turned open into agrees
        whole = Path(s.d, 'f.lamp.bounds').read_text()
        for change in (lambda l: l.pop(), lambda l: [l.remove(x) for x in l[:] if x[0].isdigit()], lambda l: l.append('0 one 4 6 .1 .1 99999 0 0 0')):
            Path(s.d, 'f.lamp.bounds').write_text(whole); s.lines('f.lamp.bounds', change); s.refuses('do not match')
        def last(k, x): return lambda l: l.__setitem__(-1, ' '.join([*l[-1].split()[:k], x, *l[-1].split()[k + 1:]]))
        for change in (last(6, '0'), last(6, '1'), last(4, '0'), last(5, '1e-12'), last(9, '7')): # no landings, one that is worth too much, no light, too little spread
            Path(s.d, 'f.lamp.bounds').write_text(whole); s.lines('f.lamp.bounds', change); s.refuses('impossible landings')
        Path(s.d, 'f.lamp.bounds').write_text(whole); s.lines('f.lamp.modes', lambda l: l.__setitem__(-1, l[-1].replace(' 1000 ', ' 200000000 '))); s.refuses('fewer landings|histories|impossible')
    def test_landings_without_a_cap(s): s.lines('f.lamp.bounds', lambda l: [l.remove(x) for x in l[:] if x.startswith('cap')]); s.refuses('not every')
    def test_forks_are_charged(s):
        def forks(l): l[:] = [x.rsplit(' ', 1)[0] + ' 1000000' if x.startswith('fork') else x for x in l]
        s.lines('f.lamp.bounds', forks); s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_weak_bound_is_open(s): s.bound('lamp', 1, photons=10**5); s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_no_bound_for_an_eye_or_a_mirror(s):
        for k in (dict(eye=-1), dict(back=1)): s.bound('lamp', 1, **k); s.assertEqual(s.verdicts()['lamp', 'one'], 'open')
    def test_one_light_has_one_most(s):
        s.bound('lamp', 1); s.lines('f.lamp.bounds', lambda l: l.__setitem__(0, l[0].replace(' 50.0 ', ' 60.0 '))); s.refuses('not one most')
    def test_direct_light_is_no_more_than_landed(s):
        s.lines('f.lamp.modes', lambda l: l.extend(f'{i} one 0 6 .1 200 .001 .1' for i in range(8))); s.lines('f.lamp.batches', lambda l: None)
        s.lines('f.lamp.bounds', lambda l: l.extend(f'{i} one 0 6 .01 .1 1000000 0 0 0' for i in range(8))); s.refuses('more light than landed|do not add|total|sum')
    def test_errors_that_cancel(s): # a fifth of the gloss counted as returned light: the total agrees, and that is all that may be used
        for side, gloss in ('f', .5), ('r', .4):
            r = np.random.default_rng(len(side) + ord(side))
            with open(f'{s.d}/{side}.lamp.batches', 'w') as b, open(f'{s.d}/{side}.lamp.modes', 'w') as m:
                for i in range(8):
                    for n in 'one', 'two':
                        row = np.zeros((7, 3))
                        for k, v in (3, gloss), (4, 1 - gloss): row[k] = v * (1 + .001 * r.standard_normal()); print(i, n, k, 3, repr(float(row[k, 0])), 1000, row[k, 0] / 500, row[k, 0], file=m)
                        print(i, n, *map(repr, map(float, row.ravel())), file=b)
        s.bound('lamp', 1)
        s.lines('f.lamp.bounds', lambda l: l.extend(f'{i} {n} 3 3 .5 25 31250000 0 0 0' for i in range(8) for n in ('one', 'two')))
        d = scope.scope('room', f'{s.d}/sensors', f'{s.d}/f', f'{s.d}/r', 8, s.d)
        for r in d['pairs']:
            s.assertEqual(r['verdict'], 'agrees'); s.assertFalse(any(c['qualified'] for c in r['components'].values()))
            s.assertEqual([k for k, c in r['components'].items() if c.get('parted')], ['gloss', 'returned'] if r['light'] == 'lamp' else [])
        s.assertEqual(d['authority'], 'none')
        with s.assertRaises(scope.NotQualified): scope.total(s.d, 'hall-frozen', 'lamp', 'one') # agreeing pairs, but no run that passed
        with mock.patch('qualify.qualified', lambda out: {'hall-frozen': d}): # the report of a run that passed
            s.assertAlmostEqual(scope.total(s.d, 'hall-frozen', 'lamp', 'one'), 1, 2)
            for part in scope.COMPONENTS:
                with s.assertRaises(scope.NotQualified): scope.total(s.d, 'hall-frozen', 'lamp', 'one', part)
            for stage, light, sensor in ('hall-frozen', 'lamp', 'three'), ('hall', 'lamp', 'one'):
                with s.assertRaises(scope.NotQualified): scope.total(s.d, stage, light, sensor)
            d['pairs'][0]['verdict'] = 'open'
            with s.assertRaises(scope.NotQualified): scope.total(s.d, 'hall-frozen', d['pairs'][0]['light'], d['pairs'][0]['sensor'])
    def test_impossible_bounds(s):
        for k in (dict(most=0), dict(photons=1), dict(back=1.1), dict(most=float('nan'))):
            with s.subTest(k): s.bound('lamp', 1, **k); s.refuses('bound|malformed')
        s.bound('lamp', 1); s.lines('f.lamp.bounds', lambda l: l.__setitem__(9, '0 one 4 3 1 51 31250000 0 0 0')); s.refuses('worth more')
        s.bound('lamp', 1); s.lines('f.lamp.bounds', lambda l: l.append(l[0])); s.refuses('malformed')
        s.bound('lamp', 1); s.lines('f.lamp.bounds', lambda l: l.pop(0)); s.refuses('not every')
    def test_rare_light_is_charged(s): # a history that forward alone finds, as 1% and as 4% of all
        def rare(share):
            s.write('f', 'lamp')
            for n in 'one', 'two':
                s.lines('f.lamp.modes', lambda l: l.extend(f'{i} {n} 4 6 {share} 20 {share / 10} {share}' for i in range(8)))
                s.lines('f.lamp.bounds', lambda l: l.extend(f'{i} {n} 4 6 {share} {share} 125000000 {.8 * share} {.8 * share} 100000000' for i in range(8)))
            def more(l):
                for i, r in enumerate(l): v = r.split(); v[14:17] = [repr(float(x) + share) for x in v[14:17]]; l[i] = ' '.join(v)
            s.lines('f.lamp.batches', more); return s.go()[2]
        s.bound('lamp', 1); r = rare(.002); s.assertEqual(r['verdict'], 'agrees'); s.assertGreater(r['system'], .01) # five times what was met: the first landings, and five times the second, of which the surface sends back .8
        s.assertEqual(rare(.006)['verdict'], 'open')
    def test_score_holds(s): # rare and heavy, most often missed or met once; and weights of all sizes. At a chance of e^-3 it must fail at times
        r = np.random.default_rng(5); n = 10**6
        for log, worst in (3, 3 * np.exp(-3)), (judge.math.log(1 / judge.ONE), 0):
            for chance in 3e-7, 1e-6, 1e-5, 1e-3:
                for shape in None, .2, 1:
                    hits = r.binomial(n, chance, 400); x = [np.ones(h) if shape is None else r.beta(shape, 3, h) for h in hits]
                    truth = chance * (1 if shape is None else shape / (shape + 3))
                    s.assertLessEqual(np.mean([judge.score(v.sum() / n, (v * v).sum() / n, 1, log, n) < truth for v in x]), worst)
    def test_enclosure_holds(s): # photons that land again and again on a surface that sends back half, each history by chance
        r = np.random.default_rng(6); n = 10**6
        for chance in 1e-6, 1e-5, 1e-3:
            for hits in r.binomial(n, chance, 200):
                again = r.binomial(hits, .5); sums = np.zeros((evidence.CLASSES, evidence.FIRSTS, 2, 2)); sums[4, 6] = [[hits / n] * 2, [again / n] * 2]
                s.assertGreaterEqual(judge.enclosed(np.ones(sums.shape[:2], bool), ((n, 1., .5, 1), sums, np.zeros((2, 2)), 0)), chance * 2)
class Manifest(unittest.TestCase):
    """Only the whole design is accepted, to the last byte."""
    def frozen(s, text):
        real = open
        with mock.patch.object(qualify, 'open', lambda f, *a: io.StringIO(text) if f == 'qualification.json' else real(f, *a), create=True): return qualify.frozen()
    def test_whole(s): s.frozen(qualify.design(qualify.tools()))
    def test_every_change(s):
        text = qualify.design(qualify.tools()); m = json.loads(text)
        def but(f): d = copy.deepcopy(m); f(d); return json.dumps(d, indent=1) + '\n'
        bad = [but(lambda d: d.pop(k)) for k in m] + [but(lambda d: d['files'].pop(k)) for k in m['files']] + [but(lambda d: d['toolchain'].pop(k)) for k in m['toolchain']]
        bad += [but(lambda d: d['files'].update({'extra.py': '0' * 64})), but(lambda d: d['files'].clear()), but(lambda d: d['files'].update({'judge.py': '0' * 64})), but(lambda d: d.update(more=1)), but(lambda d: d.update(name='g4-cp05-v3')),
                but(lambda d: d['compiler'].append('-ffast-math')), but(lambda d: d['compiler'].remove('-O3')), but(lambda d: d['toolchain'].update(compiler='')), but(lambda d: d['plan'].pop()), but(lambda d: d['plan'][0].update(seed=1)),
                but(lambda d: d['gates'].pop('planted')), but(lambda d: d['stages'].reverse()), but(lambda d: d['rules'].pop('stop')), text.replace('"name"', '"name": "other",\n "name"', 1), text + ' ', '', '[]', '{}']
        for b in bad:
            with s.assertRaisesRegex(SystemExit, 'not what was frozen'): s.frozen(b)


class Campaign(unittest.TestCase):
    """Whole runs with made-up light: what `run` could not have written is refused, and nothing but a formal run that passed gives authority."""
    def setUp(s):
        s.d = tempfile.mkdtemp(); s.addCleanup(shutil.rmtree, s.d); s.m = dict(name=qualify.NAME, toolchain=qualify.tools()); s.ran = []; s.fail = {}; s.code = {}
        s.fake = dict(frozen=lambda: s.m, read=s.read, machine=lambda r, stop: dict(name=qualify.NAME, manifest=qualify.archive.sha('qualification.json'), rehearsal=r, stop=stop, commit='0' * 40, system='x', **s.m['toolchain']))
        for p in mock.patch.multiple(qualify, **s.fake), mock.patch('subprocess.run', s.sub), mock.patch('builtins.print', s.quiet): p.start(); s.addCleanup(p.stop)
    say = staticmethod(print)
    def quiet(s, *a, **k):
        if k.get('file'): s.say(*a, **k)
    def sub(s, c, **k):
        if c[0] == 'clang++': Path(c[-1]).write_text(c[-3]); return mock.Mock(returncode=0)
        if 'histories.py' in c: return mock.Mock(returncode=0)
        r = next(r for r in qualify.plan() + qualify.rehearsal(qualify.plan()) if qualify.line(r, s.w, f'{s.w}/scored') == c); s.ran.append(r); codes = s.code.get((r['name'], r['what']), [])
        if codes: return mock.Mock(returncode=codes.pop(0))
        for f in qualify.wrote(r): Path(s.w, 'scored', f).write_text(f'cap one {r["count"] * r["batches"]} 1 0 1\n' if f.endswith('.bounds') else f)
        return mock.Mock(returncode=0)
    def read(s, work, out, rehearse, k, programs=None):
        if k != 'inputs': Path(out, f'{k}-scope.json').write_text(json.dumps(dict(authority='none', pairs=[dict(light='sun', sensor='one', verdict='agrees', forward=1.), dict(light='sun', sensor='two', verdict='open', forward=1.)])))
        return {g: g != s.fail.get(k) for g in qualify.names(k)}, {}
    def go(s, name='w', rehearse=False, stop=True):
        s.w = f'{s.d}/{name}'; s.ran = []
        try: qualify.run(s.w, rehearse, stop); return ''
        except SystemExit as e: return str(e)
    def log(s): return [json.loads(l) for l in Path(s.w, 'log.jsonl').read_text().splitlines()]
    def put(s, log): Path(s.w, 'log.jsonl').write_text(''.join(json.dumps(d) + '\n' for d in log))
    def report(s, rehearse=False):
        out = f'{s.d}/out{len(os.listdir(s.d))}'
        try: return out, qualify.report(s.w, out, rehearse)
        except SystemExit as e: return out, str(e)
    def refused(s, out):
        with s.assertRaises(scope.NotQualified): scope.total(out, 'hall-frozen', 'sun', 'one')
    def unwritten(s, out):
        """No authority was written, and one that somebody copies beside such a log is refused."""
        s.refused(out); s.assertFalse(os.path.exists(f'{out}/qualified.json'))
        if os.path.exists(f'{out}/log.jsonl'):
            for k in qualify.STAGES:
                if not os.path.exists(f'{out}/{k}-scope.json'): Path(out, f'{k}-scope.json').write_text(json.dumps(dict(pairs=[dict(light='sun', sensor='one', verdict='agrees', forward=1.)])))
            sha = qualify.archive.sha; Path(out, 'qualified.json').write_text(json.dumps(dict(name=qualify.NAME, manifest=sha('qualification.json'), log=sha(f'{out}/log.jsonl'), scopes={k: sha(f'{out}/{k}-scope.json') for k in qualify.STAGES}))); s.refused(out)
    def test_formal_run_that_passed(s):
        s.assertEqual(s.go(), ''); s.assertEqual(s.ran, qualify.plan()); s.assertEqual(s.go(), ''); s.assertEqual(s.ran, []) # nothing is run twice
        out, code = s.report(); s.assertEqual(code, 0); s.assertEqual(scope.total(out, 'hall-frozen', 'sun', 'one'), 1)
        for a in ('hall-frozen', 'sun', 'two'), ('hall-frozen', 'sun', 'one', 'gloss'), ('hall-holdout-2', 'sun', 'one'):
            with s.assertRaises(scope.NotQualified): scope.total(out, *a)
        for f in 'hall-frozen-scope.json', 'log.jsonl', 'qualified.json': # anything touched afterwards
            keep = Path(out, f).read_text(); Path(out, f).write_text(keep + ' '); s.refused(out) if f != 'qualified.json' else None
            os.remove(f'{out}/{f}'); s.refused(out); Path(out, f).write_text(keep)
        s.assertEqual(scope.total(out, 'hall-frozen', 'sun', 'one'), 1)
        whole = s.log()
        for cut in range(1, len(whole)): # unfinished, at any record: no authority, even if all the light is there
            s.put(whole[:cut]); s.unwritten(s.report()[0])
    def test_rehearsal_gives_no_authority(s):
        for stop in True, False:
            s.assertEqual(s.go(f'r{stop}', True, stop), ''); out, code = s.report(True); s.assertEqual(code, 0); s.unwritten(out); s.refused(s.w); s.unwritten(s.report()[0])
    def test_failed_run(s):
        for k in ('inputs', *qualify.STAGES):
            s.fail = {k: qualify.names(k)[-1]}; s.assertIn('a gate failed', s.go('f' + k)); s.assertIn('ended', s.go('f' + k)); s.assertEqual(s.ran, [])
            out, code = s.report(); s.assertEqual(code, 1); s.unwritten(out)
            s.assertEqual(s.log().pop(), dict(stopped=k)); s.put(s.log()[:-1]); s.fail = {}; s.assertIn('ended', s.go('f' + k)); s.assertEqual(s.ran, []) # cut off before its stop marker
            s.assertIn('reads otherwise', s.report()[1]) # a verdict that turns to passed later does not count
    def test_rehearsal_goes_on_behind_a_failed_gate(s):
        s.fail = {k: qualify.names(k)[-1] for k in qualify.STAGES}; s.assertEqual(s.go('a', True, False), ''); s.assertEqual(len(s.ran), len(qualify.plan())); s.assertIn('failed', s.go('b', True))
    def test_line_that_breaks_off(s):
        r = qualify.plan()[3]; key = r['name'], r['what']; s.code = {key: [1]}; s.assertEqual(s.go('a'), ''); s.assertEqual(s.ran.count(r), 2); s.assertEqual(s.report()[1], 0)
        s.code = {key: [1, 1]}; s.assertIn('twice', s.go('b')); s.assertEqual(s.log().pop(), dict(stopped=' '.join(key)))
        log = s.log(); s.put(log[:-1]); s.assertIn('ended', s.go('b')); s.unwritten(s.report()[0])
        s.put(log[:-2]); s.code = {key: [1, 1]}; s.assertIn('twice', s.go('b')); s.assertEqual(s.ran, [r]) # one try is left after one failure
    def test_history_that_no_run_writes(s):
        s.assertEqual(s.go(), ''); good = s.log(); gate = next(i for i, d in enumerate(good) if d.get('stage') == 'gallery-frozen'); row = 3; bad = []
        def but(f): l = copy.deepcopy(good); f(l); bad.append(l)
        for i in range(len(good) - 1): but(lambda l: l.pop(i)) # missing
        for i in range(len(good)): but(lambda l: l.insert(i, l[i])) # twice
        for i in range(1, len(good) - 1): but(lambda l: l.insert(i, l.pop(i + 1))) # early
        but(lambda l: l[-2]['files'].popitem())
        for i in 1, gate:
            but(lambda l: l[i].update(passed={})); but(lambda l: l[i].pop('passed')); but(lambda l: l[i]['passed'].popitem()); but(lambda l: l[i]['passed'].update(more=True)); but(lambda l: l[i]['passed'].update({next(iter(l[i]['passed'])): 1}))
            but(lambda l: l[i]['passed'].update({next(iter(l[i]['passed'])): False})) # a failed gate, and the run went on
            but(lambda l: l[i].update(stopped=l[i]['stage']))
        but(lambda l: l.__setitem__(gate, dict(l[gate], stage='hall-frozen'))); but(lambda l: l.insert(gate, dict(stopped='gallery-frozen'))); but(lambda l: l.append(dict(stopped='hall-frozen'))); but(lambda l: l.insert(row, {}))
        but(lambda l: l[row].pop('files')); but(lambda l: l[row].update(files={})); but(lambda l: l[row]['files'].popitem()); but(lambda l: l[row]['run'].update(seed=1)); but(lambda l: l[row].update(seconds=None))
        for k in good[0]: but(lambda l: l[0].pop(k))
        for k, v in dict(name='x', manifest='0' * 64, rehearsal=True, stop=False, compiler='x', programs={}).items(): but(lambda l: l[0].update({k: v}))
        f = dict(failed=good[row]['run'], code=1)
        for x in [f, f], [f, f, dict(stopped='x')], [dict(f, code=0)], [dict(f, failed=good[row + 1]['run'])]: but(lambda l: l.__setitem__(slice(row, row), x))
        but(lambda l: l.insert(gate, f))
        for b in [*bad, []]:
            s.put(b); s.assertNotEqual(s.go(), ''); s.assertEqual(s.ran, []); s.assertIsInstance(s.report()[1], str)
        for text in '{', '[]\n', Path(s.w, 'log.jsonl').read_text()[:-5]:
            Path(s.w, 'log.jsonl').write_text(text); s.assertIn('cannot be read', s.go())
        Path(s.w, 'log.jsonl').write_text(json.dumps(good[0]) + '\n' + '{"stage": "inputs", "stage": "inputs", "passed": {}}\n'); s.assertIn('twice', s.go())
        os.remove(f'{s.w}/log.jsonl'); s.assertIn('no log', s.go()); s.assertEqual(s.ran, [])
    def test_light_that_no_record_names(s):
        s.assertEqual(s.go(), ''); log = s.log(); s.put(log[:4]); s.assertIn('no record', s.go()); s.put(log); Path(s.w, 'scored', 'x').write_text(''); s.assertIn('no record', s.go()); os.remove(f'{s.w}/scored/x')
        for f in list(os.listdir(f'{s.w}/scored')):
            if f not in {f for d in log[:4] for f in d.get('files', {})}: os.remove(f'{s.w}/scored/{f}')
        s.put(log[:4]); s.assertIn('before their stage', s.go())
        for k in qualify.STAGES: shutil.rmtree(f'{s.w}/stage-{k}')
        s.assertEqual(s.go(), ''); s.assertEqual(s.ran, qualify.plan()[2:]); s.assertEqual(s.report()[1], 0) # cut off after two lines, and it goes on
    def test_file_missing_from_record_and_folder(s):
        s.assertEqual(s.go(), ''); log = s.log(); f, _ = log[-2]['files'].popitem(); os.remove(f'{s.w}/scored/{f}'); s.put(log); s.assertIn('not all its files', s.go()); s.assertIn('not all its files', s.report()[1])
    def test_changed_light(s): s.assertEqual(s.go(), ''); Path(s.w, 'scored', sorted(os.listdir(f'{s.w}/scored'))[0]).write_text('x'); s.assertIn('not as it was written', s.go()); s.assertIn('not as', s.report()[1])
class Reader(unittest.TestCase):
    def test_killed_reader_is_no_failed_gate(s):
        with tempfile.TemporaryDirectory() as d, mock.patch('subprocess.run', lambda *a, **k: mock.Mock(returncode=-9, stdout='', stderr='')), s.assertRaisesRegex(SystemExit, 'killed'): qualify.read(d, d, True, 'inputs')
if __name__ == '__main__': unittest.main()
