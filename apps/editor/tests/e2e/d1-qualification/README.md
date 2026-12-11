# D1 retained multibounce diffuse qualification

D1 ([transport.md](../../../../../docs/plans/t2-light-and-form/transport.md#d1--a-retained-diffuse-solve-on-actual-receivers))
solves `(I − diag(ρ)F) B = diag(ρ) H0` on finite-area patches over V1's accepted
geometry and gathers `H = H0 + F B` at actual receivers. It publishes direct, sky,
bounce one and remaining as separate sums. On Stage and detached Preview it fills
LF's display bank in the slot LF6 used. This folder holds its Laboratory
qualification.

## Lanes

| File | Lane | What it decides |
| --- | --- | --- |
| `solver.test.ts` | fast | Form factor of coaxial unit squares; white-furnace identity in a sealed room; a lossless sealed room with a source is withheld (`unsupported-lossless`) with albedo untouched; open sky reads πL and a black receiver still reads incident light; ×1000 sources scale every component and display texel by 1000 (no exposure input exists) |
| `contact.test.ts` | fast | Exposed floor area under a resting closed solid: axis-aligned, angled, overhanging, 1 cm leaf, mirrored (negative scale), non-convex (adaptive) and an open shell (no cut, no leak) |
| `reflectance.test.ts` | fast | The production reflectance adapter: DFG table against three r187, labels, the declared direct-light loss, and the alpha-channel label |
| `display.test.ts` | fast | LF display bank: open-sky πL; matched-direction exactness against an analytic visibility over LF's own directions; reflected parts against an independent 16,384-ray gather; retention under repaint and a moved blocker |
| `host.test.ts` | fast | Worker host transfers result arrays only, never retained buffers, across successive jobs |
| `chain.heavy.test.ts` | heavy | Four-room staggered-door chain against the independent bidirectional path tracer (`path-tracer.ts`), four seeds, depth 0 / 1 / ≥ 2 split, h = 0.5 / 0.25, 64 – 1024 rays, balance and clamp |
| `depth-one.heavy.test.ts` | heavy | D1's depth-one components against LF6's independent one-bounce reference on the LF6 room |
| `incremental.heavy.test.ts` | heavy | Retained update against a cold engine with identical seeds after ten accepted edits |
| `witnesses.heavy.test.ts` | heavy | Coloured source linearity and remote reference; repaint sign; mixed-area furnace with both projections; Gauss–Seidel against CG |
| `browser.ts` + `run.mjs` | browser | Production optical worker equals the main-thread engine bit for bit: cold, superseded, warm, repaint, cancelled-then-resumed, display coarse/fine, cold reopen; frame gaps while solving |
| `stage.mjs` | browser | The production Stage binding on the LF6 page, both backends (below) |

```sh
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d1-qualification
npx vitest run --config vitest.heavy.config.ts tests/e2e/d1-qualification   # D1_REFERENCE_PATHS=2000000 for the recorded chain
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
node tests/e2e/d1-qualification/stage.mjs /tmp/d1-stage
```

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
now converges in 51 sweeps, and higher sampling converges toward the reference.

Reference: 2,000,000 paths × 4 seeds per receiver (755 s). The remote band is 10%.
A reading is conclusive only when the reference's 95% half-width is below 1/3 of
the band. Every Room 3/4 reading is conclusive (±0.5 – 2.8%).

| Variant | NRMS of exposed | Worst Room 4 (half-width) |
| --- | --- | --- |
| h 0.5, balance, 64 → 512 rays | 0.23% | ceiling −3.5% (±2.8%) |
| h 0.25, balance, 64 → 512 | 0.04% | ceiling −5.1% (±2.8%) |
| h 0.5, balance, 1024 | 0.24% | floor +1.3% (±1.5%) |
| h 0.25, balance, 256 | 0.05% | south −2.3% (±1.9%) |
| h 0.25, balance, 1024 | 0.06% | south −2.5% (±1.9%) |
| h 0.5, **clamp** (rejected) | 1.42% | ceiling −27.1% |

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
| Lambert | ρ = colour, qualified (the solve's own model) |
| Phong | ρ = colour, `unqualified-lobe` |
| Basic and other unlit materials | ρ = 0, `unlit` |
| Uncertain participant (LF coverage) | ρ = 0, `uncertain-participant` |
| Alpha-map cut-out | `alpha-channel-divergence`, provisional |

The alpha label records a known discrepancy. V1, and therefore D1, reads an alpha
map's red channel as three r187's node opacity path does. LF5's surface coverage
keeps its legacy green channel. The two agree only when red and green match.

Punctual sources follow three's radiometry: directional irradiance, point and
spot intensity with three's distance falloff `1/max(d^decay, 0.01)·window(range)`
and spot smoothstep. Rect-area lights are G1 and labelled
`unsupported-area-source`. G2 sheets enter only as admitted transmission on sky
and shadow segments (`types.ts` transmission), never as patches.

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
backend. First fine product 26.6 s WebGPU / 16.2 s WebGL2 cold, including the World
capture. Fresh Preview: coarse at 4.6 / 7.3 s, fine at 13.5 / 16.8 s. Frames during
the solve: p95 16.8 ms, max 16.8 ms, because the solve runs off the main thread.
Plinth bleed: neutral 1.27, vivid 33.4 against a depth-one 28.8. Display bank 0.72 MB;
retained 53 MB. Reopen and cold Load reproduce the product because the specimen
carries a stable optical identity, as authored World objects do. Without it, patch
keys fall back to mesh UUIDs and reseed.

## Limitations

- Stage magnitudes are compared with depth-one references only. Multibounce
  magnitudes are qualified in the node lanes on the same specimen geometry.
- WebGPU acquisition and SH: D1 runs entirely in the CPU worker on both backends.
  Low-order SH is not used; LF's full angular gather is the representation.
- Thin panes: no G2 producer admits a sheet yet, so a pane is an occluder.
  Deferred to G2.
- Area lights: G1, labelled.
- Bright lines along the specimen's floor–wall junctions appear with LF5's direct
  field alone (display bank withdrawn), so they are not D1's.
