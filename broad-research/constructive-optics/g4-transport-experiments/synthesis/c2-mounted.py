"""The mounted runs of CP3C.2 in brief: python3 c2-mounted.py <folder of a run>... > c2-mounted.json

Runs come from ../live-timeline/live-timeline.mjs with DRAWS=1. Each keeps its own scene: the
gallery and the Hall are never pooled.
"""
import json
import pathlib
import sys

out = []
for folder in map(pathlib.Path, sys.argv[1:]):
    arm = json.loads((folder / 'arm.json').read_text())
    record = json.loads((folder / 'timeline.json').read_text())
    steps = []
    for raw in arm['raw']:
        told = raw.get('told') or {}
        coverage = told.get('coverage') or {}
        groups = (raw.get('terminal') or {}).get('groups') or []
        times = raw.get('timingsMs') or {}
        publication = coverage.get('publication') or {}
        accuracy = {k: v for k, v in (told.get('accuracy') or {}).items() if k not in ('contract', 'tables')}
        if accuracy.get('strata'):
            accuracy['strata'] = {k: v for k, v in accuracy['strata'].items() if k != 'limitedNames'}
        steps.append({
            'step': raw['step'],
            'seconds': {k: v for k, v in raw['clocks'].items() if v is not None},
            'objectives': {g['group']: f"{g['missed']} missed, {g['unsupported']} unsupported of {g['objectives']}" for g in groups},
            'accuracy': accuracy,
            'fieldNoise': raw.get('fieldNoise'),
            'outcome': {k: publication.get(k) for k in ('outcome', 'generationId', 'reason')},
            'gaps': sorted({f"{g['id']}: {g['disposition']}, {g['drawnResult']}" for g in coverage.get('gaps', [])}),
            'generation': told.get('generation'),
            'drawn': told.get('drawn'),
            'wrongEpochDraws': told.get('wrongEpochDraws'),
            'transportElision': told.get('transportElision'),
            'planar': told.get('planar'),
            'ms': {k: round(v, 1) for k, v in times.items() if k in ('planar-cohort', 'planar-work', 'gather-direct-sum', 'gather-reflected-sum', 'gather-finish')},
        })
    out.append({
        'run': folder.name, 'head': arm['head'][:9], 'changedFiles': arm['changed'], 'mode': arm['mode'] or 'resident-integrated',
        'salt': arm['salt'], 'pose': arm['pose'], 'world': arm['other'].get('LOAD'), 'surface': arm['other'].get('SURFACE', 'stage'),
        'cpu': arm['cpu'], 'complete': arm['complete'], 'steps': steps,
        # Work on something destroyed shows here and nowhere else.
        'deviceWarnings': sorted({text for _, text in record['log'] if 'derived_inert' not in text}),
    })
print(json.dumps({'contract': 'c2-mounted/v1', 'runs': out}, indent=1))
