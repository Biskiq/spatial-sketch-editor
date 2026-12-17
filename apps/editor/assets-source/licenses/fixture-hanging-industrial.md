# Hanging Industrial Lamp — source and licence record

- Catalogue asset ID: `fixture-hanging-industrial`
- Work: “Hanging Industrial Lamp”
- Creator: Kuutti Siitonen / Poly Haven
- Canonical source: https://polyhaven.com/a/hanging_industrial_lamp
- Licence: Creative Commons CC0 1.0 Universal
- Licence URL: https://creativecommons.org/publicdomain/zero/1.0/
- Rights classification: **A** (CC0; the P24A rights gate admits it)
- Attribution (optional under CC0): “Hanging Industrial Lamp” by Kuutti Siitonen / Poly Haven.

The downloaded 1K glTF set matches Poly Haven's published MD5 checksums for every constituent file.
The D8c.1 acquisition report records the URLs, headers, expected and actual checksums, and the
licence-page snapshot:

- `https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d8c-probe/evidence/acquisition-report.json` — SHA-256 `26c6da42b63617cd96fd21106943e557a2d34233f577e02cbec7453f7174b925`.
- `https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d8c-probe/evidence/polyhaven-license.html` — SHA-256 `d6eb4c64b847ee38970cc6ae43923ef39449bd320d69ef647550a2d1c8398db7`.

## Files and processing

- Acquired source set: 7 files, 3,243,654 bytes, file-set hash `93bdeee802d5c557ec986ed728bf843b41ead1fb`.
- Qualified probe derivative (`probe-stripped`, D8c.1 recipe): 3,241,376 bytes — SHA-256 `b3453f7431917e8178f02d2e0f5d939e23e255fb4d755891f77b5f9c9faef3aa`.
- Production file: `static/models/fixtures/fixture-hanging-industrial.glb` — 229,496 bytes — SHA-256 `6c189036928e0852dcba12376a58a279021eb21799c689da678ead952cc8d01d`.
- Source: 9,530 triangles, 2 materials, baked emissive material (P2 strip), 1K JPEG textures.
- Production: 9,530 triangles, 2 materials, 4 embedded 512×512 WebP textures, no animations.
- Pivot normalization: source node frame translated by `(-0, -0.015337205491960049, -0)` so the
  measured canopy top centre is the production origin. No rotation, scale or material edit.
- Delivery recipe: `assets-source/pipeline/normalize-asset.sh fixture-ceiling` v1 — prune, dedup,
  MikkTSpace tangents, then `gltf-transform optimize` with Meshopt and embedded WebP at 512 px,
  with flatten, join, palette, simplify, weld and every other material-changing pass disabled.
- The qualified point emitter is carried by the curated GroupTemplate, not baked into the GLB. Its
  calibration is recorded in `fixtures-production.json` and `CURATED_FIXTURE_VERIFICATIONS`.
