"""Writes the numbers that both references share: `freeze.py <capture folder> <room>` -> inputs/<room>.txt.

Shared on purpose: the authored lights, the sky grids and the material constants. They are what the
question is, not part of the answer. Geometry and scattering are written by hand in each reference.
"""
import json, os, sys

folder, room = sys.argv[1:]
data = json.load(open(f'{folder}/input.json'))
shading = dict(data['shading'])
used = {}
for mesh in data['scene']['changed']:
    kind, *names = json.loads(mesh['path'])
    for k, slot in enumerate(mesh['materials']):
        if slot: used.setdefault(json.loads(slot)[0], f'{kind}/{names[0][:40]}/{k}')
rows = [f'# {room}: lights, sky grids and material constants of the captured scene']
for key, first in used.items():
    m = shading[key]
    rows.append(' '.join(['material', key[:8], *(repr(v) for v in [*m['rho'], *m['f0'], m['roughness'], m['metalness']]), '#', first]))
for m in data['scene']['materials']:
    if m['surface']['kind'] == 'thin-sheet':
        rows.append('sheet ' + ' '.join(repr(v) for v in m['surface']['sheetColour']))
for s in data['admitted']:
    if s['kind'] == 'distant':
        rows.append(f"distant {s['sourceId']} " + ' '.join(repr(v) for v in [*s['cone']['direction'], s['cone']['angularRadius'], *s['irradiance']]))
    elif s['kind'] == 'point':
        l = s['light']
        rows.append(f"point {s['sourceId']} " + ' '.join(repr(v) for v in [*l['position'], *l['intensity'], l['range'], int(s['shadow'])]))
    else:
        f = s['field']
        rows.append(f"sky {s['sourceId']} {f['columns']} {f['rows']}")
        for j in range(f['rows']):
            row = f['rgb'][3 * j * f['columns'] : 3 * (j + 1) * f['columns']]
            rows.append('0' if not any(row) else ' '.join(f'{v:.7g}' for v in row))
os.makedirs('inputs', exist_ok=True)
open(f'inputs/{room}.txt', 'w').write('\n'.join(rows) + '\n')
