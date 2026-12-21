# CI infrastructure and external dependencies

What CI downloads, how the service image is mirrored, and how to read an infrastructure failure.
Lanes and routing are in the [verification contract](../apps/editor/tests/README.md#lanes); the
workflows are [ci.yml](../.github/workflows/ci.yml) and
[mirror-ci-images.yml](../.github/workflows/mirror-ci-images.yml).

## Reading a failed run

Steps named `infra: ...` only prepare a job. When the merge gate fails, its **Explain failed jobs**
step lists each failed job in the run summary as one of:

| Verdict | Meaning | Do |
| --- | --- | --- |
| Infrastructure or setup failure | A preparation step, the runner or a service container failed. No check in that job ran to a verdict. | Read the step. Re-run the failed jobs or requeue if it was transient; a lockfile mismatch in `npm ci` also lands here and is not. |
| Cancelled | Job timeout, fail-fast after another shard failed, or a superseded run. | Look at the other failures first. |
| Verification failure | A build, check or test failed. | Fix it. Requeuing is not a fix. |

The report cannot change the gate's result. An unrecognised step counts as verification, so a new
step is never excused by default.

## Postgres image mirror

The `api` and `nightly` jobs pull Postgres from
`ghcr.io/biskiq/spatial-sketch-editor/postgres` by digest, signed in with the job's own
`GITHUB_TOKEN` (`packages: read`). The upstream registry is contacted only when a new digest is
mirrored. Before this, an anonymous ECR Public pull was rate-limited and failed PR #639's merge group
([run 50894661000](https://github.com/Biskiq/spatial-sketch-editor/actions/runs/50894661000)) before
any test ran.

[`image-mirrors.json`](../tools/ci/image-mirrors.json) declares the digest and its upstreams.
[`mirror-images.mjs`](../tools/ci/mirror-images.mjs) copies the whole upstream index with digests
preserved, then reads it back and checks its hash.

- **Provenance.** The digest in the workflow *is* the upstream digest of the Docker Official Image,
  so anyone can compare the two. Docker's own build attestations are part of the index and are copied
  with it. The workflow run records which upstream supplied the bytes.
- **Permissions.** Only the mirror job has `packages: write`. It runs on pushes to this repository's
  branches, never for forks. CI pulls by digest, so a branch that pushes another image cannot change
  what `main` runs.
- **Tags.** Each digest gets its own tag, `<version>-<first 12 digits>`. Tags never move.

### Update the image

1. Read the current upstream digest and version:

   ```sh
   docker buildx imagetools inspect public.ecr.aws/docker/library/postgres:16 | head -20
   ```

2. On a branch, set `version` and `digest` in `tools/ci/image-mirrors.json`, and the digest and
   version comment in both `image:` entries of `ci.yml`. `npm run test:harness` fails if they differ.
3. Push and open the pull request as a draft. The push runs **Mirror CI images**. Wait for it to
   pass, then mark the pull request ready; drafts do not run the API lane.

Postgres does not update itself: review the digest when a 16.x minor or security release ships.
Keep old package versions while any open branch still names their digest.

### Owner settings

No owner action is required: the workflow token created the package and can read it. The package is
private, which has two consequences an organization owner can change in the package settings:

- Pulling it outside Actions needs a token with `read:packages`.
- A pull request from a fork has not been tested against it. If one cannot pull, make the package
  public; its content is the public upstream image.

The repository must keep write access under **Manage Actions access**, or mirroring fails at the push.

To repair a deleted or damaged mirror, run **Mirror CI images** from the Actions tab.

## Remaining external dependencies

| Dependency | Used by | Protection | If it is down |
| --- | --- | --- | --- |
| GitHub Actions, Git and GHCR | every job | runner retries pulls and action downloads; `retry.sh` gives raw `git fetch` three attempts | CI stops. GHCR has no fallback registry. |
| Actions cache | npm and Playwright caches | a miss or outage falls back to downloading | slower, with more registry traffic |
| `registry.npmjs.org` | installs that miss the cache | lockfile integrity; npm retries each request four times | jobs with a cold cache fail |
| `cdn.playwright.dev` | `fast` and `nightly`, on a cache miss | revision fixed by the lockfile; Playwright retries | those jobs fail in an `infra:` step |
| `ubuntu-24.04` runner image | every job | OS release is fixed; the image itself updates weekly | not applicable |
| ECR Public, Docker Hub | the mirror workflow only | same digest from either; bounded retries | image updates wait; CI is unaffected |

Limits that follow from GitHub's design:

- Merge-group and pull-request runs can read only their own caches and those of `main`. Only
  runs on `main` fill those (`nightly`, or a manual dispatch), so after a lockfile change merge groups
  download packages until the next nightly passes.
- Node is `22`, resolved from the runner image without a download. An exact version would add a
  network dependency whenever the runner image moved past it.
- Actions are pinned to commits, so they no longer update by themselves. To update one, change the
  commit and its version comment together. The pinned v4 actions target Node 20, which GitHub reports
  as deprecated and already runs on Node 24.
- Hosted runner speed varies; see the
  [merge-queue reliability record](./qa/ci-merge-queue-reliability/README.md).

Local development still pulls `postgres:16-alpine` and SeaweedFS from Docker Hub
([local development](./local-development.md)); CI does not use them.
