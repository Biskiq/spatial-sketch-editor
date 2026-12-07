# Forest Atelier — menus and commands

**Status: proposed creative foundation, not an implemented menu or keymap specification or the definitive approved design.** The operation examples below are grounded in existing code and contracts; a listed menu location is a proposed access path, not a claim that it exists today. The shared keymap below is a design direction, not a promise that the editor currently implements it. See the full [interaction lifecycle](./interaction.md).

## A legible application, not a second tool system

Keep a single, quiet named menu line above the workspace strip: **File · Edit · Add · Select · View · Window · Help**. The same line remains in World, Studio and Experience; its contents are tailored to the current task. Place **Search commands** at the end of the line and keep project, save state, history and Preview in the surrounding application chrome. The menu is an index of capabilities; the Stage is still the place to make things.

```text
biskiq.    File  Edit  Add  Select  View  Window  Help       Search commands
                                      ┌────────────────────────────────┐
                                      │ Hierarchy                    ✓ │
                                      │ Properties                   ✓ │
                                      │ Library                        │
                                      │ Environment                    │
                                      │ Surface                        │
                                      │ Construction                   │
                                      │ Sequence                       │
                                      ├────────────────────────────────┤
                                      │ Save workspace arrangement…    │
                                      │ Restore default arrangement    │
                                      └────────────────────────────────┘
          WORLD  |  STUDIO  |  EXPERIENCE
```

This is a proposed Window menu, not an inventory of current panels. Show only panels applicable to the present workspace; a cross-workspace instrument can name its other valid context in its description. A checked item is visible, not an assertion that its data is editable. Window is the dependable recovery path even when all panel edges are hidden.

### One operation, several invitations

- **Pictorial creation** arms a task: the wall picture means “draw a wall,” not an immediate unqualified write. The corresponding named **Add → Wall** and search result arm the same task. Pointer tools choose how the next gesture behaves; they are not object categories.
- A **context menu** offers actions eligible for the selected subject and gives a reason when a useful action cannot run. **Properties** exposes the same canonical property writer as the on-Stage adjustment; editing a value is not a parallel implementation. Where an operation requires a scope decision, show its reach before acceptance.
- **Search commands** finds the same named operations as menus, including aliases such as “paint” for a Finish task. Results identify workspace, action and whether they arm a tool, open an instrument or write immediately. Search can offer a switch to a relevant workspace, but does not silently switch project or selection. Revalidate selection, source and capability at invocation; explain refusal rather than running against a stale target.
- **Shortcut labels** accompany commands only when actually assigned; tooltips and Help → Keyboard reference derive from the same registry. Text input and focused controls retain their normal keys; avoid collisions with browser, OS and assistive technology. Shortcut remapping is a proposed preference, not a current promise. Today the editor’s Keys panel documents **⌘K / Ctrl+K** for its bounded Find; that Find only knows entries supplied by mounted adapters, not a universal command catalogue. See [EditorHead](../../apps/editor/src/lib/authoring/stage/shell/EditorHead.svelte) and [Keys panel](../../apps/editor/src/lib/authoring/stage/shell/StagePanels.svelte).
- Inapplicable actions are absent from ordinary contextual surfaces; a named menu can retain a discoverable relevant command disabled with a concise reason and remedy. Do not populate menus with every hypothetical capability. Keyboard focus returns to the invoker after a cancelled task, and Escape unwinds a preview before disarming its tool.

## Representative command reference

The names and placement below are **design proposals**. **Grounded** means a related capability exists in current source or its domain contract; availability still depends on target, context and validation. **Extension** means an anticipated capability with no implementation claim. Source contracts and code, not this table, decide what can execute.

| Menu | Proposed entries and context | Grounding and limits |
| --- | --- | --- |
| **File** | Open project, Save, Download source, Open source, Preview | Grounded: current Head exposes project/source, Save and isolated Preview. Source replacement remains guarded; Preview is not a second authored project. [Head](../../apps/editor/src/lib/authoring/stage/shell/EditorHead.svelte), [architecture](../reference/architecture.md). |
| **Edit** | Undo, Redo, Duplicate, Delete; contextual **Move**, **Rotate**, **Scale**, **Place on floor** | Some related operation families are grounded; general-purpose modal Move / Rotate / Scale are proposed shared interactions, not universal existing capabilities. Subject-specific validation and one shared chronological history apply. Deletion and duplication are not universal promises for every selection. [Scene](../reference/scene.md), [architecture](../reference/architecture.md). |
| **Add** | **World:** Wall, Space, Opening, Object, Light. **Studio:** Draw form, Add part, Insert object copy. **Experience:** View, Presentation, Guide, Add Stop | Grounded in Layout, Scene, Camera and Experience families, with eligibility and current limits. “Add part” concerns a supported assembly, not a fabricated hierarchy. See [Layout](../reference/layout.md), [Scene](../reference/scene.md), [Experience](../reference/experience.md) and [Experience controller](../../apps/editor/src/lib/authoring/experience/experience-controller.svelte.ts). A pictorial button and the named command reach the same operation or arming session. |
| **Select** | Select, select eligible subject from Hierarchy, clear selection; selection filters as useful | Selection itself is grounded; the named menu and richer filters are proposed. Selection, task focus and a relationship reference are distinct. Do not imply unsupported partial multi-selection edits. |
| **View** | Fit, Plan / 3D, frame selected, show or hide relevant guides | Grounded viewing concepts; exact menu reach depends on mounted context. Plan and 3D read the same source and Camera authority; viewing changes do not make an Undo entry. [Camera](../reference/camera.md). |
| **Window** | Show/hide the applicable instruments; save an arrangement; restore workspace defaults | Proposed panel management, not current implementation. The [panel language](./panels.md) defines recovery and per-workspace arrangements. |
| **Help** | Search commands, Keyboard reference, contextual help | Current bounded Find and Keys are grounded; a complete command catalogue and contextual help are extensions. |

## Shared keymap · discoverable first, transferable with practice

These are **proposed shared defaults**, not existing editor functionality. They borrow the names and modal sequence of Blender's [default keymap](https://docs.blender.org/manual/en/latest/interface/keymap/blender_default.html), [viewpoints](https://docs.blender.org/manual/en/latest/editors/3dview/navigate/viewpoint.html), [numeric input](https://docs.blender.org/manual/en/latest/scene_layout/object/editing/transform/control/numeric_input.html) and [transform modal map](https://docs.blender.org/manual/en/latest/modeling/transform/modal_map.html), adapted to Biskiq's Y-up world and browser. Every command has a named menu/search entry and visual access. A shortcut shown in a tooltip comes from the same registry as its command, contextual guidance and keyboard reference; never advertise an unavailable or unimplemented binding.

| Context and intention | Proposed shortcut | Equivalent / qualification |
| --- | --- | --- |
| Stage · Move / Rotate / Scale | **G / R / S** | Select a subject, then invoke. The toolbar deliberately selects a pointer tool and reveals its idle handles; a gesture starts the operation. Edit and search can invoke the same operation directly. G means grab/move, not a permanent tool switch. |
| During a modal transform · axis | **X / Y / Z** | Constrain in the active frame. Repeat the same axis to alternate Global/Local, then clear. Label frame and axis; Global Y is up. |
| During Move or Scale · plane | **Shift+X / Y / Z** | Exclude that axis; e.g. Shift+Y is Global XZ. Rotation has an axis rather than a plane constraint. |
| During a modal transform · exact amount | **digits, decimal, minus; Enter** | Signed delta in metres, signed degrees or scale factor, respectively. Backspace edits; the compact operation readout contains a labeled, directly editable value and units. Free and plane Move use the established gesture direction in the captured working plane; without one, request a direction or explicit axis rather than silently choosing X. |
| During a modal transform · accept / cancel | **Enter / Escape** | Click to accept keyboard-led operation; release accepts a handle drag; right click may cancel where the browser permits. The active Edit menu offers labeled Confirm and Cancel alongside eligible constraints. |
| During a modal transform · snap / fine | **Ctrl held / Shift held** | Temporarily invert the visible snap setting / reduce sensitivity to 1/10; release restores it continuously. Shift+axis is a plane chord, not fine motion. Shift+Tab toggles the persistent snap setting; an accessible toggle must remain available. |
| Stage · Adjust Last Operation | Open the collapsed disclosure after an eligible acceptance | Edit the accepted amount, then Apply or press Enter. Escape discards the draft. This revises the original operation from its captured start. |
| Stage · axis views | **Numpad 1 / 3 / 7**; **Ctrl+Numpad 1 / 3 / 7** | Front / Right / Top; Back / Left / Bottom. Alignment is orthographic and follows Biskiq Y-up. Compass endpoints and a labeled View menu provide all six with no numpad. |
| Stage · projection / frame / recover | **Numpad 5 / Numpad . / Home** | Toggle perspective/orthographic, frame selected, frame all; the compass and on-demand navigation / View controls provide equivalents without a permanent button bank. Do not intercept browser/Home or decimal keys while another control or text editor owns focus. |
| Stage · incremental orbit | **Numpad 2 / 4 / 6 / 8** | Orbit in 15° steps; View menu supplies non-numpad equivalents. **Numpad 9** offers opposite view. These are view movements, not Plan/Section commands. |
| Stage · selection | Click a subject; **Escape** clears selection only when no operation, menu, or focused input needs it first | Hierarchy selects the same identity. Multi-select eligibility, box selection and filters depend on the selected domain; do not promise a universal writer. |

**Proposed extensions, not defaults:** a View pie for non-numpad keyboards, tool-switch hotkeys, repeat-last-operation, richer numeric expressions/components, snap-base selection, alternate frame/pivot pie and custom bindings require browser/device testing and a coherent registry before assignment. For example, Blender uses `.` for a pivot pie and `,` for transform orientation, but an input decimal and browser focus can collide; reserve their use in context rather than introducing competing meanings prematurely. Blender's 3D Cursor and its pivot semantics are not implied. Spline's `S` focus conflicts with the chosen Blender Scale shortcut; its `M` projection binding is also not adopted by default because the navigation / View controls and Blender's numpad convention already provide the action. Offer both named actions visually rather than relying on Spline bindings. The [Spline shortcut reference](https://docs.spline.design/basics/keyboard-shortcuts) is a complementary discoverability source, not the default keymap.

**Scope and focus:** Plain keys act only when the Stage or its explicitly focused spatial control owns keyboard input and no text field, IME composition, dialog, menu or assistive interaction has priority. Escape closes the innermost transient state first, cancels a modal operation before deselecting, and returns focus to its invoker. Do not override browser, operating-system or assistive shortcuts; `Ctrl+Tab` and `Ctrl+1`–`9` in particular are browser-reserved, so opposite views must work from the compass/menu if the browser intercepts a nominal Blender numpad chord. `Ctrl+K` / `⌘K` may conflict with the browser address/search behavior: the existing bounded Find is not a promise of universal command search, and menu access must remain reliable. Keyboard remapping, platform-specific bindings and conflict warnings are design extensions. Touch and keyboard users must have labeled controls for every essential operation, a discoverable, labeled confirmation and cancellation path and no dependency on hover or context menus. Browser capture, focus order and platform modifiers require actual implementation testing.

**Specialist bindings:** geometry mode and sub-element editing, extrusion, architectural drafting, material authoring, sequencing and assembly constraints are intentionally not assigned here. Specialists may propose context-specific bindings with visible scope and collision review, but should preserve the shared modal transform keys unless a domain reason is explicit. Selection, task focus and relationship references remain distinct; a keymap does not grant a domain operation authority.

### Contextual depth, not a permanent specialist menu

| Context | Representative operations | Status / meaning |
| --- | --- | --- |
| **World · architecture** | Draw or revise a Wall; create an Opening; choose a Level; measure; set a supported dimension | Grounded in Layout, with each operation’s actual validity and supported writer. Prefer width, height, base and relation to generic XYZ fields. |
| **World · appearance and light** | Choose or apply a Finish; edit a selected point/spot Light; adjust Sky | Grounded in Scene’s Finishes, point/spot Lights and Sky; the proposed Surface instrument is a shared entry into appearance, not a new source owner. Advanced material layers and painting are extensions. |
| **Studio · form and assembly** | Draw a native form; set width, height or depth; add or edit an eligible part; insert a detached object-definition copy | Grounded in [Scene](../reference/scene.md) and `create-form`, `set-form-size`, `place-object-definition-copy` planners. A form’s size has one writer. Profile holes are supported in admitted native forms: the Scene contract describes keyed inner loops and their validity constraints. Construction planes, generalized geometric constraints, revolve and parametric relationships are **extensions**; do not infer their availability from the study. |
| **Experience · composition** | Create Guide; add or reorder Stops; set stay and Cut/Travel; frame a View; Preview | Grounded in the [Experience controller](../../apps/editor/src/lib/authoring/experience/experience-controller.svelte.ts) and [Experience contract](../reference/experience.md). Guide order is linear; Travel relies on Camera connectivity. Branching, cinematic timelines and richer transition types are extensions, not implied by an editorial strip. |
| **Surface · World or Studio** | Open the selected Finish, inspect assignment and edit supported properties | Grounded for the current Finish family; layering, masks, procedural graphs, texture painting and advanced mapping are extensions. No fourth permanent workspace is required. |
| **Optics / environment** | Edit existing Sky or supported Light; inspect an optical effect | The first is grounded; geographic celestial authoring, weather and optical analysis are extensions. Present these as instruments when justified, not a grid of disabled tools. |

**Owner boundary.** A menu never becomes an operation owner: Layout owns architecture, Scene owns objects and appearance, Camera owns Views and paths, and Experience owns editorial order and pacing. A Presentation references Views; a Stop is an occurrence, not a View or Presentation. Keep one selection facade, one project and one history; do not turn a panel arrangement or workspace switch into authored project content.
