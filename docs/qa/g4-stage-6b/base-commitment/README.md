# G4 CP09B: a base that is committed to before its fine plan

**Status: contracts and machinery, tested. Nothing here is active in production.** The frozen
implementation is `e281cbb67`, on the comparator `4aeddc5c2`. It is `ca6aa8252` with the corrections of the
closure review. Activation is CP09C, after an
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

Everything that says how many roots a source has must say the same: the ranges and totals of each
milestone, the target of a replicate, the target and cap of the plan, and what was traced. Before the
closure review a plan could change all of them together while the target of a replicate stayed, and
passed. Base, commitment, fine plan and extension are now each held to the exact ranges.

What a design was chosen from is **declared** by the caller and checked against the base: pilots,
budgets and design data by name, never the production stream. The check catches an input that is
declared. It cannot see one that the caller read and did not name.

Two numerical controls show why. An estimate balanced by other shares than those launched is off by
more than 10 standard errors. One whose base decides if more is traced is off by more than 20. The
correct ones stay under 4.

## Deferred scoring

[`ws6-deferred-scoring.ts`](../../../../apps/editor/src/lib/render/g4/ws6-deferred-scoring.ts) keeps the
records of every root until the goals have names. One missing, unnamed or refused record makes its
source uncountable, for good.

Each record names its source, its replicates and its range. A root that lit nothing is written as such,
so "traced and dark" differs from "never recorded". The GPU's notes do the same for every root that it
was asked for, and roots that one note cannot name are checked by place and not by number. Tests refuse
records that are missing, doubled, of another source or range, cut short or reordered, also where the
totals still agree. Populations that are dark throughout are accepted.

On real GPU traces all 22 lights that `gpu-photons` compares in four Worlds are accepted, and the count
made later equals the immediate one in every goal and replicate. Hall with the base first gave the **same terminal evidence** as the
production order, for all 275,421 objectives (`hall-control-frozen` and
`hall-separated-room128-frozen`). That run counted with the experiment's own store of GPU records. The
module itself has not run in a mounted solve.

## Hall

Seconds after the change. An installation is when the page takes a generation over. A draw is when the
page is first **seen** to have drawn it, by polling. These are four different events, and an earlier
version of this table gave the two installations as "first light / final light".

| Run | First installation | First traced draw | Final installation | Final-light draw | Settled draw | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Production order, 3 runs | 37.5–37.6 | 40.0–40.2 | 43.0–43.7 | 44.7–45.3 | 48.2–48.8 | `limited`, `field-noise-missed` |
| Production order, closure run | 37.5 | 40.2 | 43.8 | 45.5 | 48.9 | the same |
| Base first, 3 runs | 42.1–44.4 | 44.1–46.4 | 57.0–59.2 | 58.8–61.0 | never | Extension fails. A base-only plan is published as final |
| Base first, closure run | 41.9 | 44.1 | 58.0 | 59.8 | never | the same |
| and blocks opened for the extension | 41.9 | 43.9 | 77.8 | 79.6 | 83.1 | Completes, on the CPU |
| and 16 MiB more GPU room | 42.1 | 44.1 | 57.1 | 58.8 | never | Still refused room, fails the same way |
| and 128 MiB more GPU room, 2 runs | 35.3–35.5 | 37.1–37.4 | 43.4–44.5 | 45.0–46.2 | 48.5–49.7 | Completes, stays on the GPU |

With room, the first traced draw came 2.6–3.1 s earlier than in the production order. The final-light
and settled draws did not.

Two faults, both verified by removing them:

1. **Room.** The base asked for 1,083 MB under a limit of 1,074 MB, and its light left the GPU
   (`light-budget`). With room its peak was 1,109 MB. The fine plan still held 15.4 MB of pilot sums, which the
   production order has given back by then. That is not all of it, as 16 MiB more did not suffice. What
   else differs is **not** attributed.

   **The corrected shared charge explains none of it.** That charge holds CPU bytes alone (`gpu: 0`). A
   probe with the amounts of Hall gives the same GPU deficit whether the views of a pool share one
   identity or not. The closure run at native capacity was refused by the same domain (`gpu`) and owner:

   | | Before the fix | After |
   | --- | --- | --- |
   | `gpu-resident-light`, short of room by | 9,453,740 B | 9,453,580 B |
   | GPU held, limit 1,073,741,824 | 1,072,615,092 B | 1,072,614,932 B |
   | CPU held, limit 4,294,967,296 | 395,211,679 B | 395,212,123 B |

   The 160 bytes are `gpu-display-rays`, which varies by more between earlier runs. All other GPU owners
   are equal. GPU and CPU together were 1,468 MB, far from the joint limit of 4,295 MB.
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
`cp09b-hall-runs.json` the 12 Hall runs above, each with the SHA-256 of its file. The `room` and
`reason` runs were made on the working tree before the first freeze, and the two `closure` runs at
`e281cbb67`. A first closure control was overwritten by the separated run, which had the same file name,
so that control was run again.

## What Hall still owes

- Say which GPU allocation makes the base-first peak larger than that of the production order, beyond the
  pilot sums, and make it fit under the native limit.
- Open the CPU's blocks for the ranges of an extension, or refuse the extension before it begins.
- Publish no base-only plan as final after an extension has failed.

```bash
npx --prefix apps/editor vitest run --root apps/editor --config vitest.fast.config.ts tests/lib/render/g4/gather-stages.test.ts tests/lib/render/g4/base-commitment.test.ts tests/lib/render/g4/cp3-scored-support.test.ts
```

```bash
WORLD=hall ARM=separated ROOM_MIB=128 TAG=hall OUT_DIR=/tmp/g4 node tools/qualification/coord.mjs run --class=gpu-timing --owner=review --label=separated -- node broad-research/constructive-optics/g4-transport-experiments/live-timeline/separated-base.mjs
```
