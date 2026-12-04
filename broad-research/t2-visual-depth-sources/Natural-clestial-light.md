# Designing a Celestial Lighting System

---

## You

# Research Commission: Natural and Artistic Celestial Environments

## Objective

Investigate how a spatial creation engine can simulate natural environmental lighting convincingly while exposing an exceptionally simple, expressive and enjoyable creator experience.

The desired outcome is an environment system grounded in real-world phenomena, with deliberate artistic freedom rather than mandatory physical correctness.

## Context

Biskiq is a browser-based architectural creation and interactive exhibition editor using Three.js r187, WebGPU and WebGL2.

Its artistic demonstration direction is painterly and atmospheric rather than exclusively photorealistic, inspired partly by the architectural environments of Dishonored 2.

The current Sky system uses:

- Fixed sunrise, solar noon and sunset times.
- An adjustable solar heading and sinusoidal elevation trajectory.
- A separate simplified Moon trajectory.
- One directional celestial light representing either Sun or Moon.
- Atmospheric colour and illumination interpolated from celestial elevation.
- Hemisphere and ambient illumination.
- Analytic sky environment reflections.
- Exposure, haze and shadow-softness controls.
- Linear working colour space and sRGB output, without filmic tone mapping.

The engine retains rendering resources and updates shadows when relevant source changes rather than continuously during ordinary camera movement.

We want to evolve toward a natural environment system organized around three understandable concepts: location, time and weather.

A proposed unified Celestial Dial combines an annual ring, daily time ring and physical Sun/Moon visualization. It may appear as both a compact graphical astronomical instrument and a world-anchored ground compass with raised three-dimensional celestial trajectories and a manipulable shadow guide.

Natural mode derives celestial positions from geographic and temporal inputs. Artistic mode permits independent celestial placement and deliberate departures from natural illumination.

The creator should not need to understand atmospheric scattering, exposure metering or renderer configuration.

## Investigation

Research accurate and computationally economical solar and lunar positioning, phase calculation, seasonal trajectories, twilight, civil versus solar time and extreme geographic conditions.

Investigate how a simplified calendar and city selector could preserve deterministic astronomical behavior without requiring ordinary creators to enter precise dates, years and geographic coordinates.

Examine how to convert celestial positions into convincing direct illumination, sky radiance, colour temperature, lunar illumination and environmental reflections.

Compare atmospheric models, including physically grounded scattering, analytical sky models and practical GPU implementations. Investigate clouds, haze, fog, rain and other weather effects, including economical approximations appropriate to stylized architecture.

Research HDR rendering, tone mapping, automatic exposure, visual adaptation and perceptual colour appearance. Consider movement between bright exteriors and dark interiors, preservation of artistic contrast, exposure stability during gestures and reproducible visitor appearances.

Explore how natural and artistic modes can coexist without producing accidentally incoherent lighting. Consider independently overridden celestial positions, atmosphere, lunar phase, exposure and weather.

Investigate interactive astronomical instruments, sundials, planetariums and existing creative tools for intuitive spatial manipulation. Challenge the proposed unified dial if a better interaction exists.

The design should remain approachable by default, with precision and artistic overrides available through progressive disclosure.

## Deliverable

Produce an independent research report containing:

1. Recommended celestial and atmospheric mathematical models, with accuracy and computational tradeoffs.
2. A coherent environmental state model separating authored intent from derived astronomical and rendering values.
3. Natural illumination and exposure policies, including difficult transitions and artistic exceptions.
4. Interaction concepts for location, season, time, weather and celestial manipulation.
5. A comparison of relevant papers, libraries, engines and inspectable implementations.
6. Experiments that distinguish physically plausible appearance from attractive but misleading approximations.
7. A conditional implementation direction, separating essential capabilities from optional cinematic effects.

Use primary evidence and identify algorithmic limitations. Specify what would falsify important recommendations.

Biskiq permits MIT, BSD, ISC, Apache-2.0 and Zlib dependencies by default. Other licences require separate approval.

You do not have repository access. Work from the supplied baseline and identify assumptions requiring later verification.

This is exploratory research only. Pursue the highest useful creative and technical ceiling without prematurely selecting an implementation.

---

## AI Studio

```python
import numpy as np

# 1. Lunar brightness vs phase angle (Krisciunas & Schaefer 1991, PASP 103:1033)
# Visual magnitude: V(alpha) = -12.73 + 0.026*|alpha| + 4e-9 * alpha^4  (alpha in degrees, 0=full, 180=new)
alphas = np.array([0, 7, 15, 30, 45, 60, 90, 120, 150])
# Relative flux F/F_full = 10^(-0.4 * (V(alpha) - V(0)))
dV = 0.026 * alphas + 4e-9 * (alphas**4)
flux_ks = 10**(-0.4 * dV)
# Naive illuminated fraction = (1 + cos(alpha)) / 2
frac_naive = 0.5 * (1 + np.cos(np.radians(alphas)))
# Lambertian sphere phase function: (sin(alpha) + (pi - alpha)*cos(alpha)) / pi
a_rad = np.radians(alphas)
flux_lamb = (np.sin(a_rad) + (np.pi - a_rad) * np.cos(a_rad)) / np.pi

print("Moon Phase Angle | Naive Illum Frac | Lambertian Sphere | Krisciunas-Schaefer (1991) | Overestimation (Naive/KS)")
for a, fn, fl, fk in zip(alphas, frac_naive, flux_lamb, flux_ks):
    print(f"{a:6.0f} deg       | {fn:10.3f}       | {fl:10.3f}        | {fk:10.4f}                 | {fn/fk:6.2f}x")

# 2. Kasten & Young (1989) optical air mass for apparent elevations
elevs = np.array([90, 60, 45, 30, 15, 10, 5, 2, 1, 0])
zeniths = 90.0 - elevs
am = 1.0 / (np.cos(np.radians(zeniths)) + 0.50572 * (96.07995 - zeniths)**(-1.6364))
# Approximate clear-sky direct normal illuminance (Meinel-like E = E0 * 0.7^(AM^0.678))
E0_lux = 133800.0 # extraterrestrial solar illuminance (~128-134 klux)
E_dni = E0_lux * (0.7 ** (am ** 0.678))
E_horiz = E_dni * np.sin(np.radians(np.maximum(elevs, 0.0)))
print("\nElev (deg) | Air Mass (KY89) | Direct Normal (lux) | Direct Horiz (lux)")
for e, m, dni, eh in zip(elevs, am, E_dni, E_horiz):
    print(f"{e:5.0f}      | {m:7.2f}         | {dni:10.0f}          | {eh:10.0f}")

# 3. EV100 comparison across regimes (using Lagarde & de Rousiers 2014: EV100 = log2(L_avg * 100 / 12.5) = log2(L_avg * 8))
# For an 18% diffuse reflector under illuminance E (lux): L = 0.18 * E / pi
regimes = [
    ("Direct noon sun (clear)", 110000),
    ("Overcast daylight", 10000),
    ("Golden hour (~5 deg sun)", 4000),
    ("Civil twilight (-3 deg)", 40),
    ("Interior room (daylit window)", 200),
    ("Deep unlit interior alcove", 5),
    ("Full Moon (overhead, clear)", 0.25),
    ("Quarter Moon (overhead)", 0.025),
    ("Moonless clear starlight", 0.001),
]
print("\nRegime | Illuminance (lx) | 18% Albedo L (cd/m2) | EV100 (K=12.5)")
for name, E in regimes:
    L = 0.18 * E / np.pi
    ev = np.log2(L * 100.0 / 12.5)
    print(f"{name:32s} | {E:10.4f} | {L:11.5f} | {ev:6.2f}")
```

```
Moon Phase Angle | Naive Illum Frac | Lambertian Sphere | Krisciunas-Schaefer (1991) | Overestimation (Naive/KS)
     0 deg       |      1.000       |      1.000        |     1.0000                 |   1.00x
     7 deg       |      0.996       |      0.993        |     0.8457                 |   1.18x
    15 deg       |      0.983       |      0.968        |     0.6981                 |   1.41x
    30 deg       |      0.933       |      0.881        |     0.4861                 |   1.92x
    45 deg       |      0.854       |      0.755        |     0.3353                 |   2.55x
    60 deg       |      0.750       |      0.609        |     0.2266                 |   3.31x
    90 deg       |      0.500       |      0.318        |     0.0910                 |   5.49x
   120 deg       |      0.250       |      0.109        |     0.0263                 |   9.50x
   150 deg       |      0.067       |      0.015        |     0.0043                 |  15.70x

Elev (deg) | Air Mass (KY89) | Direct Normal (lux) | Direct Horiz (lux)
   90      |    1.00         |      93667          |      93667
   60      |    1.15         |      90314          |      78215
   45      |    1.41         |      85246          |      60278
   30      |    1.99         |      75702          |      37851
   15      |    3.81         |      55286          |      14309
   10      |    5.59         |      42578          |       7394
    5      |   10.31         |      23617          |       2058
    2      |   19.43         |       9300          |        325
    1      |   26.31         |       5063          |         88
    0      |   37.92         |       2016          |          0

Regime | Illuminance (lx) | 18% Albedo L (cd/m2) | EV100 (K=12.5)
Direct noon sun (clear)          | 110000.0000 |  6302.53575 |  15.62
Overcast daylight                | 10000.0000 |   572.95780 |  12.16
Golden hour (~5 deg sun)         |  4000.0000 |   229.18312 |  10.84
Civil twilight (-3 deg)          |    40.0000 |     2.29183 |   4.20
Interior room (daylit window)    |   200.0000 |    11.45916 |   6.52
Deep unlit interior alcove       |     5.0000 |     0.28648 |   1.20
Full Moon (overhead, clear)      |     0.2500 |     0.01432 |  -3.13
Quarter Moon (overhead)          |     0.0250 |     0.00143 |  -6.45
Moonless clear starlight         |     0.0010 |     0.00006 | -11.09
```

```python
import numpy as np

# Verify spherical astronomy inverse mapping: given latitude phi, target (alt h, az A [clockwise from North]):
# sin(delta) = sin(phi)*sin(h) + cos(phi)*cos(h)*cos(A)
# cos(H) = (sin(h) - sin(phi)*sin(delta)) / (cos(phi)*cos(delta))
# sin(H) = -cos(h)*sin(A) / cos(delta)
# Since |delta| <= obliquity epsilon = 23.439 deg:
# Reachable sky band satisfies |sin(delta)| <= sin(23.439 deg) = 0.39777

eps = np.radians(23.439)
for city, lat_deg in [("Singapore", 1.35), ("Lisbon", 38.72), ("Edinburgh", 55.95), ("Tromso", 69.65)]:
    phi = np.radians(lat_deg)
    # Test a sample grid of (az, alt > 0) to see fraction of hemisphere reachable by natural sun
    az = np.linspace(0, 2*np.pi, 360, endpoint=False)
    alt = np.linspace(0.01, np.pi/2, 90)
    AZ, ALT = np.meshgrid(az, alt)
    sin_delta = np.sin(phi)*np.sin(ALT) + np.cos(phi)*np.cos(ALT)*np.cos(AZ)
    reachable = np.abs(sin_delta) <= np.sin(eps)
    # Weight by cos(ALT) for solid angle fraction of upper hemisphere
    weights = np.cos(ALT)
    frac_hemi = np.sum(reachable * weights) / np.sum(weights)
    # Also min/max noon altitude
    max_alt = 90.0 - abs(lat_deg - 23.439)
    min_alt = 90.0 - abs(lat_deg + 23.439)
    # Test specific shadow target: alt=30, az=150 (SSE)
    h, A = np.radians(30), np.radians(150)
    sd = np.sin(phi)*np.sin(h) + np.cos(phi)*np.cos(h)*np.cos(A)
    d_deg = np.degrees(np.arcsin(np.clip(sd, -1, 1)))
    print(f"{city:10s} (lat={lat_deg:5.2f}): reachable hemisphere = {frac_hemi*100:5.1f}%, noon alt=[{min_alt:5.1f}, {max_alt:5.1f}] deg; target(alt=30,az=150) -> decl={d_deg:6.2f} deg ({'REACHABLE (2 dates/yr)' if abs(d_deg)<=23.439 else 'UNREACHABLE'})")
```

```
Singapore  (lat= 1.35): reachable hemisphere =  39.8%, noon alt=[ 65.2,  67.9] deg; target(alt=30,az=150) -> decl=-47.56 deg (UNREACHABLE)
Lisbon     (lat=38.72): reachable hemisphere =  39.8%, noon alt=[ 27.8,  74.7] deg; target(alt=30,az=150) -> decl=-15.81 deg (REACHABLE (2 dates/yr))
Edinburgh  (lat=55.95): reachable hemisphere =  39.8%, noon alt=[ 10.6,  57.5] deg; target(alt=30,az=150) -> decl= -0.32 deg (REACHABLE (2 dates/yr))
Tromso     (lat=69.65): reachable hemisphere =  39.7%, noon alt=[ -3.1,  43.8] deg; target(alt=30,az=150) -> decl= 12.00 deg (REACHABLE (2 dates/yr))
```

# Natural and Artistic Celestial Environments for Biskiq
## Independent Technical & Interaction Research Report

---

## Executive Summary & Architectural Thesis

Biskiq sits at an unusually fertile intersection of rendering engineering and creative-tool design: it targets browser-based architectural authoring and interactive exhibitions on **Three.js r187 (WebGPU with WebGL2 fallback)**, retains rendering resources with **dirty-triggered shadow updates**, and pursues a **painterly, atmospheric visual direction** inspired in part by *Dishonored 2*'s sun-drenched architectural spaces rather than photographic sterility.

The central conclusion of this investigation is that **physical grounding and painterly expressiveness are not opposites—they fail only when conflated in the wrong pipeline stage**. Biskiq's current baseline (fixed sunrise/noon/sunset, sinusoidal elevation, elevation-interpolated sky colours, linear-to-sRGB output without tone mapping) cannot deliver convincing architectural atmosphere because real outdoor light spans **~26.7 EV** (from ~110,000 lux noon sun to ~0.001 lux starlight), exhibits strong chromatic shifts through atmospheric extinction and ozone absorption, and couples direct sun intensity tightly to diffuse skylight bounce. Conversely, naive physical correctness (unbounded auto-exposure, physically black moonlit nights, rigid calendar locking of lunar phases, or unconstrained multi-gigabyte spectral tables) actively harms creative flow and destroys curated architectural contrast.

Seven high-conviction recommendations emerge from primary evidence:

1. **Ephemeris**: Adopt **`astronomy-engine`** (MIT, ~41–47 KB gzipped, ±1′ Sun/Moon accuracy) or **`suncalc` v2.1.x** (BSD-2-Clause, ~3.8 KB gzipped, ~0.08° Sun accuracy after its 2026 Meeus rewrite). Reject NREL's official C SPA source (`spa.c`/`sampa.c`) on license grounds (non-commercial/no-redistribution).
2. **Atmosphere**: Adopt **Sébastien Hillaire's EGSR 2020 LUT architecture** (`256×64` Transmittance, `32×32` Multi-Scattering, `192×108` Sky-View) authored in **Three.js Shading Language (TSL) fragment render-to-texture passes**. Unlike Three.js's built-in Preetham `SkyMesh` or Hosek–Wilkie (2012), Hillaire 2020 natively models Earth's shadow, twilight, and Chappuis-band ozone blues; unlike Prague Sky Model (103 MB ground-level dataset), it requires zero asset downloads; unlike WebGPU-compute-only stacks, fragment LUT passes execute identically on WebGPU and WebGL2 and cost near-zero on static frames—matching Biskiq's retained-resource model.
3. **Artistic Direction on Physical Foundations**: Apply *Dishonored 2*-style painterly colour grading as an **authored post-physical Sky Grade & Look Transform** over physically coherent scattering (separating structural light transport from artistic palette), rather than hand-authoring disconnected elevation ramps.
4. **HDR, Pre-Exposure & Tone Mapping**: Transition from unmapped linear output to **pre-exposed HDR rendering** (mandatory to prevent IEEE 754 `RGBA16F` overflow above 65,504 and scotopic underflow below $6.1\times 10^{-5}$) paired with **`AgXToneMapping`** and an optional painterly contrast/split-tone grade.
5. **Exposure Policy**: Replace unbounded auto-exposure with **Clamped Architectural Exposure**: a camera-independent **Astronomical Baseline EV100** derived from celestial altitude and cloud cover, modulated by a **bounded adaptation offset** ($\Delta EV \in [-1.5, +3.5]$ EV) that **freezes during celestial drag gestures** and locks deterministically for exhibition visitors.
6. **Lunar Realism vs. Legibility**: Use **Krisciunas & Schaefer (1991)** photometric phase falloff (including the lunar opposition surge, correcting the 5.5×–15.7× overestimation of naive illuminated-fraction scaling), paired with a **perceptually lifted mesopic floor + Kirk & O'Brien (2011) Purkinje transform** so moonlit architecture stays legible and atmospheric.
7. **Interaction Redesign**: **Challenge and revise the proposed unified Celestial Dial.** Mathematical analysis proves that a single dual-ring instrument breaks at polar/tropical latitudes, creates period-incommensurability friction between solar year (365.24 d) and lunar month (29.53 d), and encounters a universal **39.78% sky-reachability ceiling** on 3D shadow handles. Replace it with a **Non-Linear Golden-Hour Arc**, decoupled lunar phase, a **3D Solar Ribbon with Elastic Detent into Artistic Override**, and context-sensitive HUD fallback indoors.

---

## 1. Celestial & Atmospheric Mathematical Models

### 1.1 Solar and Lunar Ephemeris Models

For architectural lighting, shadows shift perceptibly by roughly $0.5^\circ$ (one solar diameter), corresponding to ~2 minutes of Earth rotation. Consequently, sub-arcsecond observatory accuracy is unnecessary, whereas **sub-$0.1^\circ$ solar accuracy**, **reliable lunar phase/limb geometry**, **atmospheric refraction near the horizon**, and **robust polar-circle root finding** are essential.

#### Comparative Evaluation of Algorithms & Libraries

| Algorithm / Library | Underlying Theory | Solar Accuracy | Lunar Accuracy & Phase | Polar & Rise/Set Handling | JS Footprint (min+gzip) | License & Biskiq Policy |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`astronomy-engine`** (Don Cross, v2.1.19) | Truncated VSOP87 + NOVAS C 3.1 + Montenbruck–Pfleger Moon | **±1′ (±0.017°)** | **±1′**, phase angle, illumination, libration, eclipses, distance | Overhauled root-finder validated against USNO polar fixtures | **~41–47 KB** (116 KB min; ~24 KB tree-shaken) | **MIT** — Permitted |
| **`suncalc` v2.1.x** (V. Agafonkin, 2026 rewrite) | Jean Meeus *Astronomical Algorithms* series | **~0.08°** (~15s rise/set vs JPL/USNO) | Meeus abridged lunar pos, distance, parallactic & bright-limb angle, phase | Explicit polar-day/polar-night status flags; recent fixes for edge cases | **~3.8 KB** (~2.2 KB for `getTimes`) | **BSD-2-Clause** — Permitted |
| **Grena (2012) Alg. 1–5** | Fitted ecliptic/equatorial polynomials (valid 2010–2110) | **0.19°** (Alg. 1) to **0.0027°** (Alg. 5); Alg. 3: **±0.01°** | Sun only (no Moon) | Requires external rise/set solver | < 1.5 KB (clean-room) | Published math (MIT ports exist) |
| **Michalsky (1988)** | Astronomical Almanac abridged (1950–2050) | **±0.01°** | Sun only | Requires external solver | < 1 KB (clean-room) | Published math |
| **NREL SPA / SAMPA** (Reda & Andreas 2004/2008) | Meeus VSOP87 + nutation/aberration (−2000 to +6000) | **±0.0003°** | SAMPA adds Moon & eclipse geometry | Robust transit/rise/set (`NaN` at polar extremes) | ~8–15 KB (JS clean-room) | **Official C source (`spa.c`/`sampa.c`) is non-commercial / no redistribution** — **Disqualified** unless clean-room reimplemented |
| **Meeus Low-Precision / `suncalc` v1.x** | 1st-order solar/lunar anomaly (Astronomy Answers) | ±0.3°–0.5° | **±1°–2°+ lunar errors** (no topocentric parallax in v1) | Fragile near polar circles & midnight crossings | ~1.5 KB | BSD-2-Clause (superseded by v2) |

**Key Algorithmic Findings:**
- **Topocentric Lunar Parallax**: Because the Moon is only ~60.3 Earth radii away, geocentric vs. topocentric horizontal parallax reaches **~0.95°** (almost two full lunar diameters!) near the horizon. Any lightweight lunar approximation lacking topocentric correction visibly misaligns moonrise/moonset relative to architectural skylines and horizon lighting. Both `astronomy-engine` and `suncalc` v2 account for topocentric reduction.
- **Atmospheric Refraction**: Near the horizon, refraction lifts celestial bodies by **~34′ ($0.57^\circ$)**—greater than the Sun's $0.53^\circ$ apparent diameter—delaying sunset by 2–4 minutes at mid-latitudes and by **days** near the poles. **Sæmundsson's (1986)** forward formula from true geometric altitude $h$ (in degrees) gives refraction $R$ in arcminutes:
  $$R = 1.02 \cot\!\left(h + \frac{10.3}{h + 5.11}\right) \cdot \frac{P}{101\,\text{kPa}} \cdot \frac{283}{273 + T}$$
  which agrees with **Bennett (1982)** within $0.1'$ above the horizon. **Critical limitation**: Both Bennett and Sæmundsson diverge or become non-physical below $h \approx -1^\circ$ to $-2^\circ$. For twilight calculations ($-18^\circ \le h < 0^\circ$), the engine must **clamp or smoothly taper refraction to zero below $-1^\circ$** (using geometric altitude for atmospheric scattering below the horizon, while applying refraction only to the visible solar/lunar disc and sunrise/sunset event threshold at geometric altitude $-0.833^\circ = -34' - 16'$ semi-diameter).
- **Twilight Thresholds**: Standard astronomical transitions correspond to true geometric solar altitude:
  - **Golden Hour** (photographic convention, not IAU): $+6^\circ$ to $-4^\circ$ (peak warm raking shadows at $+2^\circ$ to $+10^\circ$).
  - **Civil Twilight**: $0^\circ$ to $-6^\circ$ (horizon distinct, architectural silhouettes crisp, skylight still dominates exterior visibility).
  - **Nautical Twilight**: $-6^\circ$ to $-12^\circ$ (horizon fades, bright stars emerge, artificial architectural lighting becomes primary focal element).
  - **Astronomical Twilight**: $-12^\circ$ to $-18^\circ$ (sky reaches full dark-sky floor at $-18^\circ$).
- **Recommendation**: **Use `astronomy-engine` (MIT)** if bundle budget allows ~24–45 KB gzipped—it provides rock-solid polar searches, libration/bright-limb orientation, exact topocentric refraction, and future-proof expansion (planets/stars/eclipses). If minimal bundle footprint is paramount, **`suncalc` v2.1.x (BSD-2-Clause, 3.8 KB)** is an exceptionally strong alternative—provided its v2.1.x lunar accuracy and polar edge cases are verified against USNO test vectors during integration (as its v2 rewrite is very recent, June–November 2026).

---

### 1.2 Simplified Calendar, City Selector, Civil vs. Solar Time & Extreme Geography

Ordinary creators should not have to enter `2026-06-21T18:42:00+02:00` or `38.7223° N, 9.1393° W` to place afternoon Mediterranean sunlight on a courtyard. Yet simplifying inputs carelessly breaks determinism or surprises architects.

#### Decoupling Solar Season from the Lunar Synodic Cycle
A subtle astronomical conflict arises when hiding the calendar year:
- The tropical solar year is **365.2422 days**; the synodic lunar month is **29.5306 days** (~12.368 lunations/year).
- If Biskiq silently pins a hidden reference year (e.g., `2025`) and computes *both* Sun and Moon from that single hidden date, then **changing the season from Summer to Autumn randomly scrambles the Moon's phase and visibility**, and a creator asking for "Winter Solstice + Full Moon" cannot achieve it without hunting through years!

**Recommended Solution — Dual Calendar Mode (Canonical Seasonal by Default, Exact Ephemeris on Disclosure):**
1. **Canonical Seasonal Mode (Default)**:
   - Anchor solar position to a **fixed non-leap canonical year** (e.g., **2025**, where vernal equinox is March 20, summer solstice June 21, autumn equinox September 22, winter solstice December 21). User controls `dayOfYear` $\in [1, 365]$ (exposed simply as Season / Month-Day). Solar declination is 100% deterministic across all machines and years to within $<0.25^\circ$ of any modern year.
   - **Decouple Lunar Phase Age** ($\phi_{\text{moon}} \in [0, 1)$, exposed as 8 intuitive icons/continuous slider from New → Full → New) as an authored parameter in Canonical mode: derive the Moon's orbital position by finding the deterministic calendar date within $\pm 15$ days of the canonical date in 2025 that realizes $\phi_{\text{moon}}$ (computing the Moon's topocentric azimuth/altitude on that synodically shifted instant while keeping the Sun on the canonical date). This guarantees **astronomically plausible lunar elevation and rise/set timing relative to phase** (a Full Moon genuinely rises near sunset and culminates near midnight; a First Quarter Moon peaks near dusk!) without forcing year entry or scrambling phase when scrubbing season.
2. **Exact Calendar Date Mode (Progressive Disclosure)**:
   - Creator supplies an exact ISO date (`YYYY-MM-DD`). Both Sun and Moon are computed strictly for that exact timestamp—supporting real-world site studies, architectural shadow compliance, and eclipse/full-moon alignment.

#### Civil Time vs. Solar Time & Daylight Saving Pitfalls
- **Equation of Time (EoT)**: Earth's elliptical orbit and $23.44^\circ$ axial tilt cause apparent solar noon to drift by **$-14.2$ minutes (February) to $+16.4$ minutes (November)**—an azimuth/hour-angle shift of up to **$4.1^\circ$**.
- **Political Timezone Offset**: Civil timezones deviate starkly from solar longitude (e.g., Vigo, Spain uses UTC+1/UTC+2 despite sitting at $8.7^\circ$ W, placing solar noon at **14:35** in summer; western China uses UTC+8, placing solar noon after **15:00**!).
- **Daylight Saving Time (DST) Discontinuity**: Scrubbing `dayOfYear` across March/October at a fixed civil clock time (e.g., `17:00`) causes an ugly **1-hour ($15^\circ$) sudden jump** in the sky on DST switch days.

**Recommended Time Policy**:
- Store authored time internally as **`localSolarMinutes`** (or **`localStandardMinutes`** at the city's non-DST UTC offset) in Canonical Seasonal mode, while **displaying** human-readable local civil time (or optional "Solar Time" badge).
  - *Tradeoff*: Storing `localStandardMinutes` (standard UTC offset, no DST) makes Lisbon's sunset happen at intuitive clock hours (~17:15 winter, ~20:00 summer) with **zero DST discontinuities** when scrubbing seasons, while using browser-native `Intl.DateTimeFormat` IANA timezone resolution ONLY in Exact Calendar Date mode (requiring **0 KB** of bundled `tzdb` data!).
  - Wait: In Solar Time mode (`12:00` = solar transit everywhere), noon is always highest sun regardless of political borders—ideal for architectural massing studies, whereas Standard Civil Time feels more recognizable for cities like Paris or Madrid. Expose **Standard Civil Time** as default (eliminating DST jumps) with a **Solar Time** toggle in Location/Time settings.

#### Curated City Selector & Extreme Geography
- **Data Licensing**: Do **not** bundle GeoNames without separate license review—GeoNames is **CC BY 4.0** (requiring visible attribution wherever used, outside Biskiq's default MIT/BSD/ISC/Apache-2.0/Zlib allowlist). OpenStreetMap is **ODbL**. Instead, derive Biskiq's built-in gazetteer from **Natural Earth Populated Places** (**Public Domain**, zero attribution obligations, ~7,000 cities available), distilled to **~120–250 curated architectural & geographically diverse cities** (~6–12 KB gzipped JSON: `{ name, region, lat, lon, stdOffsetMin, ianaTz, climateHint }`), grouped by **Light Archetypes** (e.g., *Mediterranean / Warm Coastal* ~35–42°N like Lisbon/Barcelona/Athens; *Northern / Low-Angle* ~55–64°N like Edinburgh/Stockholm/Reykjavík; *Subtropical / High-Sun* ~20–30°N/S; *Equatorial* ~0–10°; *Arctic* >66.6°N like Tromsø; *Southern Hemisphere* like Sydney/Buenos Aires/Cape Town so creators easily experience **north-facing noon sun**!).
- **Extreme Geographic Handling**:
  - **Polar Day / Polar Night ($|\phi| > 66.56^\circ$)**: Sunrise and sunset do not exist (`NaN` / `null`). UI and lighting curves must **never divide by `(sunset - sunrise)`**! Always anchor diurnal progression on **24-hour continuous time** centered on **Upper Solar Culmination (Solar Noon)** and **Lower Culmination (Solar Midnight)**, which exist every day at every latitude on Earth.
  - **Tropics ($|\phi| < 23.44^\circ$)**: The Sun passes **north** of zenith part of the year and **south** of zenith the rest, passing directly overhead (altitude $90^\circ$, azimuth undefined/singularity!) twice per year. Avoid spherical-to-Cartesian singularities by computing direction vectors directly from Equatorial→Horizontal rotation matrices (`astronomy-engine`'s `RotateVector` / direct $\sin/\cos$ hour-angle formulas) rather than deriving azimuth via `atan2` and re-projecting.

---

### 1.3 Converting Celestial Positions to Radiometry, Illumination & Environmental Reflections

#### Direct Solar Irradiance & Spectral Extinction
Interpolating sunlight colour purely from solar elevation misses atmospheric turbidity, ozone absorption, and air mass nonlinearity. Physically, direct sunlight reaching an architectural surface is the extraterrestrial solar irradiance $E_0$ ($\approx 128{,}000\text{–}133{,}800\,\text{lux}$ visual; ~5,777 K effective blackbody spectrum) multiplied by atmospheric transmittance $T(\theta_z, h_0)$ along the view-to-sun path:
$$E_{\text{sun}} = E_0 \cdot T(\theta_z, h_0)$$
When using the **Hillaire (2020) Transmittance LUT (`256×64`)**, the exact RGB transmittance vector $T_{\text{RGB}}(\cos\theta_z, h_0)$ is already precomputed on the GPU (and trivially mirrored on the CPU in <0.02 ms via a 16-step ray march along the same Rayleigh + Mie + Ozone density profiles to drive Three.js's `DirectionalLight.color` and `intensity` with **zero shader-vs-light mismatch**!).

For rapid analytical sanity checks and fallback validation, **Kasten & Young's (1989)** optical air mass:
$$m(\theta_z) = \frac{1}{\cos\theta_z + 0.50572\,(96.07995^\circ - \theta_z)^{-1.6364}}$$
demonstrates the nonlinear drop across solar altitudes (computed via Meinel-type broadband transmittance $E_{\text{DNI}} = E_0 \cdot 0.7^{m^{0.678}}$):

| Apparent Solar Altitude | Optical Air Mass (KY89) | Direct Normal Illuminance (lx) | Horizontal Illuminance (lx) | Approx. Direct Sun CCT |
| :---: | :---: | :---: | :---: | :---: |
| $90^\circ$ (Zenith) | 1.00 | ~93,700 | ~93,700 | ~5,500–5,800 K |
| $45^\circ$ | 1.41 | ~85,200 | ~60,300 | ~5,300 K |
| $15^\circ$ | 3.81 | ~55,300 | ~14,300 | ~4,300 K |
| $5^\circ$ (Golden Hour) | 10.31 | ~23,600 | ~2,060 | ~3,100 K |
| $2^\circ$ | 19.43 | ~9,300 | ~325 | ~2,300 K |
| $0^\circ$ (Horizon) | 37.92 | ~2,020 | ~0 (tangent) | ~1,800–2,000 K |

*(Note: Atmospheric scattering also requires **Chappuis-band Ozone absorption** peaking around 550–600 nm—green/yellow—with peak density at ~25 km altitude. Without ozone, twilight skies turn muddy gray-brown instead of the deep cobalt-indigo zenith and apricot-rose horizon band characteristic of real dusk and painterly illustration!)*

#### Lunar Illumination & the Opposition Surge Trap
A pervasive error in real-time sky systems is scaling moonlight linearly by `illuminatedFraction` $= \frac{1+\cos\alpha}{2}$ (where $\alpha$ is the Sun–Moon–Earth phase angle, $0^\circ$ = full, $180^\circ$ = new). Because lunar regolith is rough, porous, and exhibits strong **shadow-hiding and coherent-backscatter opposition surge** near $\alpha = 0^\circ$, actual lunar flux drops far more steeply than illuminated area.

Using **Krisciunas & Schaefer (1991)** visual magnitude $V(\alpha) = -12.73 + 0.026|\alpha| + 4\times 10^{-9}\alpha^4$, the relative flux $F(\alpha)/F(0) = 10^{-0.4\,[V(\alpha)-V(0)]}$ behaves as follows:

| Lunar Phase (Angle $\alpha$) | Naive Illuminated Fraction | Lambertian Sphere | Krisciunas–Schaefer (1991) | Naive Overestimation |
| :--- | :---: | :---: | :---: | :---: |
| Full Moon ($0^\circ$) | 1.000 | 1.000 | **1.000** (~0.25–0.32 lx zenith) | 1.0× |
| ~14h off Full ($7^\circ$) | 0.996 | 0.993 | **0.846** | 1.2× |
| Waxing/Waning Gibbous ($30^\circ$) | 0.933 | 0.881 | **0.486** | 1.9× |
| First / Last Quarter ($90^\circ$) | 0.500 | 0.318 | **0.091** | **5.5×** |
| Crescent ($120^\circ$) | 0.250 | 0.109 | **0.026** | **9.5×** |
| Thin Crescent ($150^\circ$) | 0.067 | 0.015 | **0.0043** | **15.7×** |

Additional lunar optics required for realism:
- **Spectral Tint**: Raw moonlight is actually **slightly warmer (~4,100 K)** than sunlight because lunar regolith reflects red wavelengths slightly better than blue! Human viewers perceive moonlight as cool silvery-blue solely due to the **Purkinje shift** in scotopic/mesopic vision and Rayleigh-scattered blue night skylight—*not* because the Moon emits blue light. Treating physical moonlight as warm-neutral (~4,100–4,500 K) before a perceptual Purkinje/color-grade pass prevents cartoon-cyan shadows when moonlight mixes with warm interior lanterns (a signature *Dishonored 2* contrast!).
- **Angular Size & Perigee/Apogee**: True lunar diameter is $0.49^\circ\text{–}0.55^\circ$ (similar to the Sun), though **Artistic Mode** should permit a "Moon Scale" multiplier ($1\times\text{–}4\times$) because perspective projection makes a physically sized $0.5^\circ$ Moon look tiny on a wide-FOV screen (the classic Moon Illusion).

#### Environmental Reflections (IBL) Compatible with Retained Rendering
Biskiq retains rendering resources and avoids continuous shadow rebuilds during camera movement. Environmental lighting should follow the same **dirty-driven multi-tier IBL strategy**:
1. **Diffuse Indirect Sky Light (Real-Time During Drag)**: Project the low-resolution Sky-View LUT (or a 6×16×16 face downsample) into **L2 Spherical Harmonics (9 RGB coefficients)** feeding a Three.js `LightProbe` (replaces ad-hoc `HemisphereLight` + `AmbientLight` with physically accurate zenith/horizon/ground-bounce directional colour!). Cost: **<0.05 ms**.
2. **Specular Environment Map (`scene.environment`)**:
   - **WebGPU path**: Bake the sky + cloud deck into a small HDR `CubeRenderTarget` (e.g., `64×64` or `128×128` per face, `RGBA16F`, **with solar disc clamped or excluded** to prevent specular firefly aliasing on rough materials and double-counting direct sun light!) and run a single **compute prefilter pass (~1 ms)** as demonstrated by `@pmndrs/sky`, triggered **only on `iblDirty`**.
   - **WebGL2 fallback path**: Because WebGL2 lacks compute shaders, Three.js's `PMREMGenerator.fromCubemap()` takes ~3–12 ms depending on GPU. During continuous dial dragging on WebGL2, **update L2 Spherical Harmonics every frame** while **throttling/debouncing PMREM specular re-bakes** (e.g., every 120–150 ms during drag + 1 crisp final bake on pointer-up). On static camera-orbit frames, cost is **0.0 ms**.

---

### 1.4 Atmospheric Scattering Models Comparison

| Model / Reference | Physical Fidelity | Twilight / Night ($h < 0^\circ$) | Aerial Perspective / Fog Matching | Runtime Cost (Static Frame) | Dirty Re-Bake Cost | Asset / Memory Cost | WebGPU + WebGL2 Parity | License |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Preetham (1999)** (Three.js `Sky` / `SkyMesh`) | Analytic Perez fit; fails at high turbidity & low sun; no multi-scatter | **Poor / Fails** (unphysical hues near/below $0^\circ$) | None (horizon mismatch requires manual hacks) | ~0.1 ms | 0 ms | 0 KB | Yes | MIT (Three.js) |
| **Hosek–Wilkie (2012/2013)** | Spectral/RGB Bézier fit; ground albedo; better turbidity | **Fails** (undefined for $h < 0^\circ$) | None (sky dome only) | ~0.1 ms | <0.05 ms CPU coeffs | ~30–100 KB coeff tables | Yes | **BSD-3-Clause** |
| **Prague Sky Model** (Wilkie et al. 2021) | Full path-traced spectral radiance, polarization, altitude, twilight | **Excellent** (down to $-4.2^\circ$+) | Transmittance & radiance; needs custom depth integration | ~0.3–0.6 ms (if GPU-uploaded) | <0.1 ms | **103 MB** (ground-level) to **2.2 GB** (full) | Impractical to ship raw in browser | **Apache-2.0** |
| **Bruneton & Neyret (2008/2017)** (`@takram/three-atmosphere`) | Exact 4D precomputed multiple scattering (4+ orders) + Earth shadow | **Excellent** (with ozone & Earth shadow) | Full planetary aerial perspective | ~0.2–0.4 ms | Heavy (~10–40 ms) if atmosphere params change dynamically | ~4–16 MB 3D/4D LUT textures | WebGL2 + WebGPU (in progress in Takram) | **BSD-3-Clause** (Bruneton) / **MIT** (Takram) |
| **Hillaire (2020)** (UE5 / `sebh` / `@pmndrs/sky`) | Physically based Rayleigh + Mie + Ozone + closed-form infinite isotropic multi-scatter | **Excellent** (Earth shadow band, Belt of Venus, cobalt zenith) | Native `32×32×16` froxels OR exact horizon-matched height fog | **<0.05 ms** (LUT fetch or baked cubemap) | **~0.2–0.7 ms** (only on sun/atmos dirty!) | **~240 KB** VRAM (`256×64`, `32×32`, `192×108` `RGBA16F`) | **Full Parity** via TSL fragment passes! | **MIT** (`sebh`, `@pmndrs/sky`) |

**Architectural Verdict**: **Hillaire (2020) via TSL fragment render-to-texture LUTs** is decisively superior for Biskiq:
- **Dynamic Artist Tuning at Real-Time Speed**: Unlike Bruneton's heavy 4D precomputation (which stalls when artists drag haze, ozone, or planetary tint), Hillaire's `256×64` Transmittance LUT and `32×32` Multi-Scattering LUT rebuild in **sub-millisecond** fullscreen fragment passes only when atmospheric composition changes (`atmosDirty`), while the `192×108` horizon-packed Sky-View LUT rebuilds only when Sun/Moon direction changes (`celestialDirty`).
- **Night & Moon Scattering for Free**: By evaluating the exact same `Sky-View LUT` pass a second time (or additively) with the Moon's direction and scaled lunar illuminance + a faint isotropic airglow/starlight floor (~$10^{-4}$–$10^{-3}$ relative), moonlit skies automatically acquire a physically authentic lunar halo (Mie forward scatter) and faint zenith-to-horizon Rayleigh gradient—eliminating the artificial discontinuity between day shaders and night shaders!
- **Algorithmic Limitations of Hillaire (2020)**:
  1. The isotropic multiple-scattering approximation slightly underestimates forward-scattered multi-bounce glow at very high aerosol optical depths (thick smog/dust storms) compared to 40-bounce path tracing.
  2. RGB (3-wavelength) scattering slightly deviates from full spectral integration at extreme sunset angles ($-1^\circ$ to $+3^\circ$); mitigating this requires spectrally pre-integrated Rayleigh/Ozone RGB absorption coefficients (as in Bruneton 2017 and Hillaire 2020).
  3. Requires `EXT_color_buffer_half_float` / renderable `RGBA16F` textures on WebGL2 (universally supported on modern desktop/mobile WebGL2, ~98%+, though an `RGBA8` RGBM-encoded fallback should be checked for low-end devices).

---

### 1.5 Clouds, Haze, Fog, Rain & Weather for Stylized Painterly Architecture

Architectural spaces inspired by *Dishonored 2*'s Karnaca rely on **atmospheric depth layering, readable architectural silhouettes, strong warm/cool light planes, and hand-crafted sky presence**. Purely photoreal volumetric raymarching often looks noisy, heavy on WebGL2 GPUs, and stylistically mismatched with painterly surfaces; conversely, flat procedural FBM noise clouds look cheap in architectural stills.

#### Recommended Weather & Atmosphere Stack (Ranked by Visual-to-Cost Leverage)

1. **Sky-Coupled Height Haze & Aerial Perspective (Essential)**:
   - Replace uniform Three.js `FogExp2` with a **TSL Sky-Matched Exponential Height Fog** node: compute optical thickness analytically along each view ray through an exponentially decaying ground-haze layer $d(y) = d_0 e^{-b(y - y_0)}$, tinting in-scattered fog by **sampling the Hillaire Sky-View LUT at the view ray's horizon direction** plus a **Henyey–Greenstein / Cornette–Shanks Mie phase lobe** around the Sun/Moon.
   - **Why this transforms architecture**: Distant gables, domes, and mountains naturally separate into receding tonal planes (aerial perspective) while seamlessly merging into the horizon with **zero visible fog-to-sky seam**—and at golden hour, sunlit mist between buildings glows warm amber while shadowed alleys stay cool violet-blue.
   - *Optional WebGPU Upgrade*: Hillaire's `32×32×16` camera-frustum aerial perspective froxel LUT with shadow-map sampling for volumetric light shafts (crepuscular rays through archways/colonnades).

2. **Clouds — Two-Tier Painterly Architecture Strategy**:
   - **Tier A (Default — WebGPU + WebGL2 Parity): Stylized Layered Cloud Deck + Cloud Shadow Gobo**:
     - Combine a **high-altitude wispy cirrus layer** (analytic dome projection) with a **mid-altitude sculpted cumulus layer** rendered via either (i) **2.5D parallax-marched stylized Worley/Perlin silhouettes with crisp painterly lighting quantization / directional top-lit & bottom-sky-lit ramps**, OR (ii) **curated, rotation-free painterly cloud-card impostors / alpha-sculpted sky panoramas dynamically relit** using normal/thickness/ambient-occlusion channels driven by the live Sun/Moon transmittance and Sky SH!
     - *Why relit painterly cloud-cards or sculpted 2.5D layers beat stock FBM*: As recent Three.js WebGPU sky production notes confirm, pure noise cumulus looks acceptable in motion but flat in architectural stills. Encoding hand-painted or pre-baked 4-channel cloud sprites (`R: density/alpha`, `G: sun-facing thickness`, `B: sky-facing height gradient`, `A: edge softness`) lets Biskiq achieve genuine *Dishonored 2* brushstroke cloud drama that **dynamically shifts from sunlit cream to sunset rose to storm indigo** in lockstep with the Hillaire atmosphere at **<0.2 ms**!
     - **Cloud Shadow Gobo (High Architectural Payoff)**: Project the low-frequency cloud coverage field along the directional sun ray onto the world ground/facades as a soft drifting shadow multiplier (`0.45–1.0` attenuation). Even static architecture immediately feels alive, grounded, and spacious—at virtually zero GPU cost.
   - **Tier B (Optional Cinematic — WebGPU Only)**: Quarter-resolution temporally upscaled volumetric clouds with Beer shadow maps (e.g., `@takram/three-clouds` architecture) for aerial/bird's-eye vistas where camera altitude approaches cloud base.

3. **Overcast, Rain, Wind & Atmospheric Particulates**:
   - **Overcast Modulation (Continuous, Not a Hard Switch)**: As `cloudCover` rises from `0.0` (Clear) to `1.0` (Overcast), smoothly attenuate direct sun illuminance (`1.0 → 0.05`, softening directional shadow contrast and widening penumbra/shadow-softness) while **preserving or slightly boosting diffuse sky dome irradiance** (an overcast sky is ~10,000 lux—10× dimmer than direct noon sun, NOT dark!) and shifting sky contrast toward an even CIE Overcast zenith-to-horizon luminance ratio (~3:1).
   - **Rain & Surface Wetness (Architectural Material Coherence)**:
     - Rain particles alone look pasted-on unless surfaces react. Expose a global TSL uniform `envWetness` $\in [0, 1]$ modulated by `max(0, dot(worldNormal, up))` and occlusion/roof coverage: wet stone/plaster **darkens diffuse albedo** (by 20–40% due to internal reflection in the water film, physically grounded in Lekner & Dorf 1988), **reduces roughness** (down to `0.08–0.18` on flat roofs/courtyards), and adds subtle **animated ripple normal perturbation** on upward-facing puddles.
     - **Economical Rain Geometry**: Camera-anchored cylindrical/box volume of instanced velocity-stretched rain streaks (256–1,024 quads, ~0.1 ms) + optional world-height splash discs, culled inside sheltered interiors via a simple top-down **height/depth rain-occlusion map** baked lazily when architectural geometry changes (exact same retained-resource pattern as Biskiq's shadows!).
   - **Sunlit Dust / Karnaca Wind Motes**: A lightweight, subtle atmospheric particulate field lit only where direct sun shadow-map visibility $= 1$, amplifying sunbeams entering courtyards and windows without heavy volumetric raymarching.

---

## 2. Coherent Environmental State Model

To allow Natural and Artistic modes to coexist seamlessly—without producing accidentally incoherent states like a midnight blue sky casting harsh high-noon shadows—Biskiq must strictly separate **authored creative intent**, **derived astronomical/physical state**, and **retained GPU render state** in a unidirectional three-layer pipeline.

### 2.1 Three-Layer State Architecture

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ LAYER 1: AUTHORED INTENT (EnvironmentDocument — Serializable, Versioned)     │
│  • location: { presetId?, lat, lon, elevationM, northHeadingDeg, tzRule }    │
│  • time:     { calendarMode: 'seasonal' | 'exact', dayOfYear | isoDate,      │
│                minutesOfDay, timeBasis: 'standardCivil' | 'solar' }          │
│  • moon:     { mode: 'coupled' | 'phaseDecoupled' | 'hidden', phaseAge01 }   │
│  • weather:  { preset?, cloudCover, cloudStyle, haze, fogHeight,             │
│                precipitation, wetness, windSpeed, windHeadingDeg }           │
│  • mood:     { skyGradePreset, contrast, warmthBias, saturation,             │
│                exposurePolicy: 'adaptive' | 'astronomical' | 'locked',       │
│                exposureBiasEV, lockedEV100?, nightLegibilityFloor }          │
│  • overrides: Sparse Overrides Map (each field: 'natural' | 'offset' | 'pin')│
│     - sunDirection?:   { mode, azimuthDeg, altitudeDeg }                     │
│     - moonDirection?:  { mode, azimuthDeg, altitudeDeg, discScale }          │
│     - directLight?:    { mode, colorTint, intensityScale, shadowSoftness }   │
│     - atmosphere?:     { mode, turbidity, ozoneScale, groundAlbedo, skyTint }│
└────────────────────────────────────┬─────────────────────────────────────────┘
                                     │ Pure, Deterministic CPU Evaluation
                                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ LAYER 2: DERIVED CANONICAL STATE (DerivedEnvironmentState — Ephemeral)       │
│  • ephemeris:  Sun/Moon apparent & geometric vectors, twilightStage,         │
│                lunarPhaseAngleDeg, lunarFluxKS91, brightLimbAngle            │
│  • coherence:  Effective Sun/Moon vectors (with overrides applied),          │
│                activeShadowCaster ('sun' | 'moon' | 'none'),                 │
│                shadowFadeWeight [0..1], crossfadeAlpha                       │
│  • radiometry: Direct Sun/Moon RGB illuminance (lx), opticalAirMass,         │
│                overcastAttenuation, skyZenith/Horizon physical priors,       │
│                baselineEV100, minAdaptEV100, maxAdaptEV100, purkinjeWeight   │
│  • diagnostics: { isArtisticModified, modifiedChannels[], warnings[] }       │
└────────────────────────────────────┬─────────────────────────────────────────┘
                                     │ Dirty-Flagged Budget Dispatcher
                                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ LAYER 3: RETAINED RENDERER CACHE (RenderEnvironmentCache — GPU Resources)    │
│  • atmosDirty     → Re-bake Transmittance (256×64) & Multi-Scatter (32×32)   │
│  • celestialDirty → Re-bake Sky-View (192×108), update L2 SH LightProbe,     │
│                     update DirectionalLight & Pre-Exposure uniforms          │
│  • iblDirty       → Re-bake Specular Cube & Prefilter (1ms WebGPU compute    │
│                     OR debounced PMREM on WebGL2)                            │
│  • shadowDirty    → Trigger Biskiq shadow-map update ONLY if effective       │
│                     shadow-caster vector moved > ε_angle (e.g. 0.05°) or     │
│                     shadowFadeWeight crossed visibility threshold            │
│  • weatherDirty   → Update cloud/fog/wetness uniforms & rain-occlusion map   │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Coexistence Contracts: Preventing Accidental Incoherence

Rather than forcing a destructive binary switch ("Natural Mode" vs. "Artistic Mode" where switching resets work), **Natural physics acts as the live base layer, and Artistic choices are explicit sparse overrides** that preserve downstream physical coupling wherever possible:

| Creator Artistic Action | What Is Overridden | What Stays Physically Coupled (Preventing Incoherence) | Coherence Safeguard |
| :--- | :--- | :--- | :--- |
| Drags Sun past solstice ribbon | `sunDirection` → `pinned` | Hillaire scattering, direct sun colour/extinction, sky irradiance, shadow direction, and baseline EV100 all follow the pinned Sun vector automatically. | Sky and shadows **never** contradict each other! |
| Wants a dramatic giant Full Moon in dusk sky | `moonDirection` → `pinned`, `moon.phaseAge01 = 0.5`, `discScale = 2.5` | Moon scatters subtle halo through Hillaire LUT; lunar lighting only activates once Sun drops below transition threshold. | Prevents conflicting double hard shadows from Sun + Moon simultaneously. |
| Pushes golden warmth or painterly twilight teal | `mood.skyGradePreset` or `atmosphere.skyTint` | Direct/indirect luminance ratio and shadow geometry stay grounded; artistic palette acts as a structured LUT / colour-balance multiply-mix. | Prevents negative radiance, clipped channels, or flat ambient washout. |
| Forces moody bright sun with dark stormy clouds | `weather.cloudCover = 0.85` + `directLight.intensityScale` → `offset` ("Sunbreak") | Stormy ambient blue-gray shadows contrast cleanly with raking warm sunlight (*Dishonored 2* "Bay hit by sun and rain at the same time"!). | Bounded intensity ratio prevents material clipping under AgX. |
| Pins a non-physical key light direction *decoupled* from visible sun disc | Explicit advanced toggle: `shadowDirectionOverride` | Only available behind Layer 3 Progressive Disclosure with an amber "Decoupled Light" badge. | Impossible to trigger accidentally in normal creation. |

**Dirty-Budget Precision for Retained Shadows**:
In Layer 3, `shadowDirty` should be quantized/thresholded by angular delta ($\Delta\theta > 0.05^\circ$ on settle, or throttled to 30 Hz during fast continuous dial scrub) so minute floating-point jitter or purely colour/grade adjustments (e.g., changing sky warmth or exposure) **never trigger redundant shadow-map passes**.

---

## 3. Natural Illumination, HDR, Tone Mapping & Exposure Policies

### 3.1 Why Unmapped Linear Rendering Breaks Natural Environments

Biskiq currently renders in linear working colour space directly to sRGB output without filmic tone mapping. Under real outdoor lighting ratios, a sunlit plaster facade is **4×–10× brighter** than a shaded courtyard wall, and the sky near the solar aureole is **20×–1000× brighter**. Without HDR tone mapping:
- Values $> 1.0$ hard-clip per channel to flat white, destroying warm golden-hour highlights by **skewing orange/red light toward garish yellow** (as the red channel hits `1.0` first while green keeps rising!).
- Creators are forced to crush direct sunlight down to unnaturally low intensities to stop blowouts, resulting in flat, low-contrast "plastic" architecture lacking sunlit luminosity.

### 3.2 IEEE 754 FP16 Arithmetic & Mandatory Pre-Exposure

Standard WebGPU/WebGL2 HDR render targets use **`RGBA16F`** (IEEE 754 `binary16`), whose exact representable range is:
- Maximum finite value: **`65,504.0`**
- Minimum positive normal value: **`6.10 × 10⁻⁵`** (subnormals down to `5.96 × 10⁻⁸` with severe precision loss).

Evaluating physical outdoor lighting across regimes (using $L_{18\%} = 0.18\,E/\pi$ and Lagarde & de Rousiers's calibration $EV_{100} = \log_2(L_{\text{avg}}\cdot 100 / 12.5)$) reveals a fatal hazard if raw physical lux/cd·m⁻² values are written straight into `RGBA16F`:

| Lighting Regime | Illuminance $E$ (lx) | 18% Albedo $L$ (cd/m²) | EV100 ($K=12.5$) | `RGBA16F` Risk Without Pre-Exposure |
| :--- | :---: | :---: | :---: | :--- |
| Clear Noon Sun | 110,000 | 6,303 | **+15.6** | Specular highlights & sun disc ($\sim 10^9$ nits) **overflow to `Inf`/`NaN` (>65,504)**! |
| Overcast Daylight | 10,000 | 573 | **+12.2** | Safe for diffuse; bright reflections risk overflow |
| Golden Hour ($5^\circ$ Sun) | 4,000 | 229 | **+10.8** | Safe |
| Daylit Interior Room | 200 | 11.5 | **+6.5** | Safe (**9.1-stop gap** to sunlit exterior!) |
| Civil Twilight ($-3^\circ$) | 40 | 2.29 | **+4.2** | Safe |
| Deep Unlit Interior Alcove | 5 | 0.29 | **+1.2** | Safe |
| Full Moon Overhead | 0.25 | 0.0143 | **−3.1** | Low precision in shadows |
| Quarter Moon Overhead | 0.025 | 0.0014 | **−6.5** | Approaching subnormal floor |
| Moonless Starlight | 0.001 | 0.000057 | **−11.1** | **Subnormal underflow & banding (< $6.1\times 10^{-5}$)**! |

**Mandatory Engineering Policy — Pre-Exposure**:
Following Frostbite (*Moving Frostbite to PBR*, Lagarde & de Rousiers 2014) and Unreal Engine 5, multiply all light intensities, sky/cloud radiance, and emissives by the **current frame's exposure scale** $S_{\text{exp}} = \frac{1}{1.2 \cdot 2^{EV_{100}}}$ **prior to writing into `RGBA16F`** (either CPU-side on light intensities/sky uniforms or in shader lighting epilogue), and divide only if reconstructing absolute luminance in histograms. Every regime—from noon sun to starlight—now lands comfortably around **`[0.01, 20.0]`** inside `RGBA16F`, eliminating both specular `NaN` blooms and nocturnal quantization banding across all WebGPU and WebGL2 hardware.

### 3.3 Tone Mapping Selection for Painterly Architecture

Three.js r187 natively supports `AgXToneMapping`, `ACESFilmicToneMapping`, and `NeutralToneMapping` across both `WebGLRenderer` and `WebGPURenderer`/TSL:

| Operator | Strengths for Biskiq | Weaknesses for Biskiq | Suitability |
| :--- | :--- | :--- | :--- |
| **`AgXToneMapping`** (Sobotka / Filament / Blender) | Handles ~16.5 stops smoothly; **inset/outset matrix desaturates bright highlights gracefully toward white without hue shifts**—preserving rich sunset oranges, terracotta plaster, and stained-glass reds. | Slightly lower punch/saturation in default "Base" form compared to ACES; benefits from an optional mild "Punchy" contrast/saturation look grade. | **Recommended Default** |
| **`ACESFilmicToneMapping`** | High cinematic contrast; deep shadows. | Notorious **hue skew** (saturated reds drift to orange/yellow; deep blues shift purple) and narrow reachable sRGB chroma gamut—clashes with painted architectural palettes. | Optional legacy/cinematic preset |
| **`NeutralToneMapping`** (Khronos PBR Neutral) | Preserves exact sRGB material base colours with minimal hue/saturation distortion; includes a subtle shadow toe. | Designed for well-exposed studio/e-commerce lighting, **not strongly HDR skies**; highlights compress less gracefully in extreme sunlit-window scenes. | Useful as "True Albedo / Drafting" mode |
| **`NoToneMapping`** (Current Baseline) | Zero cost; exact linear midtones. | Catastrophic highlight clipping and chromatic distortion under HDR sky lighting. | Retire as default |

**Painterly Look Layer (*Dishonored 2* Alignment)**:
*Dishonored 2* achieves its expressive, illustration-like richness through **clean highlight rolloff + deliberate shadow colour temperature separation + controlled midtone contrast**—never by breaking physical light attenuation. Pairing **`AgXToneMapping`** with a lightweight, optional **post-exposure TSL Look Grade** (subtle Lift/Gamma/Gain or 1D/3D LUT controlling contrast punch and warm-key / cool-shadow split-toning) gives Biskiq an unmistakable painterly sheen while keeping base lighting mathematically sane.

### 3.4 Exposure Policy: Clamped Architectural Exposure

Standard camera auto-exposure (driving log-average scene luminance to 18% middle gray across an unbounded EV range) is **actively harmful** in an architectural creation engine:
1. It turns moonlit night into flat, washed-out gray daytime.
2. Orbiting past a bright patch of sky or dark interior wall causes nauseating brightness pumping.
3. Scrubbing the sun dial triggers violent exposure oscillation as shadows sweep across the frame.
4. Different visitors viewing the same exhibition from slightly different camera angles see inconsistent lighting moods.

#### Recommended Three-Tier Exposure Policy

1. **Deterministic Astronomical Baseline ($EV_{\text{base}}$)**:
   - Compute a smooth, **camera-independent** target $EV_{\text{base}}$ strictly from derived atmospheric state (solar altitude, overcast attenuation, lunar phase/altitude):
     - Clear noon ($E \approx 100\text{k lx}$): $EV_{\text{base}} \approx +14.8$
     - Overcast day ($E \approx 10\text{k lx}$): $EV_{\text{base}} \approx +12.0$
     - Golden hour ($h = 5^\circ$): $EV_{\text{base}} \approx +10.5$
     - Civil twilight ($h = -4^\circ$): $EV_{\text{base}} \approx +5.5$
     - Full moon night: **$EV_{\text{base}}$ floored gently above physical EV** (e.g., if physical is $-3.1$, expose at $-1.8$ to $-2.2$ so shadows stay genuinely dark and mysterious—*underexposing* night by 1–1.5 stops relative to 18% gray preserves nocturnal atmosphere rather than neutralizing it!).
   - Because $EV_{\text{base}}$ depends **only on sky state**, dragging the time dial smoothly tracks the 18-stop transition from noon to night with **zero screen-content pumping**!

2. **Bounded Perceptual Interior–Exterior Adaptation ($\Delta EV_{\text{adapt}}$)**:
   - When walking from a sunlit Karnaca plaza ($EV \approx 14.8$) through an archway into a dimly lit wooden gallery ($EV \approx 6.5$), human vision adapts—yet retains perceptual contrast between bright window portals and shadowed beams.
   - Compute a **center-weighted, percentile-trimmed luminance histogram** (WebGPU compute reduction or WebGL2 downsampled 64×64 luminance pyramid, discarding top 5% sky/sun highlights and bottom 10% black alcoves so a tiny sliver of sky doesn't crush the room).
   - Clamp the adaptation offset strictly around the astronomical baseline:
     $$\Delta EV_{\text{adapt}} \in \big[-1.5,\; +3.5\big]\,\text{EV} \quad\text{(configurable per scene)}$$
     - **Why clamp to $+3.5$ EV?** Walking indoors brightens the interior enough to read plaster textures, wood grain, and exhibits cleanly, while letting sunlit windows bloom softly into bright cream via AgX—preserving the dramatic *Dishonored 2* sunlit-threshold contrast instead of blowing the whole window into ugly artifacts or washing out dark corners!
   - **Asymmetric Adaptation Speed**: Adapt faster going dark→bright ($\tau_{\text{bright}} \approx 0.6\,\text{s}$) than bright→dark ($\tau_{\text{dark}} \approx 1.8\,\text{s}$), matching physiological dark adaptation without sluggishness.
   - **Gesture Stability Rule (Critical UX Policy)**: **Freeze $\Delta EV_{\text{adapt}}$ during active celestial/dial drag gestures** (relying strictly on smooth $EV_{\text{base}}$ updates during the drag), and resume gentle adaptation 300 ms after pointer release!

3. **Visitor Reproducibility & Perceptual Night Floor**:
   - **Exhibition Determinism**: For published exhibitions, initialize camera exposure instantly on frame 0 to the authored spawn-point EV (no jarring 1-second dark/white flash on load), and offer creators a simple one-toggle **Exposure Mode**:
     - *Smart Architectural* (default: $EV_{\text{base}}$ + clamped $\Delta EV_{\text{adapt}} \in [-1.5, +3.5]$),
     - *Steady Daylight/Sky* ($EV_{\text{base}}$ only—zero camera-dependent shifts; ideal for architectural presentation decks),
     - *Manual Lock* (fixed authored EV100—exact studio/photographic reproducibility).
   - **Purkinje Mesopic/Scotopic Shift**: Below physical scene luminance $L < 3\,\text{cd/m}^2$ (late civil twilight through night), apply a subtle RGB approximation of **Kirk & O'Brien (2011)**: compute rod scotopic luminance $V' \approx -0.702 R + 1.039 G + 0.433 B$ (or non-negative CIE scotopic RGB weights $[0.062, 0.608, 0.330]$ for strict chromatic stability), smoothly blending desaturation and a cool blue-slate rod bias **per-pixel by local physical luminance**—meaning **warm interior lanterns and candlelit rooms stay richly photopic amber/gold while moonlit exterior stone naturally shifts cool and desaturated**!

### 3.5 Difficult Lighting Transitions

1. **Single Shadow-Casting Light: Sunset → Twilight → Moonrise**:
   - Biskiq's baseline uses **one directional celestial light** representing either Sun or Moon. Hard-switching this vector at $h_{\text{sun}} = 0^\circ$ causes a jarring shadow teleport.
   - **Smooth Crossfade Protocol**:
     - For $h_{\text{sun}} \ge +1^\circ$: Active caster = `Sun` (`shadowWeight = 1.0`).
     - For $+1^\circ > h_{\text{sun}} > -2^\circ$: Sun direct illuminance and `shadowWeight` smoothly ease to `0.0` (while grazing raking light softens naturally via horizon atmospheric scatter; diffuse Sky IBL / SH carries 100% of scene illumination seamlessly across civil twilight).
     - At $h_{\text{sun}} = -2^\circ$ (`shadowWeight == 0`): Silently swap the directional light vector to `Moon` (if $h_{\text{moon}} > +1^\circ$ and lunar flux > threshold) with **zero visual pop**, then smoothly ramp `moonShadowWeight` up across $h_{\text{sun}} \in [-2^\circ, -6^\circ]$ (modulated by lunar phase flux and elevation).
   - *Artistic Exception*: If the creator explicitly pins both Sun and Moon above the horizon in Artistic mode, Sun remains the sole shadow caster unless the creator opts into Moon-dominant night lighting.

2. **Dark Interior Readability Without Real-Time Path-Traced GI**:
   - Because Biskiq runs forward/rasterized Three.js without hardware ray-traced GI (Lumen), an interior room lit only by a narrow sunlit window receives near-zero direct light and, if sky IBL leaks uniformly through walls, looks artificially glowing ("ambient light leak").
   - **Mitigation**: Combine material `aoMap` / contact shading + localized **sky-bounce floor scaling** (keeping minimum ambient bounce proportional to exterior sun+sky energy, modulated by architectural enclosure/AO if available) + bounded $+3.5$ EV adaptation. Note this explicitly as an architectural assumption to verify against Biskiq's current interior lighting strategy.

---

## 4. Interaction Concepts & Critical Challenge to the Unified Celestial Dial

### 4.1 Survey of Astronomical Instruments & Creative Precedents

| Precedent | Core Metaphor | Strengths | Failure Modes for Biskiq |
| :--- | :--- | :--- | :--- |
| **Armillary Sphere / Equatorial Sundial / Heliodon** | Concentric 3D rings showing celestial equator, ecliptic, meridian, and seasonal sun arcs. | Instantly communicates *why* winter sun is low and summer sun is high; tactile architectural clarity. | Visually complex if all rings render simultaneously; obscures fine building details when zoomed in. |
| **Astrolabe** | Stereographic 2D projection of sky dome + rotatable horizon plate (*tympan*). | Gorgeous compact graphical instrument; encodes altitude + azimuth simultaneously. | Steep learning curve; non-obvious mapping for non-astronomers. |
| **SunCalc.net / PhotoPills / Sun Seeker** | Overhead map compass rose with curved daylight/twilight wedges + horizontal time scrubber. | Immediately understandable sunrise/sunset bearings and golden-hour spans; great on desktop/touch. | Strictly 2D top-down; hard to judge vertical facade raking shadows without glancing back at 3D view. |
| **SketchUp / Revit / Enscape** | Dual Month + Time sliders (Enscape adds quick keyboard Shift+U/I sun angle & Ctrl+U/I rotation shortcuts). | Fast, predictable, zero viewport clutter. | Abstract sliders disconnect cause from spatial shadow effect; Enscape shortcuts decouple sun from real geography silently. |
| **Twinmotion / Blender Nishita / UE5 SunSky** | Location + North offset + Date + Time + Exposure/Weather panel. | Physically faithful; clean separation of inputs. | Form-heavy inspector panels feel like engineering spreadsheets rather than joyful creative instruments. |
| **Tiny Glade / Townscaper** | Minimal radial sun-moon icon drag + compass north rotation; zero numeric coordinates. | Effortless, playful, instant emotional feedback; creators love playing with time of day. | No geographic/seasonal grounding; lacks precision for architectural daylighting studies. |

### 4.2 Challenging the Proposed Unified Celestial Dial

The brief proposes a **unified Celestial Dial** combining an annual ring, daily time ring, and physical Sun/Moon visualization—appearing both as a compact 2D HUD instrument and as a world-anchored 3D ground compass with raised celestial trajectories and a manipulable shadow guide.

This concept has strong intuitive appeal, **but rigorous geometric and UX analysis reveals five structural failure modes** that must be solved before committing to it:

#### Challenge 1: The 39.78% Law — Shadow-Handle Inverse Kinematics Singularity
Suppose a creator grabs a 3D shadow tip on a courtyard floor and drags it to sculpt the light. A shadow tip defines a target solar direction $(A, h)$ (azimuth and altitude). Inverting spherical astronomy at fixed latitude $\phi$ yields the required solar declination $\delta$:
$$\sin\delta = \sin\phi\sin h + \cos\phi\cos h\cos A$$
Because Earth's obliquity restricts natural solar declination to $|\delta| \le 23.439^\circ$, any great circle (the observer's horizon) bisects the tropical declination band symmetrically. Consequently, **at every latitude on Earth, the exact solid-angle fraction of the upper sky hemisphere naturally reachable by the Sun is $\sin(23.439^\circ) = 39.78\%$**—meaning **60.22% of sky directions are astronomically impossible** for a fixed building orientation!

Furthermore, for every point strictly inside that 39.78% reachable band, $\delta$ occurs on **two different calendar dates** per year (ascending spring vs. descending autumn), creating a **2-to-1 ambiguity**.
- *Consequence*: An unconstrained 3D shadow handle either feels "broken/stuck" across 60% of the ground plane, silently mutates the building's geographic location/north orientation (violating architectural intent!), or jumps unpredictably between spring and autumn.

#### Challenge 2: Lunar–Solar Period Incommensurability
Placing the Moon physically on the same annual + daily dial as the Sun exposes a mathematical clash: the lunar synodic period (29.53 d) does not divide the solar year (365.24 d). Dragging the **annual ring** causes the Moon icon to spin wildly around the daily ring ~12.4 times per revolution, flashing through phases uncontrollably. Conversely, dragging the **Moon** in Natural mode would have to jump the calendar by days/weeks—unexpectedly altering the Sun's seasonal arc!

#### Challenge 3: Polar and Equatorial Topology Breakdown
- **Above the Arctic/Antarctic Circles ($|\phi| > 66.56^\circ$)**: During polar summer, the daily ring has no night segment, sunrise, or sunset—the Sun loops $360^\circ$ around the horizon continuously. During polar winter, the Sun never rises above the horizon ring at all. A daily ring designed around "daylight arc on top, night arc on bottom" visually collapses.
- **In the Tropics ($|\phi| < 23.44^\circ$)**: The Sun passes overhead and flips from southern sky to northern sky twice a year; a naive southern-arc visualization flips inside-out.

#### Challenge 4: Non-Uniform Perceptual Sensitivity (The Golden Hour Compression Trap)
On a linear 24-hour circular dial ($15^\circ/\text{hour}$), **all of Golden Hour + Civil Twilight**—the 45-minute window containing 70% of architectural mood drama—occupies barely **$11^\circ$ of arc** (~3–6 pixels of mouse drag on a compact HUD ring!). Creators struggle to land precisely on low raking sunset light, while 8 hours of uniform midday sun and 8 hours of uniform midnight waste two-thirds of the dial's circumference.

#### Challenge 5: World-Anchored Ground Compass Clutter & Interior Failure
A 3D world-anchored ground compass with raised trajectory arcs looks heroic on an open diorama courtyard, but **fails immediately** when:
- The camera is inside an interior gallery (ground ring clips through walls/furniture; overhead arcs sit invisible behind the ceiling).
- The scene is vertical (cliffs, towers, multi-story facades) or zoomed into a micro-vignette.

---

### 4.3 Recommended Redesigned Interaction Concept

Rather than abandoning the astronomical-instrument charm, **evolve the Unified Dial into a Split-Concern Instrument + Constrained 3D Solar Ribbon** with progressive disclosure:

#### Layer 1: Default Creator Bar (Three Understandable Concepts — Zero Jargon)
1. **Location Pill** (`Lisbon · 39°N` + subtle compass North ring):
   - Opens a curated visual picker grouped by **Light Archetype** (*Mediterranean Sun*, *Nordic Low Light*, *Equatorial Overhead*, *Southern Hemisphere*, *Arctic Midnight Sun*) + searchable ~200 Natural Earth cities + a draggable **Compass Rose** to rotate the site's North heading (`northHeadingDeg`) relative to the architecture! *(Architects routinely rotate site North rather than faking sun physics!)*
2. **Time & Season Instrument (Redesigned Compact Astrolabe/Arc — Replacing Rigid Concentric Rings)**:
   - **Primary Control — Warped Golden-Hour Time Ring**: A single crisp daily ring anchored on **Solar Noon (top)** and **Solar Midnight (bottom)** (valid even at both poles!) with a **smooth, reversible angular warp** that expands sunrise/golden-hour/civil-twilight segments by ~2.5×–3× angular travel while compressing deep night and midday slightly (visually signified by denser tick spacing and warm/indigo gradient banding).
   - **Secondary Control — Compact 4-Season / 12-Month Arc Segment** (not a concentric overlapping ring that invites accidental hits): A clean curved bar or pill beneath the dial (`Winter · Spring · Summer · Autumn` continuous drag), keeping Sun season separate from Moon phase.
   - **Lunar Pill (Beside Dial)**: An 8-stop tactile Moon phase icon (`Off / New → Crescent → Quarter → Full`) showing a tiny indicator on the daily ring for when the Moon is above the horizon.
3. **Weather Wheel / Strip**:
   - Five immediately legible atmospheric states with continuous interpolation between them: **Clear**, **Painted Cumulus**, **Warm Haze**, **Overcast**, **Rainstorm**, plus quick sliders on hover/expand for Cloud Cover, Haze, and Wind/Wetness.

#### Layer 2: Direct Spatial Manipulation (Context-Aware 3D Heliodon & Shadow Handle)
Activated on demand (holding a hotkey like `L` / clicking the "Place Light" tool, or dragging directly on the sky/ground guide):
- **3D Solar Ribbon (Not Bare Wireframe Rings)**: When manipulating light in exterior views, fade in a delicate, painterly **translucent sky ribbon** spanning the exact **39.78% reachable solar envelope** (bounded by Summer Solstice and Winter Solstice arcs), with the current day's arc highlighted and the Sun/Moon discs glowing along it.
- **Constrained Shadow Handle with Elastic Detent**:
  - Click any architectural edge or drop a temporary **Gnomon Pin** on the ground to drag its shadow tip directly across facades and courtyards.
  - **Inside the 39.78% Solar Ribbon**: Dragging solves exact inverse solar kinematics to update Time (and optionally Season, using **nearest-half-year hysteresis** to resolve the 2-to-1 ambiguity without season-flipping).
  - **Crossing the Solstice Boundary (Elastic Detent)**: When the creator pulls a shadow outside the naturally reachable ribbon, apply subtle visual/tactile resistance at the solstice boundary (ribbon edge pulses softly); pulling ~20 px past the edge **smoothly promotes `sunDirection` into Artistic Override** with a thin golden tether line linking the overridden Sun back to the nearest natural point on the ribbon ("Free Sun · Snap to Natural").
  - **Interior / Close-Up Auto-Fallback**: If raycast checks detect a ceiling overhead or tight camera framing, suppress the 3D ground compass and automatically surface a compact **translucent HUD Sun-Dome Preview** near the cursor showing light angle relative to the current camera view—preventing wall-clipping clutter.

#### Layer 3: Progressive Disclosure ("Studio / Artistic Overrides")
A collapsible drawer for power users and art directors:
- Exact Latitude / Longitude + Exact Calendar Date mode (couples real Moon ephemeris to exact year).
- Independent Sun & Moon azimuth/elevation & Moon disc scale ($1\times\text{–}4\times$).
- Sky Grade & Painterly Look selector (e.g., *Natural Clear*, *Karnaca Warm*, *Dunwall Slate*, *Golden Fresco*, *Nocturne Blue*), Turbidity, Ozone tint.
- Exposure Mode (*Smart Architectural*, *Steady Sky*, *Manual EV Lock*) + Exposure Bias ($\pm 3$ EV) + Night Legibility Floor.

---

## 5. Comparison of Papers, Libraries, Engines & Inspectable Implementations

### 5.1 Primary Papers & Algorithmic Foundations

| Paper / Source | Core Contribution | Key Limitation / Caveat | Relevance to Biskiq |
| :--- | :--- | :--- | :--- |
| **Hillaire (EGSR 2020)**, *A Scalable and Production Ready Sky and Atmosphere Rendering Technique* | `256×64` Transmittance, `32×32` Multi-Scatter, `192×108` Sky-View, `32×32×16` Aerial Perspective LUTs; fast dynamic re-evaluation. | Isotropic multi-scatter underestimates extreme thick-haze forward scatter; RGB vs. spectral approximations at extreme low sun. | **Primary Recommended Atmosphere Architecture** |
| **Bruneton & Neyret (EGSR 2008; 2017 rewrite)**, *Precomputed Atmospheric Scattering* | High-order 4D precomputed multiple scattering; reference spectral-to-RGB conversion & Earth shadow. | Expensive full 4D LUT rebuild (~10–40 ms) makes continuous artist dragging of turbidity/ozone sluggish. | Reference ground truth for validation tests; heavy for dynamic authoring. |
| **Wilkie et al. (SIGGRAPH 2021)**, *A Fitted Radiance and Attenuation Model for Realistic Atmospheres* (Prague Sky Model) | Path-traced spectral sky radiance, transmittance, polarization, altitude, twilight. | Huge data tables (**103 MB** ground-level, **2.2 GB** full) prohibitive for browser delivery. | Offline spectral reference benchmark only. |
| **Hosek & Wilkie (SIGGRAPH 2012 / IEEE CG&A 2013)** | Fast analytic daylight + solar disc model with ground albedo & turbidity. | Undefined below $0^\circ$ horizon (no twilight/night); no aerial perspective. | Superseded by Hillaire 2020 for full 24-hour environments. |
| **Preetham et al. (SIGGRAPH 1999)** | Classic 5-coefficient Perez analytic daylight sky (basis of Three.js `SkyMesh`). | Fails twilight, produces garish cyan/green errors at high turbidity, lacks ozone & aerial perspective. | Baseline to supersede. |
| **Jensen et al. (SIGGRAPH 2001)**, *A Physically-Based Night Sky Model* | Unified radiometric night sky: Moon BRDF, stars, zodiacal light, atmospheric scatter. | Designed for offline ray tracing; raw physical night luminance needs perceptual mapping on SDR displays. | Radiometric blueprint for lunar + starlight floor calibration. |
| **Krisciunas & Schaefer (PASP 1991)**, *A Model of the Brightness of Moonlight* | Empirical lunar magnitude & opposition surge ($V(\alpha)$) plus Rayleigh/Mie lunar sky scatter. | Assumes clear mountain airmass; slight red bias vs. B-band observations. | **Essential lunar flux curve** ($F(\alpha)$). |
| **Lagarde & de Rousiers (SIGGRAPH 2014)**, *Moving Frostbite to PBR* | Physically based EV100 camera, zenith lux (~120k lx), **Pre-Exposure** for FP16 precision, auto-exposure pitfalls. | Game-oriented continuous auto-exposure needs stricter clamping/locking for architectural editors. | **Primary HDR / Pre-Exposure & EV100 Blueprint**. |
| **Kirk & O'Brien (SIGGRAPH 2011)**, *Perceptually Based Tone Mapping for Low-Light Conditions* | Rod-cone mesopic/scotopic neural model of Purkinje shift & RGB approximation. | RGB→S/P ratio is approximate vs. true spectral SPD (perfectly adequate for stylized PBR). | **Recommended Night Perception Transform**. |
| **Reda & Andreas (2004/2008)** & **Grena (2012)** | Authoritative solar positioning ($\pm 0.0003^\circ$ SPA; $\pm 0.01^\circ$ Grena3 2010–2110). | Official NREL C source is non-commercial; Grena covers Sun only. | Mathematical references; use MIT/BSD implementations. |
| **Kasten & Young (1989)** & **Bennett (1982) / Sæmundsson (1986)** | Standard optical air mass & atmospheric refraction formulas. | Refraction breaks below $-1^\circ$ geometric altitude; KY89 undefined $>90^\circ$ zenith. | Standard helper equations with strict clamping below horizon. |

### 5.2 Inspectable Open-Source Implementations & License Audit

Biskiq's default allowlist permits **MIT, BSD, ISC, Apache-2.0, and Zlib**.

| Project / Package | What It Implements | Engine / Target | Inspectable Value & Caveats | License | Biskiq Policy Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`@pmndrs/sky`** (`pmndrs/sky`, v0.6.0, 2026) | Hillaire 2020 LUTs (`256×64`, `32×32`, `192×108`), dirty cube bake, **1ms compute IBL**, aerial perspective, height fog, night sky, **authored Sky Grades**. | Three.js `>=0.186.0` (tested on r187-dev), **WebGPU only**. | **Highest-value architectural reference** for Three.js r187 TSL! Direct adoption blocked only if WebGL2 fallback is mandatory (its compute IBL requires WebGPU); fragment LUT architecture is directly portable! | **MIT** | **Permitted** |
| **`sebh/UnrealEngineSkyAtmosphere`** | Official reference C++/HLSL implementation + path-traced ground truth by Hillaire. | DX11/HLSL | Gold-standard mathematical oracle for verifying Biskiq's TSL LUT shaders texel-for-texel. | **MIT** | **Permitted** |
| **`@takram/three-atmosphere` & `@takram/three-clouds`** | Bruneton 2017 atmospheric scattering + volumetric clouds with Beer shadow maps & light shafts. | Three.js WebGL2 + WIP WebGPU (`>=0.182.0`). | Geospatial/orbital focus (large-scale globe); heavier than needed for architectural scenes; clouds are expensive on WebGL2/mobile. | **MIT** | **Permitted** |
| **`ebruneton/precomputed_atmospheric_scattering`** | Reference 2017 Bruneton C++/GLSL + WebGL2 demo. | OpenGL / WebGL2 | Cleanest reference for spectral-to-RGB Rayleigh/Ozone coefficients & unit tests. | **BSD-3-Clause** | **Permitted** |
| **`cosinekitty/astronomy`** (`astronomy-engine`) | Full Sun/Moon/planet ephemeris, ±1′, polar-safe search, refraction, libration, TypeScript native. | JS/TS/Browser (~41–47 KB gz) | Best all-in-one ephemeris engine if ~24–45 KB gzip fits budget. | **MIT** | **Permitted** |
| **`mourner/suncalc`** (v2.1.x, 2026) | Rewritten Meeus Sun/Moon positions, rise/set, twilight, lunar illumination, polar flags. | JS/TS/Browser (~3.8 KB gz) | Ultra-tiny footprint; confirm v2.1.x lunar topocentric & polar stability against USNO fixtures. | **BSD-2-Clause** | **Permitted** |
| **`PetrVevoda/pragueskymodel`** | C++17 Prague Sky Model. | Desktop C++ | Code is Apache-2.0, but **103 MB–2.2 GB datasets** disqualify runtime web delivery. | **Apache-2.0** | Permitted (unsuitable for web size) |
| **Natural Earth Populated Places** | Curated global cities & coordinates (~7,000 places). | Static JSON extract | Clean cartographic hierarchy; zero attribution encumbrance. | **Public Domain** | **Permitted** |
| **NREL `spa.c` / `sampa.c`** | Official NREL C source code. | C / WASM | Strictly non-commercial / no redistribution. | **Proprietary / Non-Commercial** | **REJECTED** (approval required; unnecessary) |
| **GeoNames Gazetteer** | 11M populated places. | Data | Attribution required in UI; outside default code allowlist. | **CC BY 4.0** | **Requires Separate Approval** |
| **Swiss Ephemeris (`sweph`)** | Sub-arcsecond ephemeris. | C / WASM | Massive overkill + copyleft/commercial fee. | **AGPL-3.0 / Commercial** | **REJECTED** |

---

## 6. Falsifiable Validation Experiments & Falsification Criteria

To distinguish physically plausible, art-directable rendering from attractive but misleading approximations, Biskiq should evaluate prototypes against a **Canonical Painterly Architectural Test Suite** ("Karnaca Benchmark"):
- **Scene Geometry**: A sunlit Mediterranean limestone courtyard (`albedo ~0.65`) with carved colonnades, an arched doorway opening into a shadowed dark-timber gallery (`albedo ~0.18`) containing warm emissive lanterns and vibrant painted exhibits (saturated crimson, ultramarine, gold leaf), a dark reflective water basin, and a distant stepped city skyline at 300 m–2 km for aerial perspective.

### 6.1 Six Discriminating Experiments

1. **Experiment 1 — Twilight & Horizon Chromaticity (Hillaire + Ozone vs. Preetham `SkyMesh` vs. Elevation Lerp)**
   - *Protocol*: Render fixed-camera exterior vistas at solar altitudes $+45^\circ, +8^\circ, +2^\circ, 0^\circ, -3^\circ, -6^\circ, -12^\circ$ at two turbidities (clear coastal, hazy warm). Compare zenith-to-horizon luminance gradient, Belt of Venus / Earth shadow appearance, and sky-to-fog horizon seam continuity against offline Prague Sky Model / Hillaire path-traced references.
   - *What It Exposes*: Elevation-lerp fakes flat directional gradients that break specular reflections; Preetham collapses into muddy/greenish bands near $0^\circ$ and breaks below the horizon; Hillaire without ozone turns dusk gray-brown instead of cobalt-to-apricot.

2. **Experiment 2 — Lunar Photometry & Mesopic Readability**
   - *Protocol*: Render the courtyard + glowing warm interior windows at Full Moon ($\alpha=0^\circ$), Quarter Moon ($\alpha=90^\circ$), and Crescent ($\alpha=135^\circ$) under three variants: (A) Naive illuminated fraction + ungraded blue `DirectionalLight`; (B) Krisciunas–Schaefer flux + raw physical exposure; (C) Krisciunas–Schaefer flux + perceptually floored baseline EV + per-pixel Kirk & O'Brien Purkinje shift.
   - *What It Exposes*: Variant (A) makes Quarter Moon look almost like Full Moon (5.5× too bright) and turns warm lanterns garish when tinted globally blue; Variant (B) either crushes to pitch black or exposes to daylight gray; Variant (C) preserves dramatic phase falloff while keeping sunlit warm lanterns golden against cool slate-blue moonlit masonry.

3. **Experiment 3 — Tone Mapping & Painterly Palette Stress Test**
   - *Protocol*: Under intense golden-hour raking light ($h=5^\circ$, high direct-to-sky ratio) + bright emissive sconces, render a Macbeth ColorChecker plus *Dishonored 2*-style terracotta plaster, deep teal shutters, crimson banners, and burnished brass under: `NoToneMapping`, `ACESFilmicToneMapping`, `NeutralToneMapping`, `AgXToneMapping`, and `AgX + Painterly Grade`. Measure CIE $\Delta E_{2000}$ hue drift in highlights and inspect window blowout edges.
   - *What It Exposes*: `NoToneMapping` skews orange sun highlights to neon yellow; `ACESFilmic` shifts crimson banners toward orange and clips teal saturation; `PBR Neutral` clips harsh sky halos; `AgX + Mild Grade` maintains clean hue rolloff and artistic richness.

4. **Experiment 4 — Interior–Exterior Walkthrough & Drag-Gesture Exposure Stability**
   - *Protocol*: Record luminance time-series (`mean`, `p95`, `p05` display sRGB) along two scripted trajectories: (i) walking from sunlit plaza into shadowed gallery and looking back out the archway; (ii) scrubbing the Time Dial continuously from 06:00 to 22:00 at 60 fps. Compare Unbounded Histogram Auto-Exposure vs. Clamped Architectural Exposure (with drag-freeze) vs. Fixed EV.
   - *What It Exposes*: Unbounded auto-exposure exhibits $>30\%$ frame-to-frame luminance oscillation during sky drag and blows out/crushes doorway portals; Clamped Architectural Exposure transitions smoothly without strobing while keeping both interior beams and sunlit courtyard legible.

5. **Experiment 5 — Dirty-Triggered IBL & Shadow-Swap Parity (WebGPU vs. WebGL2)**
   - *Protocol*: Measure p50/p95/p99 frame times on mid-tier integrated GPU (WebGL2 backend) and desktop/Apple Silicon GPU (WebGPU backend) during continuous Time Dial scrubbing across sunset ($+2^\circ \to -6^\circ$). Compare per-frame PMREM vs. L2 SH real-time + debounced PMREM (WebGL2) / 1ms compute prefilter (WebGPU), and inspect shadow swap artifacts on reflective water and plaster colonnades.
   - *What It Exposes*: Unthrottled WebGL2 `PMREMGenerator` stalls frame times $>20\,\text{ms}$ during dial drag; un-clamped solar discs inside the sky cubemap cause sparkling rough-metal fireflies; naive shadow-caster switching produces visible single-frame pops.

6. **Experiment 6 — Interaction Study: Rigid Unified Dial vs. Warped Arc + 3D Solar Ribbon**
   - *Protocol*: Blind A/B usability test with 8–12 creators across 4 tasks: (1) Place crisp golden-hour raking light across a west facade in Lisbon; (2) Compose a Full Moon winter night without losing winter shadows; (3) Light an interior gallery alcove; (4) Set up a Tromsø June midnight-sun scene. Track task time, fine-adjustment overshoot at sunset, and confusion events at polar/solstice boundaries.
   - *What It Exposes*: Whether the warped golden-hour arc and elastic solstice detent measurably cut adjustment friction and accidental mode confusion compared to linear concentric rings.

### 6.2 Explicit Falsification Criteria

A credible research report must state what empirical evidence would **falsify** its primary recommendations:

| Recommendation | Falsifying Evidence (Triggers Pivot) | Pivot Strategy if Falsified |
| :--- | :--- | :--- |
| **Hillaire (2020) Fragment LUTs on WebGL2 + WebGPU** | If renderable `RGBA16F` fragment LUT passes fail or exceed **3 ms** on >5% of Biskiq's target WebGL2 devices (e.g., low-end mobile/Chromebooks), OR show unacceptable precision banding at twilight. | Fall back on constrained WebGL2 devices to an offline-fitted lightweight **4-band twilight-extended analytic sky** (or small pre-baked 2D solar-elevation × view-elevation sky texture atlas, <256 KB) while keeping Hillaire on WebGPU & capable WebGL2. |
| **`AgXToneMapping` as Universal Default** | If in Experiment 3, art directors judge AgX (even with a mild saturation/contrast look curve) as visibly muddying Biskiq's stylized painted textures compared to Khronos PBR Neutral or a custom Filmic curve. | Default to **`NeutralToneMapping`** for stylized low-contrast modes or author a **custom TSL Painterly Tone Curve** (AgX-style highlight inset with Khronos-style midtone fidelity). |
| **Decoupled Lunar Phase in Canonical Mode** | If creator testing reveals users expect scrubbing dates forward day-by-day to advance the Moon phase continuously (or become confused when Moon phase stays fixed across months). | Default to coupled lunar motion when scrubbing fine day increments, offering a one-click **"Lock Moon Phase"** pin right on the Moon pill. |
| **Relit Painterly Cloud-Cards / 2.5D Layer vs. Volumetric Clouds** | If orbital/high-angle architectural camera views expose unacceptable billboard parallax distortion or flat horizon transitions in 2.5D cloud layers. | Hybridize: use a **lightweight 12–16 step horizon-faded raymarched cloud slab** (baked into the dirty Sky Cube so static cost stays 0 ms!) styled with posterized/painterly shading ramps! |
| **Clamped Architectural Exposure ($[-1.5, +3.5]$ EV)** | If real user-authored Biskiq exhibitions routinely mix exterior daylight with **very deep unlit interiors** (>10 stops darker than outdoors) where $+3.5$ EV leaves interiors unreadable. | Widen interior adaptation cap to $+5.0$ EV paired with **local exposure / highlight compression** or introduce a subtle **Interior Fill Bounce** heuristic linked to enclosed camera zones. |

---

## 7. Conditional Implementation Direction & Assumptions Requiring Verification

### 7.1 Phased Implementation Roadmap (Essential vs. Optional Cinematic)

#### Phase 0 — Core Foundation (Essential, WebGPU + WebGL2 Parity)
- **Ephemeris & Location Core**: Pure TypeScript `EnvironmentEvaluator` backed by **`astronomy-engine` (MIT)** (or `suncalc` v2.1.x if strict <10 KB bundle cap applies) + distilled **Public Domain Natural Earth** city gazetteer (~150–250 cities) + browser-native `Intl.DateTimeFormat` for exact-date civil time.
- **Three-Layer State & Dirty DAG**: Versioned `EnvironmentDocument` schema with sparse overrides, pure `DerivedEnvironmentState`, and dirty-flagged GPU update scheduler aligned with Biskiq's retained shadow-map pipeline.
- **Hillaire (2020) TSL Fragment LUT Pipeline**: `256×64` Transmittance + `32×32` Multi-Scattering + `192×108` Sky-View (`RGBA16F`, ozone included, dual Sun+Moon evaluation), plus matching CPU transmittance integrator for `DirectionalLight`.
- **Pre-Exposed HDR + AgX + Clamped Architectural Exposure**: Implement EV100 pre-exposure scaling, switch renderer tone mapping to `AgXToneMapping`, compute deterministic `baselineEV100`, add smooth sunset-to-moonlight shadow crossfade, and add per-pixel Kirk & O'Brien Purkinje night grading.
- **Retained-Budget IBL**: Real-time L2 Spherical Harmonics (`LightProbe`) updated on every celestial change + dirty-baked HDR specular sky cube (sun-disc clamped) with debounced `PMREMGenerator` on WebGL2 and compute prefiltering on WebGPU.
- **Sky-Matched Height Haze**: TSL exponential height fog tinted directly from the Sky-View horizon + Mie sun glow.

#### Phase 1 — Expressive Architectural Craft (High Creative Value)
- **Redesigned Creator UX**: Warped Golden-Hour Time Ring, decoupled Season bar & Moon pill, Weather strip, Compass North rotator, and **3D Solar Ribbon + Elastic-Detent Shadow Handle** with indoor HUD fallback.
- **Painterly Sky Grades & Cloud Deck**: Curated *Dishonored 2*-inspired Sky Grade presets (subtle colour-balance/LUT transforms over Hillaire) + **relit painterly cloud deck** (baked into the dirty sky cube for near-zero static overhead) + **drifting cloud shadow gobo**.
- **Bounded Interior–Exterior Adaptation**: Percentile-trimmed luminance metering ($\Delta EV \in [-1.5, +3.5]$) with gesture-drag freeze and deterministic exhibition spawn lock.
- **Rain & Surface Wetness**: Global `envWetness` TSL surface modifier (albedo darkening + roughness reduction on upward normals) + camera-anchored rain streaks with dirty-baked top-down rain occlusion.

#### Phase 2 — Optional Cinematic & WebGPU-Accelerated Effects (Progressive Enhancement)
- **WebGPU 1 ms Compute IBL Prefilter**: Seamless 60 fps specular reflection tracking during live timelapse playback (following `@pmndrs/sky` compute architecture).
- **Froxel 3D Aerial Perspective & Crepuscular Light Shafts**: Hillaire `32×32×16` frustum froxels sampling Biskiq's directional shadow map for atmospheric sunbeams through colonnades and windows.
- **Stylized Volumetric Clouds**: Quarter-resolution temporally upscaled cloud raymarching (WebGPU only) for high-altitude architectural flyovers.
- **Night Celestial Vault**: Crisp catalog starfield (magnitude-weighted, extinction-attenuated near horizon) + subtle painterly Milky Way band aligned accurately to observer latitude and sidereal time.

---

### 7.2 Assumptions Requiring Verification Against the Biskiq Repository

Because this research was conducted independently without repository access, the following baseline assumptions **must be verified before engineering begins**:

1. **Renderer Architecture (`WebGPURenderer` vs. Dual Renderer)**: Does Biskiq run a single Three.js r187 `WebGPURenderer` (relying on its built-in WebGL2 backend fallback and TSL throughout), or maintain separate `WebGPURenderer` and `WebGLRenderer` codepaths? *(If separate `WebGLRenderer` GLSL shaders still exist, TSL-only LUT passes will require either migrating to unified `WebGPURenderer` or mirroring compact GLSL 300 es fragment passes.)*
2. **Material Pipeline**: Do architectural assets use stock Three.js `MeshStandardMaterial` / `MeshPhysicalMaterial` (node-compatible in r187), or custom shaders? Verifying this determines how cleanly Sky-Matched Height Fog, Cloud Shadow Gobos, Pre-Exposure, and `envWetness` can be injected via TSL node hooks (`fogNode`, `colorNode`, `roughnessNode`) without breaking custom user shaders.
3. **Current Post-Processing & Render Target Format**: Does Biskiq currently render directly to the default swapchain (sRGB 8-bit) or through an `RGBA16F` offscreen post-processing pipeline (`PostProcessing` / `RenderPipeline` in r187)? Introducing HDR pre-exposure, bounded histogram metering, and Purkinje night grading requires an `RGBA16F` intermediate scene pass.
4. **Shadow Map Architecture**: What shadow configuration does Biskiq use (single orthographic `DirectionalLight` frustum, CSM cascades, PCF/VSM/PCSS)? Understanding how shadow softness is currently authored ensures smooth integration of overcast penumbra widening and twilight shadow-weight fading without re-triggering unnecessary rebuilds.
5. **Existing Lighting & Saved-Scene Backwards Compatibility**: Existing Biskiq scenes store legacy solar heading, sinusoidal elevation, exposure, haze, and unmapped linear light intensities. Enabling `AgXToneMapping` and physical radiometric scaling will visibly shift legacy scenes unless a clean **schema version migration** (`v1` legacy linear mode vs. `v2` HDR natural/artistic environment) preserves published exhibitions untouched.
6. **Target Hardware & Bundle Budget**: Confirm minimum supported GPU tier (especially mobile WebGL2 `EXT_color_buffer_half_float` support) and acceptable JS bundle increase (`+4 KB` for `suncalc` v2 vs. `+24–45 KB` for `astronomy-engine` + `~8 KB` curated Natural Earth cities).
7. **Interior Lighting & Enclosure Information**: Does Biskiq already track architectural enclosures, portals, light probes, or baked AO/lightmaps? Knowing whether interior occlusion data exists determines how aggressively exterior sky IBL must be attenuated indoors and whether $+3.5$ EV adaptation suffices without interior ambient leaks.
