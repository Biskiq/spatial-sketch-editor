# Horizon Clock · design handoff

**Accepted design · 16 December 2026** — Accepted by the owner as the intended production design for geographic Worlds, covering the Horizon Clock, spatial sky compass and supporting geographic authoring instruments. Production implementation requires separate execution authorization. The personal sky and location Library extension is deferred pending separate authorization. [Review the specimen](./README.md) · [Issue #361](https://github.com/Biskiq/spatial-sketch-editor/issues/361)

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
| Turn the clock or drag the tape | Select 00:00–23:59 on the displayed date. The seam wraps within this day. Exact entry accepts HH:MM or HH:MM:SS. The ±5 / ±60 minute steps and scrubs use minute resolution. Write the corresponding UTC instant. |
| Pull an unpinned body or path | Find the nearest projected above-horizon segment on that local day. Prefer continuity near crossings. Interpolate a minute, then evaluate through LF. If ambiguous use the tape. A held Sun’s faint reference path still changes time. |
| Sweep the year | Pick a day of this year at the same local time. The calendar and day steps can cross years. Preserve leap days and the explicit offset. The curve compares approximate daylight duration. |
| Change place | Validate latitude [−90, 90], east longitude [−180, 180), ellipsoid metres [−400, 8000] and site north [0, 360). Choose coordinates or a starting place. A move including elevation keeps local calendar and clock, deriving UTC from the chosen offset. Submit site and instant together. Keep World north unless explicitly edited. |
| Relabel time | Show UTC±HH:MM, whole minutes from −12:00 through +14:00. An offset-only edit preserves the instant, including date rollover. North alone also preserves UTC. Never infer a zone from the device or longitude. City offsets are editable starting values, fixed across seasons. Reject invalid dates and out-of-range conversions. |
| Choose weather | Clear removes the cloud layer with `clouds: null`. Scattered, Overcast and Rain replace the [authored layer](../../../packages/project-model/src/units/weather.ts). Expose the replacement before overwriting an unmatched layer. Preserve it through other edits. The choices carry no forecast, historical or seasonal assertion. |
| Pin direction | Capture the effective unit world vector. Adjust bearing and altitude in Custom. The red ground rim adjusts bearing, dragging the pinned Sun adjusts direction. A below-horizon Sun remains adjustable through Custom on either surface. Rotation of site north changes the bearing label of a held world vector. |
| Pin strength | Start at 100% of available direct sunlight. Offer 0–200% in this design. A strength change alone leaves the Sun on its natural path. Zero remains an explicit pin. Strength cannot raise a set Sun. |
| Release | Clear one pin independently. Natural clears every departure at the current place, date, time and weather. It leaves physical atmosphere, albedo and presentation settings intact. Restore preset instead replaces the entire sky, including any saved pins. |

**Natural / Custom** describe the effective source. Opening Custom merely offers choices. The first pin activates Custom, even at the current value. Show Natural now beside the held value. Keep daylight and lunar bands natural, and distinguish the held Sun with a red grip and text. The last release returns to Natural. Use the existing internal `artistic.sunDirection` and `artistic.sunGain` keys, a per-key null for release, and `artistic: null` for all. Keep the internal schema unchanged. Preserve any incoming tint, scattering and absorption pins. Summarize these as additional custom adjustments, identify their effects and confirm before releasing all. Do not open a general parameter editor. The specimen only creates direction and strength pins.

**Evaluation.** Use [topocentric samples](../../../apps/editor/src/lib/render/environment/ephemeris.ts) for natural paths and [resolved bodies](../../../apps/editor/src/lib/render/geographic-environment.ts) for effective directions, lunar fraction and direct light, including atmospheric extinction and [cloud shadow](../../../apps/editor/src/lib/render/weather/field.ts). Never store path samples, phase names, dawn labels or derived positions. The time disclosure provides both readings even when neither body has a visible mark. The Moon’s percentage describes illuminated area. The miniature uses an upright conventional terminator.

## 4 · Supporting instruments

The clock retains priority. Keep the three shared commands **Find sunlight**, **Display exposure** and **Compare** on the working edge. These operations involve the scene or the display as a whole. The weather name, location row and Custom switch open focused instruments from either manifestation. Use one transient disclosure at a time. On desktop place the detailed instrument over the inspector edge, leaving the model visible. At or below 860 px use a scrolling bottom sheet with a fixed heading and reserve a visible Stage above. Closing returns to the invoking view. Neither manifestation requires the other.

### Control vocabulary

Follow the [retained Card](../../../prototypes/light-and-sky-ux/index.html), [LightCardTrack](../../../apps/editor/src/lib/authoring/adapters/light/LightCardTrack.svelte) and [LightCardFields](../../../apps/editor/src/lib/authoring/adapters/light/LightCardFields.svelte). Keep label and exact number above a full-width ramp, endpoints below, and a fine forest-centred thumb on an ivory disc. Use hollow thumbs for out-of-track values. Opening a control leaves the authored number intact. A deliberate drag previews, release records once and Escape restores. A key step is one edit. Enter or blur validates a typed value. Invalid input leaves the source unchanged.

The season profile follows actual month boundaries. Pointer scrubs emphasize the moving index alone. Keyboard focus underlines the profile or rings an individual thumb. Use a contrasting 2 px focus indicator elsewhere. Soft fills distinguish selected recipes. Remove the selection frame around the weather image. The calendar separates month browsing from choosing a day. Match ground tape daylight colours to the clock and carry the blue lunar dots under the hour marks. Keep text and direct entry available when the strip is short.

### Natural air and weather

| Control | Operation | Feedback and limits |
| --- | --- | --- |
| Cloud cover | Write coverage from 0 to 1. | A ramp from open to continuous cover. Keep the other layer fields. |
| Cloud density | Optical depth, 0–20 on the track, 0–100 in exact entry. | Thin to opaque. The compact scale gives greater travel to common values. Numeric depth has no units. |
| Precipitation | Write precipitation from 0 to 1. | The rain strokes illustrate amount. No forecast, puddle or material saturation claim. |
| Haze | Use the existing logarithmic aerosol optical depth mapping at 550 nm. | Crisp to veiled. The rail maps 0–100% to 0.005–3. The number is a control position, never a relative humidity reading. |

Use the existing [haze conversions](../../../packages/project-model/src/units/geographic-sky.ts). Submit a sparse atmosphere update or a complete layer derived from the accepted layer. Preserve seed, vertical extent, origins and phase during tuning. If there is no layer, explain that touching a cloud or rain control starts from Scattered. Haze alone never creates clouds. A recipe is an explicit layer replacement. Show Tuned when the cloud layer differs from the recipes. Do not set a Sun pin or infer a location from weather.

**Local fog belongs to a selected volume.** [Scene fog](../../../packages/project-model/src/scene/model.ts) has its own occurrences, transforms and optical parameters. A future selected-volume Card could show a footprint, depth and density in context. Keep that separate from global aerosol haze, geographically evaluated depth and sky presets. No fog writer or authoring grant is presumed here.

### Direction in two frames

The Custom face is an overhead angular map. North, east, south and west follow site bearings. From centre to horizon, radius grows linearly from 0 to 64 drawing units as altitude falls from 90° to 0°. The 30-unit outer band compresses negative altitude to −90°. Clamp beyond that band. The hollow dotted Natural mark and text continue following the instant. Pinning strength alone keeps the natural bearing. Expose release beside each value and a single return to Natural. The main clock retains time as its sole angular meaning.

The location compass uses fixed World axes instead. The plan symbol stays still. Turn site north clockwise from −Z, with the same red endpoint on the projected ground plate. Map the latter to the nearest projected rim point. Record only site north. A pinned direction remains a World vector. A pin’s red bearing grip and the site needle may coincide at grazing angles. Use Location or the Custom map for unambiguous edits. Do not change the camera, date or model.

### Find sunlight through an opening

The specimen runs the existing [E3 operation](../../../apps/editor/src/lib/render/observatory/inverse-sunlight.ts) with the [compiled witness wall](../../../apps/editor/tests/lib/render/observatory/v1-fixture.ts) and its captured optical scene. The drawing is an axonometric picker for this sample only. The main maquette responds to the proposed sky. Its decorative openings are outside the visibility check.

1. Pick a point on the window centreline or use Low, Midpoint or High. Pick the receiving tile, or choose a marked position. The fixture has one 1.4 × 2 m opening with a 0.5 m sill. Pick a floor point on a 0.25 m grid. Choose the current civil day or year. The shutter is an optical obstruction.
2. Search in a worker. The demonstration chooses 0.2° angular tolerance, with LF’s finite-disc and receiver limits. This is a design choice for finding seasonal alternatives. The [landed solver](../../plans/t2-light-and-form/observatory.md) retains its own defaults. Show up to six ranked calendar results with local seconds and centre miss. Offer a separately checked Custom direction when eligible.
3. Choose a row to preview. Show time shift, updated clock, projected light patch and Stage lighting. The footprint illustrates the requested path. The reported centre miss comes from the forward certificate. Selecting a row leaves World history clean. Close, Escape or changing the study discards the proposal. A later worker response cannot apply a dismissed result.
4. Require explicit acceptance through [sunlightAcceptance](../../../apps/editor/src/lib/render/observatory/sunlight-acceptance.ts). Natural changes only the UTC second. Custom changes only the world-space Sun direction. There is no saved target or continuous constraint. Release a pre-existing Sun direction before searching by date.
5. For production, replace the witness with the current evaluated opening, host, datum, finite receiver and optical scene. Draw the two handles and accepted witness on the actual Stage. Bind to the accepted revision, source content, sky, aperture and optical epoch. Re-read those authorities at acceptance via Look’s `acceptSunlight`. Refuse stale, missing or changed dependencies. A sample query token in this study cannot establish production freshness.

| Outcome | Creator response |
| --- | --- |
| Certified | Preview dates. Accept one or leave the World unchanged. |
| Unreachable or missed | Try the year, a different point or an independently checked Custom pin. Never substitute the closest failed sample. |
| Occluded, insufficient disc or atmospheric loss | Identify the obstruction or loss. Move the target, open the shutter or revisit the air. A Custom pin must also pass the path check. |
| Approximate | Geometry only explicitly omits obstruction testing. Label the estimate and require **Accept estimate**. A closed shutter disables this shortcut. |
| Indeterminate or stale | No acceptance of unresolved witnesses. Offer a shorter search or a fresh pick. Disclose incomplete coverage even if individual results were confirmed. |

### Exposure and comparison

Follow [SkyPanel](../../../apps/editor/src/lib/authoring/environment/SkyPanel.svelte), [display authoring](../../../apps/editor/src/lib/authoring/look/display-authoring.svelte.ts) and the [reproduction planner](../../../packages/project-model/src/scene-planning/reproduction.ts). The worker obtains LF’s coarse geographic optical product. Show open-sky illuminance in lux and the log₂ metered gain in stops. The amber pointer follows the meter. A red line identifies the frozen baseline. Disable Hold until the current reading arrives. The previous image may remain while the next held reading resolves.

- **Metered / Held** uses `scene-exposure-hold-set`. Capture the accepted meter baseline rounded to 0.001 EV. Clearing the hold resumes metering. Compensation stays separate.
- **Calibrated / Spatial** selects absence of reproduction or `spatial-v1`. In Spatial, change compensation from −12 to +12 EV. Neither choice changes physical light or atmospheric attenuation. Keep the existing presentation and treatment outside this panel. Living and Paper are specimen viewing aids.
- **Compare** remembers one session-only sky and display pair. Current, Natural, Clear sky, Rain, Metered display and the reference are reversible inspections of the same composition. None edits the World. A day cycles within one date. A year cycles at one local hour. Show progress, date and time. Pause keeps one moment, Escape or completion restores the starting source. No timeline or autoplay.

World Save includes display intent. Sky preset capture excludes it. A hold therefore survives a sky change. The specimen compresses the difference between held and metered gain for viewing on a small model. Its screen filter does not implement the production Spatial shoulder, local media, spectral transport or adaptation. Qualify exposure transitions on the real Stage.

## 5 · Saving and reusing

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

### Deferred Library persistence

The [resource system](../../reference/resources.md) already distinguishes project resources from owner-only, project-independent immutable Library items. My Objects does not accept sky presets or places. The owner deferred this personal sky and location Library extension pending separate authorization; do not extend that owner boundary yet.

- Add two versioned, strictly validated item kinds. An environment carries a name and complete geographic sky. A place carries a name, latitude, longitude, elevation and fixed offset. Exclude World north from places. Exclude thumbnails, project identifiers, credentials and cached astronomy from both. Derive previews on read. Keep personal coordinates private. A World applying a place already contains its own authored site.
- Reuse owner-scoped list, get, create and delete semantics. Trim and normalize names, reject empty or duplicate names within the kind, and keep built-ins read-only. The study allows 42 characters. Duplicate creates a new identity.
- For rename and update, add conditional replacement if needed. Validate ownership, expected immutable identity and payload. Atomically create the successor and retire its predecessor, returning the new identity. Require the expected identity for removal and an idempotency token for retried writes. Refuse stale replacements without changing either version or the World. Keep the draft and offer refresh or Save as new.
- A library outage leaves the accepted World editable. Report failed saves explicitly. No fallback sync, browser store, project shelf, cross-owner sharing or published reference. Until separately authorized, offer built-ins and World editing only in production. The specimen’s in-memory collection and simulated last World save exist solely for review.

## 6 · Verification and limits

The [checks](./source/check.js) cover seven sites, four weather recipes, direct vectors, opposite seasons, polar states, calendar and offset boundaries, phase examples, independent pins, detached copies and refusal cases. Built-in browser review spanned 1280 × 720, 1024 × 768, 820 × 768, 390 × 844 and 320 × 640. It included selection, both projections, clear and refused placement, terrace scrubbing, offset-only relabeling, location pinning, preset maintenance and separate World save. These are specimen observations.

| Production acceptance trial | Required result |
| --- | --- |
| Work entirely from either entry. Minimize, dismiss and restore during edits. | Same instant, readings and pins everywhere. No selection loss, forced handoff or visibility history entry. |
| Use a polar night, a hidden Moon, an obstructed room and an upper floor. | Exact time, calendar, place, weather, Custom and presets remain reachable. No through-wall grip or false floor. |
| Orbit across the horizon, change zoom and switch level during a preview. | Stable anchor when valid, withdrawal or cancellation when invalid. No accidental scene hit. |
| Cancel, lose capture, race a revision or try a disallowed edit. | One accepted gesture creates one edit. Refusal or cancellation leaves zero edits and no stale image. |
| Save a preset, edit, update, restore, undo, delete, reopen the World under a different device zone. | The World remains self-contained. Ownership, saved-base conflicts and fixed offset survive independent of the library. |

The study samples paths every ten minutes and compares daylight at 25 dates using half-hour samples. Short crossings can disappear. Phase labels use broad thresholds and an hour-ahead fraction comparison. The clock face reads minutes. Exact entry and E3 retain seconds. The study uses 1901–2099 to leave evaluator margins. Production must preserve authored seconds on unrelated edits and guard edge samples against the actual UTC bounds. The illustrative Three.js model uses a single compressed shadow key, stylized weather, ambient light and two display treatments. It cannot qualify LF photometry. Its selected group and terrace are fixtures, with movement disabled in the stacked example.

Before shipping, verify real dock collisions, room cutaways, sloped or absent support, depth picking, touch arbitration, keyboard and assistive technology, reduced motion and performance on large scenes. Defer automatic civil-zone rules, weather services, arbitrary scene-wide inverse picking, extra optical controls and shared libraries. No changes to the astronomical system are proposed.

Design lineage includes [Forest Atelier](../foundation.md), [Light & Atmosphere](../disciplines/light-atmosphere.md), the [retained specimens](../../../prototypes/light-and-sky-ux/index.html) and [celestial research](../../plans/t2-visual-depth/celestial-environments.md).


### Critical review of this pass

- **Balance.** A single changing face in the disclosure keeps the primary Card compact. A desktop disclosure can cover the clock. The sunlight results therefore include their own live clock. The ground strip and model remain in view.
- **Discoverability.** The named weather row and Stage labels help on desktop. Icons alone are weaker at phone widths. Retain accessible names and the Guide. Test first use on touch, especially the red north endpoint and distinction between selecting a recipe and tuning it.
- **Independence.** Ground-only editing can finish the entire sample search, including a Custom alternative, even with the dome withdrawn. The location compass supplies an equivalent Card path. Neither requires changing representations.
- **Fidelity.** The result queries are real. The restricted window, shutter and three floor marks make repeatable tests possible. Arbitrary architectural picks, continuous solution retention, full display rendering, input-device coverage and local fog authoring remain outside the specimen. No additional source field or solver is required. The personal sky and location Library extension is deferred pending separate authorization.
