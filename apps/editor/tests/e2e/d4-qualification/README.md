# D4 · Shared Assembly Response with Global Closure

D4 reuses internal diffuse transport across rigid occurrences of a native
definition/repeat assembly while keeping distinct incident illumination,
per-occurrence exitance, exterior coupling and global closure. It is an
**explicit-only** capability today: production keeps `assemblies: 'off'` and
`PRODUCTION_DIFFUSE_OPTIONS` is unchanged. The measured wall-time crossover is
negative at 1, 4, 16 and 48 bays (see below), so automatic promotion is not
claimed or enabled. Exact and boundary arms remain available and qualified;
the negative crossover is the Lab result.

## Files

- `fixtures.ts` — native repeat-tagged bays, sealed rooms, coloured wall, shelf,
  shaft, extra point/rectangle lights and geometry/finish overrides.
- `harness.ts` — installed-world runner, stable patch-key alignment and
  receiver/patch comparison helpers.
- `plan.test.ts` — plan eligibility: rigid/congruent grouping, varied rotation,
  shelf and shaft cage exclusion of only the affected occurrence, internal
  source exclusion, non-rigid scale exclusion, modified-content split and
  auto/minInstances thresholds.
- `basis.test.ts` — 96-bin basis geometry, nonnegative boundary columns,
  positive-bin conservation, D2 boundary-column cut table and FP16 value
  parity.
- `engine.test.ts` — engine integration on eight witnesses (basic, colours,
  rotation, shelf, shaft, source, modified, coloured wall), distinct
  illumination, exterior-receiver mutual bounce, self-only negative control,
  excluded-occurrence fields, held-out fallback and repair, override/Undo
  identical result and cache reuse, FP16 parity accept/reject, flat vs cut
  option reporting, auto threshold and production defaults, rectangle-emitter
  cage slicing, rigid movement beside a coloured wall and shelf intersection.
- `native.test.ts` — native S2 end-to-end path: evaluated `ObjectDefinition`
  repeat members → `sceneDrawSubjects` → assembly draw roots → capture →
  `OpticalScene` → D4 plan and engine. It checks propagated definition/repeat/
  member identity, grouping, distinct occurrence illumination and boundary vs
  exact agreement.
- `geometry.test.ts` — independent geometry baseline: compute-packer shared vs
  distinct BLAS blocks and scene install/upload counts with one vs 48 finish
  overrides and a rigid move.
- `evidence/d4-qualification.json`, `evidence/d4-production.json` — generated
  by the heavy test below.
- `../../lib/render/diffuse/d4-qualification.heavy.test.ts` — the 1/4/16/48 bay
  series, witnesses, controls, 36-distinct-finish cache-eviction case,
  production traces and adoption record.

Run:

```
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d4-qualification
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d4-qualification.heavy.test.ts
```

## Implementation

- **Plan (`assemblies.ts`)** groups occurrences by native repeat identity,
  captured mesh content key and exact optical surface/coverage identity
  (reflectance is excluded here and enters the factor key), checks a rigid
  transform, rejects internal sources (including rectangle emitters that slice
  a cage without sampled points inside) and foreign-mesh cage intersection,
  builds per-face/cell/quadrant boundary bins and local-frame patch maps. A
  tight cage intersected by another mesh excludes only that occurrence; a
  changed member splits into another group; non-rigid scaling is ineligible.
  Coverage identity uses capture's exact source/revision `resourceKey`, or an
  exact byte encoding when a constructed plane has no key; it is not a reduced
  hash.
- **Promotion** shares local patch keys/areas and the local response/FII
  self-visibility discretization across rigid copies. Direct source
  evaluation, incident fields, received light, exitance and exterior coupling
  stay per occurrence.
- **Exact arm (`assembly-elimination.ts`)** factors the cached local block once
  per exact material key, eliminates it into the exterior Schur system, and
  refines with preconditioned BiCGSTAB against the full D4 operator. A held-out
  residual on the untouched D1 operator is mandatory. The dense exterior path is
  capped at 768 exterior patches; larger systems fall back with
  `exterior-too-large`, as do lossless/singular/non-convergent cases.
- **Boundary arm (`assembly-boundary.ts`)** uses 24 face cells × 4 nonnegative
  projected-solid-angle quadrants (`Ω_b = π/4`, 96 bins):
  `Q_in[p,b] = π f_pb`, `Q_out[b,p] = A_p f_pb / (A_b Ω_b)`, explicit through
  paths `T`, local `F_II`, `S = (I − diag(ρ)F_II)⁻¹ diag(ρ)`, `W = Q_out S`,
  `R = T + W Q_in`. Exterior/cage entry and cage-to-cage links are measured
  with reciprocal raw rays; the exterior+boundary system is solved per channel
  with preconditioned BiCGSTAB. A held-out residual above
  `assemblyResidualTolerance` (default 0.08) fails closed to the conventional
  solve with label `assembly-fallback`. Accepted boundary results carry label
  `assembly-boundary` and quality `provisional` so hosts cannot confuse them
  with an exact D1 solve. `assemblySelfOnly` is the negative control: it uses
  the local response with each occurrence's own direct field, omits global
  closure, reports `accepted: false` and carries label `assembly-self-only`.
- **Cache and recovery** key responses by group geometry/optics/height and
  factors by exact `ρ` bits. A rigid move and a repaint reuse the response;
  Undo reuses the original exact-`ρ` factor and reproduces the cold result bit
  for bit; repeated warm runs hold a fixed byte plateau. FP16 coefficients are
  used only for `assemblyFp16: 'auto'` and only when the measured FP32 parity is
  within `assemblyFp16Tolerance`; otherwise the FP16 path is marked `rejected`
  and FP32 is solved.
- **D2 cut (`assembly-cut.ts`)** builds outgoing/incoming projected-flux
  measures from `A_b Ω_b` and the outgoing exit measure, keeps through paths
  explicit and checks both forward boundary rows and adjoint boundary columns.
  It is a diagnostic: the solve always uses flat columns, and a rejected cut
  never replaces them. At budgets 4–32 the D2 bound exceeds 0.08; budget 48 is
  accepted only because its bound falls to 0.0526 and budget 64 is exact flat.
- **Production integration** keeps the D1 patch/operator construction and uses
  D4 only for the solve arm and held-out certificate. Options are passed
  through the existing diffuse request; no worker/host protocol changed and no
  G4/X1 ownership boundary was moved.

## Measured results

Heavy run (patch 0.5 m, 64 patch rays, 128 assembly rays, tolerance 1e-5,
residual tolerance 0.08; raw times load-sensitive, medians of repeated cold
runs, exact single cold run):

| bays | off ms | exact ms | boundary ms | self-only ms | boundary/off | boundary vs exact L2 | boundary held-out | exact held-out |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 84.6 | 117.9 | 131.6 | 129.4 | 1.56 | 0.0227 | 0.0325 | 3.13e-12 |
| 4 | 180.7 | 287.4 | 237.2 | 220.4 | 1.31 | 0.0413 | 0.0719 | 4.63e-10 |
| 16 | 248.7 | 707.8 | 406.0 | 289.8 | 1.63 | 0.0385 | 0.0406 | 2.13e-10 |
| 48 | 409.5 | 2790.3 | 671.8 | 449.7 | 1.64 | 0.0532 | 0.0590 | 4.75e-10 |

Every layout differs in room, lighting or surroundings (1 bay centred in a
3 m cube; 4 bays beside a red wall; 16-bay taller lit hall; 48-bay 8×6 field).
The boundary arm responses are reused (`responseMisses: 1` per group), factors
reuse across identical materials (`factorHits: 3/15/47`, one miss), and the
response/factor cache stays at 333,504 B for a uniform group (bytes per
occurrence 333,504 → 83,376 → 20,844 → 6,948). This byte amortization does not
recover wall time: boundary is slower than `off` at every count; exact is
slower still at 16/48. Boundary becomes faster than exact at 4+ bays, but that
comparator is not production's default.
Mixed finishes beyond the bounded factor cache (36 bays, 36 distinct finishes)
share one geometric response (`responseMisses: 1`), factor all 36 finishes
(`factorMisses: 36`), accept at held-out residual 0.0684 and agree with exact
within L2 0.0349; exact builds and uses all 36 factors in the same solve
(`factorsFactored: 36`, held-out 1.22e-9) despite its 32-entry cache bound.

Witnesses (`boundary` vs `exact` L2 difference; held-out residual; promotion):

| witness | promoted | groups | response/factor misses | L2 | held-out |
|---|---:|---:|---:|---:|---:|
| basic | 4 | 1 | 1 / 1 | 0.0388 | 0.0530 |
| colours | 4 | 1 | 1 / 4 | 0.0320 | 0.0435 |
| rotation | 4 | 1 | 1 / 1 | 0.0423 | 0.0547 |
| shelf | 3 | 1 | 1 / 1 | 0.0295 | 0.0423 |
| shaft | 3 | 1 | 1 / 1 | 0.0290 | 0.0410 |
| source | 3 | 1 | 1 / 1 | 0.0317 | 0.0439 |
| modified | 4 | 2 | 2 / 2 | 0.0361 | 0.0500 |
| coloured wall | 4 | 1 | 1 / 1 | 0.0413 | 0.0719 |

- **Exterior receiver / self-only negative control.** On the coloured-wall
  witness with two exterior receivers, boundary total receiver values agree
  with exact within 2.3 % and with off within 2.3 %; direct and one-bounce
  components match. Boundary remaining red is 11.888 vs exact 11.511 and
  8.481 for the grey-wall control (red-return delta +3.407). Self-only has
  remaining = 0 in every component, remaining red = 0, and total receiver
  divergence from exact is 57.1 %: it misses the neighbouring colour return.
- **Conservation.** All response coefficients are nonnegative and finite;
  reciprocal projected-flux mismatch across positive bins has mean 0.176,
  RMS 0.216 and max 0.686 (Monte Carlo noise at 128 boundary rays).
- **FP16 parity.** Accepted at parity 3.05e-4 with L2 difference 1.72e-4 from
  FP32; with tolerance 0 it is marked `rejected`, solves FP32, and matches FP32
  exactly.
- **D2 cut.** Budgets 4/8/16/32/48/64 produce cut entries
  384/768/1536/2434/2644/2648 (flat 2648), through-share 0.227, bounds
  0.496/0.451/0.364/0.241/0.053/0; only budget ≥48 passes the 0.08 check and
  the solve remains flat.
- **Override / Undo / plateau.** At 4 bays cold boundary is 208.5 ms; red
  override 46.4 ms with response hit and one new factor; Undo 46.3 ms with
  response hit, 4 factor hits, 0 misses and zero difference from cold; plateau
  runs 45.4/45.1 ms with a fixed 570,032 B assembly cache. The matched off
  trace is 130.7 ms cold, 12.1/11.6 ms override/Undo and 10.2/19.6 ms plateau
  (load-sensitive): even warm boundary does not recover setup cost at this
  count.
- **Fallback and repair.** Forcing residual tolerance 0 yields
  `assembly-fallback` / `held-out-residual` and a valid conventional result;
  the next valid run has no fallback and matches the cold result exactly.
- **Change recovery.** Moving bay 0 rigidly beside the coloured wall keeps the
  response (`responseHits: 1`), changes only placement, reports 0 mesh
  installs/uploads and 0 BLAS rebuilds, and agrees with exact within 4.1 %.
  Intersecting one cage with a shelf promotes 3, keeps all four bays on
  independent incident light, and agrees with exact within 3.0 %.
- **Geometry baseline (no optical reuse).** The compute packer packs four
  distinct-finish placements with shared geometry into 1 index block and 1
  attribute block (`geometryBytes` 528, `nodesBytes` 1152, 18 nodes, 4 object
  records, 576 object bytes) versus 4/4 blocks for distinct geometry
  (`geometryBytes` 2112, `nodesBytes` 3264, 51 nodes, same 4 objects/576 bytes).
  Capture installs one bay and 48 distinct-finish bays with the same 2 mesh
  installs, 2400 geometry bytes and 1824 upload bytes; occurrence records grow
  2 → 49. A rigid move uploads 0 bytes and rebuilds 0 BLAS. None of these
  savings are attributed to D4.

## Conditions and limitations

- The engine still builds the full D1 patch set, exchange rows and operator
  for the held-out residual certificate. D4 shares the response/factor and
  local solve block; it does not yet avoid building operator rows. That
  retained row construction is the main reason boundary remains slower than
  `off`, and why no wall-time or row-byte crossover was measured.
- Boundary response is an approximate 96-bin, 128-ray Monte Carlo response.
  The held-out residual gate rejects coarse disagreements: a move closer to
  the wall reached 0.0804 at 128 rays and correctly fell back until the
  placement was adjusted; production should expect fallbacks on fine-scale
  mismatches rather than relaxed accuracy.
- Exact elimination's dense exterior Schur path is limited to 768 exterior
  patches; above that it reports `exterior-too-large`. The cut path is
  diagnostic only and never changes solver output. Default FP16 remains off.
- These tests run one deterministic seed at a time with fixed scene fixtures;
  raw timing is load-sensitive and was not converted into a general production
  crossover. No comprehensive performance benchmark programme was revived.

## Research dispositions

- **BVH subtree deduplication / compute-packer baseline:** already supplied by
  BV1/capture independently of D4; verified by the geometry tests and counted
  before any D4 saving. D4 does not modify the adapter or claim geometry reuse.
- **Cluster representation:** not adopted. The qualified representation is the
  explicit local-frame patch map plus 96-bin boundary response; no donor
  cluster code was imported.
- **Local geometry sharing / worker replication:** local patch keys, areas and
  FII self-visibility sampling are shared across rigid copies; per-occurrence
  direct fields, outgoing boundary flux and exterior coupling stay separate.
  No worker protocol change was made (G4/X1 preserve ownership).
- **Self-visibility-only bake:** rejected as a standalone substitute; it is
  retained only as the `assemblySelfOnly` negative control (zero remaining
  return, misses coloured wall return).
- **D2 tree cut on boundary columns:** implemented as a diagnostic with
  incoming/outgoing projected-flux measures and explicit through paths; accepted
  only under the D2 bound. Compression at practical budgets fails the error
  check, so flat columns remain in force; this is not a qualified gather arm.
