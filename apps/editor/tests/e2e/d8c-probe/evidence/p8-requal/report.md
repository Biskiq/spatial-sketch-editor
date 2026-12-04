# P8 D8 Optical Requalification Report

Executed 208 scenarios across `webgpu` and `webgl2` in both `salon` and `gallery` Worlds using the production `WorldReflectionScope` (P5 PMREM reflection environment), production P6 draw-role manifest (no `shadowNear` override or `bodyShadow=0` override), and production `fixtureGlow` + `SceneCluster` pairing on shipped assets (`source=shipped`). All 208 scenarios reached `status: ready`, `stable: true/1`, with `0` errors. Full per-scenario data is recorded in [summary.json](./summary.json).

## Candidate Verdicts

### 1. Modern Ceiling Lamp 01 (`fixture-modern-ceiling-lamp-01`, `source=shipped`, `fixtureGlow`) — **ADMITTED**
- **Luminance ordering (`room`, WebGPU / WebGL2)**:
  - Salon: `0.0257` (`off`) `< 0.2155` (`0.5×`) `< 0.3094` (`1×`) `< 0.4508` (`2×`) (WebGL2: `0.0257 < 0.2154 < 0.3093 < 0.4506`)
  - Gallery: `0.2250` (`off`) `< 0.4370` (`0.5×`) `< 0.5459` (`1×`) `< 0.6911` (`2×`) (WebGL2: `0.2246 < 0.4368 < 0.5456 < 0.6908`)
- **Globe > Ceiling (`close @ 1×`)**:
  - Salon: `0.3172 > 0.1010` (WebGL2: `0.3172 > 0.1009`)
  - Gallery: `0.5164 > 0.3271` (WebGL2: `0.5162 > 0.3271`)
- **Clipping (`close @ 1×`)**: `fixWhite = 0` on both Worlds and both backends.
- **Receiver `ΔL` (`room @ 1× - off`)**: `+0.01037` Salon (`+0.01035` WebGL2), `+0.01417` Gallery (`+0.01415` WebGL2).
- **Production `fixtureGlow` & P6 Draw Roles**: `modern_ceiling_lamp_01_glass` (primitive `0`, `castShadow: false`) emits `a08566` (`emissiveIntensity: 1`) when on and `000000` when off; `modern_ceiling_lamp_01` shade/canopy (`000000`, `castShadow: true`) does not emit.

### 2. Industrial Wall Sconce (`sconce-p8`, `variant=p8prod`, `WorldReflectionScope`) — **DEFERRED (Excluded from Catalogue)**
- Connecting `WorldReflectionScope` eliminated the dark-metal artifact (`crushed = 0.000`; Salon `off fix = 0.0919`, Gallery `off fix = 0.1910`; brass and shade reflections visually verified in `png/p8-sconce-point-x1-salon-close__webgpu.png` and `png/p8-sconce-spot-x1-salon-close__webgpu.png`).
- Under the production P6 shadow-role path without diagnostic `shadowNear` overrides, the candidate still **FAILS** D8 optical qualification:
  - **Point `1×` wall clipping**: `wallWhite = 0.2226` (22.3% clipped white on the mounting wall in Salon, WebGPU & WebGL2) and `0.3542` (35.4% clipped white in Gallery, WebGPU & WebGL2).
  - **Spot `1×` flat fixture luminance**: `fix = 0.0919` (`off = 0.0919`) in Salon and `0.1910` (`off = 0.1910`) in Gallery, failing the `Off < 0.5× < 1× < 2×` luminance ordering gate because the downward Spot beam misses the sconce's own shade/bulb.

### 3. Original Controls (`Hanging Industrial Lamp`, `Lantern Chandelier 01`, `source=shipped`, `fixtureGlow`) — **PRESERVED & VERIFIED**
- **Hanging Industrial Lamp**: Salon `0.0119 (off) -> 0.2600 (1×)` (WebGL2: `0.0119 -> 0.2601`); Gallery `0.0872 -> 0.5310` (WebGL2: `0.0878 -> 0.5314`).
- **Lantern Chandelier 01**: Salon `0.0040 (off) -> 0.0742 (1×)`, `recv ΔL = +0.00751` (WebGL2: `0.0040 -> 0.0742`, `+0.00750`); Gallery `0.0541 -> 0.1348`, `recv ΔL = +0.00655` (WebGL2: `0.0543 -> 0.1348`, `+0.00653`).

## Representative Captures
- `png/p8-modern-shipped-off-salon-close__webgpu.png`
- `png/p8-modern-shipped-x0.5-salon-close__webgpu.png`
- `png/p8-modern-shipped-x1-salon-close__webgpu.png`
- `png/p8-modern-shipped-x1-salon-close__webgl2.png`
- `png/p8-modern-shipped-x2-salon-close__webgpu.png`
- `png/p8-modern-shipped-x1-gallery-close__webgpu.png`
- `png/p8-sconce-off-salon-close__webgpu.png`
- `png/p8-sconce-point-x1-salon-close__webgpu.png`
- `png/p8-sconce-spot-x1-salon-close__webgpu.png`
- `png/p8-hanging-shipped-x1-salon-close__webgpu.png`
- `png/p8-lantern-shipped-x1-salon-close__webgpu.png`
