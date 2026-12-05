# Verification contract

Focused affected tests are the local inner loop. The merge gate certifies the integration delta.
Scope limits edits and leaves repository-level verification intact. See
[harness profiles and CI](../../../tools/harness/README.md) for profile selection.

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
  Keep ad hoc QA scripts and generated artifacts outside Vitest's discovery paths.

## Test design rules

- Own one coherent behavior per suite and split at distinct contracts. Give the suite and cases
  names that describe the failure. Extend an existing contract when it can catch the same defect.
- Exercise outputs, identity, order, diagnostics and real call-site behavior. Keep assertions
  on forbidden imports, dependency direction, isolation and unique ownership in architecture
  suites. A pure helper test cannot prove that production invokes it correctly.
- Use representative equivalence classes. Where density proves continuity, conservatism or
  geometric correctness, preserve the sweep and give it explicit timeout headroom.
- Keep fixture inputs readable and expectations in the test. Use current version constants and
  maintain one dedicated version-refusal check per format family in the codec suites.

### Population budget and authoring contract

The population is a budget, not a target. The 50% deletion ambition was
exploratory and is not an acceptance criterion; no percentage justifies
 deleting an oracle. Further reduction proceeds by defect family and each cut
 lands with its successor.

For every addition and removal, a normal PR states:

1. the plausible fault;
2. the cheapest layer that could catch it;
3. the existing witness extended or replaced, with the test diff.

A new file is justified by a distinct contract or isolation requirement. A
milestone, a changed private helper name or more generated combinations are not
justification. A regression may strengthen an existing assertion, generator,
call-site proof or contract guard; retire obsolete behavior together with its
tests. A pure exact duplicate additionally compares surrounding setup, hooks,
inputs and execution conditions. A consequential replacement demonstrates a
baseline/successor kill with an unmodified passing control and an independent
oracle where required.

Test form follows the defect. Geometric equivalence uses rigid transformations,
reversal with signed traversal and fresh-vs-incremental differential on the same
immutable input. Persistence uses a small independent state model with
concurrent commands, restart and receipts. Render leases compare live ownership
against an independent transition table. Pin deterministic seeds in
certification. Do not weaken a tolerance, derive expected values from the system
under test, truncate a degeneracy sweep, or redefine a generator solely to lower
a counter.

The runner's PR summary reports changed cases, file and fixture setups, per-file
body and collection seconds, environment groups and duplicate AST bodies where
available. Reports never block. Blocking is limited to a demonstrable contract
violation: a lost mandatory population or guard, a failed protected mutant, an
unowned new production test, or an inadmissible skip.

### Successors and deletion

Delete tests for removed behavior. For supported behavior, require a successor that fails on
the same defect in equivalent execution conditions, source roots and lanes. Keep a narrow
call-site proof where invocation, polarity, ownership or teardown matters. Matching assertions or
subjects are only leads. Demonstrate a claimed successor or changed boundary with a targeted
mutation where possible and keep unrelated controls green. Every
[canary](../../../tools/canaries/README.md) that names a removed test must be killed before and
after replacement. Preserve distinct invariants and independent reference oracles.

## Lanes

Membership uses filename suffixes. `*.arch.test.ts` owns architecture and isolation.
`*.heavy.test.ts` owns dense correctness, property and stress tests. Other files run in fast.
The one exception is the audited shared-isolation cohort in
[`tests/helpers/isolation-cohort.ts`](./helpers/isolation-cohort.ts): those files run in
`npm run test:cohort` with one module graph, and the fast lane excludes exactly them. The lanes are
disjoint and their union is the complete suite; CI proves that partition with canonical discovery.
Use the root scripts to run package and editor projects together. An empty lane or a test outside
all projects fails verification.

```sh
npm run test:fast
npm run test:arch
npm run test:heavy
npm run test:cohort
npm test
```

A diagnostic push runs the architecture lane when its envelope is touched; locally, run the arch
files you change. The tooling lane owns documentation and workflow checks.
Keep a cheap representative when moving dense cases to heavy. Split around the expensive cases
and keep their exhaustive inputs. Tooling tests have a separate `npm run test:tooling` entry point.

## What a change requires

Iterate locally on focused files. Delegate broad and heavy verification to CI. The merge group is
the certification boundary; the `verify` label runs the same plan earlier, as a preflight, when you
need that evidence before review. On a failure, read the failed job's summary, which names each
failed case and its one-file reproduction, and re-run locally only the files it names. The merge
group and postsubmit certify every obligation below whatever ran locally.

| Change | Local, while iterating | CI evidence (preflight, merge group) |
| --- | --- | --- |
| Fast suite, fixture or ordinary production behavior | The touched contract's files. Inspect callers. | Planned fast files, affected type checks, architecture, build and heavy coverage. |
| Heavy suite, fixture or production invariant it exercises | The touched heavy files, with a cheap representative when iterating. | The complete affected heavy contract, including exhaustive cases. |
| Architecture, boundaries or documentation | The arch files you change; the documentation gate alone for links. | The whole arch lane and the documentation obligation. |
| Shared setup or Vitest configuration | One affected file per lane. | A verifier change: base-overlay Full with every lane. |
| Package code | Its contract files and its workspace type check. | Editor and API consumers the change reaches. |
| API code, suites or fixtures | The focused API file against a test database. Record the DB target. | `npm run check:api` and DB-backed `npm run test:api` with zero skips. |

A Full certification (a verifier change, a planner fallback, the daily audit) includes `npm run
check`, all three filename lanes plus the audited cohort, `npm run build`, `npm run check:api`, the
DB-backed API tests, and all affected package checks. CI runs the DB lane as three isolated shards
(auth/session/origin, project lifecycle, everything else) from one migrated template; every suite
writes a manifest and the evidence job requires the exact population. The root editor check/build
commands do not run the API. Local runs and CI evidence are reported separately. Before intensive
local runs, check load, memory and other worktrees, limit worker counts as appropriate and use a
free heavy-testing slot. Prefer `npm run test:admitted -- run --mode fast`, which takes a machine
slot instead of assuming the machine is free. Broad local runs require owner authorization.

### Focused verification

From the repository root, use `npx vitest run <suite-path>` for editor or package files. From
`apps/editor`, use `npx vitest run --config vitest.tooling.config.ts tooling-tests/docs` for documentation.
File arguments are path filters. `-t` filters names after collection and still runs shared hooks.
Confirm the selection is nonempty. To focus an API test, build once in `apps/api` and run
`npx vite-node tests/<file>.test.mjs` with the test database configured.

### Browser QA policy

Exercise affected visual and interaction behavior with focused manual browser QA. Inspect
rendering and console errors and capture targeted evidence. Under the standing rendering backend
policy, **WebGPU is the primary and required acceptance backend** for the remainder of the current
programme, while **WebGL2 is a supported transitional fallback**: preserve fallback compatibility
and inexpensive automated coverage, address fallback defects proportionately, do not require
exhaustive dual-backend browser journeys, visual matrices or numerical fidelity qualification, and
retain previously collected WebGL2 evidence. Keep the non-browser gates and
leave final manual acceptance to the owner. One browser owner per task and cleanup of only
agent-owned sessions follow [browser hygiene](../../../.agents/skills/browser-hygiene/SKILL.md). Full Playwright capture, automated journey replay
and bulk recording require explicit owner authorization. For authorized automation, use
`tests/e2e/test-auth.ts` with a local `E2E_TEST_AUTH_SECRET` from
[the environment example](../../../.env.example), an allowlisted automation identity and the
editor Origin. Keep this test-auth seam disabled in production.

### Correctness tests vs performance benchmarks

Heavy correctness includes deterministic operation counts, geometric sweeps and differentials.
Keep wall-clock performance thresholds out of the correctness lanes. The owner initiates
runtime benchmarking based on an observed slowdown. The comprehensive benchmark matrix is
suspended. Use the authorized `perf:spot` triggers in the
[rendering contract](../../../docs/reference/rendering.md#measurement-policy). Bundle provenance
and functional browser flow tooling sit outside the Vitest lanes.
