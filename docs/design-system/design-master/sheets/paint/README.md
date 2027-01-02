# Paint a wall · how it works and where it stops

One lit wall whose surface is a live composite of layers. An exploration: the programme has no painting in it, and nothing here changes that.

## Files
`paint.js` interface and state. `engine.js` scene and compositor. `stamps.js` starter stamps and repeats. `maker.js` New stamp sheet. `icons.js` accepted icons, plus `MISSING`: drawn here to the same rules and not accepted yet. `blender.js` writes the layers as a Blender script. `tex/` images.

## How it comes into the app
- Two ways in, one tool. From a selection: Surface tab, Paint. On its own: palette in the rail. `U` does both. A stroke stays on the surface it started on.
- One switch for reach: This wall or Both walls; This one or All 3 copies. World starts on this one, Studio on the shared shape.
- Changing the Finish keeps the paint. "Make it its own" cuts a copy loose with its paint.
- Opens on Finish, size and four tools. More controls adds tips, strength, scatter, blend, masks, nodes and saved Finishes.
- First deliverable: walls and floors, four tools, drawn stamps, once, border, pattern, simple layers. Later: Studio objects (need unwrapping), outline and picture stamps, masks, nodes, saved Finishes.
- A stamp is only a shape. Borders and patterns are live layers, edited by beads on the wall.

## The idea, in brief
- A layer is a Finish + a mask + opacity. A mask is a short row of steps. Brush strokes are one of those steps.
- Steps and Nodes are two views of the same row, so nothing converts and nothing is lost. Nodes adds Blender's names and the wires.
- Pick a Finish: you paint on top. Pick a layer: you paint in that layer. No guessing.
- A mask can only be reused by layers above it, so loops cannot happen. Reordering past it puts the step on hold and says so.
- Save as a Finish folds layers into one swatch. Patterns travel and re-fit each wall; hand strokes stay on their wall.
- Free wiring belongs only inside a saved Finish. Not built here.
- During a stroke, controls over the stage fade and the right column dims.

## Names
Finish, Layer, Mask, Opacity, Blend, Levels, Invert. No coined words. Layers' "Only / Also / Except" are Multiply / Lighten / Invert then Multiply.

## Checked, 2026-12-22
- Chromium 158 with a software renderer, 1440x790, mouse and keyboard, most runs at reduced texture sharpness: both ways in, leaving, strokes on walls and floor, stopping at the corner, both walls, Ctrl erase, Undo, right-click menu, Finish change keeping paint, border and pattern beads, one copy and all copies, make it its own, Tab to Studio and back, drawing and saving a stamp, outline and picture stamps opening, save and load, save as a Finish, F size, Shift click, scroll to turn. Page in light and dark.
- The copied script ran in Blender 5.3.1 for five surfaces with no invalid links. Not rendered again.
- Not checked: a real MacBook or trackpad, real graphics speed, Safari, Firefox, Ctrl drag on a Mac (Ctrl click is a right click there; the page catches it, and Eraser is the other way), screen readers. Phone, tablet and pen are out of scope.

## Limits
Twelve layers, eight steps a layer, one reused mask a layer. Both walls means these two. The door reveal and bench are not paintable. Blender export leaves out relief, and stamp borders and patterns arrive as empty images. Own stamps are kept in this browser only.
