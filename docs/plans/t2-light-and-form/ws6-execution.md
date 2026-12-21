# WS6-correct · Execution, retention and capacity

Part of the [implementation plan](./ws6-correct.md). Production paths are under
`apps/editor/src/lib/render/`. Preserve [WS3](../../qa/g4-stage-6b/ws3-evidence.md),
[WS4a](../../qa/g4-stage-6b/ws4a-evidence.md), [WS4b](../../qa/g4-stage-6b/ws4b-evidence.md),
[WS5](../../qa/g4-stage-6b/ws5/README.md) and [WS2](../../qa/g4-stage-6b/ws2-evidence.md).
The merged code at b081f59ea governs over historical PR status lines.

## 1 · Extend the raw store without retaining every root

The current `g4/forward-executor.ts` bound includes 544 bytes per prior store root
(1,088 MiB at 2²¹ roots), plus staging proportional to prior roots.
`measure-store.ts` retains a launch-key set, `measure-stage.ts` scans committed intervals
and retains per-root digests. The successful small-update path cannot simply be looped.
Use a registered **ordered prefix** option in the same `RawMeasureStore` with the existing
range reservation, completeness, prepared delta, ownership right and snapshot checks.
Keep arbitrary-order mode and its refusal suite unchanged.

- Only admit one immutable IID plan and one sequence per (measurement epoch, source,
  replicate), beginning at ordinal zero with known terminal count. Use canonical 256-root
  commits (shorter final range only). Milestone counts are divisible by 256 per replicate.
  Cursor micro-batches of 1–16 roots may yield within this reservation. Stream prepared
  root deltas into a private copy of touched sums, never retain 256 full histories. Check
  cancellation before commit. Apply touched changes without exposing an intermediate
  reader. Use paged copy-on-write and one validated directory swap if application itself
  needs yields. No checkpoint inside ownership-right consumption plus pointer swap.
- `launchIdentityKey` in `random-coordinates.ts` is exactly measurement epoch, source,
  replicate and ordinal. Prove equality for every registered draw including release builds,
  enforce source uniqueness, sequence continuity and sorted ordinals. A per-replicate
  committed frontier then proves no duplicates without storing a Set of strings.
  Derive range summaries from frontier and fixed block size, retaining only counters and
  per-block misses/quality/omission metadata where the reader needs them. Reject gaps,
  wrong counts, partial overlap and out-of-order commits before mutation. For an exact
  prior block delivery replay its ≤256 closed roots from the frozen, live plan into
  bounded scratch and compare existing canonical root digests in order. Use the existing
  transient-right duplicate path for equality, refuse any difference. Never increment N
  twice. No fresh randomization or recursive commit during verification. Without replay
  identity fail closed. No cross-epoch deduplication or probabilistic membership test.
- Accumulate in source, replicate, ordinal, event and lane order, FP64 as in
  `stageReplicateTransition`. For each touched leaf **and domain**, form one vector
  per root, then add its vector and packed upper outer product. Absent roots contribute
  zeros to numerators and one to the source denominator. Include domain correlations
  directly, never sum leaf variances. Keep `measure-types.ts` reader, sequence and
  replay semantics. Add a sealed prefix reader with lazy interval iteration. Do not call
  `buildCommittedCounts` across every range for each cell. Bind checks and reader caches
  to store generation. Maintain O(1) frontier counts in the executor memory path.
- The general replacement holding in `forward-executor.ts` remains one per store.
  Supply the packed bound below only when the registered compact store and cursor
  actually own the bytes. The G4 ownership ledger checks range rights and allocation
  **within** the WS5 reservation. Never fund it from another CPU allowance. Include
  `forward-transport.ts` traversal, real plan strings, coordinate caches, prepared
  deltas, ledger maps and validation scratch. A byte reduction requires a heap and
  lifetime witness, never just a smaller constant.
- In `receiver-bridge.ts` and `receiver-reconstruction.ts` split the cooperative
  raw reader into index/ID ordering, source-replicate read, basis and covariance
  projection, scaling verification and sealing. Extend `measure-read.ts` and
  `measure-uncertainty.ts` down to one domain, one lane pair and one replicate per
  cursor advance. Stable block merge sorting, original code-unit order, same reduction
  order, no partial output. Pin the synchronous reader as the `Object.is` differential
  oracle on complete fixtures, including refusal, counts, signs, ordering and invalid
  inputs. Compare raw values separately from new partition IDs on changed meshes.

## 4 · Reuse and relighting

Keep `g4/lifecycle-dependencies.ts` verification, including refusal proofs, explicit
route, capture loss and ABA. Add D1 **physical** operator and patch-set revisions
(excluding caustic RHS, settle serial and pages), support, admission, basis and policy
keys to the physical request proof. Include accepted optical epoch in all applicable
keys. Add an immutable realization proof to the worker outcome for the *chosen*
topology, exact proposal/plan, committed counts, reconstruction, gain vector and
numerical policy. Do not rerun pilots to compute a lookup key. Index by the WS4b
transport context plus new invariant inputs. Validate the stored realization on lookup
and compare requested minimum counts elementwise. A changed policy cannot alias
a previous configuration. Missing or forged descriptors invalidate.

`receiver-geometry-cache.ts` keeps one structural entry per scene including the WS4a
epoch, digest, patch size and build budget, augmented by coverage/contact and chart
recipe. A field-specific topology is immutable, pinned with the realization and shared
by equal proof only. `relightable-store.ts` retains FP64 `valuesBase`, `densityBase`,
original base factors, support and operator identity. Keep `relightSourceDescriptorsFromAdmitted`
after admission, excluding duplicate losers and withheld candidates. Keep
`classifyRetainedGains`, including 1e−6 relative and 1e−12 absolute tolerance, zero base
and residual normalization. WS8 must prove proportionality in its full source basis
and unchanged conditional wavelength law before reuse. A change of stored gain itself
is still a transport change.

1. Rank top K (initially four) by captured flux luminance per WS4b then source ID,
   using WS8's linear observer Y for spectral ranking. Keep membership fixed until
   new capture. Store one ordered residual sum for remaining sources, with residual
   relative gains exactly one. Preserve per-source metadata and statistics even there.
   A hidden positive-base channel remains sampled and reactivates. Zero-at-capture
   activation, missing or evicted source, residual gain outside tolerance, changed
   chromaticity or support replays. Keep top-K fields pinned through swaps.
2. Preserve existing integrated statistics and full within-root covariance. Add
   linear replicate summaries for all reported fixed functionals, including footprint,
   patch and registered cell probes, and source-level pilot coverage/variance summaries.
   Use the same pooled R operator on each replicate, streaming one replicate at a time.
   For independent source strata add variances scaled by gain². For shared draws retain
   paired replicate vectors and recompute joint covariance from them, with gain scaling
   once. Nonlinear, selected-location or coupled observables needing more than these
   summaries require exact replay or full independent runs. Never infer their intervals
   from three RGB moments or summing cell SEs.
3. For frozen gain reuse call `recombineRetainedField` in captured order using **relative**
   multipliers on already captured factors. Recompute flux, uncertainty, response,
   projection, restriction and D1 solve from that linear result. No root or reconstruction
   work for the swap. Require bit parity with replay of the same frozen arithmetic
   including residual grouping. An ungrouped sum or a fresh PCG solve has a roundoff
   comparison, not that bit guarantee.
4. Re-evaluate the frozen pilot objectives and masks with new gains. Keep for each
   source the OR of unresolved flags, rejected split IDs with per-lane contrast and
   regional variance/scale inputs. A newly positive source with unresolved flags,
   any positive-weight rejected strong request, a new pilot target exceeding retained
   counts, or missing diagnostics triggers a **separate** idle design after the exact
   `refining` swap. A gain exposing a previously negligible chart is tested on its own
   source objectives as well as the mixture. For that test use its current nonzero gain
   and zero the other gains. If an objective cannot be regenerated from summaries,
   rerun pilots. Do not rerank by measured production noise to choose counts. One
   redesign per accepted edit, then settled or limited. No repeated automatic retrace
   after a known refusal. All-zero gains give a valid zero only for proven zero inputs.

| Change | Keep with proof | Required action |
| --- | --- | --- |
| Camera, grade, surface, display layout or page residency | Physical results, observations, guide, geometry | Rebind matching readback or rebuild WS2 bank only. During D1 transition suppress presentation and cancel obsolete work. Same physical return reuses. |
| D1 patch or physical operator, route | Same geometry if its own key matches, incident values only if support, classification, capture and span still match | Reclip and re-restrict on patch change, solve on operator change. Route or support change replays. Studio keeps explicit first response, zero bounce and unqualified closure. |
| Geometry, transform, asset/alpha arrival, contact, remote blocker, capture loss | Nothing requiring previous epoch | Eager invalidate, detach on first affected draw, rebuild coverage and transport. No ABA resurrection. |
| Material, IOR, wetness, absorption, scattering, shadow, emission shape, spectrum, weather, fog, sky/time or admitted set | Structural data only if its complete key matches | Broad transport replay. Receiver coefficient-only edits may reuse incident data only with explicit unchanged transport, geometry and complete response-span proof. Default to replay. |
| Radiometric gain only | Frozen channels and masks as above | Recombine then recheck resolution. Any WS4b miss replays. |
| Guide / sampling law, seed, replicate design, changed numerical policy | Geometry | New plan, fresh measurement. Rebuilding an identical immutable guide is replay only. |
| Same plan, higher sample request | Raw frontier if still live and within declared target | Append suffix, reconstruct all. Otherwise new plan. Equal/lower minimum returns stored actual counts and operator. Explicit comparison at smaller N needs its true prefix. |
| Bandwidth, solver or barrier weights only | Raw data on identical domain and histories | Reconstruct every source and replicate again or replay. Never scale an old solution to a new R. |
| Split, merge or new fragment IDs | Base geometry, physical path descriptors if unchanged | Default fresh denominator and new estimation epoch. For exact replay retain original randomness, launch PDFs, geometry and support resolver, replay each root to physical events, readdress under the new partition, regroup per root. Recheck counts, ledgers and mass. |
| Pressure, loss, eviction, supersession | Only live verified and leased data | Roll back incomplete work. Exact replay if complete recipe survives, otherwise cold restart under the ladder. |

No unbounded photon log. `receiver-rebin.ts` and `receiver-replay.ts` remain controls
for event replay, exact finer sufficient sums and mass-only counterexamples. Leaf
second moments cannot reconstruct parent cross-products or locate children. Only
accept lossless remap with identical support and complete per-root or required joint
replicate statistics. Replaying to a different domain must use the **original**
coordinate key and a separate destination partition proof. If the producer cannot
separate these, use the selected fresh-epoch path. No transfer of N on interpolation.

## 1–5 · Phase admission

One per-Canvas `optics/capacity.ts` authority, `CausticCapacitySync` mirroring and
`admitTimeline` before dispatch. Preflight the worst concurrent live set per phase.
Use checked integer products, reject overflow and device array limits. Reserve the
trace and base first. Dry-count refinement closures under a reserved planning arena.
Call `admitAdaptiveRefinementIncrement` for **additional** simultaneous bytes before
materialization. On denial discard the proposed batch, use the largest admitted
balanced prefix with `receiver-coarsened` and deficit, or stay on base. Do not
reallocate against a stale estimate. Advance and check every phase, `trueUp` the
entire remaining phase table, release unused increments. Never use a failed post-hoc
commit as advance permission.

| Phase | Simultaneous owners beyond existing structural scene and current D1/G3 reservations |
| --- | --- |
| Base / discovery | Old compatible committed generation, pinned structural geometry or cache build, pilot summaries, launch scratch, guide, bounds and pilot sort space |
| Split / construction | Old generation, pilot buffers, proposals, hierarchy, accepted and proposed fragment and face records, polygon clip, index sort, overlap CSR and closure scratch |
| Trace / suspend | Frozen geometry/topology, guide, raw prefix, replay metadata, reserved staging and delta, paused cursor including any live worker queues |
| Read / solve | Raw prefix, graph, one PCG workspace, one source/replicate scratch, new linear result, statistical summaries, overlaps, D1 RHS resident and coupled solve with prior compatible generation |
| Promotion | Old and new generations, leased shared arrays once, transfer staging, receiving buffers, WS2 bank, live G3 pins and GPU uploads. Retain prefix only if another milestone is due. |
| Settled | Committed result and pins. Unpinned relight and geometry are reproducible caches. Drop guide if deterministic replay identity is recoverable or explicitly lose replay. |

**Numeric layout.** Use transferable-safe typed arenas in the worker, separate immutable
blocks by lifetime. L terminal fragments, H hierarchy records, F subfaces, A overlaps,
V polygon vertices, D active linear dimensions, S sources, R replicates, P registered
functionals of D components, B=min(K,S)+one if S>K. D is the actual WS8 layout.
For different functional widths replace P×D with their sum. Reserve full capacities,
including any unused slots. Concrete starting strides in bytes follow. Auxiliary
indices or a wider layout add their actual bytes.

- L×96 (eight 32-bit references/flags and eight doubles for bounds, centroid, area
  and projected scale), H×32 (tile links, depth and index), F×40 (two indices,
  common length, both distances, metric distance), V×16, A×16 + 4(L+1).
  Charge dictionary IDs, chart/patch bindings, source triangles, face endpoints
  if stored, root/child and per-tile fragment indices, coverage/error metadata,
  component lists, CSR transposes and resolver separately. A packed reader is
  authoritative for this worker path. Expose indexed access to existing functions,
  no duplicate object mesh for G3 or Q queries. Keep registration and schema validation.
- Per source and replicate raw FP64 bytes are
  `8(L + domains)(D + D(D+1)/2)`. The old report's `2D` is insufficient.
  Charge domain and leaf counters, pilot objectives, raw range summary
  (32 bytes per block including omission/status and count), acquired rights, source
  and plan identities separately. Streaming scratch starts with two 256×32-byte
  index buffers plus actual staged pages and **one complete maximum root** including
  all bounded histories, lanes and traversal scratch. Use existing history/closed
  root bound terms plus measured descriptor bytes. Bound staged pages by all pages
  of the active replicate if necessary. No unsupported fan-out.
- Field and statistics start at `8LD(2B+1)+8SRD(P+1)`. Also charge covariance,
  source statistics, rejected votes, counters and retained metadata. Preserve
  all S inputs until attribution and residual aggregation finish, streaming
  sequentially where possible. Graph arrays 16(L+F), solver 11×8L, radii 8L,
  Dijkstra heap 8L. Include bridge/permutation scratch and graph construction.
- Use the [guide cost](./ws6-guiding.md#bounded-work-and-acceptance). For each active
  pilot lane/scale reserve 112 bytes per occupied A/B bin (12 doubles plus key
  and flags), two 32-byte sort arrays per event and role. Bound records by launched
  roots × eligible events per closed root. For memory pressure stream predeclared
  address-prefix partitions, rerunning the **same** pilots for each partition,
  with no added N. No sampling-based pruning. Count those replays in work and
  stop limited if planning cannot fit. Charge separate first/second moments and
  immutable vote records. Reserve edge sort buffers at 2×32 bytes per input edge
  plus clipped segment count, heap and temporary geometry via count then fill.
  No assumption that V, A or F is constant per tile. Cap each paged allocation by
  the admitted phase remainder. Reserve the next page before growth or stop.
- Treat `arenas.mjs` as a numeric payload test. Its flat rectangular example excludes
  descriptor and object overhead and several auxiliary arrays. Count each distinct
  backing buffer once by allocation identity, including views into larger buffers.
  Charge JS objects by the calibrated WS5 shape model plus separately measured
  high-water residual. Start with 1.35× G4 model and 2× D1. These multipliers
  are **not hard bounds**. Use declared maximum live counts and per-type maximum
  encoded lengths, charge full packed backing lengths, preallocate bounded pools
  and refuse uncapped builders. At calibration increase the JS factor to at least
  1.15× the largest measured actual/model ratio per shape if larger. Any undercharge
  fails calibration. Count GPU pages at allocated format, alignment and mip extents.
  Report GC/driver amplification separately.

**Accounting complexity.** Replace repeated recursive `plainDataAccountedBytes`
in `computeOutcomeBytes`, `exactSharedFieldBytes` and `retain` for new data with
immutable block manifests constructed cooperatively at seal. Each block has a
verified unique owner, byte count, generation and lease. Pin shared blocks through
handoff and charge once. Build disjoint wrapper totals with the cooperative walker
once, memoized only on immutable sealed identities. Keep inclusion-exclusion as a
test oracle. Avoid per-frame walks, full-field stringify, per-cell plan expansion,
per-root interval scans and O(L²) domain validation. Verify bytes against heap
snapshots and time manifests and pin changes as their own phases. Shared totals
must reconcile when a cache evicts or a pin fails.

With U input edges including cuts, I intersection pieces and Q pilot records, stable
sweep sorting costs O((U+I) log(U+I)) including output sorting. Use integer edge buckets
and same-chart interval sweeps, BVH/triangle point location plus O(depth) descent.
Report candidate pairs actually visited, including possible quadratic geometric output.
Per pilot depth O(Q log Q) with sorted root groups. Closure work is bounded by admitted
queue operations and touched edges, heap O(log candidates) per change. Reconstruction
O(SD(R+1) × iterations × (L+F)) per milestone, plus O(A) per scalar restriction
and existing D1 solve. No dense smoothing matrix. Retained growth for a fixed
domain is bounded by arena capacities and O(Σ Nᵢ/256) block metadata through settle.
Release that metadata with the active store.

## 5 · One worker, one commit

- Replace `caustic-controller.ts:start`'s two full requests with the same
  `client.caustic` request per milestone carrying expected continuation ID,
  physical key and next step. Extend the bounded scene job codec and reply in place.
  `optics/scene-host.ts` owns at most one continuation under the existing scene
  and `causticRunning` token. Persist only the current admitted design and sealed
  prefix between jobs. Use Stage 2c normalization and epoch machinery. Do not run
  `produceCausticProgressive` as a nested loop, create another worker or start a
  separate progressive session with its own capacity. One-shot callers invoke the
  same kernel. Accept only the next step of the same live capability. Release on
  cancel/dispose/abandon, explicit final seal or supersession. A cancelled mutable
  prefix is discarded, never partially consumed.
- WS5 rank 5a for first valid and gain swap, 5b for all pilots/refinement after
  it, same 2:1 G3:G4 quanta, ageing floors 4.5/5.75 at 500 ms, one suspended
  heavy job. Give a waiting G3 tile its scheduled interval between promotions.
  Pause launches during navigation and the 150 ms cooldown. Continue to display
  valid world light. No camera-triggered resampling. Use `SliceClock` at 3 ms
  producer soft (8 ms outer), watchdog 16 ms and MessageChannel. Check deadline
  and abort every micro-batch. Start at one root, double up to 16 below 1 ms,
  halve above 2 ms. Within a root check each bounce, every 32 boxes and every
  64 traversal/clip items. Expose cursors for long traversal, sorting, plan
  validation, PCG, conflict replay, reductions, packing, runtime creation and
  accounting. Start at 64 elements or one row, subdivide long rows, halve on
  >2 ms down to one. Page allocation and copying in ≤256 KiB units. Pace uploads
  at WS5's 4 MiB/frame. No unsliced final verification or hidden allocation.
- Before the producer's current `finally` releases scratch, transfer sealed block
  leases to the candidate. Use timeline `commit` for the final class or an atomic
  split/reclassification **inside OpticalCapacity** preserving total live charge.
  Avoid both the current scratch-to-install gap and a second reservation for the
  same data. Precompute the descriptor, provider, bindings digest and reflectance
  under those leases. Verify the token, epoch, capture, exact realization, step,
  D1 serial/physical keys, bank/layout and pins again immediately before
  `installAtomic`. In the same WS3 dual-slot commit, bind the field plus coupled
  readback, RHS, source labels and generation. Pin retained entry through attach.
  If pin fails charge full private bytes before proceeding or abort. Use the WS3
  attempt/epoch/serial ID, carry realization key and prefix in its descriptor.
  Never send fields through main or mix generations in a tile.
- Detach incompatible light on the commit frame. Same-key promotion must prepare
  WS2 navigation and the coupled bank before switching visible consumers. Extend
  the existing install transaction to stage the candidate slot while prior
  references drain. Allow WS2 to prepare by candidate ID only under its token.
  Make candidate eligible for G3 only at the matching frame latch. Retire old
  tile accumulations and acknowledge release before another promotion. At most
  two slots, never a crossfade. On stale reply or failed staging discard candidate
  and pins, retain only a verified compatible incumbent, otherwise ordinary or
  WS1 labelled fallback. Never present new D1 with old Q. Fault-inject between
  worker prepare, main receipt, upload, latch and release.
- Use WS5 dry-run GreedyDual-Size, 30 s half-life, no leased eviction. Start with
  C14 L0–L6. Evict reproducible data, defer nonessential work, serialize phases
  (FP32 only after independent qualification), cap refinement, use coarse D1/base
  G4, then withhold. Missing optional retention loses exact reuse, never a source.
  C15 triggers remain admission deficit after L5, nonconvergence/law failure,
  worker/device loss, or five presentation samples above 24 ms in 2 s after L5.
  No runtime OS-pressure or oracle L1 proxy. Release job arenas by group on
  cancellation, O(1) root-pointer rollback with charged deferred reclamation.
  Record time until actual scratch release. Restart worker once at one lower
  rung from accepted manifest, then wait for key change or explicit retry.
  Preserve WS4a studio refusal and capture handling. Verify recovery from fresh
  accepted state, including all counters and late handles.

## 6 · Marginal value and device lock

Extend `apps/editor/tests/e2e/g4-stage-6b-ws5/value-curves.ts` and its mounted harness.
Do not treat the old 306.8 MiB minimum (including a projected two-focus reserve),
1,200 MiB maximum or 320/96/384 CPU/GPU/unified MiB operating point as qualification.
Keep provisional status, historical 128/64 comparison and downward-only sub-floor guard.

1. Collect per-stage ledger deltas, aliases, high water, scratch lifetime, receiver
   build and query cost, wasted roots, pilot cost, time to first and final light,
   uploads, GC and paired queue/G3 delay on Cabinet, Hall, Grand Hall with mirror
   and lens, and exhibition. Remove duplication first. Track separate CPU, GPU,
   joint and time-overlap peaks. Use actual measured phase maxima, not their sum.
2. Along the spatial sweep measure each increment's worst-phase flux, peak, width,
   centroid and L1 distance to tolerance, uncertainty and bias, milliseconds, and
   extra resident **and** peak MiB. Hold other knobs fixed. Repeat for roots at
   each doubling, R8/16 at equal N, K=0,1,2,4,8 up to active source count (0 is
   cold control), geometry cached/cold and D1 coarse/fine pages. Re-evaluate the
   selected combination together. Record paired 95% deltas divided by positive
   marginal peak MiB, also per resident MiB. If peak is unchanged report the
   raw delta and zero cost rather than divide by zero. Use the same seeds inside
   pairs and independent pairs, 8 balanced pairs minimum.
3. Mandatory minima first, per scene. Among feasible optional increments, rank
   by lower 95% saving in the affected normalized metric per added joint peak MiB.
   Use the largest affected error/tolerance ratio for accuracy, SE/target for
   sampling, gain/update latency divided by cold latency for reuse and display
   NRMS/gate for pages. Average equally over the four scenes. Count a zero-cost
   positive improvement first. Exclude any gate regression or uncompensated
   worst-case regression. Tie by smaller peak, then stable option ID. Stop at
   nonpositive lower saving or the envelope. Refresh marginal curves after each
   interacting choice. Derive degradation in reverse value order. Preserve C15.
4. Only in an exclusive physical slot, follow [§5.4](./g4-stage-6b.md#54-capacity-selection-protocol)
   verbatim. Verify clean source, actual 16 GB base Apple M2 and initialized WebGPU,
   quiet thermals, renderer/GPU footprint and vmmap, memory_pressure and vm_stat,
   GC and worker trace in separate diagnostic repeats. Interleave G4-off controls.
   Run 64 MiB steps from the lowest viable step to the first target breach, WARN,
   sustained swap or loss. Measure baseline, GC headroom, one-sided 95% margin
   and p95 observed/ledger amplification α for each domain. Compute
   `Bmax=((1−m)(knee−baseline)−GC−margin95)/α`, starting m=.25. Use
   `Bmin=1.15 × largest mandatory peak`. Round selected caps down to 32 MiB,
   recheck each minimum and UMA sum on all journeys. No observed knee or missing
   process/target evidence leaves the lock open. If infeasible compact and retest
   before escalation. No higher tier extrapolation. Record measured values,
   sensitivity and limitations in the ADR at lock.
