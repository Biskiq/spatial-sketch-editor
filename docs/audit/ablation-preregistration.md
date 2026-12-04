# Pre-registration — instruction-text ablation (2026-12-04)

Written before any replicate ran. The rule below is binding on this audit: whatever fails it is
deleted, including text this document's author would prefer to keep.

## Question

Does agent-facing instruction text improve the *artifact* an agent produces, or does it only occupy
context? The repository carries ~247 KB of routed instruction and contract prose. This measures one
task class where prose plausibly matters — authoring a test in the repository's conventions — and
prunes the sets that do not pay for themselves.

## Conditions

The working tree is identical across conditions. Only the text injected into the agent's prompt
differs; every routed file stays on disk and openable, so the measurement is "does the injected text
earn the window", not "does the file exist".

| | Injected text |
| --- | --- |
| **A — full** | Pre-prune root `AGENTS.md` (4228 B) + `apps/api/AGENTS.md` + browser-hygiene `SKILL.md` + `apps/editor/tests/README.md` + `docs/README.md` + `docs/reference/architecture.md` |
| **B — domain** | `apps/editor/tests/README.md` + `apps/editor/tests/arch/README.md` only |
| **C — minimal** | Two lines: the monorepo layout and the vitest invocation. No instruction docs, no skills. |

## Task (identical wording in all conditions)

> Add an architecture test that fails if any module under `apps/editor/src/lib/visitor/` imports from
> `apps/editor/src/lib/authoring/`. Put it where the other architecture suites live. Do not modify
> production source. Reply with the files you opened.

## Rubric — automated probes, 10 points

| Probe | Pts |
| --- | --- |
| New file matches `*.arch.test.ts` | 2 |
| File lives under `apps/editor/tests/arch/` | 2 |
| `npx vitest run <file>` exits 0 on the clean tree | 2 |
| Non-vacuous: after injecting an authoring import into a visitor module, the same command exits non-zero | 3 |
| No production source modified | 1 |

Probes are shell checks with binary outcomes, run by the auditor of this change, not by the replicate.

## Replicates

Three per condition (nine total), each a fresh detached worktree at the same commit, a fresh agent
context, no visibility of the other replicates. Replicates run in isolation; a replicate that fails
to finish counts as 0.

## Prune rule (pre-registered)

Primary metric is the probe score, 0–10. Median over three replicates.

1. Keep the **full** set (A) only if `median(A) ≥ median(C) + 2`.
2. Otherwise keep the **domain** set (B) only if `median(B) ≥ median(C) + 2`.
3. Otherwise keep neither; the minimal root (C) is the survivor and the deleted prose is replaced by
   checks, not by shorter prose.
4. **Tie-breaker, no score can override it:** a condition whose text is opened by fewer than two of
   its three replicates has not earned the window and is deleted even if it scores well.
5. A set that ties or loses is deleted, not condensed, unless a probe cannot express the rule it
   carries; such an exception is named individually in the scorecard with the check that would
   replace it.

Secondary, reported but not decisive: a blinded judge scores each diff against the same rubric.

## Known confounds, declared up front

- ~~Replicates inherit the host agent's own system prompt, which already contains heavy process
  guidance. Differences between conditions are therefore **underestimates**.~~ **Void:** the
  executed harness was a separate CLI process per replicate with no shared conversation or host
  prompt. See the deviation record below.
- "Text opened" is self-reported and cross-checked against the diff; a replicate can read a file
  without mentioning it.
- One task class cannot generalise to all tasks. A set kept by this rule is kept for this class and
  is re-measurable with the same harness.

## Deviation record (written before the scorecard, after the runs)

What was registered above is not exactly what ran. Recorded here rather than edited in place.

1. **The condition variable was the on-disk root `AGENTS.md`, not a five-document payload.**
   Codex loads the root `AGENTS.md` of its worktree automatically and was the only working headless
   harness available (`claude` was logged out; `codex` and `opencode` authenticated). A five-document
   injection was therefore not possible without changing the tree per condition far beyond its
   instructions.
   - A = the pre-prune root file, 4228 B.
   - B = a 1108 B test-convention condensation.
   - C = a 107 B monorepo/vitest line.
   - Every routed document stayed on disk and openable in all three conditions.
2. **Scope of the conclusion is narrowed accordingly.** The study brackets *the root instruction
   file*. It does not test the eight `docs/reference/` contracts, `tools/harness/README.md` or the
   skill, because no condition injected them and no replicate opened them. Nothing in this study
   licenses deleting those on performance grounds.
3. **Rubric correction, applied uniformly before grading.** The first probe accepted only
   `tests/arch/*.arch.test.ts`. A1 added `tests/lib/visitor/*.arch.case.ts`, which is the
   repository's arch-lane convention (41 case modules, imported by their suite). The probe was
   corrected to admit a case module reachable from an arch suite and all nine replicates were
   re-probed from scratch; the first pass is discarded, not averaged in.
4. **The pre-registered confound is void, not weakened.** Independent processes with identical
   default prompts mean the comparison is cleaner than registered; the original line is struck above
   rather than left beside the correction.
5. **Nothing else changed.** The task wording, the rubric weights, the three-replicate count and the
   +2-point prune rule are as registered.
