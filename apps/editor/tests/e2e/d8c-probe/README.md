# D8c.1 fixture probe

Test-only harness for D8c fixture qualification. It builds the Salon and Gallery reference Worlds
through the real Layout planner and the product Paint path, then renders candidate GLBs through the
real editor renderer with one ordinary Scene light. Results are in
[`probe-report.md`](./probe-report.md), and the fixed criteria are in
[`evidence/requal/criteria.md`](./evidence/requal/criteria.md).

Nothing here is production code or production asset data. Candidate and derivative GLBs, the full
capture archive and the acquisition bytes stay in the retention store outside the repository.

## Retention layout

```
fixture-retention/
  acquisition/<slug>/            Poly Haven 1K glTF sets, probe-source.glb, probe-stripped.glb, budget-trial.glb
  acquisition/lantern_chandelier_01/blend/   the source .blend (alpha-polarity check)
  requal-derive/                 extracted and merged Lantern glass textures
  requal-serve/<slug>/           probe-<variant>.glb (derivatives + links to source/stripped), variants.json
  requal-evidence/stage-{a,b,c,p}/  results.jsonl, png/, mask/, analysis.json, sheets
```

## Rebuild the derivatives

`derive.mjs` makes `probe-stripped.glb` (P2: emissive factors, textures and strength removed).
The requalification variants start from it:

```sh
cd apps/editor
R=/Users/tony/Documents/Biskiq/fixture-retention
node tests/e2e/d8c-probe/requal/derive-variants.mjs extract $R/acquisition $R/requal-derive
python3 -I tests/e2e/d8c-probe/requal/merge-glass.py $R/requal-derive
node tests/e2e/d8c-probe/requal/derive-variants.mjs build $R/acquisition $R/requal-derive $R/requal-serve
```

`merge-glass.py` needs Pillow. It is an offline tool for this probe, not a repository dependency.
D8c.2 ingestion must re-express the Lantern merge in the admitted toolchain. The build output
must match [`evidence/requal/derivatives.json`](./evidence/requal/derivatives.json) byte for byte.

`blend-graph.py` prints the material node graphs of a `.blend`. It verified the Lantern alpha
polarity:

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
  $R/acquisition/lantern_chandelier_01/blend/lantern_chandelier_01_1k.blend \
  --python tests/e2e/d8c-probe/requal/blend-graph.py
```

## Serve the probe page

```sh
D8C_RETENTION=$R/requal-serve D8C_PROBE_PORT=5321 \
npx vite --config vite.d8c-probe.config.ts --host 127.0.0.1
```

Open `http://127.0.0.1:5321/tests/e2e/d8c-probe/index-fixture.html?candidate=lantern&variant=graph&paint=1&hud=1`.

## Capture and analyse

```sh
E=$R/requal-evidence
node tests/e2e/d8c-probe/requal/plans.mjs c > $E/stage-c.json      # stages a, b, c, p
node tests/e2e/d8c-probe/requal/run.mjs $E/stage-c.json $E/stage-c
node tests/e2e/d8c-probe/requal/analyze.mjs $E/stage-c
node tests/e2e/d8c-probe/requal/stagec.mjs $E/stage-c                # envelope, parity, repeatability
node tests/e2e/d8c-probe/requal/mounts.mjs $E/stage-c > mount-emitter.json
node tests/e2e/d8c-probe/requal/sheet.mjs $E/stage-c out.png 4 "title" <id@backend> ...
```

`run.mjs` makes readiness explicit instead of relying on a timer. Each capture waits for the model
to draw, textures to decode, `compileAsync` to finish, the WebGPU queue to drain and 30 frames to
be observed. It then takes lossless PNGs 20 frames apart until two agree (no more than 0.05% of
pixels differing by more than 2/255). It awaits `__D8C_READY__` once and never polls
`page.evaluate` while the renderer initialises, because polling starves headless Dawn. Region
masks are flat-colour renders from the same camera. Results append to `results.jsonl`, and
captured ids are skipped on rerun.

Headless WebGPU needs `--enable-unsafe-webgpu --enable-features=Metal --use-angle=metal`, which
the scripts already set.

## Query parameters

| Parameter | Values |
| --- | --- |
| `candidate` | `hanging-industrial`, `lantern`, `modern-ceiling`, `wall-sconce` |
| `world` | `salon`, `gallery` |
| `variant` | `source`, `stripped`, or a derivative from `variants.json` |
| `view` | `close`, `room`, `range`, `under` |
| `state` | `on`, `off` (Off realizes no Scene light) |
| `anchor` / `nudge` | a named emitter anchor (`bulb`, `glass`, `mouth`); `x,y,z` metres |
| `kind`, `intensity`, `range`, `angle`, `penumbra` | ordinary Scene light (candela, metres, degrees) |
| `shadow`, `bodyShadow` | `1`/`0`: light Shadow; fixture body casting |
| `sky` | a sky preset (default: the World's) |
| `paint` | `1`: product Paint path (plaster Walls and lid, oak floor); unpainted otherwise |
| `ceiling`, `floor` | `lid`/`panel`, `layout`/`slab` (defaults follow `paint`) |
| `shadowNear`, `noCast` | **diagnostics only**: shadow-camera near (m); material-name suffixes that do not cast |
| `mask`, `hud` | `1`: region mask render; label overlay |
