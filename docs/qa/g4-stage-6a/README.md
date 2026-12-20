# G4 Stage 6a · production integration

**Status: isolated CPU/contract integration ready for Stage 6a review; U9/U11 device evidence
closure and live Stage/Preview runtime qualification (Stage 6b) are explicitly deferred.**

Stage 6a takes the qualified G4 mechanisms and makes them one production lighting product. The
product runs in the existing optical scene worker beside D1 and G3, uses the existing client,
coordinator, transport, publication binding and G3 stage, and holds one decision per mechanism.
No mechanism is exposed behind an option flag. A mechanism is either selected by the registry
below or it does not run.

## Files

| File | Contents |
| --- | --- |
| `stage-6a-evidence.json` | Structured report: mode registry with evidence, analytic accuracy at the production budget, the identity-fallback case, a 24-update temporal and per-update variability study, a three-room Hall, paired RNG performance, and the W8 lifecycle run with integration-gate counters. |
| `floor-caustic-sheet.png` | Floor irradiance of the Cabinet witness: production 0.125 m cells with Neumann (left), and 0.25 m cells where the patch-level Neumann-vs-identity estimator-disagreement guard selects identity (right). Both panels use one shared scale (the left panel's peak). |

## Reproduction (repo root)

```sh
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6a/run.ts
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-6a-producer.test.ts apps/editor/tests/lib/render/g4/stage-6a-integration.test.ts apps/editor/tests/lib/render/g4/stage-6a-rng-differential.test.ts
npx vitest run --mode arch apps/editor/tests/arch
```

Every figure is deterministic under the seeded plans except wall time. The paired performance
comparison is AB/BA interleaved.

## Architecture and ownership

| Unit | Owner | Role |
| --- | --- | --- |
| `g4/caustic-modes.ts` | Registry `g4-caustic-modes/1` | One disposition per mechanism with its correctness, sampling-efficiency, computational-efficiency and production-readiness evidence kept apart. `selectCausticModes()` returns only active settings. |
| `g4/caustic-producer.ts` | Scene worker | One update on one accepted V1 epoch. Phases: admission, receivers, forward, reconstruction, RHS, coupled D1. Each phase checks cancellation and epoch currency and releases what it holds. |
| `optics/scene-host.ts` | Scene worker | Hosts the producer beside D1 and G3 on the one resident scene. Serialises G4, so at most one producer is resident. A producer fault becomes outcome `failed`. |
| `optics/scene-recipes.ts`, `optics/client.ts` | Existing coordinator | Recipe `g4-caustic/1` (descriptor `caustic-g4`) with coalescing and token cancellation. Nothing here adds a scheduler or a worker. |
| `g4/caustic-controller.ts` | Main thread | Starts an update only when its dependencies change: epoch, capture, D1 source key and the surface response table. Camera motion never starts one. A result is installed only while its key is current. |
| `g4/publication-binding.ts` | Existing binding | Unchanged contract. `casterKey` is now part of the dependency tuple (edit reason `caster-changed`). |
| `skylight/world-skylight.svelte.ts` | Stage | Creates the controller when the optical client serves caustics, hands `read()` to the G3 stage and disposes it with the Stage. |

The D1/G3/G4 seam is kept:

- G3 omits the `L S+ D E` paths, so G4 is their only owner.
- The coupled D1 job uses the settled job's own sources, reflectance and `PRODUCTION_DIFFUSE_OPTIONS`.
- The D1 host keeps its ordinary closure (`B_ordinary / π`) live during a restorable coupled caustic
  solve and preserves it if the coupled job is cancelled, so in-flight G3 tiles are not aborted.
- A skylight D1 job supersedes a caustic update, never the reverse.
- The sky field is not a G4 source. It is labelled `untransported-sky`.

## Mechanism dispositions

| Mechanism | Disposition | Evidence and condition |
| --- | --- | --- |
| IID sampling | **Active** | The only law the V1 forward producer executes. Unbiased per-root streams. |
| Owen RQMC | **Experimental** | Better error per root (5c: 2.95× fewer roots at matched MSE). Confirmed wall-time regression in 5c H5 (+1.901 ms equal-root, +1.350 ms matched-MSE). `deriveForwardProducerRecipe` refuses `rqmc-prefix`, so activating it would add an unqualified producer law. |
| Neumann reconstruction | **Active** | U2-selected method (2b/5c). Matrix-free conservative operator whose laws are checked per graph before use. |
| Identity reconstruction | **Active (reasoned fallback)** | Selected when Neumann fails its law check, or when the patch-level relative L1 disagreement between Neumann and identity exceeds the 0.08 threshold (`U2_L1_BOUND`). This is an estimator-disagreement guard (`neumann` vs `identity`), not a ground-truth U2 error proof. |
| Symmetric Sinkhorn 1-hop | **Conditional** | Best MSE at N = 1024 in 5c, but its wall-time saving over Neumann was inconclusive (−0.790 ms). No adoption without a positive paired 95% saving. |
| Correlation-aware splitting | **Conditional, K = 1** | Corrected 5c conditional variance model: ρ_cond = 0.9377 gives K = 1. Only ρ_cond near 0 justifies K = 3. There is no production splitting producer, and splitting is never unconditional. |
| U6 adaptive exchange | **Conditional** | Stage 5b qualification stays conditional; 6a adds no new evidence. Not wired into the production D1 request. |
| Learned guides | **Experimental** | Stage 4 guide laws are qualification-only producers. |
| Dielectric casters | **Conditional, withheld** | Any dielectric material in the scene withholds all G4—including co-present opaque casters—because Stage 2a forward transport actively refracts through dielectrics and the D1 ordinary/specular refractive partition is deferred to Stage 6b (D1 keeps straight segments through glass as `refracted-path-required`, so combining it with G4 refraction caustics would double count). Withheld with reason `ordinary-partition-unqualified`. |
| D4 assemblies | **Conditional (off)** | Production keeps `assemblies: off`. Activation needs a separate adoption decision. |

### Caster gate

A caster is an opaque solid with roughness ≤ 0.2 and either metalness ≥ 0.5 or specular
luminance ≥ 0.5. Ordinary dielectric gloss (f0 ≈ 0.04) stays in G3's labelled omission. With no
caster the product is `absent` before anything is reserved. If any dielectric material is present in
the scene, G4 withholds the entire scene—including co-present opaque casters—with reason
`ordinary-partition-unqualified`, because Stage 2a forward transport actively refracts through
dielectrics and the D1 ordinary/specular refractive partition is deferred to Stage 6b.

## Numerical results

Scene: the Cabinet witness, a 4×4 m Lambert floor and a 1 m² metal mirror (f0 0.9, roughness 0)
under a 45° sun with E = 10. The analytic floor flux is 6.365.

**Accuracy was established before any performance claim.** Each update's z-score is taken
against its own sampling-law-aware SE.

| Run | Roots | Cells | Reconstruction | Flux | SE | z |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| Production budget, 8 × 4096 | 32,768 | 0.125 m (2112 leaves) | Neumann, patch L1 0.0345 | 6.457 | 0.308 | +0.30 |
| 8 × 1024 | 8,192 | 0.25 m (528 leaves) | Identity, patch L1 0.104 > 0.08 | 6.427 | 0.421 | +0.15 |

At 0.25 m, patch-level disagreement between the Neumann and identity estimators exceeds the 0.08
threshold, so the estimator-disagreement guard selects identity, which conserves flux.

### Note 2: mean field versus individual updates

U2 rests on the 8-replicate mean field, so a single update carries no U2 per-update guarantee.
Stage 6a measures the update itself:

- A result is published only after all R = 8 replicates complete.
- Variability comes from the store's sampling-law-aware covariance through `readDomainIntegral`:
  - luminance-weighted flux and SE per source and domain
  - `meanFluxRelativeSe`
  - `singleReplicateRelativeSd` = relSE·√R
- Cross-domain covariance is labelled `omitted`.

**Temporal study.** 24 independent updates at the production budget, each on a new accepted epoch
and therefore a new seed.

| Measure | Result |
| --- | --- |
| Pooled mean vs analytic | 6.382 vs 6.365 (pooled z = +0.44) |
| Cross-update SD vs RMS reported SE | 0.188 vs 0.224 (ratio 0.84; reported SE is calibrated to slightly conservative) |
| Updates with \|z\| > 2 | 1 (2.05 expected under t₇) |
| Updates with \|z\| > 2.365 (t₇ 95%) | 0 (1.2 expected) |
| Max \|z\| | 2.14 |
| Neumann selected | 24 of 24 |
| Successive-update field L1, cell level | 0.29 |

The per-update z follows Student-t with 7 degrees of freedom, not a normal. A single update's
95% interval is therefore ±2.365·SE.

**Contradictions investigated.**

- *|z| = 3.86 in one update.* This came from the earlier 24-update sweep at 8 × 1024 roots
  (cell-level L1 0.53). Each per-update SE rests on only 8 replicates, so a low SE estimate can
  inflate z. The pooled mean over that sweep was unbiased (z = −0.64). At the production budget
  no update exceeded the t₇ 95% point.
- *Production run with a larger SE than a cheaper run.* The first production-budget figures had a
  larger SE than 8 × 1024. The cause was the test fixture's default budget (8 × 512) silently
  overriding the evidence harness. The harness now passes the production budget explicitly, and
  the corrected run is the one above.

**Fallback and stability.**

- An unchanged scene replays bit-identically because seeding is deterministic. In steady state a
  shown caustic never flickers; a new field appears only on an edit.
- Across edits, the cell-level change is the update's sampling noise: L1 ≈ 0.29 at 4096 roots and
  ≈ 0.55 at 1024 roots.
- On noisy cells the identity fallback is labelled `reconstruction-identity-fallback`.

## Note 1: memory accounting

The accounting covers the actual matrix-free Neumann/CG and graph-adjacency storage. The dense
`laws.matrix` estimate is not inherited: `denseQualificationMatrixBytes` is 0.

| Figure | Basis | Cabinet | Hall |
| --- | --- | ---: | ---: |
| Ledger peak live CPU (store, staging, retained holdings) | Accounted (ledger) | 22.56 MB | 26.49 MB |
| Store moments | Derived from committed counts | 0.81 MB | 1.62 MB |
| Graph adjacency, 48 B per face link | Derived from the face-link count | 0.20 MB (4080 links) | 0.36 MB (7536 links) |
| CG temporaries, 11·n·8 B | Derived from the leaf count | 0.19 MB | 0.37 MB |
| Reconstructed field | Accounted | 0.30 MB | 0.61 MB |
| RHS resident (capacity lease) | Accounted | 21.1 kB | 182.4 kB |
| D1 retained / peak | Accounted (D1 host) | 0.56 / 0.60 MB | 5.02 / 5.42 MB |
| Worker → main transfer | **Modeled** (structured-clone payload estimate) | 6.31 MB | 13.62 MB |
| Dense qualification matrix | Not used | 0 | 0 |

Residency rules:

- Each forward range replaces the store's previous retained holding instead of adding to it.
  `computeConservativeForwardRangeBytes` bounds the whole store after the commit, so stacking one
  holding per range charged the same store up to 128 times and refused the production budget
  (`forward-reservation-refused`).
- The live store is read in place for variability. A retained snapshot would double it.
- The store, ledger and capacity lease are released before the coupled D1 job. Every exit path
  reports zero reservations, residents, retained holdings and leases (`onReleased`).
- At most one G4 producer is resident. A new update waits for the stopped one to settle before it
  reserves anything.

## Multi-room Hall (W8 workload at supported geometry)

Three 4×4 m rooms, each with a 3 m partition wall and a mirror, under a 45° sun.

- Requested 0.125 m cells exceed the 8192-leaf budget, so the receivers coarsen to 0.25 m
  (labelled `receiver-coarsened`, 4224 leaves). Patch-level Neumann-vs-identity disagreement stays
  within the 0.08 bound (patch L1 0.073).
- Per-room floor flux: 5.99, 6.09, 6.50 against the analytic 6.365 per room (room SE ≈ 0.6).
- Total time is 7.9 s per update, of which forward is 5.0 s.
- The final Grand Hall claim stays reserved for its T1/I2 prerequisites.

## Performance (all changes output-identical)

| Change | Effect | Basis |
| --- | --- | --- |
| IID key-hash streaming fast path | Paired AB/BA, n = 8: saving 530.9 ms per 20,000 draws; bootstrap 95% [524.7, 538.3], t 95% [522.1, 539.8], worst pair 521.7 ms. **Confirmed improvement** | Identical draws (`identicalOutput: true`), plus a differential test against `referenceDraw` |
| Exact box rejection in footprint and RHS overlaps | Skips exact polygon clipping for cells whose bounding boxes are disjoint (RHS 309 ms on the fine Cabinet) | Output-identical tests |
| Exact half-open rect union in the planar resolver (`mergeRects`) | Forward ≈ 2.7 → 0.18 ms per root at 0.125 m | Profiled; Hall: 4224 leaf rects → 45 resolver rects |
| Memoised plan-key element in the closed-root digest | Hall forward ≈ 25 s → 5.0 s (the 58 kB plan key was re-encoded per root) | Byte-identical (`joinCanonicalTuple` test); same Hall fluxes |

**Confirmed regression, not adopted:** Owen RQMC (5c H5).
**Inconclusive, not adopted:** Sinkhorn 1-hop versus Neumann (5c).

## Lifecycle and W8 results

Production client, real scene-host endpoint and production binding. Payloads are encoded and
decoded as across the worker boundary.

| Step | Binding |
| --- | --- |
| First update | valid |
| Orbit 24 frames and resize | 0 solves started |
| Second source added | valid |
| Second source gain | valid |
| Source hidden | valid |
| Source reborn | valid |
| Albedo-only edit | valid |
| Mirror made rough (S changes, no caster) | absent (`no-g4`) |
| Undo | valid |
| Redo | absent |
| Undo again (ABA) | valid |
| Accepted-geometry epoch | valid |
| Worker crash | invalid until D1 resettles, then valid |
| Rapid edits | stale results rejected, one install |
| Disposal mid-run | everything released |

**Integration gate:** all criteria met.

| Counter | Value |
| --- | ---: |
| Stale installs | 0 |
| Wrong-epoch frames | 0 |
| Ghost frames | 0 |
| Motion-triggered solves | 0 |
| Worker residency peak | 1 |
| Worker residency after disposal | 0 |
| Coordinator active tokens | 0 |
| Binding residency after release | 0 / 0 |
| Stale results rejected | 4 |
| Superseded updates | 1 (D1 resettle) |

**Defect found and fixed.** A source, gain or albedo edit left the binding `invalid`
(`spectrum-changed`) for good. The controller stamped `sceneRevision` with the optics capture key,
which excludes sources and the response table. The binding therefore read a new update as an edit
under the old revision and failed closed. The revision is now the update's whole key. A
regression test fails on the old behavior.

**Producer tests cover:**

- cancellation at every phase boundary, with release on each exit
- the D1 restore after a cancelled coupled job
- obsolete-acceptance supersession before any reservation
- a constrained budget, withheld with reason `forward-reservation-refused` and fully released
- cold replay, bit-identical, with reseeding on a new epoch
- two-source transport with per-source variability

## Acceptance status, deviations and blockers

- **Isolated CPU/contract integration readiness:** met in the in-process worker harness (zero stale
  installs, leaked leases, motion-triggered solves and wrong-epoch light). U9/U11 device evidence
  closure and live Stage/Preview runtime qualification are explicitly deferred to Stage 6b.
- **Adoption gate:** applied to the one new performance mechanism (confirmed). No producer law
  was activated without qualification, and no guard was weakened.
- **Deviation A8 (gain relighting).** A gain-only edit re-traces the update. It does not rescale a
  retained store. The result is correct and labelled, but it costs a full update (about 4.3 s on
  the Cabinet). Retaining the store between updates is a residency decision for 6b, against the
  128 MiB ceiling.
- **Deviation W8 coverage.** IOR, absorption and dielectric fog edits are not reachable while
  dielectric casters are withheld. Weather and remote blockers reach G4 only through D1's
  settled source key. Alpha asset arrival, Save, Escape and scrub are not separately exercised.
  Stage and Preview (I2) are not booted here; Stage 6b now requires WebGPU only.
- **Owner decision needed: dielectric casters.** Activating them needs a qualified D1
  ordinary/specular partition. Until then they stay withheld.
- **Coverage gap: studio and non-geographic scenes.** With no settled D1 there is no caustic.
  The gap is labelled, not hidden.

## Stage 6b handoff

1. Live Stage and Preview on verified WebGPU with the production canvases booted (I2), and
   visual acceptance against the owner's target. WebGL2 is superseded for G4.
2. Measured device capacity (U9) and scheduling (U11) on live target devices, including the Hall's
   7.9 s update and shared worker-wide capacity plumbing.
3. A8 retained-store rescale without re-trace, or an explicit residency decision against it.
4. The dielectric ordinary/specular partition (owner decision), then dielectric casters.
5. Studio/no-D1 coverage.
6. The controller recomputes `participants`/`transportShading` on each `read()`, duplicating the
   stage's own per-frame work. Cache it by epoch.
7. Grand Hall scale under its T1/I2 prerequisites.
