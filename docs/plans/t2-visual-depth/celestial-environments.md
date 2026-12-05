# Celestial environments · technical research companion

This is a selectively readable research companion to the [T2 Visual Depth synthesis](README.md), not a specification, implementation sequence, product decision, or independent planning authority. It preserves mechanisms and trade-offs needed to evaluate natural and artistic environments. A proposed method or control is not an admitted feature or dependency; current contracts and owner decisions still govern. In particular, it does not expand the Chopin integration checkpoint or decide the future of the Celestial Dial (#361).

The later [constructive-optics synthesis](../../../broad-research/constructive-optics/constructive-knowledge.md#4-environments-stylization-and-optical-consistency) connects these environmental mechanisms to creative counterfactuals, inverse-lighting ambiguity, transport-coherent stylization and the corrected wet-surface model; it does not prescribe controls or an atmosphere implementation.

## Reading map and evidence

- [Existing seams and state](#1-existing-seams-and-a-coherent-environment) · [Ephemeris and calendar](#2-ephemeris-calendar-and-geography) · [Light and lunar photometry](#3-celestial-light-and-photometry) · [Atmosphere and retained resources](#4-atmospheric-scattering-and-retained-resources) · [Weather](#5-weather-and-environmental-coherence) · [HDR and exposure](#6-hdr-exposure-and-presentation) · [Dial geometry and interaction](#7-the-celestial-dial-geometric-and-interaction-findings) · [References and qualification](#8-implementation-references-and-licences) · [Tests and open questions](#9-comparison-and-falsification).
- **[C]** inspected product source or contract at the synthesis's stated revision; **[S]** inspected installed Three source; **[M]** existing repository measurement; **[R]** independent report's model, calculation, estimate or recommendation, not a Biskiq measurement; **[X]** primary publication or upstream implementation. Equations are qualified by their assumptions, not evidence of production behavior. Source presence, a researcher's benchmark, or a hypothetical backend port does not establish runtime correctness, performance or parity.
- Principal provenance: owner-supplied `Research/Natural-clestial-light.md`, SHA-256 `4f1425708c111a9b718493dd9de2d6ab62336f914fb778a3d8a781448df435d3`; citations below give its original section and line range. A verbatim copy is retained in the repository's quarantined [`broad-research/t2-visual-depth-sources/`](../../../broad-research/README.md#t2-visual-depth-source-reports), excluded from routine search. Other source reports and hashes are in the [synthesis](README.md). This companion records material corrections to the independent report rather than treating its claims as findings.

## 1. Existing seams and a coherent environment

**Current product [C].** `packages/project-model/src/scene/contracts.ts` owns `SceneSky`. [`sky-time.ts`](../../../apps/editor/src/lib/render/sky-time.ts) uses a stylized fixed 06:30–19:30 Sun and 21:00–04:30 Moon, with `body: 'none'` in dawn/dusk; it is not a geographical ephemeris. `skyDirection(az, el)` maps degrees to `[sin(az) cos(el), sin(el), −cos(az) cos(el)]`; `heading` is the noon bearing clockwise from world −Z, **not geographic north**. A geographic north-to-world rotation must be composed explicitly, not silently substituted for that field. [`sky-atmosphere.ts`](../../../apps/editor/src/lib/render/sky-atmosphere.ts) supplies the existing look and `2 ** sky.exposure` source-side gain; `WorldEnvironment.svelte` realizes the hemisphere and ambient lights. The P5 `world-reflection.ts` path selects existing analytic reflection sources per recipient; `scene.environment` is deliberately not a general replacement for per-material opt-out. See the [rendering contract](../../reference/rendering.md) and synthesis for the actual renderer, calibration and current limits.

The independent report (§2, lines 395–464) suggests a useful **separation of concerns**, not a prescribed schema: (1) authored intent, including any location, time, atmosphere and explicit overrides; (2) a deterministic evaluation of effective Sun/Moon vectors, phase, direct source and sky radiance; (3) retained GPU resources derived from those evaluated inputs. Keep authored semantics separate from renderer objects and delivery derivatives. Any future environment evaluation must have clear units, coordinate conventions, deterministic inputs and revision boundaries shared by Editor, Preview and Visitor. Existing Scene and Sky contracts do not already implement these proposed fields.

**Natural vs Artistic [R].** A physically authentic Natural state uses the same actual instant and observer for Sun and Moon, consistent with timezone/calendar and astronomical models. An explicit sparse *pin* or *offset* can deliberately decouple a direction, phase, intensity, colour or disc size, with enough state to identify the altered channel. Re-evaluate downstream consumers from the **effective** source: a pinned Sun should coherently affect shadow direction, direct illumination, atmosphere and environment/reflection inputs unless an additional explicit override says otherwise. A stylized grade can alter presentation without silently changing geometric visibility. A desired luminous Sun under storm clouds is a legitimate artistic exception, not authentic sky photometry. Separate scene-linear environmental gain from view exposure; do not let a presentation-only control silently redefine retained transport.

A single shadow-caster lease is an implementation constraint, not a law of astronomy. Both bodies can be below the horizon or obscured, and no direct celestial light may be present; diffuse twilight may still be continuous. A fade-out, source swap while its shadow contribution is zero, and fade-in of a visible Moon is one **approximation** to compare, not a required no-gap Sun-to-Moon handover. Simultaneously visible Sun and Moon or eclipses need explicit policy; see report §3.5, lines 546–560.

## 2. Ephemeris, calendar and geography

### 2.1 Coordinate and event model

For an authentic state, evaluate an explicit instant and observer latitude `φ`, longitude, elevation and site-north orientation. Convert equatorial celestial vectors to a local horizontal frame; distinguish azimuth convention, geometric altitude, refracted apparent disc altitude, limb size and local obstruction. Moon positions should be **topocentric**: its horizon parallax can approach approximately `0.95°`, nearly two apparent lunar diameters [R, §1.1, lines 236–263]. `astronomy-engine` exposes topocentric `Equator` and observer-relative `Horizon` transformations [X, [source](https://github.com/cosinekitty/astronomy/blob/master/source/js/astronomy.js)]; its published ±1 arcminute target is a library claim, not Biskiq validation. Verify units, angles, epoch and coordinate orientation with independent ephemeris fixtures; do not mix geocentric and topocentric phase/direction unknowingly.

For geometric altitude `h` in degrees, pressure `P` in kPa and temperature `T` in °C, the report reproduces Sæmundsson's atmospheric refraction approximation in **arcminutes**:

`R = 1.02 cot(h + 10.3/(h + 5.11)) · (P/101) · 283/(273 + T)`.

At a nominal horizon refraction is about `34′`. Together with a nominal solar semidiameter `16′`, a level unobstructed standard-atmosphere upper-limb rise/set event corresponds approximately to geometric altitude `−0.833°`; real meteorology, altitude, limb size and skyline change it. The formula is unreliable well below the horizon: use geometric altitude for twilight/scattering and bound or smoothly taper any disc-refraction approximation near/below its valid domain, rather than extrapolating it to −18°. Civil, nautical and astronomical twilight are approximately `0…−6°`, `−6…−12°`, and `−12…−18°` geometric solar altitude, respectively; golden-hour intervals are photographic conventions, not fixed celestial events [R, §1.1, lines 252–263].

### 2.2 Time semantics and edge cases

- **Exact calendar:** specify timestamp/instant, calendar, observer and time-zone rules; daylight-saving gaps and overlaps need an explicit resolution rule. Civil clock time, local standard time and apparent solar time are different quantities. Longitude and equation of time move solar noon relative to clock noon; the report cites equation-of-time extremes of roughly −14.2 to +16.4 minutes [R, §1.2, lines 281–290]. A standard-time authoring timeline avoids a DST discontinuity when scrubbing dates at a fixed standard hour, but a separately displayed civil clock may still jump. Timezone database availability/version can matter to reproducibility.
- **Deterministic seasons:** a fixed canonical year and day-of-year can reproduce a seasonal Sun path without asking for a year. The tropical year (~365.2422 days) and synodic lunar month (~29.5306 days) are incommensurate, so holding season while independently choosing phase cannot in general describe one real instant. The report's proposed Moon date shifted by up to ±15 days while the Sun retains the canonical date is a **plausible artistic approximation**, not authentic common-instant astronomy. Explicit phase/direction pins and exact-date mode expose the trade-off; a phase pin, separate date or season scrub changes user expectations and must not be hidden [R, §1.2, lines 265–280].
- **Polar:** sunrise/sunset may not exist, so no interpolation may depend on dividing by `sunset − sunrise`; use continuous time or well-defined event absence. At the exact geographic poles solar altitude does not have a unique daily noon maximum; avoid promising distinct upper/lower culmination times everywhere.
- **Tropics:** solar declination can equal latitude, producing a zenith crossing where azimuth is undefined and the apparent path changes side. Use continuous direction vectors or a suitable local frame rather than relying on azimuth at zenith. In particular, the source's Singapore `65.2°–67.9°` values are solstice noon values, **not** its annual noon maximum: Singapore lies within the tropics and the Sun can reach zenith [R, §1.2, lines 291–297; correction].
- **Location selection:** geographic presets or direct coordinates are alternatives, not a mandated UI. Natural Earth populated places can seed a curated geographically diverse data set; data, IANA timezone mapping, elevation and licences need separate review. Merely selecting a city does not specify terrain horizon or local atmospheric conditions [R, §1.2].

## 3. Celestial light and photometry

### 3.1 Solar illumination

A simple clear-sky sanity check is `E_DNI = E₀ · 0.7^(m^0.678)`, with `E₀ ≈ 133,800 lx` and Kasten–Young air mass `m = 1 / [cos(z) + 0.50572(96.07995° − z)^−1.6364]`, where `z` is apparent zenith angle in degrees. The clear, unobstructed horizontal component is approximately `E_DNI sin(h)`. The report calculates ~93,700 lx direct normal at zenith, ~85,200 lx at 45°, and ~23,600 lx direct normal / ~2,060 lx horizontal at 5° [R, §1.3, lines 299–320]. These are broadband model outputs, not measured Biskiq scenes, a spectral/twilight model, or values transferable directly to the product's calibrated non-photometric light units. Atmospheric Rayleigh, Mie and ozone extinction affect both direct colour and sky radiance; matching a GPU transmittance LUT and a CPU light requires matching parameters, units and approximation, not an assumption of exact agreement.

### 3.2 Moon phase: empirical flux is not illuminated area

The report [R, §1.3, lines 321–338] uses Krisciunas–Schaefer's empirical visual magnitude for phase angle `α` in degrees (`0°` full, `180°` new):

`V(α) = −12.73 + 0.026|α| + 4 × 10⁻⁹ α⁴`

`F(α)/F(0) = 10^(−0.4 [V(α) − V(0)])`.

| `α` | Illuminated fraction `(1 + cos α)/2` | Empirical relative flux | Naive fraction / flux |
| ---: | ---: | ---: | ---: |
| 30° | 0.933 | 0.486 | ~1.9× |
| 90° | 0.500 | 0.091 | ~5.5× |
| 120° | 0.250 | 0.0263 | ~9.5× |
| 150° | 0.067 | 0.0043 | ~15.7× |

Values are source-model calculations, not observations of this renderer. A Lambertian sphere `(sin α + (π − α) cos α)/π`, with `α` in radians, is another comparison, but the Moon's surface is not a Lambertian sphere. **Correction:** the [original paper](https://articles.adsabs.harvard.edu/pdf/1991PASP..103.1033K), equation 9 and discussion, says near `|α| < 7°` the Moon departs from this extrapolation; at exact full Moon it can be approximately 35% brighter, absent eclipse. The equation above does **not** include that opposition surge, despite the report's contrary claim. Its `F(0)` is the extrapolated full-phase value, not a surge-corrected measurement. Specify any separate near-full correction and normalization. Lunar distance, atmospheric extinction, eclipse, terrain occlusion and illuminated limb orientation are separate influences. Full-moon zenith illuminance around 0.25–0.32 lx is a reported order-of-magnitude check, not a fixed constant.

The report suggests warm-neutral source moonlight plus a **view-dependent** mesopic/Purkinje grade rather than painting all incoming lunar light blue. A local luminance-dependent grade may keep bright warm lamps warm while cooling dim stone, but its RGB approximation, transition around `3 cd/m²` and legibility floor are artistic/perceptual candidates, not physically exact source spectra or approved behavior [R, §3.4, lines 519–544].

### 3.3 Direct, diffuse and specular accounting

Treat direct solar/lunar illumination, diffuse sky radiance, visible disc/background and specular environment as distinct consumers of one coherent environment. An HDR environment map containing the Sun disc plus an explicit directional Sun can double-count specular energy or produce fireflies. Disc exclusion, clamping, or another consistent split has visual and energy trade-offs; verify it against the chosen light and material model. Likewise, replacing a diffuse fill with projected sky SH must define which direct/indirect paths it includes and how occluding architecture is represented; a sky SH probe alone is not interior visibility. During interactive scrubbing, lower-frequency diffuse updates plus throttled specular prefilter and a final settled capture are candidates; update rates and costs in the report (§1.3, lines 339–347) are estimates, not measurements. Do not bind `scene.environment` globally without resolving the product's material opt-out contract.

## 4. Atmospheric scattering and retained resources

### 4.1 Candidate mechanisms

| Model | Mechanism and useful role | Important limits / status |
| --- | --- | --- |
| Existing stylized sky | Authored colour/elevation evaluation and analytic reflection source | Already integrated [C], not astronomical or a scattering solution. |
| Preetham / Three `SkyMesh` | Inexpensive analytic daylight/Perez fit | Poorly represents low-sun and twilight, and has no inherent aerial perspective; source availability [S] is not parity proof. |
| Hosek–Wilkie | Fitted daylight radiance with turbidity and ground albedo | Better daylight fit than simple analytic alternatives; not a complete below-horizon twilight or aerial-perspective solution [R]. |
| Bruneton | Precomputed higher-dimensional scattering and spectral-to-RGB reference | Higher-dimensional resources and atmosphere-parameter rebuild cost must be compared, not assumed; useful reference [R]. |
| Prague Sky | Fitted radiance/attenuation derived from spectral reference data | Report cites ~103 MB ground-level to ~2.2 GB full data; likely expensive as a browser payload, potentially valuable offline [R]. |
| Hillaire | Low-dimensional, dynamically updated transmittance, approximate multiple scattering and view-dependent sky/aerial perspective LUTs | Potentially useful dynamic alternative, not demonstrated on both Biskiq backends; approximations and resource costs require qualification [X/R]. |

See report §1.4, lines 348–367 and §5.1, lines 638–655; [Hillaire 2020](https://sebh.github.io/publications/egsr2020.pdf) is the primary technique. Rayleigh (molecular), Mie (aerosol) scattering and ozone absorption should be represented consistently across direct attenuation, sky, fog and reflections. The report notes limits of RGB rather than full spectral integration near sunset and isotropic multiple-scatter approximations in thick haze. Moon scattering may require another evaluation and is not automatically free. None of the report's claimed static-frame costs, sub-millisecond LUT builds, universal half-float support or full WebGL2 parity has been demonstrated for this product.

### 4.2 LUT graph and invalidation

The report's illustrative Hillaire configuration uses 256×64 transmittance, 32×32 multiple scatter, and 192×108 horizon-packed Sky-View. Sizes are examples, not a required contract. A useful dependency graph is:

1. **Transmittance** represents surviving light along atmospheric paths; atmosphere composition, density profiles, absorption, planetary/ground parameters and representation determine its validity.
2. **Multiple scatter** depends on atmosphere and transmittance and approximates higher-order bounce. Changing its governing atmosphere requires rebuilding dependent outputs.
3. **Sky-View** depends on atmosphere, source direction and observer altitude, plus the relevant source/normalization convention; a sky computed for another altitude need not be valid.
4. **Specular IBL / diffuse sky projection** depend on their source sky, cloud state and capture/prefilter recipe; separate source intensity when the representation permits. Camera orientation alone need not invalidate a world-space sky capture, but a camera-relative capture or nonuniform atmospheric approximation may impose additional inputs.
5. **Aerial perspective** can depend on the full camera transform and frustum as well as atmospheric and light inputs. Depth-sensitive compositing, sky/fog matching, platform formats and revisions require explicit ownership. Presentation-only exposure or colour grading need not invalidate shadow geometry or exposure-independent retained irradiance.

These dependencies are implementation-specific, not a universal minimal cache key. [`@pmndrs/sky` LUT documentation](https://sky.docs.pmnd.rs/api/luts) explicitly says its Sky-View depends on Sun direction **and camera altitude**, while aerial perspective depends on the full camera transform and updates every frame when used. Upstream describes Sky-View as response per unit solar illuminance, with its own default display scaling; calibrate direct light, sky, fog and IBL together rather than copying that scale as a physical constant. Its currently documented aerial-perspective volume is 32×32×32; the report's 32×32×16 is a proposed configuration, not proof of this implementation. Its [installation notes](https://sky.docs.pmnd.rs/getting-started/installation) require true WebGPU for the aerial-perspective compute pass and describe disabling it on a WebGL fallback. Porting or substituting fragment passes is a research option, not proof of backend parity [X].

Resource requests should be keyed to all effective inputs and device/Canvas generation, cancellation and stale completion governed explicitly. During drag, a responsive temporary approximation and final settled output can differ, but the UI and consumers must not mistake mixed revisions for a coherent final state. On-demand rendering requires bounded follow-up work rather than an assumed continuous render loop. These are integration questions, not a chosen scheduling architecture.

## 5. Weather and environmental coherence

The report (§1.5, lines 368–394) offers alternatives rather than proven results:

- **Haze/fog:** exponential height density `d(y) = d₀ exp(−b(y − y₀))` integrated along the view ray gives a cheap height-fog candidate. Couple in-scattered tint to sky radiance and a directional phase lobe (e.g. Henyey–Greenstein or Cornette–Shanks) to reduce sky/fog discontinuity. A frustum aerial-perspective volume can model depth and shafts more richly, at higher resource and camera-update cost. Neither guarantees a seam-free horizon or shadow correctness without validation.
- **Cloud cover:** compare artist-authored/relit cards or a 2.5D cloud deck and a projected soft cloud-shadow field against higher-cost volumetric clouds. The latter handle close aerial views and parallax more naturally but can require temporal reconstruction. A low-frequency projected gobo is only an approximation of cloud transport. Higher cover generally reduces direct solar contribution and changes its shadow contrast while changing the diffuse sky distribution; uniformly dimming every source is not equivalent to overcast. The report's suggested `1 → 0.05` direct multiplier and ~3:1 zenith/horizon ratio are candidate parameters, not an established universal atmospheric law.
- **Later effects:** rain requires shelter-aware particles and potentially wetness-dependent material response; roof/occlusion and water film affect where it applies. Wind, dust, shafts and volumetric cloud shadows need their own geometry, lighting and temporal policies. These ideas are retained for future comparison, not commitments.

## 6. HDR, exposure and presentation

Existing Biskiq lighting uses calibrated scene-linear units rather than absolute lux [M, [Gate A pipeline](../../../broad-research/t2-s0-rendering-gate/pipeline.md)]. Keep physical radiometry and conversion to those units explicit. A display transform, artistic grade and view exposure change presentation; environment gain changes the source balance against practical fixtures. In a linear model with independent sources `L = Σ gᵢLᵢ`, a combined retained cache can be multiplied by one scalar only if **all represented contributions** change by that scalar with unchanged transport. Otherwise preserve sufficient source-separated contributions or update/recompute; display exposure does not justify invalidating exposure-independent transport.

The report's absolute-photometric example uses `L = 0.18E/π` for an 18% Lambertian reflector and `EV100 = log₂(8L)` (`L` in cd/m²). Its hypothetical noon `E = 110,000 lx` gives `L ≈ 6,303 cd/m²`, `EV100 ≈ 15.6`; moonless `E = 0.001 lx` gives `L ≈ 0.000057 cd/m²`, `EV100 ≈ −11.1` [R, §3.2, lines 474–496]. Binary16 has maximum finite 65,504, minimum positive normal ≈ `6.10×10⁻⁵`, and subnormals to ≈ `5.96×10⁻⁸`; hardware may handle subnormals differently. Bright disc/specular values and dark signals can strain precision. Pre-exposure such as `1/(1.2·2^EV100)` is a **conditional** mitigation when the chosen scene units, frame buffer range and precision require it; the report's universal mandate and promised safe range are not established for Biskiq. Stored values need an explicit convention and rescaling on history reuse; do not conflate pre-exposure with authored environmental gain or automatically make view exposure a transport invalidation key.

Tone mapping, highlight roll-off, and an optional look grade can preserve a larger range in SDR but change colour and curated artwork. Gate A's measured ΔE00 failures for ACES, AgX and Neutral under the existing artwork oracle remain relevant; the report's AgX preference does not override them. For an identity-below-knee curve with knee `k < 1` and output bounded to `[0,1]`, only `1 − k` linear output headroom remains for the entire shoulder: if `k = 1`, no distinct above-white highlights fit. A fixed/locked exposure, atmosphere-derived baseline, or bounded adaptive exposure are alternatives to compare. If adaptation is parameterized as positive exposure compensation, `EV100_effective = EV_base − ΔEC`; sign, histogram inputs, transition, drag behavior and visitor determinism must be explicit. The report's particular clamp/speeds are proposals, not approved UX [R, §3.3–3.4, lines 497–544].

## 7. The Celestial Dial: geometric and interaction findings

### 7.1 Reachable directions and inversion

For latitude `φ`, geometric solar altitude `h` and azimuth `A` clockwise from north, a target sky direction has declination `δ` and hour angle `H` satisfying [R, §4.2, lines 581–605; equations also lines 175–180]:

`sin δ = sin φ sin h + cos φ cos h cos A`

`cos H = (sin h − sin φ sin δ)/(cos φ cos δ)`

`sin H = −cos h sin A / cos δ`.

Use the sine and cosine jointly (e.g. `atan2`) and handle singular denominators and coordinate conventions explicitly. With a spherical idealization, unobstructed astronomical horizon and solar declination bounded by obliquity `ε ≈ 23.439°`, reachable directions satisfy `|sin δ| ≤ sin ε`. The declination band is antipodally symmetric, so every horizon great circle bisects its solid angle: the fraction of the upper hemisphere reachable over a year is `sin ε ≈ 0.3978` (**39.78%**), independent of latitude. This is a fraction of ideal **sky solid angle**, not time, shadow-plane area, a real obstructed skyline, or reachability on a selected date. Refraction, orbital irregularity, finite solar disc and local horizon make it an approximation, not a precision event model. The 60.22% complement is not a measured fraction of blocked pointer gestures.

Inside the band, one declination generally occurs on two dates per year, with seasonal-branch ambiguity; solstices are boundary cases. Inverse direction does not alone specify year, timezone, eclipse or a unique calendar instant. Zenith makes azimuth undefined, poles require special frames, and a shadow tip also becomes poorly conditioned for nearly horizontal rays or unsuitable receiving planes. A system must not silently change site latitude or north merely to reach a desired shadow.

### 7.2 Alternatives to compare, not adopted UX

- A naturally constrained spatial handle may expose the seasonal band and use nearest-season hysteresis to avoid abrupt branch switching. An elastic detent and explicitly labelled pinned/artistic direction could let an author escape that constraint without pretending the result is a natural date; a numerical control or free directional light is another option. The report's ~20 px detent is illustrative, not a validated threshold [R, §4.3, lines 606–637].
- A linear 24-hour ring maps 45 minutes to `11.25°`; on a 16–32 px radius that is roughly 3–6 px of arc. A reversible nonlinear mapping, magnified fine adjustment, typed entry or zoom can improve twilight precision while remaining understandable. The report's “70% of mood drama” is subjective, not a measurement; golden hour is not universally 45 minutes.
- A ground-anchored compass and sky ribbon can be occluded by ceilings, walls or close camera framing. Compare a camera-relative HUD sun dome, simplified time/season controls, numerical azimuth/altitude and explicit accessible indoor alternatives. Polar day/night invalidates a ring that assumes one sunrise and one sunset; tropical zenith crossing invalidates a fixed southern arc. Natural Moon motion and independently locked phase impose different expectations during seasonal scrubbing; communicate which mode is active [R, §4.2–4.3]. These are unresolved interaction questions for #361, not replacement approval for the current design.

## 8. Implementation references and licences

The following are inspectable candidates or references, **not admitted dependencies**. Review the exact distributed version, transitive components, notices and applicable project policy before adoption; data and code licences are separate.

| Reference | Relevance and constraint |
| --- | --- |
| [`astronomy-engine` 2.1.19](https://github.com/cosinekitty/astronomy) | MIT upstream; Sun/Moon, topocentric transformations, rise/set and events. The report claims ±1′ Sun/Moon accuracy and ~41–47 KB min+gzip (and ~24 KB tree-shaken); accuracy, bundle size and extreme-latitude behavior are unverified claims to test with the actual build and fixtures. |
| [`suncalc` v2.1.4](https://github.com/mourner/suncalc/blob/v2.1.4/LICENSE) | BSD-2-Clause in the exact source tag; [npm metadata](https://www.npmjs.com/package/suncalc) reports no licence field. The report claims ~0.08° solar accuracy and ~3.8 KB min+gzip, a smaller but less independently established comparison; verify actual bundle, lunar accuracy and polar cases. Review the actual package and repository policy rather than infer admission. [v2 release](https://github.com/mourner/suncalc/releases/tag/v2.0.0) changes units and azimuth conventions; validate lunar parallax. |
| [Hillaire reference implementation](https://github.com/sebh/UnrealEngineSkyAtmosphere) | MIT implementation and path-traced comparison; useful algorithm reference, not a Three.js backend port. |
| [`@pmndrs/sky`](https://github.com/pmndrs/sky) | MIT, Three/TSL integration with real WebGPU requirements for its compute aerial perspective; provides inspectable LUT and dirty-resource design. Its `scene.environment` integration must be reconciled with existing material policy. |
| [`@takram/three-atmosphere`](https://github.com/takram-design-engineering/three-geospatial) and [`precomputed_atmospheric_scattering`](https://github.com/ebruneton/precomputed_atmospheric_scattering) | Report identifies MIT for Takram and BSD-3-Clause for Bruneton; verify current package/version and applicable backend support before use. Higher-dimensional atmosphere is a comparison, not an automatic match for this product. |
| [Natural Earth terms](https://www.naturalearthdata.com/about/terms-of-use/) | Public-domain geographic data candidate; curated extraction and timezone information need their own provenance. GeoNames is reported CC BY 4.0 and OpenStreetMap ODbL; review obligations separately. |
| NREL SPA/SAMPA source | The report flags restrictive non-commercial/no-redistribution terms for the official C sources; do not reuse or distribute without independent licence review. Other algorithms or clean-room work are separate candidates, not automatic clearance [R, §5.2]. |

## 9. Comparison and falsification

These are **proposed comparisons**, not measured results, product acceptance gates, or authorization for a new broad experiment [R, §6, lines 676–720]:

1. Compare existing stylized sky, analytic alternatives and a LUT atmosphere at solar altitudes `+45°, +8°, +2°, 0°, −3°, −6°, −12°`, against a matched offline reference. Evaluate twilight chromaticity, horizon/sky/fog transitions, direct-versus-diffuse energy and both actual renderer backends. Check that an atmosphere remains acceptable if required floating-point formats or precision fail.
2. Compare full, quarter and crescent Moon against the phase model, including the separate opposition correction, extinction and warm artificial lights; distinguish photometric illumination from display-grade choices. Test both-below-horizon states instead of requiring an artificial direct handover.
3. Compare fixed, atmospheric baseline and bounded adaptive exposure during an interior/exterior view and a celestial scrub, holding the scene, display settings and artwork oracle constant. Evaluate clipping, colour error, pumping and temporal stability rather than assuming a named tone curve is faithful.
4. Measure actual dirty LUT, shadow and IBL work and revision consistency during scrub and on settle, on native WebGPU and the product's WebGL2 backend. Test missing capabilities, camera-altitude changes, async cancellation and mixed-revision publication. A dependency's reported frame cost, or its support for one backend, is not this evidence.
5. Compare natural constrained interaction with explicit artistic overrides for a normal latitude, polar day/night, tropical zenith, interior close-up and twilight fine adjustment. Verify dates and vectors against independent ephemeris fixtures; expose ambiguous season and DST time cases.

**Open decisions:** the physical-versus-artistic control surface; exact time/calendar and zone semantics; chosen atmosphere, cloud and exposure representation; resource invalidation and capture accounting; viable backend degradation; and how existing curated material and Artwork fidelity is preserved. More precise tests and any implementation roadmap belong to the subsequent specialist and owner.
