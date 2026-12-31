"""The negative controls: a defect in forward against the untouched reverse. controls.py <prefix, e.g. work/scored/gallery-frozen>
What each must find was set before the run, from pilots with other seeds (README): a defect must DIFFER wherever the
pilot has it move the light that is compared by 5% or more and reverse can resolve it."""
import sys
import evidence, judge
E = {'no-side-exit': ['amber-floor', 'mirror-floor'], 'hide-sliver': ['dark-sliver']}
TWICE = {'gallery-light-centre': 'amber-floor amber-ceiling orb-floor brass-floor mirror-floor north-floor print sill centre-ceiling west-floor door-side eye-print.matte eye-orb.matte eye-orb.gloss eye-floor.matte eye-ceiling.matte eye-ceiling.gloss',
         'gallery-light-east': 'sun-floor sun-wall amber-floor amber-plinth mirror-floor', 'gallery-light-west': 'north-floor sill west-floor west-far west-corner door-side eye-floor.matte'}
base = sys.argv[1]; names = 'sensors/gallery.txt'; lights = evidence.lights; bad = 0
def rows(defect, which):
    evidence.lights = lambda r, i: (which, lights(r, i)[1] & set(which)); out = judge.judge('gallery', names, f'{base}-{defect}', f'{base}-R'); evidence.lights = lights
    return {(r['light'], r['sensor']): r for r in out}
clean = {(r['light'], r['sensor']): r for r in judge.judge('gallery', names, f'{base}-F', f'{base}-R')}
def told(defect, which, must):
    global bad; got = rows(defect, which); miss = [m for m in must if got[m]['verdict'] != 'DIFFERS']; bad += bool(miss)
    print(f'{defect}: DIFFERS at {len(must) - len(miss)} of the {len(must)} places where it must' + ''.join(f'\n  MISSED {m[0]} {m[1]} {100*got[m]["diff"]:+.2f}% ±{100*got[m]["half"]:.2f}%' for m in miss))
    for m in must: print(f'    {m[0]:21s} {m[1]:18s} {100*got[m]["diff"]:+8.2f}% ±{100*got[m]["half"]:.2f}%   untouched {100*clean[m]["diff"]:+.2f}% ±{100*clean[m]["half"]:.2f}%')
    print('  also DIFFERS at', [k for k, r in got.items() if r['verdict'] == 'DIFFERS' and k not in must])
for d, places in E.items(): told(d, ['sun'], [('sun', p) for p in places])
told('direct-twice', list(TWICE), [(l, p) for l, v in TWICE.items() for p in v.split()])
got = rows('no-next-side-exit', ['sun']); print('no-next-side-exit, which light cannot take: must not differ anywhere:', [k for k, r in got.items() if r['verdict'] == 'DIFFERS'] or 'none')
print('untouched: DIFFERS at', [k for k, r in clean.items() if r['verdict'] == 'DIFFERS'] or 'none'); sys.exit(bad > 0)
