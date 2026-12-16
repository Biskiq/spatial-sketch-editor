# Observatory · Horizon Clock

**Owner-accepted production design · 16 December 2026** · [Interactive specimen](./index.html) · [Implementation handoff](./HANDOFF.md) · [#361](https://github.com/Biskiq/spatial-sketch-editor/issues/361)

Accepted by the owner on 16 December 2026 as the intended production design for geographic Worlds, covering the Horizon Clock, spatial sky compass and supporting geographic authoring instruments. Production implementation requires separate execution authorization. The personal sky and location Library extension is deferred pending separate authorization.

![Horizon Clock in daylight, twilight and moonlight with the sky compass, Custom sunlight, north, weather and the window study](./comparison.svg)

Open the downloaded HTML in a WebGL 2 browser. It runs offline with embedded workers for metering and sunlight searches. All edits, World saves, personal presets and pinned places disappear on reload. This review has no access to your projects or account.

## One instrument, two ways in

**Light & Sky** answers *when*. The full day always fits on the rim. Noon sits at the top, midnight at the bottom. Gold is natural daylight, rose and violet are twilight, and blue perforations trace the Moon above the horizon. Sweep the year below it to see what changes at the same hour. The little landscape gives a quick impression of light and weather. Read the exact values upright, even while turning the dial.

**Sky compass** answers *where the light comes from*. The same gold and blue become paths seen through the Stage camera. The beads mark hours. Follow a body down to its footprint and back to the centre for bearing. The fine red needle is site north. The lower strip carries the whole day, including hours when neither body is visible. It can do the entire job when there is no room for the compass.

Keep both closed during ordinary editing. Open either one when needed. For review, wider windows start with the Card open. Select the building to see how the instruments share space with an existing selection.

## Start with the light

The **Find sunlight**, **Display exposure** and **Compare** actions live on the Stage edge. They work with either instrument closed. Small windows use a sun, half-lit circle and play glyph.

### Put light through the window

Start with Afternoon. Open **Find sunlight**. The window study uses its own sample wall. Try Centre, Midpoint, Open window and This year. Run the search. Preview 11 May and 31 July. Follow the changing clock, floor patch and outdoor shadow. The World should still read saved. Accept one result, open the clock for the exact second and undo.

Try Shutter closed. Nothing can pass through it. Reopen, choose Near and search again. Toronto’s Sun misses that mark. Preview the Custom direction and check that the clock stays fixed. Accept it or close to leave the sky alone. Try geometry only omits the obstruction check and requires explicit acceptance of an estimate.

### Compose the air

Open the weather name on the Card or the cloud on the strip. Start with Scattered. Pull coverage toward overcast, bring density up from thin, then add rain. Bring coverage back down and try the same afternoon under strong haze. Natural stays selected. The little landscape separates far hills from foreground trees to show what the controls mean. Clear removes the cloud layer and leaves haze alone.

### Turn the sky and direct the Sun

Drag the small red site needle on the ground, or choose **Turn site north** in Location. Watch the shadow turn while the time stays fixed. Open Custom. Drag the Sun on its circular map. The centre is overhead, the ivory ring is the horizon and the outer band takes the Sun below it. The dotted circle stays with Natural. Try the exact altitude and bearing fields or adjust strength independently. Turn north again. A pinned Sun stays fixed relative to the building.

### Compare what the eye sees

Open Metered and wait for the open-sky reading. Choose Held. In Spatial, try +1 EV. Remember this sky and display from Compare. Apply Full moon. Toggle Metered display and Current inside Compare, then recall the afternoon. Closing Compare restores the moonlit edit. The meter reads LF’s coarse sky. Screen brightness is illustrative. Exposure belongs to the World and stays out of reusable sky presets.

## Lifecycle and reuse

1. **Find the light with the Card alone.** Open Light & Sky. Turn the rim or click the large time. Sweep June to December and watch the shadow change. Open the date for day steps. Choose Toronto, then Coordinates. Change just the fixed offset from −04:00 to −05:00. The same instant reads an hour earlier. Change latitude and elevation, choose **Apply, then pin…** and name the place. Return through the location list. Try Rain. The weather is yours to choose, independent of historical conditions.
2. **Work entirely on the ground.** Dismiss the Card with ×. Open Sky compass. Drag the gold path, then the time strip. Open the date for the year curve. The pin, cloud and layers buttons access places, weather and environments. Apply Polar winter. Click the strip time and inspect the Sun below the horizon. Try Midnight sun, Civil twilight, Full moon and New moon. Each applies a complete, editable sky.
3. **Keep one deliberate departure.** Apply Afternoon. Open Custom on the Card or Natural on the strip. Pin Sun direction. Aim on the Sun map or turn the red ground grip. Pin strength and reduce it. Move to 23:00. The Sun stays where you put it, the Moon continues moving, and the clock band still tells the natural story. Inspect Natural now. Release direction alone, then return to Natural. Neither action rewinds the clock. With both views open, minimize the Card using −, change time on the strip and restore from the live summary.
4. **Keep a look for another World.** Change weather or pin the Sun. Save as a named preset from the Card or the strip’s layers menu. Change the time and compare Restore preset with Update. Open ••• for rename, duplicate saved version and remove. Remove a copy after applying it. The World keeps its sky. Save World separately, make another edit and restore the last World save. The personal library stays intact.

## Test the fit

Choose **Two levels** from the scene menu. Toggle the terrace and ground. Use Place to pick clear floor, then try a point inside the building. Orbit with the XYZ navigator or middle drag, pan with Shift + middle drag and scroll to zoom. Switch projection. When the compass withdraws, try Find space, then Frame. The latter changes your view. Select hides the compass. Move lets you drag a selected group in the single-level examples.

Arrow keys on a focused clock or strip step minutes, and on a year curve step days. Shift multiplies the step by 15. Escape cancels a drag. Undo and redo cover World edits. Play from Compare previews a day or year. Pause keeps a moment. Escape or completing the cycle restores its start. Paper keeps the model easier to read in darkness.

## Review boundary

The specimen uses the repository’s LF geographic evaluation for both views. The rendered architecture, selection and editor shell are illustrative. This study cannot establish production picking, indoor occlusion or lighting fidelity. [The handoff](./HANDOFF.md) specifies the accepted behaviour, integration work and the personal library contract. The personal sky and location Library extension is deferred pending separate authorization. Production implementation requires separate execution authorization.

Regenerate the two review artifacts from [source](./source/) with the repository’s locked dependencies. The second command checks exact output. Both run the focused tests.

```sh
node docs/design-system/observatory/source/build.cjs
node docs/design-system/observatory/source/build.cjs --check
```
