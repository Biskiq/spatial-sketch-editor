# Verification contract

Focused affected tests are the local inner loop. The merge gate certifies the integration delta.
Scope limits edits and leaves repository-level verification intact. See
[the CI workflow](../../../.github/workflows/ci.yml) for lane and change routing and
[the path classifier](../../../tools/ci/classify.mjs) for the documentation allowlist and
heavy-lane ownership rules.

## Ownership and test kit

- Mirror editor suites to their feature in `tests/lib/`. Keep package-pure suites and fixtures
  with the owning workspace. Cross-workspace integration stays with its consumer. Keep
  `.test.*` out of production source.
- Import editor source using `$lib` and public package entry points. Relative imports join
  test helpers and fixtures. Use extensionless TypeScript imports.
- Put scenario fixtures next to their tests and shared editor setup in [the test kit](./kit/index.ts).
  Reuse `mountComponent` / `mountWithProps`, `settle` and `eventually` for mounted tests.
  Always clean up the mount and its effects. Use `emptyLayout`, `layoutEnclosure`,
  `emptyScene` / `sceneWith`, and `emptySceneUnit` / `sceneUnitWith` for current-format fixtures.
  Use `bootProject` when the test needs real Stage admission. Builders take versions from codecs.
- Use [the architecture index](./arch/README.md) for shared boundary entry points. Use
  `tests/helpers/import-closure.ts` for import graphs and `tests/helpers/docs-references.ts`
  for Markdown. Share a parser per grammar and document any distinct root or import policy.
  Keep ad hoc QA scripts and generated artifacts outside Vitest's discovery paths. Active
  qualification harnesses under `tests/e2e/` keep their own READMEs and evidence rules; do not
  commit their generated captures.

## Test design rules

- Own one coherent behavior per suite and split at distinct contracts. Give the suite and cases
  names that describe the failure. Extend an existing contract when it can catch the same defect.
- Exercise outputs, identity, order, diagnostics and real call-site behavior. Keep assertions
  on forbidden imports, dependency direction, isolation and unique ownership in architecture
  suites. A pure helper test cannot prove that production invokes it correctly.
- Use representative equivalence classes. Where density proves continuity, conservatism or
  geometric correctness, preserve the sweep and give it explicit timeout headroom.
- Wall-clock timeouts are hang detectors, not performance contracts. Every Vitest project
  inherits the shared 30 s CI budget from `tools/ci/test-budgets.mjs`; a CPU-bound test that
  needs longer declares its own timeout instead of inheriting the 5 s Vitest default.
- Keep fixture inputs readable and expectations in the test. Use current version constants and
  maintain one dedicated version-refusal check per format family in the codec suites.
- A new file needs a distinct contract or isolation requirement. A milestone, a changed private
  helper name or more generated combinations is not a justification. A regression may strengthen an
  existing assertion, generator, call-site proof or contract guard; retire obsolete behavior with
  its tests.
- Test form follows the defect. Geometric equivalence uses rigid transformations, reversal with
  signed traversal and fresh-vs-incremental differential on the same immutable input. Persistence
  uses a small independent state model with concurrent commands, restart and receipts. Render leases
  compare live ownership against an independent transition table. Pin deterministic seeds in
  certification runs. Do not weaken a tolerance, derive expected values from the system under test,
  truncate a degeneracy sweep or redefine a generator to lower a counter.

### Successors and deletion

Delete tests for removed behavior. For supported behavior, keep a successor that fails on the same
defect in equivalent execution conditions, source roots and lanes. Keep a narrow call-site proof
where invocation, polarity, ownership or teardown matters. Matching assertions or subjects are only
leads. Mutation-check a new regression or changed boundary where practical and keep unrelated
controls green. Preserve distinct invariants and independent reference oracles.

## Lanes

Membership uses filename suffixes. `*.arch.test.ts` owns architecture and isolation.
`*.heavy.test.ts` owns dense correctness, property and stress tests. Other files run in fast.
The lanes are disjoint and their union is the complete suite. Use the root scripts to run package
and editor projects together. An empty lane or a test outside all projects fails verification.

```sh
npm run test:fast
npm run test:arch
npm run test:heavy
npm run test:api     # DB-backed API contracts, zero skips
npm test
```

Locally, run the arch files you change. Tooling tests have a separate `npm run test:tooling`
entry point; `npm run check:docs` runs the documentation gate alone. Keep a cheap representative
when moving dense cases to heavy. Split around the expensive cases and keep their exhaustive
inputs.

### Path routing and heavy-lane ownership

`tools/ci/classify.mjs` is fail-closed. Heavy runs when a change touches:

1. `packages/layout-core/**` or `apps/editor/src/lib/layout/**`
2. `packages/camera-core/**`
3. `packages/geometry-core/**`, `packages/project-model/**` or `apps/editor/src/lib/content/**`
4. `apps/editor/src/lib/render/**`
5. any `*.heavy.test.*`, any other editor path outside the confined areas below, root configs,
   `.github/workflows/**`, `tools/**` or an unmatched path.

Changes confined to `apps/editor/src/lib/authoring/**`, `apps/editor/src/routes/**`,
`apps/editor/src/lib/experience/**`, `apps/editor/src/lib/platform/**`,
`apps/editor/src/lib/visitor/**` and their non-heavy tests skip heavy. `apps/api/**` runs the API
lane only. Changes under `packages/**` run editor, API and heavy; root, workflow, tooling and
unknown paths fail closed into every lane. The documentation allowlist (`docs/**`,
`broad-research/**`, `prototypes/**`, root `README.md` and `AGENTS.md`, `apps/api/AGENTS.md`,
`.agents/**`, `.claude/**` and `.git-blame-ignore-revs`) runs the documentation check without
Vitest or Postgres.

## What a change requires

Iterate locally on focused files. Delegate broad and heavy verification to CI. Draft pull
requests run static checks and architecture; ready pull requests add build, the sharded fast lane
and the API lane when routed. The merge group is the authoritative landing gate and also runs the
heavy lane when its owners change. The sole required check is `merge gate`. On a failure, read the
failed job's log and re-run locally only the named files.

| Change | Local, while iterating | CI evidence (ready PR, merge group) |
| --- | --- | --- |
| Documentation allowlist or prototypes | `npm run check:docs` | `docs` job: `check:docs` and whitespace; no Vitest or Postgres. |
| Fast suite, fixture or ordinary production behavior | The touched contract's files. Inspect callers. | Static checks, architecture, build, sharded fast and, at merge group, heavy when routed. |
| Heavy suite, fixture or production invariant it exercises | The touched heavy files, with a cheap representative when iterating. | The complete affected heavy contract, including exhaustive cases, at merge group. |
| Architecture, boundaries or links | The arch files you change; the documentation gate alone for links. | The whole arch lane and the documentation check. |
| Shared setup or Vitest configuration | One affected file per lane. | Every routed lane; root configs fail closed into all lanes. |
| Package code | Its contract files and its workspace type check. | Editor, API and heavy lanes; root configs fail closed. |
| API code, suites or fixtures | The focused API file against a test database. Record the DB target. | `npm run check:api` and DB-backed `npm run test:api` when routed, with zero skips. |

The merge group certifies the routed lanes: static checks, architecture, build, sharded fast, the
surviving heavy suites when routed, and DB-backed API tests when routed. CI runs the DB lane as
three isolated shards (auth/session/origin, project lifecycle, everything else) from one migrated
template. The root editor check/build commands do not run the API. Local runs and CI evidence are
reported separately. Before intensive local runs, check load, memory and other worktrees and limit
worker counts with Vitest's native `--maxWorkers`. Broad local runs require owner authorization.

### Focused verification

From the repository root, use `npx vitest run <suite-path>` for editor or package files. From
`apps/editor`, use `npx vitest run --config vitest.tooling.config.ts tooling-tests/docs` for documentation.
File arguments are path filters. `-t` filters names after collection and still runs shared hooks.
Confirm the selection is nonempty. To focus an API test, build once in `apps/api` and run
`npx vite-node tests/<file>.test.mjs` with the test database configured.

### Browser QA policy

Exercise affected visual and interaction behavior with focused manual browser QA. Inspect
rendering and console errors and capture targeted evidence. Qualify G4 graphics on **observed WebGPU only** under
the [rendering policy](../../../docs/reference/rendering.md#one-renderer-one-generation).
No WebGL2 G4 development, fallback testing, forced captures or parity runs. Retain old evidence.
Test unsupported environments and device loss when affected. An unavailable adapter cannot
establish a visual pass. Non-G4 compatibility coverage stays unchanged. Keep the non-browser gates and
leave final manual acceptance to the owner. One browser owner per task and cleanup of only
agent-owned sessions follow [browser hygiene](../../../.agents/skills/browser-hygiene/SKILL.md). Full Playwright capture, automated journey replay
and bulk recording require explicit owner authorization. For authorized automation, use
`tests/e2e/test-auth.ts` with a local `E2E_TEST_AUTH_SECRET` from
[the environment example](../../../.env.example), an allowlisted automation identity and the
editor Origin. Keep this test-auth seam disabled in production.

### Correctness tests vs performance benchmarks

Heavy correctness includes deterministic operation counts, geometric sweeps and differentials.
Keep wall-clock performance thresholds out of the correctness lanes. The owner initiates runtime
benchmarking from an observed slowdown or the authorized `perf:spot` triggers in the
[rendering contract](../../../docs/reference/rendering.md#measurement-policy). Bundle provenance
and functional browser flow tooling sit outside the Vitest lanes.
