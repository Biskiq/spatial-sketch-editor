# E1 independent advisory report — retained record

`E1-research.md` is the independent advisor's report on the E1 spectral
atmosphere at base revision `1cdce628d25d957d5199600646f6c4fd62a12d6f`
(PR #572 before the directional solver). It is retained verbatim as research
evidence; it is not a contract. Its numerical appendix (scripts, raw per-seed
batches, summaries and the homogeneous-shell benchmark) is retained verbatim in
[`appendix/`](appendix/README.md); it measures against the committed reference
in `https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/reference`. Its TypeScript scripts
import production through an esbuild alias (`production/…`), so they live
outside the editor's type-checked trees; neither runs in routine CI.

## Provenance

| File as delivered | SHA-256 |
| --- | --- |
| `outputs/E1-research.md` (retained here) | `57662483911cf81dcad0f3dadd36c1593c3bf79fd912f23c7516fcd669efe7bb` |
| `outputs/E1-research.html` (rendering of the same report; not retained) | `c1e24bc1bbd930738b039ce0dc0da88b54055882dc5842927f0670fec40a3fc2` |
| `outputs/E1-numerical-appendix.zip` (unpacked into the appendix directory) | `306a8fd0f7ed21c1925241f6500c335c7c6373d777ba961cf74f324ff9c195bb` |

The advisor ran Node v26.7.0 against a read-only checkout at the base revision
with its installed esbuild. The appendix's other working directories
(`audit*`, `show*`, `smoke`, `test`, helper Python scripts) duplicated the
appendix or produced its figures and were not retained.

## How E1 used it

The PR's QA record ([`../README.md`](../README.md#reconciliation-with-the-advisory-report)) reconciles each finding
with the implementation: what was adopted, what was challenged with new
measurements, and which results were reproduced rather than re-derived.
