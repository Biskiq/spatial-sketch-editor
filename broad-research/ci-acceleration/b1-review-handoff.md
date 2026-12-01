# B1 independent frontier review handoff

This is the review package for the upstream admission and scheduling path.
[B1 qualification](b1-qualification.md) holds the measurements;
[PR2 handoff](pr2-review-handoff.md) holds the receipt-admission contract this
builds on; [engine.md](engine.md) holds the invariants.

Both activation switches are **off**. `VERIFY_DISCOVERY_ADMISSION` and
`VERIFY_FAST_REUSE` are unset, read `0`, and nothing in this branch writes them.
The default path schedules every job and runs every check exactly as main does
today. Activation is a repository-variable change after this review, not a code
change.

The review question is not "does it save time". It is: **can any of these paths
remove a job, or accept a canonical inventory, when the evidence does not prove
the exact same work would have run?**

## 1. Discovery identity and producer admission

A discovery record is the canonical inventory a suite is checked against, so its
identity must change whenever the set of registered cases could change.
`discoveryIdentity` (`tools/verify/discovery.mjs`) digests exactly these inputs:

| Input | Source | Why it is in the identity |
| --- | --- | --- |
| lane | the suite's lane | different lanes list different files and filters |
| tree | `treeDigest` or `projectedTreeDigest` | the listed files |
| projection | the suite's projection name | a projection changes which paths are inputs |
| toolchain | Node version and the lockfile blob | resolution and module conditions change registration |
| platform | runner `os`/`arch`/`node`/`image` | platform-conditional tests register differently |
| configuration | `configurationDigest(entries)` over `CONFIG_PATHS`, plus `isolationClass(lane, env)` | Vitest/TS config and the lane's isolation change collection |
| environment | `environmentGroup(env)` (allowlisted registration-affecting names) | `CI`, `NODE_ENV`, `TZ`, `VITEST_*` change what is registered |
| verifier | `verifier.digest` | a changed collector may list differently |
| collection | `vitest-list-v1` | the listing semantics themselves |

Everything is recomputed on the admitting side from git objects and the local
environment. The record's `identity` field is compared, and its own `digest` is
recomputed over the full payload, so an edited file/case list is rejected before
it is read. A record whose `inventoryKind` is `files` is refused for an
exact-case lane (`A4`): a file list cannot answer a case question.

The record also names its `producer` (repository, workflow, event, run id,
attempt, source head, execution head). Admission applies the same rules it
applies to receipts (`producerMatchesRun`): the producer must be a successful
`merge-gate` run for this repository whose event is admitted, whose source head
is the candidate, whose execution head agrees when the run metadata names one,
and which is never a fork. A record from another run is refused at `A1`; a record
produced under another verifier is refused at `A2`. The identity never contains
the producer, because one answer may legitimately be produced by several runs.

**Duplicate ids are now impossible, not merely visible.** `path::name` is not
injective, and this repository had one file declaring two tests under the same
`describe > it` name, so the fast inventory had 6 848 entries and 6 847 distinct
ids. The pair was counted rather than collapsed (the comparison is a multiset),
but an inventory that cannot name its entries apart is not certifiable.

This is resolved at both ends. The second test row now has its own descriptive
name ("an extra step for a single View"), which restores injectivity, and the
rule is enforced rather than assumed: `discoveryRecord` refuses to seal a case
list that repeats an id, and the gate's evidence checker rejects one with
`repeats the case id`. A future collision fails closed at the seal and at the
gate instead of being counted.

Independent canonical inventory is preserved by construction: the expected
population for a suite is read only from a sealed, admitted discovery record. No
execution report (tap, manifest, receipt, report) is ever consulted to establish
what *should* have run.

## 2. Source and execution identity, and shallow-checkout recovery

GitHub's REST payload for this repository returns `pull_requests: []` for
`pull_request` runs — checked on three real runs (`46541674283`, `46541144705`,
`46541086786`). The earlier derivation read a source head that was not there.
`producerRunFor` (`tools/verify/upstream.mjs`) now takes the source identity from
`run.head_sha`, corroborates it against `pull_requests[].head.sha` when that
array is present, and returns `null` — an `A1` refusal — when the two disagree.
A fork head is refused.

The execution head is never read from run metadata at all. `producerRunFor` sets
`executionHead: null` deliberately; the execution commit is named by the
producer's own receipt, then established independently:

1. `ensureCommit(root, executionHead, { token })` makes the commit present.
2. `verifierAt(root, { revision: executionHead })` reads the verifier from *that*
   commit's tree.
3. The projected tree is recomputed from that commit and compared with the
   candidate's projected tree (`A3` on mismatch).

So the execution identity is a fact about a git object, not a claim in a JSON
file. Ordering is explicit: fetch first, then resolve the verifier, then the
tree. A commit that cannot be fetched is a named `A3` refusal, never an
unhandled error; `ensureCommit` tries the present object, then an anonymous
depth-1 fetch, then the job token passed through `GIT_CONFIG_*` environment (never
argv and never a URL, so it cannot reach a log or a reflog).

**Merge groups are the hard case.** A merge-group commit is synthetic and
`--depth=1` grafts it with no parents, so `rev-list --parents` returns nothing —
a shallow job cannot derive the candidate. `groupParents`
(`tools/verify/context.mjs`) returns `null` rather than guessing, and exactly one
job checks out at depth 2: `prepare`. It derives the candidate from the event's
`merge_group.base_sha` and the commit's actual parents, and exports it as
`prepare.outputs.source`. Every shallow job receives `SOURCE_HEAD` from that
output. `eventSourceHead` does the same for `pull_request` from
`pull_request.head.sha`, which needs no parents.

## 3. Upstream scheduling and exact-membership accounting

`verify admit` runs in `prepare`, before the matrix exists, because a hit that is
discovered after the work is paid for saves nothing. The step is
`continue-on-error: true`, uploads `verify-admission`, and never blocks a job.

A suite is removed only when the admission says the hit was **applied**:
`admittedSuites` (`tools/harness/matrix.mjs`) reads `applied.fast === true &&
fast.hit === true`, and nothing else. `matrix --admission` then drops exactly
`npm run test:fast`, writes `plan.admittedVerifier` from
`identities.verifierDigest`, and leaves every other suite in place.

The fast admission reads the canonical inventory from the record it just
verified, passed explicitly as `admittedInventory`. It does not read an evidence
directory: a fresh `prepare` job has none, and a replay that points at one is not
a live path. `decideFastReuse` still falls back to the sealed artifact for the
shadow comparison, where an evidence directory exists.

Removing a job is only sound if the gate can still prove the exact membership
that job would have produced. `check-manifest --admission` does that, and it is
the part the review should read hardest:

- the admitted receipt must name `plan.admittedVerifier` (`A2`);
- its **file set** must equal the canonical discovery's file set;
- its **case multiset** must equal the canonical discovery's case multiset,
  including multiplicity;
- the materialized discovery's own payload is bound: the gate recomputes a
  digest over its files and cases and requires the value the admission recorded
  (`filesDigest` for a files-only read, `payloadDigest` for a case read), so an
  inventory cannot be trimmed or extended while keeping a valid identity;
- the admission must name the obligations the fast suite owns — one per
  obligation, none repeated, none empty — and accounting credits one receipt per
  named obligation. A refusal here is deliberate: an admission that removed the
  suite and credited nothing would otherwise surface as a red Full account
  instead of a clear refusal. This was a real gap in the first cut of the
  applied path (the shadow path had never needed the list, because the shadow
  path keeps the job and its manifests); it is closed and tested;
- `lanes.fast < 1` is a hard failure unless the admitted receipt was
  substituted, so a plan that skips the shards without evidence cannot pass;
- the accounting step consumes the same admitted receipt, so the removed job is
  accounted for rather than missing.

The canonical discovery is independent of the removed job. When discovery
admission is off, `discover` lists fresh and the fast receipt is compared
against *that*; when it is on, the inventory was admitted against the candidate
tree in `prepare` and materialized into the evidence directory. In neither case
does the execution report define the expected population.

Materialization keeps the original producer alongside the admitted identity and
payload digests. During sealing, the discover job verifies the materialized files,
cases and producer against the original receipt and republishes that receipt
with its original head, verifier and digest. A later admission checks the
receipt against the trusted run metadata and the execution head verified for
that run. An artifact uploaded under the consumer's run ID still names the
original producer and is refused at A1 when offered as the consumer's discovery.
`check-manifest` requires the applied lane, admitted identity and recomputed
payload digest before it accepts the materialized inventory.

## 4. Independent activation switches and dependencies

| Variable | Gates | Default | Needs |
| --- | --- | --- | --- |
| `VERIFY_DISCOVERY_ADMISSION` | `applied.discovery[]`, discovery materialization, the admitted-discovery binding | unset → `0` | a sealed `evidence-discover` receipt per lane from a successful producer run |
| `VERIFY_FAST_REUSE` | `applied.fast`, shard removal, receipt substitution | unset → `0` | the producer's `evidence-test-fast` receipt parts |

They are independent: fast reuse works with discovery admission off (the
canonical inventory is collected fresh and the receipt is compared against it),
and discovery admission works with fast reuse off (the shards still run). Neither
implies the other, and each fails closed on its own.

Both switches require `activation.allowed`. A8 requires execution from the
base worktree and prevents applying a hit when the group changes verifier
bytes. The admission JSON records the group's verifier digest for comparison
with the base policy verifier.

Both share two prerequisites, and both are refusals rather than fallbacks when
they fail: the event must be `merge_group` (a `pull_request` run has no
candidate base to admit against), and `VERIFY_POLICY_REF` must resolve to a
verifier. `prepare` also refuses to derive a source identity unless both parents
are present.

## 5. Fail-closed behavior and fresh fallback

Every failure mode was written to end in "the fresh job runs", and the tests
assert it:

- `admitUpstream` returns a decision document; it does not throw for a miss. A
  lookup, retrieval, parse or verification error becomes a code (`A1`, `A2`,
  `A3`, `A4`, `A7`) with `hit: false`.
- `applied` stays empty unless the hit exists *and* the switch is on. Both
  defaults are the empty case.
- A missing `verify-admission` artifact, a malformed JSON, or an absent
  `--admission` leaves the plan unchanged; every suite runs.
- `discovery-materialize` requires an applied decision and matching payload
  digests. A receipt left behind without its admission leaves discovery fresh.
- `check-manifest` without `--admission` and `lanes.fast < 1` fails; with an
  admission that does not say `applied.fast`, it also fails; and an applied fast
  admission that names no obligations is refused before accounting sees it. A
  skipped job cannot be passed off as a scheduled one, and it cannot be skipped
  without carrying the obligations it would have satisfied.
- An unfetchable producer commit is `A3`; a producer verifier that differs from
  main's is `A2`; a producer run that does not name the candidate is `A1`; a
  files-only discovery is `A4`.

Fresh fallback is not "we re-run if convenient". It is the default state of
every switch, every miss and every error.

## 6. Protection against self-certification by a modified verifier

The workflow checks out the declared base in a separate detached worktree and
runs its CLI with the group checkout as the working directory. The CLI verifies
that its own worktree is the event's base and derives policy and declared
history inputs from that commit. A base without upstream admission leaves the
fresh Full path in place. The non-blocking gate shadow also runs from the base
worktree and can report A2 when the producer's verifier differs from the base.

A8 also compares the group's verifier with the base verifier. A difference
keeps `applied` empty, even when an artifact would otherwise hit. The verifier
comparison enforces the fresh fallback. The separate base worktree establishes
which code makes the decision.

GitHub executes the candidate workflow YAML. As specified in
[engine.md](engine.md#verifier-changes), owner review of verifier changes remains
part of the bootstrap until C3. The required job and population checks remain
in place with both variables unset.

The fast shadow report records `skipped-applied` when an upstream hit removed
the fast shards. It records a mismatch when fresh manifests were expected and
their case multiset differs, including when every expected manifest is absent.

## Evidence in the branch

- Replay of the real merge group `46544054088` (`c079b58b` / `87297227` /
  `6cf95613…`): **HIT**, computation `8b8287bd…` identical to the producer's,
  6 848 entries each side, multiset equal. See [B1 qualification](b1-qualification.md).
- `tools/verify/upstream.test.mjs` — 10 controls over producer lookup, `A1`,
  `A2`, tree mismatch, file-only records and the scheduling decision.
- `tools/harness/evidence.test.mjs` — substitution, exact-membership and
  admitted-discovery controls.
- `tools/verify/discovery.test.mjs` — identity controls for each of the nine
  inputs.
- `tools/verify/workflow-shadow.test.mjs` — the live `A2` refusal, the `A1`
  source contradiction, the missing producer, the unfetchable commit, the
  non-`merge_group` event.
- `tools/verify/activation.test.mjs` drives the Full merge-group classifier,
  base-worktree admission, four-shard matrix, materialization, exact population
  checker and job-level gate. The seven scenarios cover every switch
  combination, corrupted materialization, absent evidence and a changed
  verifier. The combined-switch case uses the GitHub artifact adapter with
  digest-checked ZIPs served by a local HTTP fixture. The discovery-only case
  seals and re-admits the original receipt and rejects it when offered under
  another run.
- The [hosted run at aed1766ae](https://github.com/Biskiq/spatial-sketch-editor/actions/runs/46556439816)
  produced exact-case Heavy discovery (10 files, 101 cases) and all three API
  shards (177 passes, zero skips). This was a Heavy-enabled PR run.

## Dormant merge and live B1 acceptance

The dormant change can use the fresh Full gate with both variables unset.
The existing base has no upstream-admit entry point, so it cannot apply
this PR's evidence in its own merge group.

Live B1 qualification needs a post-merge hosted Full group whose producer and
group use the landed verifier, with exact-case Heavy evidence on the producer.
With the switches unset, inspect the upstream hits and confirm that the fast
shadow comparison equals the four fresh shards. Qualify against the activation
policy epoch required by [the verifier contract](engine.md#verifier-changes).
After owner approval of B1, the first hosted group with fast reuse enabled must
pass the Full population and job checks with the fast shards removed. Discovery
activation follows the [accepted roadmap](slices.md#s2-identities-receipt-store-admission-and-exact-tree-fast-reuse).
The independent complete-population listing still runs.

## Questions the review should answer

1. Can any path mark a lane `applied` without a hit, or a hit without the switch?
2. Can a discovery record be admitted without its producer, or under a verifier
   other than main's?
3. Is every identity input that can change registration actually in the digest?
4. Can a shallow job derive a source head without the parents, or guess one?
5. Can a removed fast job pass the gate without exact files *and* exact case
   multiplicity?
6. Can the expected population ever come from an execution report?
7. Does any error path leave a job unrun without a refusal code?
8. Does each switch work alone, and fail closed alone?
9. Can a candidate change its verifier and still reuse evidence?
10. Is activation still a deliberate, owner-approved repository change?
