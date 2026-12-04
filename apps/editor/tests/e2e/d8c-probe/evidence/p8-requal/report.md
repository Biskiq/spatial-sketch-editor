# P8 D8 Optical Requalification Report

Executed against normalized production-shaped candidate bytes (Meshopt + 512 WebP, pivoted to mount datum, zero baked emission) across **Salon** and **Gallery** Worlds on both **WebGPU** and **WebGL2** (`144` total captures: `144/144` ready, `144/144` stable on first attempt, `0` console/page errors, max WebGPU vs WebGL2 region meanLin diff `0.00046`, `0` mount/emitter audit failures).

## Verdicts

| Candidate | Asset ID | Mount | Verdict | Summary |
| --- | --- | --- | --- | --- |
| **Modern Ceiling Lamp 01** (`trans100r9` + P7 linked Glow) | `fixture-modern-ceiling-lamp-01` | `ceiling` | **ADMITTED** | Passes every D8 gate at nominal `×1` (`π` cd Point at bulb, 6 m, Shadow off) on both Worlds & both backends. |
| **Industrial Wall Sconce** (`stripped`) | — | `wall` | **DEFERRED / NOT ADMITTED** | Fails P5 metal contrast (`91.1%–91.6%` crushed black silhouette in Salon, `fixL = 0.0007–0.00102`; `61.9%–62.5%` crushed in Gallery, `fixL = 0.0060–0.00627`) and Point `0.5×`/`1×` with `shadowNear=0.02` blows white on the wall (`0.73%–6.43%`). Remains visibly unavailable and outside the catalogue. |

## Modern Ceiling Lamp 01 Measurements (P7 linked Glow, `trans100r9`)

| Backend | World | Off / `0.5×` / `1×` / `2×` Fixture L (close) | `1×` Ceiling L (close) | `1×` Receiver ΔL (room) | Max surface white @ `1×` |
| --- | --- | --- | --- | --- | --- |
| WebGPU | Salon | `0.02743` < `0.22871` < `0.32914` < `0.48394` | `0.17579` (`globe > ceil`) | `+0.01037` | `0` |
| WebGPU | Gallery | `0.21304` < `0.42465` < `0.53475` < `0.69255` | `0.42579` (`globe > ceil`) | `+0.01418` | `0` |
| WebGL2 | Salon | `0.02740` < `0.22869` < `0.32910` < `0.48386` | `0.17574` (`globe > ceil`) | `+0.01035` | `0` |
| WebGL2 | Gallery | `0.21283` < `0.42445` < `0.53454` < `0.69240` | `0.42574` (`globe > ceil`) | `+0.01416` | `0` |

## Industrial Wall Sconce Failing Witness (`stripped`)

| Backend | World | Mode | Fixture L (crushed) | Receiver ΔL (room) | Max surface white |
| --- | --- | --- | --- | --- | --- |
| WebGPU | Salon | `point x0.5` (`shadowNear=0.02`) | `0.00086` (`91.2%`) | `+0.00776` | `0.73%` |
| WebGPU | Salon | `spot x0.5` (45°, penumbra 0.5) | `0.00070` (`91.6%`) | `+0.00682` | `0` |
| WebGPU | Gallery | `point x0.5` (`shadowNear=0.02`) | `0.00613` (`62.0%`) | `0` | `2.20%` |
| WebGPU | Gallery | `spot x0.5` (45°, penumbra 0.5) | `0.00600` (`62.4%`) | `0` | `0` |
| WebGL2 | Salon | `point x0.5` (`shadowNear=0.02`) | `0.00086` (`91.2%`) | `+0.00773` | `0.73%` |
| WebGL2 | Salon | `spot x0.5` (45°, penumbra 0.5) | `0.00070` (`91.6%`) | `+0.00679` | `0` |
