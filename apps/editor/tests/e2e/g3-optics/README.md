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
| Pixel whose centre ray meets a qualified solid, a thin sheet, or a sharp metal (metalness ≥ 0.5, roughness ≤ 0.5) | G3 view tile: complete path radiance replaces raster + D1 + PMREM |
| Every other pixel | Raster direct + D1 retained diffuse, unchanged |
| Diffuse continuation inside a G3 path | D1's settled radiance B/π (closure) when D1's reflectance matches the tile's shading; otherwise traced and labelled `closure-unavailable` / `closure-reflectance-mismatch` |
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

## Measured at the installed configuration

Packaged Playwright Chromium (HeadlessChrome 153) on this macOS laptop, with
8 logical cores. The worker is single-threaded. Evidence is in
`evidence/qualification.json`.

**Convergence (WebGPU page, production worker).** Furnace: a rotated box and a
dispersive torus (Cauchy A = 1.5, B = 0.008 µm²) in a uniform sky. 96×64 tile,
731 owned pixels. Error is relative to the exact L.

| spp | bias | RMSE | cumulative ms |
| ---: | ---: | ---: | ---: |
| 1 | +2.2 % | 1.50 | 38 |
| 4 | −0.29 % | 0.29 | 78 |
| 16 | −0.18 % | 0.088 | 220 |
| 64 | −0.02 % | 0.044 | 835 |
| 256 | −0.08 % | 0.024 | 3123 |

The first pass arrives at about 110 ms. RMSE falls as about 1/√spp. The large
per-sample spread at low spp comes from the dispersive pixels: one sampled
wavelength projects to signed RGB.

**Composite (both backends).** 192×128 tile, 64 spp, 2942 owned pixels.

| | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Tile ownership vs raster silhouette (mismatched pixels) | 0 | 0 |
| Owned pixel vs tile radiance (max rel.) | 9.7e-4 (half float) | 9.6e-4 |
| Unowned pixel vs raster-only (max abs.) | 0 | 0 |
| Tile settle (worker ms) | ≈3.9 s | ≈4.3 s |
| Frame (CPU submit, ms) without / with overlay | 0.14 / 0.17 | 0.35 / 0.58 |
| Overlay texture | 196 608 B | 196 608 B |
| Worker tile buffer | 1 032 192 B | 1 032 192 B |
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
