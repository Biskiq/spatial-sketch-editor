# T2 P2 — Creator workflow and inspection acceptance

Branch `t2-p2-creator-workflow-inspection`, based on `origin/main` at `50ee53ffc`,
in `worktrees/t2-p2-creator-workflow-inspection`. This evidence covers the P2
review corrections; it does not add P3 work.

## Review corrections

- **Locality and architecture budgets.** The Material editor and Library Detail
  now share the one `createFinishWorldSampler` already owned by the route, instead
  of constructing an identical second sampler. Canvas painting and inspection
  request derivation moved to `finish-inspection-paint.ts` and
  `finish-inspection-request.ts`; `FinishInspectionView.svelte` is 598 lines.
  `tools/metrics/budgets.json` moves only reviewed baselines, lowers
  `WorldToolbar` to 787, and records one new reviewed file budget
  (`LightCardFields.svelte`, 628) so `filesOver600` is 127 instead of an
  unreviewed 128. The hotspot baseline records the final `workspace-host`
  measurement (1018 lines, 319 arrows) after the sampler reuse, plus the
  deliberately reviewed `finish-library` (911 lines, 24 functions) and
  `stage-viewport` (47 lines, 14 arrows) growth.
- **Finite Import Retry.** A finite sample's Retry now increments a local
  `retryVersion`; only that view's effect reruns. Its previous controller is
  aborted and the failed image reads are retried through a fresh preview scope.
  The sibling finite view is not signalled, restarted or released. The live
  Library path keeps the existing `tiles.retry()` recovery. The regression
  `retries one finite slot without restarting its sibling` asserts the first
  slot's re-request and aborted controller while the sibling keeps its original
  call and un-aborted signal.
- **Compare identity.** `viewKey` now starts with the Finish picture service's
  Canvas generation (`tiles?.epoch`). A recovered Canvas therefore makes split
  Compare re-pair the original and current frames instead of keeping a frame
  captured from the previous renderer. The regression
  `re-pairs Compare when the Canvas generation changes` advances the epoch and
  asserts a new original request, the previous subscription stopped, and the
  Comparing state.
- **Coarse-pointer hit areas.** Switch buttons, colour swatches, segmented
  controls, material-map View links, the Show influence row, Import preview
  controls and the Retry link now have actual 44 px hit boxes under
  `(pointer: coarse)`. Visual tracks remain 36 × 20 px where the compact control
  would be wrong at full size. Measurements below come from the live 820 × 1180
  emulated coarse viewport, not from CSS inspection.
- **Generator reproducibility.** `apps/editor/scripts/generate-material-thumbnails.mjs`
  captures twice in separate page loads and compares bytes before writing. The
  final run wrote all 21 engineering reference derivatives and left
  `apps/editor/static/material-thumbnails` and
  `apps/editor/src/lib/content/material-thumbnails.json` unchanged.

## Verification

Run from the worktree root unless noted.

| Check | Command | Result |
| --- | --- | --- |
| Focused regressions | `cd apps/editor && npx vitest run tests/lib/authoring/stage/head-drafting-config.test.ts tests/lib/authoring/library/finish-inspection-view.test.ts tests/lib/render/materials/inspection-host-sources.test.ts` | 30 pass across 3 files |
| Fast suite | `npm run test:fast -- --maxWorkers=4` | 594 files, 6795 tests pass; 319 s |
| Architecture | `npm run test:arch` | 460 tests pass across 16 files |
| Editor types | `npm run check` | 0 errors, 6 pre-existing warnings in 4 files; the `perf/sl-family/vite.config.ts` config-load notice is pre-existing |
| Locality budgets | `npx vite-node tools/metrics/metrics.ts --check` | `locality budgets: ok` |
| Thumbnail generator | `node apps/editor/scripts/generate-material-thumbnails.mjs` | exit 0, `21 engineering reference derivatives written`, no tracked diff |

The local fast run used four workers because the default local worker count
oversubscribed this machine and produced timeout-only failures. The suite is
green at four workers; CI remains the authority for the sharded run.

## Signed-in browser evidence

Captured on 29 November 2026 against the isolated worktree dev stack
(`http://localhost:5173`, system Chrome through Playwright with WebGPU enabled),
using the disposable local QA account and the dedicated project
`15b345df-d155-47fb-a076-2d876f6f2bcd`. No production credentials were used.

### 1440 × 900

- `1440-light-card.png` — the Light Card with the compact switch and colour
  control; Brightness White/Colour stays legible.
- `1440-studio-save-actions.png` — Object Studio's subject-actions panel contains
  exactly one Save to My Objects control (count 1; 246 × 21 on desktop).
- `1440-studio-finish-menu.png` — the whole-Form Finish `⋯` menu.
- `1440-import-two-slots.png` — both finite samples settled; each
  `[data-library-inspect]` reports `data-inspect-state="ready"` and
  `aria-busy="false"`.

### 1024 × 768

- `1024-material-editor.png` — the Material editor sheet over the open Index,
  with the live pack preview at `data-inspect-state="ready"`.

### 820 × 1180, `(pointer: coarse)` true

Measured from rendered boxes in the running page:

| Control | Actual hit box |
| --- | --- |
| Light Shadow switch | 44 × 44 |
| Light colour swatch | 44 × 44; `elementFromPoint` 21 px left and 21 px above the centre both hit the button |
| Light White/Colour segments | 67.3 × 46 and 70.3 × 46 |
| Show influence row | label 264 × 44; a press near its lower edge hits the label |
| Material editor map switches (4) | 44 × 44 each |
| Material editor Natural/Stained/Painted | 53.8 × 44, 55.8 × 44, 54.8 × 44 |
| Material map View links (3) | 44 × 44 each |
| Import shape/light segments (both previews) | minimum 44 × 44 |

Screenshots:

- `820-light-card.png` — the compact Light Card with the 44 px targets.
- `820-viewing-panel.png` — the Viewing sheet with the Show influence row.
- `820-material-editor.png` — the Material editor over the Index.
- `820-import-two-slots.png` — Import at the top of the sheet.
- `820-import-previews.png` — the same Import sheet scrolled to the settled
  normal-test preview; both previews report `ready`.

## Exit coverage and limitations

Covered by the focused tests and the fast suite:

- finite Import Retry re-requests only its own slot and leaves its sibling's
  signal alone; the host's existing retry test still reads a failed draft image
  again;
- Canvas-generation changes invalidate split Compare's cached original and
  restart the pair, while material, geometry, lighting and World-sample changes
  keep their existing pairing behavior;
- the Show influence preference is labelled and calls its own writer, and the
  reduced-motion handler is selected by its dedicated control;
- the Material editor and Light Card still render and save through their
  existing owners; the Save action is present once in Studio's subject actions.

Limitations:

- A real `texture-budget` refusal was not forced in the signed-in browser.
  Retry is covered by the component regression above; the browser evidence
  verifies both finite previews reach `ready`, not a failure-then-retry sequence.
- The Studio Save action was confirmed reachable and unique in this pass, not
  clicked again; its POST/My Objects behavior was already exercised in the P2
  acceptance run.
- Browser screenshots are visual evidence for layout and control boxes; they do
  not replace the 6795-test fast suite or the 460 architecture tests.
