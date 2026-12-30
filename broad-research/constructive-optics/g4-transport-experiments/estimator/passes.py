"""GPU milliseconds by kernel from stamps.json, beside the solve's own clocks. Usage: passes.py <folder> <tag> ..."""
import collections, json, sys
for tag in sys.argv[2:]:
    base = f'{sys.argv[1]}/{tag}/'
    total = collections.defaultdict(lambda: [0, 0.0])
    for at, passes in json.load(open(base + 'stamps.json')):
        for name, ms in passes:
            total[name][0] += 1; total[name][1] += ms
    own = json.load(open(base + 'arm.json'))['raw'][0]
    t = own['timingsMs']
    print(tag, 'gpu %.0f ms' % sum(v[1] for v in total.values()), '| solve %.0f' % t['total'], 'gather-finish %.0f' % t.get('gather-finish', 0), 'reconstruction %.0f' % t.get('reconstruction', 0), own['clocks'])
    for name, (n, ms) in sorted(total.items(), key=lambda kv: -kv[1][1])[:14]: print(f'   {name:28s}{n:6d}{ms:9.0f}')
