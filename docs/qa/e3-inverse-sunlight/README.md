# E3 — Put sunlight at an authored point: qualification record

Governing section: [Observatory E3](../../plans/t2-light-and-form/observatory.md#e3--put-sunlight-at-an-authored-point).
Code: `apps/editor/src/lib/render/observatory/` (`receiver.ts`, `search.ts`, `certify.ts`,
`inverse-sunlight.ts`, `sunlight-candidate.ts`, `sunlight-acceptance.ts`) and the existing
`createGeographicAuthoring` seam in `apps/editor/src/lib/authoring/look/look-geographic.ts`.
Tests: `apps/editor/tests/lib/render/observatory/` and the added cases in
`apps/editor/tests/lib/authoring/look/look-authoring.test.ts` and
`packages/project-model/tests/scene-geographic-sky.test.ts`.

## Verdict

- The approved E3 operation is implemented: one bounded, transient, forward-certified inverse
  query, followed by at most one existing `scene-geographic-sky-update` write.
- Search completeness is a Lipschitz claim, not a sample claim. A 600 s coarse grid is pruned only
  when the lower bound of the Sun-direction error exceeds the tolerance; suspect intervals recurse
  to one second. A sub-second dip is outside the declared one-second temporal resolution.
- Every candidate is certified with the actual `topocentricSun` direction, E1
  `worldTransmittance`/`resolveCelestialBody`, E2 `shadow` at the receiver, V1
  `queryOpticalScene` for the aperture path and each disc sample, and G1 `sampleEmitter` with a
  cone emitter.
- Geometric reachability, horizon, occlusion, cloud attenuation, approximation and indeterminate
  results stay separate. A missing V1 scene is `approximate`, never `certified`. An unresolved
  bounded search or exhausted certification budget is `indeterminate`, never `unreachable`.
- Natural acceptance writes only `environment.sky.instant.utcSeconds`. Artistic acceptance writes
  only `environment.artistic.sunDirection`; clearing writes that field as null. No inverse
  constraint, second planner or second environment authority is introduced.
- No creator-facing UX, camera dependency or general inverse-lighting control was added. The
  operation is a pure query plus a selected proposal; Preview is the absence of a write, and Undo is
  the existing planner history.

## What landed

| Requirement | Realization |
| --- | --- |
| Inputs and locks | `InverseSunlightRequest`: accepted `SceneGeographicSky`, fixed day / civil date / interval (≤ 366 days), aperture `{id, point}`, finite receiver, authored receiver point, angular/metric tolerance, clear fraction, disc sample count and optional V1 scene. `environment: false` is refused; `civilDate: true` restricts search and acceptance. |
| Receiver geometry | `receiver.ts` admits ordered finite planes and explicit triangles, validates finite unit axes, orthogonal `u`/`v`, positive extents and a receiving-side normal. The forward beam rejects a parallel ray, negative distance, a hit outside the finite extent and a backward incidence. The miss distance is reported against the authored point. |
| Search | `search.ts` evaluates the LF4 topocentric Sun, seeds both declination crossings and daily transits, and runs a deterministic branch-and-bound. A branch is kept only when the angular lower bound can meet tolerance; accepted coarse intervals recurse until every integer second is tested. Adjacent seconds coalesce. |
| Certification | `certify.ts` reports angular error, miss/limit and projection, aperture transmission, G1 disc fraction with visible/blocked/uncertain counts, E1 direct/effective illuminance, E2 cloud transmission, grazing sensitivity, separate causes and a definitive flag. |
| Outcomes | `certified`, `approximate`, `indeterminate`, `unreachable`, `occluded`, `atmospheric`, `partial-disc`, `missed-receiver`, `out-of-tolerance`, `below-horizon`, `artistic-pin` and `invalid`. |
| Ranking | Angular error, then miss distance, then distance from the accepted instant, then UTC. Each candidate states `confidence` (`definitive`, `approximate` or `indeterminate`) and signed seconds from the accepted instant. Seasonal alternatives remain in `candidates`/`alternates`. |
| Acceptance | `sunlightAcceptance` returns one sparse patch and its exact field list. A non-definitive candidate is refused by default; `allowApproximate` is explicit. The authoring seam calls only `SCENE_GEOGRAPHIC_SKY_UPDATE_KIND`. |
| Artistic | An existing pin makes the natural search return `artistic-pin` with the pin's predicted certificate. `proposeArtisticSunlight` still runs V1, so a pin through an opaque wall is refused. Clearing restores the Natural instant. |
| Determinism | Stable seeds, sorted intervals, stable candidate comparator and no clock. Local presentation uses the accepted fixed offset only; no device time zone enters the query. |

## Measured evidence

All values below come from the committed test fixtures on this working copy (Darwin arm64, Node 22,
Vitest 3.2.7). Search cost is ephemeris evaluations/nodes; certification cost is certified seconds
and V1 rays/triangles. The oracle is a separate one-second forward loop over the full civil day, or
±1 day around each seasonal branch.

| Witness | Result | Search nodes / evals | Unresolved s | Cert. seconds | V1 rays / triangles | Best angular error | Miss / limit | Disc fraction |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Narrow fixed-day branch, tolerance 0.005° | `approximate` (no scene), 1 candidate | 166 / 325 | 0 | 2 | 0 / 0 | 0° | 0 / 0.0467 m | 1 |
| Same-declination seasonal pair, tolerance 0.1° | 2 candidates, 2 dates/seasons, `complete` | 17 948 / 18 771 | 0 | 88 | 0 / 0 | 1.6 × 10⁻¹⁵° | 6.7 × 10⁻¹⁶ / 0.0460 m | 1 |
| Open wall, V1 scene | `certified` | 178 / 335 | 0 | 9 | 585 / 0 | 0.0461° | 0.00164 / 0.1273 m | 1 |
| Shutter over the opening | `occluded`, 0 candidates | 178 / 335 | 0 | 9 | 585 / 4 608 | — | — | 0 |
| Narrow slit, low Sun, threshold 0.2 | `certified`, partial disc | 172 / 357 | 0 | 41 | 2 186 / 7 270 | 0.0553° | 0.0546 / 0.7521 m | 0.5 |
| Polar summer, local midnight boundary | `approximate` (no scene), 1 candidate at 00:30:00 | 180 / 376 | 0 | 52 | 0 / 0 | 2.0 × 10⁻¹⁶° | 0 / 0.0458 m | 1 |
| Polar winter, same fixed target | `unreachable`, 0 branches, `complete` | — | 0 | 0 | 0 / 0 | — | — | — |

The one-second oracle found exactly the same seconds as the solver for the narrow branch, the
near-zenith branch, the flat June-solstice minimum and the polar civil day; the seasonal candidates
each lie in their independent ±1-day oracle. In the narrow case the oracle's branch was shorter
than 15 s, so a 600 s grid would have skipped it without the lower-bound recursion.

### Ephemeris and search cost

A separate probe (temporary, not committed) measured at Toronto on 2026-06-21:

- 1 439 topocentric Sun evaluations in 19.2 ms: 13.4 µs per call.
- Maximum finite-difference angular rate over the day: 0.003822°/s.
- A full one-second day scan: 391 ms.

The admitted default bound is 0.005°/s. The fixed celestial rotation is 15.04°/h =
0.00418°/s; the measured maximum is 23 % below the bound. The bound is used only to discard an
interval whose lower bound is already outside tolerance, so a conservative bound costs extra
recursion, not a missed solution. Under concurrent test load the same probe measured 20.6 µs/call
and 751 ms/day; the operation's results are deterministic, only wall time varies.

### V1/G1 witnesses

| Witness | Observed |
| --- | --- |
| Full disc through an open wall | Aperture clear, 64/64 clear disc samples, fraction 1, V1 rays 65 per certified second, E1 direct illuminance > 0. |
| Closed shutter | Aperture blocked or disc fraction 0, `occlusion`, no candidate, not `unreachable`. |
| Clear low Sun (0.14–0.57°) | Visible with `grazing-sensitivity`; no cloud cause when no cloud layer exists. |
| Fully covered cloud layer | `atmospheric`, cloud transmission < 0.05. |
| Narrow slit at 8 m | Fraction 0.5 with threshold 0.2 → certified and flagged `partial-disc`; threshold 0.95 → refused. |
| Missed finite receiver | Beam hits outside a 5 mm receiver, `missed-receiver`, no proposal. |
| Artistic pin through the lintel | Aperture and disc blocked, `occluded`; acceptance refused. |

### Acceptance, Undo, cold reopen and downstream lighting

- The planner test applies a chosen second as one `scene.environment.updated` patch and asserts that
  site, atmosphere, ground, treatment and Artistic state are unchanged. The reverse patch restores
  the exact previous Sky. The candidate scene validates through
  `validateCameraFreeScenePayload`, which is the cold-reopen codec path.
- The authoring seam writes exactly one `SCENE_GEOGRAPHIC_SKY_UPDATE_KIND` intent with
  `{ instant: { utcSeconds } }`. An approximate candidate is refused by default and accepted only
  with `allowApproximate`; clearing an Artistic pin writes only `{ artistic: { sunDirection: null } }`.
- `resolveGeographicBodies` reads the accepted second and returns the same solar direction as the
  certified candidate within 1e-9 per axis. The full optical product was not rebuilt in the test;
  the body owner is the downstream light authority used by the Stage.

## Numerical assumptions and limits

1. **One-second resolution.** The operation declares integer-second temporal resolution. A dip
   narrower than one second, between two sampled seconds, is outside the contract. The search does
   not claim otherwise.
2. **Angular bound.** `0.005°/s` is conservative for the admitted 1900–2100 LF4 topocentric range.
   The measured maximum was 0.003822°/s at Toronto on 2026-06-21; the sidereal rotation bound is
   0.00418°/s, and topocentric parallax adds a rate below 10⁻⁶°/s. The whole 1900–2100 range was
   not exhaustively sampled. A caller may override the bound, but a smaller value is a caller
   assertion, not a measured guarantee.
3. **Disc sampling.** G1's cone sampler is used at an 8 × 8 stratified grid (64 samples) by default.
   A partial disc reports its clear fraction and uncertain count; a threshold near a sampled
   fraction can flip with a different sample count. The default clear fraction is 0.5 and the
   default per-sample transmission floor is 0.01.
4. **Spatial tolerance.** The acceptance limit is the larger of 1 cm, the caller's metric tolerance
   and the projected solar-disc footprint. At low Sun the footprint dominates: the open-wall case at
   8.5° gives a 0.127 m limit, and the 0.14° slit gives 0.752 m. A one-centimetre floor is not
   promised at grazing angles; angular error and miss distance are reported separately.
5. **No new transport.** E1 supplies transmittance, planet shadow and the visible-disc fraction; E2
   supplies the cloud shadow at the receiver; V1 supplies finite geometry; G1 supplies the cone
   samples. E3 only selects and certifies.
6. **V1 absence is approximate.** Without a scene, the aperture path and disc are not qualified.
   Such a candidate is `approximate`, `definitive: false`, and refused unless the caller explicitly
   allows approximation. It is not a certified visible result.
7. **Bounded budgets.** `maxNodes` defaults to 200 000 and `maxCertifications` to 20 000. A budget
   exhaustion returns `indeterminate` (or `complete: false`) with the tested witness; it never
   reports `unreachable`. Long tolerance-wide branches can exhaust the certification budget before
   every second is certified.
8. **Search vs. oracle scope.** The exhaustive one-second oracle covers full civil days for the
   narrow, near-zenith and polar witnesses, and ±1 day around each seasonal candidate. It does not
   scan all 123 days at one-second resolution; the multi-month completeness claim rests on the
   Lipschitz recursion, with those independent branch witnesses.
9. **Same-declination dates.** Toronto's two same-declination dates are 0.0706° apart in the fixed
   target direction because the equation of time shifts the hour angle. The test uses a 0.1°
   tolerance for that witness; at 0.05° only the authored date is a solution. This is a real
   ephemeris property, not a search miss.
10. **No refraction.** LF4's geometric topocentric altitude is authoritative; the effective horizon,
    E1 planet shadow and V1 disc samples define visibility. Atmospheric refraction is presentation,
    not certification.
11. **Cloud treatment.** Heavy attenuation is reported only when a cloud layer exists with positive
    coverage and either its transmission or the effective illuminance is below the declared
    threshold. A clear low Sun is dim by extinction, not overcast.
12. **UI.** No new creator-facing UX was introduced, so no Observatory screenshot or pointer flow was
    added or exercised. Preview is verified as the no-write path of the seam; Undo and cold reopen
    are verified at the planner/codec boundary. A full interactive Undo/Preview run remains a
    product-level check, not an E3 implementation claim.
13. **Artistic path.** The pin is a predicted certificate, not a natural time. It uses the accepted
    instant's ephemeris distance and the explicit direction; it cannot pass an opaque wall because
    the same V1 aperture and disc checks still run.

## Verification commands

```sh
npx vitest run tests/lib/render/observatory tests/lib/authoring/look/look-authoring.test.ts --testTimeout=120000
npx vitest run tests/scene-geographic-sky.test.ts          # from packages/project-model
npm run check                                              # svelte-check: 0 errors
npm run test:arch                                          # 478 arch tests pass, budgets hold
```

Observed at the qualifying head: 44/44 E3 and Look tests, 21/21 geographic planner tests, 0
svelte-check errors (12 pre-existing warnings), and 478/478 architecture tests with the file and
function budgets at their shrink-only counts.
