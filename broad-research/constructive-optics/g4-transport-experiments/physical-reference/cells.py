"""Production's receiver cells as rectangles for `forward ... cells=`: `cells.py <capture folder> <out>`."""
import json, sys
import numpy as np
folder, out = sys.argv[1:]
head = json.load(open(f'{folder}/field.json'))
F = np.fromfile(f'{folder}/field.bin', 'f4').reshape(-1, head['width']).astype(float)
axis = np.abs(F[:, :3]).argmax(1)
i = np.arange(len(F))
sign = np.sign(F[i, axis])
u, v = np.where(axis == 0, 1, 0), np.where(axis == 2, 1, 2)
lo, hi = F[:, 4:7], F[:, 7:10]
rows = np.c_[axis, sign, (lo[i, axis] + hi[i, axis]) / 2, lo[i, u], lo[i, v], hi[i, u], hi[i, v]]
box = (rows[:, 5] - rows[:, 3]) * (rows[:, 6] - rows[:, 4])
print(len(F), 'cells;', int((np.abs(np.abs(F[i, axis]) - 1) > 1e-5).sum()), 'not square to the axes;', int((np.abs(box / F[:, 3] - 1) > 1e-3).sum()), 'not whole rectangles,', F[np.abs(box / F[:, 3] - 1) > 1e-3, 3].sum(), 'm2')
rows.tofile(out)
