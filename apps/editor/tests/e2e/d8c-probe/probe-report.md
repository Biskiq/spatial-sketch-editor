# T2 D8c.1: fixture qualification (requalified)

Status: **requalified, with owner review recommendations recorded (2026-11-28). Awaiting final
review. No production ingestion.**

This report supersedes the first D8c.1 verdicts, which qualified Hanging only and rejected the
other three. That probe's methodology had defects, listed below. Every candidate was retested
against criteria fixed before any sweep ([`evidence/requal/criteria.md`](./evidence/requal/criteria.md)),
using ordinary Scene lights only. No renderer behaviour, material family or baked emission was
changed. Commands are in [`README.md`](./README.md).

## Outcome

| Candidate | Classification | Owner recommendation | Configuration |
| --- | --- | --- | --- |
| **Hanging Industrial Lamp** | Qualified as supplied, with ordinary emitter calibration | **Qualified** | `stripped`; point at the bulb, π cd (×1), 6 m, Shadow off |
| **Lantern Chandelier 01** | Qualified after bounded asset preprocessing | **Qualified conditionally**: the alpha recipe is fixed from the source graph (below) | `graph` derivative; point at the bulb, ×0.5 (π/2 cd), 6 m |
| Industrial Wall Sconce | Not qualified within the tested parameter envelope | **Deferred** pending World reflections and fixture shadow handling (plan §14 F1, F2) | best: `stripped`; spot 45°, penumbra 0.5, at the bulb, aimed down, ×0.5 |
| Modern Ceiling Lamp 01 | Blocked by a demonstrated engine limitation | **Deferred**: a non-glowing frosted globe does not meet the intended fidelity (plan §14 F4) | best: `trans100r9`; point at the bulb, ×1 |

![First probe vs requalification](evidence/requal/sheets/pr-vs-requal.jpg)

## Methodology corrections to the first probe

| First probe | Effect | Correction |
| --- | --- | --- |
| A fixed 9 s wait, then a JPEG screenshot | Readiness was assumed; compression blurred clipping | Readiness is earned: model drawn, textures decoded, `compileAsync`, WebGPU queue drained, 30 frames. Then lossless PNGs repeat until two agree |
| Unpainted Worlds | An unpainted Wall is 50% self-lit, the floor is an unlit `basic` surface and the lid is `#111018`. Walls glowed without the fixture and the ceiling could not show light | The product Paint path (plaster Walls and lid, oak floor) is the primary context; unpainted captures are kept as a control |
| A test-owned ceiling box | Not the product lid | The real Painted lid (`ceiling=lid`) |
| Whole-frame and centre clipping | Mixed fixture highlights with surface blowout | Per-region metrics from a flat-colour mask render: fixture, wall, ceiling, receiver, floor. Contribution is `L_on − L_off` against a matched Off |
| Sconce mounted on the wall centreline | The backplate was buried half a wall thickness deep | Mounted on the inner wall face. Ray-measured datum − surface is 0, contact depth ≤ 4e-5 m |
| Anchors: Hanging at `(0, −1.183, 0)` (glass centre), Sconce at the shade mouth | The Hanging glass anchor made a hot spot; the mouth anchor put the light outside the shade | Anchors at the measured bulb (table below), verified in world space with error 0 |
| Lantern "metalness 1" diagnosis | Wrong cause | The export routes the pane mask to transmission, tinted by a near-black diffuse. The `transwhite` diagnostic shows the engine transmits correctly |

## Mount and emitter coordinates

From [`evidence/requal/mount-emitter.json`](./evidence/requal/mount-emitter.json): the probe's
ray-measured mount audit and realized-light audit, identical on WebGPU and WebGL2.

| Fixture | Mount datum | Emitter body-local (m) | Kind | Aim | Emitter world error |
| --- | --- | --- | --- | --- | --- |
| Hanging Industrial | ceiling plane, node top, yaw 0 | `(0, −1.059, 0)` | point | — | 0 |
| Lantern Chandelier 01 | ceiling plane, node top, yaw 0 | `(0.001, −0.516, −0.001)` | point | — | 0 |
| Wall Sconce (deferred) | inner wall face, backplate on Z = 0 | `(0, 0.107, 0.1915)` | spot 45°, penumbra 0.5 | `(0, −1, 0)` | 0 |
| Modern Ceiling (deferred) | ceiling plane | `(0, 0.42, 0.002)` | point | — | 0 |

## Measured envelopes (Stage C)

548 of 548 captures were ready and stable. Repeat loads were bit-identical (40 pairs).

Backend parity covered 204 WebGPU/WebGL2 pairs:
- the largest region difference in mean luminance was 0.00072;
- the share of pixels differing by more than 2/255 had a median of 0.13% and a maximum of 0.85% (Lantern blended glass);
- no pair disagreed on whether a surface was blown white.

Full tables are in [`stagec-table.txt`](./evidence/requal/stagec-table.txt) and
[`stagec-summary.json`](./evidence/requal/stagec-summary.json).

How to read the envelope tables:
- **Clean stops** are the Brightness stops (×π cd) with no blown-white surface pixels (M2 = 0) in the close, room, range and under views.
- **ΔL** is the contribution in the range view: mean linear luminance On minus Off.
- **Fixture L** is from the close view, shown as On / Off.

### Hanging Industrial Lamp

| World | Clean stops | ΔL floor / receiver / wall at ×1 | Fixture L at ×1 |
| --- | --- | --- | --- |
| Salon | ×0.5–×2 (Stage B: ×0.125–×4) | 0.014 / 0.010 / 0.027 | 0.178 / 0.011 |
| Gallery | ×0.5–×2 | 0.004 / 0.015 / 0.021 | 0.297 / 0.096 |

- **Off truthfulness (M3):** the source GLB's Off fixture luminance is 0.027, against 0.011 stripped, so P2 stripping is required.
- **Range:** 3 m removes the wall contribution entirely (0); 6 m is the calibration.
- **Rejected alternatives:**
  - the glass-centre anchor (hot spot);
  - spots of 45°, 60° and 75° (11–22% of fixture pixels crushed).

![Hanging Stage C](evidence/requal/sheets/c-hanging.jpg)

### Lantern Chandelier 01

**Preprocessing.** This is a bounded, reversible correction applied offline to `probe-stripped.glb`:
- remove the glass material's `KHR_materials_transmission`;
- set its base colour to an RGBA texture: the authored glass diffuse RGB, with alpha from `glass_alpha` per the recipe below;
- set `alphaMode: BLEND`.

Other materials are untouched. The merge is `requal/merge-glass.mjs` (sharp). Its textures are pixel-identical to the Pillow merge used in Stages A–P, and 16 re-captures of the rebuilt `graph` GLB are bit-identical to Stage P on both backends; only the PNG byte encoding, and so the GLB hashes, changed. The hashes are in [`derivatives.json`](./evidence/requal/derivatives.json).

**Alpha polarity, verified against the source.** The original `lantern_chandelier_01_1k.blend`
(MD5 `3f3ed6b9…`, matching Poly Haven's files API) builds the glass as follows:

- The glass material is an **Add Shader** of a Principled BSDF and a full-strength **Transparent BSDF**, with blend mode `BLEND`.
- Principled **Transmission Weight** = **Invert (fac 0.5417)** of `lantern_chandelier_glass_01_alpha.png`.
  - The image is decoded as sRGB, so T = 0.5417 + (1 − 2·0.5417)·a_lin = 0.5417 − 0.0833·a_lin.
  - The mask therefore barely modulates the glass: T falls between 0.46 and 0.54.
  - A higher mask value means less transmission, so more coverage. That is the direction of the Stage C `alpha` variant; `alphainv` is reversed.
- The glTF export dropped the Invert and the added Transparent BSDF. It wrote the raw mask as `transmissionTexture`, which is the authoring fault found earlier.

The Stage C finalist `alpha` used the raw mask as coverage, so its alpha ran from 0 to 0.66. That
is the right direction but too strong and too variable. The final recipe, **`graph`**, uses the
source graph's coverage:

> α = 1 − [0.5417 + (1 − 2·0.5417)·lin(glass_alpha)], which gives bytes 117–125.

The added Transparent BSDF passes the background at full strength on top of that. Standard alpha
blending cannot express this, so `graph` is the closest admitted approximation: it is slightly more
opaque than the source.

The Poly Haven reference render shows clear, patterned panes with the interior and bulb visible
through them. That matches the near-uniform coverage of `graph`.

**Polarity stage.** The stage compared `alpha`, `graph` and `alphainv` with a point at the bulb:
- Worlds and backends: Salon and Gallery, on WebGPU and WebGL2.
- Views: close, room, range and under, each with a matched Off.
- Brightness: ×0.25, ×0.5 and ×1.

192 of 192 captures were ready and stable; the data is in [`polarity-summary.json`](./evidence/requal/polarity-summary.json).

| Variant | Salon fixture L ×0.5 (Off) | Gallery fixture L ×0.5 (Off) | Clean stops |
| --- | --- | --- | --- |
| `alpha` | 0.046 (0.006) | 0.085 (0.043) | Salon ×0.25–×1; Gallery ×0.25–×0.5 |
| **`graph`** | **0.043 (0.004)** | **0.072 (0.032)** | **Salon ×0.25–×1; Gallery ×0.25–×0.5** |
| `alphainv` | 0.035 (0.002) | 0.054 (0.020) | same |

- **Polarity does not change the envelope.** The receiver contributions match to three decimals in all three variants.
- **The one blown pixel area is not caused by the glass.** At Gallery ×1, 0.6% of the ceiling is white in the close view, in every variant.
- **`graph` and `alpha` look alike.** Both show the patterned panes, with the interior and bulb visible through them, as in the reference.
- **`alphainv` darkens the panes.**
- **`graph` is the final recipe**, at nominal ×0.5. Backend parity is unchanged.

![Lantern polarity](evidence/requal/sheets/p-polarity.jpg)

![Lantern reference vs graph](evidence/requal/sheets/p-reference.jpg)

![Lantern Stage C](evidence/requal/sheets/c-lantern.jpg)

![Lantern original vs corrected](evidence/requal/sheets/original-vs-corrected.jpg)

### Industrial Wall Sconce (deferred)

**Illumination passes** with a spot of 45° and penumbra 0.5 at the bulb, aimed down:

| World | Clean stops | Max surface white at ×1 / ×2 |
| --- | --- | --- |
| Salon | ×0.125–×1 | 0 / 2.9% (under view) |
| Gallery | ×0.125–×0.5 | 1.3% (under) / 3.9% (under) |

Spot variants: penumbra 0.8 is clean at ×1, penumbra 0.2 shows 1.5% white, and 50° shows 0.6% at ×1.

**Fidelity fails:**
- **Polished metal renders black.** The body has metalness median 0.93 and roughness 0.23. Its fixture luminance is 0.001–0.006 in every World, sky and Brightness.
- **The shade interior stays dark** in the under view.

**A point light clips.** Shadows cannot self-occlude:
- point at the bulb: 1.3% white at ×0.25, 7.7% at ×0.5;
- point at the mouth with Shadow on: 2.8% at ×0.25, 20.7% at ×1.

**Attribution:** Biskiq's configuration (plan §14 F1, F2). It is neither the asset nor a missing three capability.

![Sconce Stage C](evidence/requal/sheets/c-sconce.jpg)

### Modern Ceiling Lamp 01 (deferred)

Poly Haven describes it as a "frosted glass globe", but the glTF globe is opaque. The admitted
correction `trans100r9` sets:
- specular transmission 1;
- metalness 0 and roughness 0.9;
- no metallic-roughness texture.

It reads as frosted and illuminates cleanly from ×0.5 to ×1 (Salon to ×2).

**The globe never glows:**
- Salon ×1: globe 0.086 against the ceiling's 0.176.
- Gallery: the globe is only 0.078 brighter On than Off.

Specular transmission shows what is behind the globe, not light scattered inside it. Opal glass
needs diffuse transmission. three r187 has no `KHR_materials_diffuse_transmission` (verified in
source), and P2 excludes baked emission.

Rejected alternatives:
- `trans50` and `trans100` (authored roughness): clear rather than frosted;
- `mrflat` (opaque): a diagnostic, not a correction;
- a 40° spot: lights only the opening.

![Modern Stage C](evidence/requal/sheets/c-modern.jpg)

### Shadow near-plane diagnostic

These captures use diagnostic parameters only (`shadowNear`, `noCast`). No product setting was
changed.

| Capture | Wall / ceiling ΔL | Fixture L (Off) | Reading |
| --- | --- | --- | --- |
| Hanging, Shadow on, near 0.5 (default) | 0.035 / 0.053 | 0.178 (0.011) | The shade does not occlude its own light |
| Hanging, near 0.02 | 0.000 / 0.053 | 0.011 (0.011) | Fully occluded. **The ceiling still gains light**: the lid does not receive shadows (F3) |
| Sconce point ×0.5, default | 0.450 (7.7% white) | 0.150 (0.001) | Wall blown |
| Sconce point ×0.5, near 0.02 | 0.000 | 0.001 | The glass and bulb block everything |
| Sconce point ×0.5, near 0.02, `_glass,_bulb` not casting | 0.042 (0.7% white) | 0.001 | A shade-bounded pool |

![Near-plane diagnostic](evidence/requal/sheets/c-near.jpg)

## D8c.2 production verification

Stage Q re-rendered the exact shipped GLBs against the qualified configurations from Stage C
(Hanging, `stripped`) and Stage P (Lantern, `graph`): both reference Worlds, both backends, four
views, the admitted ±1 stop around each nominal, On and Off. 128 captures were ready and stable;
96 On captures paired with their qualified reference. The committed summary is
[`evidence/requal/production-verification.json`](./evidence/requal/production-verification.json),
and the visual comparison is
[`d8c2-production.jpg`](./evidence/requal/d8c2-production.jpg).

| Fixture | Surface white Δ | All-surface ΔL | Fixture L Δ | Mount datum / contact | Emitter error |
| --- | --- | --- | --- | --- | --- |
| Hanging Industrial | 0 | 0.0001 | 0.00213 | 0 m / 0 m | 0 m |
| Lantern Chandelier 01 | 0 | 0.0001 | 0.0015 | 0 m / 0 m | 0 m |

The production recipe changes no verdict-bearing quantity: surface white Δ 0, all-surface ΔL ≤ 0.0001,
fixture L Δ ≤ 0.00213, mount datum/contact and emitter error 0. The summary field `receiverDeltaL`
keeps its historical name; its value is the maximum absolute luminance delta across wall, ceiling,
receiver and floor. The gate is `requal/production-verdict.mjs`, which fails closed when a capture,
a comparison, either generated audit or any verdict-bearing measurement is absent or non-finite.
Seventeen focused tests cover the pass and failure paths in
`tests/e2e/d8c2-production-verdict.test.js`.

### Worst-case pixel difference (Lantern under view)

The largest per-pixel difference is the Lantern at ×1 in the Salon under view on both backends:
44.63% (WebGPU) and 44.62% (WebGL2) of pixels differ by more than 2/255. That is a count of pixels,
not a share of visible content. Decomposing the retained pair
(`Q-lantern-production-x1-salon-under` against `P-graph-x1-salon-under`) gives:

- **Where:** 89.7% of the differing pixels are ceiling, 10.2% are fixture and 0.1% are antialiased
  edges.
- **How much:** among differing pixels the median maximum-channel difference is 5/255; 82.9% are
  ≤ 8/255 and 96.4% are ≤ 16/255. The 1.0% above 64/255 are on the lantern's silhouette and bright
  edges.
- **Sign:** the ceiling's mean signed difference is +0.012/+0.011/+0.008 per RGB channel
  (reference − production), and its mean luma differs by 0.011/255 (137.478 against 137.489). This
  is a zero-mean, sub-1% shading field, not an exposure or light-position shift.
- **Alignment:** a ±4 px integer search does not explain it. The best shift is +1 px in x and still
  leaves 33.3% of pixels differing.
- **Attribution:** the fixture and edge pixels are the part attributable to the differing asset
  bytes. The ceiling field is on a surface whose geometry and material are identical in both
  captures, so it cannot be attributed to the asset; this evidence does not attribute it to
  Meshopt/WebP delivery, and its cause is not established here.

The retained comparison
[`lantern-under-production-vs-reference.jpg`](./evidence/requal/lantern-under-production-vs-reference.jpg)
shows production, reference and `|Δ| × 16`; the two frames appear visually indistinguishable in
that comparison at nominal viewing. The statistics are in
[`lantern-under-diff.json`](./evidence/requal/lantern-under-diff.json).

### Cold-release validation and cold browser loading

Two different checks are often both called "cold load":

- **Cold-release reference validation.** `visitor-cold-runtime.arch.case.ts` composes and validates
  the release graph, asset ids, registry entries, pins and texture references without fetching model
  bytes. It proves the visitor reader resolves each fixture id; it does not prove a GLB loads.
- **Cold browser model loading.** `requal/cold-load.mjs` opens the probe with `source=shipped`,
  resolves each catalogue id through `getShippedModelByAssetId`, fetches the checked-in
  `/models/fixtures/*.glb` URL and loads it through the product visitor entity renderer with no
  editor session. All four runs (two fixtures × WebGPU/WebGL2) reached ready, drew the model,
  reported the requested backend, emitted no console or page errors, reported the expected 2/3
  materials and returned HTTP 200 as `model/gltf-binary`. The
  browser-fetched bytes matched the pinned size and SHA-256: `6c189036…` (Hanging) and `6bdbd824…`
  (Lantern). Evidence: [`cold-browser-load.json`](./evidence/requal/cold-browser-load.json).

The D8c acceptance "visitor cold runtime loads each by id" is met by the pair, with the distinction
stated rather than the reference test standing in for a browser load.

## System findings

These are recorded in the T2-owned [renderer follow-ups register](https://github.com/Biskiq/spatial-sketch-editor/blob/e41b80c30/docs/plans/t2-look-atmosphere/renderer-follow-ups.md), which
separates what was demonstrated from what is inferred and survives the D8 plan's retirement.

- **Sky presets change only the baseline.** Contributions are identical under the default, studio and moonlit skies.
- **The studio sky leaves the interior unlit** (Off fixture L 0.000).
- **The unpainted lid shows no light at all.** The painted lid shows light but does not receive shadows.

## Uncertainty

- Judgments of material fidelity are visual, made against Poly Haven's reference renders. M4 (fixture luminance and crushed share) is the objective proxy, not a perceptual study.
- The Sconce and Modern remedies in §14 are inferred and untested, because testing them needs renderer changes.
- The Lantern `graph` recipe approximates an energy non-conserving Blender graph (transparent plus transmission) with alpha blending. Its residual difference is that the panes are slightly more opaque than in Blender.
- Stage A screened in unpainted Salon on WebGPU only; its rejections were rechecked in Stages B and C only for the survivors.
- Capture totals:
  - Stage A: 345
  - Stage B: 174
  - Stage C: 548
  - Lantern polarity stage: 192
  - Total: 1,259

## Retained evidence

**In git**, under `evidence/`:
- acquisition and geometry reports;
- the licence snapshot;
- `requal/`:
  - criteria;
  - Stage C summary and table;
  - polarity summary;
  - derivative hashes;
  - mount and emitter audit;
  - the D8c.2 production verification, its cold browser load and the worst-pair decomposition;
  - toolchain (`environment.json`);
  - representative contact sheets (JPEG, rebuilt by `requal/sheets.mjs`).
- the Lantern source material graph (`lantern-source-graph.json`).

**Outside git**, in the retention store:
- all lossless captures and masks;
- the per-stage `results.jsonl` and `analysis.json`;
- the source downloads and the `.blend`;
- the derivative GLBs.

## Acquisition and licence

The acquisition record is unchanged from the first probe. It is now scripted (`acquisition/`), and a from-scratch rerun into an empty store reproduced every retained file's sha256, the geometry report, the stripped GLBs and all eight derivatives ([README](./README.md#reproduce-from-scratch)):
- **Downloads:** all four 1K glTF sets were downloaded from Poly Haven on 2026-11-27. Every MD5 and byte size matches the files API ([`acquisition-report.json`](./evidence/acquisition-report.json)).
- **Licence:** CC0 1.0, snapshot [`polyhaven-license.html`](./evidence/polyhaven-license.html), SHA-256 `d6eb4c64…8db7`.
- **Hanging `.bin` anomaly:** every resolution points at the 4K path. The delivered bin matches its advertised MD5 `7148574f…`.
- **Budget trials:** `gltf-transform optimize --compress meshopt --texture-compress webp --texture-size 512` leaves every candidate within 1 MiB:
  - Hanging 215,184 B;
  - Lantern 322,776 B;
  - Modern 81,904 B;
  - Sconce 121,876 B.

  The first probe's unrecorded flags gave 217,028 / 323,568 / 83,616 / 126,992 B. Trials are a size check, not a derivative.

The geometry report's anchors are the first probe's. The emitter coordinates above supersede them.

## D8c.2 handoff (after final review only)

1. **Hanging Industrial:** ingest as supplied (P2 stripped), with the emitter above.
2. **Lantern Chandelier 01:** apply the `graph` glass recipe with `requal/merge-glass.mjs` (sharp, a declared dev dependency), then continue the normal recipe. Use the emitter above at ×0.5.
3. **Sconce and Modern:** ingest neither. Each waits on its §14 follow-up.
4. **D8d:** there is no qualified wall fixture, so the wall acceptance follows E17.
