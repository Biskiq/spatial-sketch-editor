"""Summarize time, terminal status and mapped bytes from the research timeline."""
from pathlib import Path
from collections import defaultdict
import sys
import json
import numpy as np
from PIL import Image

def summary(folder):
    run = json.loads((folder/'timeline.json').read_text())
    assert not run['log'], run['log']
    maps = folder/'traffic.json'
    traffic = json.loads(maps.read_text()) if maps.exists() else []
    for i, step in enumerate(run['steps']):
        name = step['name']
        if name != 'cold':
            continue
        last = [e for e in run['events'] if e['step'] == name][-1]
        assert last['tracer']=='gpu-view' and last['status']=='published' and last['spp']==64
        a = step['accuracy']
        counts = [s['actualRootsPerReplicate'] for s in a['sources']]
        p = [r for r in run['pictures'] if r['step']==name][-1]
        image = np.array(Image.open(folder/p['file']).convert('RGB'), dtype=float)
        yield image, [folder.name, step['first'],step['lit'],step['settled'],sum(counts)*8,
                      a['cells']['count'],sum(g['missed'] for g in a['groups'] if g['group'].startswith('flux')),
                      sum(g['missed'] for g in a['groups'] if g['group'].startswith('peak')),last['reason']]
    if traffic:
        for j,step in enumerate(run['steps']):
            to = run['steps'][j+1]['from'] if j+1 < len(run['steps']) else float('inf')
            rows = defaultdict(list)
            for t, kernel, *counts in traffic:
                if step['from'] <= t < to:
                    rows[kernel].append(list(map(int,counts)))
            for label, group in rows.items():
                print(step['name'],label,len(group),*np.sum(group,axis=0))

baseline=None
for path in sys.argv[1:]:
    for image, metrics in summary(Path(path)):
        if baseline is None:
            baseline=image
        print(*metrics,round(np.mean((baseline-image)**2)**.5,4))
    # Print pass time by callback window. Queue delays can move samples across boundaries.
    directory = Path(path)
    if (directory / 'stamps.json').exists():
        step = json.loads((directory / 'timeline.json').read_text())['steps'][0]
        stamps = json.loads((directory / 'stamps.json').read_text())
        for phase in ['first','lit','settled']:
            ms = defaultdict(float)
            for t, group in stamps:
                if t - step['from'] <= step[phase] or phase == 'settled':
                    for kernel, dt in group:
                        assert 0 <= dt < 1000
                        ms[kernel] += dt
            print(phase, round(sum(ms.values())), {k: round(v) for k, v in ms.items()})
