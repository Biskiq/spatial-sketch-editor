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

Discovery materialization has its own binding, and it keeps provenance. A
materialized file carries no single execution head (it was admitted across
commits), so it carries `admitted.identity`, the payload/files digests, and the
**original producer**; re-sealing it in `discover` preserves that producer
instead of relabelling the listing as this run's (`readDiscoveryFile` and
`sealDiscovery` take the payload's producer over the local one).
`check-manifest` refuses the file unless the admission record names the same
identity, marks that lane applied, and the recomputed payload digest matches. A
hand-written "admitted" file is not evidence, and a reused inventory never
claims to have been collected by the run that consumed it.

## 4. Independent activation switches and dependencies

| Variable | Gates | Default | Needs |
| --- | --- | --- | --- |
| `VERIFY_DISCOVERY_ADMISSION` | `applied.discovery[]`, discovery materialization, the admitted-discovery binding | unset → `0` | a sealed `evidence-discover` receipt per lane from a successful producer run |
| `VERIFY_FAST_REUSE` | `applied.fast`, shard removal, receipt substitution | unset → `0` | the producer's `evidence-test-fast` receipt parts |

They are independent: fast reuse works with discovery admission off (the
canonical inventory is collected fresh and the receipt is compared against it),
and discovery admission works with fast reuse off (the shards still run). Neither
implies the other, and each fails closed on its own.

Both are gated by `activation.allowed` as well. A switch says *what* may be
reused; `A8` says *whether this process may reuse anything at all*. With either
switch on but the admitting verifier not equal to the policy verifier, `applied`
stays empty and the recorded decision is still visible in the admission JSON.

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
- `discovery-materialize` with nothing admitted writes nothing, so `discover`
  lists fresh.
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

The admitting verifier is main's, not the candidate's. `commandAdmit` resolves
`policy().verifier` at `VERIFY_POLICY_REF` — the merge group's base sha — and
`verifierAt` reads the workflow blob, the harness tree and the engine tree from
*that* commit's objects. The producer's verifier is read from the producer's own
execution commit. `A2` refuses unless the two digests are identical, so:

- a PR that changes `tools/verify` produces receipts under its own verifier
  digest, which differs from main's, and **cannot reuse its own evidence** — it
  falls back to fresh execution;
- a receipt cannot be relabelled: the digest covers the verifier blobs, and the
  execution tree and verifier are recomputed rather than read;
- the removed job's receipt must be under the plan's admitted verifier, which is
  main's digest — the same rule, applied again at the gate;
- a producer run is admitted only if it is a successful `merge-gate` run for the
  candidate source head, and never a fork.

**Two boundaries, not one.** They are different requirements and the review
should keep them separate.

- The *dormant merge boundary* is `A2`: a merge group settles admission against
  main's verifier, so a branch that changes `tools/verify` produces evidence
  under a different digest and simply gets no hit. This is why this branch cannot
  show a live hit before it lands, and why that absence is correct rather than a
  defect.
- The *activation boundary* is `A8`. Before `admit` may set `applied`, it
  resolves the verifier of the tree it is actually running (`HEAD`) and requires
  it to equal the policy verifier. A branch that changes the verifier therefore
  cannot activate: its own prepare job runs its own modified verifier, `A8`
  fails, and every job runs fresh. `A2` alone would not catch a forged producer
  receipt; `A8` refuses to act on one in the first place.

`A8` is recorded in `identities.runningVerifierDigest` and
`activation: {allowed, code, reason}`, so the refusal is auditable rather than
implicit.

**The residual, stated plainly.** The admitting code executes from the candidate
checkout. A candidate that rewrites `tools/verify` to fabricate a digest equal to
main's would defeat `A2` and `A8` — neither can cryptographically separate the
verifier from the tree it runs in. What makes that a bad trade is that such a
change is exactly what the digest covers, it is visible in the diff, and it
widens the lane obligations. This is the reason the switches stay off, the
reason this review is independent, and the reason activation requires the
owner's explicit approval rather than a passing CI run. The claim is *a changed
verifier cannot silently reuse main's evidence, and cannot activate itself*; it
is not *a malicious verifier cannot lie about itself*.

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
- `tools/verify/activation.test.mjs` — the end-to-end control. It builds a clean
  temporary checkout with an empty evidence directory, seals the producer's
  artifacts from that checkout's own git objects, then drives `verify admit`,
  `harness/matrix`, `verify discovery-materialize` and `harness/check-manifest`
  for every switch state: off/off, discovery only, fast only, both, a corrupted
  materialized payload, missing artifacts, and a candidate that changes the
  verifier. It proves the resulting plan (which shards run) and the gate
  (exact population, payload binding, obligations, fallbacks).
- `node tools/verify/cli.mjs manifest-check`, `npm run test:harness` (147 pass,
  0 fail, 1 skipped), `npx biome ci .` (0 errors).

## What this does not claim

- No live hit has run end to end in a merge group. Any group for this branch has
  main's previous verifier as its base, so `A2` refuses by design; the first live
  comparison is the first group after this lands. The end-to-end control is a
  real CLI chain in a temporary checkout, which is stronger than a unit fixture
  and weaker than a hosted run.
- No heavy-lane hosted payload exists (the producer was Lean).
- The complete-population listing is still collected; only per-lane case listings
  are reusable.
- No shard-count change, no selective domain gating, no PR3 work.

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
