# S2 · definition roles, repeats and revolved surfaces

Contract: [S2 · Definition roles, repeats and revolved surfaces](../../../../../docs/plans/t2-light-and-form/surfaces-and-craft.md#s2--definition-roles-repeats-and-revolved-surfaces).

S2 extends S1 surface correspondence to T5's pinned native definitions. A member
is identified by its **T5 member path** — `component:<id>` or
`repeat:<repeatId>/member:<memberId>` — never by a repeat ordinal, draw order or
triangle index. A definition revision is read through T5's own relation, and a
revolved body is charted by its authored meridian arclength and periodic angle.

## Where it lives

| Owner | Module | What it answers |
| --- | --- | --- |
| Turned surface | [`revolve-chart.ts`](../../../../../packages/geometry-core/src/revolve-chart.ts) | `(s, θ)` on a full-turn Revolve: `s` is authored meridian arclength inside the keyed segment, `θ` is the authored angle from the seam modulo 2π. `metresPerRadian` is the local radius from the affine chart; `radius` is the exact authored radius. Seam triangles are charted on both sides and unwrapped by `wrapRevolveAngle`; a shared seam vertex keeps one geometric position. Poles are explicit: a triangle at `radius ≤ REVOLVE_POLE_RADIUS_EPSILON` reports `dPdb = 0`, `g_θθ = 0` and `azimuthal: 'degenerate'`, so an azimuthal mark there has no direction. `REVOLVE_SURFACE_CHART_VERSION` is `geometry-core/revolve-chart/1`. |
| Turned transition | [`revolve-transition.ts`](../../../../../packages/geometry-core/src/revolve-transition.ts) | `revolveSurfaceTransition` compares two Revolve meshes piecewise by keyed meridian segment, bounded by the shared meridian overlap and the shared angle overlap (a full turn is one overlapping piece). A radius change is a deformation that preserves `θ` exactly; `revolvePointAt` evaluates the old meridian at a new `s`. `formSurfaceTransition` dispatches here when either side carries `revolve` metadata; a generator-kind change stays fully ambiguous. |
| Definition identity | [`object-definition-correspondence.ts`](../../../../../packages/project-model/src/object-definition-correspondence.ts) | `objectMemberUses` enumerates T5 member paths with their frames and ordinals; `objectDefinitionContentKey` is an exact canonical content key (no hash) used to share identical pins; `objectDefinitionRevisionRelation` reads component ids first, then repeat member ids, and reports `addedMemberIds`/`removedMemberIds` from the repeat records — a reinserted member is `created`, and it never maps onto the removed identity. Two definitions alone never imply a replacement: `make-repeat-member-independent` needs an explicit `{ replacements }` witness. `resolveAuthoredMemberTargets` keeps a singular authored target on one surviving member and refuses a split; a set-valued target covers a split. |
| Shared evaluation | [`definition-evaluation.ts`](../../../src/lib/content/definition-evaluation.ts), [`definition-geometry.ts`](../../../src/lib/render/definition-geometry.ts) | `evaluatedDefinitionOf` evaluates one accepted definition content once and reuses it for every root and occurrence. `memberSurfaceOf`, `chartTableOf` and `sharedAcceleration` are keyed by leaf body, so identical bays and identical pins share the mesh, the intrinsic frame table and the BVH; `traceOccurrenceOf` builds the per-occurrence record (`instancePath`, world matrix, evaluator) over that shared primitive. `definitionGeometryStats` and `definitionEvaluationStats` count builds and reuses. |
| Definition transition | [`definition-correspondence.ts`](../../../src/lib/render/correspondence/definition-correspondence.ts) | `definitionTransition` composes T5's member relation with the kernel chart transition per member, and carries the relation. `retainAuthoredTargets` keeps, retargets, retires or reports `unresolved` (`role-missing`, `target-missing`) for each authored target; `authoredTargetReach` answers Finish scope: a definition target reaches every occurrence of the pin, an occurrence target reaches only its own product key. |
| Draw path | [`scene-draw-subjects.ts`](../../../src/lib/render/scene-draw-subjects.ts), [`trace-participants.ts`](../../../src/lib/render/correspondence/trace-participants.ts), [`material-frame.ts`](../../../src/lib/render/correspondence/material-frame.ts) | The production draw path resolves each root through the shared definition evaluation. `FORM_REVOLVE_EVALUATOR` answers Revolve triangles; construction hints advertise the turning axis, meridian, angle period and azimuthal state, and the material frame accepts the turning axis as a stock direction. |

## Qualification

The journey is the approved exit, in one Cabinet fixture
([`cabinet.ts`](./cabinet.ts)): a carcase and plinth, a turned finial with two
poles, and a repeat of three pierced bays. Every assertion drives the
production path — `sceneDrawSubjects`, `traceOccurrenceOf` + `resolveTraceHit`,
the definition transition, and the Scene/Resources units.

| Exit case | Assertion |
| --- | --- |
| Production draw path | 18 draw subjects from 3 roots over 6 members; the pin's members keep one identity set and the copy keeps its own. |
| Shared evaluation, frame tables, acceleration | 3 roots of one content evaluate once and reuse; 6 parts cost 4 leaf surfaces and 4 accelerations; 2 bays reuse the third's body. Two occurrences of one pin get the same primitive, slot order and BVH, with their own `instancePath` and world positions. |
| Trace accuracy for both chart families | A packed BV1 slot resolves to a persistent answer with `meridian-angle` for the finial and `profile-plane` for a bay; the world point is the authored local point under the occurrence transform, and world chart parity matches the answer. |
| Turned finial edit | Radius ×1.25 keeps `θ` within 1e-12 and maps new→old on the shared meridian; every piece is a deformation; no other member is touched; `touchedMemberPaths` is exactly the finial. |
| Pierce a side | The cut gains its own inner loop: 4 or more `birth` sides keyed `side:…`, the outer caps keep `cap:base`, and the kernel reports nonzero `orientedSide: 'hole'` triangles — none before the pierce. |
| Resize a repeated pierced bay | All 3 bays are `preserved`, keep their ordinals and role keys, and deform; carcase, plinth and finial are untouched; the repeat relation reports no added or removed member. |
| Reorder components | Definition order really changed; every member is `preserved`, every piece is an isometry, no role is touched, and no bounds move. |
| Remove and reinsert a member | The removed path is `retired` with a `null` successor and its authored mark is `retired`. The reinserted `bay-4` is `created` with a `null` predecessor; `toOld` refuses it, so no route maps the old identity onto the new one. Survivors keep their path, ordinal and frame. |
| Independent copy | Every member is unmatched, no path is shared, the content keys differ, the mesh digest multiset is equal, and two identical bays still have different paths. |
| Finish scope, mark retention, unresolved targets | A definition-scoped group target covers the new member; a namespaced singular role is `kept`; a role that does not exist is `unresolved`/`role-missing`, not dropped; definition reach is both occurrences of the pin and does not split the occurrence key, occurrence reach is one root and does split it. |
| Save/reopen | The Cabinet envelope validates; the bytes contain no `intrinsic`, `roleKey`, `chartTable`, `vertexMeridian`, `slotOrder`, `bvh` or `correspondence`; the reopened definition reproduces the identical relation, member outcomes, frames, role sets, touched roles and piece classes, and the same content key. |

## Measured

One run of `npx vitest run tests/e2e/s2-qualification`, Node on darwin, 13 tests:

- **Reuse:** 24 occurrences of one accepted pin (144 draw subjects) cost **1**
  definition evaluation, **4** leaf surface evaluations and **4** accelerations;
  the other 23 expansions are reuse (**48** reuse hits).
- **Cost:** cold expansion and first acceleration of the 24 occurrences
  **7.44 ms**; the same expansion over warm shared geometry **1.63 ms**.
- **Trace:** 2000 packed hits resolved across 24 occurrences at **2.5 µs/hit**,
  all persistent, all with an exact world point.
- **Accuracy:** finial `θ` drift `< 1e-12` and radius ratio `1.25` within 3
  decimal places under a radius edit; 640 turned triangles; the pierced bay grows
  from 12 to 32 triangles with 4 bounded hole sides.

Timings are indicative: they include cache warm-up and depend on the machine.

## Limits

- Only full-turn Revolve on an authored `x`/`y`/`z` axis is charted. Partial
  sweeps, keyed sweeps with a transported frame and non-planar seams remain
  future families, refused rather than guessed.
- The meridian chart uses a 64-step chord for the affine chart radius
  (`metresPerRadian`), so that value is about 4e-4 below `radius` on a circle;
  `radius` is exact and no map depends on the chord.
- A revolve profile must have exactly one contiguous on-axis run. A smooth join
  at an on-axis point bows the closing edge off the axis and is refused; the
  fixture uses a faceted meridian.
- Sharing is per accepted content key and per leaf body, in memory. Nothing about
  evaluation, charts, acceleration or correspondence is serialized.
- The Cabinet is a qualification fixture, not a new creator UI. No T5 modeling
  capability, D4 transport acceleration or Finish UX was added.
