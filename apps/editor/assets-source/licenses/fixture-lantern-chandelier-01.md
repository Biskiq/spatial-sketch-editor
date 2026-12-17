# Lantern Chandelier 01 — source and licence record

- Catalogue asset ID: `fixture-lantern-chandelier-01`
- Work: “Lantern Chandelier 01”
- Creator: Kirill Sannikov / Poly Haven
- Canonical source: https://polyhaven.com/a/lantern_chandelier_01
- Licence: Creative Commons CC0 1.0 Universal
- Licence URL: https://creativecommons.org/publicdomain/zero/1.0/
- Rights classification: **A** (CC0; the P24A rights gate admits it)
- Attribution (optional under CC0): “Lantern Chandelier 01” by Kirill Sannikov / Poly Haven.

The downloaded 1K glTF set matches Poly Haven's published MD5 checksums for every constituent file.
The D8c.1 acquisition report records the URLs, headers, expected and actual checksums, and the
licence-page snapshot:

- `https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d8c-probe/evidence/acquisition-report.json` — SHA-256 `26c6da42b63617cd96fd21106943e557a2d34233f577e02cbec7453f7174b925`.
- `https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d8c-probe/evidence/polyhaven-license.html` — SHA-256 `d6eb4c64b847ee38970cc6ae43923ef39449bd320d69ef647550a2d1c8398db7`.

## Files and processing

- Acquired source set: 9 files, 1,480,125 bytes, file-set hash `9fa2671b82fa607b5060f188595686ad50572bce`.
- Qualified probe derivative (`probe-graph`, D8c.1 recipe): 1,544,568 bytes — SHA-256 `8dd0c521207ed253e5fa513c5100afa1f12212d33d109edead3e9aa87069e9ac`.
  Its base `probe-stripped` is SHA-256 `a012c62b1bc698fe0adecfab2a5f9bc65b589b5fa0b7d32cd6d74e6ac3e3f002`.
- Production file: `static/models/fixtures/fixture-lantern-chandelier-01.glb` — 336,152 bytes — SHA-256 `6bdbd824618c21a450340a080edc99535af23456710425641fa8fcf4c3ccb361`.
- Source: 5,971 triangles, 3 materials, baked emissive material (P2 strip), 1K JPEG textures.
- Glass correction: the qualified derivative takes the alpha recipe from the **original Blender
  material graph** (the supplied glTF's alpha was incomplete). The graph snapshot is
  `https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d8c-probe/evidence/lantern-source-graph.json` — SHA-256
  `f7cb191945da6169ca0706ef74500b46ab2988264a0abdbdcbcffeef96b37a16`. The bounded merge is the
  D8c.1 `merge-glass.mjs` step; nothing else in the material graph is edited.
- Production: 5,971 triangles, 3 materials, 6 embedded 512×512 WebP textures, no animations.
- Pivot normalization: source node frame translated by
  `(-0.001171796309850642, -0.012329237947895422, -0.008521324392462535)` so the measured canopy
  top centre is the production origin. No rotation, scale or material edit.
- Delivery recipe: `assets-source/pipeline/normalize-asset.sh fixture-ceiling` v1 — prune, dedup,
  MikkTSpace tangents, then `gltf-transform optimize` with Meshopt and embedded WebP at 512 px,
  with flatten, join, palette, simplify, weld and every other material-changing pass disabled.
- The qualified point emitter is carried by the curated GroupTemplate, not baked into the GLB. Its
  calibration is recorded in `fixtures-production.json` and `CURATED_FIXTURE_VERIFICATIONS`.
