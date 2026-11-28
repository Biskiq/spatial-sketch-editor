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

**5. Verify the D8c.2 production GLBs (Stage Q).** The production files are the catalogue bytes,
not probe derivatives. Copy them into the served store and render the qualified configurations
from Stage C (`hanging`) and Stage P (`graph`) against them:

```sh
Q=$R/requal-evidence/stage-q
cp apps/editor/static/models/fixtures/fixture-hanging-industrial.glb \
  $R/requal-serve/hanging_industrial_lamp/probe-production.glb
cp apps/editor/static/models/fixtures/fixture-lantern-chandelier-01.glb \
  $R/requal-serve/lantern_chandelier_01/probe-production.glb
node $P/requal/plans.mjs q > $Q/plan.json
node $P/requal/run.mjs $Q/plan.json $Q
node $P/requal/analyze.mjs $Q
node $P/requal/production.mjs $Q $E/stage-c $E/stage-p
```

`production.mjs` calls `requal/production-verdict.mjs`, writes `production-verification.json` and
exits non-zero unless the fixed Stage Q matrix is complete: every expected capture, every
production/reference comparison, both generated audits and all verdict-bearing measurements must be
present and finite. The criteria are no surface-white change, all-surface ΔL within 0.01, fixture L
within 0.01, and mount datum/contact and emitter error at zero. The summary field `receiverDeltaL`
keeps its historical name and is the maximum across wall, ceiling, receiver and floor. The committed
summary, including all 96 pair records, is
[`evidence/requal/production-verification.json`](./evidence/requal/production-verification.json),
with the comparison sheet [`d8c2-production.jpg`](./evidence/requal/d8c2-production.jpg).

The pixel-difference fraction is reported for inspection, not used as a pass line. Retain and
decompose the worst pair (the Lantern under view):

```sh
node $P/requal/under-view-diff.mjs $Q $E/stage-p \
  $P/evidence/requal/lantern-under-production-vs-reference.jpg \
  $P/evidence/requal/lantern-under-diff.json
```

Its region, amplitude, sign and alignment statistics are in
[`lantern-under-diff.json`](./evidence/requal/lantern-under-diff.json); the report explains why the
44.6% count is not a 44.6% visible change and does not attribute the ceiling field to compression.

**6. Cold browser load.** This is separate from Stage Q, which renders a retained copy of the same
bytes. With the probe server still running:

```sh
D8C_PROBE_BASE=http://127.0.0.1:5321 node $P/requal/cold-load.mjs
```

It opens the probe with `source=shipped`, resolves each catalogue id through
`getShippedModelByAssetId`, fetches the checked-in `/models/fixtures/*.glb` URL and loads it through
the product visitor entity renderer with no editor session. Four runs (two fixtures × WebGPU and
WebGL2) must reach ready, draw the model, report the backend that was requested, emit no console or
page errors, report the expected material count, and return the pinned byte size and SHA-256. It
writes
[`evidence/requal/cold-browser-load.json`](./evidence/requal/cold-browser-load.json). The
`visitor-cold-runtime.arch.case.ts` check validates release references only; it does not load bytes.

`mount-emitter.json` and the variant/stop structure of the summaries must match the committed copies.
Pixel metrics should fall within the uncertainty in the report (§Uncertainty) on the recorded
host. On other hardware, regenerate the summaries and compare the verdict-bearing quantities:
- surface blown-white shares;
- all-surface ΔL;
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
| `candidate` | `hanging-industrial`, `lantern`, `modern-ceiling`, `wall-sconce`; D8c.2 production: `hanging-production`, `lantern-production` |
| `world` | `salon`, `gallery` |
| `variant` | `source`, `stripped`, a derivative from `variants.json`, or `production` (the shipped GLB) |
| `source` | `retained` (default): `probe-models/<slug>/probe-<variant>.glb` from `D8C_RETENTION`; `shipped`: a production candidate's checked-in `/models/fixtures/*.glb` via the static registry |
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
