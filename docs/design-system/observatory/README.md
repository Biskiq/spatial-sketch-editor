# Observatory · Horizon clock

**Draft for design discussion · [#361](https://github.com/Biskiq/spatial-sketch-editor/issues/361)**

![Toronto at 16:40 in three Card studies and the ground instrument](./comparison.svg)

Open [the self-contained specimen](./index.html) in a WebGL 2 browser. The full side-by-side view works best in a wide window. At phone widths the inspector stacks and scrolls. The smallest windows start in Ground. Changes live only in this tab.

The most revealing experiment takes about half a minute. Leave Toronto at 16:40, turn the year from June to December, and watch the height of the gold arc and the length of the building’s shadow. Now go to Tromsø at midnight in June. The gold band closes to a complete circle. Return to December. The clock still has every minute even when the Sun has no arc to grab.

## Why this instrument

The deciding question was what a creator could do in the dark. A plate which depends entirely on finding an object in the sky leaves a creator stranded when both objects set. I gave the clock a complete day, the calendar a separate scale, and the ground a way to keep working without either glyph. The two renderings express the same instant in different coordinates.

**Design study** in the header draws three alternatives for the current scene. Their images recompute on opening. Only the selected design is a fully interactive instrument.

| Direction | What the creator would move | What it reveals | Where it loses |
| --- | --- | --- | --- |
| Horizon chart | Sweep a vertical line through a 24-hour section. Drag a second strip to change dates. On stage, stand the section beside a wall. | Crossings, overlap, long twilight and time below the horizon are easy to read together. | A vertical section has no single true viewing bearing. Two graphs consume the little space available for place and weather. |
| Sky atlas | Chase a body on a north-up plan of the sky. Raise the same plan into a dome on stage. | Strong agreement between plan and space, particularly for azimuth. The zenith becomes a point. | Projection compresses some paths. A direction can belong to multiple dates. Night can empty the map. A permanent annual envelope buries ordinary editing. |
| **Horizon clock** | Turn the full day. Sweep a daylight profile for season. On the ground pull the bodies along their separate projected tracks. | Uniform time travel, a legible duration of light and a spatial answer to where it comes from. | Clock angle cannot represent bearing. The Card gives direction on demand, while the Stage carries the precise geometry. The extra strip costs one row. |

The clock borrows the hierarchy of an enamel watch. The outer minute scale, gold daylight band, violet twilight, blue lunar perforations and moving ivory index each have a job. A tiny lake changes with the light. It gives the eye a quick reading of the conditions, including the change from low Sun to moonlight. Its pictorial landscape is an illustration. The large clock value remains upright. World ink keeps the same warm Sun, dark lunar disc, fine divisions and ivory edges. The horizontal plate suppresses the grid under the marks and leaves the building open to inspection.

The shell uses the Forest Atelier pine and fern framing, warm ivory inspector, Georgia wordmark, sans controls, tabular figures and the existing icon family. The amber clock index means time. A red grip means an explicit departure. The continuous lower working edge carries the ground instrument’s compact controls. No second inspector is required.

## Three trials

**Card only.** Select Card. Drag the clock rim or click the time for minute entry. Sweep the year curve, whose height compares approximate daylight by season. Click the date for exact entry and day steps. Click the site to choose another city or enter coordinates. Pick a weather thumbnail. Open the Sun or Moon for geometric altitude, azimuth and direct normal illuminance. The Moon’s percentage is visible area, never a brightness slider.

**Ground only.** Select Ground. Pull the solid gold or dashed blue arc. Hour beads show how rapidly each body crosses the sky. A vertical drop and the radial stroke locate the body’s ground projection. Click a visible body for its reading. The lower strip runs from 00:00 to 23:59. Its time, date, site, weather and Natural buttons open local controls. Click the date and scrub the same year curve. The thin strip remains usable if the compass is tucked away. The scene menu at the upper left also holds Sky examples.

**Both.** Try Examples → Civil twilight, then Full moon, then New moon. In daylight, open Artistic and choose Pin current direction. Turn the small bearing compass, adjust altitude, or drag the ground rim and Sun. Move the time to 23:00. The natural gold band and dashed reference path still show what the site would have produced. The visible Sun and model follow the pin. The Moon continues to follow the instant. Return to Natural removes the pin at the current date and time.

Play beside Living previews a day at fixed date or a year at fixed hour. Pause keeps the chosen moment as one undoable edit. Escape or a completed cycle restores the start. These are cyclic comparisons within a day or year. Crossing their seam jumps back within that period. Arrow keys on the clock and time strip step minutes, and on the calendar step days. Shift multiplies the step by 15. A pointer gesture previews continuously, release records once, and Escape cancels. Undo and redo are local. Drag the model or XYZ navigator to orbit, Shift-drag to pan and scroll to zoom. Frame restores the illustrated composition. Navigation never edits the sky.

## Spatial decision

A World-centre anchor is simple in an empty scene and obscures the subject in a furnished one. A floating screen compass is legible but cannot show a trustworthy ground projection. The study reserves a clear patch at the working level, unprojects it once onto Y = 0, and keeps that point stationary in World space during navigation. The display radius compensates for zoom. The ring foreshortens and the arcs rise along +Y through the same orthographic camera used for the model. The guide emits no light and casts no shadows.

The placement test reserves a conservative rectangle around the whole projected dome, plate, grips and labels. It checks model bounds and navigation and dock space. The empty World favours centre. A small pavilion gets a smaller instrument. The three-tower scene prioritizes clearance. When the projected patch becomes obstructed the radius can shrink, then the guide withdraws. Recenter searches again. Find space may also reframe the scene. A change of viewport or representation can pick a fresh anchor. An open popover can temporarily cover content.

The cardinals follow fixed World axes. A thin red needle tracks authored site north when the site rotates. Bearing readings and the small Artistic compass use site north. Moving the display anchor never changes the world-space lighting target. Pulling a natural arc chooses a minute on the selected local day by proximity to the projected segments with a small preference for the current branch. This is intentionally one-dimensional. A free direction cannot uniquely recover both time and date.

## Source and fidelity

The study lives entirely under Forest Atelier documentation. Its standalone build bundles the existing geographic sky modules from this checkout. There is one in-memory geographic sky source. Both views read the same evaluation. The study has no project writer, server dependency, persisted presets or changes to the renderer, evaluator or astronomical model.

- [Geographic contracts](../../../packages/project-model/src/scene/geographic-contracts.ts) and [sky builder](../../../packages/project-model/src/units/geographic-sky.ts) supply the authored shape and default physical atmosphere and albedo. Cities are illustrative coordinates with explicit fixed offsets. Choosing a city keeps local clock and date. An offset-only change keeps the UTC instant. There is no civil-zone or daylight-saving database.
- [LF ephemeris](../../../apps/editor/src/lib/render/environment/ephemeris.ts) provides the paired topocentric samples. [Geographic body resolution](../../../apps/editor/src/lib/render/geographic-environment.ts) supplies effective geometric vectors, phase and direct readings, including E1 spectral extinction and [cloud shadow](../../../apps/editor/src/lib/render/weather/field.ts). The specimen imports no independent ephemeris. The Sun pin is the sparse artistic.sunDirection world vector. No artificial moon phase or solar path height is written.
- [Weather](../../../packages/project-model/src/units/weather.ts) is a cloud layer. Clear omits it. Scattered, Overcast and Rain use different coverage and optical depth. Rain also sets precipitation. These settings are illustrative starting points. They do not predict local weather.
- [Design background](../../../docs/design-system/disciplines/light-atmosphere.md), [Forest Atelier](../../../docs/design-system/foundation.md), [retained Light & Sky](../../../prototypes/light-and-sky-ux/index.html), [reachability research](../../../docs/plans/t2-visual-depth/celestial-environments.md), [landed geographic dial](../../../apps/editor/src/lib/authoring/look/geographic-dial.ts) and [issue #361](https://github.com/Biskiq/spatial-sketch-editor/issues/361) informed the work. The earlier heading and height proposal becomes an explicit Sun pin in geographic mode. A Natural path belongs to the site and instant.

## Limits and review questions

The architectural maquette is a dedicated Three.js scene. Direct strength is compressed for legibility. The scene uses one shadow key, illustrative ambient colour, cloud and rain graphics, night windows and two ground treatments. The full LF spectral sky field, aerial tables, diffuse transport, exposure pipeline, local fog and production Stage are outside this demonstration. Paper remains legible at night. Living follows the light more closely. Neither view is suitable for photometric approval.

The dial samples the geometric horizon every ten minutes. Annual height uses 25 dates and half-hour samples. Scrubbing resolves a minute and evaluates that instant through LF. Short crossings can be missed or truncated. Twilight names and broad phase labels are display groupings. Waxing follows the change in LF illuminated fraction over the next hour. The Moon icon uses a conventional upright terminator, without camera roll or a local bright-limb orientation. The specimen offers 1901–2099 to keep adjacent samples inside the evaluator’s date range.

The projection study covers one horizontal level, free orbit, zoom and four illustrative contexts. Perspective, ceilings, multi-level interiors, live selection outlines, true depth occlusion and production picking still need evaluation in the editor. Projected arcs may coincide at some viewpoints. The strip and precise time entry are the fallback. Reusable preset storage, project history integration and certified inverse sunlight placement remain outside the study.

Owner review should decide whether the daylight profile is legible enough at Card size, whether the ground guide should withdraw sooner under zoom, and whether pinning a single Sun direction is the right first Artistic departure. No production adoption is implied.

## Rebuild and checks

The finished HTML includes its scripts, artwork, icons and dependency notices. Reviewers can open the HTML directly after checkout or download the raw file from GitHub. No installation is needed to view it.

To iterate, use the repository’s locked dependencies and run the following from the repository root.

```sh
node docs/design-system/observatory/source/build.cjs
node docs/design-system/observatory/source/build.cjs --check
```

The first command regenerates the HTML and comparison plate. The second verifies that both match their sources. Both run the focused checks. Edit files in [source](./source/) and regenerate the two review artifacts together.

The checks cover LF validation across seven sites and four weather recipes, time and vector agreement, phase examples, pinning and release, polar day and night, opposite seasons, leap day, calendar boundaries and finite drawing coordinates. Browser review covered Card, Both and Ground, direct arc manipulation, time and season, pause and cancellation, weather, placement, compact layouts and the pinning workflow. This is design verification, not a production acceptance suite.
