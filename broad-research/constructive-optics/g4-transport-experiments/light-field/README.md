# Brief A · Answer: a light field that survives edits

**Question 1: yes.** Repaired light can equal fresh light bit for bit, cells and errors included, and one changed path changes nothing outside its own 1 m page.
**Question 2: yes for the light, not quite for its error.** The pilots can go without any bias. The error estimate is then no longer exactly
valid, but the true variance is at most twice what is told on average, for any distribution.
**The 5–8 s are not shown.** Without pilots and smoothing, by the log's figures, some 15 to 16 s of a move remain. Test first what they are ([how it fails](#how-this-most-likely-fails)).

| Measured | Result |
| --- | --- |
| Repaired against fresh, 20 sequences of 20 edits with undo | 0 of 400 differ |
| Squared error at equal work, synthetic, against today: smooth / caustic / rare paths | 0.17 / 0.49 / 0.07 |
| Squared error on the engine's own gallery paths, against today, five sources | 5 to 40 times lower |
| 95 % intervals of chosen cells, 240 seeds: smooth / caustic / rare paths | 94.2 / 94.0 / 84.6 % |
| Gallery, share of 1 m pages, counted for each source that lights them, that a 0.5 m move touches: benches and plinth / glass orb | 3–6 % / **35 %** |

Most of the gain in error comes from one change: **let cells merge up to 1 m**. In most of the light, today's 12.5 cm are finer than its paths can support.

## The scheme

1. **Kept:** a table from the name of a path to what it left behind. A path depends on its name and the scene, on nothing else.
2. **Sums:** each weight is rounded to a fixed quantum, up or down by the path's own random number, so that the mean stays right. Sums are 64-bit integers, for each replicate and block.
3. **Blocks:** a page is 1 m (level 0). 12.5 cm is level 3, 3.9 mm level 8.
4. **Split rule,** from sums inside the page only. A block has area A, its children a_j. One path adds m on average to the block and m_j to a child, with variances s² and s_j². n paths choose,
   and N make the final light:

   ```text
   V_n  = [ Σ s_j²/a_j − s²/A ] / n                  noise that splitting adds with n paths
   C    = Σ m_j²/a_j − m²/A − V_n                     structure that not splitting loses, without bias
   gain = C − sqrt( 2 Σ (s_j²/(n·a_j))² ) − V_N        less one standard error of C, less the final noise
   ```

   A block may split if its paths count for at least four equal ones, `(Σw)²/Σw² ≥ 4`. From the leaves up, it splits if its gain plus the positive values of its children is above 0.
5. **Swapped halves:** replicates 0–3 are read through the cells that 4–7 chose, and the other way round. The light is the mean of both.
6. **After an edit:** trace the paths whose notes meet a changed box, subtract the old, add the new, and solve the pages whose sums changed. For an undo, put the old paths back.

`C` has the same mean as today's product of two halves, but uses all pairs of paths instead of those across the halves. One heavy path alone gives C ≈ 0, so it cannot justify a split.
**Add what one path leaves in a block before you square it.** Glass that splits colours leaves about 3 deposits for each path. Squared one by one they look like
structure: my first version made that mistake, and the error of the east lamp was 0.85 instead of 0.25.

## 1. Refinement without history

**Repaired equals fresh.** Suppose the table is that of a fresh solve before an edit. The edit replaces every path that differs, provided that a path whose note misses
all changed boxes stays the same. So the table is again the fresh one. Integers modulo 2^64 form a group in which order does not matter, so `sum − old + new` is the
fresh sum. Cells, light and errors are functions of the deposits in one page. ∎ The engine already tests the condition on notes (log, section 44).

**Reach.** A deposit lies in 9 nested blocks, all in one page. Nothing passes to the next page.

**If you want neighbours to differ by one level at most,** take the *least* such refinement. Each rule has the form "if this block is split, that one is too". Sets
that obey such rules stay so when united, so the least refinement is the union of what each split demands: it is unique and has no order. A block of size h forces
blocks of 2h, 4h, … beside it, which add up to less than one base cell. Measured: one base cell in 400 random Worlds.

**What must stay out of the rule,** because it lets a local change reach the whole World or lets history in:

| Input to the rule | Effect | Instead |
| --- | --- | --- |
| One price per cell when the limit of 131,072 cells binds | A plate that goes changes the cells of 2.7 pages it never touched (0.0 without a limit) | A limit for each page |
| Paths per source chosen from pilots | One new count changes all weights of a source | Counts from the scene alone, in powers of two, where doubling appends paths |
| Pilots that go on, depending on what they saw | Which paths exist depends on the light | A fixed number |
| Sums kept in 32-bit floats | 1 % of the sums differ after 20 edits, and 3.8 dark cells a World keep some light | Integers |
| A kept plan | Twice the squared error once a lens is uncovered (2.08) | Choose from the current sums |

A lamp that dims changes no path. Its strength stays outside the integers, so it costs nothing.

## 2. One set of paths for choosing and estimating

Let S be 1 if a block splits, and ε the error of the contrast between a child and its block.

**Same paths: biased, and the bias is bounded.** The bias is E[Sε] = Cov(S, ε) ≤ sd(S)·sd(ε) ≤ **½ standard deviation**. This holds for every distribution, every rule and every number of
replicates, so also for 8. With normal errors the worst is φ(0) = 0.40. Over all levels the bounds add up to about one standard deviation of the finest contrast, since each level up halves it.
The light of a whole page is never biased. Measured: 0.38 in the worst block, 0.12 over smooth light and the caustic, and there a true variance 1.4 to 1.9 times the told one. **Rejected.**

**Swapped halves: no bias, for 4 + 4 replicates and not only in the limit.** The cells for half A depend on half B alone, so E[S_B·ε_A] = E[S_B]·E[ε_A] = 0. Measured: 0.000 in smooth
light and the caustic. For rare paths 0.05, no more than with separate pilots (0.06), which have no bias either: 240 seeds do not average such a tail out.

**Their error estimate.** Take the spread of each half about its own mean (6 degrees of freedom, factor 2.447). It has the right mean for each half, but misses that the halves are tied
through each other's cells:

```text
true variance = told + ½ Cov(e_A, e_B),   Cov(e_A, e_B) = tr(K²),   K_ij = E[ε_i S_j]
|Cov(e_A, e_B)| ≤ Var(e_A) = Var(e_B) = 2·told,    so    true ≤ 2·told        (told: its mean)
```

- Told error × 1.41 is therefore always enough on average. A heavy tail is another matter (question 3).
- For one contrast with normal errors, split above a threshold t, the ratio is 1 + φ(t)²/(1 − Φ(t)), at worst 1.40. Measured with the rule above, at the worst brightness: 1.32 at 100 paths for each child, 1.38 at 3.
  Over whole fields it was 1.00 to 1.04.
- **I do not think that it can be made exact.** K needs several independent halves, and there are two. For cross-validation, which is built alike, it is proven that
  [no estimate of the variance is unbiased for all distributions](https://jmlr.org/papers/v5/grandvalet04a.html). I have not proven it for this case.

**Separate pilots: the only one of these with exactly valid errors in chosen cells.** They can be repaired like any path: another stream of random numbers, the same table, the same proof. They cost
accuracy, since they never enter the light. Keep them if you need errors without the factor 1.41.

| Which paths choose | Bias | Told error | Squared error in the caustic, against today |
| --- | --- | --- | ---: |
| Pilots, 1/9 of the work as today | none | exact | 0.86 |
| Pilots, 1/3 | none | exact | 0.62 |
| **Swapped halves** | none | up to 1.41 times too small | **0.49** |
| Each replicate by the other seven | none | 1.10 times too small, at worst 2.8 | 0.47 |
| Same paths | ≤ ½ s.d. in a block | too small, and biased | 0.49 |

**Also rejected, by argument and without a test:**

- *A correction for the selection.* The bias depends on the true contrast, which is unknown exactly where the split is in doubt.
- *Bounds for any stopping time.* They answer when to stop, not which cells to take. To hold for 65,736 regions at once with 8 replicates they need ±16.4 standard errors instead of 2.36.

## 3. Errors for many regions

**Store sums, not variances:** for each block 8 replicate sums, the sum of squares and the largest weight, 76 bytes. Variances of cells do not add, because one path may land in either cell, or in both.

| Region | Light | Standard error |
| --- | --- | --- |
| Any union of blocks | Exact: the same number as from the list | Exact: add the 8 sums, then take the spread |
| Cuts through blocks | Between the sum of the blocks inside and of those touched | At most that of the blocks inside, plus √(Σw²)/N for each block cut |
| Gathered light | As above | Variances add here, since each cell draws its own samples |

**Estimated size:** about 24 bytes for each region, 1.6 MB instead of 98 MB. One channel of the gallery's pyramid down to 12.5 cm needs 16 MB (2,430 lit pages of a source), three channels three times that. Finer blocks are
read from the deposits.

**How far to trust 8 replicates.** Share of 95 % intervals that hold the truth, 400 seeds:

| Region | ±1.96 | ±2.365 | Squares of single paths, ±1.96 |
| --- | ---: | ---: | ---: |
| 1 m, smooth / caustic | 90.7 / 91.1 % | 94.7 / 95.0 % | 95.0 / 95.5 % |
| 12.5 cm, smooth / caustic (22 and 73 paths) | 90.3 / 90.3 % | 94.4 / 94.4 % | 94.0 / 94.2 % |
| 1 m, rare paths | 79.6 % | 84.1 % | 81.4 % |
| 12.5 cm, rare paths | 49.1 % | **51.0 %** | 50.7 % |

- **Use 2.365, not 1.96.** That alone repairs the ordinary cases.
- **No spread can repair the tail.** The danger is the path that did *not* come. If m rare hits are expected, none comes with probability e^(−m), and the told error is then far too small.
- **A path that did come is honest.** One path with a share q of a region's light makes its told relative error at least about q. A goal of 1 % is out of reach while one path carries more.
- **A guarantee needs a largest possible weight,** known before tracing. The [bound of Maurer and Pontil](https://arxiv.org/abs/0907.3740) then adds `7·b·ln(4/δ) / (3(n−1))`. With b = 4 times the
  power of the source and 131,072 paths this is 3.1e-4 of that power. So 1 % can be guaranteed only for regions with more than 3 % of a source's light.

**Reading thousands of checks.** A spread from 8 replicates is itself uncertain by 27 %. If all 65,736 regions had 0.7 times the error they may have, some 3,600 would still be called missed. So use three states:
*surely missed* above 1.418 times the goal, *surely met* below 0.556 times, *open* between.

| True error / goal | Plain test says missed | Surely missed | Surely met | Missed, by single paths |
| ---: | ---: | ---: | ---: | ---: |
| 0.7 | 5.5 % | 0.1 % | 28.7 % | 0.0 % |
| 1.0 | 41.6 % | 5.9 % | 5.5 % | 48.7 % |
| 1.41 | 82.0 % | 40.8 % | 0.8 % | 99.2 % |
| 2.0 | 97.0 % | 82.0 % | 0.1 % | 100.0 % |

**Better: take the error of fixed regions from the squares of single paths,** and call a region open if one path has over 1 % of its light. In smooth light it separates 0.7 from 1.41 almost
without fault. If paths are stratified inside a replicate, it errs on the safe side. Keep the replicates for the halves, and compare the two errors over many regions: replicates that scatter more than their
paths say are not independent.

## 4. Drop the smoothing

| Squared error against today, equal work | Smooth | Caustic | Rare | Cells |
| --- | ---: | ---: | ---: | ---: |
| Today, four implicit steps | 1 | 1 | 1 | 4,394 |
| No smoothing | 1.37 | 0.99 | 1.41 | 4,394 |
| One explicit step, same couplings | 0.97 | 1.01 | 0.95 | 4,394 |
| Shrinkage across levels, swapped | 0.57 | 0.45 | 0.09 | 9,260 |
| **Cells from 1 m, swapped, no smoothing** | **0.17** | **0.49** | **0.07** | 1,769 |
| The same, and one explicit step | 0.26 | 0.45 | 0.06 | 1,769 |

- **If any smoothing stays, take one explicit step:** `x'_a = x_a − Σ_b g_ab (x_a − x_b) / M_a`. It is as good as the four solves and reaches one cell. Each flow leaves one cell and enters another, so energy stays. Values stay
  nonnegative while `Σ_b g_ab ≤ M_a`, which the engine's couplings obey. Flows rounded to integers make it exact and repairable.
- **Merging does far more,** because it adapts to the number of paths. It is a mean over blocks, so it conserves energy, stays nonnegative and never leaves its surface.
- **Shrinkage rejected.** Its shares are noisy where there is little light. It gives five times the cells and three times the error in smooth light.

## 5. 32-bit arithmetic

- **Sums:** two `u32` words. [`atomicAdd` returns the old value](https://www.w3.org/TR/WGSL/), so the carry is known: `carry = old + x < old`. The total does not depend on order, and subtracting is adding the complement.
- **No overflow:** weights are below 2^31 and there are 2^17 paths. Squares are kept without their last 16 bits, which gives at most 2^63.
- **Differences** `8·x_r − Σx` are taken in integers, and only then become floats. All terms added after that are nonnegative, so the bounds hold in any order the compiler picks.

| Largest relative error | Bound | Measured, 40 Worlds |
| --- | ---: | ---: |
| Light | 5e-7 | 1.3e-7 |
| Standard error, from integers | 2e-6 | 2.2e-7 |
| Standard error, from sums of float squares | none | 4.3e-4 |
| One float sum over all paths | depends on order | 1.4e-3 |

The bounds allow 2^-23 for each `+ − ×` and 4.5 units in the last place for the root. **Decide splits in one place,** on the CPU in 64 bits from the exact sums. WGSL lets a compiler reorder and fuse
operations, so two GPUs may disagree on a close call. (32 bits changed no split in 40 Worlds, but that is luck and not a rule.)

## What was tested

**Synthetic World** ([scene.py](scene.py)): 8 × 8 m, smooth light (60 % of the power), a fold caustic (30 %), rare paths with weights up to 64 times their least (10 %), a seam between two surfaces, plates that cast
shadows, exact truth. All rules get 147,456 paths, pilots included. Rules were tuned on other seeds than those reported.

| Edit ([edits.py](edits.py)) | Times | Paths traced again | Pages solved again | Repair | Fresh |
| --- | ---: | ---: | ---: | ---: | ---: |
| Plate moved | 97 | 0.9 % | 6.2 % | 0.020 s | 0.35 s |
| Lens moved | 45 | 25.0 % | 9.4 % | 0.102 s | 0.35 s |
| Lamp dimmed | 74 | 0 | 0 | 0.000 s | 0.34 s |
| Undo | 103 | 0 | 6.2 % | 0.014 s | 0.33 s |

Times are of this Python program. The check can fail: ignoring the notes of paths breaks it in 20 of 20 Worlds.

**The real gallery** ([engine/](engine)): paths of the engine's CPU tracer, 8 independent sets, each scored against six others. All rules get
131,072 paths a source, and today's rule its pilots on top. Squared error in units of the light's mean square, ±1 standard error:

| Rule | West lamp | Centre lamp | East lamp | Sky | Light from the ground | Cells |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Today | 2.62 ± 0.09 | 2.74 ± 0.07 | 1.11 ± 0.02 | 31 ± 8 | 80 ± 33 | 167,687 |
| No smoothing | 3.73 | 3.82 | 1.52 | 45 | 114 | 167,687 |
| One explicit step | 2.48 | 2.61 | 1.06 | 30 | 76 | 167,687 |
| Swapped, from 12.5 cm | 3.73 | 3.82 | 1.50 | 45 | 114 | 167,802 |
| Swapped, from 0.5 m | 0.23 | 0.43 | 0.25 | 3.0 | 7.1 | 10,842 |
| **Swapped, from 1 m** | **0.08 ± 0.01** | **0.26 ± 0.01** | **0.20 ± 0.01** | **0.9 ± 0.2** | **1.8 ± 0.7** | 3,070 |

**What this does not show**

- It is traced light only. Gathered light needs its own tree by the same rule, with samples named by their 12.5 cm block. That is a proposal, untested.
- The lamps have strengths that I made up, the sky is uniform, and almost no path of the headless sun lands.
- Only whole 1 m pages were scored, 65 % of the area. At clipped edges `a_j` is the covered area. The formulas allow that, but nothing here tests it.
- Structure under 3 cm is left out of the gallery's scores, for all rules alike.
- Nothing ran on WebGPU, and no time was measured in the engine.
- The told error is noise only. Light that a merged cell flattens is not in it. That is so today as well.

## What the evidence for a replacement must show

Before the 8 replicates or the split rule are replaced in the engine:

1. **Exactness:** repaired equals fresh after random edits with undo, by hash. The same test fails with float sums and with ignored notes. No page changes that no path touched.
2. **No bias:** in chosen cells, the mean difference from an independent reference is zero within its error, separately for caustic edges and smooth light.
3. **Coverage:** at least 200 seeds, fixed regions and chosen cells apart, 94–96 % where no path has over 1 %. Regions with a heavy tail are listed apart and never averaged in.
4. **Error at equal work:** no worse than today for each source *and* each kind of light. A total hides a lost caustic.
5. **An uncovered glass:** the case that broke the kept plan. Here the proposal has 0.52 times the squared error of new pilots and a new plan.

## How this most likely fails

**The light is right, and the edit is still slow.** An undo takes 16–19 s today although all its light is known. A move took 18 s when the plan was kept (log, section 52), and smoothing is 2.4 s of
scene-thread time. So dropping pilots, plan and smoothing leaves some 15 to 16 s for mesh, region lists, gathering, hand-over
and display. I did not measure how they share it. The time only falls if each of them runs on changed pages alone. And glass does not stay local:

| Moved by 0.5 m | Paths changed | 12.5 cm cells touched | 1 m pages touched |
| --- | ---: | ---: | ---: |
| Bench west | 0.7 % | 1.7 % | 3.2 % |
| Bench centre | 1.1 % | 2.6 % | 5.6 % |
| Plinth | 1.2 % | 2.2 % | 6.2 % |
| **Glass orb** | **8.2 %** | **14.5 %** | **34.9 %** (centre lamp 54.9 %) |

If later stages cost 16 s for the World and follow the pages, a bench costs 0.5–1 s and the orb 5.6 s, plus what never gets local. That is an estimate, not a measurement.

**The smallest experiment: an undo in which nothing is computed.** Move a bench, then undo. Let mesh, smoothing, region lists and hand-over return what they gave before the move, since the inputs are the same bit
for bit. Time the rest.

- **Over 2 s left:** the target fails for any light field. Fix those stages first.
- **Under 2 s:** move the orb in the live app with all seven sources, and count pages whose sums change. If this share times the time of the later stages is over 5 s, pages need to be smaller for them than for the light.

**The second risk is the picture.** Smooth light now has straight steps every metre: 12.8 % between neighbours there, against 23.8 % today. But today they look like grain, and these are lines. A page may also change its
cells when one path in it changes. The display should interpolate between blocks. Look at the gallery's floor before and after an edit, drawn by both rules from the same paths, before building the rest.
Starting at 0.5 m softens the steps (11.2 %) and gives 1.3 to 4 times the squared error in the gallery.

## Order of work

1. The undo experiment above.
2. Cells from 1 m with the split rule above, still chosen by today's pilots. It needs none of the rest, brings most of the gain in error (0.20 / 0.86 / 0.08), and shows how the picture looks.
3. Integer sums by page, with the repair test.
4. Swapped halves instead of pilots. Smoothing goes.
5. Later stages keyed by the sums of a page. An undo then finds its old results.
6. Region records on the pyramid, three states.

## Run it

Python 3 with NumPy and SciPy. Outputs of the runs quoted here are in [results/](results).

```bash
python3 edits.py 20
```

```bash
python3 work.py 200 1
```

```bash
python3 coverage.py fixed 400
```

```bash
python3 coverage.py chosen 240
```

```bash
python3 coverage.py rest 60
```

[lightfield.py](lightfield.py) is the scheme, [rivals.py](rivals.py) today's rule and the other smoothers. [engine/run.sh](engine/run.sh) needs a scratch checkout, because it patches the tracer to log its paths.
