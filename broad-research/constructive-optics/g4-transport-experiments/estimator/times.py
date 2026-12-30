"""Wall time, work and what each run says it missed.   times.py <folder> <tag> [<tag> ...]"""
import json, sys
folder, tags = sys.argv[1], sys.argv[2:]
for tag in tags:
    run = json.load(open(f'{folder}/{tag}/arm.json'))['raw'][0]
    ms, groups = run['timingsMs'], (run.get('terminal') or {}).get('groups')
    print(tag.ljust(5), 'lit s', run['clocks'].get('lit'),
          *(f'{k} {ms.get(k, 0):.0f}' for k in ('total', 'resident-ahead', 'resident-trace', 'gather-finish', 'planar-cohort', 'reconstruction')),
          'roots', run['stages']['rootsTraced'], 'field %.3f%%' % (100 * (run.get('fieldNoise') or {'relativeRms': float('nan')})['relativeRms']),
          'missed', sum(g['missed'] for g in groups) if groups else 'refused')
