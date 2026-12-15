# G4 · Caustic transport programme

**Status:** planning, at the acceptance gate. No production code is started, merged or enqueued by
this document. The draft PR stays draft until the owner accepts this plan. This revision applies the
contract-consistency corrections requested at the gate without reopening the eleven-part
decomposition.

**Supersedes in part:** [`g4-caustics.md`](./g4-caustics.md) where this plan or
[`g4-adjudications.md`](./g4-adjudications.md) says so. The brief's measured experiments and contract
inventory remain valid inputs.

**Scope:** the expanded G4 commission. Caustics from actual editable geometry, integrated into the
retained diffuse solve, the directional optics and the production presentation path, with reusable
infrastructure for adaptive resolution, conservative reconstruction, spectral transport, directional
receivers, sampling and statistical qualification.

**Retained planning fixture:** [`fixtures/g4-contract-fixtures.mjs`](./fixtures/g4-contract-fixtures.mjs).
Run `node docs/plans/t2-light-and-form/fixtures/g4-contract-fixtures.mjs`. It reproduces the
mathematical decisions that govern production architecture; it is not production code.

---

## 1. Commissioned outcome

A creator moves a real glass object under a real source. The world shows the focused light on the
receivers it actually reaches, in a mirror or through the glass, and in the diffuse bounce it casts.
Edits move the caustic, change its colour when the glass disperses, broaden it when the glass
roughens, and remove the old product before the new one is shown. No budget, radius or resolution is
authored.

Three sentences bound the engineering:

1. **Physical partition.** The forward estimator produces the source-prefix class that G3 excludes,
   and only that class. It never reclassifies a diffuse lobe as specular to make sampling easier.
2. **One owner.** Every light path has exactly one producer. A retained solution, a camera suffix, a
   primary display response and a directional receiver each own a named subset, and the subset is
   proved by tests, not asserted.
3. **Bounded honesty.** Approximations stay bounded, labelled and measured. Unsupported receiver
   models and unsupported suffixes are excluded from the claim, not hidden.

---

## 2. Settled decisions

These carry forward from the brief, the reconciliation and the gate corrections. Each has a
consequence of error recorded in the brief or the adjudications.

| ID | Decision | Basis |
| --- | --- | --- |
| D1 | Caustic class is `L S⁺ D X* E` in light-to-eye order: at least one designated specular event before the first diffuse event. Classification is by physical lobe, anchored at the source. | [`directional-optics.md`](./directional-optics.md#g4--caustic-flux-on-actual-receivers), code `causticPrefix` |
| D2 | Deposit **incident power** at the first eligible diffuse opportunity, before outgoing-lobe selection. The scored history ends there; the specular lobe continues as a separate history with its own proposal and weight. | Adjudications §1–2; D1 `B/π` closure and `ρ` |
| D3 | Photon throughput is power transport: dielectric importance mode, no `η²`, no radiance `etaScale`. | [`dielectric.ts`](../../../packages/project-model/src/materials/dielectric.ts) |
| D4 | Baseline receiver lattice: D1 chart cells and area means, with D1's 0.5 m exchange patches unchanged by baseline G4. P9 adaptive patch subdivision is a new qualified representation under D15, not a second baseline. | Brief; §3.2; adjudications §16 |
| D5 | Baseline composition is an **independently attributable caustic channel** on the retained operator: `L_c = ρ_j E_c⁺`, `b_c = P_patch(L_c)`, `A B_c = b_c`, `H_c = (L_c(x) + B_c[j] − b_c[j])/π`, with `H_ord = B₀[j]/π` and `H_total = H_ord + H_c`. **`H_c` never contains `B₀`.** The caustic state-gated continuation scores only `H_c`. `B₀` is byte-identical only under the scope of adjudications §16. | Adjudications §4, §15–16 |
| D6 | Production estimator: conservative finite-volume **raw cell flux** accumulation with a **deferred, doubly stochastic reconstruction** from cumulative roots at publish time. Deposits never divide by a historical bandwidth. Pointwise clipped KDE is not a production estimator. Progressive KDE `D += ΔΦ/Z` is a bounded comparison only. | Adjudications §7 |
| D7 | Production normalization uses **separately allocated source strata** with conditional weights and per-source cumulative root denominators `N_i`. Global mixture emission (original source-selection PDF compensation `1/P_i` and global denominator `N`) is a complete alternative only; the two conventions are never mixed. | Adjudications §8, §10 |
| D8 | Source channels carry explicit **unit-gain / gain-weighted** metadata and `baseGain`. A gain-only edit scales by `g'/g` without recomputing selection probabilities or conditional proposals. Positive-to-zero is a hidden zero channel that retains roots and metadata; zero-to-positive re-enables a retained hidden channel without retrace, and emits a new stratum only when the source has no retained channel. A gain-weighted contribution is never relabelled unit-gain. | Adjudications §10 |
| D9 | Spectrum accumulates signed continuous dual weights with a fourth radiometric channel; project once after source summation; no per-photon clamp. Baseline separate caustic projection is `Proj₇₀₉` (existing Rec.709 display luminance) with a bounded-saturation label; U1 qualifies bounded spectral projection and spectral first-bounce material response and chooses their production composition. Incumbent G3 spectral behavior is unchanged. | Adjudications §5–6, §15 |
| D10 | Three accounting quantities are distinct: **physical CIE Y** uses the normalized basis-consistent vector `y = (0.279445447, 0.664464840, 0.056089712)` with `y·w(λ) = ȳ(λ)/∫ȳ`; **existing Rec.709 display/G3 luminance** keeps the pinned row `(0.2126, 0.7152, 0.0722)`; **radiometric power** is the unweighted channel integral/4th channel. Do not change incumbent G3 behavior. | Adjudications §5 |
| D11 | Straight-through thin-sheet transmission is a connector; sheet reflection and admitted dielectric crossings are specular. | Adjudications §12 |
| D12 | Actual G3 continuation closure with total field covers `70/120` caustic sequences of length ≤ 7; 6 single-diffuse primary sequences are the P4 display response bank; 44 structural suffix sequences need the **state-gated continuation**, which is the target capability. Terminal closure is a labelled fallback only. `L D S D E` remains ordinary. | Adjudications §4 |
| D13 | No MIS between G3 and G4: the classes are disjoint by construction. | Brief |
| D14 | Emissive meshes stay withheld unless a P1 spike proves an exclusive contract. | Adjudications §12 |
| D15 | Adaptive diffuse patch refinement is in scope (P9), with a physical-field error and ownership contract; changing the partition is a new representation and is not judged by `B₀` byte-identity. | Commission; adjudications §16 |
| D16 | Incident deposit measurements and mutually exclusive reflected-power accounting are separate ledgers. An incident deposit is not reflected power and a sequence of incident deposits is not a power partition. | Adjudications §4.4 |
| D17 | The baseline caustic channel is independently attributable and preserves ordinary D1 behavior. Joint-field nonlinear gamut projection is a U1 investigation; it is not assumed to distribute across independently solved channels, and its caustic-attributable difference may be signed and must be labelled. | Adjudications §15 |

### 2.1 Brief sections superseded

The brief remains the record of its own experiments. These sections conflict with the decisions above
and are not authoritative.

| Brief section | Replaced by | Reason |
| --- | --- | --- |
| §4.3 deposit predicate (deposit only when the sampled lobe is diffuse) | D2 | Selection is an estimator property; the deposit is incident power before lobe choice |
| §5.2–5.4 kernel support, radius recursion and clipped normalisation | D6 | Conservative raw cell flux with deferred reconstruction; no pointwise clipped kernel |
| §5.3 pairing (a) / full-flux progressive rescaling | D6 | Progressive KDE is a comparison only; production uses deferred conservative reconstruction |
| §5.6 gain edit through a recomputed global normaliser | D7, D8 | Source strata, conditional root denominators, unit-gain metadata; scale by `g'/g` |
| §5.7 per-deposit wavelength with RGB reconstruction at gather | D9, D10 | Signed continuous dual accumulation with a fourth radiometric channel; physical CIE Y vector corrected |
| §6.1–6.4 linear split, `H_c = E_c + F B_c`, closure checkout and accounting identity | D5, D16, D17, adjudications §4 | `H_c` excludes `B₀`; ordinary and caustic closure scoring separated; incident measurements are not a power partition; separate vs joint projection is U1 |
| §8.1 settled rows that assume a selected-lobe deposit, global normaliser, per-deposit spectral storage, simple closure coverage or `H_c` including `B₀` | D2, D5, D7, D8, D9, D10, D12, D16, D17 | The remaining rows stand |
| §12 corrections C1–C8 | Adjudications | The reconciliation confirms, narrows or replaces each one; the green-dual correction is withdrawn |

---

## 3. Target architecture

### 3.1 Layers

```text
sources ──► photon producer (worker) ──► receiver field ──► D1 caustic bank ──► closure ──► Stage
 G1 sampler      V1 + G3 vertices        adaptive cells      B_c solve          H_ord + H_c  both
```

- **Producer.** A new optical worker job kind `photons` beside `diffuse` and `trace`. It reuses the
  accepted V1 scene, G3's vertex handlers in importance mode, G1's emitter sampler and the existing
  epoch/cancel/withhold machinery. It never shares worker state with a D1 solve or a G3 tile.
- **Receiver field.** A bounded set of surface-owned cells with exact covered area, a 2:1 adaptive
  hierarchy and conservative flux. It is a *derived optical product*, never authored state.
- **Caustic bank.** Coarse D1 patches carry `E_c` (area mean) and `B_c` (exitance). The fine field
  supplies display detail and the local first-arrival term.
- **Composition.** D1 solves one extra right-hand side with the retained operator. The closure reads
  `B₀`, `B_c` and the local `L_c` separately; no ODE contains `B₀` in the caustic term. No second
  transport authority exists.
- **Camera channel.** G3's tracer gains one closure-eligibility state for the caustic suffix. The
  retained solve owns the maximal contiguous diffuse run and the camera owns the remaining suffixes,
  with ordinary and caustic scoring kept separate.

### 3.2 Data contracts

| Record | Fields | Bound |
| --- | --- | --- |
| `CausticCell` | chart/site key, level/flags, covered area, hierarchy link, flux (3 channels; optional +1), roots, bandwidth | 32 B base leaf (key/index 4, level/flags 2, area 4, flux 3×FP32 12, roots 4, bandwidth FP16 2, hierarchy link 4); spectral payload 16+4 B and hierarchy metadata inside pool ≤ 8 MiB |
| `CausticField` | cells, roots per source stratum, schedule, quality, labels | one per source epoch |
| `PhotonChannel` | source key, `roots N_i`, `conditionalWeights`, `weightBasis: 'unit-gain' or 'gain-weighted'`, `baseGain`, raw flux per cell/patch, `E_c`/`B_c` per patch | 3 (+1) floats per patch/cell; metadata bounded; tables ≤ 4 MiB |
| `PhotonRecord` (P6 only) | position 3×FP32, octahedral incident direction 2×16-bit, FP16 power, uint16 source, uint32 surface-key/side | 24 B packed, capped slice ≤ 8 MiB |
| `PhotonJob` | epoch, sources, scene identity, budget, batch size, passes, normalization convention, directional flag | protocol addition |
| `PhotonOutcome` | field, diagnostics, labels, bytes, milliseconds | one final plus progress |

The field's cells are keyed by D1's chart/site identity, so a hit resolves to a cell through the same
`patchOfHit`-style mapping the closure already uses. Cells carry their own covered area; no cell
assumes a rectangle.

### 3.3 Estimator

For source stratum `i` and cell `C`:

```text
raw cell flux:    F_i(C) = Σ_{p ∈ C} Φ_i,p                 [W]      no /Z, no historical bandwidth
raw density:      q_i(C) = F_i(C) / A_C                   [W/m²]   diagnostic
cumulative roots: N_i = Σ batches in stratum i
published field:  E_i(C, N_i) = Recon_{Z(N_i)}(q_i)(C)    [W/m²]   deferred conservative publish
```

- Production convention (D7): source `i` has its own root stratum `N_i`; conditional photon weights
  have no `1/P_i` factor. A global-mixture implementation would include the original frozen `P_i`
  compensation and divide by global `N`; it is never mixed with strata.
- Deposit is incident power; no cosine is applied at the deposit. `Φ_i,p` includes transport and
  conditional sampling weights, not source-selection PDF.
- The support/bandwidth schedule `Z(N_i) = max(Z_min, Z_0 (1+N_i/E_ref)^{α−1})`, `α = 2/3`, is
  evaluated from the **current cumulative roots** at publish time.
- Reconstruction is a doubly stochastic, non-negative smoothing of raw cell flux. The primary
  operator is implicit conservative Neumann diffusion on the 2:1 leaf graph with harmonic-mean edge
  conductance; the comparison is a symmetric Sinkhorn-balanced compact kernel. `Recon` preserves
  total flux and a constant field.
- Deposits never accumulate `ΔΦ/Z(E_at_batch)`. Progressive KDE with historical bandwidths is kept
  only as the comparison estimator in P2/P4 (`progressive` fixture); it shows uniform-field
  exactness, a `−14.38 %` historical-bandwidth peak bias on a sharp spot, and batch/chunk schedule
  dependence. It is not mixed with this production representation.
- Raw deposit storage is budgeted at a `20 B/root` planning bound: `1 Mi` roots (`2²⁰`) default =
  `20 MiB`, `4 Mi` roots (`2²²`) cap = `80 MiB`. The compact encoding is fixed in P2/P3; if a record
  exceeds 20 B/root, the root cap is lowered so the raw category stays `≤ 80 MiB`.
- Projection and gamut mapping happen after source summation and gain recombination, once per
  publication; projection policy is fixed by D9/U1.
- `E_i` is stored as a unit-gain kernel or with explicit gain-weighted metadata (§3.6), never both.

### 3.4 Composition

Use `P_patch` for area restriction and `Proj` for gamut projection; they are different operators.
Baseline (independently attributable, separate channel):

```text
L_c(x)      = ρ_j · E_c⁺(x)                         baseline local reflected caustic exitance
b_c[j]      = P_patch(L_c)[j]                       area- and reflectance-weighted restriction
A B_c       = b_c                                   same operator and factorization as B₀, new RHS
H_ord(x, j) = B₀[j] / π                             ordinary closure only
H_c(x, j)   = (L_c(x) + B_c[j] − b_c[j]) / π        caustic closure only, no B₀
H_total     = H_ord + H_c
```

For each source channel use one scale rule only: `s_i(g_i) = g_i / baseGain_i` (`baseGain_i = 1` for
unit-gain, `> 0` for gain-weighted) and `E_c⁺ = Proj₇₀₉(Σ_i s_i(g_i) K_i^{base})`, where `K_i^{base}`
is the stored raw kernel; project once after source summation. Never multiply a gain-weighted channel
by `g_i` as if it were unit-gain. The patch mean of `H_c` is `B_c/π`; the patch mean of `H_total` is `(B₀+B_c)/π`. For patch-constant `ρ` (every
accepted D1 patch today), `H_c` equals `(B_c + ρ(E_c⁺ − P_patch E_c⁺))/π`, the brief's reflected form
without the ordinary term. `B₀` is untouched under its ordinary scope (§16 of adjudications). When
only incident light is needed, consumers read `E_c`; when radiance is needed, they read `H_total`.

**U1 alternatives (not baseline):**

- **Joint-field reconstruction.** Let `E_ord⁺` be the projected ordinary incident field and
  `E_total⁺(x) = Proj(H₀(x) + E_c(x))`; solve `B_total = A⁻¹ diag(ρ) P_patch(E_total⁺)`. With
  `E_c^{diff,+} = E_total⁺ − E_ord⁺`, `L_c^{diff} = ρ_j E_c^{diff,+}`,
  `b_c^{diff} = P_patch(L_c^{diff})`, `B_c^{diff} = B_total − B₀ = A⁻¹ b_c^{diff}`, and
  `H_c^{diff} = (L_c^{diff} + B_c^{diff} − b_c^{diff})/π`, define `H_total = H_ord + H_c^{diff}`.
  The difference may be signed and is not independently non-negative; label it as a
  difference/correction. P7 compares it against the baseline.
- **Spectral first-bounce material response.** Evaluate the first diffuse receiver response
  spectrally (`L_c^{spec}(x) = Proj(∫ρ(λ) E_c(λ) w(λ) dλ)` from signed spectral accumulation) instead
  of projecting irradiance first and multiplying by RGB `ρ`. It still needs a bounded projection for
  out-of-gamut output and is not mutually exclusive with joint projection.

The general `H_c = (L_c^{local} + B_c − b_c)/π` form holds for both baseline and spectral first-bounce
by replacing `L_c` and `b_c` consistently. Spectral first-bounce and joint composition are decided
on evidence at P7 (U1).

### 3.5 Ownership and closure scoring

| Channel | Owns | Never owns |
| --- | --- | --- |
| Ordinary G3/D1 | `L D …`, direct light, sky, ordinary specular suffixes, ordinary closure `H_ord` | paths with a specular prefix before the first diffuse event; `H_c` |
| G4 photons + retained solve | `L S⁺ D X* E`; baseline separate `B_c` and `H_c`; P4 direct display bank for primary caustic view | diffuse-first paths, emissive-mesh endpoints, ordinary closure `B₀` |
| G3 state-gated caustic continuation (P5) | remaining camera-side suffixes after the first diffuse, scored only as `H_c` at eligible closure vertices | `H_ord`, ordinary paths such as `L D S D E`, diffuse NEE/emitter contributions |
| Terminal closure mode (fallback) | actual G3 continuation closure coverage: `70/120` caustic sequences length ≤ 7 plus 6 primary-direct cases, labelled | the 44 structural suffix patterns; not a replacement for the state-gated investigation |
| Directional gather (P6) | non-Lambertian physical diffuse terms at eligible vertices; Lambertian, coupled dielectric diffuse and Charlie sheen qualified independently | Lambertian terms the retained solve already owns |
| G3 tiles | view-owned pixels under their existing ownership rule | receiver flux |

**State-gated rule (walking eye to light):** maintain `allowCausticClosure` separately from ordinary
closure. At a qualified diffuse vertex while true, add `H_c` with incoming throughput and set it
false after traversing that vertex; set it true again after a designated specular event; preserve it
through connectors. Never score `H_ord` in this continuation. At the first shared closure vertex,
ordinary scoring contributes `H_ord` once and caustic scoring contributes `H_c`; their sum is
`H_total`. The actual G3 closure audit (adjudications §4.2) binds P5:

- incoming `β` is used for `H_c` before the vertex BSDF; continuing through diffuse multiplies `β` by
  that vertex's diffuse BSDF weight;
- closure eligibility starts false at the camera hit (`continuation=false`); primary receiver display
  is P4's display bank;
- diffuse NEE is not re-enabled at a closure vertex; specular NEE stays excluded after `seenDiffuse`;
  dielectric NEE refusal and `causticOmitted` remain;
- emitter/sky/rect/emissive contributions stay excluded when `causticPrefix` is true; flags survive
  connectors;
- with no caustic product or gated mode off, G3's ordinary termination and labels are unchanged.

**Accounting (D16).** P3/P4 keep two ledgers: the **incident measurement ledger** for `E_c` and the
**mutually exclusive reflected-power ledger** (diffuse reflected `ρ E_c`, specular continuation,
absorption, escape, termination, uncertainty). Incident deposits are not a power partition.

### 3.6 Lifecycle

- One job per accepted epoch; progressive batches publish cumulatively; a new epoch, a cancel or a
  superseding job stops at the next chunk and publishes nothing further.
- **Gain-only edit (`g→g'`, `g>0`)**: scale the retained source channel by `s_i(g') = g'/baseGain_i`
  (`baseGain_i = 1` for unit-gain), keeping original conditional proposal, root count `N_i` and frozen
  source-selection behavior; no retrace. Never recompute source-selection probabilities or
  conditional densities. Positive-to-zero hides the channel and retains roots/proposal/metadata;
  zero-to-positive re-enables that hidden channel without retracing when it exists, and emits a new
  stratum only when the source has no retained channel (never `0 × ratio`). A gain-weighted channel
  keeps `baseGain`; it is never treated as unit-gain without exact division.
- Geometry, IOR, roughness, absorption, source geometry or spectrum edit: discard affected transport
  and retrace. A final-receiver albedo edit reuses incident data and updates the solve; when spectral
  first-bounce response is active, an albedo colour edit updates that response from retained spectral
  data if available, otherwise labels/retraces as required.
- Obsolete products are withheld before the rebuild starts; no stale caustic survives an edit.
- All memory is charged to the worker ledger with the category ceilings in §12; the incremental cap
  remains 128 MiB; the old epoch's non-display data is released after withhold before new raw
  allocation.

---

## 4. Programme decomposition

Eleven parts. P0 is this plan. The parts are cohesive enough to review and small enough to land as
checkpoints inside PR #586. Each part names its acceptance evidence; a part is not complete without
it.

### P1 · Foundations, fixtures and the path oracle

**Purpose.** Make the class, the ownership rule and the reference scenes executable before any
producer exists.

- Path-language oracle: enumerate `S`/`D` sequences, classify at the source, compute the claim under
  ordinary G3 closure, primary display bank, terminal closure and state-gated continuation. Model G3's
  actual state (`continuation=false` at the first camera hit, continuation closure on later diffuse
  vertices, `causticPrefix`/`seenDiffuse`, connectors). Property tests: exactly one owner per path,
  no ordinary path claimed, no caustic path unclaimed; the actual terminal closure count (`70/120`
  plus 6 primary-direct; 44 structural suffix misses) matches the oracle; state-gated continuation
  covers the residual sequences.
- Promote the retained planning fixture [`fixtures/g4-contract-fixtures.mjs`](./fixtures/g4-contract-fixtures.mjs)
  assertions into repository witnesses for the mathematical decisions: spectral vectors, gamut
  projections, separate vs joint composition, spectral first-bounce response, normalization
  conventions, closure scoring and sequence coverage, energy ledgers, conservative reconstruction,
  clipped gather, variance and memory ceilings.
- Reference scenes and independent references: lossless slab (transmitted and reflected), prism
  (dispersion order), lens with two receivers, mirror-mediated diffuse transfer (`L S D S D E`,
  terminal-covered regression, and `L S D S D S E` / `L S D S D D E` requiring gated continuation),
  thin-sheet connector, monochromatic caustic on a coloured wall, frosted pane illuminating a large
  room, two-source relight (including zero-to-positive), emissive-mesh control.
- A tagged reference estimator that accumulates by physical class before applying production
  exclusion. It may be slow; it is the oracle.
- Emission algebra fixtures: selection probability, position and direction densities, projected
  cosine and wavelength density for every admitted family; both normalization conventions and a test
  that rejects mixing them; unit-gain and gain-weighted channel metadata.

**Evidence.** Oracle tests; analytic slab and prism values; each reference scene reproducible by a
documented command; a table of which sequence each scene exercises; fixture command runs clean and
reproduces adjudications numbers.

**Depends.** None. Can start immediately after acceptance.

**Risk.** Building too many scenes before the estimator exists. Mitigation: scenes are data and
checks, not renderer features; each maps to a named falsifier.

### P2 · Receiver field and conservative reconstruction

**Purpose.** The reusable spatial and numerical core, independent of V1.

- **First milestone: export the frozen cell/sink interface contract** that P3 consumes: cell key and
  chart/site mapping, covered area, 2:1 hierarchy hooks, conservative deposit sink, deferred-publish
  handoff and `P_patch` restriction interface. P3 can start after this milestone while P2 continues.
- Chart/site cell model: covered area, ownership, sides, normals, connectivity, chart and patch
  nesting, arbitrary non-rectangular coverage.
- Bounded 2:1 adaptive hierarchy with pilot-driven refinement (sub-cell moments and a concentration
  test), a fixed tile pool and deterministic priority.
- Conservative finite-volume deposit and deferred publish from **raw cell flux**: Neumann diffusion
  on the leaf graph, harmonic-mean conductances, zero-flux boundaries; Sinkhorn-balanced compact
  kernel as the comparison. Bandwidth/support from current cumulative roots at publish; recompute from
  retained raw flux; never accumulate historical `ΔΦ/Z`.
- Progressive KDE comparison (`D += ΔΦ/Z` with historical bandwidths) retained as a bounded
  experimental/reference path only, with its uniform-field invariance and localized-spot
  historical-bandwidth bias fixture.
- Restriction to D1 patches: exact area weights and reflectance-weighted restriction; coarse/fine
  transfer contract for P9.
- Diagnostics: flux error, constant-field error, positivity, effective sample count, per-cell
  variance, memory category ledger.

**Evidence.** Flux relative error `< 1e-9` in double precision on irregular and clipped domains
(measured zero on the 64-cell Neumann fixture); constant field preserved to `< 1e-9` (measured zero);
no negative published value; no cross-component leak; clipped gather audit reproduces
`0.6932 / 1.1219` (adjudications §7); a 2 cm spot at 6.25 mm leaves holds peak bias under 5 % with
bias reported separately from confidence intervals; memory under the 8 MiB pool plus per-source cap;
Neumann versus Sinkhorn decided here on measured equal-quality cost, not preference.

**Depends.** P1 (cell keys, ownership). P2's interface milestone gates P3; P2 reconstruction
development runs in parallel with P3.

**Risk.** The hierarchy is the hardest numerical component. Mitigation: pure functions, independent
tests, no V1 dependency, one operator adopted and the other retired.

### P3 · Forward photon producer

**Purpose.** The physical forward transport and the worker job.

- Emission for every admitted family: rectangles, discs, cones (Sun/Moon), sky, punctual limits.
  Reuse G1's `sampleEmitter`, densities and selection; add the emitted power per root and the
  wavelength density. Distant apertures enclose the scene for the sampled direction.
- Production emission uses **separately allocated source strata** with conditional weights and
  per-source root denominators `N_i`; the global-mixture alternative is tested as a complete strategy
  and rejected when mixed with strata. Source channels record unit-gain/gain-weighted metadata and
  `baseGain`; zero-to-positive re-enables a retained hidden channel or emits a new stratum when none exists.
- Transport on V1 with G3's vertex handlers in `importance` mode: Snell/Fresnel, rough GGX
  transmission, TIR, Beer, medium stack, sheet connectors, fog where admitted, Russian roulette.
- Score-before-selection: at the first eligible diffuse opportunity after `seenS`, record incident
  power; continue only specular; count every termination reason. Deposits add raw cell flux `Φ` to
  the P2 sink — no historical bandwidth division.
- Worker job `photons` through `optics/protocol.ts`, `client.ts` and the scene worker, with the same
  epoch, cancellation and withholding discipline.
- Emissive-mesh spike: can an exclusive, normalised envelope recover decor at the end of a specular
  prefix without double counting proxy lighting? If not, keep withheld and label.

**Evidence.** Lossless slab and prism match analytic transmission and dispersion; aperture test
encloses the receiver; no deposit without a specular prefix; batch-size invariance; a cancelled job
publishes nothing; a gain edit changes only the channel scale `g'/g`, zero-to-positive re-enables a
retained hidden channel or emits a new stratum when none exists, and a gain-weighted channel is
distinguished from unit-gain; two-source relight fixture
matches `(300, 100)` and rejects `(200, 200)`; mixed normalization conventions fail their fixture
(`50/50` half or `200/200` double). Energy is audited with **two ledgers**: incident deposit
measurements for the field, and the exclusive reflected-power ledger (diffuse reflected `ρ E_c`,
specular branch, absorption, escape, opaque/emitter termination, uncertainty) equal to launched
power. The analytic fixture (`40+10+10+40 = 100 W`, incident sum `150 W`) must reproduce and a
deliberately duplicated control must fail.

**Depends.** P1, P2 **cell/sink interface milestone** (not P2's final reconstruction). Uses G3 code
but does not change its classification yet.

**Risk.** V1 cost per photon. Mitigation: bounded batches, early termination, reuse of the accepted
medium stack, measurement against G3's path cost.

### P4 · Estimator, D1 composition and publication

**Purpose.** Turn deposits into a named incident field and a D1 channel.

- Deferred conservative estimator from raw cell flux using current cumulative roots and bandwidth;
  empty batches safe; per-source strata; variance and z-scores; progressive KDE only as comparison.
- Baseline separate-channel composition: `L_c = ρ_j E_c⁺`, `b_c = P_patch(L_c)`, `A B_c = b_c`,
  `H_ord = B₀/π`, `H_c = (L_c + B_c − b_c)/π` (no `B₀`), `H_total = H_ord + H_c`. Project once after
  source summation; baseline `Proj₇₀₉` labelled bounded saturation.
- Display/direct-response bank integration so the caustic is visible without a second solve.
- `B₀` byte-identity check **only** under unchanged ordinary inputs, operator generation, patch
  partition, representation and withheld mask; caustic-only RHS solve leaves `B₀` bytes intact.
- Joint-field projection and spectral first-bounce material response stay U1 investigations; if U1
  selects a different composition, P4's baseline remains available and a joint difference is labelled
  (may be signed).

**Evidence.** Isolated patch counterexample (no doubling); separate ordinary/caustic ledger and
closure-score test (combined vs split fixture); `B₀` byte-identical under scope; D1 regression suite;
the caustic appears on a receiver, through a specular view (`L S D S E`, terminal-covered) and in the
bounce; gain-only edit matches a fresh per-source render; zero-to-positive re-enables a retained
hidden channel or emits a new stratum when none exists; a gain-weighted channel is never
double-scaled; an edit removes the old spot before the new one. The
structural mirror-mediated suffixes requiring gated continuation are P5's evidence, not P4's.

**Depends.** P2, P3.

**Risk.** The closure is the point where double counting is easy. Mitigation: the counterexample is a
permanent test; the exclusive accounting ledger is a release gate; `H_c` excludes `B₀` by type.

### P5 · Camera-side ownership and suffix coverage

**Purpose.** Recover the camera-side suffixes the terminal closure cannot, using the state-gated
continuation, which is the target capability (U3).

- Add a caustic closure-eligibility state separate from G3's ordinary closure; give the closure
  interface separate `ordinary(hit)` and `caustic(hit)` results (never a combined scalar scored on
  every gated vertex).
- Keep the ordinary G3 closure scoring, NEE, emitter/sky/rect exclusion, `causticPrefix`/`seenDiffuse`
  flags and termination contract exactly as audited in adjudications §4.2. A gated caustic branch
  may sample the diffuse lobe for its own continuation only; it must not re-enable diffuse NEE,
  specular NEE after `seenDiffuse`, or emitter contributions, and must not rescale ordinary
  termination.
- Add `H_c` with incoming camera throughput **before** the new BSDF weight; continuation through a
  diffuse vertex multiplies `β` by its diffuse BSDF weight. Never add `H_ord` in the caustic
  continuation. Preserve the state through connectors; re-enable after a designated specular event.
- Align G3's exclusion predicate with the producer. When no caustic product exists or gated mode is
  off, G3 keeps its current behavior and labels the omission.
- Measure the extra continuation cost; state-gated continuation remains the target. Choose the
  production default from measured image and time data only after qualifying gated mode; a terminal
  fallback must be labelled with its actual coverage and does not replace the authorized
  investigation.
- Qualify terminal-covered sequences and gated-needed sequences independently:
  `L S D S D E` (terminal continuation closure-covered regression), `L S D S D S E`,
  `L S D S D D E`, `L S D S D S D E` (gated), plus `L S D D E`, `L S D S E` and ordinary
  `L D S D E` (must not be claimed by caustic). Target combined ownership `120/120` caustic
  sequences at length ≤ 7 plus ordinary checks.

**Evidence.** Tagged-reference agreement per sequence; exactly one owner; no duplicate diffuse
transfer; no double `B₀/π`; `L D S D E` stays ordinary; cost and memory measured. Terminal closure's
sequence coverage is reported with the corrected actual G3 counts (`70/120` continuation closure plus
6 primary-direct; 44 structural suffix misses), not the withdrawn `56/120` pattern. The image
deficit is measured here against the tagged reference.

**Depends.** P1, P4. Touches shared G3 state: coordinate with concurrent G3/LF work.

**Risk.** The gated continuation touches the accepted tracer. Mitigation: a flag defaulting off until
qualified; sequence fixtures before the flag; no change to G3's own pixel ownership; separate scoring
types.

### P6 · Directional receivers

**Purpose.** Support non-Lambertian diffuse responses without pretending scalar irradiance is enough.

- Directional photon records within a bounded slice; gather at eligible vertices; evaluate the
  physical diffuse lobe at gather time.
- Owner U4 target: qualify **Lambertian, coupled dielectric diffuse and Charlie sheen independently**.
  Separable models may use a small moment basis if it passes the same falsifiers. Each unsupported
  model needs an evidence-backed disposition, not a blanket claim.
- Extend ownership: `Q` (qualified scalar Lambertian) versus `U` (directional); the state rule enables
  the retained closure after `S` or `U` and disables it after `Q`.
- Cost and memory of the records; fallback labels for unsupported models.

**Evidence.** Normal-versus-grazing dielectric test (`4.8×` separation); opposite-azimuth sheen test;
Lambertian independent qualification with no double count; record memory within the 8 MiB cap;
unsupported receivers labelled with evidence-backed disposition.

**Depends.** P3, P4, P5.

**Risk.** Memory and gather cost. Mitigation: bounded records, per-vertex gather only, moments first
for separable lobes.

### P7 · Spectral caustics

**Purpose.** Dispersive caustics with correct colour, without breaking the RGB solver.

- Signed continuous dual accumulation into three channels plus a radiometric fourth; no binning, no
  per-photon clamp; project once after source summation.
- **U1 investigation and qualification of both axes:**
  1. **Bounded spectral projection**: qualify `Proj₇₀₉` (existing Rec.709 display luminance) and
     physical-CIE-Y-preserving `Proj_Y` (using `y`), and their effect on the other accounting
     quantities. Projection once after summation; baseline separate channel.
  2. **Spectral first-bounce material response**: evaluate the first diffuse receiver response
     spectrally (`L_c^{spec} = Proj(∫ρ(λ)E_c(λ)w(λ)dλ)`), then apply bounded projection. Combine it
     with separate and joint projection candidates; spectral first-bounce and gamut projection are
     not mutually exclusive.
  3. **Joint-field reconstruction**: project `H₀ + E_c` jointly before the linear solve; `B_total − B₀`
     is a labelled, possibly signed caustic difference. Do not assume nonlinear projection distributes
     across independently solved channels. Compare conditioning, memory, attribution, non-negativity
     and cost against the separate baseline.
- Keep **three accounting quantities** distinct: physical CIE Y with `y = (0.279445447, 0.664464840,
  0.056089712)` and `y·w(λ) = ȳ(λ)/∫ȳ`; existing Rec.709 display/G3 luminance `(0.2126, 0.7152,
  0.0722)`; radiometric channel integral/4th channel. Do not change incumbent G3 behavior.
- Wavelength importance sampling and stratified, coupled bundles; shared traversal only until the
  first dispersive interface, audited for wavelength-dependent Fresnel, absorption and source
  distribution.
- Variance: independent replicates and Welford covariance, coupled-bundle covariance; z-scores to
  separate noise from genuine out-of-gamut colour.
- Bounded feasibility experiment for spectral multi-bounce diffuse transport; D1 stays RGB unless
  that experiment proves a better product.

**Evidence.** Neutral slab round-trip; prism pointwise out-of-gamut (`800/800` monochromatic at
0.5 nm) and global luminance/accounting measured for each projection; coloured wall non-negative;
mixed 490/610 pair exact after summation and per-photon clamp counterexample (`+21.7 %` Rec.709
luminance, `+26.4 %` physical Y); separate vs joint fixture (`0.005897` max channel difference;
joint difference signed `−0.0007848`; projection-before/after solve difference `0.0004917`);
spectral first-bounce vs RGB-first fixture (`0.001125` max channel difference); 16+4 B per receiver;
spectral path cost measured; U1 composition decision recorded with owner-visible images and error
decomposition. Production composition selected from evidence; baseline labelled as bounded saturation
until then.

**Depends.** P3, P4.

**Risk.** Colour policy is a product decision as much as a numerical one. Mitigation: bounded,
labelled saturation; investigate both axes fairly; owner sees the measured prism and U1 comparison
before acceptance.

### P8 · Sampling and variance infrastructure

**Purpose.** Spend photons where they matter without changing the physics.

- Joint primary-sample-space randomized QMC with stable bounce-indexed dimensions, power-of-two
  batches and independent replicates.
- Defensive mixtures and portal/geometry targeting with bounded weight ratios; pilot-trained
  directional guiding only if it survives equal-work comparison.
- Bounded rough-interface splitting, amortising upstream cost, never on smooth caustic lenses.
- Variance-balanced allocation across sources, optical targets and regimes.
- Measurement: equal-quality variance and time, not equal ray count; provide a qualified outcome or a
  recorded negative disposition for P10 integration.

**Evidence.** Frosted-pane and caustic-spot variance ratios with confidence intervals; no bias against
the reference; dimension-misalignment test; firefly bound; allocation does not starve a rare aperture.

**Depends.** P3. Experiments can start as soon as the producer exists; some work (sequences,
replicates) can start in P1.

**Risk.** Advisors' synthetic factors do not transfer. Mitigation: negative results retire the
technique; PRNG plus the conservative estimator is the fallback.

### P9 · Adaptive diffuse propagation

**Purpose.** Keep secondary illumination near the caustic, not smeared across a 0.5 m patch.

- Refinement driven by concentrated incident flux, near-field receiver geometry and material
  discontinuities.
- Reciprocal operator construction across levels; correct area and reflectance integration;
  conditioning and convergence; factorization reuse.
- Conservative fine-to-coarse and coarse-to-fine transfer; distinguish flux from spatial origin.
- Ownership and error contract (adjudications §16): extend D2's hierarchy/operator or retire overlap;
  no parallel solver authority. P9's fine-level partition is a new representation: compare its field
  to a fine uniform reference by relative L1/L2/peak error with confidence intervals, flux
  conservation, constant-field preservation, non-negativity, near-field centroid/width, and
  conditioning. Coarse aggregates and total flux must be preserved under restriction (C10). `B₀`
  byte-identity applies only to unchanged ordinary operators/partitions; never claim it validates a
  changed P9 partition.

**Evidence.** Secondary illumination centroid and width against a fine uniform reference; flux and
coarse-aggregate conservation; convergence and conditioning; near-field scene; no regression in D2
arms; explicit representation/ownership label.

**Depends.** P2, P4. Coordinate with D2 ownership.

**Risk.** A second adaptive system duplicating D2. Mitigation: the programme extends D2's hierarchy
and operator, or clearly retires the overlapping part; no parallel solver.

### P10 · Product integration and lifecycle

**Purpose.** Make it real on Stage and Live Preview, both backends.

- Scheduling and priority with D1 and G3 jobs; progressive publication; cancel, supersede, resume.
- **Integrate P6 and P8 outcomes**: wire directional records/gather and adopted sampling methods into
  the product with their qualification labels; if P6/P8 rejects or narrows a technique, carry the
  recorded disposition and labels into the product instead of silently dropping it.
- Stage and Preview bindings; WebGPU and WebGL2; fallback labels and quality reporting.
- Complete memory ledger with the category ceilings in §12 (raw deposits, cell pool, per-source
  channels, directional slice, scratch, reconstruction/factors, published/display/transfer and
  prior-epoch coexistence); charge coexistence and transfer; old epoch data released after withhold.
- Edit recovery, gain-only fast path including zero-to-positive, invalidation classes, withheld
  products before rebuild.
- Creator-facing defaults: no budget, radius or resolution controls.

**Evidence.** Both backends on the reference scenes; edit, undo, relight (including zero-to-positive),
camera moves; stale product withheld; latency and settle time; memory within the 128 MiB increment
with each category measured; P6/P8 integration dispositions shown; P9 field represented/labelled; no
regression in LF behaviour.

**Depends.** P4, P5, P6, P7, P8, P9 (or a recorded qualified disposition/rejection for a P6/P8
capability). P10 may begin Stage bindings after P4/P5, but its completion is not declared on
P4/P5/P7/P9 alone.

**Risk.** Integration cost dominates. Mitigation: the producer is a worker job from P3; the product
is a bank, not a new render path; no new persistent format.

### P11 · Programme qualification and handoff

**Purpose.** Prove the whole, not the parts.

- L0-style qualification: every scene, both backends, per-class images, flux, colour, variance,
  convergence, equal-quality performance.
- Independent references: analytic, tagged path, CPU double-precision transport, fine uniform
  radiosity, 0.5 nm spectral quadrature, and the promoted retained planning fixtures.
- Separate deterministic bias bounds from Monte Carlo confidence intervals in every report.
- Documentation: coverage register closed, limitations, measurements, commands, U1/U3/U4 dispositions.
- Final self-review against the architecture and the acceptance evidence.

**Depends.** All.

---

## 5. Sequence and checkpoints

**Critical path:** P1 → P2/P3 (P3 after P2's cell/sink interface milestone) → P4 → P5 → P10 → P11.
P7 and P6 branch after P4 (P6 also needs P3/P5); P8 overlaps P3–P5; P9 overlaps P5. P10 waits for
the P6/P7/P8/P9 integration outcomes.

| Checkpoint | Parts | What the owner can inspect |
| --- | --- | --- |
| C0 | P1 | Class oracle with actual G3 closure state, scenes, emission algebra, normalization fixtures, tagged reference, promoted contract fixtures |
| C1 | P2 | Frozen cell/sink interface, conservative field, reconstruction choice, memory |
| C2 | P3 | Photon job, two-ledger energy audit, source strata/gain metadata, batch invariance |
| C3 | P4 | Visible caustic, attributable D1 channel, `B₀` identity under scope, relight and zero-to-positive |
| C4 | P5 | State-gated suffix coverage, separate closure scoring, cost, image agreement, U3 decision evidence |
| C5 | P6/P7 | Directional receivers (Lambertian, dielectric diffuse, sheen independently), spectral colour and U1 composition evidence |
| C6 | P8/P9 | Sampling and secondary illumination measurements; P9 error/ownership contract |
| C7 | P10/P11 | Product qualification, memory ledger, P6/P8 integration dispositions, handoff |

A checkpoint is a commit boundary inside PR #586 with its evidence and its updated register. Work
continues into the next ready part; a checkpoint is not a request to stop.

**Why this order.** P2's interface contract lets the field and the producer proceed in parallel.
Composition needs both. Ownership needs a product to own. Spectral and directional work change the
receiver contract, so they follow composition. Sampling is an optimization over a working producer;
doing it first would measure the wrong baseline. Adaptive diffuse propagation needs a caustic RHS to
refine for, so it follows P4. Integration must include P6/P8 outcomes rather than declare them
outside P10.

**Alternative considered and rejected.** One monolithic "caustic renderer" part. It would hide the
three independent risks (reconstruction, transport, ownership) inside one review and make negative
results hard to retire. The chosen split lets an inferior sampling or reconstruction candidate be
dropped without losing the producer.

---

## 6. Research coverage register

Every substantive obligation from the commission and the advisors, with its disposition. `Impl` means
production implementation; `exp` a bounded experiment with a recorded result; `qual` qualification
only; `rej` rejected with evidence.

| # | Obligation | Part | Disposition |
| --- | --- | --- | --- |
| A1 | Emission measures for every admitted family, including projected cosine and densities | P1, P3 | Impl |
| A2 | Distant/environment aperture encloses the scene for the sampled direction | P3 | Impl |
| A3 | Normalise by cumulative root emissions: source-strata conditional weights and per-source `N_i`; global mixture is a complete alternative | P3, P4 | Impl; never mix conventions |
| A4 | Medium transitions, Beer, fog, sheets, coverage, sidedness, uncertainty | P3 | Impl |
| A5 | Geometry-guided emission and defensive proposals | P8 | exp |
| A6 | Rare-path discovery and portal targeting | P8 | exp |
| A7 | Emissive-mesh boundary: exclusive normalised recovery or withheld | P1, P3 | exp, fallback withheld |
| A8 | Unit-gain/gain-weighted channel metadata; zero-to-positive emission; no recomputed selection PDF | P3, P4 | Impl; fixture |
| B1 | Independent pilot, concentration and curvature detection | P2 | Impl |
| B2 | Sparse hierarchical refinement with exact covered area | P2 | Impl |
| B3 | Surface ownership, connected components, chart boundaries | P2 | Impl |
| B4 | Bounded tile/cell allocation | P2 | Impl |
| B5 | Non-planar, non-rectangular, patch-crossing charts | P2 | Impl, qualification |
| C1 | Deferred conservative reconstruction from raw cell flux; progressive KDE only as comparison | P2, P4 | Impl; `E = Recon_{Z(N_i)}(F/A)`; no historical `ΔΦ/Z` in production |
| C2 | Cumulative-emission bandwidth schedule at publish | P2, P4 | Impl |
| C3 | Deferred reconstruction from unsmoothed flux | P2 | Impl |
| C4 | Conservative finite-volume accumulation | P2 | Impl |
| C5 | Conservative Neumann diffusion | P2 | Impl, primary candidate |
| C6 | Symmetric Sinkhorn reconstruction | P2 | exp, comparison |
| C7 | Clipped boundaries, irregular cells, varying measures | P2 | Impl |
| C8 | Independent pilot and progressive refinement | P2, P4 | Impl |
| C9 | Re-evaluate at current bandwidth without stale bias | P2 | Impl |
| C10 | Conservative fine-to-coarse and coarse-to-fine restriction | P2, P9 | Impl; area and reflectance weights; conservation test |
| C11 | Separate incident measurement and exclusive reflected-power ledgers | P3, P4 | Impl; analytic fixture and duplicate control |
| D1 | Randomized QMC in primary sample space | P8 | exp |
| D2 | Stable bounce-indexed dimensions, power-of-two batches | P8 | Impl if adopted |
| D3 | Progressive sequences and independent replicates | P7, P8 | Impl |
| D4 | Full-support defensive mixtures | P8 | Impl |
| D5 | Correct overlapping proposal densities | P8 | Impl |
| D6 | Variance-balanced allocation | P8 | exp |
| D7 | Pilot-trained directional guiding | P8 | exp, optional |
| D8 | Bounded rough-interface splitting | P8 | exp |
| D9 | Source-domain stratification | P8 | Control only: does not survive rough transmission; measured as a negative result |
| D10 | Equal-work and equal-quality comparisons | P8, P11 | Impl, qualification |
| E1 | Continuous signed dual reconstruction | P7 | Impl |
| E2 | Basis-consistent non-negative spectral projection and photometric accounting | P7 | Impl; physical CIE Y vector corrected; U1 projection policy |
| E3 | Physical photometric, Rec.709 display and radiometric accounting distinguished | P7 | Impl; `y` versus pinned Rec.709 row versus 4th channel |
| E4 | Wavelength importance sampling and strata | P7 | Impl |
| E5 | Coupled bundles and covariance accounting | P7 | exp |
| E6 | Spectral first-bounce material response | P7 | exp/qual under U1; combined with bounded projection |
| E7 | Neutral, coloured, dispersive, mixed references | P1, P7 | Impl |
| E8 | Bounded spectral multi-bounce diffuse experiment | P7 | exp |
| E9 | Preserve D1 RGB and incumbent G3 behavior | P7 | gate |
| E10 | Joint-field versus separate-channel spectral reconstruction | P7 | exp; compare conditioning, memory, attribution, non-negativity and cost under U1 |
| E11 | Local and propagated caustic colour agree | P4, P7 | qualification; baseline separate field/projection labelled; joint difference labelled |
| E12 | Bounded spectral projection and spectral first-bounce composition decided on evidence | P7 | exp/qual; U1 owner-visible choice |
| F1 | Directional records and gathers | P6 | Impl |
| F2 | Sufficient moments for separable receivers | P6 | exp |
| F3 | Lambertian, coupled dielectric diffuse and Charlie sheen qualified independently | P6 | Impl; U4 target; unsupported evidence-backed disposition |
| F4 | State-gated eye continuation (target capability; terminal labelled fallback) | P5 | Impl; U3 |
| F5 | Exclusive ownership across retained and explicit transport | P5, P6 | Impl, qualification |
| F6 | Demonstrate each scattering sequence independently | P1, P5 | Impl, qualification; actual G3 terminal coverage reported |
| F7 | No blanket coverage claims | P5, P6 | Impl, labels |
| F8 | Error-bounded angular compression for directional receivers | P6 | exp; only if the compact basis meets the receiver falsifiers |
| F9 | Separate ordinary and caustic closure scoring, accumulation and continuation eligibility | P4, P5 | Impl; `H_c` excludes `B₀`; no combined closure repeated |
| F10 | NEE, emitter, throughput and ordinary-termination audit against G3 | P5 | Impl; reviewed contract |
| G1 | Refinement from concentrated illumination and near-field geometry | P9 | Impl |
| G2 | Conservative fine/coarse transfer | P9 | Impl |
| G3 | Correct patchwise source and reflectance integration | P9 | Impl |
| G4 | Reciprocal construction across adaptive resolution | P9 | Impl |
| G5 | Operator reconstruction and selective invalidation | P9 | Impl |
| G6 | Conditioning and convergence | P9 | Impl, measured |
| G7 | Interaction with D2/D4 | P9, P10 | Integration |
| G8 | Flux versus spatial origin of secondary illumination | P9 | qualification |
| G9 | Physical-field error, conservation and ownership contract for P9; `B₀` scope | P9 | Impl; no byte identity on changed partition |
| H1 | Effective sample size and zero-hit variance | P2, P4 | Impl |
| H2 | Independent replicates, covariance | P7, P8 | Impl |
| H3 | Deterministic bias versus statistical confidence separated | P2, P11 | Impl; qualification protocol |
| H4 | Convergence diagnostics and uncertainty reporting | P4, P10 | Impl |
| H5 | Matched performance comparisons | P8, P10, P11 | Impl |
| H6 | Do not treat correlated samples as independent | P2, P7, P8 | Impl, audited |
| H7 | Energy/uncertainty thresholds and memory accounting complete | P10, P11 | Impl; category ledger and two ledgers |
| I1 | Retained world-space products through the existing worker | P3, P4 | Impl |
| I2 | Stage and Live Preview on both backends | P10 | Impl |
| I3 | Invalidation, editing, resource lifetime, fallback | P10 | Impl |
| I4 | No isolated laboratory renderer | P10, P11 | gate |
| I5 | `B₀` byte-identity scoped to unchanged ordinary operators and representations | P4, P9 | Impl; physical-field contract for changed representation |
| I6 | Retained reproducible fixtures promoted to witnesses | P1, P11 | Impl; fixture path |

**Advisor recommendations adopted as rules:** score before selection; mixed surfaces continue
specular; physical CIE Y basis vector for accounting; source strata and frozen proposals; deferred
conservative reconstruction; zero-hit variance; bounded weights; no per-photon clamp; separate
ordinary/caustic closure scoring; state-gated suffix ownership target; incident measurement and
exclusive reflected-power ledgers separated.

**Advisor recommendations rejected or narrowed:** green-dual correction withdrawn (advisor's vector
is right); M-bin spectral storage (rejected: exact dual plus 4th channel is cheaper and exact for the
basis); per-photon or per-pass projection (rejected); naive clipped gather (rejected for production);
progressive KDE in production (comparison only); source-only stratification as a caustic fix
(rejected); sheen reclassified as specular (rejected); assuming nonlinear joint projection distributes
across solved channels (rejected); full spectral multi-bounce diffuse replacement (experiment only).

---

## 7. Qualification strategy

### 7.1 References

1. **Analytic**: lossless slab (Fresnel, TIR), prism (deviation and dispersion), isolated patch
   (radiosity), uniform disk gather (flux weights), two-ledger energy fixture, normalization/gain
   fixture.
2. **Tagged path reference**: one CPU estimator that records the full scattering sequence and sums by
   class. Production exclusion is applied only when comparing; actual G3 closure state is modelled.
3. **Double-precision transport**: the same scene with independent geometry and no production
   shortcuts.
4. **Fine uniform radiosity**: a 4× finer patch solve with more rays for the secondary-illumination
   comparison.
5. **Spectral quadrature**: 0.5 nm direct integration for colour oracles.
6. **Retained planning fixture**: [`fixtures/g4-contract-fixtures.mjs`](./fixtures/g4-contract-fixtures.mjs),
   promoted into repository assertions for the mathematical decisions.

### 7.2 Metrics

Deterministic/algebraic criteria and Monte Carlo statistical criteria are separate; a single run
never decides both.

| Metric | Deterministic / fixture criterion | Production statistical criterion |
| --- | --- | --- |
| Algebraic conservation | `< 1e-9` relative in double-precision fixtures (measured zero for 64-cell Neumann) | Flux residual against declared support reported in bias budget; compare within CI |
| Constant-field preservation | `< 1e-9` relative in fixture | `< 1e-5` relative with reported uncertainty |
| Incident/reflected energy ledgers | Exact analytic fixture (`40+10+10+40 = 100 W`, incident sum `150 W`) and duplicate control fails | Exclusive ledger equals launched power within combined confidence and bias bound |
| Spot peak/FWHM/shape bias at 2–4 cm | Bias measured against finer-bandwidth/analytic reference with convergence trend; report separately | `≤ 5 % / ≤ 8 %` target only with systematic bound and combined CI stated |
| Broad receiver noise | — | Relative standard error `≤ 3 %` at display field, `≤ 1 %` at patches |
| Per-class image difference vs tagged reference | — | Within combined confidence interval and systematic error bound |
| Neutral luminance | Exact algebraic neutral round trip | `< 0.5 %` target with CI |
| Negative published values | Zero everywhere | Zero |
| Memory increment | Category ceilings sum `≤ 128 MiB`, field/other caps; measured ledger | Measured coexistence peak; no silent eviction |
| Time to equal quality vs baseline | Measured, no regression without stated trade | — |

### 7.3 Statistical protocol

- Independent replicates `R ≥ 8`; report mean, standard error and confidence interval. Do not claim
  a variance improvement from one run or correlated split children.
- Use `z = value / sqrt(variance)` to separate sampling noise from genuine out-of-gamut colour.
- **Deterministic bias** (kernel radius, projection, finite levels, orientation, approximation) is
  measured by refinement/analytic reference and reported as a bias bound; **statistical confidence**
  is the Monte Carlo interval. A bias found by refinement is not relabelled noise; a difference
  inside a single-run CI is not a bias claim.
- Publish sample count, support radius, convergence trend and both bias and CI with every
  qualification image.

### 7.4 Falsifiers

Each is a test that fails the implementation, not a demonstration that passes it.

- A mixed receiver with varying diffuse selection probability changes the field.
- A delta mirror plus diffuse mixture breaks conditional compensation.
- Isolated receiver output does not scale linearly with `ρ`.
- Normal and grazing illumination produce the same response on a coupled dielectric diffuse.
- Opposite incident azimuths produce the same sheen.
- `H_c` contains `B₀` or a combined closure is scored at every gated diffuse vertex: ordinary term
  doubles (`1.2` versus `0.7` in the fixture).
- Incident deposit sum is used as a power partition, or a two-ledger energy fixture does not close.
- Mixed normalization conventions bias channels by `N_i/N` or `1/P_i`; a zero-to-positive edit returns
  zero or applies `0 × ratio` instead of re-enabling a retained channel or emitting a new stratum; a
  gain-weighted channel is treated as unit-gain.
- Historical-bandwidth `D += ΔΦ/Z` appears in the production estimator.
- Joint-field projection is assumed to distribute across solved channels; `B_c^{diff}` is published
  as an independent non-negative channel without label; separate vs joint projections are compared
  without stating their metric.
- A constant-luminance projection does not state whether it preserves Rec.709 display luminance or
  physical CIE Y; physical photometric accounting uses the green target or the Rec.709 row is silently
  replaced in incumbent G3.
- `L S D D E` transfers diffuse energy twice.
- `L S D S D S E` / `L S D S D D E` loses the mirror-mediated gated contribution.
- `L D S D E` is claimed by the caustic channel.
- A thin sheet alone produces a caustic.
- A two-source gain edit disagrees with a fresh per-source render; zero-to-positive misses the source.
- An IOR or roughness edit leaves stale downstream illumination.
- A diffuse-feedback scene disagrees with the geometric-series reference.
- Photon count and bandwidth sweeps do not converge toward the reference; bias and CI are conflated.
- A clipped-edge caustic loses or invents flux beyond tolerance.
- A cancelled job publishes a partial field.
- The old product survives an edit that moved the caustic.
- P9 changes the partition and claims `B₀` byte identity instead of measured physical-field error and
  ownership.
- Actual G3 terminal closure coverage is asserted as `56/120` or `L S D S D E` is claimed missing.

### 7.5 Equal-quality performance

Measure preparation, tracing, reconstruction, propagation, publication, retained memory, temporary
coexistence peaks and edit recovery. Compare against the baseline at matched image error, not matched
ray count. A faster approximation that fails a physical test is retired; a correct method that misses
its time budget is labelled and bounded, not silently shipped.

---

## 8. Remaining material uncertainties

| ID | Uncertainty | Why it matters | Test and decision point | Fallback |
| --- | --- | --- | --- | --- |
| U1 | Production composition for out-of-gamut caustics: bounded spectral projection (which metric/scope) and/or spectral first-bounce material response, including joint-field reconstruction | Visible saturation and physical colour accounting are product decisions; nonlinear projection does not distribute across channels | P7 prism and coloured-wall qualification; qualify both bounded spectral projection and spectral first-bounce material response (and joint field) with measured fixture evidence; owner sees images and error decomposition | Separate-channel baseline with labelled bounded projection until evidence chooses composition; both axes remain in the authorized investigation |
| U2 | Reconstruction operator: Neumann diffusion or Sinkhorn-balanced kernel | The numerical core of every receiver | P2 equal-quality test on clipped, adaptive and spot cases | The other operator; the part does not proceed with both |
| U3 | Camera suffix cost and default: state-gated continuation is the target capability | The full class costs extra eye-side traversal; terminal closure covers only part | P5 measured image and time; qualifying gated mode against the tagged reference; owner chooses production default | Terminal closure with explicit coverage label only as fallback; not a replacement for the authorized gated investigation |
| U4 | Qualified receiver set: Lambertian, coupled dielectric diffuse and Charlie sheen | Determines P6 scope and coverage claim | P6 material audit and falsifier tests; qualify each model independently | Each unsupported model carries an evidence-backed disposition and label; do not silently drop the owner target |
| U5 | QMC and splitting benefit under rough transmission | Advisors' factors are synthetic; the frosted pane may not improve | P8 equal-work comparison | PRNG and no splitting; keep the conservative estimator |
| U6 | Adaptive diffuse patch refinement versus the existing D2 arms | Duplicate hierarchy or solver authority is a real risk | P9 comparison and a written ownership boundary with D2; physical-field error contract | Uniform 0.5 m patches, labelled near-field limitation |
| U7 | Emissive-mesh recovery at the end of a specular prefix | Decor is currently withheld; recovering it risks double counting | P1/P3 spike with an exclusive normalisation | Keep withheld, labelled |
| U8 | Spectral multi-bounce diffuse replacement | Memory and conditioning could dominate | P7 bounded experiment | D1 RGB propagation unchanged |
| U9 | Memory envelope for directional and spectral fields | 128 MiB is a hard worker budget | P10 ledger against the reference scenes and §12 category ceilings | Reduce records/pool, label quality loss; cap stops allocation |
| U10 | Wavelength bundle sharing across a dispersive interface | Sharing is only legal while transport is wavelength independent | P7 audit of Fresnel, absorption and source spectra | Independent wavelengths per path |
| U11 | Job priority with G3 tiles and D1 solves | A photon job must not starve settled view tiles | P10 scheduling measurement | Sequential jobs with a bounded slice |

None of these blocks P1 or P2. U1, U3 and U4 follow the owner direction above and need adjudication
after their measured evidence; the rest have an engineering fallback and are decided inside the part.

---

## 9. Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Scope: eleven parts exceed a single review cycle | High | Schedule | Checkpoints with independent evidence; parts can land in sequence without the whole |
| P5 touches the accepted G3 tracer | Medium | Regression in settled view tiles | Flag default off; sequence fixtures; G3 pixel ownership unchanged; separate closure scoring types |
| D1 `B₀` changes indirectly | Medium | Retained products invalid | Byte-identity test only under unchanged ordinary operator/partition/representation; separate RHS; physical-field contract for P9 |
| Adaptive field misbehaves on arbitrary charts | Medium | Visual seams, flux loss | P2 owns clipped, disconnected and non-planar fixtures before P3; P9 error/ownership contract |
| Spectral memory and colour policy | Medium | Worker budget, product surprise | 4 channels, no bins; both U1 axes measured; owner sees prism; baseline labelled |
| Joint-field projection breaks attribution | Medium | Signed caustic difference or changed ordinary solve | Separate baseline remains; joint difference labelled; U1 comparison |
| Sampling experiments do not transfer | High | Time spent for no gain | Negative results accepted; PRNG fallback; P10 records disposition |
| D2/D4 overlap in P9 | Medium | Parallel solver authority | Written boundary before P9; reuse or retire |
| Browser/backend differences | Medium | Preview breaks | Both backends from P4; no compute-only path |
| Qualification depends on slow references | Medium | Checkpoint delays | Tagged reference is CPU and offline; scenes are small |
| Memory category overflow | Medium | Worker cap exceeded | Explicit 128 MiB category ledger in §12 and P10; stop allocation and label |

---

## 10. Integration boundaries

- **D1.** The caustic bank is a second RHS on the same operator, independently attributable.
  `B₀`, its operator generation, its patch set and its display bank keep their contracts.
  `B₀` byte-identity applies only under unchanged ordinary operators and representations; a caustic
  rebuild never re-solves D1's ordinary system except through the shared factorization. P9 changing
  the partition is a new representation with a physical-field error/ownership contract, not a byte
  identity claim. U1 joint-field composition is a labelled alternative, not the baseline authority.
- **D2/D3/D4.** P9 extends or retires overlapping acceleration; it does not add a second solver.
  P8 reuses D3's proposal infrastructure where the mathematics is the same, instead of a parallel
  implementation.
- **P2/P3 interface.** P2 freezes its cell/sink interface at the first milestone; P3 consumes it and
  runs in parallel with P2 reconstruction work. Neither duplicates keys, coverage or normalization.
- **G3.** P5 adds one caustic path-state flag and separate closure scoring/continuation rules. G3's
  pixel ownership, tile resolution, ordinary closure, NEE/emitter exclusions and view products do
  not change. G3 keeps working when no caustic product exists.
- **G1.** The emitter sampler is shared; no second rectangle or disc sampler.
- **G2.** Sheets are connectors for both D1 and G4. Transmission is applied once.
- **C2.** Directional lobes are evaluated from the resolved material, not from a name.
- **LF/I1/I2.** The product is a retained world-space field and a closed contribution. It does not add
  a post effect, a screen-space pass or a persistent format.
- **P6/P8/P10.** P10 integrates qualified P6 directional and P8 sampling outcomes with labels and
  dispositions; no capability is dropped silently from P10's dependency set.
- **Concurrent work.** Any change to `transport/`, `diffuse/` or `optics/` records its dependency in
  the part checkpoint. Shared files are not overwritten; contracts are extended.

---

## 11. Completion conditions

The programme is complete when:

1. Every register row has a disposition and its evidence.
2. The production algorithms are integrated, not laboratory-only.
3. Reflected and transmitted caustics appear on actual editable receivers, in a mirror or glass view
   and in the diffuse bounce.
4. Narrow concentrated caustics and broad rough transmission both meet §7.2, with deterministic bias
   and statistical confidence reported separately.
5. Ownership is proved by the sequence tests (full caustic class covered by combined owners; ordinary
   paths not claimed; actual G3 coverage reported); `B₀` is unchanged under its scoped ordinary
   representation.
6. Spectral and directional behaviour is qualified: U1 composition chosen on evidence (both bounded
   spectral projection and spectral first-bounce material response investigated), U3 gated suffix
   target qualified with terminal labelled fallback, U4 Lambertian/dielectric diffuse/sheen qualified
   independently; unavoidable approximations documented.
7. Stage and Live Preview work on WebGPU and WebGL2.
8. Editing, relighting (including zero-to-positive), cancellation, retention, resume and invalidation
   behave correctly.
9. Performance and memory are measured at architectural scale within the 128 MiB category ledger.
10. Existing LF capabilities and the relevant test lanes pass.
11. The register and the limitations match what was delivered.

---

## 12. Budget and measurement plan

| Item | Target / ceiling | Measured at |
| --- | --- | --- |
| Worker incremental data | `≤ 128 MiB` total of the categories below | P10 |
| Raw photon deposits | `20 B/root` planning bound; default `1 Mi` roots (`2²⁰`) = `20 MiB`; cap `4 Mi` roots (`2²²`) = `80 MiB` conditional on ledger; if encoding exceeds 20 B/root, lower the root cap to keep this category `≤ 80 MiB` | P3, P10 |
| Field cell pool | `≤ 8 MiB` (packed 32 B base leaf per §3.2; optional spectral payload `16+4 B/leaf` and hierarchy metadata inside the pool) | P2, P7 |
| Per-source channel tables | `≤ 4 MiB`; merge labelled at cap | P3, P4 |
| Directional record slice | `24 B/record` packed per §3.2, capped `≤ 8 MiB` | P6 |
| Scratch/staging batch | `≤ 8 MiB` | P3 |
| Reconstruction graph/hierarchy/factors | `≤ 8 MiB` | P2, P9 |
| Published result/display bank/transfer | `≤ 4 MiB` | P4, P10 |
| Prior-epoch coexistence reserve | `≤ 8 MiB`; old non-display data released after withhold | P10 |
| **Category total** | **`128 MiB`** | P10 admission check and measured ledger |
| Default photon budget | `1 Mi` roots per source epoch, cap `4 Mi` | P3, P10 |
| Publication cadence | bounded batches; no partial publish after cancel | P3 |

The category ceilings are proposed targets until measured; P10 reports each category, the coexistence
peak and transfer bytes against the 128 MiB cap. The 20 B/root raw-deposit figure is a planning
envelope; the compact encoding is fixed in the P2/P3 data contract and if it needs more bytes the
root cap is reduced so the raw category stays at or below 80 MiB. Any cap stop labels the product; it
never evicts silently. The owner sees the measured values at the checkpoint, not the target.

---

## 13. Handoff record

**Current state.** Planning gate. No production code, no worker job, no field, no solve change. The
documents in this PR and the retained planning fixture are the deliverable. The contract-consistency
corrections applied at the reviewed head cover spectral adjudication, separate caustic ownership and
joint-field projection, photon normalization and gain metadata, closure scoring and energy ledgers,
estimator representation, `B₀`/P9 ownership, P2/P3/P10 dependencies, thresholds and memory.

**Next action after approval.** P1: the class oracle, the reference scenes, emission algebra fixtures
and promotion of the retained contract fixture to repository witnesses. P2 publishes its cell/sink
interface milestone; P3 starts on that milestone while P2 develops reconstruction.

**Record to maintain.** Each checkpoint appends: completed part, files, commands, measurements,
decisions, rejected alternatives, known failures and the next ready work. The register above is the
single source of coverage truth; a row moves only with evidence.

**Acceptance boundary.** The decomposition, eleven implementation parts and general dependency
sequence were accepted in substance. This revision is the requested targeted contract-consistency
correction, not a reopening of the programme design. U1, U3 and U4 stay open at acceptance under the
owner's direction: U1 investigates and qualifies both bounded spectral projection and spectral
first-bounce material response; U3 keeps state-gated suffix continuation as the target with terminal
closure as labelled fallback; U4 targets Lambertian, coupled dielectric diffuse and Charlie sheen
with independent qualification. Their evidence arrives at C3–C5 and the owner adjudicates there.
Implementation starts only after plan acceptance; until then PR #586 stays draft and no production
code is written. No merge or enqueue.
