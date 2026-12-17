# Scene — object composition and appearance

**Owns:** object definitions, placed instances, native forms, materials/Finishes, lights, world
presentation, clusters and `surfaceFinishes`. The Scene unit is Camera-free and world-local.
Camera Views and connectivity live in the Camera unit; Experience owns editorial order.

## Placement is world-local

- Scene entities and clusters reject `roomId`. There is no Room-owned placement and no room-frame
  projection branch. Placement-local bounds and footprint derivation are project/world space.
- **Architecture rooms are not scene entities.** Layout owns them.
- **Support.** Every Scene planner resolves support through `resolveSceneSupport`: the compiled Room
  floor or floor-region `top` that covers the point, otherwise the Layout's explicit horizontal
  datum. Placement therefore needs no enclosure, and an operation that must keep another resting
  elevation refuses rather than moving vertically.
- **Pointer Place** resolves the nearest **visible** upward face along the actual ray: a Room floor
  or a floor-region top. Walls, Layout objects, Scene primitives/forms and a region slab's sides and
  underside occlude it; an overhead region is never upward support. Imported model meshes and model
  placements are outside the current occluder implementation — the seam does not ray-test model
  geometry, so a pointer ray can pass through an unoccluded model. The hit's world X/Z is snapped and
  the canonical Layout query is repeated there, so the accepted elevation and its generation come
  from that query — never from a mesh hit's Y. If snapping moves the pose off the chosen surface,
  Place refuses instead of silently dropping to another elevation. The accepted choice is pinned
  through candidate and commit. An ambiguous point asks the creator rather than picking one. When no
  visible upward face resolves, holding Alt asks for the working horizon instead: the captured free
  choice is generation-qualified, carries no Layout witness, and only a new-object placement accepts
  it.
- **F.1 witnesses.** Placement names the witness that actually supported the pose:
  `layout:room-floor` for a Room floor and `layout:region-top` for a region, with the Room/region
  subject, generation and sub-reference. A coplanar Room floor and region top merge into one support
  with both witnesses. Region move and Erase remain Layout-only writes: Scene bytes do not change,
  and `countSceneRootsOnFloorRegion` supplies the derived contact count on demand.
- **Plan input.** Plan authors world X/Z and supported yaw; **Y is resolved** from the selected
  support elevation plus the asset's normalized grounding/contact offset. Pitch, roll, scale and
  other non-Plan components come from shared canonical creation defaults or normalized asset
  metadata, never ad-hoc Plan resets. For an existing entity edited in Plan, Y/elevation, pitch,
  roll and scale are preserved unless the explicit operation owns one of them. The same placement
  intent plus the same support choice produces the same canonical pose whether the pointer evidence
  came from Plan or 3D.
- **Transient support is not attachment.** Support resolution is a read-only calculation; it does
  not transfer ownership from Layout to Scene and does not persist a cross-document support link.
  Persistent wall/support relationships need their own delete/move/history/cross-document contract
  before approval. A stored transform remains authoritative for rendering, bounds and serialization,
  so a derived representation may legitimately differ without changing it.
- **Preview equals commit.** Ghosts and helpers are absent from serialization. The final preview
  equals the commit within **1e-6 world units / radians**. One drag is one entry; invalid, no-op and
  cancelled gestures are none; undo and redo are exact. Support choice is resolved in the preview
  candidate and that validated candidate is committed; late invalidity refuses or rolls back.
- **View-independent selection.** Committed Scene selection is view-independent. A Plan ↔ 3D switch
  does not clear, recreate, reorder or remap selected entity ids while those entities exist, and
  creates no history entry. An entity that cannot be represented truthfully in Plan remains
  canonically selected; Plan refuses unsupported manipulation instead of deleting the selection or
  inventing a proxy. A shared multi-selection operation does not silently drop ineligible members:
  unless a future capability defines partial-operation semantics, the operation is refused for the
  whole selection. An unfinished interaction is cancelled by its owner before a reading change;
  the cancellation writes no history and preserves committed selection.

## Local object definitions

A native form can become an assembly in place. The placed root keeps its Scene ID and
world pose. Its original form becomes the first part at the identity pose. An assembly
stores its pivot, upright pose and exact definition reference in Scene. The local resource owns 1–128 total literal parts and linear repeat members with opaque IDs,
a rigid pose in the root frame, and a tagged native form with a catalogue Finish. Each part
stores its own shape scale. The root has rigid movement and yaw with no scale field.

**Parametric assemblies and stable repetition (`edit-object-parametric`).** An object definition
may declare up to 16 typed parameters (`length` in metres or bounded `integer`), up to 128
local port bindings (`affine-length` sums `c + Σ(k_i · p_i)` in canonical parameter-ID order, or
direct `integer-parameter` count), and up to 16 linear repeats (axis X/Y/Z, origin, spacing
≥ 1 mm, and ordered member records with opaque IDs and suppression state). A bound port is its
sole writer; **Make binding independent** captures the evaluated value into the literal source
and removes the binding atomically. Repeat count increases append fresh IDs and decreases retire
tail records; suppressing keeps the slot and makes F.1 return `repair-required`; **Make member
independent** suppresses the slot and creates a literal part at its evaluated pose with `replaced`
correspondence. Evaluating an assembly checks leaf (≤ 100,000) and expanded (≤ 1,000,000)
triangle budgets before allocation. F.1 resolution answers a member-qualified `componentId`:
an active member resolves to the root entity, a suppressed member returns `repair-required` and a
retired member `missing`. No admitted persisted reference owner authors such a reference yet — an
Experience Presentation subject names a whole Scene entity or Layout element and refuses a
component (`component-not-admitted`) — so member qualification is a read-and-resolve capability,
not a promised consumer.

Stage, Plan and Preview draw the same evaluated form bodies. A part is addressed by its
root entity ID and F.1 component ID. Part edits preserve the root pivot and other part IDs.
Place on floor re-grounds the complete object using the union's lowest contact. Removing
the last part is refused. Duplicate creates a new root, definition and part IDs. Deleting
the final use removes its definition and exact lock in the same accepted operation.

**Reuse (`place-object-definition-copy`).** One saved object-definition item inserts as a
detached assembly: the payload carries the strict library item, its display name, world X/Z,
yaw, the captured union contact and complete explicit remaps of old-to-new part/member,
parameter, binding and repeat IDs. The planner re-reads the item through the shared codec,
re-evaluates its contact and refuses a disagreement, proves each destination
root/definition/revision/part ID is fresh, re-resolves support from the accepted Layout and writes
the root, definition resource and exact lock in one accepted result. `Insert copy` arms this
planner on the ordinary Place session, so the ghost is
every authored part at the destination's resolved support and Escape, Cancel or a reading change
disarms without writing; `Open editable copy` inserts at a new project's datum. The root stays
upright with yaw and a support-owned Y, matching the landed placement family. A copy holds no
reference to the library item, so deleting the item cannot break it, and repeated inserts
re-identify every part rather than sharing a mutable definition.

## Entity kinds

| Kind | Contract |
| --- | --- |
| **Model** | Catalogue asset or a model resource pinned in the same envelope; world-local. Catalogue models may declare `Asset.footprint {width, depth, outline?}` in metres relative to the pivot; a missing or invalid footprint is ineligible for Plan projection. `defaultScale` and `defaultRotation` are already reflected and are not applied again. |
| **Primitive** | `box \| plane \| cylinder \| sphere`; dimensions finite and greater than zero. |
| **Form** | Authored native outline, optionally pierced by explicit inner hole loops, evaluated by `@portfolio/geometry-core`. `FormMesh` is derived, deterministic, renderer-neutral and never serialized; the editor derives normals and metre UVs. |
| **Light** | Point, Spot or Area (G1). A Point may pin a Type C photometric profile. The Sky owns the only Sun; a `directional` entity refuses with `unsupported_light_kind`. |
| **Artwork** | World-local centre and rotation, tagged image source with its immutable P20 id and oriented pixel dimensions, one authored width in metres; height follows the image aspect. Optional frame `{style: none\|thin\|gallery\|float, mat, color}`; absent is the canonical no-frame/no-Mat default, and a present none/no-Mat record canonicalizes away. Frame/Mat dimensions, generated geometry and physical colours are never serialized; they come from one real-world table at render. Artwork Library entries live in the Scene unit and survive deletion of a hanging. A hanging carries its own entity id and pose; it has no Finish, uniform scale or persistent wall host. Wall snapping sets the placement pose from compiled wall geometry; eye-line and neighbour guides are editor-only. Undo/redo restore accepted Scene records while P20 retains the bytes. **Replace image** changes the hanging's source in one accepted write and preserves identity, pose, frame and a custom name; the old shelf entry and bytes remain. |

**Native forms.** `form` holds either `generator {kind:'extrude', plane:'plan'|'elevation', outline, extent, holes}` or `generator {kind:'revolve', axis:'x'|'y'|'z', seam, outline}`, a keyed
`outline` of 3–256 anchors, `extent` in `[0.001, 100]` m (for extrude), a per-axis `scale` in `[0.01, 100]` and
`nextKey` greater than every outline and hole key. Anchors are unique positive integer keys with
coordinates inside ±50 m; the profile is validated exactly (edge length, collinearity, simplicity,
winding) and a rejected outline refuses with its issue code and anchor keys. A `revolve` generator
turns a closed meridian (`u >= 0`, at most one contiguous on-axis run, no holes) a full turn around
its local axis using a pinned 64-step table, welding the geometric seam and emitting `region = 2 + segmentIndex`. A form refuses an
entity-level `scale` and `roomId`: its size is `form.scale`, so size has one writer.

`generator.holes` is the required, possibly empty array of explicitly authored inner loops. Each
hole has a stable positive `key` and a straight closed `outline` of 3–256 anchors with unique keys;
the outer outline and all holes share the 256-control limit, with at most 8 holes. Every hole lies
strictly inside the outer profile and at least 1 mm from it and every other hole after `form.scale`;
crossing, touching, nesting and zero-area loops refuse before triangulation. Moving anchors preserves
a loop's key, order and count. Deleting and redrawing a hole retires its identity: a new loop and
its anchors take fresh keys at or above `nextKey`, and `nextKey` advances. The same identity rule
applies whether the form is a Scene root or a part inside an assembly. Cap triangles are made
conforming before admission: any cap edge that passes through a retained loop vertex is subdivided
at that vertex, so the cap's boundary chain and each loop's own side run use the identical loop
vertices. The caps use profile-plane coordinates, each loop's sides use its own arclength and depth
UVs, and a closing seam duplicates the final UV. Stage, Plan and Preview draw the opening empty;
an upright form's Plan footprint carries the hole rings for picking and Paper draws them as
outlines, never as filled proxies. A non-upright form's Plan reading is its projected triangle
union, which has no untransformed hole rings. Whole-object Size revalidates separation at the new
scale.

- `create-form` creates one form. `set-form-size` writes a full per-axis scale resting on the
  evaluated contact. Move, Turn, Place on floor, Duplicate and Delete use existing planners.
- **`place-form-copy`** inserts one **detached** editable copy from a My Objects item: the payload
  carries the strict library payload, world X/Z, yaw and the captured contact; the planner
  re-validates the payload, re-evaluates that contact, refuses a disagreement, re-resolves support
  from the accepted snapshot, allocates a new entity id, writes the saved source verbatim (keys,
  scale and `nextKey` included) and returns one accepted result. The copy carries no resource, lock
  entry, reference or other link to the library item. One history entry; Undo/Redo is the ordinary
  F4 path. `resize-on-floor` refuses a form because uniform scale would contradict `form.scale`.
- A selected form offers three per-axis size rays (Width, Height, Depth); a ray previews through
  `set-form-size` and release commits one intent, while the Card's per-axis fields remain the one
  writer for exact values. Evaluation is deterministic and cached in the editor; Stage and Preview
  draw the same mesh. Publication refuses a form in the cold release check until T4 admits it.

**Clusters.** Named member-id groups rendered flat by the visitor. They are **not** a durable
assembly/instance model: membership only, one group maximum, no nesting, no Three parenting as an
authored hierarchy, and no linked prefab or instance model. Reusable group templates live in the
owner-scoped, project-independent My Objects Library, outside the project envelope and the
Resources unit; Scene stores no template, library id or provenance link. A Scene 13 cluster is the
G1 group record: `id`, `name` and at least two ordered `memberIds`. Deleting entities cleans
references and selection through one Scene authority; no dangling member survives.

- **Create, ungroup and rename** write exactly one cluster. Create captures the cluster id, member
  order and name; every member must be ungrouped and individually movable. Ungroup removes only the
  cluster; rename writes only its name.
- **Transform** is all-or-nothing. Move and Turn are resolved about one captured pivot, every member
  keeps its Y, and upright floor members turn by an exact yaw add (their sub-tolerance pitch and
  roll are preserved). Lights and Artwork move rigidly with no support check. Every other member
  revalidates support from the accepted Layout: a resting member must find its unchanged base at
  the destination; a lifted member takes the highest support at or below its base and ignores a
  surface above it. **Resting or lifted is decided at the origin by that rule, from the encoded
  pose alone:** a base that no support meets is lifted above the highest support at or below it,
  and a support within the coplanar tolerance of the base — including a platform top just above it
  at a seam — is the support it rests on, so an accepted pose remains operable by the next Move or
  Duplicate. The captured support choice is applied at the destination only; an origin that also
  has a higher support beneath it cannot veto a choice the destination yields, and a stale choice
  still refuses. Explicit reseating is unchanged: *Place on floor*, `set-lift` and placement keep
  their prior origin reading and remain the only operations that change a member's Y. Any member
  failure refuses the whole operation and names the member, the destination and the available
  elevations. Turn does not re-ground.
- **Duplicate** is member duplication, not group duplication: it appends one independent copy per
  member at the deterministic **+0.5 world X/Z** offset, each copy's captured id paired to its
  source member, then appends one cluster with the captured id and the same name. Copies preserve Y, rotation, material sharing and
  unrelated records; the source cluster and its members are byte-identical. Support is validated
  for every copy before one commit, so an invalid batch leaves the document unchanged.
- **Erase** removes every member, the cluster and any Experience Presentation subject that names a
  removed member in the same candidate and the same Undo. A member duplicated on its own (outside
  a group operation) is an independent, ungrouped entity and does not change the source cluster.
- **Create light rig** appends exactly three lights validated by the single-light gates and one
  cluster, with every captured id in the payload. Nothing is allocated by F4.

**Reusable group placement (`place-group-copy`).** A strict group template is composed as a rigid
copy about one captured, axis-aligned origin. The intent carries one captured entity id per template
member and one captured cluster id; the planner validates and consumes those ids rather than
allocating identity. It revalidates each support-bearing member against the accepted Layout and
appends ordinary Scene entities plus one ordinary cluster in one accepted write and one Undo. A
failure refuses the whole copy. Lights do not need support; models use their admitted, recorded
contact rather than live bounds. The placed group has no link to its library item.

- `support` resolves the ordinary floor support at `worldXZ` (or the Layout datum) with the same
  support-choice rules as `place-object`. Saved groups use this origin, preserving each member's
  height above the destination support.
- `overhead` resolves that floor support first, then uses T1's `queryOverheadSupports` on the same
  compiled snapshot and generation. The lowest overhead candidate above the floor support sets the
  origin Y. No pointer-hit Y, ceiling field or rendered mesh supplies height; no candidate refuses
  `no-overhead-support` and query errors remain their own refusal codes.
- `wall` takes the editor-derived world position and yaw from a near-vertical wall hit, as
  `artwork-place` does. Members are support-validated, but no wall relation is stored.

Each member position and rotation is composed rigidly with the captured yaw. Model members grant or
reuse their distinct shipped asset records under the Resources identity and grant invariant. A held
incompatible grant refuses the whole placement; the planner never rewrites it.

The current Scene unit is format 27; format 17 lacked authored holes, format 18 lacked the optional
`environment.reproduction` display response, format 19 added `reproduction`, format 20 admits
the `revolute` native form generator alongside `extrude` (`holes` array required on `extrude`),
formats 21–23 carry the LF4 geographic sky and the E1 atmosphere, format 24 admits the G1
Area light and pinned Point profile, format 25 admits the E2/G1 finite Area in-scatter path
over fog volumes, format 26 adds the X1 illustrated and painterly presentations, and format 27
adds the miniature presentation. Scene 26 migrates on read to 27 unless it carries a miniature
record; every other Scene version refuses with `unsupported_format_version`; no
reader converts a Scene 12 cluster into a group or a pre-17 form into a pierced one.

**Lights.** `color` is `#rrggbb`; `intensity` finite ≥ 0; `range` finite > 0; `angle` in `(0, π]`;
`penumbra` in `[0, 1]`. Point lights reject angle/penumbra; spot lights require angle. Editor-only
helpers mount for selected lights only and are never serialized: the emitter body has no scale
control and no screen-space range gizmo; a selected Point may show a derived reach ring, a selected
Spot a derived far-cap rim plus cone edges. Those are line-only frustum instruments, not handles that
scale the light. Exact Reach remains a Card field. An editable spot half-angle is presented in
degrees against canonical radians.

**Shaped fixtures (G1).** An Area light `{light:'area', color, width, height, flux, castShadow}` is
a one-sided uniform Lambert rectangle of `width × height` metres, each in `(0, 20]`, centred on its
holder and emitting along the holder's local −Z. It refuses `intensity`, `range`, `angle`,
`penumbra`, `profile` and an entity `scale`: size has one writer. `flux` is `{unit:'lm', value}` or
`{unit:'relative', value, lumensPerUnit}` (the calibration that makes a relative value physical);
luminance is derived, never stored: Lᵥ = Φᵥ / (π · width · height). A Point may carry
`profile {table}`, a bounded IES LM-63 Type C table (`TILT=NONE`, ascending vertical angles from 0
to 90 or 180°, a horizontal set of 0, 0–90, 0–180 or 0–360° with its declared symmetry, a positive
candela multiplier and a non-empty licence). Its `intensity` keeps the candela unit and names the
intensity along the table peak, so I(ω) = intensity · h(ω) / h_peak; admission preserves the
table's absolute candela, and only an explicit flux edit renormalizes. Group templates refuse both kinds until they gain a member shape. Raster playback draws an
Area as an unshadowed analytic `RectAreaLight` with a decorative, non-emitting luminous face that
shares its source id, and a profiled Point as the isotropic Point of equal flux. The settled
transport (D1) samples the true rectangle and profile with finite shadow segments; see
[G1 qualification](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/g1-qualification/README.md).

## Transforms and validation

- `position` and `rotation` are required finite `Vec3`; `scale` is optional, finite and greater than
  zero (`invalid_scale`). Scale is a single scalar — there is no per-axis scale field in the schema.
- Primitive dimensions must be finite and greater than zero (`invalid_dimension`).
- **Allowed keys only.** An unknown property on a document, entity, cluster or resource is rejected,
  so a document carrying a retired field does not silently load.
- **Display response** is optional `environment.reproduction`: absent is Calibrated; `{ kind: 'spatial-v1',
  exposureEV }` (finite, `[-12,12]`, unknown keys refused) opts into the Spatial shoulder (`k = 0.75`) at
  presentation. It is not an optical input. `scene-reproduction-set` writes it; Calibrated removes only
  the field, and every Sky, Look and Treatment writer carries it through. Scene format is 20.
- **World presentation** is optional `environment`. Sky records provenance (`preset`), time in
  `[0,24)`, noon heading in `[0,360)` clockwise from world −Z, noon elevation (`arcHeight`) in
  `[20,80]`, haze percentage `[0,100]`, exposure EV `[-2,2]`, softness and Moon strength `[0,1]`.
  `sunShadows` controls the shared Sun/Moon light. `skyColor`, `groundColor` and `moon.color` are
  lowercase `#rrggbb`. Invalid fields refuse with `invalid_sky_field`; unknown keys with
  `unknown-key`. Studio at its default heading/settings and an empty environment normalize to
  absence. `treatment` admits `flat-colour` and `clay`.
- **Texture URIs** are safe root-relative public paths: no scheme, `//`, backslash, query or
  fragment, control characters, `.`/`..` segment, and stable under repeated percent-decoding.
- **Palette.** At most eight ordered slots; `id` a stable non-empty id (≤64 characters), `name` a
  non-empty label (≤40), `color` a lowercase literal. Duplicate ids refuse; an empty palette
  normalizes to absence; a follower must name a slot in the same Scene. The write that creates the
  first follower also creates the palette; deleting a slot converts its followers to literals holding
  the slot's last colour in the same write, so `unknown_palette_slot` is unreachable from the UI. A
  curated Look seeds a palette only when the World has none; an existing palette always wins. **Adopt
  palette** is the only colour mover: every literal Finish without an image tint becomes a follower
  of the nearest slot in CIE Lab ΔE76 in one undoable write, revalidating each literal, slot id and
  colour against its recomputed plan (`stale-adoption` on a mismatch). Image tints and inherited
  colours are counted, never rewritten. Lights, Sky colours, Artwork and frames stay literal.

## Finishes and surface assignments

A Finish is `{id, name, base, overrides?}`. Its base names one curated `catalogue` id or one project
`material` definition by recipe digest. Sparse `overrides` may set `color` (a lowercase literal or a
`{slot}` follower), `roughness`, `metalness`, `occlusionStrength`, `normalScale`, the set `mapping`
(`target`, `surface` or `uv`) and per-role `maps` (`color`, `normal`, `roughness`, `metalness`,
`occlusion`). An absent field inherits the base; **`null` explicitly disables one base map**; an
empty override container is never persisted, so canonical bytes hash authored content only. A map
override binds a Scene texture. A colour is a lowercase `#rrggbb` literal or a `{slot}` follower;
the unit validator owns follower closure because it is the only reader holding the palette.

- **Guard:** the F4 Finish patch refuses a patch that sets `normalScale` (or resets the normal map
  while leaving an authored `normalScale`) when no normal binding remains
  (`normal-control-without-normal`).
- Mappings: a `target` or `surface` mapping carries a metric (`tileMeters`, `rotation`, `offset`); a
  `uv` mapping names a native UV set, repeat, rotation and offset. Rotations normalize to `[0,2π)`
  radians and offsets to `[0,1)`. The codec does not tie `normalScale` to a normal map: a disabled
  normal map keeps its stored strength dormant.
- A project texture's Scene `id` is its logical asset id: `/project-assets/{assetId}` requires
  `id === assetId` (`texture_id_mismatch`). One image has one Scene texture record, so Finish maps
  sharing an image share one release pin. Material definitions live in the resources unit, never in
  Scene.
- **Curated catalogue ids are append-only.** Each id's complete definition (`fallbackColor`,
  roughness, metalness, `normalScale`, tile size, texture URIs) is immutable; a changed curated look
  needs a new id and the old one stays resolvable.

**`surfaceFinishes`.** Optional, nonempty, sorted and unique assignments to canonical Layout
`wall-side`, `room-floor`, `room-lid` or `region-face` references. A Region face must be `top` or
`underside`; **`edge` is refused** (`unknown_surface_face`) because a perimeter strip has no Finish
face. Each assignment names exactly one curated `materialId` or non-pristine `materialInstanceId`;
an empty field is omitted. Unknown reference kinds, duplicate identities, unsorted records and
non-normal Finish references refuse. Assignments resolve through the canonical Layout surface API,
use the Layout default when absent, and keep shared Finish/material-instance identity through
topology lineage. Retired identities are pruned in the same accepted topology edit; **dormant lids
stay assigned while open to sky**; a loaded unresolved reference stays diagnostic and renders the
default.

**Finish Card.** The Card header stays the selection; which surface is open is Card-local session
state. Every control is one `scene-finish-patch` (rename: `scene-finish-rename`), so one Undo
restores it. A slider previews render-only on every reached user and writes once on release; Esc,
deselection or a reach switch cancels with no write.

- **Reach is shown before the edit.** A curated Finish on one user materializes; on several it
  defaults to *This*. A project Finish on one user edits in place; on several it defaults to *All*
  (in place) and *This* copies. *All* on a curated Finish reaches **same-kind users only**; the Card
  says how many of the other kind keep it. While *All* is chosen, other reached users draw as
  Paint-tone proposals (a surface outlines its owning Wall or Room). The patch carries the inspected
  users; if Paint changed them meanwhile the write refuses, the Card re-reads reach in place and
  nothing changes.
- **Colour modes:** Natural (no colour), Stained (colour over the kept colour image) and Painted
  (colour with the image removed, structurally a colour coat). Plain bases offer Natural/Painted.
  Chips follow palette slots; `+` writes a literal.
- **Sheen** is Matte/Satin/Gloss over effective roughness (factor × the base map's scanned mean)
  against per-family targets. **±0.05** shows a step; anything else reads Custom; a step needing a
  factor above 1 is disabled; the original step resets roughness.
- **Swap** sets a curated base and keeps the treatment (colour mode re-derived, effective sheen,
  metal, direction; real size reset). An untreated swap collapses to the curated Finish. **Naming:**
  `Material · Colour[ stain][ · Sheen]` regenerates while the name is still generated; a renamed
  Finish keeps its name. Curated names are not editable. *More* keeps exact roughness, Metal, the
  colour image and tile size/direction through the same writer and reach.
- **Colour image:** one P20 image per Finish, its Scale in metres and Direction. The image is a
  `scene.textures` record plus one pinned `texture` resource, created with the Finish in one write;
  Cancel, refusal or Undo leaves the asset under P20 retention and writes no Scene state. Mapping is
  per object kind: a Form's UVs are metres, a primitive's repeat is its authored face size × the
  entity's uniform scale (box sides use width × depth), and a model hides Scale and Direction because
  its own UVs are authoritative. Scale writes `tileMeters [s, s × h/w]` from the image aspect, or
  `[s, s]` with no aspect; Direction writes radians normalized to `[0,2π)`. A map-less Finish shows
  neither. **Remove** deletes the image and restores the base's colour rule. Under Flat colour the
  image keeps its authored colour field and drops its base map; there is no average colour.

**Looks.** Curated Atmosphere + Treatment tiles in the Environment popover, a Natural / Flat colour
/ Clay switch and explicit palette adoption. A Look is **not stored**: identity is an exact
`(sky, treatment)` match with the noon heading ignored. `scene-look-apply` writes the Look's Sky at
the World heading, its Treatment and its palette only when the World has none;
`scene-treatment-set` changes the resolve-time tag alone; `scene-look-restore` puts back the
environment captured by the previous Look apply (session-scoped A/B; any other environment write
clears it); `scene-palette-adopt` moves literals to followers. Each is one record and one Undo.
Treatment covers resolver surfaces, imported models that keep their own materials, and default
Layout floors, ceilings and walls; it never reaches Artwork, the Sky, lights, the plinth, door frames
or editor marks.

## Codec boundary

`packages/project-model/src/scene-codec/` is the unit's one codec:

```text
index.ts          public barrel: validate/parse/serialize + public types
readers.ts        shared leaf: typed JSON readers + JsonRecord
parse-entities.ts entities, materials, textures, clusters
parse-document.ts nodes, waypoints, connections, timing, semantic validation
canonical.ts      clone helpers + deterministic serializer (consumed by index only)
```

- **Only `index.ts` is public.** Consumers import from `@portfolio/project-model`. The app seam is
  `apps/editor/src/lib/content/scene.ts`, which re-exports the barrel and supplies catalogue
  validation options from `scene-validation.ts`. No consumer imports siblings. The boundary is a
  convention (`@internal` JSDoc), not module-system enforced; restructuring files is safe while the
  package surface is unchanged.
- **Connectivity context.** `SceneValidationOptions.connectivity` defaults to `single-component`: a
  direct Scene document requires every edge-bearing navigation node in one connected graph. A
  Camera unit explicitly uses `independent-components` through the one named
  `CAMERA_UNIT_SCENE_VALIDATION` constant; Camera-unit admission and its runtime Scene projection
  force that policy after merging host catalogue options. Only the global reachability walk is
  skipped in that context — reciprocal adjacency, one direct edge per unordered pair,
  endpoint/anchor/timing/pose checks and unknown-field refusal are unchanged. The choice is an
  internal validation context, never an authored setting, and introduces no second graph or route
  evaluator.
- **Catalogue seams.** The pure model cannot know which asset or material ids a host ships, so the
  host injects policy through `SceneValidationOptions` / `withSceneValidationOptions`. An
  unresolvable entry fails by name (`unknown_asset`, `unknown_material`, `invalid_fallback`).
- `validateSceneDocument` separates structural issues, repairable authored diagnostics and
  executable resource closure. Closure refuses F4 acceptance, Save and release.

## Material and light semantic gaps

- S4a closed whole-object Finish authoring remains: the Library lists curated and project Finishes
  and Paint assigns one whole object per click. Project Finishes follow the assignment normal form:
  primitives and Forms carry no needless instance, a model reaches a curated Finish through one
  pristine instance, and a pristine instance with no user is collected in the same write. *Model's
  own* deletes the instance and restores the imported material.
- Whole-object assignment replaces all mesh materials and does not promise imported glass/alpha
  preservation; clearing a model assignment restores the imported appearance.
- Arbitrary UVs expose unsupported metric controls with a reason rather than an automatic
  projection. Shader/node graphs, a slot editor and texture painting are not current capabilities;
  they enter, if admitted, through the appearance authoring destination in
  [architecture](./architecture.md#appearance-authoring).
- Remaining gaps: per-face and Wall painting (T5/S5) and approved PBR map sets. Save and cold Load
  verify the complete Finish/Artwork image closure through the shared project-image enumerator.
- An editor assist light is visibly session-only and off for comparisons and visitors.
  PMREM/environment caches are derived renderer resources with scope, reference counts and
  asynchronous cancellation — never authored Scene truth.
- **Static-model source drift.** Delivered bytes are authoritative for actual loading: cold model
  load uses the retained compatibility source even when the live catalogue changes or disappears, and
  an already-published release keeps its retained static mapping. Attribution survives into library
  and publication output. A missing, failed or corrupted resource is visible and never silently
  accepted; provider/signed URLs are not the durable source. Fallback resolves separately and
  visibly. A render-ready derivative is never advertised as a preserved semantic assembly.
- **Truthful ingest.** Ingest declares which structure, clips, material slots, pivots and metadata
  survived and which operations are supported, and retains source bytes and conversion provenance
  where later reprocessing requires them. Names and indices locate data inside one source revision;
  they do not prove continuity across re-export.
- **No renderer upgrade is implied.** The renderer dependency baseline is a conditional choice made
  at implementation freeze. Scoped caches, reference counts, clone ownership and asynchronous
  cancellation are preserved; recursive disposal or ownership is never inferred. An optimization
  that does not reproduce under measurement is not adopted, and a benchmark family with no enforced
  threshold is not a regression guard.
