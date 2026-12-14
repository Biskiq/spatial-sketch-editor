# P7 thin-pane optical probe — result and decision

**Decision: `pbr-thin-pane/v1` is NOT admitted.** P7 ships cutout and Glow only,
with the existing opaque frame/mat. `THIN_PANE_ADMITTED` stays `false`, the
profile stays out of every persisted and user-facing union, and the reader keeps
refusing `pbr-thin-pane/v1` as `unknown-profile`. No substitute effect, pass or
second renderer was added.

## What was measured

`run.mjs` bundles `probe-entry.ts` and runs it in the packaged Chromium on the
**WebGPU** backend and the forced **WebGL2** backend of the same r187 unified
renderer the editor uses. The scene is one front-facing planar dielectric pane
(`MeshPhysicalNodeMaterial`, `transmission = 1`, `ior = 1.5`, `roughness = 0.02`,
`thickness = 0`, `side = FrontSide`) in front of unlit Artwork patches, with the
approved key light for the specular response. The pane is the only transmissive
draw; two overlapping panes are recorded as unsupported and were not measured.

For three view positions (pan −0.2, 0, +0.2 m) the probe renders the frame with
the pane hidden and shown, then reports:

- per-patch CIEDE2000 for the two behind-pane patches;
- the 99th percentile CIEDE2000 over the whole frame, which excludes the
  brightest 1% of changed pixels (the specular highlight field);
- the render-call delta as the extra background pass (the Artwork draw counter
  is retained as a second witness).

## Result (Chromium, 256×256, 2026-12-03)

| Backend | behind-pane patch ΔE00 | outside-specular p99 ΔE00 | extra background passes | verdict |
| --- | --- | --- | --- | --- |
| WebGPU | 0.35 / 0.51 | 1.77 (centre), 3.80 (panned ±0.2 m) | 1 | **fail** (p99 > 3 when panned) |
| WebGL2 | 59.5 / 65.3 | 65.3 | 1 | **fail** (pane frame is black: no transmission sample) |

The WebGL2 lane is the decisive failure: the pane-covered frame reads
`(0, 0, 0)` at every sampled patch, i.e. the WebGL2 backend does not produce the
transmission composite for this material, so the pane occludes the Artwork
instead of transmitting it. The WebGPU lane keeps the behind-pane patches within
ΔE00 ≤ 0.51 but exceeds the approved 3.0 bound away from the centre once the view
pans, which is the approved ordering/fidelity condition.

Both backends draw exactly one extra background pass per view, so the
transmission-pass bound (≤ 1) is met; the failure is fidelity on both lanes and
absence of transmission on WebGL2.

## Why this is the approved outcome

The approved plan admits the profile only on a **matched probe on both
backends** meeting behind-pane ΔE00 ≤ 3 outside specular, stable order while
panning and at most one transmission pass. This probe fails those conditions, so
the plan's own fallback applies: ship cutout and Glow, keep the existing opaque
frame/mat, and admit no thin glass. A future P8+ candidate can re-run this probe
after the renderer path is corrected; the harness is retained for that purpose.

## Reproduce

```sh
cd apps/editor/tests/e2e/p7-thin-pane
node run.mjs   # prints one JSON result per backend; exits 0 only if both pass
```

## Superseded by the G2 production qualification

The G2 stage (`../g2-optics/`) draws the pane through the existing World pass
with one resolved background and a Fresnel-weighted reflected view. On the
production bindings (Chromium 153, WebGPU/Metal and forced WebGL2) both original
failures are resolved: the behind-pane patches are within ΔE00 1.69 outside
specular on **both** backends at pans −0.2 / 0 / +0.2, including WebGL2, and the
pane still adds exactly one background pass. See `../g2-optics/README.md` and
`../g2-optics/evidence/qualification.json` for the measured run, limits and
remaining obligations. This P7 harness and its report are retained as history.
