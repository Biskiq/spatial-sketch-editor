# S2 · definition roles, repeats and revolved surfaces

Contract: [S2 · Definition roles, repeats and revolved surfaces](../../../../../docs/plans/t2-light-and-form/surfaces-and-craft.md#s2--definition-roles-repeats-and-revolved-surfaces).

S2 extends S1 surface correspondence to T5's pinned native definitions. A member
is identified by its **T5 member path** — `component:<id>` or
`repeat:<repeatId>/member:<memberId>` — never by a repeat ordinal, draw order or
triangle index. A definition revision is read through T5's own relation, a
revolved body is charted by its authored meridian arclength and periodic angle,
and the production optical world answers the same roles and points.

Two identities stay separate. A captured mesh keeps V1's content key over its
position, index, attributes and active ranges. A tree is keyed by its own
coverage: the exact position and index bytes it reads plus the active ranges.
Attributes are not part of tree identity because the tree does not read them;
ranges are, because a tree never answers for a triangle range it was not built
over. Sharing follows from equal coverage, not from a name a caller assigned.

## Where it lives

| Owner | Module | What it answers |
| --- | --- | --- |
| Turned surface | [`revolve-chart.ts`](../../../../../packages/geometry-core/src/revolve-chart.ts) | `(s, θ)` on a full-turn Revolve: `s` is authored meridian arclength inside the keyed segment, `θ` is the authored angle from the seam modulo 2π. `metresPerRadian` is the local radius; `radius` is the exact authored radius. A pole fan is a collapsed quad: `θ = θA + Δ·wB/(wA+wB)` and the Jacobian comes from that map, so the azimuth and metric are exact up to the pole; at the pole `dPdb = 0` and `azimuthal: 'degenerate'`. `seamCrossing` follows the vertex angular steps, not a numeric 2π edge. `REVOLVE_SURFACE_CHART_VERSION` is `geometry-core/revolve-chart/1`. |
| Turned transition | [`revolve-transition.ts`](../../../../../packages/geometry-core/src/revolve-transition.ts) | `revolveSurfaceTransition` compares two Revolves per keyed meridian segment, bounded by the shared meridian overlap and the shared angle overlap. A radius change is a deformation that preserves `θ`; `toOld`/`toNew` refuse at a pole or outside the shared extent. `formSurfaceTransition` dispatches here when either side carries `revolve` metadata. |
| Definition identity | [`object-definition-correspondence.ts`](../../../../../packages/project-model/src/object-definition-correspondence.ts) | `objectMemberUses` enumerates T5 member paths; `objectDefinitionContentKey` is an exact canonical content key; `objectDefinitionRevisionRelation` reads components and repeat member ids, so a reinserted member is `created` and never the successor of the removed one. `resolveAuthoredMemberTargets` keeps a singular target on one survivor. |
| Shared evaluation | [`definition-evaluation.ts`](../../../src/lib/content/definition-evaluation.ts), [`definition-geometry.ts`](../../../src/lib/render/definition-geometry.ts) | `evaluatedDefinitionOf` evaluates one accepted content once. `memberSurfaceOf` and `chartTableOf` share the leaf mesh and its intrinsic frame table; `sharedAcceleration` asks the optical owner for the leaf tree, and `traceOccurrenceOf` composes a per-occurrence record. |
| Acceleration owner | [`optics/acceleration.ts`](../../../src/lib/render/optics/acceleration.ts) | The one BLAS owner. A tree is keyed by a coverage fingerprint over the exact position and index bytes and the active ranges. `capture` keeps V1's content key untouched; `OpticalScene.install` and `sharedAcceleration` both derive the coverage key from the bytes they would read, so a reused tree is proven to cover the same triangles. A claim that disagrees with a resident entry is refused. Residency is a bounded LRU; a secondary view validates with `holds()` and re-asks after eviction or release. Counters separate installs, builds and reuses per owner tag. |
| Optical answer (library contract) | [`correspondence/definition-hit.ts`](../../../src/lib/render/correspondence/definition-hit.ts) | Reads a production `OpticalHit` back to a definition answer: the member path from the capture's occurrence path, the role and intrinsic point from the kernel chart at the hit's own source triangle and barycentrics, and the same `SurfaceAnswer` shape S1 consumers already take. A required binding names the occurrence, member, captured mesh and accepted revision and content; a stale capture, a conflicting occurrence or member, or an out-of-range triangle is refused, never reinterpreted. |
| Material frame | [`correspondence/material-frame.ts`](../../../src/lib/render/correspondence/material-frame.ts) | A turned body advertises the lathe axis (`scanRevolveMesh` / `revolveContextFromFormMesh`), so a `turning` binding follows the stock it was turned from. A meridian tangent is not a fixed axis; a pole has no azimuth, so a fixed roll needs an explicit `rollRadians`. A body whose chart refuses carries a refusal instead of a guessed frame. |
| Authored targets | [`correspondence/definition-targets.ts`](../../../src/lib/render/correspondence/definition-targets.ts) | `definitionTransition` composes T5's relation with the kernel per member. `retainAuthoredTargets` keeps, retargets, retires or reports `unresolved`; an **anchored** target must map its intrinsic point through the kernel and round-trip, not just keep its role name. `authoredTargetReach` answers Finish scope. |
| Draw path | [`scene-draw-subjects.ts`](../../../src/lib/render/scene-draw-subjects.ts), [`scene-assembly-draw-roots.ts`](../../../src/lib/render/scene-assembly-draw-roots.ts), [`trace-participants.ts`](../../../src/lib/render/correspondence/trace-participants.ts) | The production draw path resolves each root through the shared evaluation and tags each member mesh for the optical capture. `scene-render-description` passes the turned entity to the C1/C2 material chain. |

## Qualification

The journey is the approved exit, in one Cabinet fixture
([`cabinet.ts`](./cabinet.ts)): a carcase and plinth, a turned finial with two
poles, and a repeat of three pierced bays.

[`s2-qualification.test.ts`](./s2-qualification.test.ts) proves the contracts on
the draw and correspondence path. [`s2-production.test.ts`](./s2-production.test.ts)
proves the same journey through the owners: `createAssemblyDrawRoots` and
`registerOpticalEntity` build the retained world, V1's `createOpticalCapture`
snapshots it, `OpticalScene` builds the tree, `queryOpticalScene` answers a ray,
`definitionSurfaceHit` names the definition point, and
`formSolidWoodContext` → `solidWoodPlanForInputs` builds the stock plan.

| Exit case | Where |
| --- | --- |
| Production draw path, shared evaluation and one tree per body | 18 draw subjects from 3 roots; 24 occurrences cost 1 definition evaluation; 2 occurrences share one captured mesh and one tree. |
| Optical hit names a definition member, role and point | A nearest ray on the finial returns `meridian-angle`, a `meridian:` role, and a world point equal to the definition point under the draw transform; an identical pin has the same captured mesh but its own transform and material. |
| Poles and pierced openings | Both finial ends are poles (`azimuthal: 'degenerate'`, no fabricated roll); a pierced bay exposes its own hole side (`orientedSide: 'hole'`) through the same answer. |
| Turned material frame | `formSolidWoodContext` gives `defined: ['turning']` with axis `+Y`; a `turning` plan is `defined` before and after a radius ×1.25 edit, with the same fibre and datum; a `segment` binding is `undefined-orientation` with a reason. |
| Anchored marks | A mark anchored at a real `(s, θ)` is `kept` and round-trips to the same point; a point outside the shared extent is `unresolved`/`anchor-lost`; a removed member is `retired`; a generator change is `unresolved`. |
| Independent copy | Every member id differs and no identity crosses the copy; the bodies are shared, so the world adds trees only for content that differs. |
| Cold reopen | Serialized bytes rebuild the same content key; a cold world installs and answers the same role and point with four new trees. |
| Differing active ranges | The same position and index bytes with a second material range produce a different captured mesh key and a different tree, so a one-range tree never answers the grouped body; installs, builds and reuses are counted apart. |
| Stale hit after a revision | A hit captured before a finial edit is refused as `stale-revision` against the new evaluation; a matching revision with other content is `incompatible-definition`; another mesh key is `stale-mesh`; a sibling path or member is `conflicting-occurrence`; a contradicting explicit path is `conflicting-member`. Equal content read under r1 then r3 reports r3 for the second call, never the cached r1. |
| Seam mark | A mark anchored on the `2π` seam maps and round-trips under an unchanged revision; angular drift is measured modulo 2π. |
| Replacement and witness | An explicit make-independent witness maps the old member to the new literal. A two-to-one or still-drawn predecessor witness is ignored, so each singular target keeps its own member. |
| Exact tree reuse | A forced fingerprint collision with different position values builds a separate tree; `Float64`/`Uint16` values hash over their real bytes and a plain array is refused. |
| Eviction then reinterning | A 2-entry store with three coverage claims keeps the newest two, `get` returns null for the evicted one, and reinterning it builds a new tree (builds 4, not 3). A released coverage rebuilds behind the S2 view instead of serving the stale record. |
| Full revision journey | Finial radius edit (θ drift `< 1e-12`), pierced side (4+ hole births, `orientedSide: 'hole'` only after the pierce), resized repeated bay (all 3 preserve ordinal and roles), reorder (no touched role), remove and reinsert (retired, then `created`, no map), Finish scope, mark retention, unresolved targets, save/reopen with no generated frame in the bytes. |

## Measured

Runs of `npx vitest run tests/e2e/s2-qualification`, Node on darwin, 32 tests.
Times vary with machine load, so each is a range:

- **Production path:** a cold world of 12 occurrences (definition evaluation,
  draw roots, capture, install) takes **3–70 ms**, and 1000 nearest rays across
  two occurrences take **16–44 µs/ray**. Both move several-fold with machine
  load on the review machine; they are not an acceptance criterion.
- **One tree per body:** 4 captured bodies and 696 triangles produce **4** trees
  and **9 KB** total. S2 tracing the same finial gets the very tree V1 built;
  it builds no second one (`v1` builds 4, `s2` builds 0).
- **Reuse:** 24 occurrences of one pin cost **1** definition evaluation and
  **4** leaf surfaces; the other 23 expansions are reuse (48 hits). Cold
  expansion **7.44 ms**, warm **1.63 ms**.
- **Invalidation:** a finial radius edit adds exactly **1** tree and **1**
  evaluation; the other three bodies reuse.
- **Residency:** the store keeps at most `OPTICAL_ACCELERATION_LIMIT` (512)
  entries; a 3-entry store with 5 coverage claims keeps 3 and evicts 2, and
  reinterning an evicted claim builds again rather than serving the old tree.
- **Counters:** an install of 4 new bodies reports 4 mesh installs, 4 tree
  builds and 0 reuses; installing the same world into a resident store reports
  4 mesh installs, 0 builds and 4 reuses.
- **Accuracy:** finial `θ` drift `< 1e-12` and radius ratio 1.25 under a radius
  edit; 640 turned triangles. Pierced bay 12 → 32 triangles with 4 bounded hole
  sides.

Timings are indicative: they include cache warm-up and depend on the machine.

## Limits

- Only full-turn Revolve on an authored `x`/`y`/`z` axis is charted. Partial
  sweeps, keyed sweeps with a transported frame and non-planar seams are refused.
- The meridian chart uses a 64-step chord for the affine chart radius, so
  `metresPerRadian` is about 4e-4 below `radius` on a circle; `radius` is exact.
- A revolve profile must have exactly one contiguous on-axis run; a smooth join
  at an on-axis point bows off the axis and is refused.
- A turned body offers the lathe axis only. A meridian tangent rotates with the
  angle, so it cannot be one rigid construction axis.
- Sharing is per coverage and leaf body, in memory. Nothing about evaluation,
  charts, acceleration or correspondence is serialized.
- The coverage fingerprint is a two-lane FNV over runtime bytes. It is a
  fingerprint, not a cryptographic proof: a collision would be refused by the
  triangle-count and index-length check, not silently accepted.
- The independent copy is built with `remapObjectDefinition`, as
  `duplicate-object` does; it is not a new creator action.
- No new T5 modeling capability, D4 transport acceleration or creator-facing UX.
