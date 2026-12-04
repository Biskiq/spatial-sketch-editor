# Inventory — agent-facing text (2026-12-04)

Measured by `npm run check:agents -- --report` at this commit. Bytes are UTF-8, the unit an agent
pays for. Classification is per section, not per sentence: a file is rarely one class.

- **R — restates code or types.** A reader can get the same fact from the module, its types or its
  docstring. Delete.
- **E — mechanically enforceable.** A check can decide it. Convert, then delete the prose.
- **J — irreducible judgment.** A tolerance, a named exception, a choice between two legal designs,
  a stop condition. Candidate to keep, only if short.

## The surface

| File | Bytes | Words | R | E | J | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `AGENTS.md` | 2839 | 365 | 0 | 3 | 6 | Pruned 4228 → 2839; routing, the owning-contract rule and named exceptions |
| `apps/api/AGENTS.md` | 878 | 120 | 0 | 1 | 3 | Pruned 1152 → 878 |
| `.agents/skills/browser-hygiene/SKILL.md` | 2448 | 370 | 0 | 0 | 11 | Kept; no probe can see session ownership |
| `docs/README.md` | 4175 | 478 | 0 | 0 | 4 | Glossary deleted (9235 → 4175); router kept |
| `docs/design-system.md` | 18 524 | 2760 | 4 | 0 | 12 | Kept; design authority |
| `docs/plans/README.md` | 2782 | 348 | 1 | 0 | 3 | Kept; programme index |
| `docs/local-development.md` | 11 232 | 1661 | 6 | 2 | 3 | Capped only; not audited claim-by-claim |
| `docs/reference/*.md` (8) | 206 699 | 29 320 | — | — | — | Authority; capped, not audited claim-by-claim |
| `apps/editor/tests/README.md` | 10 338 | 1467 | 2 | 3 | 9 | Kept; the maps a change to its evidence |
| `apps/editor/tests/arch/README.md` | 2259 | 146 | 1 | 0 | 3 | Kept; opened by 8 of 9 replicates |
| `apps/editor/perf/README.md` | 9467 | 1343 | 2 | 2 | 5 | Kept; commands now checked by machine |
| `apps/editor/src/lib/authoring/README.md` | 3987 | 499 | 1 | 0 | 3 | Kept |
| `prototypes/README.md` | 6635 | 769 | 0 | 0 | 4 | Kept; visual-target index |
| `tools/harness/README.md` | 13 093 | 1898 | 7 | 0 | 3 | **R-heavy.** Mostly restates `plan.mjs`, `suites.mjs`, `matrix.mjs`, `run-suite.mjs`. Capped now; delete section-by-section in a follow-up rather than in this change |

**Total: 21 files, 302 008 → 295 285 bytes (−2.2%).** Instruction files that are actually injected or
routed as rules (`AGENTS.md`, `apps/api/AGENTS.md`, `docs/README.md`) fell 14 615 → 7 892 (−46%).

The eight `docs/reference/` contracts are 70% of the surface and were **not** audited claim-by-claim
here. They are read on demand, not injected, and the ablation below does not license deleting them.

## Claims converted to checks

| Claim | Was prose in | Now |
| --- | --- | --- |
| "No agent attribution or co-author trailers" | `AGENTS.md` | `npm run check:commits` over the PR range + `tools/agents/commit-trailers.test.mjs` |
| "Every instruction file is routed / readable" | `AGENTS.md` | Reachability walk from `AGENTS.md` in `check:agents` |
| "Run `<script>`" is runnable | all docs | `npm run <script>` resolved against the root `package.json`, or the `-w` target named on the same line |
| "Instruction text stays small" | — (nothing) | Ratchet against the PR base ceiling, `tools/agents/text-budget.json`; a `ratchet` raise needs a fresh reason and may not be demoted to `cap` |
| "A fixture bump lands with its version" | `AGENTS.md` | Unchanged: per-family version-refusal suites already held it |
| "Boundaries and module size" | `AGENTS.md` | Unchanged: `test:arch` + `tools/metrics/budgets.json` already held it |
| "Docs links and anchors resolve" | `docs/README.md` | Unchanged: `check:docs` already held it |

## What the first run of the new checks caught

1. **A false positive in my own command check, reported here as a finding.** The first resolver
   pooled every script name from every workspace into one set. That flagged
   `apps/editor/perf/README.md:22`, `npm run preview -w @portfolio/editor`, which is the valid form,
   while a root document citing another workspace's private script would have passed. Resolution is
   now the root manifest, or the `-w`/`--workspace` target named on the same line: a workspace script
   is not valid merely because some unrelated workspace declares it.
2. **A vacuous check of my own.** The workspace walk behind that pooled set silently skipped every
   workspace `package.json` after a refactor dropped one import, so it reported "ok" while checking
   only the root scripts. The pooled walk is gone; the resolver reads the root manifest and the named
   workspace, and `tools/agents/agent-text.test.mjs` covers both, plus a custom-root fixture.

## Deleted

- `docs/README.md` "Core domain terms" glossary (~4.5 KB): a second definition of Space/Room, Region,
  Presentation/Stop/Guide/View, Finish, F2 envelope, each owned by a type module and a contract. The
  router already routes to every owner. The document's own rule — "a contract that merely restates a
  destination essay or a format integer duplicates code and will drift" — applies to it.
- `docs/README.md` "Planning non-trivial work": six numbered process rules compressed to two
  paragraphs, keeping the falsify-first and exact-geometry judgment.
- `AGENTS.md`: the five invariant paragraphs restating package structure and the CI lane list (CI
  config is the authority); `dev:local` narrative moved to a single line; closeout prose compressed.

## Limitations

- Classification of the eight reference contracts and `docs/local-development.md` is by size and
  purpose, not by reading every claim.
- The byte ratchet bounds growth; it does not prove the surviving text is useful. That is what the
  ablation measures.
