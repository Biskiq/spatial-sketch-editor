# Constructive optics: recovered experiments

This is a research artifact, not a benchmark, production algorithm or product contract. The four
`experiment-N.py.gz` files and `experiment-N.original.txt` are respectively the exact Python and
standard-output blocks in §2, experiments 1–4, of the owner-supplied
`Research/Constructive-optical-research.md` investigative record. That record reports the scripts
and outputs as preserved from the original research session. The original machine, Python, NumPy,
BLAS/LAPACK and execution date were not recorded; this reproduction does not recover them.
The report separately identifies its post-hoc explanations. The `*.reproduced.txt` and
`supplementary-check.*` files here are **new** reproduction artifacts, not original research.

The source report SHA-256 was
`5c57388284896c95988d5aea72abc8e31c32fef0244da443dee7b978eee7ecbe`. The source script and
output hashes below cover the text inside the corresponding fences, including its terminating
newline. Scripts 1 and 2 contain trailing whitespace; all four scripts use lossless gzip so their
bytes remain intact without conflicting with the repository's whitespace gate. The hashes are
for *decompressed* script bytes, not the gzip containers. Recorded outputs are plain text.

| Experiment | Original Python SHA-256 | Original stdout SHA-256 |
| --- | --- | --- |
| 1 | `f219d915d1e44d028ce14368f10d02ae21c014ae3778388074d96542b61cbeb1` | `ed8fe17f7f2b28c6fb68ed4ee2909b674aaaf31aa2231321672bff5c3e083258` |
| 2 | `280984195cc46e52e5c0754d94512343c7606597c9ff40c773b720564013f7c2` | `ff389d95877f4775dbc3dd539dda6b89af8bb7cd3700d406b55289615825ab96` |
| 3 | `70f6fd296d443ec3d6e24b063ea0f61a23760861ba569f08a4259c139f7cdac5` | `268efe832d41734a758b3b6eba86fa4328ac44054f2e9f3e22d31cd7e587d4cb` |
| 4 | `5fd2649d3eb85ff22c8847864d169e8ad95a63b4f2116d10ecea569708d5f3a3` | `116b8d2968a899fa5cfa5a5ab47e2b57aaaa41c5e9b51c2fe0dbab6bc7a6b1df` |

## Reproduce

From the repository root, with Bash, Python 3.9 and network access to install NumPy in a
temporary environment (the following runs in a subshell and removes its temporary directory):

```sh
(
  set -euo pipefail
  cd broad-research/constructive-optics-experiments
  tmp=$(mktemp -d "$PWD/.reproduction.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  python3 -m venv "$tmp/venv"
  PIP_NO_CACHE_DIR=1 "$tmp/venv/bin/python" -m pip install 'numpy==1.26.4'
  for n in 1 2 3 4; do
    gzip -dc "experiment-$n.py.gz" > "$tmp/experiment-$n.py"
    "$tmp/venv/bin/python" "$tmp/experiment-$n.py" > "$tmp/experiment-$n.txt"
    if diff -u "experiment-$n.original.txt" "$tmp/experiment-$n.txt"; then
      echo "Experiment $n: exact stdout match"
    else
      status=$?
      if [ "$status" -ne 1 ]; then exit "$status"; fi
      echo "Experiment $n: stdout differs; inspect the diff above"
    fi
  done
  "$tmp/venv/bin/python" supplementary-check.py
)
```

Every decompression and script execution must succeed; a nonzero script exit stops the run.
The loop displays stdout differences but does not assert their cause: inspect them, including
possible floating-point differences, before treating a reproduction as equivalent. No experiment
modifies files or contacts external systems; the package installation does contact the package
index. Experiments 1–3 use NumPy, while 4 uses only the Python standard runtime. Generated files
and the environment live in a temporary directory removed on exit; an interrupted run may leave
`.reproduction.*` in this directory for manual cleanup.

## Recorded reproduction

Run on 2026-12-04 using macOS 15.8.2, arm64, Python 3.9.6 (Clang 17.0.0), NumPy 1.26.4
(`cp39` macOS arm64 wheel, bundled OpenBLAS 0.3.23.dev, ILP64). Installed NumPy only in the
temporary local virtual environment; no global dependency changed. Ran each decompressed script
through `.venv/bin/python` and captured stdout as `experiment-N.reproduced.txt`. All exited 0.

- **1:** exact stdout match, including five rounded cases; bright narrow-room Jacobi 0.784,
  room 0.182, four groups per room 0.048.
- **2:** exact stdout match, including 0.530 vs 0.058 without glass and 0.483 vs 0.053 with
  glass; the wrong opaque coarse model with true glass is 0.564.
- **3:** first, second and third reproduced spectral radii were `0.5623153311515765`,
  `3.1317391304347844`, `1.320869565217392`; originals were respectively
  `0.5623153311515754`, `3.1317391304347844`, `1.3208695652173907`. Differences are on the
  order of 10⁻¹⁵ and do not change the reported qualitative result. Floating-point eigensolvers
  and libraries can differ; the original environment is unknown.
- **4:** exact stdout match. Its memory units are calculated with 1024² bytes (MiB, despite
  the original `MB` labels), and its ray budgets are arithmetic based on assumed throughput,
  not measured browser/GPU performance.

## Model and interpretation

Experiment 1 uses 64 patches in two rooms and a smooth 1D periodic ring, a row-normalized
Gaussian portal coupling and 2% uniform escape. Its unused random generator and unused
`coarse_per_room` argument remain untouched. The reported iteration counts are
`ln(0.01)/ln(spectral radius)`: asymptotic/eigenmode estimates, not measured solve times,
integer iteration counts, or guaranteed transient convergence bounds. The glass case uses
an *exact* Galerkin operator, not a semantics-only guessed operator.

Experiments 2–3 use six rooms of 24 patches, two equal alcoves per room, within-room weights
1 versus 0.15, symmetric uniform room-to-neighbor coupling, 2% escape, spatially uniform
reflectance, and deterministic dense eigensolves. For the dipole (+1 in one alcove, −1 in
the other), the within-room eigenvalue is `(11 - 12 × 0.15)/(11 + 12 × 0.15) = 0.71875`.
Uniform inter-room connections annihilate this zero-sum mode; a room aggregate does not
represent it. For ρ=0.82 and no glass, the end-room eigenvalue is `0.82 × 0.90 × 0.71875 =
0.5304375`; when end rooms also have 0.25 glass coupling, the slowest alcove modes live in
interior rooms at `0.82 × 0.82 × 0.71875 = 0.4832875`. Splitting into alcove aggregates
captures those modes for this particular constructed matrix. This does not prove the same
partition is adequate for realistic geometry or directional transport.

Experiment 3 computes the pre-smoothed iteration `(I − ωP(PᵀÃP)⁻¹PᵀA)T`, with the true
fine operator `A` and stale coarse operator `Ã`. The true fixed point remains a fixed point
but that alone does not ensure convergence. The recorded ω=0.5 still diverges; it is one
choice of damping, not evidence that *all* fixed damping fails. GMRES, adaptive line search,
noisy coarse estimation and end-to-end renderer performance were not tested.

Experiment 4 assumes 2500 m² at 10 cm, 100 m² at 2 cm, no chart padding, metadata,
fragmentation, acceleration structures or mipmaps, and a 5% update footprint. A 4 ms slice
at assumed 100–300 million rays/second yields its stated ray density only if those rays are
available to the update, with no other overhead; neither throughput nor quality is measured.

## Separate supplementary checks and corrections

[`supplementary-check.py`](./supplementary-check.py) executes the original third script unchanged
in an isolated namespace and performs new matrix checks; the output of this later verification
is [`supplementary-check.reproduced.txt`](./supplementary-check.reproduced.txt).

1. The source record claims the corridor form-factor matrix is not area-symmetric at room
   boundary junctions because end and middle rooms have different neighbor counts. **That
   claim does not hold for these generated equal-area patches.** The supplementary check
   finds maximum `|F−Fᵀ| ≤ 1.74 × 10⁻¹⁸` at glass weights 0, 0.25 and 0.45 (roundoff),
   and row sums 0.98 to roundoff. Different total escape-to-neighbor weights alter diagonal
   room blocks, but each neighbor block has the same symmetric reciprocal weight. This is a
   correction about the toy matrix, not a claim of physical realism or reciprocity for
   arbitrary geometry and unequal patch areas.
2. For the stale-albedo setup the constant mode is exact, not merely approximate:
   `λ(ω) = 0.49[1 − ω(0.51/0.069)]`. For nonnegative damping its constant mode obeys
   `|λ(ω)| < 1` exactly for `0 ≤ ω < 0.411404561825`. Numerically the full matrix has spectral
   radius 1.320869565217 at ω=0.5 and **0.415434782609 at ω=0.25**. Thus smaller fixed
   damping does restore convergence for this one example; the bound is for its constant mode
   alone and is not a universal guarantee for other modes, scenes or stale operators.


## Blueprint discriminators

The subsequent planning commission added independent probes for a stale coarse correction, a partially trusted aperture guide, and ordered coverage hits under instance scale. The recorded coefficients, seeds, commands, numerical results and scope are in the [blueprint evidence](../../docs/plans/t2-light-and-form/evidence.md#three-discriminating-probes). These scripts have separate filenames and do not change the original experiments or their outputs. Preserve the evidence page or move this link to its enduring location when the blueprint retires.
