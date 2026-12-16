# Horizon Clock · design handoff

**Decision requested** — Accept this interaction design for geographic Worlds. Review the private library proposal separately. Production implementation requires explicit owner authorization. [Review the specimen](./README.md) · [Issue #361](https://github.com/Biskiq/spatial-sketch-editor/issues/361)

## 1 · Where it lives

Keep the Stage available for picking. Enter with Select, a closed Card and the compass off. Preserve the current subject, tool eligibility, camera and level when opening the Card. A geographic World supplies the initial values. Opening either surface must never replace a legacy sky, convert Studio or write defaults. In another sky family, retain its existing entry and offer explicit geographic setup or preset application with a replacement summary and Cancel.

| State or action | Visible result | Recovery |
| --- | --- | --- |
| Closed | The existing 48 px environment medallion sits 10 px from the lower right. Light & Sky stays discoverable by name in World tools. Suppress the redundant medallion while the compass strip is present. | Either entry opens the Card. |
| Card open | Keep the title, − and × fixed while content scrolls. Preset and Natural / Custom come first. The clock is the largest target. Body readings, season, place and weather follow. | − or the active Light & Sky command minimizes. × dismisses. Neither affects the compass. |
| Minimized | One 48 px high live summary replaces the medallion. Show the body glyph, local minute, place, weather and Custom when applicable. Above the strip, clear its entire measured height. | Press the summary to restore. × dismisses the summary. Truncate the place first. Expose the complete reading on focus. |
| Sky compass on | One lower strip, plus spatial ink whenever it fits. No Card dependency. Remember the anchor through camera changes. | The strip’s ×, Sky compass again or Select hides both strip and ink. The Card stays as it was. Resummoning finds space on the current level. |
| Place | Identify the active floor. Accept one clear point, leaving the previous anchor intact after a refused pick. Nothing authored moves. | Escape or Cancel abandons placement. Find space searches again without moving the camera. Only Frame deliberately recomposes the view. |
| Withdrawn | Remove the entire dome and its hit targets. Keep a highlighted Find space control and the complete strip. | Reveal again if clearance returns. Allow manual placement, search, Frame, floor change or continued strip editing. |

All visibility, camera, anchor and last-applied comparison information belongs to the editor session. None enters project history. Reset these on World change. A minimized summary is a reading and restore target, with no scrubbing surface.

### Fit to the editor

[StageEnvironmentControl](../../../apps/editor/src/lib/authoring/stage/shell/StageEnvironmentControl.svelte) measures the editor body, World toolbar, view line and selected subject. [StagePopover](../../../apps/editor/src/lib/authoring/stage/shell/StagePopover.svelte) currently floats 10 px in, 320 px wide, changing to a sheet at 860 px. Bottom clearance starts at 68 px and rises to 10 px above an overlapping dock. The height budget subtracts that clearance and another 184 px on desktop or 62 px on a sheet, with a 120 px floor. At 720 px of **Stage** height even the best desktop case leaves 468 px. The full clock and supporting controls cannot all fit there.

**Recommendation** — Reserve a 320 px right column above 860 px. Give the remaining Stage its own measured viewport and projection. Keep the body scrollable, sticky heading visible and 219–288 px clock intact. At 620–860 px reserve a two-column bottom sheet of about 57% height. Below 620 use one column around a 232 px clock and about 52% height. Reduce the sheet if needed to leave a navigable Stage. At very short heights prefer one scrollable surface, a compact strip and withdrawal. Never scale the entire interface down to fit.

Measure before reserving space to avoid breakpoint oscillation. Register the new bounds alongside existing panels. Keep the strip above the real toolbar, respect safe areas and reflow around the navigator. Below 800 px of remaining Stage width collapse supporting text into named buttons. Below 520 px wrap to two rows when height permits. Prioritize the exact time and date buttons over tape length. Keep focus indicators, accessible names, keyboard entry and at least 24 px targets with spacing, aiming for 44 px on touch. Restore focus to the invoking control or its visible successor. Constrain secondary panels to the viewport and scroll internally. The specimen’s named header actions stand in for World commands. Its simplified shell omits the full production dock.

## 2 · Gesture ownership

Follow [spatial interaction](../interaction.md), [panels](../panels.md) and the existing [Stage canvas](../../../apps/editor/src/lib/authoring/stage/shell/StageCanvas.svelte) and [overlay](../../../apps/editor/src/lib/authoring/stage/shell/StageOverlay.svelte) routing.

1. An active transform, placement, text input, native picker or modal keeps its events. Suspend competing handles while a spatial operation owns input. Do not commit another tool as a side effect of opening the sky. Choosing Move in the specimen hides the compass and keeps selection.
2. A primary press on an enabled handle, path, rim or tape captures that pointer and one gesture. The plate, drop lines, labels and empty dome pass through. A body click inspects it. After 3 px of travel a body drag scrubs its path, except for an explicitly pinned Sun. The first Stage press outside a disclosure closes it without selecting through it.
3. Route all other World hits through normal picking. Preserve selection across sky edits. Keep the existing orbit, pan, zoom and framing controls. The specimen demonstrates middle orbit, Shift + middle pan, Ctrl + middle zoom, wheel, a clickable navigator and explicit Pan. Navigation owns its own drag. Never start a second gesture on a captured pointer.
4. Snapshot accepted sky and revision at press. Feed one transient preview to **both** views and Stage. Release once through the authoring gate. Skip an unchanged result. A failed or stale write clears preview, shows the accepted sky and explains the refusal. Save and preset capture use accepted state only. Disable them while a write is pending.
5. Escape cancels the innermost operation first. Cancel a preview before dismissing its surface. Then close the open disclosure, leave placement or the active tool, hide the active compass, or dismiss a focused Card. Preserve ordinary selection Escape outside the instrument. Pointer cancellation, lost capture, blur, invalid projection or source replacement discard unfinished sky gestures. World Undo and Redo cover accepted edits only.

### Spatial truth

Use the active working datum and the scene camera in Y-up space. Project the true LF world vectors from one floor anchor. World north is −Z. The red needle follows site north clockwise from −Z. Bearings are relative to that needle. The drop from each body gives its horizontal component. The plate produces no light, shadow, scene pick or export content.

Search usable floor near the subject, favouring open negative space. Intersect candidate rays with the working plane. Reject points behind the eye, on another floor, outside the supporting area, under obstructing geometry or too close to edge-on. Test the projected hemisphere with grips and labels against scene bounds, selected outlines and registered UI. Recheck after navigation, layout, selection, level or geometry changes. Hold the anchor fixed through zoom and orbit. Compensate for depth with local pixels per metre. The study tries a radius near 18% of width or 20% of height, capped at 144 CSS px, 78 for the pavilion and 104 on the terrace. Shrink in 6 px steps to a 52 px floor, then withdraw. Production needs depth and floor-support tests, a small re-entry margin to prevent flicker, and stable placement through a captured gesture.

The [existing host](../../../apps/editor/src/lib/authoring/look/sky/sky-host.svelte.ts) uses datum + 0.008 m, obstacles and panel rectangles. It presently depends on the open panel and excludes geographic ground manipulation. Split geographic visibility from Card visibility. Retain the Studio, task and tool guards. Integrate with [sky session](../../../apps/editor/src/lib/authoring/look/sky-session.svelte.ts) and the real [viewport](../../../packages/camera-core/src/viewport.ts). The specimen uses a 54° perspective camera and orthographic alternative. Its conservative projected boxes and explicit terrace boundaries demonstrate a policy, with no claim of indoor visibility certification.

## 3 · One geographic source

**Already supported.** [Geographic contracts](../../../packages/project-model/src/scene/geographic-contracts.ts), the [source builder](../../../packages/project-model/src/units/geographic-sky.ts), [geographic planner](../../../packages/project-model/src/scene-planning/geographic.ts) and [Look authoring](../../../apps/editor/src/lib/authoring/look/look-geographic.ts) supply validation, replacement and sparse updates. The builder alone does not validate. Use the strict reader and canonical equality. Keep the existing revision, Previous and history behaviour.

**Wire in production.** Extend the [geographic preview](../../../apps/editor/src/lib/authoring/look/look-geographic-preview.svelte.ts) and [single gesture](../../../apps/editor/src/lib/authoring/look/sky-gesture.svelte.ts) path to the compass, calendar and two Sun controls. Its current commit helper handles an instant. Route the other accepted changes through the appropriate sparse update with the captured revision. Use the current [geographic dial](../../../apps/editor/src/lib/authoring/look/geographic-dial.ts) and LF evaluations. No additional astronomical model or project field is requested.

| Creator action | Meaning and accepted operation |
| --- | --- |
| Turn the clock or drag the tape | Select 00:00–23:59 on the displayed date. The seam wraps within this day. Exact entry and ±5 / ±60 minute steps use the same scale. Write the corresponding UTC instant. |
| Pull an unpinned body or path | Find the nearest projected above-horizon segment on that local day. Prefer continuity near crossings. Interpolate a minute, then evaluate through LF. If ambiguous use the tape. A held Sun’s faint reference path still changes time. |
| Sweep the year | Pick a day of this year at the same local time. Date input and day steps can cross years. Preserve leap days and the explicit offset. The curve compares approximate daylight duration. |
| Change place | Validate latitude [−90, 90], east longitude [−180, 180), ellipsoid metres [−400, 8000] and site north [0, 360). Choose coordinates or a starting place. A move including elevation keeps local calendar and clock, deriving UTC from the chosen offset. Submit site and instant together. Keep World north unless explicitly edited. |
| Relabel time | Show UTC±HH:MM, whole minutes from −12:00 through +14:00. An offset-only edit preserves the instant, including date rollover. North alone also preserves UTC. Never infer a zone from the device or longitude. City offsets are editable starting values, fixed across seasons. Reject invalid dates and out-of-range conversions. |
| Choose weather | Clear removes the cloud layer with `clouds: null`. Scattered, Overcast and Rain replace the [authored layer](../../../packages/project-model/src/units/weather.ts). Expose the replacement before overwriting an unmatched layer. Preserve it through other edits. The choices carry no forecast, historical or seasonal assertion. |
| Pin direction | Capture the effective unit world vector. Adjust bearing and altitude in Custom. The red ground rim adjusts bearing, dragging the pinned Sun adjusts direction. A below-horizon Sun remains adjustable through Custom on either surface. Rotation of site north changes the bearing label of a held world vector. |
| Pin strength | Start at 100% of available direct sunlight. Offer 0–200% in this design. A strength change alone leaves the Sun on its natural path. Zero remains an explicit pin. Strength cannot raise a set Sun. |
| Release | Clear one pin independently. Natural clears every departure at the current place, date, time and weather. It leaves physical atmosphere, albedo and presentation settings intact. Restore preset instead replaces the entire sky, including any saved pins. |

**Natural / Custom** describe the effective source. Opening Custom merely offers choices. The first pin activates Custom, even at the current value. Show Natural now beside the held value. Keep daylight and lunar bands natural, and distinguish the held Sun with a red grip and text. The last release returns to Natural. Use the existing internal `artistic.sunDirection` and `artistic.sunGain` keys, a per-key null for release, and `artistic: null` for all. Keep the internal schema unchanged. Preserve any incoming tint, scattering and absorption pins. Summarize these as additional custom adjustments, identify their effects and confirm before releasing all. Do not open a general parameter editor. The specimen only creates direction and strength pins.

**Evaluation.** Use [topocentric samples](../../../apps/editor/src/lib/render/environment/ephemeris.ts) for natural paths and [resolved bodies](../../../apps/editor/src/lib/render/geographic-environment.ts) for effective directions, lunar fraction and direct light, including atmospheric extinction and [cloud shadow](../../../apps/editor/src/lib/render/weather/field.ts). Never store path samples, phase names, dawn labels or derived positions. The time disclosure provides both readings even when neither body has a visible mark. The Moon’s percentage describes illuminated area. The miniature uses an upright conventional terminator.

## 4 · Saving and reusing

| Command | Changes the accepted World? | Changes the personal library? |
| --- | --- | --- |
| Save World | Saves the captured project through existing [persistence](../../reference/persistence.md). Preserve saved-base checks, conflict and retry behaviour. Later edits remain dirty. | No |
| Apply or Restore preset | One undoable copy of the complete saved geographic sky. Continue editing immediately. | No |
| Save as new | No. Compare the current sky with the new item for this session. | Create a named snapshot. |
| Update from current World | No. Show old and replacement summaries and require confirmation. | Replace the selected personal version. |
| Rename / Duplicate | No | Change the label or create a separate copy of the stored version, excluding unsaved World edits. |
| Remove | No. Drop the comparison if its item disappears. | Confirm removal. No World Undo for library actions. |
| Pin / Unpin location | No. Apply, then pin commits the coordinate change first. Canceling the name leaves that edit undoable. | Remember or forget coordinates, elevation and offset. Applying a place is a separate World edit. |

Apply through `setGeographic` / `scene-geographic-sky-set` with the validated full sky payload minus its kind. Include site **with north**, instant, physical atmosphere, ground, optional clouds and pins. Show the saved north and fixed offset in details. Preserve the planner’s separate treatment, reproduction, exposure hold and presentation. Use `updateGeographic` / `scene-geographic-sky-update` for individual edits. Do not associate a project with a live preset. Equality with the current reference controls Edited. World dirty state follows project history independently. Restore uses the last saved version of the reference. A stale or missing personal item requires refresh or Save as new. Reopening a World needs no library lookup.

### Owner decision required for persistence

The [resource system](../../reference/resources.md) already distinguishes project resources from owner-only, project-independent immutable Library items. My Objects does not accept sky presets or places. Extend that owner boundary only after approval.

- Add two versioned, strictly validated item kinds. An environment carries a name and complete geographic sky. A place carries a name, latitude, longitude, elevation and fixed offset. Exclude World north from places. Exclude thumbnails, project identifiers, credentials and cached astronomy from both. Derive previews on read. Keep personal coordinates private. A World applying a place already contains its own authored site.
- Reuse owner-scoped list, get, create and delete semantics. Trim and normalize names, reject empty or duplicate names within the kind, and keep built-ins read-only. The study allows 42 characters. Duplicate creates a new identity.
- For rename and update, add conditional replacement if needed. Validate ownership, expected immutable identity and payload. Atomically create the successor and retire its predecessor, returning the new identity. Require the expected identity for removal and an idempotency token for retried writes. Refuse stale replacements without changing either version or the World. Keep the draft and offer refresh or Save as new.
- A library outage leaves the accepted World editable. Report failed saves explicitly. No fallback sync, browser store, project shelf, cross-owner sharing or published reference. Until approved, offer built-ins and World editing only in production. The specimen’s in-memory collection and simulated last World save exist solely for review.

## 5 · Verification and limits

The [checks](./source/check.js) cover seven sites, four weather recipes, direct vectors, opposite seasons, polar states, calendar and offset boundaries, phase examples, independent pins, detached copies and refusal cases. Built-in browser review spanned 1280 × 720, 1024 × 768, 820 × 768, 390 × 844 and 320 × 640. It included selection, both projections, clear and refused placement, terrace scrubbing, offset-only relabeling, location pinning, preset maintenance and separate World save. These are specimen observations.

| Production acceptance trial | Required result |
| --- | --- |
| Work entirely from either entry. Minimize, dismiss and restore during edits. | Same instant, readings and pins everywhere. No selection loss, forced handoff or visibility history entry. |
| Use a polar night, a hidden Moon, an obstructed room and an upper floor. | Exact time, calendar, place, weather, Custom and presets remain reachable. No through-wall grip or false floor. |
| Orbit across the horizon, change zoom and switch level during a preview. | Stable anchor when valid, withdrawal or cancellation when invalid. No accidental scene hit. |
| Cancel, lose capture, race a revision or try a disallowed edit. | One accepted gesture creates one edit. Refusal or cancellation leaves zero edits and no stale image. |
| Save a preset, edit, update, restore, undo, delete, reopen the World under a different device zone. | The World remains self-contained. Ownership, saved-base conflicts and fixed offset survive independent of the library. |

The study samples paths every ten minutes and compares daylight at 25 dates using half-hour samples. Short crossings can disappear. Phase labels use broad thresholds and an hour-ahead fraction comparison. Times are minute-resolution within 1901–2099 to leave evaluator margins. Production must preserve authored seconds on unrelated edits and guard edge samples against the actual UTC bounds. The illustrative Three.js model uses a single compressed shadow key, stylized weather, ambient light and two display treatments. It cannot qualify LF photometry. Its selected group and terrace are fixtures, with movement disabled in the stacked example.

Before shipping, verify real dock collisions, room cutaways, sloped or absent support, depth picking, touch arbitration, keyboard and assistive technology, reduced motion and performance on large scenes. Defer automatic civil-zone rules, weather services, free inverse sunlight placement, extra optical controls and shared libraries. No changes to the astronomical system are proposed.

Design lineage includes [Forest Atelier](../foundation.md), [Light & Atmosphere](../disciplines/light-atmosphere.md), the [retained specimens](../../../prototypes/light-and-sky-ux/index.html) and [celestial research](../../plans/t2-visual-depth/celestial-environments.md).
