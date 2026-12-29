"""Cell averages and constants of the three B controls, for c2-controls.ts. Prints JSON."""
import json
from flux import ALPHA, BLOCK, COARSE, FINE, FOLD, HALF, INDEX, MU, R, Z
from reference import reference

print(json.dumps({
    'sphere': {'cells': reference(None, True).tolist(), 'coarse': reference(None, False).tolist(),
               'step': FINE, 'radius': R, 'plane': Z, 'alpha': ALPHA},
    **{name: {'cells': reference(g, True).tolist(), 'coarse': reference(g, False).tolist(),
              'step': COARSE, 'lamp': HALF.tolist(), 'gain': g.gain, **g.__dict__}
       for name, g in (('block', BLOCK), ('mirror', FOLD))},
    'absorption': MU, 'index': INDEX.tolist(),
}))
