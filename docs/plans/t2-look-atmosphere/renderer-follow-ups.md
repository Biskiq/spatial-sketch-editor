# T2 renderer follow-ups (F1–F4)

**Status:** deferred findings register, owned by T2 and retained independently of the retired D8
fixtures and rigs implementation plan. D8 cited these findings while qualifying fixtures; retiring
that plan does not retire this file. The [production foundation proposal](./production-foundation.md#4-implementation-sequence)
sequences the renderer corrections and fixture requalification.

These four renderer limits were demonstrated by the D8c.1 independent requalification
([probe report](../../../apps/editor/tests/e2e/d8c-probe/probe-report.md),
[runbook](../../../apps/editor/tests/e2e/d8c-probe/README.md)) and are carried forward by D8c.2. Each
is a separate T2 item. None is implemented by D8, and none blocks the two qualified ceiling fixtures
(Hanging Industrial Lamp, Lantern Chandelier 01). *Demonstrated* means measured in the probe on the
real renderer, or read in source. *Inferred* means a cause or remedy that the probe did not test,
because doing so needs a renderer change.

| # | Finding | Demonstrated | Inferred | Unblocks |
| --- | --- | --- | --- | --- |
| F1 | **World environment reflections** | The World lights Scene materials with hemisphere and ambient light only, with no environment map. The Sconce body (metalness median 0.93, roughness 0.23) has fixture luminance 0.001–0.006 in every World, sky preset and Brightness tested, so it reads as a black silhouette. The Lantern's brass is darker than the reference (56% of its pixels crushed at ×1). | Polished metal reads black because it has nothing to reflect. A World-derived environment (for example a prefiltered sky or room probe) would restore it. Untested. | Sconce fidelity; Lantern and Hanging brass |
| F2 | **Shadow near plane and per-mesh casting** | three r187 Point and Spot shadow cameras use near = 0.5 m, and the product never overrides it. With Shadow on and the body casting, a fixture's own shade, closer than 0.5 m to its light, does not occlude it: Sconce point at the bulb clips 7.7% of surface pixels at ×0.5. A diagnostic near of 0.02 m restores self-occlusion. With every mesh casting, the glass and bulb then block the light completely (fixture luminance falls to its Off value). Excluding only `_glass` and `_bulb` from casting gives a shade-bounded pool (0.7% white). | Fixtures need a near plane scaled to the fixture, plus a per-mesh cast policy (the shade casts; glass and bulb do not). E9's whole-body `castShadow: false` would then be revisited. Not tested in product code. | Sconce point emitter; shadowed pendants |
| F3 | **Painted-ceiling shadow reception** | With the light fully occluded (near 0.02 m, Hanging), the Wall and receiver contributions fall to 0 but the painted lid's stays the same (ΔL 0.053 close, 0.115 room). In source, the `VisitorCeiling` mesh in `layout-room-representation.ts` never sets `receiveShadow`, while the floor has a dedicated shadow receiver. | Setting lid reception would make ceiling pools respect shades. The shadow-acne and cost impact are unmeasured. | Truthful ceiling pools for every pendant |
| F4 | **Diffuse transmission or emitter-linked Glow** | Poly Haven describes Modern Ceiling Lamp 01 as a frosted glass globe; the export is opaque. The best admitted correction (specular transmission 1, roughness 0.9) reads as frosted but never glows: Salon ×1 globe luminance 0.086 against the ceiling's 0.176, and in Gallery the globe is only 0.078 brighter On than Off. three r187 has no `KHR_materials_diffuse_transmission` (verified in source), and P2 excludes baked emission. | Either diffuse transmission or the planned Glow family (emission linked to the emitter's Brightness and Off) would let an opal globe glow truthfully. Not tested. | Modern Ceiling Lamp 01; opal shades generally |

## Why D8c.2 does not depend on these

The two shipped fixtures use a template point light with shadow off and no baked emission. The
Hanging shade is opaque metal. The shipped Lantern uses the qualified Blender-derived alpha-blend
glass, with specular transmission removed. F1 and F3 change how the World presents those bodies, not
whether their admission geometry, emitter pose or group-copy placement is correct.

## Related deferred candidates

- **Industrial Wall Sconce:** deferred by P7 until F1 and F2 improve. No wall fixture ships in D8.
- **Modern Ceiling Lamp 01:** deferred by P7 until F4 (or the Glow family) can make the globe glow.
- **Street Lamp 02:** not selected; exterior-only and over the D8c budget.
