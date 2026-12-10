# L0 Mitsuba 3 reference

Optional, offline scientific reference for the Light Laboratory. It sits beside the closed forms and the
Laboratory's own stdlib Python integrator (`../l0_reference.py`) as a third, independently implemented
estimator. Mitsuba is never imported by Biskiq, never bundled, never installed by `npm ci`, and never run
by CI. `npm run lab:l0 -- qualify` uses it only when `L0_MITSUBA_PYTHON` names its interpreter.

## Install (reproducible, isolated)

Python 3.12, with [uv](https://docs.astral.sh/uv/) or plain `venv` + `pip`. The lock file pins both
packages by version and hash.

```bash
uv venv --python 3.12 ~/.cache/biskiq-l0-mitsuba
```

```bash
uv pip install --python ~/.cache/biskiq-l0-mitsuba/bin/python --require-hashes -r apps/editor/tests/e2e/l0-laboratory/reference/mitsuba/requirements.txt
```

```bash
L0_MITSUBA_PYTHON=~/.cache/biskiq-l0-mitsuba/bin/python npm run lab:l0 -- qualify
```

`requirements.in` names the pins; `requirements.txt` is generated from it (command at its top). The
environment installs exactly `mitsuba==3.9.1` and `drjit==1.5.0`, no other package.

The adapter uses the `scalar_rgb` variant: portable CPU, no LLVM or CUDA runtime. Mitsuba prints
`jitc_llvm_init(): LLVM API initialization failed` on hosts without LLVM; the scalar variant does not
need it and the runner filters the line.

## Boundary

`../l0_common.py` is the shared reference boundary: it reads the existing `l0-evaluated-world@2` export
(no second exporter or scene resolver), audits it, admits queries, applies the predeclared uncertainty
targets with adaptive doubling, and writes the `l0-reference-artifact@1` record bound to the run id and
the export's file digests. `../l0_mitsuba.py` supplies only a sampler per admitted query. Future optical
slices extend this boundary with their own admitted quantities and path classes; nothing beyond the
current sky-direct experiments is implemented.

Physical equivalence with the candidate contract:

| Contract | Mitsuba |
| --- | --- |
| Exported world triangles, metres, Y-up right-handed | one PLY mesh of the same triangles, unchanged; Mitsuba is unitless |
| Constant sky, `ground: sky`, group radiance summed | one `constant` emitter of the summed radiance (full sphere) |
| Hemispherical irradiance, `sky-direct` | `irradiancemeter` on a 0.2 mm square at the footprint point raised 1 mm along the side; `path`, `max_depth` 1; black occluders |
| Outgoing radiance, `sky-direct` then one Lambert reflection | `radiancemeter` 1 cm off the point looking back along the side; two-sided `diffuse` of the declared albedo; `path`, `max_depth` 2 |
| Footprints | the same footprint points as every producer (`footprint_points`) |
| Replicates | distinct seeds, each a different Mitsuba sampler seed per point |

Not admitted, and refused rather than substituted: incoming directional radiance, integral flux, any
basis other than linear Rec.709 RGB, any path class other than exactly `sky-direct`, unknown sources,
and skies with a black ground.

## Licensing review

Against [the repository's dependency-licensing contract](../../../../../../../docs/reference/resources.md#dependency-licensing).

1. **Identification.**
   - `mitsuba` 3.9.1: BSD-3-Clause (`LICENSE`, © 2017 Wenzel Jakob; PyPI classifier "BSD License").
   - `drjit` 1.5.0: BSD-3-Clause (same).
   - Shared libraries the macOS wheel ships, verified by file:
     - Embree 3 (`libembree3`): Apache-2.0.
     - OpenEXR/IlmBase (`libHalf`, `libIex`, `libIexMath`, `libIlmImf`, `libIlmImfUtil`, `libIlmThread`, `libImath`): BSD-3-Clause.
     - libjpeg-turbo (`libjpeg-mitsuba`): IJG, BSD-3-Clause and Zlib. Its licence text ships in `share/doc/mitsuba/LICENSE.md`.
     - libpng (`libpng-mitsuba`): libpng-2.0.
     - pugixml: MIT.
     - nanobind (`libnanobind-drjit`): BSD-3-Clause.
     - nanothread, drjit-core, drjit-extra, struct-jit: BSD-3-Clause.
   - The Hosek–Wilkie sky data the wheel carries (`mitsuba/data/sunsky`): BSD-3-Clause. The adapter does not use it.
   - Statically linked sources follow the upstream `ext/` declarations (for example zlib: Zlib; tinyformat: BSL-1.0; rgb2spec: BSD-3-Clause). These were taken from upstream, not verified in the binaries.
   - No copyleft, source-available or field-of-use component was found.
2. **Distribution:** none. The package is installed only into a developer's isolated virtual
   environment for offline qualification. It never reaches the browser bundle, server, worker or CI.
3. **Obligations:** BSD/MIT/Apache/IJG/libpng notice obligations attach to redistribution. Nothing is
   redistributed, so no obligation is triggered. The wheels are installed unmodified from PyPI.
4. **Compatibility:** permissive only. This forecloses no product licence.
5. **Modification policy:** unmodified upstream wheels, pinned by hash.
6. **Change:** a version bump, a new variant needing LLVM or CUDA, or any move toward distribution
   repeats this review.
