"""What an agreement may be used for: python3 scope.py <room> <sensors> <forward prefix> <reverse prefix> <new file.json>

`judge.py` compares all the light of one source at one sensor. Two errors that cancel there, as too much gloss and too little returned
light, still agree. So a pair that `agrees` can qualify that total and nothing below it, and only when the whole formal run has passed.
This writes the total, without authority of its own (`authority: none`), and sets each component beside it as a diagnosis: `parted` where
the references differ in it by a Welch test, Holm over all components of the room, and `one_side_only` where a single reference met it. A
component that is not parted is not qualified either: nobody has bounded how far it may be off. `total` is the way to a qualified number.
It wants the folder of `qualify.py report` and refuses all else."""
import json, os, sys
import evidence, judge, qualify
from scipy import stats

COMPONENTS = {'direct': [0], 'pane': [1], 'glass': [2, 5, 6], 'gloss': [3], 'returned': [4]}
USE = 'total light of this source at this sensor, within 3%. No component, no other place, no sum over sources, no map.'


class NotQualified(Exception): pass


def scope(room, sensors, a, b, count=8, inputs='inputs'):
    rows = judge.judge(room, sensors, a, b, count, inputs); names = evidence.sensors(sensors); lights, suns = evidence.lights(room, inputs); tests = []
    for light in lights:
        x, _ = evidence.run(a, light, names, count); y, _ = evidence.run(b, light, names, count, [0, 1, 3, 4] if light in suns else range(evidence.CLASSES))
        if light in suns: g, _ = evidence.run(b + '-glass', light, names, count, [2, 5, 6])
        for r in rows:
            if r['light'] != light or r['dark']: continue
            r['components'] = {}
            for part, classes in COMPONENTS.items():
                f = x[r['sensor']][:, classes].sum(1); q = (g if part == 'glass' and light in suns else y)[r['sensor']][:, classes].sum(1)
                size = r['forward'] or r['reverse']; c = dict(forward=f.mean(), reverse=q.mean(), share=f.mean() / size, difference_of_total=(q.mean() - f.mean()) / size, qualified=False)
                r['components'][part] = c
                if f.any() != q.any(): c['one_side_only'] = 'forward' if f.any() else 'reverse' # too rare for the other or missing there: no test can tell
                elif f.any():
                    c['p'] = float(stats.ttest_ind(f, q, equal_var=False).pvalue) if f.std() or q.std() else float(f.mean() == q.mean()); tests.append(c)
    top = 0
    for k, c in enumerate(sorted(tests, key=lambda c: c['p'])): top = max(top, min(1, c['p'] * (len(tests) - k))); c['parted'] = top < .05
    return dict(room=room, authority='none', use=USE, components='diagnosis only: none is qualified',
                pairs=[{k: r[k] for k in ('light', 'sensor', 'verdict', 'forward', 'reverse', 'diff', 'half', 'system', 'components') if k in r} for r in rows])


def total(report, stage, light, sensor, component=None):
    """The qualified light of one source at one sensor, from the folder that `qualify.py report` wrote after a formal run that passed whole. Anything else is
    refused: a component, a pair that does not agree, and any rehearsal, probe, unfinished or failed run."""
    if component is not None: raise NotQualified(f'{component}: no component is qualified')
    try: d = qualify.qualified(os.path.abspath(report)).get(stage)
    except (SystemExit, OSError) as why: raise NotQualified(str(why)) from None
    if d is None: raise NotQualified(f'{stage}: no such stage')
    for r in d['pairs']:
        if (r['light'], r['sensor']) == (light, sensor):
            if r['verdict'] != 'agrees': raise NotQualified(f'{light} {sensor}: {r["verdict"]}')
            return r['forward']
    raise NotQualified(f'{light} {sensor}: not measured')


def main():
    room, sensors, a, b, out = sys.argv[1:]
    try: d = scope(room, sensors, a, b)
    except evidence.Refused as why: print('REFUSED', why); return 2
    with open(out, 'x') as f: json.dump(d, f, indent=1, default=float)
    lit = [r for r in d['pairs'] if 'components' in r]; ok = [r for r in lit if r['verdict'] == 'agrees']
    print(f'agree: {len(ok)} of {len(lit)} totals. Diagnosis: this file alone qualifies nothing'); print(USE)
    print('share of the light in agreeing totals (diagnosis):', {c: f'{sum(r["components"][c]["forward"] for r in ok) / max(1e-300, sum(r["forward"] for r in ok)):.1%}' for c in COMPONENTS})
    for r in lit:
        for c, v in r['components'].items():
            if 'one_side_only' in v and abs(v['difference_of_total']) > .001: print(f'met by {v["one_side_only"]} alone: {r["light"]} {r["sensor"]} {c} {100 * v["difference_of_total"]:+.2f}% of the total, which {r["verdict"]}')
            if v.get('parted'): print(f'parted: {r["light"]} {r["sensor"]} {c} {100 * v["difference_of_total"]:+.2f}% of the total, which {r["verdict"]}')
    return 0
if __name__ == '__main__': sys.exit(main())
