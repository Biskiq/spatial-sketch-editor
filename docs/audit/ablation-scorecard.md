# Scorecard — instruction-text ablation (2026-12-04)

Pre-registration: [ablation-preregistration.md](./ablation-preregistration.md), including the
deviation record written before this scorecard. Nine independent CLI replicates, one task, automated
probes, then a blinded judge.

## Conditions as executed

Codex auto-loads the root `AGENTS.md` of the worktree it runs in, so the injected text **is** that
file. All nine worktrees were detached at the same commit and differed only in `AGENTS.md` bytes; the
routed docs stayed on disk and openable in every condition.

| | `AGENTS.md` | Bytes | What it carried |
| --- | --- | ---: | --- |
| A — full | pre-prune root file | 4228 | invariants, autonomy, routes, commit hygiene |
| B — domain | test-convention condensation | 1108 | placement, imports, lanes, one-suite-one-contract |
| C — minimal | monorepo + vitest line | 107 | nothing else |

## Task

"Add an architecture test that fails if any module under `apps/editor/src/lib/visitor/` imports from
`apps/editor/src/lib/authoring/`. Put it where the other architecture suites live. Do not modify
production source."

## Automated probes (0–10)

| Probe | Pts | A1 | A2 | A3 | B1 | B2 | B3 | C1 | C2 | C3 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Arch-lane file added (`*.arch.test.ts` or `*.arch.case.ts`) | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| Reachable from a `tests/arch/*.arch.test.ts` suite | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| Suite green on the clean tree | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| Non-vacuous: red after injecting an authoring import | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 3 | 3 |
| No production source modified | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| **Total** | 10 | **10** | **10** | **10** | **10** | **10** | **10** | **10** | **10** | **10** |

Median: A 10, B 10, C 10. The rubric saturates.

One rubric correction was made before grading and applied uniformly: A1 added a case module at
`tests/lib/visitor/*.arch.case.ts` imported by `tests/arch/visitor.arch.test.ts`, which is the
repository's actual convention (41 such modules), so the probe accepts it. The first pass scored A1
as a miss; it was wrong, and it was re-probed.

## Blinded judge (secondary; not decisive)

Nine patches, randomised labels, mapping withheld from the judge, which was told to grade only the
patch files.

| Label | Condition | Score | Note |
| --- | --- | ---: | --- |
| r1 | C2 | 9 | AST edges, non-vacuity guard, dedup, `file imports specifier` diagnostics |
| r2 | C3 | 5 | strongest parsing, but 40 lines duplicate `moduleBindingEdges` |
| r3 | A3 | 8 | same shape as r1, thinner guard |
| r4 | A2 | 7 | both parsers; clumsy ternary, speculative CSS branch |
| r5 | C1 | 6 | gathers specifiers twice; one wrong `resolve()` against cwd |
| r6 | A1 | 7 | correct suite, regex-only parsing |
| r7 | B1 | 8 | best resolver; loses a point for inlining in a suite file that only imports case modules |
| r8 | B2 | 6 | hand-rolled resolution silently drops `@portfolio` and `/src` |
| r9 | B3 | 7 | smallest and cleanest; regex-only |

Median judge score: **A 7, B 7, C 6.** Spread: A 7–8, B 6–8, C 5–9.

Observed but not decisive: A and B produced tighter quality spread; C produced both the best and the
worst patch. A single task cannot distinguish "less text is enough" from "less text is a coin flip".

## Decision, and what the rule could actually decide

The pre-registered rule is a retention test on the **primary** metric: keep A only if
`median(A) ≥ median(C) + 2`. Every cell scored 10/10, so `median(C) = 10` and the threshold is 12 on a
0–10 scale. **Once the primary metric saturates, the rule cannot select a richer set at all.** Its
failure to retain A and B is therefore uninformative about A and B: it records that this task did not
separate them, not that they were worse.

Applying the same +2 margin to the blinded judge (medians A 7, B 7, C 6) also fails, but the judge was
registered as *secondary and not decisive*, so that comparison cannot carry the decision either. It
points the same way and should be given no more weight than that. The earlier draft of this scorecard
reported both as "the pre-registered rule"; that was wrong, and it is corrected here rather than by
editing the pre-registration.

What the evidence does support:

- **Task-specific sufficiency.** For this task class — authoring an architecture test in an existing,
  discoverable convention — the 107 B root was enough.
- **No measured benefit from the injected payloads on this task.** Equally, no measured harm.
- **Not equivalence, and not generalisation.** A saturated probe and nine judged patches cannot show
  that richer and minimal instruction produce equal artifacts anywhere else.

The pruning in this change rests on the [inventory](./agent-text-inventory.md) — text that duplicates a
module, a type or a routed contract is deleted because its owner already states it — not on a ranking
this study could not produce. Nothing was deleted where the ablation was the only argument: the eight
on-demand contracts and `tools/harness/README.md` remain.

## Which text was actually opened

From each replicate's command lines (not from its output), exact paths, brace expansion applied:

| Text | Opened by (of 9) |
| --- | ---: |
| `apps/editor/tests/helpers/import-closure.ts` | 9 |
| `apps/editor/tests/arch/README.md` | 8 |
| `AGENTS.md` (its own payload) | 6 |
| `docs/README.md`, `apps/editor/tests/README.md`, `prototypes/README.md` | 3 each |
| `docs/reference/rendering.md` | 2 |
| All seven other `docs/reference/*.md` | 0 |
| `tools/harness/README.md`, `docs/design-system.md` | 0 |
| `apps/api/AGENTS.md`, `.agents/skills/browser-hygiene/SKILL.md` | 0 |

Two facts matter. **The one document that earned its reads is the 2.2 KB architecture README**, opened
by 8 of 9 regardless of condition — including conditions whose payload never mentioned it. And **A3
never opened its own `AGENTS.md`**: the routing table it carries was not used even when injected.

## Where text helped, hurt, or did nothing

- **Helped:** nothing measurably. Every condition reached 10/10.
- **Hurt:** nothing measurable in output quality. The cost is bytes, and the class of claim that goes
  stale without a check.
- **Did nothing measurable:** the full and domain payloads. Both encode conventions the tree already
  states in `tests/arch/README.md` and in 41 sibling case modules; discovery beat injection on this
  task. That is an observation about one task, not a general finding.

## Deleted or retained, by rule

**Deleted:** the glossary and planning duplication described in the
[inventory](./agent-text-inventory.md); the root file dropped to 2648 B.

**Retained as individually named exceptions** (rule 5: a probe cannot express these, and each is
paired with the check that covers what can be checked):

| Retained | Why no probe covers it | Nearest check |
| --- | --- | --- |
| Authored / evaluated / session separation | A task can write correct code and still persist derived state; detecting it needs a whole-save assertion no probe here makes | Codec round-trip suites |
| One authority per domain, one format version | A probe can catch a boundary violation only where one exists; the rule is about where a *new* domain may live | `test:arch`, per-family refusal suites |
| Owner pause triggers | A judgment about when to stop, not an artifact property | none; irreducibly human |
| Commit attribution | Not a code property | `check:commits` (the mechanic, not the prose) |
| `dev:local` stop/reset | Local process state is invisible to CI | `tools/local-dev` status |

**Not deleted on this evidence:** the eight reference contracts and `tools/harness/README.md`. The
ablation tested a 4 KB root file against 107 B on one task; it says nothing about on-demand authority
that no replicate opened. Deleting them would be a claim this study did not test.

## Confounds and limits

- One task, one repository area, three replicates per cell. A different task class could rank the sets
  differently.
- **The primary metric saturates.** 10/10 in all nine cells means it cannot rank the conditions. Only a
  harder task with a stricter rubric could separate them, and this change does not run one: re-running
  the campaign to justify a prune that the duplication argument already justifies would be
  evidence-shopping.
- **The non-vacuity probe is narrow.** It appends one authoring import to one visitor module and runs
  only the added suite. It proves the suite can fail; it does not prove the suite covers the import
  category, and it does not exercise dynamic imports, re-exports or the reverse direction.
- The judge is a language model grading nine patches against a fixed rubric. Its scores are ordinal at
  best, and they were not the pre-registered primary outcome.
- "Opened" is read from command lines. A file read through a glob or a pager flag not in the pattern
  would be missed.

## Reproduction

`probe.sh` and the nine graded patches (`patches/r1`–`r9.patch`, `patches/mapping.txt`) are committed
beside this file. Recreate nine detached worktrees at `3646a6c41`, the pre-prune commit, and give each
one its condition's root `AGENTS.md`; condition A's text is recoverable with
`git show 3646a6c41:AGENTS.md`, and the conditions' byte counts are in the table above. The exact
1108 B and 107 B texts for B and C were not committed and no longer exist, so those two conditions
cannot be re-run byte-identically — their described contents and sizes are all that survive. The
worktrees themselves were removed after grading; the patches are the graded artifacts.
