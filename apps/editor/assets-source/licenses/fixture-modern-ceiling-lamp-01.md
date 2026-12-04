# Modern Ceiling Lamp 01 — source and licence record

- Catalogue asset ID: `fixture-modern-ceiling-lamp-01`
- Work: “Modern Ceiling Lamp 01”
- Creator: James Ray Cock / Poly Haven
- Canonical source: https://polyhaven.com/a/modern_ceiling_lamp_01
- Licence: Creative Commons CC0 1.0 Universal
- Licence URL: https://creativecommons.org/publicdomain/zero/1.0/
- Rights classification: **A** (CC0; the P24A rights gate admits it)
- Attribution (optional under CC0): “Modern Ceiling Lamp 01” by James Ray Cock / Poly Haven.

The downloaded 1K glTF set matches Poly Haven's published MD5 checksums for every constituent file.

## Files and processing

- Acquired source set: 5 files, 436,065 bytes, file-set hash `d324ea2a3c480145e3cf8beca5ec9c408b257dbb`.
- Qualified probe derivative (`probe-trans100r9`, P8 D8 optical matrix): 433,452 bytes — SHA-256 `7c355e54f3d7e0319e3ec6b93490cecbc9e1fcbf3f7073ffadd34eb01b66acb0`.
- Production file: `static/models/fixtures/fixture-modern-ceiling-lamp-01.glb` — 90,740 bytes — SHA-256 `38f2fd32718a541e727a002b69099e9d26fc665c7000ae52ff7c67005c1bef9d`.
- Source: 5,602 triangles, 3 materials (`modern_ceiling_lamp_01_glass`, `modern_ceiling_lamp_01`, `modern_ceiling_globe`), 1K JPEG textures.
- Production: 5,602 triangles, 2 materials (`modern_ceiling_lamp_01_glass` transmissive frosted globe, `modern_ceiling_lamp_01` stem/canopy/bulb), 3 embedded 512×512 WebP textures, no animations, zero baked emission.
- Pivot normalization: source node frame translated by `(0, -1.1726436614990234, 0)` so the measured canopy top centre is the production origin.
- Delivery recipe: `assets-source/pipeline/normalize-asset.sh fixture-ceiling` v1 — MikkTSpace tangents, Meshopt compression, embedded WebP at 512 px.
- The qualified point emitter and P7 linked Glow (`fixtureGlow` on primitive 0 `modern_ceiling_lamp_01_glass`) are carried by the curated GroupTemplate, not baked into the GLB.
