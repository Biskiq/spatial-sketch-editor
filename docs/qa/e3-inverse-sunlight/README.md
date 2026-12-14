# E3 — Put sunlight at an authored point: qualification record

Governing section: [Observatory E3](../../plans/t2-light-and-form/observatory.md#e3--put-sunlight-at-an-authored-point).

Code: `apps/editor/src/lib/render/observatory/` (`aperture.ts`, `sunlight-binding.ts`,
`sunlight-branches.ts`, `sunlight-candidate.ts`, `sunlight-disc.ts`, `sunlight-aperture.ts`,
`sunlight-retention.ts`, `sunlight-domain.ts`, `sunlight-acceptance.ts`, `receiver.ts`, `search.ts`,
`certify.ts`, `inverse-sunlight.ts`) and the existing `createGeographicAuthoring` seam in
`apps/editor/src/lib/authoring/look/look-geographic.ts`.

Tests: `apps/editor/tests/lib/render/observatory/` and the added cases in
`apps/editor/tests/lib/authoring/look/look-authoring.test.ts` and
`packages/project-model/tests/scene-geographic-sky.test.ts`.

## Verdict

- The approved E3 operation is implemented: one bounded, transient, forward-certified inverse
  query, followed by at most one existing `scene-geographic-sky-update` write.
- Search completeness is a Lipschitz claim, not a sample claim. The sampled centre is the floored
  midpoint; the bound now uses the **farther integer endpoint**, `max(mid − lo, hi − mid)`. A
  600 s coarse interval is pruned only when its lower bound exceeds tolerance; suspect intervals
  recurse to one second. A sub-second dip is outside the declared one-second temporal resolution.
- Temporal enumeration and optical certification are separate completion statements. A complete
  search with an exhausted certification budget is `indeterminate`, never `unreachable`.
- Optical completion and optical resolution are separate statements too. `opticalComplete` says
  every branch second the temporal result selected was certified; `budgetExhausted` says the
  certification budget ran out instead; `opticalResolved` says every tested second reached a
  resolved visibility decision. A tested second whose disc stays unresolved is kept in
  `unresolved` and is never folded into a negative, so a better-ranked decided negative cannot
  hide it and produce a definitive negative result.
- Every candidate is certified with the actual `topocentricSun` direction, E1
  `worldTransmittance`/`resolveCelestialBody`, E2 `shadow` at the receiver, V1
  `queryOpticalScene` for the aperture path and each disc sample, and G1 `sampleEmitter` with a
  cone emitter. A near-threshold disc refines from the caller grid to 16² and 32², bounded at two
  refinements. Sampled-ray uncertainty and grid quadrature uncertainty are reported separately;
  an undecided threshold stays `unresolved` and is never a definitive pass.
- The aperture is the evaluated architecture: the request names a compiled `CompiledOpening`, its
  host `CompiledPhysicalWall`, the sill datum and one selected point. Identity, hosting, selected
  cross-section membership and per-path finite-opening crossing are checked. A clear V1 ray through
  another hole is not counted as passage through the authored opening. The centre tangent is the
  qualified frame only while the local tangent change over the opening is ≤ 1°; a stronger curve
  is reported as `aperture-curvature`, `approximate` and non-definitive.
- Geometric reachability, horizon, occlusion, cloud attenuation, approximation and indeterminate
  results stay separate. A missing V1 scene is `approximate`, never `certified`. An unresolved
  V1 direction, a threshold that uncertainty can flip, or an exhausted certification budget is
  never definitive.
- Transient proposals carry the accepted revision, source content identity, semantic Sky key,
  compiled opening/point key and V1 generation. Acceptance reads those identities through a live
  provider at write time and refuses a stale revision, content, Sky, aperture or optical scene
  before F.4 performs its own revision check.
- The production witness accepts an E3 proposal through `createGeographicAuthoring` and the real
  F.4 coordinator, then reads the World's own `worldEnvironmentLook`. Undo restores the exact
  baseline content identity and light; a cold validated envelope resolves the same light. No
  creator-facing UI was added.
- Natural acceptance writes only `environment.sky.instant.utcSeconds`. Artistic acceptance writes
  only `environment.artistic.sunDirection`; clearing writes that field as null. No inverse
  constraint, second planner or second environment authority is introduced.
- No creator-facing UX, camera dependency or general inverse-lighting control was added.

## What landed

| Requirement | Realization |
| --- | --- |
| Inputs and locks | `InverseSunlightRequest`: accepted `SceneGeographicSky`, fixed day / civil date / interval (≤ 366 days), evaluated aperture `{id, point, evaluated}`, optional source binding, finite receiver, authored receiver point, angular/metric tolerance, clear fraction, disc sample count and optional V1 scene. `environment: false` is refused; `civilDate: true` restricts search and acceptance. |
| Receiver geometry | `receiver.ts` admits ordered finite planes and explicit triangles, validates finite unit axes, orthogonal `u`/`v`, positive extents and a receiving-side normal. The forward beam rejects a parallel ray, negative distance, a hit outside the finite extent and a backward incidence. The miss distance is reported against the authored point. |
| Search | `search.ts` evaluates the LF4 topocentric Sun, seeds both declination crossings and daily transits, and runs deterministic branch-and-bound. `intervalAngularBounds` uses the farther endpoint of the integer interval. Branches are sorted by best error, then start/end, and carry a stable `branchKey` and rank. Adjacent seconds coalesce. Budget exhaustion is indeterminate. The public query rejects a caller rate below the proven 0.005°/s bound with `angular-rate-bound-unsafe`; the lower-level search override is qualification-only. |
| Aperture | `aperture.ts` validates the compiled opening against its host wall and selected point against the authored cross-section/profile. `apertureCrossing` intersects a receiver-to-Sun ray with that finite opening plane. Local tangent spread over the opening width is reported; above 1° the centre-frame approximation is explicitly non-definitive. No second opening representation is authored. |
| Certification | `certify.ts` reports angular error, miss/limit and projection, compiled aperture identity/point/crossing, centre-frame qualification, G1 disc fraction with visible/blocked/sampled-uncertain/quadrature uncertainty/outside-opening counts, E1 direct/effective illuminance, E2 cloud transmission, grazing sensitivity, separate causes and a definitive flag. |
| Threshold policy | The caller declares the required clear fraction (> 0). The certificate keeps two uncertainty statements: `sampledFractionLower/Upper` from unresolved V1 samples, and `quadratureUncertainty` from the grid cell floor plus coarse/fine convergence. Their combined interval is `fractionLower/Upper`; `thresholdDecision` is `pass`, `fail` or `unresolved`. A near-threshold grid refines 64 → 256 → 1,024 samples and then stops; an unresolved cap is `indeterminate`, never definitive. The default is 0.5. |
| Completion | `inverseSunlight` keeps three completion statements apart: `temporalComplete` (every integer second enumerated or pruned by proof), `opticalComplete` (every branch second the temporal result selected was certified) with `budgetExhausted` as the budget fact, and `opticalResolved` (every tested second reached a resolved visibility decision) with its `unresolved` witnesses. `sunlightOutcome` reports `bounded-search-unresolved`, `visibility-budget-exhausted` or `visibility-uncertainty` before any negative reachability status. |
| Branch representative | `sunlight-branches.ts` creates a candidate for each visible second and selects the run representative with `compareCandidates` — angular error, miss, distance from the accepted instant, then UTC — not angular error alone. |
| Binding | `sunlightProvenance` stamps `revision`, `sourceContentId`, semantic Sky key, compiled opening/point key and `OpticalScene.epoch()`. `sunlightAcceptance` calls the caller's live dependency provider at acceptance time and returns `stale-source-revision`, `stale-source-content`, `stale-sky`, `stale-aperture` or `stale-optical-scene`. |
| Outcomes | `certified`, `approximate`, `indeterminate`, `unreachable`, `occluded`, `atmospheric`, `partial-disc`, `missed-receiver`, `out-of-tolerance`, `below-horizon`, `invalid`, `artistic-pin`. Angular tolerance is reported separately from the finite-receiver metric miss. |
| Ranking and retention | Angular error, then miss distance, then distance from the accepted instant, then UTC. `retainSunlightCandidate` keeps the current branch while it remains in the new result and switches only after the branch leaves tolerance. |
| Acceptance | `sunlightAcceptance` returns one sparse patch and its field list. A non-definitive candidate is refused by default; `allowApproximate` is explicit. The authoring seam writes with the candidate's stamped revision, so F.4 itself refuses a stale write. `observatory-production-consumer.test.ts` exercises the real seam, `worldEnvironmentLook`, actual Undo and cold runtime preparation. |
| Artistic | An existing pin makes the natural search return `artistic-pin` with the pin's predicted certificate. `proposeArtisticSunlight` still runs the same evaluated aperture, V1 and disc checks. Clearing restores the Natural instant. |
| Determinism | Stable seeds, sorted intervals, stable candidate comparator and no clock. Local presentation uses the accepted fixed offset only. |

## Measured evidence

All values below come from this working copy (Darwin arm64, Node 22, Vitest 3.2.7). Search cost is
ephemeris evaluations/nodes; certification cost is certified seconds and V1 rays/triangles. The
oracle is a separate one-second forward loop over the full civil day, or ±1 day around each
seasonal branch.

| Witness | Result | Search nodes / evals | Unresolved s | Cert. seconds | V1 rays / triangles | Best angular error | Miss / limit | Disc fraction |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Narrow fixed-day branch, tolerance 0.005° | `approximate` (no scene), 1 candidate | 166 / 325 | 0 | 3 | 0 / 0 | 0° | 0 / 0.0467 m | 1 |
| Same-declination seasonal pair, tolerance 0.1° | 2 candidates, 2 dates/seasons, `complete` | 17 950 / 18 773 | 0 | 88 | 0 / 0 | 1.6 × 10⁻¹⁵° | 6.7 × 10⁻¹⁶ / 0.0460 m | 1 |
| Open wall, compiled V1 scene | `certified` | 180 / 337 | 0 | 9 | 585 / 4 752 | 0.0461° | 0.00164 / 0.1273 m | 1 |
| Shutter over the selected opening | `occluded`, 0 candidates | 180 / 337 | 0 | 9 | 585 / 4 680 | — | — | 0 |
| Clear low Sun, 0.14–0.57° | `certified`, grazing cause | 184 / 367 | 0 | 40 | 2 600 / 21 120 | — | — | 1 |
| Narrow slit, low Sun, threshold 0.2 | `certified`, partial disc | 174 / 359 | 0 | 40 | 1 240 / 10 324 | 0.0553° | 0.0546 / 0.7521 m | 31/64 = 0.484375 |
| Polar summer, local midnight boundary | `approximate` (no scene), candidate at 00:30:00 | 180 / 376 | 0 | 52 | 0 / 0 | 2.0 × 10⁻¹⁶° | 0 / 0.0458 m | 1 |
| Polar winter, same fixed target | `unreachable`, 0 branches, `complete` | — | 0 | 0 | 0 / 0 | — | — | — |

The narrow-slit certificate also reports `outsideOpening = 23` (rays that miss the selected finite
slit) and `uncertain = 0`. The initial 64-sample fraction is 0.484375. A threshold 0.05 below that
fraction passes definitively; a threshold 0.1 above it refuses as `partial-disc`, also definitively.
A threshold at the final refined fraction is inside the one-cell quadrature interval: the grid
refines 64 → 256 → 1,024 samples (two levels, `capped: true`) and remains `unresolved`,
`indeterminate`, `definitive: false`. With unresolved V1 directions the same fixture returns
`indeterminate`, `definitive: false`, and no candidate.

The one-second oracle found exactly the same seconds as the solver for the narrow branch, the
near-zenith branch, the flat June-solstice minimum and the polar civil day; each seasonal candidate
lies in its independent ±1-day oracle. In the narrow case the oracle's branch was shorter than 15 s,
so a 600 s grid would have skipped it without lower-bound recursion.

### Angular-rate witness

The committed `rate-bound.test.ts` samples adjacent integer seconds across the admitted
`SCENE_GEOGRAPHIC_UTC_MIN..MAX` range:

- 20 110 samples: every year 1900–2100, Jan/Mar/Jun/Sep/Dec 21 at 00/06/12/18 UTC, latitudes
  −89.9, −45, 0, +45, +89.9, longitudes 0/90/180, elevations 0–2 500 m, plus both integer UTC
  boundaries.
- Maximum measured topocentric geometric Sun rate: **0.004167852°/s**.
- Physical components: sidereal rotation 0.004178075°/s, annual apparent solar motion
  0.000011407°/s, annual + diurnal aberration 7.7 × 10⁻⁹°/s, topocentric parallax
  1.78 × 10⁻⁷°/s. Sum **0.004189668°/s**; the declared 0.005°/s has a 0.000810332°/s margin.
- The prior Toronto 2026-06-21 probe measured 0.003822°/s and 13.4 µs per `topocentricSun` call; a
  full one-second day scan was 391 ms.

**Odd-interval defect.** The original bound used `halfSpan = (hi − lo) / 2`, which is 300.5 s for a
601 s interval whose floored midpoint is 301 s from `hi`. `intervalAngularBounds` now receives the
farther endpoint. Two witnesses separate the proof from the masking margin:

- A direct 601 s assertion compares the corrected slack with the half-span slack. The exact
  difference is 0.0025° at 0.005°/s.
- A real two-second search at 0.00417°/s makes the defect change the result. The floored midpoint is
  the first second, one second from the target; the old half-span was 0.5 s. The corrected lower
  bound is 0° (it admits the endpoint), while the old lower bound is about 0.00208°, outside the
  10⁻⁹° tolerance. The corrected search finds the endpoint; the old bound prunes the whole interval.

At the declared 0.005°/s bound the extra 0.0025° slack on a 601 s interval cannot by itself prune a
real solution: the bound exceeds the measured solar rate by about 20 %, so a target that is inside
tolerance somewhere in the interval also has a lower bound below tolerance. The two-second witness
isolates the defect without that margin. The 601 s direct assertion remains as the large-span
check. A separate boundary witness starts east of UTC on 1899-12-31 and ends west of UTC on
2101-01-01. Only the 1900-01-01 and 2100-12-31 civil days intersect the admitted UTC range, and
the result reports only those searched days.

### Aperture and V1/G1 witnesses

| Witness | Observed |
| --- | --- |
| Compiled open wall | Selected point valid, central crossing true, 64/64 clear disc samples, `outsideOpening = 0`, fraction 1. |
| Compiled shutter | Aperture blocked or disc fraction 0, `occlusion`, no candidate, not `unreachable`. |
| Clear low Sun (0.14–0.57°) | Visible with `grazing-sensitivity`; no cloud cause when no cloud layer exists. |
| Fully covered cloud layer | `atmospheric`, cloud transmission < 0.05. |
| Rectangular profile fallback | A compiled opening without `profileShape` keeps the same closed rectangle; an off-centre selected point qualifies. |
| Narrow slit | 31 of 64 clear, 23 paths miss the selected finite opening, fraction 0.484375; threshold 0.2 passes, 0.95 refuses. |
| Missed finite receiver | Beam hits outside a 5 mm receiver, `missed-receiver`, no proposal. |
| Point above the lintel | `invalid-aperture`, reason `point-outside-opening`; acceptance refused even with the real opening named. |
| Unqualified V1 scene | All disc directions unresolved, status `indeterminate`, `definitive: false`, no candidate. `opticalComplete` stays true while `opticalResolved` is false. |
| Mixed decided and unresolved | `inverse-sunlight.mixed.test.ts` composes one `visible` candidate, one definitive `occluded` witness that ranks first in `rejected`, and one `indeterminate` witness in `unresolved`. The outcome is `certified` while the candidate survives and `indeterminate` / `visibility-uncertainty` without it; the same rejected witness alone is `occluded`. |

### Production optical consumer

`observatory-production-consumer.test.ts` uses the compiled aperture fixture, `inverseSunlight`,
the real `createGeographicAuthoring` write gate and the F.4 `createAcceptanceCoordinator`. The
live dependency callback reads `acceptedRevision()` and `sourceContentId` from the coordinator.
After the accepted instant:

- `worldEnvironmentLook` (the World's production resolver) reports a new `recipeKey`, a changed
  `direction` and positive `lightIntensity`;
- `coordinator.undo()` restores the baseline content identity and the baseline `recipeKey`;
- canonical serialization, strict validation, `prepareUnitRuntime` and a cold
  `worldEnvironmentLook` resolve the same `recipeKey` and direction.

The witness passed in 5.4 s in the final run. It adds no UI and no second environment
authority.

### Acceptance, branch retention, Undo and cold reopen

- The pure acceptance tests cover candidate-unbound, missing current context, non-definitive
  refusal, civil-date lock and stale revision/content/Sky/aperture/optical-scene reasons.
- The authoring seam writes exactly one `SCENE_GEOGRAPHIC_SKY_UPDATE_KIND` intent with the
  candidate's revision. Natural writes `{ instant: { utcSeconds } }`; Artistic writes
  `{ artistic: { sunDirection } }`; clearing writes only `{ artistic: { sunDirection: null } }`.
- `retainSunlightCandidate` keeps a non-first seasonal branch while it remains in the next result,
  then switches when a different day removes that branch. The witness is in
  `inverse-sunlight.temporal.test.ts`.
- `observatory-exit.test.ts` uses the F.4 acceptance coordinator and the unit acceptance profile:
  geographic day → night → day, an accepted cloud-layer edit through
  `scene-geographic-sky-update`, two accepted Artistic Sun directions, three actual
  `coordinator.undo()` calls back through the cloudy source to the exact accepted day content
  identity, then canonical JSON serialization, `validateProjectEnvelope`, `prepareUnitRuntime` and
  the same downstream body/optical key after cold reopen.
- Weather is one sparse E2 field on the same geographic Sky. The update planner accepts a complete
  cloud layer or `null` to clear it, validates the same bounds as the Scene reader, and preserves
  the other fields. E3 still writes only the instant or the Artistic pin. There is no E3 cloud
  write and no second environment authority.

## Numerical assumptions and limits

1. **One-second resolution.** The operation declares integer-second temporal resolution. A dip
   narrower than one second, between two sampled seconds, is outside the contract.
2. **Angular bound.** `0.005°/s` is conservative for the admitted 1900–2100 LF4 topocentric range.
   The sampled maximum is 0.004167852°/s and the component sum is 0.004189668°/s; the whole range
   was not exhaustively evaluated at every second. A caller may spend more than this bound, but
   `inverseSunlight` refuses a smaller assertion with `angular-rate-bound-unsafe`; the lower-level
   `searchSunlight` override exists only for the adversarial qualification witnesses.
3. **Integer midpoint.** The corrected bound uses the farther endpoint. A two-second search
   witness at 0.00417°/s exposes the old half-span defect; at 0.005°/s the 0.5 s difference on a
   601 s span is masked by the bound's physical margin. See the odd-interval note.
4. **Disc sampling and uncertainty.** G1's cone sampler is used at an 8 × 8 stratified grid (64
   samples) by default. Sampled-ray uncertainty counts directions whose V1 path is unresolved.
   Quadrature uncertainty is the larger of the final one-cell fraction and the coarse/fine
   fraction change. Their combined interval decides the threshold. A near-threshold grid refines
   to 16² and 32² (two levels, 1,024 samples), then stops; if the interval still straddles the
   threshold the result is `unresolved`, not a pass. The default clear fraction is 0.5 and the
   per-sample transmission floor is 0.01.
5. **Aperture profile / curvature.** Identity, hosting and selected-point membership use the
   compiled opening's center frame and authored profile. The crossing test is a finite planar
   opening at the selected through-thickness station. The qualified case is a local tangent spread
   of at most 1° over the opening width. A stronger curve reports `aperture-curvature`, status
   `approximate` and `definitive: false`; the planar centre-frame result is never a definitive
   certificate. A per-station frame is the follow-up for such geometry.
6. **Spatial tolerance.** The acceptance limit is the larger of 1 cm, the caller's metric tolerance
   and the projected solar-disc footprint. At low Sun the footprint dominates: the open-wall case at
   8.5° gives a 0.127 m limit, and the 0.14° slit gives 0.752 m. A one-centimetre floor is not
   promised at grazing angles; angular error and miss distance are reported separately.
7. **No new transport.** E1 supplies transmittance, planet shadow and the visible-disc fraction; E2
   supplies the cloud shadow at the receiver; V1 supplies finite geometry; G1 supplies the cone
   samples. E3 only selects and certifies.
8. **V1 absence is approximate.** Without a scene, the aperture path and disc are not qualified.
   Such a candidate is `approximate`, `definitive: false`, and refused unless the caller explicitly
   allows approximation.
9. **Bounded budgets and completion.** `maxNodes` defaults to 200 000 and `maxCertifications` to
   20 000. A temporal budget exhaustion returns `complete: false`; a certification budget
   exhaustion returns `opticalComplete: false`, `budgetExhausted: true`. Either is `indeterminate`
   and never `unreachable`. A completed evaluation that leaves a visibility decision unresolved
   returns `opticalResolved: false` and is also `indeterminate`.
10. **Search vs. oracle scope.** The exhaustive one-second oracle covers full civil days for the
    narrow, near-zenith and polar witnesses, and ±1 day around each seasonal candidate. It does not
    scan all 123 days at one-second resolution; multi-month completeness rests on the Lipschitz
    recursion with those independent branch witnesses.
11. **Same-declination dates.** Toronto's two same-declination dates are 0.0706° apart in the fixed
    target direction because the equation of time shifts the hour angle. The test uses 0.1°
    tolerance for that witness; at 0.05° only the authored date is a solution.
12. **No refraction.** LF4's geometric topocentric altitude is authoritative; atmospheric refraction
    is presentation, not certification.
13. **Cloud treatment.** Heavy attenuation is reported only when a cloud layer exists with positive
    coverage and either its transmission or the effective illuminance is below the declared
    threshold. A clear low Sun is dim by extinction, not overcast.
14. **UI and Preview.** No new creator-facing UX was introduced, so no Observatory screenshot or
    pointer flow was added or exercised. Preview is verified as the no-write seam, production
    `worldEnvironmentLook`, actual coordinator Undo and cold runtime preparation; interactive
    Preview playback was not viewed in a browser. The cloud edit is a planner payload with no
    Weather control in this change.
15. **Artistic path.** The pin is a predicted certificate, not a natural time. It uses the accepted
    instant's ephemeris distance and the explicit direction; it cannot pass an opaque wall because
    the same evaluated aperture and disc checks still run.

## Qualification head

The code and records in this file were qualified on the final pushed head of PR #583. The PR
description records that exact commit; no CI result is claimed here.

## Verification commands

```sh
npx vitest run tests/lib/render/observatory tests/lib/authoring/look/look-authoring.test.ts --testTimeout=120000
npx vitest run tests/scene-geographic-sky.test.ts          # from packages/project-model
npm run check                                              # svelte-check: 0 errors
npm run test:arch                                          # 478 arch tests pass, budgets hold
```

Observed at the qualifying head: 64/64 E3 and Look tests, 22/22 geographic planner tests, 0
svelte-check errors (12 pre-existing warnings), and 478/478 architecture tests with the file and
function budgets at their shrink-only counts.
