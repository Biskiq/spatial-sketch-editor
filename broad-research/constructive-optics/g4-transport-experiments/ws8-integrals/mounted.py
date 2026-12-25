"""Extract critical path and quality counters, without copying the 537 MB of images."""
import json
import pathlib
import subprocess
import sys

root = pathlib.Path(subprocess.check_output(['git', 'rev-parse', '--git-common-dir'], text=True).strip())
runs = root / 'qei/g4-stage-6b-mounted/runs'
names = sys.argv[1:] or ['20261223T195302Z-f6f2d0']
for name in names:
    m = json.loads((runs / name / 'artifacts/mounted.json').read_text())
    w = m['backends']['webgpu']
    t = {v['phase']: v['atMs'] for v in w['phaseTimeline']}
    world = t['post-g4-settle'] - t['caustic-terminal-stage']
    eye = t['collect-full'] - t['post-g4-settle']
    print(name, 'critical path (world, eye, total) ms', world, eye, world+eye)
    print('witnesses', len(m['gates']), 'failures', len(m['failures']))
    print('settle transitions', [z['wallMs'] for z in w['initialPostG4Settle']['transitions']])
    count = 0
    for key in ('stage','preview'):
        s = w['full']['snapshots'][key]['caustic']
        r = s['lastReport']
        g = w['full']['g3'][key]
        print(key, s['lastReason'], s['ws6FirstLightMs'], r['roots'],
              g['width'], g['height'], g['spp'], g['final'], g['milliseconds'])
        count += g['width'] * g['height'] * g['spp']
        print({k:r['memory'].get(k) for k in ['receiverLeaves','receiverFaceLinks','uStoreEvents','capacityPeakCpuBytes']})
        print('slow units', [(v['phase'],round(v['elapsedMs'],2))
                              for v in r['sliceTelemetry']['breaches'] if v['elapsedMs']>32])
        for z in r['terminal']['groups']:
            print(z['group'],z['objectives'],z['missed'],z['unsupported'])
    print('aggregate paired samples per second', count*1000/eye)

