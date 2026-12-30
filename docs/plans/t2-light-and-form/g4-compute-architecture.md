# G4 compute architecture: WS9 and WS10

**Current continuation.** Use the [G4 synthesis](./g4-synthesis.md) for work after WS9–10 and the remaining qualification obligations. The delivery checkpoints below record the earlier programme.

Approved by the owner on 2026-12-24. Read this to continue the work or to hand it over. It holds what was
decided, on what evidence, what remains, and when each part is done. Scope between workstreams and the order of
delivery are in the [Stage 6b brief](./g4-stage-6b.md#63-ws9-and-ws10-before-ws7); how each result was
measured is in the [research log](../../../broad-research/constructive-optics/g4-transport-experiments/RESEARCH-LOG.md).

## The rule

**Keep valuable results, regenerate paths, and let measured hardware decide how much is kept.**

Light batches repeat: the same scene and request draw the same numbers. A stored result and a computed one
are therefore the same thing, and storing changes speed only.

One path program has three kinds of starting point:

| Starts at | Gives | Depends on | Where it runs |
| --- | --- | --- | --- |
| Pixels | The view | Camera and all light | GPU since WS8, CPU as fallback |
| Surface patches | Caustic bounces between surfaces | First arrivals, scene | GPU since WS8, CPU as fallback |
| Light sources and receiving cells | First arrivals, for each source | That source, geometry, materials | CPU; **WS9** |

D1 keeps the ordinary diffuse solve with its stored rays. It is not replaced.

## Decisions that bind both slices

1. **Areas organize computation and nothing else.** They are derived from the scene, never authored or saved,
   and independent of Rooms. Light crosses them freely, and a bounce solve spans the World. Visible
   areas go first.
2. **Paths are budgeted for each source and glass object**, with fixed counts. A new pane in a distant room
   then leaves the paths that never meet it as they were. With `n0` general paths of density `p` and
   `n_b` aimed at object `b` with density `g_b`, each path weighs `1 / (n0·p + Σ n_b·g_b)`, which is unbiased.
3. **Cell size belongs to an area**, not to the World.
4. **The two-level ray tree stays on the GPU**, and work is kept local to an area.
5. **The store of solved light for each source stays**, but can be evicted. CPU workers stay for geometry, D1 and
   checks in the background.
6. **Quality levels are qualified, not machines.** All levels share one physics; each has its own cell
   size, sample count and evidence.
7. **I1 schedules and I2 governs memory.** No second scheduler, cache or evidence mechanism.
8. **Sums that must not depend on order are whole numbers.** Range and the rounding of each deposit need
   bounds before they are used.
9. **The M2 with 16 GB is the floor, not the ceiling.** It starts from 1 GiB CPU, 256 MiB GPU and 1.25 GiB
   together. These are where budgets begin, not hard limits (owner, 2026-12-25): with measured headroom any machine,
   the M2 included, may use more where that buys speed, and gives it back under pressure. No fixed ceiling follows from
   the 1 GB aim. Advertised buffer limits are no evidence of headroom.
   Machines that report 8 GB or more grow from there to twice the most that was ever asked for, and halve when memory or
   frames suffer (`optics/app-capacity.ts`). Other machines keep these numbers.
10. **The CPU path is the reference and the fallback** until WS7 has passed.

## Evidence behind them

Base M2, 16 GB. An area is a space the size of the gallery. Large Worlds were copies of it, so views through
many different rooms are not covered.

| Measured | Result | Consequence |
| --- | --- | --- |
| Rays per second, one flat tree, 1 → 256 areas | 25 → 4–7 million | Decision 4 |
| The same with one tree for each area, work kept local | about 30 million at every size | Decisions 1, 4 |
| The same, scattered over 256 areas | 9.6 million | Decision 1 |
| Light paths changed by moving an object 0.5 m | median 2 %, at most 6 % | Repair (WS10) |
| Batches of 256 paths touched by that move | 44 % as grouped now, 9 % grouped by place | Group paths by place |
| Share of ray queries in photon tracing time on the CPU | about 10 % | Move whole paths, not only rays |
| View on the GPU at 16 areas against 1 | 1.17–1.4 times the cost | Areas hold for the view |
| Patch solve, GPU against one CPU thread | 142 ms against 3,368 | The closure needs no helpers |
| GPU sky solve | 0.17 s, error under 1e-6 | WS9 atmosphere |
| Gallery cells against the limit that coarsens the World | 62,300 of 65,536 | Decision 3 |

The Grand Hall, two floors with an open stair, is the second World measured: 84–86 s cold and 13.6 s for a lamp. It
broke four assumptions that the gallery had hidden ([log, section 30](../../../broad-research/constructive-optics/g4-transport-experiments/RESEARCH-LOG.md)).
New paths are therefore tested on both.

Projected, not measured: 0.5–1.2 s of world light for an area on the M2; 3–4 areas at full detail in 256 MiB,
about 100 in 4 GiB; time saved for each MiB kept is 43–101 ms for path notes, 6–13 for the light of each source,
4–9 for D1's rays, about 3 for a full ray network.

## What WS8 leaves to build on

All in `apps/editor/src/lib/render/`:

| Part | Where |
| --- | --- |
| Scene, materials, lights, cells and patches packed for the GPU | `gpu-view/*-pack.ts` |
| Ray tree, scattering, spectrum, random numbers | `gpu-view/wgsl/{intersect,scatter,spectrum,random}.ts` |
| Short submissions that adapt to the machine; results read in turns | `gpu-view/batches.ts` |
| Paths that start on patches | `gpu-view/patch-paths.ts`, `gpu-view/wgsl/patches.ts` |
| Residency, loss of the device, hand-over to the CPU | `gpu-view/tile-gpu.ts`, `transport/host.ts` |
| CPU references | `g4/caustic-producer.ts`, `g4/receiver-gather.ts`, `g4/caustic-closure.ts`, `transport/path.ts` |
| Relightable light for each source | `g4/relightable-store.ts` |
| GPU against CPU on one frozen World, with the CPU's side kept | `tests/e2e/g4-stage-6b/gpu-parity/` |

Two rules proved themselves: the GPU draws the same random numbers as the CPU, so errors show path by
path; and it gives back whatever it cannot settle, so a hard case costs time and not correctness.

**A solve shared by several pictures adds the same error to all of them.** Compare solves over repeats, and
pictures on one solution; the parity test does both.

The view on the GPU does not yet take coverage, fog, weather, profiled lights, layered materials, receiver
events, dispersive replay or provisional light. Those views run on the CPU.

## WS9 · atmosphere and world illumination on the GPU

| Checkpoint | Done when |
| --- | --- |
| A1 · Tables by recipe: ship the default, cache others by content ([built](../../qa/g4-stage-6b/ws9-evidence.md#a--sky-tables)) | An hour or gain edit solves no table; a changed recipe never reads an old one |
| A2 · New recipes solved on the GPU ([built](../../qa/g4-stage-6b/ws9-evidence.md#a--sky-tables)) | Within 1e-6 of the CPU solver, or within a bound derived for its use |
| B1 · Areas and cell size for each area, still on the CPU ([built, off](../../qa/g4-stage-6b/ws9-evidence.md#b1--areas)) | One area gives the present result; flux and light across area borders are conserved; no World is coarsened as a whole |
| B2 · Path budgets for each source and glass object ([built, off](../../qa/g4-stage-6b/ws9-evidence.md#b2--path-budgets)) | Unbiased against the present estimator; adding a distant pane changes no path that misses it |
| C1 · First arrivals on the GPU ([built, off](../../qa/g4-stage-6b/ws9-evidence.md#c1--light-paths-on-the-gpu)) | Same draws, same paths but for a stated share; conservation within 1e-5; what is unsupported goes to the CPU |
| C2 · Gathering ([on](../../qa/g4-stage-6b/ws9-evidence.md#c2--gathering-and-pilots-on-the-gpu)), reconstruction and the hand-off to D1 | Same field as the CPU within the accepted peak, width and flux limits |
| **C3 · Switched on** | Affected witnesses pass; cold, lamp, sky and hour in open, connected and multilevel Worlds; worker steps and frames within §5.3; memory within the floor |

**JavaScript memory is a target of WS9, not a limit.** The pages and workers that a browser puts in one process
share about 4 GB for JavaScript objects, on every machine. The optical budget does not count this space. One cold
solve on the CPU reserves 2.2–2.6 GB of it, mostly garbage; two at once reached 4.07 GB and Chrome ended the page.
WS8 therefore solves one World in full at a time for the whole site (`optics/site-locks.ts`), which peaked at 3.1 GB with
two views open.

- **Aim (owner, 2026-12-24):** about 1 GB reserved for a cold solve of one gallery. It measures efficiency. No gate
  fails and no work is refused because of it, and a larger World, higher quality or a faster solve may use more.
- **What must hold** is that no page runs out. Report the peak at C1, C2 and C3, for the gallery and the Hall.
- **How:** whole paths and gathering on the GPU first; about 37 % of the longer-lived garbage came from tracing
  photons. Then typed arrays for what stays on the CPU: they lie outside this space and suit the GPU too.
- **The turn is a stopgap.** A second view waits for its refined light, and a hidden tab can hold up the visible one.
  Revisit it once the peak leaves room for two solves.
- **Rust, compiled to WebAssembly,** is tried on one hot function if the peak stays far above the aim after C3, or if the
  CPU's speed becomes the limit where there is no usable GPU. Pauses for garbage took only 2–4 % of a worker's time,
  so memory is the reason to try it, and speed has to be measured. It is a new toolchain: the owner decides on adoption.

C1 already writes the path note that WS10 needs. Defining it later would open the kernels again.

## WS10 · repair, retention and elastic use of hardware

| Checkpoint | Done when |
| --- | --- |
| D1 · Path notes, 8 bytes for each path: where it went ([on](../../qa/g4-stage-6b/ws9-evidence.md#d1-and-d2--path-notes-and-exact-repair)) | Conservative. A path may be named without need, but never missed: also through formerly empty space, on changed trajectories and under changed sampling |
| D2 · Repair: trace named paths anew and keep the blocks of the rest ([on](../../qa/g4-stage-6b/ws9-evidence.md#d1-and-d2--path-notes-and-exact-repair)) | Bit-identical to a fresh solve of the edited World with the same aims. Any change of aims is itself a dependency |
| D3 · Sky light split at the horizon ([on](../../qa/g4-stage-6b/ws9-evidence.md#d3--sky-split-at-the-horizon)) | A gain edit of the sky scales its half and equals a fresh solve |
| D4 · Repair switched on ([on; the cost still grows with the World](../../qa/g4-stage-6b/ws9-evidence.md#large-worlds)) | Object, lamp, sky, material and undo journeys; cost of an object edit about the same at 1, 4 and 16 areas |
| D5 · Aim and status by contribution ([gathered light counts; peaks miss](../../qa/g4-stage-6b/ws9-evidence.md#d5--what-a-light-misses)) | `missing-sampled-strata` tells a caster that is out of sight from one that was missed; peaks that matter on screen meet their goals |
| E1 · Retention by the time a result saves for its bytes ([on](../../qa/g4-stage-6b/ws9-evidence.md#e1-and-e2--retention-and-budgets)) | Evicting anything changes time and never light |
| E2 · Budgets from measured headroom ([memory grows; helpers and cells do not](../../qa/g4-stage-6b/ws9-evidence.md#e1-and-e2--retention-and-budgets)) | Frames and cancellation hold while budgets grow; a busy or hot machine gives them back. Batches, helpers, retention and cells grow with them: room that nothing uses gains nothing ([log, section 40](../../../broad-research/constructive-optics/g4-transport-experiments/RESEARCH-LOG.md)) |
| **E3 · Quality levels** ([measured on the M2 only](../../qa/g4-stage-6b/ws9-evidence.md#e3--quality-levels)) | Evidence for each level; one stronger machine has run the higher ones |

**Exact sums do not prove the invalidation right.** D1 and D2 need adversarial cases: an object moved into empty
space where paths passed, a pane that starts to shadow another, an index of refraction that turns paths, a lamp
edit that changes where paths aim, and undo.

## Rejected, and what would reopen it

| Rejected | Why | Reopen when |
| --- | --- | --- |
| Moving only ray queries to the GPU | At most 1.1 times faster for photons | – |
| A stored network of all rays | 94 MiB for an area, saves the least for each byte | Tracing dominates again |
| A second ray tree | The present one holds at every size when work is local | Local work cannot be kept |
| Recomputing everything on each edit | 50–120 s projected at 100 areas | – |
| Live weights in the aim lists | Did not pay | New evidence |
| Streaming Worlds, several GPUs, a separate high-end renderer | Outside the scope | Owner |

A solved gallery compresses to 11–14 MB, 4–5 MB with coarser cells, and a page has drawn from such a file without
solving anything ([log, section 32](../../../broad-research/constructive-optics/g4-transport-experiments/RESEARCH-LOG.md)). Keep solved light free of camera,
editor and device state, so that prepared delivery to visitors stays open. It is not part of WS9 or WS10.

To be tried when its trigger appears: compressed results (I2 evicts often), an old solution as the start for a sky
or hour edit (after C3), fast exchange between facing walls (large regular rooms).

## Known risks

- The final bounce solve spans the World. Its cost at many areas has not been measured.
- Sky and hour edits reach every area with a window. Distant ones finish in the background.
- No stronger GPU has been measured.
- The GPU view was expected to bring a cold start to about 65 s. It stayed at 72–76, so the targets for WS9 are
  goals and not forecasts to rely on.
- CPU and GPU round differently. The view differs in far fewer than 0.1 % of paths; the same has to be shown for paths
  from light sources, whose errors stay in the World.
