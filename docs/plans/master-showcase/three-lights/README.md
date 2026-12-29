# M0 · Three Lights

[House programme](../README.md) · [Seven invitations](#seven-things-to-do) · [Launch test](#done) · [Transfers](#what-house-may-inherit) · [After G4](#one-session-after-g4)

![From the east, an oak-backed mirror, a pool and a glass bar. A bright oval on madder, a small spectrum and a high patch on lime.](plates/room-view.svg)

**Where does the light go when you move the red screen?** Three tall openings face south. Each is a *light* in the architectural sense. One feeds a prism, one a shallow basin and one a mirror aimed across the room.

A visitor can answer the question twice. First with their eyes, then by asking the room to show what changed on its surfaces and what the computer kept. **A diff for light** names the instrument. The reason to build it is to let someone challenge a world that remembers its illumination.

**Approved concept, open engineering.** One independent public work before [A House of Impressions](../roadmap.md), one launch. The owner has approved the direction. The set-out and controls below are design decisions to test. G4 remains open. Programme acceptance waits for [one joint reconciliation](#one-session-after-g4). No building, commissioning, extraction or publication is authorized.

## The first minute

| A · Catch the spot | B · Let it through |
|---|---|
| ![Light hits madder. The mirror is outside the view.](plates/diff-before.svg) | ![The screen moves away and the light lands on the wall behind it.](plates/diff-after.svg) |

1. Arrive in silence. Let the eye follow the three cuts of sun to the red face. After a pause, one invitation at its brass edge, **Slide me**. Drag the edge or take a single step to B. The oval slips off the paint onto pale plaster. Look for the quieter change in the red return on the floor.
2. Turn until the mirror and windows leave the frame. Move again from an arbitrary intermediate position. Follow the spot from another angle. The reflection seen **in** a mirror should move with the eye. Light thrown **by** it should stay on its receiver until a physical input changes.
3. **Before** brings the screen back under the same eye. **Show changes** follows the old patch on the moving face and the newly lit plaster. **How much work?** opens the receipt. Undo and try to catch the spectrum on madder instead. There is no forced tour or score.

![Three challenges to the demonstration](plates/change-and-work.svg)

**The proof needs both halves.** A fresh solve could draw every one of those pictures. For the screen move, show a changed path and its indirect consequence against a fresh reference **and** identify real, still valid transport reused in producing B. Follow a retained contribution through to an installed result. Include a formerly clear path that becomes blocked in reverse. Check the eye-only move separately for unexpected World sampling and charge view work. A cache entry, unchanged pixel, common seed or held A cannot establish reuse across an edit. Repeat with an unprepared position. A global rebuild on an hour change is a useful contrast. If every physical edit starts from scratch, the central demonstration is missing.

## The room

![Plan showing both screen positions, the fixed mirror aim and the three clear openings](plates/plan.svg)

Keep the 7.8 × 5.4 × 3.6 m interior. The window heads keep direct sun off the upper north wall at noon. The long diagonal lets a visitor see the screen release the spot without standing in front of the mirror. Keep the middle low and the north aisle empty. Raising the basin to the glass axis would flatten the view into the water. Stagger the two benches in depth.

**Set-out in metres.** The plate origin is the inside southwest corner. Read triples as east, north, height, mapped to World (east, height, −north). The south reveal is 0.35 deep. Clear openings 1.60 wide centred at 1.85, 3.95 and 6.05 run from 0.30 to 3.00, with 0.50 piers. No unaccounted panes or bars. Close the east door flush during the visit. Use [House's orchard and clock](../environment.md), 8 October 2027 at 11:00 UTC, **12:00 at fixed +01**. Keep sky, air and exposure fixed for the screen pair.

- **Entrance.** From (7.55, 2.90, 1.58), look level toward (2.55, 1.75, 1.58). The wide study crops the nearest opening. Frame with Camera, keeping the spot, prism return and high water patch separated at the target crop. Let the near brass rim and turned oak back explain the mirror's pivot. Show the silver face on approach from the other side. Give the wall behind the screen enough quiet space for B to read.
- **Mirror.** Radius 0.24, centre (5.65, 1.45, 1.25). Bring the whole bench 0.35 closer to the window. In the former set-out the window head shaded part of the disc. Bisect the directions to the sun and to (0.61, 3.60, 1.15) once at opening. The continuation meets the west wall near north 3.86, height 1.14. Never steer automatically to keep a hit.
- **Screen.** Foot centres (0.50, 3.00) and (0.72, 4.20), top 1.85. B translates both 2.00 east and 0.70 north. Keep the 0.44 feet and stiles inside the dashed area, including during turns. The bright face returns colour into the room. Avoid a red halo through the back. In the close view of B the screen hides the spectrum from the eye. Step sideways to check that light is still there.
- **Making.** Use [L1 lime, W1 oak, M2 brass, T1 linen and P2 madder](../materials.md#finish-schedule), with the slate basin as the darkest mass. Let the window reveals stay warm against cool shadow. Carry the same small brass pivot detail into screen shoes and glass supports. Resolve end grain, frame thickness, contacts and the waterline at hand distance. Stock or native shapes first. No required import, decorative props or commissioned set.

![Quarter-hour access checks at fixed opening positions](plates/hours.svg)

The dots check the sun centre through both reveals at the fixed bar corners, water centre and 40 mirror rim samples. All pass together at the sampled times from 11:45 through 13:00. That gives a starting neighbourhood for tuning. It says nothing about where a reflected beam lands. **Keep misses.** A grazing cut, an instrument in shade and a completely quiet hour must still make good pictures. Give the visitor a way back to noon without moving anything else.

| Prism · low on lime | Water · above it |
|---|---|
| ![Two-face prism sample rays reach the north wall](plates/section-prism.svg) | ![Incoming and reflected rays clear the slate rim](plates/section-water.svg) |
| A 0.60 long, 45° dense glass bar, section altitude 0.12, axis (1.65, 1.80, 1.20), roll 195° from up toward north. The 415 and 690 nm sample rays leave different points and land about 0.20 apart. | Basin from east 3.00–4.90 and north 1.35–2.25. Rim 0.45 high, 0.08 wide. Water 0.12 deep at 0.39. Trimming both legs against the lip puts the opening reflection about 2.75–3.16 up the wall. |

**Use the drawings to find mistakes.** Run `python3 -B geometry/plates.py` here with NumPy. [Set-out](geometry/layout.py), [sun and glass](geometry/phys.py), [perspective](geometry/draw.py) and [plates](geometry/plates.py) use simplified geometry. Colours, air, shadow shapes and change marks are illustration. Sample separation is neither spectrum width nor a visibility guarantee. [One line](plates/layout-one-line.svg) loses everything at one obstruction. [One lantern](plates/layout-lantern.svg) lacks independent control. [Three lights](plates/layout-three-lights.svg) can be isolated, then made to interact.

## Seven things to do

A handle belongs to the object. On focus show one verb, its travel and the real stop. Provide the same named actions in a small **Things to try** list from arrival, including keyboard steps, direct destination buttons and touch targets large enough for a finger. Show the affected receiver on request via Camera, with **Back to my view**. No hover, precise drag, sustained press or colour discrimination required. Use cuts for reduced motion. A single handle owns the gesture until release or Escape. Cancel restores the last committed pose. Navigation never grabs a drag.

| Invitation | Allowed move and discovery | What should surprise the visitor |
|---|---|---|
| **Slide the screen** | Translate by a shoe, turn by the stile. Offer A and B as reachable stops, allow intermediate positions. | The lit area leaves the face. A nearby neutral surface loses some red even outside the spot. |
| **Aim the mirror** | Slide its foot along the east bench. Turn the rim or tilt by the pin, one axis at a time. Give the opening aim a tactile index. | Walk around the disc to separate changing reflections from the moving pool on plaster. A small turn can miss the screen. |
| **Roll the prism** | Slide along the west bench, roll with the knurled end. Index the opening roll and a second useful setting. | Near minimum deviation the band slows and turns back. Find the roll where part of the band disappears. |
| **Draw the linen** | One taut 0.76 wide strip on a rail 0.12 inside the wall. Park at east 6.94–7.70. Detents at the three openings. | Sweep just an edge across a beam. Compare the transmitted patch with the uncovered part. It cannot black out a 1.60 opening and may straddle a pier. |
| **Touch the water** | Prefer one bounded impulse at the touch point, with a centre button and replay. If still, offer **Look across / Look down** at the basin instead. | Find the high return, then break it into moving lines. At rest compare reflection and visible bed from two angles. Shade the middle opening to test what feeds the high patch. |
| **Change the hour** | Scrub one day, step by keyboard, return to noon. Mark useful times only after verifying them. | Watch a colour disappear as the reveal cuts off its source. Leave the instruments where the visitor put them. |
| **Before** | Hold or toggle, then choose ordinary A, ordinary B or changes. A fixed pair remains explorable. | What looked dramatic in the picture may have changed little arriving light. Ask for the work separately. |

Prefer free walking within the shell. Keep visitors clear of glass, slate, doors and the moving feet. Check the entire sweep against other objects and the eye, including at corners and on reversal. Limit motion at the first real stop with a visible reason. Do not silently move the eye, teleport a blocked object or constrain the optics to successful poses. Offer a clear return View and **Put it back** from anywhere. Camera owns all Views, standing places, routes and pose evaluation. Visitor changes stay in this visit and never edit the World.

### Where the experiments can fail

Use the same room for these controls. Freeze the accepted travel and useful angular ranges from clearance and optical checks before launch. Start with the screen, mirror, prism and hour in plain finishes, including a cold entry, one continuous drag and a reversal. Check the risky basin contact and panel law before dressing. If a mark needs a single pixel-perfect setting, change the throw, stops or contrast. Do not paint the mark onto the receiver.

| Question | Discriminating check in the eventual room |
|---|---|
| Is the coloured return real? | Compare madder with an equal-lightness neutral screen at the same pose. Separate the hard occlusion from changed diffuse return on a shaded floor patch. Check the opposite face and a remote control. Move the blocker into a previously empty beam and back. |
| Does the mirror actually redirect the sun? | Check reflected direction and footprint with finite disc, projected area, support shadows and reveal clipping. Sweep the edge across screen and wall, then remove direct sun. No spot follows the camera, shines through the frame or remains on both receivers at full strength. |
| Is the spectrum earned? | Test the finite source, bar ends, support, wavelength-dependent loss, competing exits and total internal reflection at opening, either side of minimum deviation and near cutoff. Check band order, width, overlap and integrated return against the same glass with dispersion disabled. Reject three painted stripes or an unearned rainbow in shade. |
| Is the sheet doing optical work? | Compare open, partial, centred and opaque controls. Check front and back, transmitted width, remaining direct core, absorption and return. Include the sheet in the mirror and across the prism. A blurred shadow alone cannot qualify fabric. |
| Can water belong in stone? | Check admitted boundaries first against [the water table](../dynamics.md#the-water-table). One interface per crossing, no coincident shells or invented luminous gap. Compare near-normal and grazing reflection, refraction to the bed, lip clipping and loss into the basin. Confirm that the weak high return survives sky fill at fixed exposure. For motion, share phase and normals between the seen water and its thrown light. Test edge, pause, repeat and decay back to calm. |
| Can the visitor spoil the composition? | Sweep limits and nearby settings, combine shade with a turned mirror and a displaced screen, then scrub out of direct sun. Check from the entrance, reverse, close to the rim and with the source offscreen. Require credible contact, believable darkness, a readable way home and no stale mark. No promise of three simultaneous hits. |

## Two diffs, never merged

### The light diff

![A gain marked plus on plaster, a loss marked minus on the translated screen and a separate hatched colour-only control](plates/diff-light.svg)

**Ask what arrived.** At matched oriented surface footprints show `ΔE = E(B) − E(A)`, scene-linear RGB irradiance in declared World units and primaries, before local reflectance, view response, exposure, grade or encoding. Use the published physical solution. Clay is a display pass over those values. Never solve a repainted room. Never subtract pictures or divide a shaded pixel by albedo.

- **One owner per contribution.** Reconcile the full direct and sky terms, ordinary returns, focused light from mirror, glass and water, and subsequent returns, including any admitted medium. Count each physical path once across replacements, corrections and residuals. Recombine to the installed total at the test marks. A correction alone, an empty focused channel, a view-only highlight or a double deposit fails. A local repaint alone cannot change incident light there except through physical feedback.
- **Two visible signals.** Gold **+** and blue **−** encode signed `ΔY` with the declared luminance weights. Independently hatch a resolved colour change, including over a gain or loss. Compare chromaticity on reliable positive signals, for example the difference of linear RGB divided by its own Y on each side. Guard dark denominators, show signed channel differences on inspection and retain significant changes out of display gamut. Near black use absolute channel limits and label undefined chromaticity. A pure intensity scaling must not acquire colour stripes.
- **Try to hide a change.** Add `(+0.07152, −0.02126, 0)` to an unsaturated neutral in linear Rec. 709. With weights (0.2126, 0.7152, 0.0722) the signed luminance difference is zero. The resolved pair must still hatch, read “colour changed” and count once in area, also in greyscale. Run the real prism edge and a neutral brightness change through the same display. The synthetic pair tests the key, never certifies the prism.
- **Same place.** Match occurrence, semantic surface, side and local footprint. Carry the screen's face and normal with it. Integrate both grids over common physical support after resampling, splitting at edges. A wall hidden only from the eye still counts. A newly shadowed patch still has a reading. A foot in contact, missing side or lost correspondence gets a coverage mark, never an invented zero. Outline the old pose. Exclude the optical interfaces themselves and report their matte receivers. No screen pixels, mesh indices or nearest wall substitutions.
- **Same confidence.** Lock the scale to a declared opening neutral reference and keep the key visible, including saturation. Predeclare minimum meaningful luminance and colour differences, dynamic range and uncertainty treatment by footprint under [measurement](../qualification.md#measurement). Bound the paired difference including covariance of shared samples, bias, registration, reconstruction and both solves. Use simultaneous bounds for the displayed claim. Separate resolved change, within tolerance, inconclusive and no reading with text and distinct marks. An interval crossing a decision boundary stays uncertain. Predeclare required regions and coverage so dropping weak or difficult marks cannot pass.

### Who holds before

**One settled A and current B, owned by the visit.** Start with the qualified opening arrangement. On the first physical gesture retain the last settled predecessor, including its hour and physical inputs. Release commits one action. While B settles, say so. Superseding edits before settlement keep that A and label the whole span. The next new physical edit from a settled B promotes B to A. Undo is the return check below. No preview may become A. Looking, toggling the comparison and changing exposure do not advance it. For a ripple, compare only an explicitly frozen, qualified phase or the final calm state. Never report a moving peak as the settled difference.

- Toggle ordinary A/B with the **same current Camera and display**. In a pose unsafe in either state use an explicit common comparison View with a return. Show the clay diff on B. Keep the pair until the next edit, reset, exit or loss. Reserve a bounded immutable read of A or enough data to reconstruct it faithfully. A smaller matched receiver copy plus an ordinary A redraw is admissible if both modes pass. No second history, saved state, guaranteed residency in an evictable Undo cache or mandatory second live Canvas.
- **Undo** reverses a committed action. In the simple A → B → A case hold the original A through the return check. Report the return against A, explicitly distinguished from the inverse B → A edit. If a burst is only partly undone, compare the actual endpoint to the named A. **Put it back** cancels outstanding work, clears comparison and action history and restores opening poses, hour, calm water and entrance View. It establishes a new A after settlement. Neither operation promises a cache hit.
- Bind each presentation and receipt to visit, input identity, request and installed generation. On reversal during a solve, late results from the first A or B must never publish over the new A. Reconstruct from semantic inputs after eviction if needed. On device loss release both reads, explain the interruption and offer a clean restart. Refuse an unaffordable hold visibly, keep ordinary reversal available and withhold the comparison claim. Repeated refusal on the reference visit blocks launch.

### The receipt

![Field guide separating surface area, transport, other work and elapsed time](plates/diff-work.svg)

Lead with what happened, for example **The spot left the screen and reached the plaster.** Use that sentence only for the demonstrated pair. Offer **Show changes** and **How much work?** independently, with a persistent way to reopen the last result. Keep the room clear until asked. The short reading and technical detail refer to the same span. While settling show progress or refusal, never the last bill under a new edit.

| Line | What must be recoverable |
|---|---|
| **You did** | Starting and ending state, action or burst, hour, profile, live or settled status. Account for superseded gestures in the span. Keep the last action distinct from a multi-edit light comparison. |
| **Light** | Square metres resolved changed over comparable oriented area, including colour-only changes once. Also give total eligible, uncertain, unmatched and excluded scope. Weight by physical area, independent of tessellation or camera. Include a small bright patch in the explanation even when its area rounds away. |
| **Transport** | Per family name the unit, scope and identity. Partition old units into kept unchanged, repaired, replaced and retired. Reconcile the new inventory with survivors, replacements and additions. Show actual work including retries, discarded and partial work separately. Never pool launches, segments, exchange rows, samples and bytes. A newly cast path sharing a seed counts as new work. |
| **Other work** | Report planning and validation, exchange, gather, reconstruction, uploads, display and comparison as reused, partly redone, redone, inapplicable or unrecorded. Include setup, cancellation, waits and release. Use trace spans to explain overlap. Adding GPU service and elapsed CPU time does not measure wall time. |
| **Elapsed here** | Measure from gesture start through first useful current presentation, from release through first useful committed and settled presentations and to comparison ready. Identify any subsequent on-demand wait. For bursts retain total elapsed too. Include queueing and actual draw. Capture peaks with A, B, in-flight and retiring allocations together. |
| **Return** | Distinguish retained solution rebound, partial repair and fresh solve. Show time, work and agreement separately. Same input, same pixels, within qualified error and bit-identical restoration are different claims. |

**Kept transport is not a speedup.** Show one cheap-looking change that was expensive if observed. An unmeasured stage reads “unrecorded”. The installed reuse witness, other-work disclosure and presented clocks are indispensable. Omit a spatial work map unless the engine can attribute it. A line through a bounding box cannot establish path ownership.

Only claim savings on the evidence page. Use [the warm comparison](../editing.md#the-warm-comparison) and [paired rule](../qualification.md#decisions) on the same frozen edit with reuse enabled and disabled. Match initial state, cache warmth outside that intervention, quality, error, device, output and instrumentation. Include setup, retained memory and amortization, preview, settling, diff and presentation. Isolate cold, warm, Undo hit and eviction. Alternate at least eight independent AB/BA pairs, report distributions, paired 95% interval, failures and adverse tails. Require positive savings at the claimed endpoint without unhandled regression. Publish a loss or inconclusive result as such. No speedup is needed to launch.

## Scope

**One release gate.** Every row below must have its intended outcome or the explicit substitute, verified in the same visit. A substitute is a decision recorded with evidence and owner disposition, never a silent device downgrade. Where no substitute is listed, repair the gap or bring a hold or closure decision to the owner.

### A fallback is not a foundation

| Required outcome | Preferred treatment | Permitted launch substitute and residual |
|---|---|---|
| Beautiful room, three physical branches, live screen, mirror, prism, shade and hour, credible motion and settlement | Direct manipulation with clear stops | No stills, baked transitions or preset-only interactions. Drop direct dragging of a light patch before compromising the object controls. |
| Reach, reverse and inspect all seven invitations | Camera-owned free walking | Connected Camera standing places with look-around, near and reverse views, source out of frame and both safe comparison angles. No walking credit for H8. |
| One previous settled state, matched physical diff, installed edit reuse, receipt and restoration check | Reserved result with quick A/B toggle | Bounded lawful redraw as above. No Undo-only or photograph substitute. A receipt on request still has to be complete and timely. |
| Window strip changes physical transmission | Measured flat linen, front and back | Call it **frosted glass** and qualify that law. No cloth or paper credit. |
| Basin with legible reflection, transmission and high return | Touch, replay and reflected ripples | Still water with the two-angle invitation and physical shade test. No dead touch prompt. All dynamic water stays with H6–7. |
| Light visible in the window air, cut by real blockers | [Thin air](#light-in-air) with restrained dust | A qualified faint shaft may omit motes. A separately drawn shaft earns no coupled-air credit. A painted cone through a blocker fails. |
| Entry to a live, editable visit | Prepared opening keyed to the same physical state | A labelled still or plain wait within the entry budget. No new service or format. The first edit must work in either case. |
| One public link, straight film, inspectable source and evidence | Fixed World in the existing visitor player | A dedicated page in the same app using the same runtime-safe evaluators and WebGPU path. No editor session, general reader, Publish or `/p` activation. |

### Light in air

First ask whether qualified transport can support a **small, physically coupled thin medium** at proportionate cost. Limit the question to this room's window shafts. Compare clear and thin air at an open and partly screened bay. Check transmittance to the receiver, light scattered into view, any consequential return, energy ownership with the sky, and the moving shadow edge from both sides and offscreen. Include low sun and the mirror path. Bound omitted orders and check the light diff uses the same attenuated solution. Prefer coupling where it passes the physical, motion, memory and settlement budgets.

If it cannot, judge a separate, occlusion-aware reading against the same control at the admitted density. State what attenuation or return it omits. Bound the discrepancy in the room and at receivers, including the effect on the diff. Keep display-only air out of irradiance and disclose its display cost. Reduce density or omit motes if needed. A visible unexplained error, unbounded omission or double dimming fails. No weather model, general volume system or new research track.

## One public invitation

The link opens the room without an account. A visitor without supported WebGPU gets the captioned straight recording, text alternative, evidence and a short explanation. Show the screen move, look away, change the angle, inspect, Undo and make one expensive edit in the same take. Keep the pointer, waits and actual profile visible. A recording provides access and cannot pass the interactive gate.

**Give people a reason to send the link.** End the first comparison with an optional challenge, “Can you put the spectrum on the red screen without moving the glass?” Offer a second, “Can you take the light off the wall without touching the mirror?” Share the same URL with short human instructions, the hour and marked stops. Verify a fresh visitor can repeat the finding. No accounts, uploaded scenes, saved arrangements or replay protocol.

On one evidence page, connect the recording to the pinned build, actual limits, supported browser/device, methods, independent checks, raw trace and repeat instructions.

- **For Three.js builders**, follow one prism gesture through its real scene record, constraint, World update, transport, WebGPU presentation and clay reading. Link to the actual files and locked dependencies. Show which work belongs to Three.js, which to Biskiq and which effects are approximations.
- **For graphics engineers**, pair the screen receipt with the fresh control, a miss, a return after eviction and the most expensive edit. Give the sensor locations, accepted errors, seeds, work units and how to challenge the result.
- **For AI-assisted creators**, give one bounded, reproducible reading exercise. Predict what moving the screen halfway will change, find the limit in the source, try it in the room and explain any disagreement using the receipt. Obtain the owner's source licence decision and explicit redistribution clearance for the materials before launch. Keep reading, running and adaptation permissions distinct. Promise no kit.

Ask one question at the source link. **Which edit would you use to catch stale light?** Invite the hour, gesture, View, device and first unexpected mark in the existing project discussion. No new submission system.

## What House may inherit

**All entries are open.** These are ceilings on credit. Carry forward a working use and its adverse case, with input, enabled revision, result, limits and accepted evidence link. Mark each independently **qualified**, **fallback** or **not delivered** at disposition. Split a row for mixed results. Only the exact qualified portion can replace a first proof. Recheck changed assumptions in the actual estate. A fallback earns no credit for the capability it replaces. Early closure returns all obligations to House.

| Consumer in this room | Smallest result worth retaining | What House still proves | Result |
|---|---|---|---|
| Hour and opening detent | One daylight sweep with a real reveal miss for H1–3 and H7 | Aperture search, stair well, seasons, cloud and lamps | Open |
| Screen and formerly clear beam | Opaque edit, shadow and coloured return, repair against fresh for H1–2 | Furniture, many emitters, creator actions, estate Load and Light | Open |
| Mirror aim and prism roll | Per optic, a finite footprint, exit and recovery for H2, planar reflection for H4/6 | Curved weight, coats, roughness, overlapping panes | Open |
| Sliding sheet | One measured two-sided strip and edge for H4–5 | Towel, folds, paper response, overlap, wet fabric, leaves | Open |
| Basin | Shared boundary and, separately, moving reflection if qualified for H6 | Pond bed, silt, banks, plants, impact and ring timing, wind, rain and sound at H6–7 | Open |
| Window shaft | H5 blocker control and only the qualified thin-air terms | Shutter in the press room, longer paths, heterogeneous mist and the Air seasons at H4–7 | Open |
| Handles and walking | Separate bounded stops for H5 and Camera reach for H8 | Swept mechanisms, obstruction, Guides, captions, audio and resume | Open |
| Before and clay | Matched readings and uncertainty masks for H2/5 light comparisons | Actual lamp and layer pairs, independent references and artistic judgement | Open |
| Receipt and Undo | Installed-work attribution, negative dependency and return after eviction for H1/8 | Joined load, many rooms, creator history, actual Save and recovery | Open |
| Entry and first edit | Cold handover, admission, rejection and retry evidence for H8/9 | Private custody, separate T4 reader, rights, recovery and rollback | Open |

Use the [existing construction register](../adoption.md#construction-register) and [dossiers](../roadmap.md). M0 closes no row and removes no return. Keep maker tools, multi-room load, weather, sound and editions in House. Reuse existing Camera, Scene, illumination, scheduling, capacity and visitor boundaries first. No second solver, general editor, SDK, engine extraction, publishing system or speculative format. Every addition has to earn its place through a gesture, a visible reading or recovery here.

## One session after G4

**One engineering reconciliation for both works.** Read the accepted G4 closure, enabled defaults, independent references and integrated Stage and detached Preview results on the pinned tree. Include the actual live and device campaigns, exclusions and owner dispositions. Track revision, fixture, profile, source, harness and evidence separately. If qualification excluded a needed case, record a gap. Do not rerun or redefine G4 here.

Two dated leads are useful. The [interim field](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/illumination/display-field.ts) and [evictable solves](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/diffuse/kept-solves.ts) prompt the ownership questions. The later [live plan](https://github.com/Biskiq/spatial-sketch-editor/blob/a4f6ce2f04974e80a50cd593d92813c01e23c1ce/docs/plans/t2-light-and-form/g4-synthesis.md#cp4-live-illumination) and [closeout contract](https://github.com/Biskiq/spatial-sketch-editor/blob/a4f6ce2f04974e80a50cd593d92813c01e23c1ce/docs/plans/t2-light-and-form/g4-synthesis.md#closeout-contract) describe intended checks. Neither revision establishes delivered coverage.

| Decide together | Bring to the decision | Record the answer here and in House |
|---|---|---|
| Physical coverage and live response | Map each gesture and its adverse neighbour to the actual qualified route, including focused returns, sheet, contact, shape change, moving eye and reversals. Separate a live picture from a settled field. | Adopt, expose, extend narrowly, substitute or block. Keep H1–7 residuals against [paired controls](../rendering.md#paired-controls-in-motion). |
| Diff and retention | Locate full terms, signed replacements, correspondence, common footprint cost and uncertainty. Identify the unit retained across the screen edit, the fresh comparison and its final consumer. | Select the least costly passing A/B ownership and attribution path. State which comparisons and claims survive. Missing required evidence stays blocking for launch. |
| Timing, restoration and capacity | Trace a burst, Undo hit, eviction, loss and first edit after entry. Price competing reads, component extraction, device headroom and publication. | Pin budgets for input, useful, stable, settled, comparison, opening, release and peaks against [in-use requirements](../qualification.md#in-use) and stricter gates on the 16 GB M2, WebGPU, 1280 × 720. Keep H8 scale separate. |
| Ambition and delivery | Price coupled air, dynamic water, cloth, free walking and prepared arrival against the same visit. Inspect visitor isolation, source licence, map redistribution and accessible alternatives. | Select the launch configuration, residual costs, explicit refusals and safe words. Reserve H9 and T4. No engine comparison or “only computes what changed” by inference. |

Update [House execution](../execution.md), [adoption](../adoption.md), affected returns and this table in the same pass. For each gap give the owning domain, smallest room case, pass or stop criterion, House consumer and obligation left. If only a playable room could answer, assign that check to its first authorized use with a decision rule and a limit fixed **before** judging it. No estimate becomes qualification. Delete redundant proposals. Return one bounded owner decision on acceptance, scope and authorization. Later M0 results update transfer credit and affected evidence only. House starts after launch or explicit closure unless the owner separately authorizes overlap.

## Done

The owner can consider launch only when the selected [scope](#scope) passes together.

- **Place and visit.** Owner accepts the room [artistically](../art-direction.md#artistic-qualification) without marks at opening, a miss, a reverse view and after free manipulation. An uncoached visitor finds the first move, predicts where light went, reaches all seven invitations by the selected means, distinguishes light from work, reverses a mistake and reproduces a shared challenge. Check keyboard, touch, reduced motion, narrow crop and the unsupported path.
- **Evidence.** Pass the optical controls, offscreen and intermediate edit, equal-luminance and intensity controls, matched area and fresh agreement at the spot, spill and protected marks. Camera and exposure leave the diff unchanged. A → B → A returns within the predeclared band. Reject deliberately stale light, missing or doubled focus, swapped side and false reuse. Reconcile receipt to trace, including the expensive case.
- **Resilience.** Meet the reconciled budgets in the actual visitor build. Check cold start, rapid reversal, cancelled comparison, eviction, allocation refusal, reset during settle and device recovery. No stale install, leaked read, endless wait or unlabelled downgrade. A slow required case remains a failure even with its receipt hidden.
- **Public record.** Check the one link, recording, repeatable source trail, credits, licence and asset permissions, evidence and invitation against the same release. Resolve every transfer with a link. Owner authorization to publish is separate. If a required case fails, hold launch or explicitly close M0. House keeps every outstanding proof.
