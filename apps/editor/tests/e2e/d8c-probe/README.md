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
  acquisition/lantern_chandelier_01/blend/      the source .blend (alpha-polarity check)
  acquisition/lantern_chandelier_01/reference/  the published primary render
  requal-derive/                 extracted and merged Lantern glass textures
  requal-serve/<slug>/           probe-<variant>.glb (derivatives + links to source/stripped), variants.json
  requal-evidence/stage-{a,b,c,p,v}/  results.jsonl, png/, mask/, analysis.json
  requal-evidence/sheets/        full-size PNG sheets
```

## Reproduce from scratch

Every step is scripted; the committed evidence names what each step must reproduce. The toolchain
is recorded in [`evidence/requal/environment.json`](./evidence/requal/environment.json). Run from
`apps/editor` with an empty store:

```sh
cd apps/editor
P=tests/e2e/d8c-probe
R=/path/to/fixture-retention
```

**1. Acquire and measure.** Downloads the four 1K glTF sets, the Lantern `.blend` and reference
render; verifies each published MD5 and size; writes `acquisition-report.json` and
`lantern-source-graph.json`. `measure.mjs` writes `geometry-report.json`. All three must equal the
committed copies in `evidence/` (the acquisition report's sha256 for every file).

```sh
node $P/acquisition/acquire.mjs $R/acquisition
node $P/acquisition/measure.mjs $R/acquisition
```

`acquire.mjs` keeps the Poly Haven API responses (`info-*.json`, `files-*.json`) after the first
fetch. A later fetch can see a changed listing, so a mismatch there means the source moved, not
that the recipe broke.

**2. Probe inputs and derivatives.** `prepare.mjs` makes `probe-source.glb` and the budget trial;
`derive.mjs` strips baked emission (P2) into `probe-stripped.glb`. The requalification variants
start from the stripped file:

```sh
node $P/acquisition/prepare.mjs $R/acquisition
D8C_RETENTION=$R/acquisition node $P/derive.mjs
node $P/requal/derive-variants.mjs extract $R/acquisition $R/requal-derive
node $P/requal/merge-glass.mjs $R/requal-derive
node $P/requal/derive-variants.mjs build $R/acquisition $R/requal-derive $R/requal-serve
```

The build's `variants.json` must match
[`evidence/requal/derivatives.json`](./evidence/requal/derivatives.json) byte for byte. That covers
every derivative GLB and the merged glass textures. `merge-glass.mjs` uses `sharp`, a declared
editor dev dependency (the image library `@gltf-transform/cli` already uses for WebP), so D8c.2
ingestion can call the same step. Budget trials are a size check only (all under 1 MiB); their
bytes are not part of the gate.

`blend-graph.py` prints the material node graphs of a `.blend`. It verified the Lantern alpha
polarity, and its output must agree with `evidence/lantern-source-graph.json`:

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
  $R/acquisition/lantern_chandelier_01/blend/lantern_chandelier_01_1k.blend \
  --python $P/requal/blend-graph.py
```

**3. Serve the probe page** (leave it running for step 4):

```sh
D8C_RETENTION=$R/requal-serve D8C_PROBE_PORT=5321 \
npx vite --config vite.d8c-probe.config.ts --host 127.0.0.1
```

Open `http://127.0.0.1:5321/tests/e2e/d8c-probe/index-fixture.html?candidate=lantern&variant=graph&paint=1&hud=1`.

**4. Capture and analyse.** Stages A and B were exploratory; C is the measured envelope, P the
polarity check, V the rebuilt `graph` derivative re-rendered against P.

```sh
E=$R/requal-evidence
for s in a b c p v; do
  node $P/requal/plans.mjs $s > $E/stage-$s.json
  node $P/requal/run.mjs $E/stage-$s.json $E/stage-$s
  node $P/requal/analyze.mjs $E/stage-$s
done
node $P/requal/stagec.mjs $E/stage-c          # → stagec-summary.json, table on stdout
node $P/requal/mounts.mjs $E/stage-c > $E/mount-emitter.json
node $P/requal/polarity.mjs $E/stage-p        # → polarity-summary.json
node $P/requal/sheets.mjs $E $R/acquisition $P/evidence/requal/sheets
```

`mount-emitter.json` and the variant/stop structure of the summaries must match the committed copies.
Pixel metrics should fall within the uncertainty in the report (§Uncertainty) on the recorded
host. On other hardware, regenerate the summaries and compare the verdict-bearing quantities:
- surface blown-white shares;
- receiver ΔL;
- fixture luminance.

`sheet.mjs` (a grid of captures with region metrics) and `compare.mjs` (free-form images with
captions) make one-off sheets; `sheets.mjs` drives them for every committed sheet.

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
