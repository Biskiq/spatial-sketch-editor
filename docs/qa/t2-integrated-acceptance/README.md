# T2 Look & Atmosphere — independent integrated acceptance review

**Review date** — 28 November 2026 (Toronto)

**Reviewed main** — [`267fbd450d27f80bc549293d2344ea0b4b6f4599`](https://github.com/Biskiq/spatial-sketch-editor/commit/267fbd450d27f80bc549293d2344ea0b4b6f4599)

**Acceptance ledger** — [#405](https://github.com/Biskiq/spatial-sketch-editor/issues/405)

## Verdict

**Hold final T2 acceptance.** The delivered editor supported a coherent exhibition and independent
reuse in another project. The signed-in live image repair and targeted UV correction paths both
encountered reproducible blockers. U6 still has approved-design gaps, the stainless catalogue pair
fails at small sizes, and four S8 design decisions await the owner. The Light Card also differs from
the approved Light & Sky design. G1 and D8 retain their [accepted closeout #451](https://github.com/Biskiq/spatial-sketch-editor/pull/451).

The baseline is the [T2 programme](../../plans/t2-look-atmosphere/README.md),
[S8 plan](../../plans/t2-look-atmosphere/s8-professional-material-foundation/implementation-plan.md),
[approved appearance design #399](https://github.com/Biskiq/spatial-sketch-editor/pull/399),
[approved Light & Sky design](../../../prototypes/light-and-sky-ux/README.md), and the durable
[Scene](../../reference/scene.md), [Resources](../../reference/resources.md),
[Rendering](../../reference/rendering.md), [Persistence](../../reference/persistence.md) and
[shared shell](../../design-system.md) rules. The archived
[U6 acceptance spec](https://github.com/Biskiq/spatial-sketch-editor/blob/2ca76633541ed3302898e365cffafb209e097eb5/docs/roadmap/t2-look-atmosphere/s8-professional-material-foundation/u6-editor-align-import-repair-plan.md#visual-acceptance-spec),
[U5 parity record](https://github.com/Biskiq/spatial-sketch-editor/blob/2ca76633541ed3302898e365cffafb209e097eb5/docs/roadmap/t2-look-atmosphere/s8-professional-material-foundation/u-prototype-production-parity-harvest.md),
[set-import closeout](https://github.com/Biskiq/spatial-sketch-editor/blob/2ca76633541ed3302898e365cffafb209e097eb5/docs/roadmap/t2-look-atmosphere/s8-professional-material-foundation/pr-e-report.md)
and [transfer closeout](https://github.com/Biskiq/spatial-sketch-editor/blob/2ca76633541ed3302898e365cffafb209e097eb5/docs/roadmap/t2-look-atmosphere/s8-professional-material-foundation/pr-g-report.md)
supply historical evidence. A merged PR, retired plan or passing test suite carries only the
obligations its evidence demonstrates.

## Acceptance matrix

| Obligation | Review disposition |
| --- | --- |
| Sky, Atmosphere, Treatment and palette | **Demonstrated in combination.** Studio → Overcast → Dusk → Overcast, Natural/Flat colour, and a palette slot rename that stayed visible on the Oak floor’s stained follower. [Flat Treatment](./evidence/gallery-flat-treatment.jpg) · [Palette](./evidence/editor-palette-slot.jpg) · [Dusk Stage](./evidence/gallery-dusk-stage.jpg) |
| Paint, surface scope, Space scope and shared Finishes | **Demonstrated.** Space paint covered six room surfaces and one Undo/Redo reverted and reapplied the coat. A separate floor Finish coexisted with the wall Finish. The shared Wall + Model mapping refusal stated the incompatible reach. [Shared wall refusal](./evidence/editor-uv-shared-wall-refusal.jpg) |
| Catalogue materials, pattern, per-target edits, Align | **Partially demonstrated.** Used curated plaster and Oak, adjusted floor Align and cancelled an adjustment with Escape, and saved an independent project-B mapping override. Targeted model correction and complete matched wall/floor Align evidence remain open. [Approved Align specimen](./evidence/prototype-align-floor.jpg) · [Destination mapping](./evidence/destination-independent-mapping.jpg) |
| Material Editor and custom textures | **Partially demonstrated.** Compared Original/Now, used Grazing and Relief inspection, explicitly resolved standalone roughness versus ORM green, confirmed the normal direction and registered three pinned images. Vendor alias recognition, placed World inspection, and model qualification remain open. [Resolved import](./evidence/editor-import-resolved.jpg) · [Relief and reach](./evidence/editor-uv-shared-wall-refusal.jpg) |
| Artwork, lighting, groups and reusable compositions | **G1/D8 previously accepted and corroborated.** Hung an existing framed work, generated Showcase using *Light it*, entered its Key member Card, placed Hanging Industrial Lamp and placed a private Showcase copy in project B. The earlier closeout verified fixture grants, saved placement, copy independence and Visitor rendering. The Light Card parity finding belongs to T2 Light authoring. [Showcase](./evidence/gallery-showcase-card.jpg) · [Destination rig](./evidence/destination-showcase.jpg) · [#451](https://github.com/Biskiq/spatial-sketch-editor/pull/451) |
| Private uploaded Finish reuse (G/U7) | **Previously demonstrated and corroborated.** #426 established matching 480×480 Sphere/Grazing RGBA, two independent destination copies and cold reopen after source project and Library deletion. Here three distinct destination-owned ready image records matched A’s SHA-256 pins. B saved a 0.7 m mapping override while A retained its original mapping. [#426](https://github.com/Biskiq/spatial-sketch-editor/pull/426) · [Destination Library](./evidence/destination-private-finish.jpg) · [Destination edit](./evidence/destination-independent-mapping.jpg) |
| History, temporary states and delivery | **Representative checks passed.** Space paint Undo/Redo, Import Cancel, floor Align Escape, curated draft Escape and Select tool replacement, Save/reopen and Visitor Preview exit worked. Draft target apply and stressed request sequencing remain open for the U6 matrix. [Draft](./evidence/editor-1024-library-draft.jpg) · [Saved project after recovery](./evidence/editor-cold-recovered.jpg) |
| R2 strict cold-open recovery | **Independently demonstrated.** One pinned image’s test backing object was unavailable. Load refused, a different file was rejected, the exact file recovered the same saved version and Undo remained empty. The pin stayed unchanged. R2 supersedes the prototype’s hatched cold open. R1 retains the existing caution amber and affected-target hatch for live issues. [Refusal](./evidence/editor-cold-cannot-open.jpg) · [Wrong file](./evidence/editor-cold-wrong-file.jpg) · [Recovery](./evidence/editor-cold-recovered.jpg) |
| Signed-in live drawer and targeted UV mismatch | **Open with reproducible failures.** The live drawer opened, then lost the recovery route. The UV path distinguished shared-wall refusal from model qualification failures, and never reached a successful targeted drawer correction. See findings 1 and 2. |
| Full U6 visual, interaction and functional parity | **Open.** Matched viewport captures cover representative states. Confirmed gaps stay with U6 under #405. The archived plan’s full acceptance rule still applies. The full state inventory is below. [#405](https://github.com/Biskiq/spatial-sketch-editor/issues/405) |
| Coarse pointer and physical iPad | **Open.** This review verified 820×1180 viewport layout with a fine pointer. #426 separately measured Chromium coarse pointer emulation, five touch points and 44 px Library source controls. Physical iPad touch, scrolling, focus and gesture arbitration remain unverified. [#426](https://github.com/Biskiq/spatial-sketch-editor/pull/426) |
| Catalogue distinctness and presentation | **Open.** 21 masters, 210 pairs per condition and 209 between-card pairs after the approved concrete variant. Stainless fails at 56/32/24 px, and the 256 px master falls short of 2× on measured desktop and portrait cards. [Full pair data](./evidence/catalogue-pair-sweep.json) |
| Integrated rendering and performance | **Representative visual delivery demonstrated.** Shared Scene content carried into Visitor Preview. World-sample correctness and full backend/device coverage remain open. The current [performance policy](../../reference/rendering.md#measurement-policy) suspends the older benchmark prerequisite. |

## Creator journey and product quality

*The Grain Gallery* is a 41.10 m² room with a stained Oak floor, painted plaster, a custom grain
accent wall, one existing framed artwork, a chair, Showcase and a qualified ceiling fixture. The
journey used existing assets. I saved the exhibition and opened its one-stop Guide in Visitor
Preview. Under Overcast, the work, accent wall, floor pattern and fixture read together. Dusk showed
greater contrast and a more pronounced pool of light. The saved overview camera makes the work
small and the near wall prominent. That is a framing choice. The Visitor route showed its own
controls and Exit returned to authoring. [Stage under Overcast](./evidence/gallery-overcast-stage.jpg) ·
[Stage under Dusk](./evidence/gallery-dusk-stage.jpg) · [Dusk Visitor entry](./evidence/gallery-dusk-visitor-entry.jpg)

![The Grain Gallery in Visitor Preview under Overcast. The exhibition artwork is masked.](./evidence/gallery-overcast-visitor.jpg)

Paint, Finish Cards and Library are coherent when the active pick and reach are explicit. The path
from catalogue detail to the draft editor and back is legible. The Material Editor loses some of
that coherence in its crowded fields and the placed World state. Lighting produced a useful
result, with a remaining design difference in the selected-light controls. The group UI worked
once found. *Save to My Objects* in the Group Card and *Saved groups* inside the Objects task
made the reuse route harder to discover from ordinary Browse. This is a residual Library/Objects
cohesion finding. [Objects task entry](../../../apps/editor/src/lib/authoring/adapters/scene/SceneTransformBody.svelte#L194)

The ordinary editing interactions were usable during the walkthrough. The long-lived model
analysis message and the disappearing Retry issue make those transitions feel stalled or resolved
when neither outcome is established. Qualitative observation supplies no timing certification.

## Severity-ranked findings

### 1. P1 — A live missing image can strand the creator and disappear from the ledger

**Owning capabilities** — U6 live repair and Assets content delivery.

1. With a signed-in test project already open, make one QA image’s backing object unavailable.
   Apply its Finish to one wall. The Head shows *1 to repair* and the drawer lists the affected
   surface.
2. Select *Open its Card*. Wall 1 opens as a header-only Card. Select the wall directly to reach
   its Finish, which reports *Image unreachable* and offers only *Retry*.
3. Retry while the backing bytes are still absent. The repair entry disappears. Save subsequently
   refuses because the image bytes are missing.

The drawer printed a serialized surface key where the approved design shows a readable wall and
side name. The capture also does not establish a visible affected-face hatch comparable to the
reference. The content route returns HTTP 503 for absent object bytes under a ready row. The live
classifier treats only 404/410 as unavailable and puts 503 in the Retry-only branch. Retry deletes
the recorded incident before reacquisition completes. Drawer focus requests a target Card, while
the normal Stage selection path opened the full Finish Card. The cold recovery in the matrix is
a separate, passing path.

[Production drawer](./evidence/editor-live-repair-drawer.jpg) ·
[Approved drawer](./evidence/prototype-live-repair-drawer.jpg) ·
[Header-only Card](./evidence/editor-live-repair-open-card.jpg) ·
[Direct-selection Card](./evidence/editor-live-repair-direct-card.jpg) ·
[Approved image Card](./evidence/prototype-live-repair-card.jpg) ·
[Save refused after Retry](./evidence/editor-live-retry-save-refused.jpg) ·
[Content route](../../../apps/api/src/routes/assets.ts#L268) ·
[Classification and actions](../../../apps/editor/src/lib/authoring/look/appearance-issues.svelte.ts#L123) ·
[Retry](../../../apps/editor/src/lib/authoring/look/appearance-issues.svelte.ts#L700) ·
[Card focus](../../../apps/editor/src/lib/authoring/look/finish-authoring.svelte.ts#L1067)

### 2. P1 — Model qualification blocks the UV journey and the repair write can miss the offending role

**Owning capabilities** — S8 target qualification and U6 repair, with Model Assets supplying pinned derivative facts.

1. Import the [two-UV oracle GLB](../../../apps/editor/static/s8-oracle/two-uv-glb.glb), select the
   visible model, resolve an uploaded material set and choose *Import & apply*. The editor reports
   that the object is still being analysed, including after Save and cold reopen.
2. Import unassigned and Paint the Finish separately onto the model and a wall. At *All 2*, changing
   to UV1 correctly refuses the incompatible wall.
3. Switch to *This object* on the two-UV mesh. Both UV1 and UV0 are refused as malformed geometry.
   A separate qualified one-UV chair reported unavailable host analysis on a UV1 edit.

The renderer can draw when authoring facts are missing. The cached URL path bypasses the analysis
callback, and analysis exceptions can leave the asset drawable. These are implementation failure
paths. The exact cause of the two-UV mesh’s malformed-geometry result remains to be isolated.
The repair action independently writes a Finish-level mapping and hard-codes unit repeat, zero
rotation and zero offset. A role mapping takes precedence. The correction can therefore leave the
offending mapping active and change unrelated sampling. That is a source finding. A complete
live repair write and its Undo are still due.

[Import targeting refusal](./evidence/editor-import-target-pending.jpg) ·
[Shared reach refusal](./evidence/editor-uv-shared-wall-refusal.jpg) ·
[Two-UV model, UV1 selection](./evidence/editor-uv1-two-uv-model-refusal.jpg) ·
[Two-UV model, UV0 selection](./evidence/editor-uv0-two-uv-model-refusal.jpg) ·
[One-UV chair editor state](./evidence/editor-uv1-one-uv-chair-refusal.jpg) ·
[Approved repair](./evidence/prototype-uv-repair-card.jpg) ·
[Model bytes](../../../apps/editor/src/lib/authoring/scene/model-bytes.ts#L137) ·
[Target analysis](../../../apps/editor/src/lib/render/materials/target-analysis.ts#L155) ·
[Mapping precedence](../../../packages/project-model/src/materials/resolve.ts#L156) ·
[Repair write](../../../apps/editor/src/lib/authoring/look/finish-authoring.svelte.ts#L1165)

### 3. P2 — Approved vendor names can omit the relief input

**Owner** — U6 Import and the shared proposal parser. Supply albedo, `nor_gl`, ORM and standalone
roughness, then choose ORM green. The sheet reaches *ready* from two images and omits the normal.
Renaming the normal to `_normal` and confirming the direction yields a three-image Finish. The
shared parser recognizes `normal_gl`, `normal_dx`, `orm` and `gloss`, and omits shorter approved
`nor_gl` and `arm` spellings. The omission can survive acceptance with an incomplete Finish.
[Ready state](./evidence/editor-vendor-normal-omitted.jpg) ·
[Approved D11](../../../prototypes/appearance-ux/index.html#L318) ·
[Parser](../../../packages/project-model/src/material-authoring/proposal.ts#L53)

### 4. P2 — Editor fields overflow and placed World inspection is unavailable

**Owner** — U6 Material Editor and the existing inspection host. Open the inside Finish of a
painted wall and choose Grazing and Compare. At desktop and 1024 px, the field column measured
283 px wide with 334 px of scroll content. Angle and offset controls can require horizontal
scrolling. The approved design uses vertical scrolling for that column. In the matched Painted
Plaster wall state, production disables *This World* with *Place it to see it in this room*. The
prototype enables it. The production component accepts a World sample and defaults it to null.
The bound Finish and draft props omit that sample. The World-versus-Stage rendering check remains
open.

| Production | Approved prototype |
| --- | --- |
| ![Production Painted Plaster wall editor, 1024 by 768](./evidence/editor-1024-wall-compare.jpg) | ![Approved Painted Plaster wall editor, 1024 by 768](./evidence/prototype-1024-wall-compare.jpg) |

[Desktop production](./evidence/editor-desktop-compare.jpg) ·
[Desktop prototype](./evidence/prototype-desktop-compare.jpg) ·
[Field sizing](../../../apps/editor/src/lib/authoring/library/LibraryMaterialEditorFields.svelte#L642) ·
[Editor props](../../../apps/editor/src/lib/authoring/look/appearance/library-draft-session.svelte.ts#L250) ·
[World control](../../../apps/editor/src/lib/authoring/library/FinishInspectionView.svelte#L335)

### 5. P2 — The selected Light Card uses earlier controls

**Owner** — T2 Light authoring. Select Showcase and enter its Key Spot member Card. The everyday
Card uses warmth/Brightness chips and a numeric Beam input, and its footer clips horizontally.
Approved Light & Sky rev 4 uses a logarithmic Brightness slider, continuous colour and a joint
Beam/Soft edge scrub row. The same production component uses numeric Reach for Point. This is
approved-design drift in the Light Card. Group selection, fixture qualification and repeatable
placement retain their accepted outcomes.

[Production Spot Card](./evidence/editor-spot-light-card.jpg) ·
[Approved Spot and Point specimen](./evidence/prototype-spot-point-light-cards.jpg) ·
[Design authority](../../../prototypes/light-and-sky-ux/index.html#cards) ·
[Card controls](../../../apps/editor/src/lib/authoring/adapters/light/LightCardFields.svelte#L228)

### Cross-track — Cloud first-save readiness

**Owner** — Cloud project lifecycle, with U6 as a caller. In a fresh project, Head reported *Saved*
while Rename still asked for a Cloud save. Reopening enabled Rename. The actions gate checks
`pendingSavedBase`, while other product readiness uses the Head Save snapshot. Live Relink also
uses `pendingSavedBase`. Verify its first-save behavior with the repair correction. The observed
failure was Rename. First-save Relink remains unverified.
[Actions and Relink](../../../apps/editor/src/lib/authoring/project-session/project-session.svelte.ts#L1204) ·
[Workspace readiness](../../../apps/editor/src/lib/authoring/workspace/host/workspace-host.svelte.ts#L682)

## U6 visual and interaction inventory

The archived matrix sets **1440×900 desktop**, **1024×768 with Index open** and **820×1180 with
coarse pointer**, with ±4 px positions, ±2 px controls, ±0.5 px type, exact mapped tokens and matching
scroll owner, focus order and copy. Evidence below is representative. In particular, portrait
layout captures here have a fine pointer and the Light & Sky capture is a design specimen.

| Archived state | Independent evidence and remaining work |
| --- | --- |
| 1. Object Finish Card | Catalogue, real imported model and reach entered. Full footer, icon and focus comparison remains open. |
| 2. Wall Finish Card and Align link | Inside Finish and Align link entered. Match geometry controls and Card focus at all sizes. |
| 3. Object Material Editor | Mapping, reach and exact fields observed during model checks. Full matched matrix remains open. |
| 4. Wall Material Editor | [1024 production](./evidence/editor-1024-wall-compare.jpg) / [prototype](./evidence/prototype-1024-wall-compare.jpg). Finding 4. |
| 5. Original/Now Compare | [Desktop production](./evidence/editor-desktop-compare.jpg) / [prototype](./evidence/prototype-desktop-compare.jpg). [820 production](./evidence/editor-portrait-wall-compare.jpg) / [prototype](./evidence/prototype-portrait-wall-compare.jpg). Split visible. Shared layout tolerances remain open. |
| 6. Grazing + Relief | [Production](./evidence/editor-uv-shared-wall-refusal.jpg). Channel display exercised. Matched presentation and reference pixels remain open. |
| 7. Changed fields and Reset all | Mapping changed and persisted in B. Check changed ticks, Reset all and one acceptance per gesture across viewports. |
| 8. Scrolled fields | Horizontal overflow confirmed. Recheck only the intended column scrolling, including focus at its end. |
| 9. Draft | [1024 production](./evidence/editor-1024-library-draft.jpg) / [prototype](./evidence/prototype-1024-library-draft.jpg). Escape and tool replacement kept clean Save and Undo. Target preview/apply, focus return and corresponding pixels remain open. |
| 10. Wall Align | Card link present. Complete the live ruler, grid, two handles, release and matched captures. |
| 11. Floor Align | Live floor handle/offset and Escape observed. [Approved reference](./evidence/prototype-align-floor.jpg). Complete matched Plan/Paper and release history evidence. |
| 12. Ambiguous Import | [Desktop production](./evidence/editor-desktop-import.jpg) / [prototype](./evidence/prototype-desktop-import.jpg), [1024 production](./evidence/editor-1024-import.jpg) / [prototype](./evidence/prototype-1024-import.jpg). Collision blocked registration. Index decision open. |
| 13. Import files disclosure | Disclosure control present. Verify the expanded table, ordering, role/error copy and focus at all sizes. |
| 14. Resolved Import | [Ready production](./evidence/editor-import-resolved.jpg). Unassigned import accepted. Direct registered model apply failed in finding 2. |
| 15. Clean Import | Finding 3 identifies an approved vendor case that omits relief. Clean one-action registration still needs proof for the approved aliases. |
| 16. Live repair drawer | [Production](./evidence/editor-live-repair-drawer.jpg) / [prototype](./evidence/prototype-live-repair-drawer.jpg). Finding 1. |
| 17. Live image repair Card | [Production direct selection](./evidence/editor-live-repair-direct-card.jpg) / [prototype](./evidence/prototype-live-repair-card.jpg). Finding 1. |
| 18. Live model repair Card | [Approved target](./evidence/prototype-uv-repair-card.jpg). Model qualification and effective correction remain open. |
| Readiness cases | No-anchor reason verified as UI copy. The same reason is shown for a placed wall. Budget fallback, Retry lifecycle and slow-read progress/cancellation still need targeted live evidence. |

## Catalogue revalidation and owner decisions

The [raw sweep](./evidence/catalogue-pair-sweep.json) records master dimensions, byte sizes and
digest checks. It applies F’s patch-mean ΔE00 < 3 and luminance SSIM > .95 failure rule to each
of 210 unordered pairs at each of 11 widths across three regions. It uses Sharp Mitchell
resampling and includes sample and central crops for sensitivity. The shipped presentation is
judged using the full-tile values below. In-app readability remains a separate check. The original [E7 method and failures](../../../apps/editor/assets-source/textures/s8-e7-distinctness.json)
remain available for comparison.

| Watch pair | 256 px ΔE00 / SSIM | Outcome |
| --- | ---: | --- |
| Painted Plaster / Matte Plastic | 3.623 / .503 | Pass at 256 px and sampled small full tiles. |
| Satin / Brushed Stainless | 2.570 / .777 | Pass at 256 px. Fail at 56 px 2.546 / .954, 32 px 2.557 / .964 and 24 px 2.555 / .963. |
| Smooth / Polished Concrete | 0.636 / .996 | Approved D1 variant within a single card. The raw pair is recorded and excluded from the between-card rule. |
| Satin Brass / Satin Gold | 4.571 / 1.000 | Pass on colour separation, with near-identical luminance structure. |
| Linen / Loop Carpet | 3.435 / .255 | Pass. Retains separation at all tested full-tile widths. |

There were zero between-card failures at tested full-tile widths from 256 to 96 px. All masters
were 256×256 PNG and matched their digests. The largest was 152,784 bytes. The largest full-tile
clipped fraction at 256 px was 0.20%, within F’s 1% limit. Library cards and labels were readable
in the sampled desktop, 1024 and portrait states. The small steel images were hard to tell apart.
Each entry still needs visual sign-off at every shipped size and crop. [Desktop Library](./evidence/editor-desktop-catalogue.jpg) ·
[1024 Library](./evidence/editor-1024-catalogue.jpg) · [Portrait stainless cards](./evidence/editor-portrait-stainless.jpg)

| Owner decision | Evidence, alternatives and recommendation |
| --- | --- |
| **Small-size catalogue differentiation** | Keep both steels with one bounded, versioned small-size crop or lighting trial, or take F’s qualified alternate if the trial still fails. Recommend the trial first so the two physical finish cues can be preserved. Review all between-card pairs, clipping and the actual tray/inline display after either choice. D1 only authorizes the concrete variant. |
| **D4 master density** | The 256 px master supplied 1.72× at 149.25 CSS px on desktop, 2.07× at 123.66 CSS px at 1024, and 1.83× at 139.75 CSS px in portrait. Keep 256 and approve a density exception, cap cards at 128 CSS px, or adopt a larger versioned master. Recommend the latter with the fluid layout. 320 px is a candidate for the measured widths. Qualify twice the real layout maximum, preserve the 256 KiB limit, and retain old 192 and 256 px items. |
| **Import modal and the Index lane at 1024 px** | The approved 940 px modal and production both intercept Index input at x=40, y=72, while ordinary Library can preserve the lane. Recommend an explicit Import-only blocking exception with captured target, modal focus and focus return. A lane-preserving redesign permits navigation and needs a rule for whether Index selection changes *Register on*. [Production](./evidence/editor-1024-import.jpg) · [Prototype](./evidence/prototype-1024-import.jpg) |
| **Paint and Library coexistence** | Shift-pick from ordinary Browse updates the pick and keeps the shelf open. Production leaves Paint inactive. The approved prototype arms Paint with both controls pressed. Recommend the prototype behavior with Paint limited to eligible Stage gestures and shelf/Index input kept separate. Verify normal pick and Escape from both entry paths. Retaining current behavior reduces arbitration and needs an approved design amendment plus effective Paint-state copy. [Production](./evidence/editor-1024-shift-pick.jpg) · [Prototype](./evidence/prototype-1024-shift-pick.jpg) |

## Architecture and bounded correction ownership

The accepted Stage operation remains the source mutation boundary for Paint and Finish authoring.
Layout supplies surface identity and Scene owns authored Finish assignments and Treatment. Import
captures a revision, verifies uploaded identity, rechecks target and revision after I/O, and then
submits the acceptance. The mixed Scene/Layout registration guard is the documented same-kind
constraint. Group placement uses the displayed candidate, a gesture lease and an exact revision
check. Reuse evidence supports immutable Library payloads with separately owned destination
resources. Stage and Visitor share the layout renderer and Treatment resolution. Texture views
use scope and Canvas generation identity, whole-set budget admission, unleased eviction and
idempotent release. Inspection rejects late generation results. The observed failures localize
to seams between authoring facts, current rendering outcomes and route state. They supply no
evidence for replacing the Stage, history, Library or renderer model.
[Stage authority](../../../apps/editor/src/lib/authoring/stage/stage-adapter-host.ts#L257) ·
[Import acceptance](../../../apps/editor/src/lib/authoring/materials/material-set.ts#L445) ·
[Group candidate commit](../../../apps/editor/src/lib/authoring/adapters/scene/group-copy-placement-session.ts#L425) ·
[Private transfer](../../../apps/api/src/form-library/transfer.ts#L350) ·
[Stage renderer](../../../apps/editor/src/lib/authoring/stage/shell/StageCanvas.svelte#L490) ·
[Visitor renderer](../../../apps/editor/src/lib/visitor/VisitorPreviewSurface.svelte#L413) ·
[Texture views](../../../apps/editor/src/lib/render/resources/finish-views.ts#L510) ·
[Inspection request generations](../../../apps/editor/src/lib/render/materials/inspection.ts#L447)

| Independent correction | Dependency and exit |
| --- | --- |
| **Assets + U6 live repair** | Agree on typed content outcomes before changing repair actions. Preserve the incident until a current draw clears it. Reveal the correct Finish/role through the normal Card path with human labels and affected-only hatch. Pass exact Relink with zero history, and Replace and *Use colour instead* with one Undo each. Include transient Retry and first-save readiness. |
| **Model derivative qualification + U6 UV actions** | Expose facts for the exact admitted digest on fresh and cached reads. First prove the two-UV positive and one-UV negative cases. Then correct the offending effective mapping without discarding its authored transforms, validate reach, requalify, and verify one accepted write. |
| **U6 Editor + shared parser** | Fit fields to their column, pass a qualified World sample into the existing inspection host, and extend the parser’s approved aliases while preserving explicit overrides. These can proceed independently of model and draw repair. |
| **U5/U6 shell** | Resolve Import/Index and Paint/Library owner rulings first. Use existing tool ownership, focus return and cancellation seams. Verify stale draft target and preview-to-commit equivalence. |
| **U1 catalogue and derivative density** | Apply the owner’s small-size and D4 rulings together. Version product derivatives, preserve inspection references and show existing private masters remain readable. |
| **T2 Light authoring and Cloud lifecycle** | Resolve the approved Card discrepancy with T2 Light authoring using existing intents. Handle the Cloud saved-state disagreement in its owning track and include the Relink caller in U6 verification. |

## Deferred work, unmeasured rows and retirement

- Preserve [F1–F4](../../plans/t2-look-atmosphere/renderer-follow-ups.md): World reflections,
  shadow near plane/per-mesh casting, painted ceiling reception, and diffuse transmission or
  emitter-linked Glow. Keep Industrial Wall Sconce and Modern Ceiling Lamp 01 deferred.
- Saved-item *Customise* stays in Creator Experience Convergence under the
  [owner ruling](https://github.com/Biskiq/spatial-sketch-editor/issues/405#issuecomment-7204255855).
  Additional material profiles, projections and publication activation retain their existing tracks.
- Keep #408’s phone authoring exclusion. Physical iPad and full backend/device correctness are
  unmeasured here. No release activation was part of this review.
- The older S8 cutover names Scene 12. Main now strictly admits **Scene 13 / Resources 3**.
  The earlier legacy migration, inventory and rollback campaign was removed by owner ruling.
  [Current Scene contract](../../reference/scene.md#L145) · [Resources](../../reference/resources.md)
- The [current performance policy](../../reference/rendering.md#measurement-policy) suspends the
  legacy mandatory matrix. Historical cold first-correct p90, first/warm edit p90, motion p95,
  texture-heavy resource peaks and device/backend accounting remain unmeasured here. The archived
  timing references were ≤1 s cold, ≤150 ms first and ≤100 ms warm Finish edits, and ≤2 display
  periods for motion p95.
  `perf:spot` covers grid-M/grid-L and cannot certify this texture-heavy journey. World
  sample vs Stage correctness, including the plan’s ≤2 patch ΔE00 check on observed backends,
  is an outstanding rendering check.

### Owner acceptance and plan retirement checklist

- [ ] Record the four decisions in #405 and update their approved design references. Retain R1,
  verified R2, the phone exclusion and the current performance policy.
- [ ] Pass live signed-in missing/corrupt image repair and the UV mismatch correction using
  qualified models, with the unaffected sibling, affected-only hatch, history, Save/reopen and
  first-save cases documented.
- [ ] Complete the U6 matrix with matched visual/interaction/functional evidence. Record physical
  iPad separately from emulation and resolve the Light Card gap with its owning capability.
- [ ] Pass the catalogue pair and display-size check with the approved treatment/density,
  clipping, versioned derivatives and private thumbnail compatibility.
- [ ] Complete applicable World inspection and representative Stage/Visitor correctness.
  Record formal performance rows using the current measurement policy.
- [ ] Obtain the owner’s final integrated acceptance, promote the durable contracts and preserve
  the evidence. Close #405 and retire the S8 plan only after that adjudication.

## Evidence provenance

The production editor code ran locally from the reviewed SHA using the signed-in API, database
and object storage. Native Codex computer use exercised actual product routes. The approved
prototypes were served separately. A reversible fault was restricted to a QA image’s backing
locator. The live fault and strict cold refusal were separate exercises. The cold test completed
with the exact original bytes and unchanged saved version. For reuse, the destination pins and
saved mapping were checked in accepted persistence as well as the editor.

Published captures use visible masks where the local exhibition artwork or its filename appears.
The gallery screenshots show the product state and placement, with the underlying artwork left
private. A few illustrative captures are cropped by the browser, including the 820 px vendor and
stainless screenshots. The matched Compare captures report the full target dimensions.

The review ran the architecture lane (16 files, **459 passing tests**) and focused editor suites
(14 files, **298 passing tests**) covering Finish planners, appearance issues, Align, texture views
and retry, tile derivatives, group-copy placement, Paint and Scene Finish parity. The browser
observations and stated limitations remain the basis of the product verdict.
