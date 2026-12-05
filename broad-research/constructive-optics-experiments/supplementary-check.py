"""Supplementary reproduction checks; not part of the original investigation."""

import contextlib
import gzip
import io
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
original = gzip.decompress((HERE / "experiment-3.py.gz").read_bytes()).decode("utf-8")
namespace = {"__name__": "__supplementary__"}
# Running the original constructs the matrices; suppress only its already-archived output.
with contextlib.redirect_stdout(io.StringIO()):
    exec(compile(original, "experiment-3.py", "exec"), namespace)

build = namespace["build_corridor_and_alcove"]
p = namespace["P_room"]
a_dark = namespace["A_dark"]
a_bright = namespace["A_bright"]
t_dark = namespace["T_dark"]

for glass in (0.0, 0.25, 0.45):
    transport, _ = build(glass_leak=glass)
    form_factors = transport / 0.82
    print(f"glass={glass:.2f}: max |F-F.T| = {np.max(np.abs(form_factors - form_factors.T)):.17g}")
    print(f"glass={glass:.2f}: max |row sum - 0.98| = {np.max(np.abs(form_factors.sum(axis=1) - 0.98)):.17g}")

ratio = (1 - 0.50 * 0.98) / (1 - 0.95 * 0.98)
threshold = (1 + 1 / (0.50 * 0.98)) / ratio
print(f"constant-mode upper omega bound for |lambda| < 1: {threshold:.12f}")
for omega in (0.5, 0.25):
    coarse = p @ np.linalg.solve(p.T @ a_bright @ p, p.T @ a_dark)
    iteration = (np.eye(t_dark.shape[0]) - omega * coarse) @ t_dark
    radius = np.max(np.abs(np.linalg.eigvals(iteration)))
    constant_eigenvalue = 0.49 * (1 - omega * ratio)
    print(f"omega={omega:.2f}: spectral radius = {radius:.12f}; constant-mode eigenvalue = {constant_eigenvalue:.12f}")
