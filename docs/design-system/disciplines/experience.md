# Experience · editorial and cinematic work

Experience is a sustained editorial environment over the same project, not World with an obligate creation dock. Framing, sequencing, timing and visitor composition need their own working area. The earlier Conservatory and interaction-sheet studies are donors: their old shell, colour coding and specimen data are not the new visual authority.

## Actual semantic distinctions

The [Experience contract](../../reference/experience.md#authored-model) and [Camera contract](../../reference/camera.md) are the source of meaning:

- A **View** is Camera-owned framing and projection, not an Experience-owned camera copy.
- A **Presentation** is reusable ordered Views with optional subject and text; its first View is Default.
- A **Guide** is a linear order of **Stops**. A Stop is one occurrence visiting a Presentation with its own entry View, stay, invitation and outgoing Cut or Travel. Repeated visits do not duplicate the Presentation or Camera geometry.
- Travel resolves through a real Camera connection; Experience never invents a second path evaluator. A Cut is not drawn as a moving route. Preview and visitor execution share evaluation, but have separate session state.

The current contract is linear. Broader branching, Gates, narration and interactions beyond documented capabilities are open work; do not imply a planned visual affordance means they are implemented.

## Useful design discoveries

1. **Sequence and duration belong together.** The earlier study paired identifiable Stop cards with a time-scaled overview and transition connectors. A creator can read the overall Guide while working on one occurrence. Reuse the idea of a clear selected interval, overview and visible transitions, not the prior instrument's exact layout or gold state.
2. **Framing and sequencing answer different questions.** Camera tells where and how to look; Experience tells when and why. A route line in the Stage is a spatial representation of a real connection; the sequence is editorial order. Do not conflate their geometry or draw Guide order as Camera topology.
3. **Selection does not have to move the camera.** An explicit Look through, Follow or Fit is legible and reversible. Exit should restore a valid prior authoring context rather than silently overwrite a View. Show a deliberate distinction between a draft framing and an accepted View.
4. **A Stop visits rather than owns.** Label the Presentation being visited and expose the entry View, hold and outgoing transition in that occurrence. Make the distinction between a Presentation's Default View and a Stop's explicit entry clear. Older experiments used a Stop-local shot list; that is not the current source model and must not be passed off as shipped.
5. **Keep context useful at scale.** Use thumbnails and names to distinguish Views; provide a navigable overview for long sequences and quiet unrelated Stage marks. Search and disclosure can help, but should not create an invented grouping taxonomy or hide the only way to reorder.
6. **Preview is visitor-oriented.** Playback, scrubbing and a spatial route reading should agree with the one Camera time map. Reduced motion reaches the same destination and order. Visitor-accessible DOM navigation, keyboard equivalence and focus are core requirements, not later decoration.

## T3 handoff · framing and behavior without a second camera

Blender's [Camera View](https://docs.blender.org/manual/en/latest/editors/3dview/navigate/camera_view.html) distinguishes looking through a camera from the explicit **Lock Camera to View** mode that makes navigation change that camera. Carry the distinction into Experience: ordinary orbit, align, frame, perspective/orthographic viewing and recovery remain navigational; editing an authored View is an explicit, visibly scoped action with accept/cancel and a route back. An aligned orthographic view is not automatically a persisted View, an architectural Plan or a new Presentation.

Spline's [states](https://docs.spline.design/interaction-states-events-and-actions/concepts/how-state-based-animation-works) can be inspected independently of the [events and actions](https://docs.spline.design/interaction-states-events-and-actions/concepts/events-interactivity) that trigger transitions. This separation is useful design pressure for T3 when studying future visitor interaction: make subject, condition, action, timing and preview legible before exposing complex logic. It does **not** establish a Biskiq object-state or event system. T3 owns the meaning of future visitor interactions and richer sequencing; it should connect any accepted behavior to the existing Experience and Camera authorities rather than imply that a Guide Stop is an event, that a View owns a Stop, or that a second path evaluator exists.

The research prototype was a simulation with its own historic state model; any retained scenario is evidence for composition, not a replacement for [Experience's actual authored model](../../reference/experience.md).
