# D1 retained multibounce diffuse qualification

D1 ([transport.md](../../../../../docs/plans/t2-light-and-form/transport.md#d1--a-retained-diffuse-solve-on-actual-receivers))
solves `(I − diag(ρ)F) B = diag(ρ) H0` on finite-area patches over V1's accepted
geometry and gathers `H = H0 + F B` at actual receivers. It publishes direct, sky,
bounce one and remaining as separate sums. On Stage and detached Preview it fills
LF's display bank in the slot LF6 used. This folder holds its Laboratory
qualification.

**E1 sky.** Since [E1](../../../../../docs/qa/e1-spectral-atmosphere/README.md), H0's sky is the
Earth-intersected spectral World field in every direction, and the specimens use the Natural
atmosphere instead of haze 0.15. The committed `evidence/*.json` were regenerated on that sky. The
exposed west-open card's reference rose from 6 550 to 9 240, and every error stayed within tolerance.
Absolute values quoted in the sections below record the pre-E1 run; the tolerances and verdicts are
unchanged.

## Lanes

| File | Lane | What it decides |
| --- | --- | --- |
| `solver.test.ts` | fast | Form factor of coaxial unit squares; white-furnace identity in a sealed room; a lossless sealed room with a source is withheld (`unsupported-lossless`) with albedo untouched; open sky reads πL and a black receiver still reads incident light; ×1000 sources scale every component and display texel by 1000 (no exposure input exists); publication safety (NaN and ∞ sources, ρ > 1, a one-sweep budget), same-engine recovery after an invalid result (equal to a cold solve), and the Stage level decision table |
| `contact.test.ts` | fast | Exposed floor area under a resting closed solid: axis-aligned, angled, overhanging, 1 cm leaf, mirrored (negative scale), non-convex (adaptive) and an open shell (no cut, no leak); a touching solid moved with the component's corner key unchanged equals a full rebuild |
| `uncertainty.test.ts` | fast | Uncertainty labels from the complete retained product: kept through a source-only edit, recovered when the cause leaves, equal to a cold engine at each step |
| `domain.test.ts` | fast | Retention domain: an incremental move 3 km out equals a full rebuild; beyond `RETENTION_EXTENT` the update rebuilds globally; a Float32-rounded origin 4.5 km out is caught only with the precision padding |
| `memory.test.ts` | fast | Byte ledger: coarse and fine display state both retained, shared geometry counted once, the previous epoch counted during an update, transfer equal to the moved buffers |
| `reflectance.test.ts` | fast | The production reflectance adapter: DFG table against three r187, labels, the declared direct-light loss, and the alpha-channel label |
| `display.test.ts` | fast | LF display bank: open-sky πL; matched-direction exactness against an analytic visibility over LF's own directions; reflected parts against an independent 16,384-ray gather; retention under repaint and a moved blocker |
| `host.test.ts` | fast | Worker host transfers result arrays only, never retained buffers, across successive jobs |
| [`d1-chain.heavy.test.ts`](../../lib/render/diffuse/d1-chain.heavy.test.ts) | heavy | Four-room staggered-door chain against the independent bidirectional path tracer (`path-tracer.ts`), four seeds, depth 0 / 1 / ≥ 2 split, h = 0.5 / 0.25, 64 – 1024 rays, balance and clamp |
| [`d1-depth-one.heavy.test.ts`](../../lib/render/diffuse/d1-depth-one.heavy.test.ts) | heavy | D1's depth-one components against LF6's independent one-bounce reference on the LF6 room |
| [`d1-incremental.heavy.test.ts`](../../lib/render/diffuse/d1-incremental.heavy.test.ts) | heavy | Retained update against a cold engine with identical seeds after ten accepted edits |
| [`d1-witnesses.heavy.test.ts`](../../lib/render/diffuse/d1-witnesses.heavy.test.ts) | heavy | Coloured source linearity and remote reference; repaint sign; mixed-area furnace with both projections; Gauss–Seidel against CG |
| `browser.ts` + `run.mjs` | browser | Production optical worker equals the main-thread engine bit for bit: cold, superseded, warm, repaint, cancelled-then-resumed, display coarse/fine, cold reopen; frame gaps while solving |
| `stage.mjs` | browser | The production Stage binding on the LF6 page, both backends (below) |
| `visible.mjs` | browser | Multibounce magnitude on what a person sees: canvas and graded snapshot against linear readings and depth-one, and a detached Preview's bank against the Stage's (below) |

```sh
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d1-qualification
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse   # D1_REFERENCE_PATHS=2000000 records the chain
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
node tests/e2e/d1-qualification/stage.mjs /tmp/d1-stage
D1_PORT=5355 node tests/e2e/d1-qualification/visible.mjs /tmp/d1-visible
```

The heavy files live under `tests/lib/render/diffuse/` and are owned by the
`editor.render` obligation, whose heavy producer is CI's `npm run test:heavy`.
They use this folder's fixtures. At the default `D1_REFERENCE_PATHS` the chain
qualifies without rewriting the recorded reference. The 2,000,000-path chain reference and the browser lanes are
run by hand and their output is kept in `evidence/`.

`run.mjs` serves `index.html` from a Vite server on `D1_PORT` (default 5359).

## Physical receivers and contact cuts

A patch is a set of clipped triangles of one chart cell on one side of one
evaluated surface. A face that runs under or through another closed front-sided
solid is continuous geometry, but its buried part is not a receiver.
`contact.ts` clips such a patch against the solid. A convex solid is clipped
exactly by its half-spaces. Any other closed solid is classified by the
generalized winding number on the cell lifted off the receiving side, refined
adaptively to 2 mm. Cells still mixed at that level are dropped, never bridged,
and their area is reported (`approximate-contact`). Exposed pieces split into
edge-connected components, and each becomes its own patch. Area, sampling and
hits therefore share one measure. Hits on cut-away area (`REMOVED`) or inside a
closed solid (`BURIED`) are counted as loss and labelled `unresolved-contact`.
A surface that is not a closed solid buries nothing, and rays that meet its
non-receiving side are absorbed. No contact configuration passes light through.

A component has two identities. Its **key** (parent patch and lowest corner) is
stable across edits and only maps the previous solution as a warm start. Its
**domain** is a digest of its clipped triangles, the area it actually samples.
A record is reused only when its origin and its target are the same patch in
both senses (`retention.ts` `samePatch`). When a touching solid moves and the
corner survives, the domain still changes, so the component's exchange and
shadow records, its receiver mappings and its operator area are rebuilt. The
mutation that compares keys alone fails `contact.test.ts` (raw mass 0.950 against
1.121).

Measured exposed floor areas under a 4 × 4 m floor: box footprint 1 m² exact to
4 × 10⁻⁶ m² (the coordinate tolerance along its perimeter); angled, overhanging,
1 cm leaf and mirrored footprints exact to the same tolerance; L prism 3 m²
resolved to 0.002 m², with 0.0098 m² reported unresolved in 264 ms for 15 patches.

## Four-room chain (the convergence anomaly)

**Cause.** Under contact cuts, a patch partly inside a wall had an MC-estimated
exposed area while its rows counted buried hits. The rows were inconsistent, so
the balance projection diverged into NaN (the recorded `null` projection mass).
The failed seeds were averaged in, and remote light fell as sampling rose. Exact
clipping removed the buried area (0 buried, 0 removed, 0 non-finite). Balance
now converges in 11 sweeps, and higher sampling converges toward the reference.

Reference: 2,000,000 paths × 4 seeds per receiver (742 s, recorded on this head). The
fixtures carry a stable optical identity (`world.ts`), so every run draws the same
rays and reproduces these numbers exactly. Before this, meshes were keyed by their random
UUID and each run drew a different sample. The remote band is 10%.
A reading is conclusive only when the reference's 95% half-width is below 1/3 of
the band. Every Room 3/4 reading is conclusive (±0.5 – 2.8%).

| Variant | NRMS of exposed | Worst Room 4 (half-width) |
| --- | --- | --- |
| h 0.5, balance, 64 → 512 rays | 0.21% | ceiling −4.4% (±2.8%) |
| h 0.25, balance, 64 → 512 | 0.04% | ceiling −3.4% (±2.8%) |
| h 0.5, balance, 1024 | 0.22% | floor +1.6% (±1.5%) |
| h 0.25, balance, 256 | 0.06% | south −1.9% (±1.9%) |
| h 0.25, balance, 1024 | 0.06% | south −2.4% (±1.9%) |
| h 0.5, **clamp** (rejected) | 1.40% | ceiling −26.7% |

The gate applies to every balance variant and every seed, not to one favourable
configuration. Clamp is kept as the recorded negative result: it removes reciprocal
mass and loses remote light.

## Display bank and the LF6 differential

D1 integrates its own radiance over LF's 1,536 cube directions with LF's solid
angles: a patch hit gives `B/π` (bounce one and remaining kept apart), an escape
gives LF4 sky × admitted transmission, and an uncertain ray gives zero and is
counted. Sites take LF's padded octahedral irradiance tiles, and charts take LF's
surface normals on their receiving hemisphere, packed exactly as LF6. The coarse
level uses 2 × 2 direction blocks (a quarter of the rays) and is published first.
The fine level replaces it.

With matched directions the sky term equals an analytic visibility integral over
the same directions to Float32. Against a 16,384-ray Monte Carlo gather the
reflected parts agree within 2% of the total (1.2% measured). LF's own
1,536-direction quadrature differs from a fine grid by up to 6% at a site near an
edge (0.5035 / 1.5788 / 2.0624 against 0.5354 / 1.6703 / 2.1542). That is a
property of LF's directions, which D1 deliberately shares.

## Reflectance and materials

`reflectance.ts` reads ρ from the same lobe contract LF6 shades with
(`bounce-material.ts`): `diffuseContribution` = colour × (1 − metalness), times the
flux-mean interface transmission from three r187's DFG table at four flux nodes,
times the clearcoat factor. Albedo is never altered. Declared loss: direct light
uses the flux mean instead of LF6's per-light 1 − F̄(μ_l), which stays under 5%
for dielectrics (test-enforced).

| Material | D1 |
| --- | --- |
| Standard / Physical, untextured, dielectric | qualified |
| Textured colour, vertex colour, emissive, transmissive, metallic | ρ from the factors, labelled, provisional |
| Sheen, iridescence, diffuse roughness, retroreflection | ρ = 0, `unqualified-lobe` |
| C1 procedural wood (`solidWoodProfile`) | ρ = 0, `procedural-reflectance` |
| Lambert | ρ = colour, qualified (the solve's own model) |
| Phong | ρ = colour, `unqualified-lobe` |
| Basic and other unlit materials | ρ = 0, `unlit` |
| Uncertain participant (LF coverage) | ρ = 0, `uncertain-participant` |
| Alpha-map cut-out | `alpha-channel-divergence`, provisional |

Admission uses LF's own diffuse-capture rule (`bounce-material.ts`
`diffuseQualified`) through `binding.ts` `admittedReflectance`. A procedural wood
material therefore never becomes a qualified uniform reflectance. It reflects
nothing and labels the product provisional, until procedural hit/site transport
exists. The C1 render test checks this on the production wood realization.

The alpha label records a known discrepancy. V1, and therefore D1, reads an alpha
map's red channel as three r187's node opacity path does. LF5's surface coverage
keeps its legacy green channel. The two agree only when red and green match.

Punctual sources follow three's radiometry: directional irradiance, point and
spot intensity with three's distance falloff `1/max(d^decay, 0.01)·window(range)`
and spot smoothstep. G1 Area lights enter as sampled rectangles (`rect` sources,
one finite shadow segment per area sample, see
[G1 qualification](../g1-qualification/README.md)), and a profiled Point scales its
intensity by its Type C profile. G2 sheets enter only as admitted transmission on sky
and shadow segments (`types.ts` transmission), never as patches.

## Publication safety

The solve reports `converged`, `unconverged` (finite certificate above the
target), `unbounded` (no finite certificate), `invalid` (a non-finite operator
coefficient, area, source, solution, receiver value or packed display half) or
`unsupported-lossless`. `quality` is `qualified` only when converged with no
label. It is `provisional` for a bounded result, `invalid` for an unbounded or
non-finite one (`non-finite` label), and `unsupported` for a withheld one. Balance
projection is unchanged, and authored reflectance is never altered: ρ = 1.2 stays
1.2 and is refused as unbounded.

An invalid or unbounded result also keeps nothing: the engine drops its retained
solution, operator and records (`work.retention = 'discarded-invalid'`), and the
next update starts cold. A valid update after an invalid one, in the same engine,
equals a fresh cold solve bit for bit (`solver.test.ts`). Without this, a NaN
warm start left the next valid solve invalid.

The Stage decides per level (`bounce-d1.ts` `levelDecision`):

- A withheld level installs null.
- A published coarse level shows, even if bounded but unconverged.
- A published fine level shows only when converged.
- An unconverged or invalid fine level never replaces a certified coarse product.
  Without one, the existing fallback applies: LF5's direct sky alone, no
  provisional bank.
- An invalid coarse level is skipped.

## Retained diagnostics

Labels come from the complete current product, not from this update's casts.
`passes.ts` `retainedDiagnostics` counts uncertain and buried/removed targets over
every retained and new exchange, receiver and shadow record. Shadow samples now
carry an uncertainty flag, so an uncertain answer is no longer indistinguishable
from occlusion. Display rays count the same over every point. An uncertain answer
depends on the whole scene's admission, not on a segment, so it is never reused.
It is asked again on every update, and the label clears exactly when V1 answers.
Before this, a geometric edit could not reach an uncertain record, which has no
segment, and the uncertainty never recovered. The diffuse client re-reads
`incompleteGeometry()` at its final reply boundary, as queries do. A World that
became incomplete during the solve returns `superseded:incomplete-world:…`.
`browser.ts` checks this on the production worker.

## Retention domain and coordinate precision

Records are stored in Float32 and escapes are clipped at `ENVELOPE` = 10⁴ m
(`sources.ts`). A stored origin is off by up to |origin|·2⁻²⁴, and a stored
direction-times-length by length·2⁻²³. `retention.ts` `retentionDomain` bounds
both. Every patch and changed box must lie within `RETENTION_EXTENT` =
`ENVELOPE`/2 = 5 km of the origin. Change boxes are padded by
2⁻²²·(magnitude + 2·extent), which is 2.4 mm at the 5 km bound and 2.4 µm in a
room, on top of the fixed 0.1 mm. Outside that domain the update makes no reuse
claim. It rebuilds globally (`work.retention = 'outside-domain'`) and still
equals a full rebuild. `domain.test.ts` shows a Float32-rounded origin 4.5 km out
that the fixed padding alone misses.

Identity keys are rounded too: patch corner keys at 10⁻⁵ m and display point keys
at 10⁻⁶ m. They choose only which warm start or record to look at. The physical
domain digest, and not the key, decides reuse.

## Memory

`memory.ts` gives a byte ledger with every update (`work.memory`, on Stage as
`bounce.d1.memory`):

- operator and solution (Float64 rows and n-vectors);
- exchange, shadow and receiver records;
- both display levels (coarse and fine retained together, so either can be
  reused);
- patch geometry, counted once across the current set and both display sets
  (estimated object overhead included);
- solver scratch;
- the previous epoch's retained bytes, which coexist until the swap;
- the transfer to the main thread (only the result arrays move).

`peak` = previous + retained + scratch + transfer.

## Visible multibounce magnitude

`visible.mjs` checks what a person sees, on both backends.

**LF6 specimen, vivid Finish, two interior poses.** For each exposed,
unoccluded, front-facing patch:

- The graded Stage snapshot equals the canvas within 6 levels, with and without
  the bank.
- The withdrawn canvas equals exposure·D/π, where D is the direct reading.
- The canvas equals exposure·L/π within max(4 levels, 6%), where L is D1's
  linear reading.
- The canvas is never below depth-one.

Measured: 4 readings over 4 patches, 4 of them ≥ 8 levels above depth-one. Examples: floor recess [92, 29, 35] against predicted [94, 32, 37] and
depth-one [60, 24, 31]; ceiling 87 against 54.

**Open three-wall court on a Layout shell under the Toronto noon sky.** The Stage
and a detached Preview both publish a fine level of equal quality, and the mean
decoded irradiance of their banks agrees within 2%. On both backends the two
means were identical (11195.67). This compares one scalar per bank, not every
texel. The original grid had 12 of 18 lifted
points. With the receiver repair all 18 lift on both backends.

## Resolved LF5 receiver regression

The original [visible run](evidence/visible.json) on the compiled court recorded
black at (0.92, 0.45) with D1 installed and withdrawn. [Receiver evidence](evidence/receiver.json)
compares that reproduction, an admission-only control and the repair. The ray
hits the inner wall at (7.9, 1.890, 0.474) m with face and shading normals
(−1, 0, 0) and the same front-sided plaster as the other walls. LF5 paired
triangles into narrow rectangles, then rejected each whole wall at 49, 64 and
49 side charts against a limit of 48. The static side had no local chart and
correctly refused sparse interpolation. Direct sunlight masked this loss on
the opposite wall.

For the control only, setting `MAX_MESH_CHARTS` to 64 on the original revision
admitted all strips at their original density. No geometry or lighting changed.
[LF5](../lf5-qualification/README.md) now joins contiguous strips on oversized
sides within the original limits. On WebGPU and WebGL2 the 5×5 Stage sRGB
means match the control at [41, 38, 34] withdrawn and [97, 80, 61] installed.
Under the E1 directional atmosphere the skylight is bluer, so the control was
measured again the same way: [43, 43, 43] withdrawn and [97, 84, 69] installed.
The repaired strips read [43, 42, 42] and [97, 84, 68].
The single graded snapshot pixel is within one level. The detached Preview
uses a guided Camera Cut to the same View and matches the installed Stage.
`visible.mjs` enforces four code levels per channel against the control and
between outputs. The lattice mean and provisional quality are unchanged.

## Stage and detached Preview

`world-reflection-context` passes the World's optical client to the LF5 producer,
which then runs `bounce-d1.ts` in LF6's slot. The stage keeps LF6's contract:

- It uses the same radiance key plus D1's reflectance values. The coarse level
  publishes first, and the fine level replaces it.
- A radiance edit retires the installed product before its next frame. A
  superseded or refused solve is never installed.
- A withheld result (`unsupported-lossless`) installs null, and LF5's direct sky
  shows. A refusal while a coarse product shows keeps it until replacement.
- LF3 waits for the settled product.
- D1 runs on the CPU optical worker, so WebGL2 publishes the same product as
  WebGPU.
- Direct light stays with the raster lights. Artwork, display and output transfer
  are unchanged.

`stage.mjs` drives the production page on both backends. Its readings must not fall
below the matched depth-one reference by more than 10% of exposed (multibounce
only adds light). Sealed interiors must stay at or below 1% at median and p95, and
the vivid Finish must redden the plinth. It also checks orbit/idle with no work,
Undo/Redo equality, supersession, late import and alpha decode, remote blocker,
Preview pause/resume, cold Save/Load, a fresh Preview and cross-backend parity
within 2%.

Measured (`evidence/stage-*.json`, Apple M-series, Chrome): no failures on either
backend. First fine product 26.4 s WebGPU / 15.7 s WebGL2 cold, including the World
capture. Fresh Preview: coarse at 4.5 / 7.1 s, fine at 13.1 / 15.8 s. Frames during
the solve: p95 16.8 ms, max 16.8 ms, because the solve runs off the main thread.
Plinth bleed: neutral 1.27, vivid 33.4 against a depth-one 28.8. Display bank 0.72 MB
on the GPU.

The worker ledger at the fine level is the same on both backends:

| Part | MB |
| --- | --- |
| Coarse display rays | 12.7 |
| Fine display rays | 49.4 |
| Exchange | 2.8 |
| Shadows | 1.2 |
| Patch geometry (shared) | 0.54 |
| Operator and solution | 0.43 |
| **Retained** | **67.0** |
| Previous epoch (the coarse update) | 17.7 |
| Scratch | 0.39 |
| Transfer | 0.43 |
| **Peak** | **85.5** |

Display rays dominate. Reducing them is an optimization and is out of scope for this correction. Reopen and cold Load reproduce the product because the specimen
carries a stable optical identity, as authored World objects do. Without it, patch
keys fall back to mesh UUIDs and reseed.

## Limitations

- WebGPU projection and iteration (the source update, sparse patch gather and
  chart gather in [transport.md](../../../../../docs/plans/t2-light-and-form/transport.md)
  "WebGPU implementation order") is **not implemented**. Its deferral is
  owner-approved, and it stays an explicit future transport optimization
  obligation; it is neither completed nor experimentally rejected. The CPU worker
  is the qualified path on both backends.
- WebGPU acquisition and SH: D1 runs entirely in the CPU worker on both backends.
  Low-order SH is not used; LF's full angular gather is the representation.
- Thin panes: no G2 producer admits a sheet yet, so a pane is an occluder.
  Deferred to G2.
- Area lights: G1, labelled.
- Bright lines along the specimen's floor–wall junctions appear with LF5's direct
  field alone (display bank withdrawn), so they are not D1's.
