# G4 Stage 6b · WS3 resident generation and publication

**Status: WS3 implemented on branch `feat/g4-stage-6b-ws3-resident-generation`. It is not merged
and does not claim Stage 6b closure. WS2, WS4, WS5, WS6 and WS8 are not implemented here.**

This record covers the WS3 scope in the [Stage 6b design](../../plans/t2-light-and-form/g4-stage-6b.md):
worker-resident caustic generations referenced by ID, memoized publication and shading, and no
per-tile field round trip. It preserves the existing transport mathematics, publication identity,
epoch checks, cancellation and Stage/Preview isolation. It does not change reconstruction
mathematics, calibration, reference estimators or caster admission.

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Class | Production-path worker-boundary evidence, not class D (physical M2) and not a booted-browser class P run. |
| Driver | `apps/editor/tests/e2e/g4-stage-6b/ws3-evidence.ts` through `apps/editor/tests/lib/render/g4/stage-6b-ws3-evidence.ts`. |
| Boundary | Real production optical client, coordinator, scene host, caustic controller, publication binding, trace host and shared shading memo in the in-process worker harness. Each request and response page is encoded and decoded through the bounded payload codec (`encodePackedPayload` / `decodePayload`). |
| Fixture | `stage-6a-worker-harness` two-surface scene (floor and mirror), small budget: 2 replicates × 128 roots, 0.25 m cells, 256 roots, 528 receiver leaves. |
| Hardware qualification | **Not run.** WS6-measure holds exclusive M2 access; no hardware-sensitive run was started concurrently. No frame-time, device-memory or M2 adoption claim is made. |
| Record | `docs/qa/g4-stage-6b/evidence/ws3-production-path.json` (generated 2026-12-19T19:49:49.710Z from clean commit `b549f5a6332cf341c9f91ff33e5707290cf6e22f`, branch `feat/g4-stage-6b-ws3-resident-generation`). |

The fixture is a diagnostic worker-path scene, not the exhibition World. Its trace passes report
`refused-path`/`qualified-false` from the local fixture and `g4-caustic-composed` on the resolved
resident publication; they are not visual or M2 qualification evidence. Publication correctness
for the resident reference is checked by the unit suite against the inline witness trace
(bit-identical combined channels, max difference 0) and against the no-G4 baseline after release.

## Implementation decisions

- **Worker ownership.** The scene host owns one `createCausticGenerationStore()`. Installing a
  published caustic outcome keeps the full candidate (field, mesh, bindings, readback) in the
  worker, creates a fresh generation ID, keys it to the accepted epoch and installs the runtime
  once. The worker→main caustic outcome carries a `CausticGenerationDescriptor` (ID, epoch key,
  patch digest, resident byte estimate, readback summary, reflectance and provider availability)
  plus the existing small outcome metadata (`identity`, `casterKey`, `maxCasterRoughness` and the
  producer `report`). Reflectance is carried once on the descriptor, not duplicated at the top
  level. No field, mesh or binding buffers cross to main.
- **Generation-ID trace references.** Main builds a `CausticResidentPublication` whose `trace` is a
  `CausticTraceReference` (generation ID, epoch key, publication version, identity, reflectance,
  response bank and optional U-store metadata). The worker `TraceHost` resolves the reference
  against the store before composing tiles. Inline `CausticTraceInput` remains supported for the
  existing witness and qualification paths.
- **Explicit lifetime.** A generation is released when a new caustic job starts, when a worker
  snapshot commits, when the controller sends its `g4-caustic-generation` release recipe
  (supersession, unsettled/withheld outcome or disposal), when a cancelled completed delivery
  is refused by the client, and when the worker store disposes. Generation IDs include a
  per-store attempt token so a stale reference from a crashed/restarted worker cannot match a
  fresh generation 1 on the same epoch (ABA). Releasing drops the entry, invalidates cached
  runtimes and the worker drops its resident byte charge; the main publication binding clears
  its shared capacity lease on release or the next binding update. Late or obsolete outcomes
  cannot install: the worker guards install epoch and identity, the client releases discarded
  resident outcomes, and the controller liveness token fails closed. Resolved liveness is
  re-checked across cooperative yields and pass boundaries, so release during a multi-pass trace
  aborts it before a later pass can mix generations. `binding.current()` re-checks installed
  liveness before the next reconciliation. Worker realm/snapshot loss (`client.residencyKey()`)
  invalidates controller `current` on the next read, releases the capacity lease and starts
  on-demand regeneration; repeated reads while a bounded worker stays passive do not start a job
  per frame. Logical invalidation (`releasedGenerations`) is tracked separately from worker
  acknowledgement (`acknowledgedReleases`, `releaseFailures`, `pendingReleases`, `releaseRequests`,
  `releaseAttempts`); unacknowledged release IDs are queued and retried on controller reads once
  transport is ready.
- **Publication memoization.** The publication binding memoizes the built table by request,
  generation, view and presentation identity (including `identity.spectralFirst`). The key is a
  non-stringifying digest over the presentation identity and resident descriptor/readback/
  reflectance fields read by the publication builder; inline witness candidates are keyed by
  object identity plus summary fields. In-place mutations of identity, reflectance, response
  cells or descriptor fields invalidate exactly without per-frame `JSON.stringify` allocations on
  hits; `publish(null)` clears the memo with the layer. Reuse re-checks candidate liveness first,
  so a released generation cannot reuse a cached qualified publication. The resident publication
  charges the shared optical capacity ledger with the descriptor resident bytes.
- **Shared shading memoization.** `createTransportShadingMemo()` keys on the roots revision and
  all shading-input material revisions, plus the D1 serial and reflectance. Hits reuse lookup
  maps/sets and a non-stringifying per-material digest instead of per-material JSON strings. The
  controller and the G3 stage share one memo in `world-skylight.svelte.ts`; edits invalidate by
  key change. Stats are exposed on the controller (`shadingMemo`) and G3 stage (`shadingMemo`).
- **Transfer instrumentation.** WS0 per-producer transfer counters now include DEV-only JSON-schema
  UTF-8 byte counts (`requestSchemaBytes`, `responseSchemaBytes`) beside the binary page bytes
  (`requestBytes`, `responseBytes`). This makes descriptor and reference transfers visible when
  they carry no binary buffers; production builds keep only the binary counters and do not
  serialize payloads. Descriptor schema size varies by a few bytes between runs (dynamic
  provenance/readback content); the recorded run is quoted above.

## Measured results

### Production worker boundary (two-surface fixture)

| Measurement | Value |
| --- | --- |
| Resident generation | `g4g/0569ca03/world:1:0:0:0/1` (per-store attempt token + epoch + serial), resident ledger charge 2,894,998 bytes (existing publication byte estimator), field bytes 76,032, 528 receiver leaves. |
| Caustic outcome reply (`g4-caustic`) | 1 request: 940 request schema bytes total. 1 response page: 0 binary bytes, 9,964 schema bytes total. The descriptor is 9,964 wire bytes against 2,894,998 resident bytes (0.34%); reflectance appears once on the descriptor. |
| Four tile trace requests (`g3-trace`) | 4 requests, 0 binary request bytes, 19,088 schema bytes total (4,772 bytes per tile average). 4 response pages, 193,536 binary bytes and 9,617 schema bytes for the returned radiance/pass output. |
| Worker resolution over four tiles | `resolverCalls = 4`, `resolverHits = 4`, `resolverRejections = 0`, `runtimeBuilds = 1`, `runtimeReuses = 4`; the publication payload stayed in the worker. |
| Repeated presentation frames | 12 frames: publication builds +0, publication reuses +12; shading builds +0, shading reuses +12; caustic requests +0. |
| First publication | `published = 1`, `generationId` matches the trace reference, publication builds 1, controller shading memo builds 1 (memo key `6a4d0bd9b4b4fb6d`). |
| Supersession lifecycle | Non-caster roughness edit (0.6 on the mirror) withheld the publication (`absent`), sent 1 release request (`releaseAttempts = 1`), logically released 1 generation and received 1 worker acknowledgement (`acknowledgedReleases = 1`, `releaseFailures = 0`, `pendingReleases = 0`); worker recorded `installed` then `released` (`controller-release`) with `resident = 0`, `residentBytes = 0`. |
| Obsolete reference | After release, the old reference traced fail-closed with labels `g4-generation-unavailable` and `g4:generation-not-resident`; output radiance was byte-identical in value to the no-G4 baseline (`radianceEqualsNoG4Baseline: true`). |

### Witness encoded payload comparison (Cabinet witness)

`encodePackedPayload` on the existing Stage 3c inline trace versus the resident reference:

| Payload | Binary bytes | Schema bytes | Total bytes |
| --- | --- | --- | --- |
| Inline trace (old per-tile field) | 6,296 | 92,543 | 98,839 |
| Resident reference | 0 | 3,529 | 3,529 |

The reference is 28.0× smaller (95,310 fewer bytes per tile). The descriptor's resident estimate
for that witness is 171,544 bytes. This measures the payload format change on an existing witness;
the production worker-boundary run above measures the live counters on the fixture.

## Lifecycle and correctness checks

The focused test suites cover:

- worker-resident install, descriptor publication (descriptor plus small existing outcome
  metadata, reflectance carried once), reference encoding with zero binary buffers, store
  resolution, runtime reuse and `resolverHits` accounting on runtime-variant cache misses;
- inline versus resident trace-host parity through the real `TraceHost` (identical qualified
  pixels, additive error ≤ 1e−12, combined-channel maximum difference 0);
- mid-tile generation release during a multi-pass trace: pass 1 publishes valid G4, release
  aborts the trace (no final pass), so no post-release fallback retainedQ mixes into output;
- release invalidation of store entries and built runtime providers, obsolete-reference
  fail-closed tracing equal to the no-G4 baseline;
- stale epoch and identity rejection, worker-restart attempt-token ABA rejection (same epoch
  and identity), supersession release and disposal release in the store;
- publication binding memoization (1 build, 3 reuses), fail-closed reuse after release,
  `binding.current()` fail-closed immediately after release before the next `publish()`, capacity
  ledger charge/release, `identity.spectralFirst` invalidation (new and in-place), `publish(null)`
  memo cleanup, non-stringifying hits with in-place reflectance/response and resident
  descriptor/readback mutations invalidating, and shared shading memo invalidation by material
  revision, D1 serial and reflectance without JSON.stringify on hits;
- production worker path: descriptor transfer and generation-ID tile traces, snapshot-commit
  release, controller-disposal release, cancellation of a completed held delivery (release
  reason `delivery-cancelled`), stale reference refusal and no generated light after release,
  worker-crash invalidation with on-demand realm regeneration and capacity-lease release,
  passive-fallback crash recovery starting only one job instead of one per frame, and failed
  release delivery (`snapshot-install-pending`) queued and retried to worker acknowledgement
  with separate logical/acknowledged telemetry;
- existing Stage 3c publication/host-stage/recovery and Stage 6a integration suites to detect
  regressions in the preserved inline path.

## Remaining limitations and downstream handoff

- **M2 hardware qualification is not run** for WS3. WS6-measure holds exclusive M2 access, and no
  concurrent hardware-sensitive measurement was started. WS5/WS7 must run the WS0 runbook with
  G4 publishing live to measure device memory, frame time, transfer timing and adoption under
  the §5.4 protocol.
- The production-path evidence uses the in-process worker harness, not booted Stage/Preview
  browsers. Live-canvas publication and visual acceptance remain WS7 (with WS1 for dielectric
  publication).
- `residentBytes` and `publicationEstimatedBytes` use the existing publication estimator for
  capacity admission. Measured phase-timeline accounting replacing modeled bytes is WS5.
- Worker generation store events (`installed`/`released`/`rejected`) are observed through
  `onCausticGeneration` in the evidence harness. Production WS0 telemetry observes controller
  generation events/stats (`published`/`released` with `generationId` and `residentBytes`,
  logical `releasedGenerations`, worker `acknowledgedReleases`, `releaseFailures`,
  `pendingReleases`, `releaseRequests`, `releaseAttempts`, `shadingMemo`) and the client's worker
  release acknowledgement; it does not forward the worker store event stream to the browser
  telemetry log.
- The trace reference still carries `responseByCell` and `uStore` when those optional WS8/U
  receiver fields are populated; they are null in the current production publication path.
  Moving them into worker generation residency is a WS5/WS8 handoff; the WS3 per-tile guarantee
  eliminates the field, mesh and bindings payload.
- `%`-scale transfer telemetry schema counts are DEV-only (as WS0 instrumentation is); production
  builds keep binary counters. Schema size is UTF-8 JSON, not structured-clone allocator overhead.
- G3 shading memoization is shared in `world-skylight.svelte.ts`; worker-resident G3 handles,
  eviction/scheduling policy and reserve-before-dispatch are WS5. Navigation consumes retained
  light (world term) still requires WS2, which can consume the resident publication by generation
  ID through this contract.
- WS8 spectral-first/dispersive defaults and WS1 dielectric caster admission are unchanged and
  must reuse the resident generation contract when they publish.
- No evaluation of M2 responsiveness, Grand Hall scale, or full exhibition visuals is claimed;
  final Stage 6b closure, register reconciliation and the independent audit remain WS7.

## Reproduction

From the repository root:

```sh
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b/ws3-evidence.ts
cd apps/editor && npx vitest run tests/lib/render/g4/stage-6b-ws3-resident-generation.test.ts tests/lib/render/g4/stage-6b-ws3-production.test.ts
cd apps/editor && npx vitest run tests/lib/render/g4/stage-3c-publication.test.ts tests/lib/render/g4/stage-3c-host-stage.test.ts tests/lib/render/g4/stage-3c-recovery.test.ts tests/lib/render/g4/stage-6a-integration.test.ts
npm run check
npm run check:docs
npm run build
npx vitest run --mode arch apps/editor/tests/arch
```
