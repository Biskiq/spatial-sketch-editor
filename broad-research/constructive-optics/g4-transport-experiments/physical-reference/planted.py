"""Does the judge refuse a known error? planted.py <room> <sensors file> <forward> <forward, other seeds>
Both runs are the same physics by the same program, so no light is left out of either. The second is scaled by a planted error."""
import sys
import evidence, judge
room, sensors, a, b = sys.argv[1:5]; run, lights = evidence.run, evidence.lights
evidence.lights = lambda r, i: (lights(r, i)[0], set())
failed = False
for error in (0, .04, -.04, .1, -.1):
    def scaled(prefix, *rest, **kwargs):
        x, m = run(prefix, *rest, **kwargs)
        if prefix == b:
            x = {k: v * (1 + error) for k, v in x.items()}
            for v in m.values(): v[..., [0, 2, 3]] *= 1 + error
        return x, m
    evidence.run = scaled; rows = judge.judge(room, sensors, a, b)
    print(f'planted {100 * error:+.0f}%:', {v: sum(r['verdict'] == v for r in rows) for v in ('agrees', 'open', 'DIFFERS', 'dark')})
    failed |= any(r['verdict'] == ('agrees' if error else 'DIFFERS') for r in rows)
    if not error and not any(r['verdict'] == 'agrees' for r in rows):
        print('No positive agreement control. Sensitivity inconclusive.')
        failed = True
sys.exit(failed)
