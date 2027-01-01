# G4 CP09B: a base that is committed to before its fine plan

**Status: contracts and machinery, tested. Nothing here is active in production.** The frozen
implementation is `ca6aa8252`, on the comparator `4aeddc5c2`. Activation is CP09C, after an
independent statistical review.

## What may be staged

| Population | In stages | Why |
| --- | --- | --- |
| Photon roots | Yes, in whole turns of 4,096 in each of 8 replicates | A turn holds each aim as often as its share says, so appended turns leave the balance denominators as they are |
| Reflected light, CPU route | Yes: a quarter, then the rest of the same stream | Given the lit points of a batch its samples are independent, so a prefix has the same mean |
| Direct light | No, whole in the base | One stratified design over its count. A quarter of it covers other strata than a design of a quarter |
| Cells of the reverse integral | No, whole in the base | They are integrated and not sampled |
| Reflected light kept on the GPU | No (`gather-planes-single-visit`) | The planes hold one visit, already scaled and summed |
| Light with collected directions | No (`gather-collector-scale`) | What the collector is given is already scaled |

After the extension the light is that of the single ask: counts are equal, and values agree within
the tolerance that the tests state (the two parts are added in another order). The single ask that
production makes is bit for bit what it was at `4aeddc5c2` at scales 1 and 2, and for the first light.
That comparison ran against temporary copies of the old modules, which are not kept.

**Little is gained by it.** Direct light cannot be staged and takes most of the gathering: 64–67 s
against 15–20 s on Gallery, 114–133 s against 27–32 s on Hall, summed over helpers.

## What a base commits to

[`ws6-plan-commitment.ts`](../../../../apps/editor/src/lib/render/g4/ws6-plan-commitment.ts) stays the
one authority. `commitWs6Base` needs the first look and not the fine plan. It names the census,
replicates, roots, aims, turn, stream, caps, partition, support, gather populations and their owners.
`extendWs6Base` admits only whole turns that go on from it, and `ws6BaseDebts` says what is still to
be done before a base may be shown. Anything else keeps the sealed route.

What a design was chosen from is **declared** by the caller and checked against the base: pilots,
budgets and design data by name, never the production stream. The check catches an input that is
declared. It cannot see one that the caller read and did not name.

Two numerical controls show why. An estimate balanced by other shares than those launched is off by
more than 10 standard errors. One whose base decides if more is traced is off by more than 20. The
correct ones stay under 4.

## Deferred scoring

[`ws6-deferred-scoring.ts`](../../../../apps/editor/src/lib/render/g4/ws6-deferred-scoring.ts) keeps the
records of every root until the goals have names. One missing, unnamed or refused record makes its
source uncountable, for good. Hall with the base first gave the **same terminal evidence** as the
production order, for all 275,421 objectives (`hall-control-frozen` and
`hall-separated-room128-frozen`). That run counted with the experiment's own store of GPU records. The
module is compared with the CPU's immediate count in tests and has not run mounted.

## Hall

All times in seconds after the change, first light / final light.

| Run | Light | Result |
| --- | --- | --- |
| Production order, 3 runs | 37.5–37.6 / 43.0–43.7 | `limited`, `field-noise-missed` |
| Base first, 3 runs | 42.1–44.4 / 57.0–59.2 | Extension fails. A base-only plan is published as final |
| and blocks opened for the extension | 41.9 / 77.8 | Completes, on the CPU |
| and 16 MiB more GPU room | 42.1 / 57.1 | Still refused room, fails the same way |
| and 128 MiB more GPU room, 2 runs | 35.3–35.5 / 43.4–44.5 | Completes, stays on the GPU |

Two faults, both verified by removing them:

1. **Room.** The base asked for 1,083 MB under a limit of 1,074 MB, and its light left the GPU
   (`light-budget`). With room its peak was 1,109 MB. The fine plan still held 15.4 MB of pilot sums, which the
   production order has given back by then. That is not all of it, as 16 MiB more did not suffice. What
   else differs is **not** attributed.
2. **Blocks.** On the CPU the roots come from a queue that was opened with the ranges of the base alone.
   The extension asked it for ranges that were never opened (`Cannot destructure property 'sourceId' of
   'range'`). Gallery never gets there, because its base stays on the GPU.

**The experiment hides limits.** Its page driver sets `lastReason = null` and goes around the
publication transaction. So its completed runs report no limit where the production order reports
`field-noise-missed` on Hall and `missing-sampled-strata` on Gallery. The evidence and the five linear
probes are the same at the base and at the end. This holds for the Gallery runs of CP09A too: none of
them shows that a separated result settles.

128 MiB is a probe of cause and no proposal. One to three runs an arm support no claim of speed.

## Records

`cp09a-runs.json` holds the 11 records of CP09A as they were, failures included, and
`cp09b-hall-runs.json` the 10 Hall runs above, each with the SHA-256 of its file. The `room` and
`reason` runs were made on the working tree before the freeze.

```bash
npx --prefix apps/editor vitest run --root apps/editor --config vitest.fast.config.ts tests/lib/render/g4/gather-stages.test.ts tests/lib/render/g4/base-commitment.test.ts tests/lib/render/g4/cp3-scored-support.test.ts
```

```bash
WORLD=hall ARM=separated ROOM_MIB=128 TAG=hall OUT_DIR=/tmp/g4 node tools/qualification/coord.mjs run --class=gpu-timing --owner=review --label=separated -- node broad-research/constructive-optics/g4-transport-experiments/live-timeline/separated-base.mjs
```
