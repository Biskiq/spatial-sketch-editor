# G3 · general specular chains and solid transmission

Qualification for G3 of `docs/plans/t2-light-and-form/directional-optics.md`.
Two layers are involved:

- **Witnesses (fast, node).** The production path integrator runs over the
  production V1 capture and `OpticalScene` admission, against independent
  double-precision references. See `tests/lib/render/transport/`.
- **Browser probe (this folder).** It exercises the production consumers on both
  product backends: the optical worker (`optics/scene.worker.ts`, bundled and
  served at the URL the client resolves), its protocol and transfers, the trace
  host, the shading adapter, `createG3Stage` and its overlay, drawn by
  `WebGPURenderer` on WebGPU and on forced WebGL2.

```bash
node tests/e2e/g3-optics/run.mjs tests/e2e/g3-optics/evidence/qualification.json
```

## Ownership: one producer per pixel

| Contribution | Producer |
| --- | --- |
| Pixel whose 2×2 sub-pixel probe meets a qualified solid, a thin sheet, or a sharp metal (metalness ≥ 0.5, roughness ≤ 0.5) | G3 view tile: complete path radiance replaces raster + D1 + PMREM via premultiplied-alpha compositing |
| Every other pixel (and any uncertain primary probe) | Raster direct + D1 retained diffuse, unchanged; refused solids fall back to safe opaque presentation |
| Diffuse continuation inside a G3 path | D1's settled radiance B/π (closure) for the diffuse lobe alone when D1's reflectance matches the tile's shading, while remaining specular/coat/sheen lobes continue; otherwise traced and labelled `closure-unavailable` / `closure-reflectance-mismatch` |
| Light focused through glass onto a diffuse receiver | G4. G3 counts NEE through dielectrics as `caustic-omitted` and never adds it |
| Thin pane on a straight segment | G2's `T_sheet`. G3 traverses a sheet as a sheet, not as a solid |
| Navigation (camera moving) | G2 mirror / LF3 / r187 physical transmission (`solid-navigation-approximate`). The tile is hidden and its job aborted |

The overlay is drawn last in the World pass, before tone mapping, and is gated
per draw to the main camera only, so G2's secondary views, LF3 capture and
shadow passes never see it.

## Witness set (`tests/lib/render/transport/`)

| Exit item | Test | Reference |
| --- | --- | --- |
| Slab at normal incidence (incoherent multi-bounce Fresnel + Beer); Snell lateral offset | `g3-witnesses` | closed-form slab, ray geometry |
| Critical angle / TIR | `g3-witnesses` | `asin(1/n)` |
| Two mirrors (off-camera chain) | `g3-witnesses` | `F0²·L` |
| Equal front depth, two thicknesses (plate vs stepped slab) | `g3-media` absorption | `exp(−σa d)`, 1e-6 |
| Closed glass furnace, 3 views | `g3-media` | `L` (energy conservation) |
| Concave closed glass (torus, re-entry) | `g3-media` | `L` |
| Nested air pocket; water inside glass | `g3-media` | `L`, stack order |
| Rough glass | `g3-media` | `0.85 L < mean ≤ L` (single-scatter loss) |
| GGX rough-lobe integration | `g3-media` rough metal | 400×800 midpoint quadrature, 4σ |
| Prism dispersion order | `g3-media` | independent 2-D Snell, blue > 2·red at the blue strip and vice versa |
| Progressive spectral stratification | `g3-media` | every 2ᵏ prefix covers 2ᵏ bins |
| Unclosed import | `g3-media` | `solid-open` refusal; hit `uncertain` |
| Shadow segment through a solid | `g3-media` | `refracted-path-required` refusal |
| D1 closure exclusivity | `g3-media` | mirror → wall equals B exactly; zero traced indirect |
| Ownership mask, cumulative passes, determinism, cancel, supersede, obsolete epoch, closure labels | `g3-host` | exact |
| Camera-motion restart, stale tile after Undo, D1 serial change, no D1, dispose | `g3-host` (stage) | exact |
| Thin-sheet MIS provenance, rough-dielectric exit MIS, grazing NEE unbiasedness, D1 diffuse-only closure with glossy specular, opaque dielectric & C2 clearcoat energy conservation, zero-transmittance Beer robustness, winding-number pocket containment, identical/touching solid refusal, stage pause/material-edit/superseded/renderer-swap/refused-fallback/non-geo withholding | `g3-adversarial` | emissive controls, analytic, exact |

## Measured at the installed configuration

Packaged Playwright Chromium (HeadlessChrome 153) on this macOS laptop, with
8 logical cores. The worker is single-threaded. Evidence is in
`evidence/qualification.json`.

**Convergence (WebGPU page, production worker).** Furnace: a rotated box and a
dispersive torus (Cauchy A = 1.5, B = 0.008 µm²) in a uniform sky. 96×64 tile,
790 owned pixels (2×2 stratified probe). Error is relative to the exact L.

| spp | bias | RMSE | cumulative ms |
| ---: | ---: | ---: | ---: |
| 1 | +1.74 % | 1.47 | 98 |
| 4 | −0.63 % | 0.30 | 164 |
| 16 | −0.42 % | 0.099 | 469 |
| 64 | −0.15 % | 0.051 | 1619 |
| 256 | −0.19 % | 0.028 | 4637 |

The first pass arrives at about 267 ms. RMSE falls as about 1/√spp. The large
per-sample spread at low spp comes from the dispersive pixels: one sampled
wavelength projects to signed RGB.

**Composite (both backends).** 192×128 tile, 64 spp, 3042 owned pixels, with real
D1 worker solve + G3 closure and 640×420 (>480 px capped-res) premultiplied
upsampling check.

| | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Tile ownership vs raster silhouette (1-px 2×2 boundary band) | 100 / 3042 | 100 / 3042 |
| Owned pixel vs tile radiance (max rel.) | 9.5e-4 (half float) | 9.6e-4 |
| Unowned pixel vs raster-only (max abs.) | 0 | 0 |
| Real D1 closure hits in worker | 129 911 | 130 145 |
| Secondary camera (capture) isolation error | 0 | 0 |
| 640×420 capped upsample furnace range (target 1.500) | 1.499–1.500 | 1.499–1.500 |
| Tile settle (worker ms) | ≈4.5 s | ≈4.0 s |
| Frame (CPU submit, ms) without / with overlay | 0.13 / 0.13 | 0.37 / 0.55 |
| Overlay texture | 196 608 B | 196 608 B |
| Worker tile buffer | 1 130 496 B | 1 130 496 B |
| Motion hides + aborts; restarts at rest; Undo hides; recovers; no D1 → no tile | ✓ | ✓ |

The WebGL readback is bottom-up and the WebGPU readback is top-down. The probe
derives the row order from the raster's own coverage and does not assume it.

## Labelled, not qualified

- `solid-navigation-approximate`: r187 transmission while navigating. The
  object-local exit-geometry table is not built.
- `caustic-omitted`: G4's class.
- `shading-normal-leak`: a smooth-shaded vertex whose shading normal faces away
  from the arrival side. It is counted, and the furnace gate keeps it below 0.5 %
  of paths.
- `path-truncated` (depth 48 / 4e6 triangle tests), `uncertain-paths`,
  `solid-stack-mismatch`.
