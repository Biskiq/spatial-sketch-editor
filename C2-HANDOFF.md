# C2 · Layered craft scattering: hand-off (2026-12-12)

- **Branch:** `feat/c2-craft-surface`
- **PR:** [#575](https://github.com/Biskiq/spatial-sketch-editor/pull/575). It is a draft and is bound to this session.
- **Remote head:** `8595edfdf`.
- **Local head:** `5611d5003`, a WIP commit that is **not pushed**.
- **Review:** the one fresh-context review (Opus, high effort) has finished. Its fix pass is half done and sits in the WIP commit. The brief says no second review.
- **Ground rules:**
  - Write commit messages and the PR body without agent attribution or co-author trailers.
  - Use `npx biome format --write <files>`, not prettier.
  - Run editor vitest groups one at a time.
  - Budgets in `tools/metrics/budgets.json` only shrink.

## State of the pushed PR

The full slice is in place, and these pass locally:

| Check | Result |
| --- | --- |
| `npm run check` | 0 errors |
| `npm run test:arch` | 477/477 |
| project-model vitest | 695/695 |
| Editor groups (render and authoring) | pass |
| `check:docs` | clean |
| C2 browser harness | 6/6 gates on WebGPU and WebGL2 |

- **Main merged:** Scene is at v23 from main; Resources is at v10 from this branch.
- **Not run locally:** API `save-units.test.mjs` needs Postgres. CI runs it.
- **Evidence and limits:** `apps/editor/tests/e2e/c2-qualification/README.md`.
- **CI:** it hasn't been triggered yet. There is no `verify` label and the PR is still a draft.

## Review findings and fix status

| # | Finding | Status in WIP `5611d5003` |
| --- | --- | --- |
| 1 | The Artwork gate cannot fail. Its Artwork is hand-built and out of view, and there is no evidence for cutout or linked Glow. | **Partly done.** New test `tests/lib/render/materials/craft-preservation.test.ts` takes the key of every catalogue Finish through `sceneFinishFor` (× 2 geometries × 3 treatments) and compares it against a snapshot from main. **The snapshot does not exist yet, so this test fails until it is generated (step 1 below).** A second test checks linked Glow on a craft surface. That test found a **real bug, now fixed**: `createFinishMaterial` returned craft materials before `applyLinkedEmission`, so a new craft surface with a linked Glow started dark (`finish-sampling.ts`). |
| 2 | Cloth raster turns isotropic when the weave is filtered at distance. | **Code done, not measured.** `clothLobeTsl` in `craft-surface-tsl.ts` gives the single raster lobe the slope second moments of the two crossed yarn lobes. The harness mirror matches it (`clothLobe` in `qualification.ts`). The harness adds a `textile-distant` parity case (12.5 mm pixels against a 1.6 mm pitch). It also adds albedo rows `textile-distant` and `textile-distant-single-lobe`; the latter is the rejected mapping, kept as evidence. |
| 3 | The "pdf matches `craftBsdfPdf` < 1e-12" evidence is tautological, and χ²/mass sampling covers only coated ceramic. | **Not started.** |
| 4 | The textile highlight is widened along the yarn instead of across it. | **Done.** The textile specimen's anisotropy goes from 0.6 to −0.6 (`packages/project-model/src/materials/craft-surface.ts`). Specimens are not persisted fixtures. |
| 5 | Every craft material compiles r187's anisotropic path. | **Done.** `anisotropyNode` is set only when `plan.anisotropy !== 0`, and `setupVariants` skips the frame when it is unset. Cost numbers need re-measuring. |

The project-model material tests (144/144) and `craft-surface-render.test.ts` pass on the WIP commit. Nothing else has been re-run since the WIP changes.

## Remaining steps

1. **Generate main's key snapshot** for `craft-preservation.test.ts`.
   - Create a worktree of `origin/main` inside the repo.
   - In it, symlink `node_modules/@portfolio/*` to the worktree's own `packages/*` and to `apps/editor`.
   - Run `npx svelte-kit sync` in the worktree's `apps/editor`. The first attempt failed for lack of `.svelte-kit/tsconfig.json`.
   - Copy the test in, changing its `material-key` import to `material-descriptor`.
   - Run it with `C2_WRITE_KEYS=1`.
   - Copy `__fixtures__/c2-preserved-keys.json` back and remove the worktree.
   - Run the test on the branch. Any mismatch is a real regression to investigate, not something to re-snapshot.
2. **Finding 3:** in `packages/project-model/tests/materials/craft-bsdf.test.ts`, extend the χ² and mass loop to brass (swap), textile (cloth + sheen) and a coated metal, at θ 0.3 and 1.25. The reviewer's probe measured χ² 67.8–76.7. Relabel the pdf 1e-12 line in the C2 README as a consistency check rather than evidence.
3. **Re-run the harness** with `cd apps/editor && node tests/e2e/c2-qualification/run.mjs tests/e2e/c2-qualification/evidence`.
   - Add `textile-distant` to the `proceduralParity` gate.
   - Gate `textile-distant` against physical, as `uncoatedAlbedoBoundary` does, but only if the measured result supports it. Do not loosen any existing gate.
   - Update README §2, §3, §5 (cost), the "Cloth raster" limit, and the rejected hypotheses with the single-lobe numbers.
   - Update the Artwork bullet to cite the preservation test.
4. **Re-verify:**
   - `npm run check` and `npm run test:arch` (budgets: `craft-surface-tsl.ts` and `finish-sampling.ts` grew).
   - The editor render/materials, resources, skylight and diffuse groups.
   - project-model vitest.
   - Biome on the changed files.
5. **Rewrite the WIP commit** with a proper message (no trailers), push, and update the PR body (textile sign, cloth lobe, Glow fix).
6. **Closeout:** mark the PR ready or apply `verify`, wait for the required checks on the final head, and link the passing run in a PR comment.
