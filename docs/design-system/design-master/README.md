# Design master · sheet map

**The design Biskiq is working towards, gathered for planning.** Assembled on 22 and 23 December 2026 from the owner's review of each sheet. Start with the [master sheet](./sheets/master/index.html), then read the [handoff](./HANDOFF.md) for what to build, what is locked, what is missing and what only the owner can answer.

These are interactive drawings. They run on their own small models, change no project data and are not evidence that production does any of it. Nothing here authorizes implementation. [Domain contracts](../../README.md) keep authority over meaning and validity.

> **Champagne has replaced honey.** The owner chose champagne, `#f2dcae`, and `#94753a` on Paper, as the default picked colour on 22 December. The sheets were kept as drawn, so they still show honey as a stand-in and call the colour open.

## Open them

GitHub shows the source, not the page. Serve the folder instead:

```sh
python3 -m http.server 8861 --bind 127.0.0.1 --directory docs/design-system
```

Then open <http://127.0.0.1:8861/design-master/sheets/master/index.html>. Use a window about the size of a 13-inch laptop. Each sheet needs WebGL 2 where it draws in 3D. Typefaces load from Google Fonts and fall back to system ones offline.

## The sheets

| Sheet | Governs | Status as a whole |
| --- | --- | --- |
| [Master](./sheets/master/index.html) | Feel, shell, shared rules, shared keys, moving things, and the five overall layouts: World, Plan, Studio, and Experience at rest and with a tour open. [Moving things](./sheets/master/moving.html) and [Icons](./sheets/master/icons.html) belong to it. | Accepted. Each rule carries its own tag. |
| [Colours](./sheets/colors/index.html) | What each colour means, the candidates for the picked colour, and the one colour reference to build | **Picked colour decided: "Champagne, lighter".** The page still says open. The reference system is for later. |
| [Experience, Plan and sound](./sheets/experience/index.html) | Tours, stops, optional views, camera, preview, and how Plan is drawn. Sound is a silent sketch. | Structure and calm defaults locked. Sound later. |
| [Brainstorm](./sheets/brainstorm/index.html) | Panels and list, sky panel, storeys, roofs, openings, frames, and how Studio feels | Accepted in general, with a few locked items |
| [Guided lessons](./sheets/lessons/index.html) | Step-by-step teaching: a garden room, a table and a chair | Proposed |
| [Paint a wall](./sheets/paint/index.html) | Fill, Brush, Stamp, layers, masks and nodes | Direction liked. **Not a programme requirement.** |

Beside them:

- [An earlier roof outline](./sheets/roof-outline/index.html#roofs): drawing the outline first. Only that part of the page still matters.
- [Tool map for Studio](./sheets/brainstorm/REFERENCES.md): which part of Atelier owns each tool's detail.
- [What production's camera and tours do today](./sheets/experience/PRODUCTION-CAMERA.md): behaviour the new shell must keep.
- [Rules and values for Experience and Plan](./sheets/experience/NOTES.md), with line weights and what was tested.
- [How Paint works](./sheets/paint/README.md) and its limits.
- [Interaction audit](./audit/README.md): 46 families checked against code and programme, with contradictions.

Older sheets that still count: [Observatory](../observatory/README.md) for sky, time and weather (accepted 16 December), [Studio](../studio/README.md) for each tool's detail, [Forest Atelier](../README.md) for menus, panels and icons, and the November [World](https://github.com/Biskiq/spatial-sketch-editor/blob/closed/259-pre-final-prune/docs/reference/design-system/world-interaction-sheet.html) and [Experience](https://github.com/Biskiq/spatial-sketch-editor/blob/closed/259-pre-final-prune/docs/reference/design-system/experience-interaction-sheet.html) sheets, which left main in the November documentation refactor and live on at that tag.

## Which one wins

1. **The owner's later words** win over any sheet. The handoff quotes them where they settle something.
2. **The master** wins on feel, shell, keys and layout, over every other sheet and over Forest Atelier.
3. **Colours** wins on any colour value, over the master as well, except the picked colour, where the handoff records the owner's choice.
4. **Experience, Plan and sound** wins on tours, cameras and Plan. **Brainstorm** wins on roofs, openings, panels and storeys.
5. **Atelier's Studio** wins on how a tool behaves in detail. **Observatory** wins on everything inside its instrument.
6. **Lessons and Paint** decide nothing outside themselves.

## Reading them safely

- The pages were written as a conversation with the owner. "You" is the owner. "I" is the design side.
- Brainstorm, lessons and Paint still show picked things in white or another earlier colour. Read that, and honey, as champagne.
- "Accepted" on an older page can mean accepted in general. The handoff separates that from locked.
- A tag on a sheet and the handoff can differ. The handoff checked each one against the owner's words.
- The master draws brighter X, Y and Z than Atelier and the colour sheet name. That is an open question, not a decision.
- The sheets share early copies of one sketch engine, so small behaviour can differ between them. The master's version is the current one.

## Third-party parts

[Three.js](./vendor/LICENSE-three.txt) r160 and r180, MIT. Finish images come from Biskiq's own library, derived from CC0 sources recorded under `apps/editor/assets-source/`. Moss, gold leaf and the stamps in Paint were made for it.
