# D4 · Shared Assembly Prototype Rows

D4 reuses internal diffuse exchange rows across rigid occurrences of repeated
multi-member assemblies while preserving per-occurrence incident illumination,
material reflectance, exterior coupling and global closure. The reusable unit
is a whole native placement (`placementId` from assembly draw roots) with all
of its members, not one isolated repeated mesh.

Production remains on `assemblies: 'off'` and `PRODUCTION_DIFFUSE_OPTIONS` is
unchanged. Explicit `assemblies: 'shared'` and `assemblies: 'auto'` (default
threshold 16 placements) are qualified opt-in arms. On coupled five-member
cavities, wall-time and ray-cast savings are consistent at 16 and 48
placements; 1 placement pays prototype overhead, and 4 placements are near the
noise floor (timing flipped between runs). Enabling any automatic production
default is a separate adoption decision and was not made.

## Files

- `fixtures.ts` — repeat-tagged bay fixtures, five-member open-cavity
  assemblies (`cavityWorld`) with baked panel orientation, per-placement
  finishes and shared native placement metadata, and paired inward-panel
  placements (`coupledPairWorld`) for deterministic refinement and correlated
  sampling witnesses.
- `harness.ts` — installed-world runners, stable patch-key alignment,
  per-occurrence and per-assembly field metrics, independent-seed
  per-occurrence/aggregate illumination error scaling, plan binding and stats.
- `plan.test.ts` — native placement grouping, rigid/congruent layout and patch
  binding, shelf/shaft cage exclusion, internal-source exclusion, non-rigid
  scale exclusion, modified member-content split, layout mismatch exclusion,
  auto threshold counted in placements, and layout-mismatch exclusion.
- `memory.test.ts` — byte accounting: preallocated `maxRays` slabs, exact table
  bytes plus stated overhead, all-or-nothing reserve admission, refusal one
  byte below the exact reserve with recovery, LRU eviction, and
  pinned-but-evicted live entries counted until release.
- `engine.test.ts` — eight single-member-bay witnesses, distinct
  per-occurrence illumination, exterior receiver closure, override/Undo/
  plateau reuse, byte-budget fallback and repair, two-group admission, rigid
  move without geometry upload, high-reflectance refinement, non-finite
  certificate fault injection and recovery, refinement at the exact memory
  ceiling with refusal and recovery, correlated-sampling comparison,
  production defaults and portal-mode fallback.
- `native.test.ts` — evaluated `ObjectDefinition` repeat members through
  `sceneDrawSubjects` → assembly draw roots (`placementId`) → capture →
  `OpticalScene` → one multi-member group → engine, with physical certificate
  and distinct member illumination.
- `geometry.test.ts` — independent BV1 compute-packer/capture geometry baseline
  (not attributed to D4).
- `evidence/d4-qualification.json`, `evidence/d4-production.json` — generated
  by the heavy test below.
- `../../lib/render/diffuse/d4-qualification.heavy.test.ts` — the 1/4/16/48
  five-member cavity series, warm/fallback/movement traces, high-reflectance
  refinement, certificate fault injection, exact memory-ceiling refinement,
  independent-seed correlated-sampling comparison, convex-box single-member
  negative control and adoption record.

Run:

```
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d4-qualification
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d4-qualification.heavy.test.ts
```

## Implementation

- **Native grouping and binding.** `placementId` travels from
  `createAssemblyDrawRoots` through capture into `OpticalRepeatIdentity`.
  `planAssemblies` groups all members of each placed definition into one
  placement, groups placements by native definition, member content and exact
  optical keys, picks the most common rigid member-relative layout as
  canonical prototype, and rejects non-rigid transforms, internal emitters,
  foreign geometry intersecting the tight cage, and contact-split/discretization
  or local-geometry mismatches. Reflectance is excluded from group identity, so
  finish overrides share rows. A shelf/shaft excludes only the intersected
  placement; a modified member splits into another group.
- **Canonical prototype rows.** `assembly-shared.ts` builds one byte-measured
  table per group: canonical patch geometry in the prototype first member's
  local frame, plus per-local-patch ray slabs preallocated to the admitted
  `maxRays` capacity and measured once under the canonical sampling keys.
  Refinement advances only the active slot count in place, with no old and
  replacement typed-array overlap. Each ray stores target local patch (or
  REJECTED/internal negative outcome), distance, canonical origin/direction
  and PDF.
  Every promoted placement rigidly transforms the prototype ray into its own
  world, maps a local hit through that instance's member-local patch map, and
  casts a full-scene ray only when the prototype ray escapes/does not prove an
  internal outcome. No exposure, reflectance or incident field is copied.
- **Single D1 physical system.** Rows feed the ordinary D1 `buildOperator`,
  `solve` and receiver/gather paths. There is no second operator, dense Schur
  system, boundary response or compressed solve. `work.assembly.certificate`
  copies `{kind:'d1-physical', residual, bound, contraction, status}` from the
  one D1 solve; compressed residuals never populate physical certificate
  fields. Fallback keeps the conventional D1 rows and solve.
- **Byte-bounded memory.** `assemblyMemoryBytes` (default 8 MiB) caps cache
  residency plus active work. `AssemblyRowCache` measures actual typed-array
  bytes plus stated JS overhead (table/patch/slot overhead), reserves the
  exact table bytes including preallocated `maxRays` slabs plus a stated
  descriptor working set before allocating, evicts unpinned LRU entries, and
  keeps pinned-but-evicted entries counted in live bytes until release.
  Refusal happens before table allocation and falls back with
  `assembly-memory-budget`. Refinement at the exact ceiling (`table 8,752 +
  working 4,800 = 13,552` on the paired-panel witness, 8 refined rows) is
  accepted with peak 13,552; one byte below is refused before allocation and
  a subsequent 13,552 budget recovers. Dense matrices and factorization scratch
  do not exist in this arm; D1 keeps its own memory ledger.
- **Recovery and invalidation.** A cache key includes group/layout identity,
  patch size, seed, offset, `maxRays`, local patch count and index. Repaint
  changes neither rows nor operator: table hit, zero casts, zero rebuilds.
  Undo restores the warm field within solve tolerance. A rigid move hits the
  prototype table (prototype rays 0), rebuilds only moved patches, recasts
  only invalidated rows, uploads no geometry and rebuilds no BLAS.
- **Fallback.** Memory-budget refusal or active portal mode sets
  `accepted: false`, records `fallbackReason`, adds `assembly-fallback` and
  uses ordinary D1 exchange. A non-finite or invalid D1 certificate is
  withheld: `setCertificate` clears `certificate`, records the attempted
  `rejectedCertificate` and `fallbackReason` (`non-finite-certificate` or
  `invalid-certificate`), the engine clears the prototype cache and retries
  the same request with `assemblies: 'off'`, attaching the rejected attempt
  stats and `assembly-fallback`. If conventional D1 is finite it is returned
  as provisional; if the fault also makes D1 non-finite (for example a
  non-finite source), the result is `invalid` and safely unpublished rather
  than presenting a non-finite field.

## Corrected findings from the reviewed head

- **Physical certificate.** The removed boundary/exact arms filled D1-shaped
  fields from compressed solves. The retained arm has only one D1 operator and
  solve; its certificate is copied directly from that solve. Fast and heavy
  tests compare `certificate.residual/bound/contraction` with `solve` fields.
- **Memory admission and transient growth.** Entry counts and retained response
  bytes were insufficient, and growing typed arrays during refinement briefly
  held old and replacement arrays together. Slots are now preallocated to the
  admitted `maxRays` capacity, so table bytes are exact: an example measured
  table is 85,216 actual = 85,216 reserved bytes plus 3,600–22,400 working
  bytes. Two-group admission is 170,432 retained / 178,432 peak / 170,432
  reserved / 8,000 working at a 240,000 B cap, refused before allocation at
  100,000 B with zero retained bytes. The paired-panel refinement witness
  accepts the exact 13,552 B ceiling (8,752 table + 4,800 working; 8 refined
  rows), refuses 13,551 B before allocation, and recovers at 13,552 B.
  Evicted-but-pinned tables remain live and counted until release.
- **Conservation investigation.** The old boundary 96-bin response measured a
  projected-flux mismatch with mean 0.3449 at 32 rays, 0.2039 at 64, 0.1404 at
  128, 0.1022 at 256, 0.0729 at 512 and 0.0434 at 1024. It falls as 1/sqrt(N)
  with no constant floor (mean·sqrt(N) ≈ 1.6 except the coarse 32-ray point):
  consistent with Monte Carlo convergence, which does not prove the absence
  of systematic bias. Treating it as a compression error led to unwarranted
  refinement/refusal logic; the response, factor, cut and self-only machinery
  was retired. On the retained arm there is no compressed projected-flux
  equation. In the highly reflective mutual-coupling test (0.92 cavity / 0.85
  room), both shared and off D1 solves converge with finite bounded
  certificates and refinement reduces the shared–off discrepancy (below),
  again consistent with convergence without proving absent systematic bias.
- **Certificate fault witness.** Injecting a NaN point-source channel into a
  four-cavity shared run makes the shared D1 certificate non-finite. The
  shared attempt records 320 prototype rays, 46,816 B table bytes,
  `accepted: false`, `fallbackReason: 'non-finite-certificate'`, a non-finite
  `rejectedCertificate` (JSON represents its NaN residual/bound as null) and
  clears the cache (`work.memory.assembly = 0`). The same request retries on
  conventional D1 with exactly the off arm's 8,320 exchange rays; because the
  source is non-finite, both arms return `status/quality: invalid` with
  `assembly-fallback` and `non-finite` labels (safe withholding). A following
  valid update recovers an accepted shared table with `tableMisses: 1`,
  `tableHits: 0`, finite physical certificate and no fallback label.
- **Correlated sampling.** An independent-seed paired-panel comparison
  (16 occurrences / 32 panels, rays 16 against a 512-ray off reference, seeds
  1–8) has nearly equal mean per-occurrence relative error (0.1205 shared vs
  0.1194 off) but a larger shared aggregate error (0.1028 vs 0.0638). The
  squared per-occurrence/aggregate ratio gives mean effective independent
  counts of 2.06 shared (median 1.34, range 0.75–5.70) vs 23.14 off (median
  2.39, range 1.46–95.48), consistent with the two canonical prototype rows
  tying repeated occurrences together while off averages more independently.
  The off arm still has a common-error component from shared global room
  coupling. Repeated occurrences are therefore not independent internal
  transport observations: G4 adaptive-exchange and uncertainty accounting must
  attribute internal-row variance to canonical prototype rows/tables, not
  occurrence count, while keeping per-occurrence exterior casts independent and
  including global-coupling covariance.
- **Half precision.** The old FP16 arm quantized and stored coefficients in
  Float64 arrays (`Float64Array`-backed half-precision quantization); it never
  used FP16 storage and delivered no memory saving. It was removed with the
  boundary/exact arms. There is no `assemblyFp16` option in the retained API.
- **CI.** Formatting, lint, architecture line budgets and diagnostics were
  repaired: removed obsolete experimental modules, moved local binding/cache/
  frame/type helpers under locality limits, and rewrote tests/docs around the
  retained API.

## Measured results

Heavy run configuration: patch 0.5 m, 64 patch rays, `maxRays` 64, shadow rays
32, tolerance 1e-5, `projection: 'balance'`, seed 1 (off noise floor uses
seed 2), default 8 MiB cache budget, `assemblyMinInstances` 16. Wall times are
the minimum of two cold runs on one machine and are load-sensitive; these are
bounded discriminating comparisons, not a restored benchmark programme.

### 1/4/16/48 five-member cavity series

Each placement is an open cavity of five one-sided inward panels (20 local
patches per assembly) with real mutual internal transport. Grid spacing 1.35 m,
side/depth 0.9 m; sealing rooms 5×3×5 m (1/4), 7.4×3×7.4 m (16) and
11.45×3×11.45 m (48); floor-centre receiver with 64 gather rays.

| placements | off ms | shared ms | shared/off | L2 shared–off | L2 off noise floor | reuse fraction | exchange rays off → shared | cache bytes | peak bytes |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 202.9 | 243.3 | 1.199 | 0.0017 | 0.0371 | 0.399 | 29,440 → 29,698 | 85,216 | 88,816 |
| 4 | 237.0 | 214.1 | 0.903 | 0.0050 | 0.0411 | 0.639 | 33,280 → 30,472 | 85,216 | 90,016 |
| 16 | 588.1 | 474.9 | 0.808 | 0.0212 | 0.0405 | 0.751 | 72,320 → 57,248 | 85,216 | 94,816 |
| 48 | 1528.5 | 1057.0 | 0.692 | 0.0221 | 0.0537 | 0.782 | 164,480 → 116,704 | 85,216 | 107,616 |

Prototype rays per cold group are 1,280 (20 canonical patches × 64 rays);
external queries are 258 / 1,032 / 4,128 / 12,384. The shared–off field
difference is smaller than the independent-seed off noise floor at every
count (relative cavity-mean difference 0.0036/0.0677/0.0219/0.0357 vs noise
floor 0.0062/0.0528/0.0285/0.0491). Receiver difference shared–off is
0.0002/0.0004/0.0009/0.0003. Exchange ray casts fall 8 % at 4, 21 % at 16 and
29 % at 48; cached table bytes stay 85,216 B while bytes per placement fall
85,216 → 21,304 → 5,326 → 1,775. Wall times are load-sensitive: in this run
4/16/48 were faster (0.90×/0.81×/0.69×) while 1 was slower (1.20×); earlier
heavy runs measured 4 placements 0.96–1.37× and 16/48 0.66–0.91×. Timing at 4
is too close to the noise floor to claim a benefit, so `auto` uses the
conservative threshold 16 where both wall-time and cast-count savings are
clear.

### Warm recovery, movement and fallback (16 assemblies)

| stage | shared ms | off ms | shared work |
|---|---:|---:|---|
| cold | 552.4 | 703.8 | table miss 1, prototype 1,280 rays, 57,248 exchange rays |
| override | 52.1 | 41.3 | table hit 1, 0 prototype/external/internal casts, rows/operator retained, L2 vs cold 0.140 |
| Undo | 40.6 | 37.9 | table hit 1, 0 casts, retained rows/operator, L2 vs cold 4.8e-6 |
| plateau ×2 | 34.9 / 31.9 | 32.8 / 28.2 | table hit 1, 0 casts, fixed 85,216 B assembly memory |
| rigid move | 130.8 | 120.1 | table hit 1, prototype 0, 258 external queries, 1,132 recast records, 5 transform records, 0 mesh installs/geometry uploads/BLAS builds, L2 vs fresh off 0.023 |

Memory refusal at budget 0 produced `assembly-memory-budget` and
`assembly-fallback` in 571.6 ms with a finite D1 result; a normal new run
accepted in 470.8 ms with an 85,216 B cache and matched the fallback field
(L2 0). `portal: 'area'` fails closed with `portal-mode-active` and
`assembly-fallback`. Two-cache admission and refusal match the byte numbers
in the memory section above.

### High reflectance and mutual coupling (16 cavities, 0.92/0.85)

| rays | shared / off ms | shared q | shared residual | shared bound | L2 shared–off | cavity-mean diff | projection edit shared / off |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 64 | 554.5 / 669.3 | 0.8592 | 2.04e-4 | 1.47e-3 | 0.0287 | 0.0386 | 0.5673 / 0.5677 |
| 128 | 2934.3 / 1783.0 | 0.8582 | 1.82e-4 | 1.34e-3 | 0.0162 | 0.0269 | 0.4702 / 0.4682 |
| 256 | 5697.9 / 2807.2 | 0.8578 | 1.86e-4 | 1.36e-3 | 0.0101 | 0.0116 | 0.3785 / 0.3766 |

Both arms stay converged (`q < 1`, finite residual and bound) and the shared
certificate equals the physical solve. The shared–off field difference and
the balance-projection edit both shrink with ray refinement, consistent with
Monte Carlo convergence; this does not prove the absence of systematic bias.
Refusal is not triggered because no compressed conservation system exists.
Global closure remains per occurrence: shared receiver difference from off is
≤ 3e-4 across the refinement. Wall times are load-sensitive (the current run
was noisy at 128/256; earlier runs measured shared faster), so the adoption
disposition rests on accuracy, memory and certificate evidence rather than
these timings.

### Single-member negative control and native path

Four tested convex box single-member bays have zero internal exchange to
reuse: `reusedFraction = 0`, `skippedInternal = 0`, prototype 384 casts and
1,536 external queries; total exchange rays are 22,400 vs 22,016 off
(+1.7 %), current wall time 467.9 vs 229.8 ms (load-sensitive; an earlier run
measured 136.9 vs 135.7 ms), and L2 shared–off 0.0122. This negative result
is limited to the tested convex geometry: concave single-member geometry may
still offer reusable internal exchange.

`native.test.ts` drives two repeated members per placement through
`sceneDrawSubjects` and `createAssemblyDrawRoots`; capture carries four
placement ids, plan stats are one group / four instances / eight promoted
member occurrences, the shared certificate matches the D1 solve and member
fields differ.

## Conditions and limitations

- Benefits require coupled internal transport and enough placements to recover
  the one-time prototype table round. The tested convex single-member boxes
  have no internal reuse and pay prototype overhead (concave single-member
  geometry was not ruled out); 1 cavity placement was slower
  than `off` in both heavy runs (1.18–1.20×), and 4 placements were close to
  the noise floor (0.96–1.37× across runs), so no benefit is claimed there.
- Prototype rows cast every canonical patch ray once per table; rays that
  escape are then cast per occurrence. The arm accelerates internal transport
  reuse and warm recovery, not external transport, D1 operator construction or
  the solve. Full D1 exchange rows and the single D1 operator are still built
  for physical verification.
- Eligibility requires rigid transforms, congruent member-local patches,
  matching optical coverage/sides, no internal emitter, no foreign triangle in
  the tight cage and no contact split. Modified member content or layout splits
  or excludes placements; non-rigid scaling and mirrored/deforming cases are
  ineligible.
- Cache admission needs the whole update's worst-case reserves plus working
  bytes to fit `assemblyMemoryBytes`; otherwise D1 fallback runs. Portal mode
  and non-finite/invalid certificates also fall back (certificate failures retry
  conventional D1 and record the rejected attempt, clearing the prototype
  cache).
- Measurements are deterministic-seed fixtures with load-sensitive
  wall-times; they qualify the explicit arm on this regime and do not establish
  a general production default.

## Research dispositions and maintenance

- **Rejected/removed:** old boundary 96-bin response, dense exact elimination
  and exterior Schur system, D2 boundary-column cut, Float64-backed
  half-precision quantization (`assemblyFp16`), self-only negative arm, old
  `assemblyRays`/`assemblyResidualTolerance`/`assemblyCutBudget` options. They
  either filled physical fields from compressed residuals, failed to beat
  production despite not avoiding D1 rows, or had no storage/memory benefit.
- **Retained:** native identity propagation (`placementId` through draw roots
  and capture), multi-member placement grouping, rigid cage/congruence
  binding, canonical prototype-row tables, byte-bounded cache admission with
  pinned-live accounting with preallocated `maxRays` slabs, physical D1
  certificate pass-through, certificate-failure retry/safe withholding,
  correlated-sampling accounting implications for G4, independent fast/heavy
  tests and evidence.
- **Adoption disposition:** explicit `assemblies: 'shared'`/`'auto'` is
  qualified for repeated coupled multi-member assemblies; production keeps
  `assemblies: 'off'` and `PRODUCTION_DIFFUSE_OPTIONS` unchanged. A separate
  adoption decision is needed to enable automatic acceleration in production.
- **Ownership:** G4 owns the diffuse operator/solver and its physical ledger;
  D4 only supplies exchange rows and copies the resulting certificate. X1
  worker/host protocol transfers are unchanged; the prototype cache is charged
  in the engine memory ledger. G3 receiver/global closure paths are unchanged
  and keep distinct per-occurrence illumination. Geometry/BVH deduplication
  remains outside D4.
