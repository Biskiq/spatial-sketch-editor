# G4 · Caustic flux on actual receivers — engineering brief

**Status:** planning input, superseded in part by [`g4-programme.md`](./g4-programme.md) and
[`g4-adjudications.md`](./g4-adjudications.md). No production code is started, merged or enqueued by
this document. The measured experiments and contract inventory remain valid; the decisions marked
superseded in the programme replace the corresponding rows here. The gate correction supersedes
§5.2–5.4, §5.6–5.8, §6.1–6.4 and the affected §8.1 rows; in particular `H_c` excludes `B₀`, the
physical photometric vector is `(0.279445447, 0.664464840, 0.056089712)`, production uses deferred
conservative reconstruction and source strata, and incident deposits are not a power partition.

**Inputs inspected.**

| Input | Revision |
| --- | --- |
| Approved G4 specification | [`directional-optics.md`](./directional-optics.md#g4--caustic-flux-on-actual-receivers) on `main` |
| G3 final accepted implementation (PR #584) | merged head `f7d5ac5d16`, merge commit `0e4778b68f` |
| V1 / D1 / D2 contracts | [`transport.md`](./transport.md) |
| G1 emitter sampler and G2 sheet model | [`directional-optics.md`](./directional-optics.md), [`emitters/sampling.ts`](../../../apps/editor/src/lib/render/emitters/sampling.ts) |
| Surface correspondence (S1) | [`surfaces-and-craft.md`](./surfaces-and-craft.md#s1--surface-correspondence-at-the-first-shared-consumers) |
| Optical lifecycle | [`rendering.md`](./rendering.md), [`instrument.md`](./instrument.md#i2--bounded-residency-prepared-reading-and-grand-hall-acceptance) |
| Incumbent code | `apps/editor/src/lib/render/{transport,diffuse,optics,emitters}`, `packages/project-model/src/materials` |

Working tree: an isolated worktree on branch `docs/g4-caustic-brief` from `origin/main` at
`0e4778b68f`. G3 is merged, so the "G3 before G4" gate is satisfied. This brief still treats G3 as
a dependency that can change: every G4 acceptance step names the G3 contract it consumes.

Part 2 of this brief is [`g4-advisor-packets.md`](./g4-advisor-packets.md). It holds the two
self-contained packets for genuinely open decisions.

---

## 1. Commissioned outcome

G4 adds **caustics formed by actual editable geometry** to the settled lighting of the World:

- a source from the admitted families emits photons;
- photons take the physical specular and transmission events that G3 already implements;
- the first diffuse lobe they meet records the arriving flux;
- the recorded field is a named component of the *incident* light on real receivers, so D1's
  retained diffuse solve propagates it and G3's settled view tiles read it;
- the drawn World shows the caustic on its receiver, in a mirror or glass view, and as the diffuse
  bounce it casts;
- any edit that changes the paths removes the old focal energy before the new product is shown.

Explicitly **not** the outcome: a single lens fixture, a projected texture, a screen-space effect,
a camera-only photon pass, or a prototype beside the optical system. The estimator is one forward
producer inside the existing optical worker, published through the existing Stage and Live Preview
paths, on both rendering backends.

The capability ceiling stays as the specification states it: reflected and transmitted caustics,
dispersion, finite sources, absorbing media, nested solids, thin panes, C2 layered finishes, and
every receiver that D1 already solves. Ordinary approximations (finite kernel radius, receiver
footprint) stay labelled; the product never claims material metrology.

---

## 2. The covering relation: what G3 excludes is exactly what G4 must produce

This is the first thing to settle, because everything else depends on it. If the two estimators do
not partition the path space exactly, G4 either double counts or leaves holes. The partition is not
"G3 handles rays, G4 handles photons". It is a partition **by path class**.

### 2.1 Definitions

A path is written in light-to-eye order: `L` source, then events, then `E` the eye (or a receiver
sample). `D` is a diffuse (Lambert) scattering event. `S` is a **designated specular event**:

| Event | In the class | Why |
| --- | --- | --- |
| Dielectric boundary crossing, smooth or rough GGX, including matched index (η = 1) | yes | It is a physical transmission event of a volume boundary. G3's straight-segment query refuses it (`refracted-path-required`), so D1's incident term has no other producer. |
| Dielectric reflection (smooth delta or rough GGX) | yes | Same boundary event; reflection also bends. |
| Opaque GGX conductor/dielectric specular lobe (the lobe `sampleSurface` labels `specular`) | yes | A physical specular lobe, sampled by the same mixture G3 uses. |
| C2 clearcoat / coat specular (inside `evaluateCraftBsdfSplit`'s `specular` part) | yes | Same. |
| Thin-sheet reflection `R_sheet` | yes | It bends the ray and it is a specular lobe. |
| Thin-sheet straight-through transmission `T_sheet` | **no** | G2 owns it. D1 multiplies it once into the incident term of every straight segment. Counting it as `S` would produce a second copy of the same transmitted light. |
| Lambert diffuse lobe, sheen | **no** | These are diffuse events, D1's domain. |
| Emission from a decorative emissive mesh | **not a source** | Emissive meshes are not admitted sources (D1: "reported, never fabricated"). See S9. |

**The caustic class** is `C = L S⁺ D E*`: a source, one or more designated specular events, the
first diffuse event, then any camera-side suffix. **G4 produces `C`. G3 produces the complement.**

### 2.2 What G3 already does (verified on `f7d5ac5d16`)

G3's eye-order path state carries `seenDiffuse` (a diffuse lobe has been sampled since the camera)
and `causticPrefix` (a designated specular event has occurred after that diffuse lobe). In eye
order, `C` appears as `E … D S⁺ L`. G3 excludes every light-side contribution while
`causticPrefix` is set:

| Contribution | Code | Rule |
| --- | --- | --- |
| Rect emitter hit on a BSDF ray | `transport/path.ts` `rectHit` branch | dropped if `causticPrefix` |
| Sky or Sun-disc hit on an escaping BSDF ray | `transport/path.ts` escape branch | dropped if `causticPrefix` |
| Decorative emissive hit | `transport/vertex.ts` `opaqueVertex` | dropped if `causticPrefix` |
| Specular part of NEE at a mixed opaque surface | `opaqueVertex` NEE | weight 0 when `seenDiffuse` |
| NEE at a rough dielectric vertex | `dielectricVertex` | `airReflectionNee`/`airExitNee` false when `caustic` |
| Straight shadow segment through a dielectric | `context.ts` `visibility` | `refracted-path-required` refusal, counted |

Each exclusion increments `stats.causticOmitted` and the tile carries the label
`caustic-omitted`. That label is the *existing evidence* that G4 has work to do. G3's own
qualification already proves the class is excluded from NEE, from emitter hits, from sky hits,
from thin-sheet reflection and from emissive meshes
(`tests/lib/render/transport/g3-adversarial.test.ts`, cases at lines 250–470).

### 2.3 The two matching conditions G4 must satisfy

1. **Same lobe mixture.** At a surface with several lobes G3 samples one physical lobe
   stochastically (`surface.ts` `sampleSurface`, `evaluateSurfaceSplit`; C2's
   `sampleCraftBsdf`/`evaluateCraftBsdfSplit`). The path belongs to the lobe that was sampled, not
   to the surface. G4 must call the *same* functions with the same mixture probabilities, so that
   "the sampled lobe" means the same random partition in both estimators. A photon that reaches a
   mixed surface and samples the specular lobe continues and may deposit later; a photon that
   samples the diffuse lobe deposits there. Neither outcome is double counted, because the two
   lobes partition the BSDF integral.
2. **Same physics.** The photon tracer must use the same interface model (G3's
   `materials/dielectric.ts`), the same medium stack keyed by occurrence path, the same Beer
   attenuation over metric length, the same sheet `R`/`T` model, the same V1 coverage cutoff and
   back-face rule, and the same uncertainty refusals. A photon that crosses a boundary by different
   rules is not the same path.

### 2.4 Why G3's closure does not make this a double count

G3's settled path value is not "one sample of one path". At the first diffuse vertex it adds D1's
retained `B/π` and stops (or continues with the remaining specular lobes only). So the tile's value
is *D1's diffuse field at that point* plus the specular chains traced beyond it. That is why G4's
deposit must be **inside D1's field**, not an extra term added at G3 vertices (see §6). The two
producers stay exclusive because:

- D1's field contains only `L D* E` paths (direct, sky, diffuse exchange, sheet transmission);
- G3 adds `L S⁺ E` and the camera-side suffixes of diffuse hits;
- G4 adds `L S⁺ D` arrivals, as an incident term of D1's field.

At most one first diffuse event exists per source prefix, so a deposit happens at most once per
photon path. §6.4 gives the accounting identity.

---

## 3. Photon emission

### 3.1 The general rule

For a source `i` with emitted radiance distribution `L_e(x, ω)` (or intensity for a point), choose
the source with probability `P_i`, sample position with density `p_A` and direction with density
`p_ω`, and let the photon carry

```text
p_photon = L_e(x, ω) / (P_i · p_A · p_ω · N)          [W, or W per sampled band]
```

with `N` the declared total emission count of the product. This one equation produces every family
below. `N` is a declared budget, not a running count: the estimator (§5) divides by it implicitly
through `p_photon`, which is exactly the specification's "divide by total photons emitted".

**Source selection.** `P_i ∝ Φ_i`, the source's total emitted power (luminance-weighted, matching
the existing `weights` in `transport/lights.ts`). A source with zero power gets no photons. A dim
source is then noisy; that is a variance choice, not a bias, and the per-source channel of §5.6 lets
a later gain edit scale it in place.

### 3.2 Families

| Family | Position | Direction | `p_photon` |
| --- | --- | --- | --- |
| Rect (G1 Area) | uniform area, `p_A = 1/A` | cosine over the emitting hemisphere, `p_ω = cosθ/π` | `π L A / (P_i N)` (constant) |
| Distant (Sun/Moon disc) | uniform over the aperture disk, `p_A = 1/(πR²)` | uniform in the cone, `p_ω = 1/Ω`, `Ω = 2π(1−cos α)` | `E π R² / (P_i N)` with `E = L Ω` |
| Point/Spot/profile | fixed position | density `∝ I(ω)`, normalized over the sphere or the spot cone | `Φ / (P_i N)`, `Φ = ∫ I dω` |
| Sky (disc-free) | uniform over the same aperture disk | `createSkySampler` proposal, `p_ω = p_sky(ω)` | `L(ω) π R² / (p_ω P_i N)` |

The aperture is the **projected bounding disk of the scene**: the disk of radius `R_scene` in the
plane tangent to the scene's bounding sphere on the source side, centred on the tangent point.
Beams sampled uniformly on that disk enclose every receiver, and the excess area costs variance
only. `R_scene` is the same radius `transport/host.ts` already computes for light selection.

Measured check (disposable experiment, §11): a 0.53° cone at 40° incidence on a tilted 1 m disk
deposits `E = 0.8659` against the analytic `E cos θ = 0.8660` (ratio 0.9999). The same estimator
with an aperture smaller than the scene's projection reads 0.566 and 0.142. The enclosing aperture
is not cosmetic; a smaller one loses flux.

**Point and spot emission is new work.** G3 samples a point source only *toward* a receiver, so no
forward direction density exists yet. G4 needs one sampler over the pinned Type C table
(`packages/project-model/src/photometry`): build a bounded CDF over the table's (vertical,
horizontal) nodes using `tableIntensity` and the declared symmetry, normalize by `integrateTable`,
and sample with two uniforms. `Φ = tableFlux(table) × intensity`. An authored spot cone multiplies
the density and the power consistently. This is a small, independently testable unit, like G1's
emitter sampler.

### 3.3 Wavelength

The specification says to choose the wavelength at emission. G3 chooses a wavelength at the first
*dispersive* event, per path. G4 cannot: a photon's power and its chromatic identity must exist
before the first interaction.

**Decision (S4).** The band model is a property of the epoch, not of the photon: if the accepted
scene has at least one admitted dispersive solid (`refraction.kind === 'cauchy'`, `b > 0`), the
product is spectral; every photon then samples `λ = sampleWavelength(rotation, index)` from
`transport/spectrum.ts`, using a per-run rotation and the photon's ordinal. Otherwise the product is
RGB and photons carry RGB power. Mixing modes inside one product is forbidden: a map with mixed
bands cannot be compared, rescaled or validated.

`p_photon` then uses `upsample(L_e, λ)` and the projection weights of `transport/spectrum.ts` are
applied at *gather*, not at deposit, so deposits stay non-negative (§5.7 and Packet 1).

**Consequence.** A spectral product costs one wavelength sample and one `tint` per medium event,
the same as G3's spectral paths. A non-dispersive scene pays nothing. The rule also keeps the
"one white source, not one source per band" requirement exactly: `Φ` is the total across
wavelengths.

---

## 4. Photon transport

### 4.1 Dielectric interfaces: importance mode, no η²

`materials/dielectric.ts` already separates the physical weight from the sampling density with
`TransportMode = 'radiance' | 'importance'`: radiance mode divides a transmitted value by `η′²`,
importance mode does not. **Photons carry power, not radiance, so G4 samples and weights in
`importance` mode** (`sampleDielectric(..., 'importance')`, weight `f·|cos θ|/pdf`). Applying the
radiance-mode `1/η′²` would lose 30 % of the transmitted power at every air→glass entry
(`1/1.5² = 0.444`), and the error does not cancel at a slab because entry and exit sit in different
media chains.

**Roulette** uses the power throughput. G3's `etaScale` exists to keep the *radiance* estimator
unbiased across refractions; photons must not use it.

**Rationale for the reciprocity claim.** Both estimators integrate the same interface BSDF. The
radiance/importance split is a change of measure for estimating a *density along a ray*, not a
change of the scattering function. A photon's power fraction across an interface is the Fresnel
coefficient, which is the energy ratio in both directions; the narrowing of the beam is then
carried automatically by photon density on the receiver. This is why deposits need no `η²` factor
and why the receiver estimate stays an irradiance.

### 4.2 Mediums, sheets, surfaces

| Event | Photon rule |
| --- | --- |
| Segment inside a solid | `exp(−σ_a d)` per channel from `Band.sigma`, same as `path.ts` |
| Air segment with E2 fog | `exp(−τ_fog)`, the same `fogDepth` G3 applies; a fog edit invalidates the product |
| Thin sheet | Bernoulli `R_sheet` versus `T_sheet·colour` with per-channel weights, exactly G3's `sheetVertex` split. Reflection counts as `S`; transmission does not change the specular counter |
| Opaque mixed surface | `sampleSurface`: the `specular` lobe continues and increments the `S` counter; the `diffuse` lobe deposits if the counter is ≥ 1, otherwise the photon ends |
| Decorative emissive mesh | photon ends; counted as `caustic-emitter-unavailable` (§S9) |
| Coverage below cutoff | the candidate is rejected and traversal continues, as in V1 |
| V1 uncertainty | photon dropped, counted; the product is labelled |
| Admitted emitter hit | photon absorbed (it left the scene into a light) |
| World exit | escaped; counted |

### 4.3 Deposit predicate

> **Superseded by D2** in [`g4-programme.md`](./g4-programme.md#2-settled-decisions): score incident
> power at the first diffuse opportunity, before lobe selection, and end that scored history. The
> selected-lobe rule below is the original design and is not authoritative. The matched-index
> paragraph stands.

A photon deposits **only if at least one designated specular event has occurred since emission**
and the sampled lobe at the current opaque surface is diffuse. A photon that reaches a diffuse
surface with no specular event is the direct class `L D`, which D1 already owns (including its
single `T_sheet` factor). Depositing it would duplicate D1's incident term. Terminating it is the
mirror image of G3's exclusion and keeps the partition exact.

The one intentional asymmetry is the matched-index solid: G3's `isMatchedIndex` transmission is a
straight-through delta, and D1's shadow segment still refuses it (`refracted-path-required`). The
photon therefore *does* count it as a specular event and *does* deposit. That closes a hole that
both existing producers label and neither fills.

---

## 5. Receiver-side estimator

### 5.1 Receiver cells

**Decision (S8).** The estimator lives on **one** cell lattice: the oriented receiver cells that
D1 already builds for display (LF chart texels, nominal 0.1 m, plus the site lattice for movable
receivers), clipped to real covered area with the same contact cuts. Solver patches (0.5 m) do not
hold a second estimate; a patch's incident caustic is the area mean of the cells inside it. One
lattice means one radius state per cell and no contradictory values between the solve and the
display.

Each cell carries `(E, N_eff, R, m_batch, per-source scale)`. Deposits are stored separately in
world space so the lattice can be rebuilt without re-emitting photons.

### 5.2 Kernel and support area

> **Superseded by D6** and adjudications §7: production uses deferred conservative reconstruction
> from raw cell flux; the pointwise clipped full-disk normalisation below is not the production
> estimator. Its measurements remain comparison evidence.

The kernel is a disk of radius `R` **in the receiver's surface measure**, not a ball in 3D. The
support area is the area of `disk(x, R)` intersected with the cell's chart, cut at chart and
coverage boundaries. The estimate is

```text
E_c = Σ_{p in support} Φ_p / A_support(R)
```

Dividing by the clipped area is required at boundaries: photons that fell outside the chart are not
in the sum, so using the full `πR²` would under-estimate the edge. Applying both a full-disk and a
clipped normalisation is the documented failure; the specification forbids it and this brief keeps
the prohibition. A deposit is admitted to a cell only if it shares the cell's **surface ownership**
(occurrence, chart or connected component, side) and `n_p · n_c ≥ cos 30°`. This is what prevents
light leaking through a partition wall or around a crease.

### 5.3 Radius schedule and the pairing that is easy to get wrong

> **Superseded by D6** in the programme and adjudications §7: production uses deferred conservative
> reconstruction from raw cell flux. The progressive density pairing below is retained as a
> comparison only and is not the production estimator.

The specification gives `N′ = N + αm`, `R′² = R²(N′/(N+m))`, `α = 2/3`, and "rescale accumulated
flux with the same area ratio, divide by total photons emitted and support area". That is sound
only when the flux accumulation and the photon power use the **same normalisation**. Two correct
pairings exist:

```text
(a) full flux sum, power divided by the total emitted count
    τ′ = τ·(A′/A) + Σ_batch          E = τ / A′
    N′ = N + αm,  R′² = R² N′/(N+m)

(b) α-weighted mean, power divided by the batch's emitted count
    Ē  = Σ_batch / A               (counted in the support it was sampled in)
    E′ = (N·E + αm·Ē) / N′
```

Mixing them biases the answer by a factor of the batch count or of `α`. The specification's
sentence describes (a); the phrase "effective count" in the same sentence describes (b). The
implementation must state which one it uses and test the pair. **Decision (S11): (a)** is the
implementation. It matches the specification's wording, has one power normalisation for the whole
product, and needs no per-batch renormalisation when batches have different sizes.

### 5.4 Measured behaviour of the recursion

> **Superseded by D6** and adjudications §7–8: the recursion measurements below are retained as
> comparison history only. Production uses deferred conservative reconstruction; historical-bandwidth
> accumulation must not enter the production path.

Disposable 1-D experiment: a Gaussian caustic of `σ = 4 cm`, photons landing with density
proportional to the irradiance, truth peak 1.0. Six independent seeds per cell.

| Scheme | Photons | Peak ratio | Integrated ratio |
| --- | ---: | ---: | ---: |
| Fixed radius `R₀ = 0.02 m` (α = 1) | 160 k | 0.961 | 0.999 |
| Fixed radius `R₀ = 0.05 m` | 160 k | 0.793 | — |
| Fixed radius `R₀ = 0.10 m` | 160 k | 0.499 | — |
| Full sum, `R₀ = 0.10 m`, α = 2/3 | 40 k | 0.710 | 1.048 |
| Full sum, `R₀ = 0.10 m`, α = 2/3 | 640 k | 0.797 | 1.027 |
| α-weighted mean, `R₀ = 0.10 m`, α = 2/3 | 640 k | 0.770 | 1.009 |

Conclusions that change the plan:

1. **The integrated flux is right; the peak is biased by the kernel.** A 4 cm feature under a
   10 cm kernel cannot be sharp, and `R ∝ N^{-1/6}` at α = 2/3 shrinks slowly: 640 k photons only
   take `R` from 0.10 m to 0.041 m.
2. **`R₀` is a first-order decision, not a local constant.** "Radius tied to local footprint" must
   mean *the smaller of the receiver footprint and the expected caustic scale*. A defensible rule:
   `R₀ = clamp(0.5 · f, 2 mm, 2 · cell edge)`, where `f` is the estimated focal feature size
   (`max(source angular size × focal distance, geometric blur)`), falling back to the cell edge when
   no estimate exists. The error-versus-radius report the specification already requires is the
   evidence that this choice was made, not tuned to pass.

### 5.5 Progressive accumulation and empty batches

A batch with `m = 0` in a cell changes nothing: no radius, no count, no area rescale. Do not shrink a
radius on no evidence. `E`, `N` and `R` are per cell, per source channel. Sums are FP32; the
per-cell table is small and may stay in the worker.

### 5.6 Per-source channels and the exact form of a gain edit

> **Superseded by D7/D8** and adjudications §10: production uses separately allocated source strata
> with conditional weights and per-source root denominators `N_i`; global mixture is a complete
> alternative only. Channels carry unit-gain/gain-weighted metadata and `baseGain`; a gain edit
> scales by `g'/g`. Zero-to-positive emits a new stratum only when no retained channel exists;
> a previously positive hidden channel re-enables without retracing. The normaliser derivation
> below is the rejected alternative.

Each deposit records its source index and a **gain-free weight** `Φ_i / w_i`, where `w_i` is the same
selection weight `transport/lights.ts` uses. The query applies the current normaliser `Σw / N` and
the current gain. This is the "separately accumulated source channel" that provably scales, and the
proof is worth stating because a naive per-channel scale is not exact:

- selection is `P_i = w_i / Σw`, so `p_i = Φ_i / (P_i N) = (Φ_i / w_i) · (Σw / N)`;
- a gain `g_i` multiplies `Φ_i` and `w_i` by the same factor, so `Φ_i / w_i` is unchanged and the
  channel's deposited *count* grows by `g_i`; a retained deposit set therefore scales by `g_i`;
- `Σw` changes, so **every** channel's normaliser changes by `Σw′/Σw`. The query applies it to all
  channels; no re-emission is needed.

Only a gain or an authored intensity edit has this property. A change to the source's position,
size, direction, angular profile or **spectrum shape** changes the sampled positions, directions or
per-wavelength power, and invalidates the channel globally. A point-source gain edit is cheap; a
Sun-angle edit is not.

### 5.7 Spectral storage and the RGB estimate

> **Superseded by D9/D10 and adjudications §5–6, §15**: accumulate the signed continuous dual weights
> plus a radiometric channel and project once after source summation. Physical CIE Y uses
> `(0.279445447, 0.664464840, 0.056089712)`; existing Rec.709 display/G3 luminance keeps
> `(0.2126, 0.7152, 0.0722)`; radiometric power is separate. U1 qualifies bounded spectral projection
> and spectral first-bounce material response. The per-deposit wavelength storage below is not the
> production design.

Deposits store `(position, normal, cell, source, λ, flux)`. The RGB estimate is produced at gather
time. Two candidate reconstructions and their problems are the subject of Packet 1; the brief's
default is the **non-negative bin accumulation** described there, because a signed per-cell RGB
value cannot enter D1's solve (D1 refuses non-finite or negative published totals).

### 5.8 What is stored, and what is retained

> **Memory accounting clarification:** the field list below is illustrative and sums to 24 B/root.
> Production uses a compact P2/P3 raw-deposit encoding budgeted at 20 B/root within the 80 MiB raw
> category (`4 Mi` roots cap, `1 Mi` default); if encoding exceeds 20 B/root, the root cap is lowered
> to keep the category `≤ 80 MiB`. Full category ledger: adjudications §17.3 and programme §12.

Two layers:

1. **Raw deposits.** Append-only, world space, `~20 B/photon` at FP32 (position 12, normal 12 is not
   needed per deposit if the cell carries it; cell index 4, source 2, λ 2, flux 4). Capped by the
   worker's optical budget (`instrument.md`: 128 MiB incremental worker/CPU optical data). At 1 M
   photons the raw layer is about 20 MiB. When the cap is reached the product keeps accumulating
   statistics and reports `caustic-photon-cap`; it never drops old deposits silently.
2. **Cell table.** Rebuilt from the raw layer by a scatter pass whenever the lattice changes. Size is
   cells × (E, N, R, m) per channel, which is megabytes, not tens of megabytes.

Retained deposits are **view-independent**, so a camera move, an orbit or a Preview mount reuses
them without work. This is the property that makes them worth retaining at all.

---

## 6. Composition with D1 and G3

### 6.1 The caustic channel of D1's incident term

> **Superseded by D5 and adjudications §4, §15–16**: `H_c` excludes `B₀`; ordinary and caustic
> closure scoring are separate, and the separate-channel baseline is independently attributable.
> Joint-field nonlinear projection and spectral first-bounce material response are U1
> investigations. `B₀` remains untouched and byte-identical only under unchanged ordinary inputs,
> operator generation, partition and representation (adjudications §16). The linear split below is
> the brief's original derivation.

D1 solves `(I − diag(ρ)F) B = diag(ρ) H₀`. The specification already says the focused transmitted
flux is "G4's own named component in `H0` and never part of the diffuse closure"
([`transport.md`](./transport.md#d1--a-retained-diffuse-solve-on-actual-receivers)). G4 therefore
publishes, per receiver cell, the incident caustic irradiance `E_c(x)`.

Because the solve is linear, split it:

```text
b₀ = diag(ρ) H₀(direct, sky, sheet transmission)      B₀ = A⁻¹ b₀
b_c = diag(ρ) H_c(patch mean of E_c)                  B_c = A⁻¹ b_c
```

`B₀` is today's product, unchanged and bit-comparable. `B_c` is new. One extra solve on the same
frozen operator costs one vector and one sweep sequence; the factorization cache is already exact
for a shared operator.

### 6.2 One function for every consumer

> **Superseded by D5, D10, D16 and adjudications §4, §15**: define `H_ord = B₀/π` and
> `H_c = (L_c + B_c − b_c)/π` separately; never score `H_c` containing `B₀` on the state-gated
> continuation. The combined `H_c = E_c + F B_c` and `L_c` definitions below are the brief's
> original form and include the local/propagated incident field, not final closure scoring.

Define, at a receiver point `x` on patch `j`:

```text
H_c(x, j) = E_c(x) + (F B_c)[j]                 incident caustic (local first arrival + propagated)
L_c(x, j) = (ρ_j / π) · H_c(x, j)               outgoing caustic radiance
```

`(F B_c)[j]` is one matrix-vector product computed once after the solve, not per query.

| Consumer | Uses |
| --- | --- |
| D1 solver | `b_c` from the patch mean of `E_c` |
| D1 display bank (raster World) | `L_c` at each display texel, in the **direct-response** bank |
| G3 `DiffuseClosure.radiance(hit)` | `B₀[j]/π + L_c(x, j)` |
| Laboratory components | `H_c`, `B_c` as a separate, derivable bucket |

**Why the direct-response bank.** `direct.ts` already publishes a settled direct correction in its
own signed bank "because it must take the **direct** diffuse response; the environment bank takes
the indirect response, and mixing them would shade the correction as bounce". A caustic incident on
a receiver is the same kind of quantity: it takes `ρ/π` at that texel, and its *bounce* is already
inside `B_c` at the other texels. Adding it to the environment bank would shade the spot as if it
were light from somewhere else, and would also fold it into the indirect response twice.

**This is the most important correction to the approved text.** "At each diffuse-lobe gather add
that caustic prefix via the photon estimate" cannot mean "add the estimate on top of `B`": `B`
already contains the caustic as part of `H₀`. It must mean "add the *checked-out* caustic channel",
which is `L_c` above. Without the check-out, every G3 pixel that closes on D1's field double counts
the caustic. If the second solve is refused or unconverged, the fallback is the patch-mean closure
`B_c[j]/π` with the label `caustic-closure-patch-mean`; the estimate is then correct but blurred
(see U2).

### 6.3 No MIS between G3 and G4

The two estimators are not two sampling strategies for the same integral, so the power heuristic does
not apply and must not be introduced. They cover disjoint classes (`C` and its complement). The only
discrete probabilities that enter G4's throughput are the source choice and the per-event lobe
choice, and both are already in `p_photon` and in `f/pdf`. Adding a cross-technique MIS weight would
break the partition.

### 6.4 Accounting identity (the acceptance test that proves exclusivity)

> **Superseded by D16 and adjudications §4.4**: the identity below treats incident deposits as a
> power partition. They are measurements and can exceed launched power across sequential receivers.
> Keep separate incident-measurement and mutually exclusive reflected-power ledgers; the analytic
> fixture is `40+10+10+40 = 100 W` with incident deposits summing to `150 W`.

For one source `i` in one epoch:

```text
Φ_i = Σ_receiver deposits          (incident flux, before albedo)
    + Σ_medium absorption
    + Σ_escaped
    + Σ_absorbed at opaque non-diffuse / admitted emitters
    + Σ_direct-class terminated   (photons with no specular event: D1 owns them)
    + ε_uncertain
```

Each term is a counter in the job. A missing or duplicated producer shows up as a mass defect
outside the Monte Carlo interval. The deliberately-duplicated control adds one term twice and must
fail the same test. This is the numerical form of "exclusive contribution ownership".

---

## 7. Lifecycle and integration

### 7.1 One more job in the existing worker

`optics/protocol.ts` has a closed `Request` union; add `{ kind: 'photons'; id; epoch; job }` and a
`CausticOutcome` with cumulative passes, exactly as `{ kind: 'trace' }` does. The worker owns the
photon engine, the deposit array and the cell table. The main thread owns nothing but the published
summary and the packed display bank. No new worker, no new scene install, no second epoch.

### 7.2 Bounded work

- Batches of a declared size (start 20 k photons), a chunk check every ~2 k paths, the same
  `yieldTask` cadence `transport/host.ts` uses.
- A per-batch triangle budget, mirroring `PATH_TRIANGLE_BUDGET`. A path that exceeds it is dropped
  and counted, never silently continued.
- A hard deposit cap from the optical byte budget. Exceeding it stops emission and labels the
  product; it does not evict.
- A pass publishes only on a batch boundary, with a fresh summary and no partial cell table.
  Cancellation, supersession or an obsolete epoch discards the batch and publishes nothing.
  Determinism: seeds are `(epoch-independent run seed, photon ordinal)`, so the same ordinal gives
  the same photon across a pause/resume, a chunk change and a second run with the same budget.
  This is the "two batch sizes with the same photon IDs" test.

### 7.3 Invalidation

| Edit | Action |
| --- | --- |
| Camera, orbit, exposure, display EV | nothing; deposits are view-independent |
| Source **gain** or authored intensity only | re-derive `Σw` and the channel gains at query time; no re-emission (§5.6) |
| Source position, size, direction, spectrum shape, profile | drop that source's deposits and re-emit that channel; if the spectrum shape changed, the whole band model may change (S4) |
| Geometry, transform, topology, IOR, absorption, roughness of an optical solid | global invalidation: stop emission, publish `withheld`, discard deposits, rebuild |
| Reflectance **colour** only | **not** an invalidation: deposits are incident irradiance and albedo is applied downstream. D1 re-solves `b_c` with the new `ρ` |
| Roughness, metalness, coat, sheen, IOR, transmission or emission of any surface | invalidate: the sampled-lobe partition and the emitted power changed |
| Sky field, time, weather, fog | invalidate: emitted directions, spectrum normalisation and extinction all changed |
| D1 patch or chart rebuild | rebin the cell table from the retained deposits; no re-emission |
| Epoch, Save, Undo, asset change | new product; nothing from the old epoch is delivered |

"Remove obsolete concentrated energy immediately" means the old product is *withheld* before the
first new batch is shown. A stale focal spot on the floor is worse than no spot.

### 7.4 Both backends and Preview

The estimator is CPU worker code, so WebGPU and WebGL2 get the same numbers. The only backend
coupling is the display bank, which already exists on both. The acceptance evidence must show the
same scene with the spot on WebGPU and on forced WebGL2 (the G3 probe pattern), and a
`VisitorPreviewSurface` mount that publishes a caustic product. Per the device-floor ruling,
withholding G4 on WebGL2 would need a separate owner change; nothing here requires it.

### 7.5 Residency

Charged to the optical worker ledger (`diffuse/memory.ts` pattern): raw deposits, cell table, hash
buckets, scratch batch, and the published bank delta. Report retained, coexistence peak and transfer
bytes. The old snapshot limit of one applies.

---

## 8. Decision register

Each settled row names its basis and the consequence of the wrong choice. The alternatives that were
rejected, and why, are listed first so that a reviewer can challenge the rejection rather than
re-derive it.

### 8.0 Alternatives considered and rejected

| Alternative | Why it was rejected |
| --- | --- |
| A caustic mesh from a single lens onto a plane | Fails stepped, disjoint and imported receivers; the specification already rejects it for the Cabinet and Hall |
| Radiance-mode photon weights | Loses `1/η² = 0.444` per entry (56 % on the first air→glass crossing); not recoverable by more photons |
| Per-batch photon power with a plain flux sum | Over-counts in proportion to the batch count; measured peak 7.7× the truth at 32 batches with a 2 cm kernel |
| Two radius states, one per patch and one per chart | The drawn spot and the bounce it casts disagree; two values for one physical quantity |
| Add the photon estimate at G3's diffuse vertex on top of `B` | `B` already contains it; double counts every G3 pixel that closes on D1 |
| Put the caustic in the environment (indirect) bank | The spot is shaded as light from elsewhere and appears twice |
| MIS between G3 and G4 | The classes are disjoint; a heuristic weight over disjoint classes biases both |
| Emit photons from decorative emissive meshes | Not an admitted source; would light the scene twice (proxy light plus panel) |
| Aperture plane through the scene centre | Half the beam starts downstream of a tilted receiver; measured factor 0.50 on the enclosing disk |
| Global invalidation on every edit, albedo included | Discards the cheap part; albedo is applied downstream and only needs a new `b_c` solve |
| Screen-space, projected-texture or camera-space caustics | Outside the commissioned outcome; they cannot light an off-camera receiver or a mirror view |

### 8.1 Settled

> **Superseded rows:** S4/S6/S7/S11/S13 and their derivatives are replaced by D2, D5, D6, D7, D8,
> D9, D10, D12, D16 and D17 in the programme and adjudications §4–§10, §15–§17. The rows remain as
> the brief's historical record; the programme decisions are authoritative.

| # | Decision | Basis | Consequence if wrong |
| --- | --- | --- | --- |
| S1 | The caustic class is `L S⁺ D E*` with `S` exactly as §2.1; G4 produces it and G3 produces the complement | G3's accepted implementation already excludes it, with tests | A wrong boundary yields either a duplicated transmitted term (sheet transmission counted as `S`) or a missing one (matched index excluded) |
| S2 | G4 reuses G3's sampled-lobe mixture and physical interface code | §2.3; the partition is by sampled lobe | Two different lobe partitions leave a stochastic set of paths owned by neither |
| S3 | Photon throughput is power transport: `importance` mode, no `η²`, roulette on power | `materials/dielectric.ts` mode contract; measured `1/η² = 0.444` loss | A 30 % darkening at every entry, not recoverable by more photons |
| S4 | The band model is chosen per epoch (any dispersive solid ⇒ spectral for all photons); λ sampled at emission, projected at gather | §3.3 | Mixed-band products are incomparable and the "one white source" test fails |
| S5 | One aperture rule for distant and sky sources: the bounding sphere's tangent disk of area `πR²` | Measured: ratio 0.9999 enclosing, 0.566/0.142 undersized | Under-sized aperture silently loses flux (bias, not noise) |
| S6 | Photon power is normalised by the declared total emission count `N`; `P_i ∝ Φ_i` | §3.1 | A per-batch normalisation with a plain sum over-counts by the batch count |
| S7 | A photon deposits only after at least one `S`; a no-`S` diffuse hit ends it | §4.3 | Duplicates D1's direct term; the defect scales with the whole direct field |
| S8 | One receiver cell lattice, shared by the solve and the display; patches use the area mean | §5.1 | Two lattices with different radii give a contradiction between the drawn spot and its bounce |
| S9 | Emissive meshes are not sources: no photons are emitted from them, and G3's existing exclusion of their caustic class is reported by the G4 product as `caustic-emitter-unavailable` | D1's "reported, never fabricated"; G3 already excludes on `causticPrefix` | Emitting from them would light the scene twice (proxy light plus panel) |
| S10 | Support area is the clipped *surface* area of the disk on the receiver chart | Specification; §5.2 | Full-disk normalisation at a chart edge over-estimates the edge |
| S11 | The full-flux sum pairing (a) of §5.3 is the implementation; the batch-mean pairing (b) is not mixed in | Measured: both converge, mixed forms do not | A drift that looks like a slow dimming bug |
| S12 | `R₀` is the smaller of the receiver footprint and the estimated caustic scale, with a floor | Measured: peak 0.50 at `R₀ = 0.1 m` vs 0.96 at `0.02 m` for a 4 cm spot | The drawn spot never sharpens, however many photons are added |
| S13 | The caustic enters D1's solve as `b_c` and is *checked out* of the closure as `H_c = E_c + F B_c` | §6.1–6.2; the closure already carries `B` | Adding it on top of `B` double counts at every G3 pixel that closes on D1 |
| S14 | The raster receives it through the direct-response bank, not the environment bank | `diffuse/direct.ts` bank contract | The spot is shaded as bounce and appears twice |
| S15 | No MIS between G3 and G4 | §6.3 | A heuristic weight over disjoint classes biases both |
| S16 | Deposits are view-independent and retained; the cell table is derived and rebinable | §5.8, §7.3 | A camera move throws away the only expensive part |
| S17 | Any geometry, IOR, absorption or spectrum change invalidates globally; a gain-only edit scales the channel | §7.3 | Stale focal energy, the worst failure the specification names |
| S18 | Emission, transport, estimator and rebin run in the existing optical worker as one new job kind | `optics/protocol.ts`, `transport/host.ts` | A second worker or epoch breaks one-install/one-epoch and Preview |

### 8.2 Open — advisor packets

| # | Question | Packet |
| --- | --- | --- |
| U1 | How to reconstruct RGB caustic irradiance from spectral photons so that a dispersive spot keeps its order, a white source stays neutral, and no cell feeds a negative channel into D1 | Packet 1 |
| U2 | How to deliver one product across concentrated caustics and broad rough-dielectric transmission with bounded variance at both ends, given one budget and two consumers of different bandwidth | Packet 2 |

Both are material: U1 decides whether a prism caustic is valid at all in a three-channel pipeline,
U2 decides whether a frosted pane can be lit at production quality by photons alone. Everything
else in this brief is settled by derivation, measurement or an existing contract.

### 8.3 Ordinary implementation discretion

| # | Choice | Freedoms |
| --- | --- | --- |
| D1 | Hash layout | Bucket size, CSR versus chained, cells per bucket. Constraints: O(1) average, no per-query allocation, bounded bytes |
| D2 | Batch size and pass schedule | Any size and any pass ladder that meets the latency evidence |
| D3 | Cell interpolation at query | Nearest cell, bilinear over the chart face, or a 4-tap; must not cross a chart or side |
| D4 | Which surfaces get cells | The existing chart/site set; a fallback lattice for uncharted imports is allowed but must be labelled |
| D5 | Deposit record packing | Any layout that meets the byte cap and the FP32 rule |
| D6 | Rebin cadence | On every batch, on a cell-lattice change, or on a dirty-box trigger |
| D7 | Diagnostics surface | Any existing stats/label channel; no new authoring UI |
| D8 | Per-source channel cap | Any bounded number, reported; exceeding it merges channels and labels the merge |

---

## 9. Implementation and qualification sequence

Each step has one observable result, one dependency boundary and its own evidence. A step may be
split into PRs, but the exit of a step is not a later step's evidence.

**Q0 · Contract fixtures (no production behaviour).**
Freeze the class table of §2.1 and the accounting identity of §6.4 as tests. Confirm on the merged
G3 head that the caustic class is excluded in each emitter family (rect, distant, sky, sheet
reflection, emissive mesh) and that `causticOmitted` counts it.
*Evidence:* node witnesses, deterministic, no browser. *Gate:* G3 merged (satisfied).

**Q1 · Emission sampler unit.**
Forward samplers for the five families plus the point/profile direction CDF. Test total power per
family against `Φ_i` (within MC), density normalisation by numerical integration, and the aperture
test of §3.2 (0.9999 / 0.566 / 0.142 as the discriminating cases).
*Evidence:* unit tests plus a Laboratory reading. *Depends on:* Q0, `emitters/sampling.ts`.

**Q2 · Photon transport over V1.**
Transport only: interfaces in importance mode, medium stack, Beer, sheets, coverage, fog. No
deposits. Exit: a lossless slab and a closed furnace conserve power in both directions; a
matched-index boundary transports; a coverage-counted alpha edge does not leak; an unclosed solid
refuses.
*Evidence:* node witnesses against analytic slab/prism oracles and an independent brute-force
tracer in double precision. *Depends on:* Q1, G3's `materials/dielectric.ts`, V1.

**Q3 · Receiver deposits and estimator.**
One cell lattice, kernel, clipping, radius schedule, per-source channels, rebin. Exit: the measured
convergence table of §5.4 reproduced on a synthetic caustic; integrated flux within 1 %; a chart-edge
case inside the analytic bound; a two-batch determinism check.
*Evidence:* node + Laboratory; the worker job and its ledger. *Depends on:* Q2, D1's chart set.

**Q4 · D1 integration (`b_c`, closure, display).**
Second solve, checked-out closure, direct-response bank. Exit: a caustic spot on the floor appears
in the raster World, appears in a mirror via a G3 tile, and lights a far wall through `B_c`; the
three readings agree within the MC interval; a deliberately duplicated term reads about 2×; `B₀` is
byte-identical to the pre-G4 solve for the same seeds.
*Evidence:* Laboratory scene + D1 qualification replay. *Depends on:* Q3, D1 (#570 product).

**Q5 · Stage, Live Preview, both backends.**
Publish through `CanvasHost` and `VisitorPreviewSurface`. Exit: the spot shows on WebGPU and on
forced WebGL2 with the same integrated flux; a camera orbit keeps the product; a pause and resume
reproduces the same photons; a Save/Undo replaces the product and never shows the old spot.
*Evidence:* browser probe in the style of `g3-optics/run.mjs` plus a Preview mount. *Depends on:* Q4.

**Q6 · Discriminating physical experiment.**
Curved glass under a finite source above two receivers; remove the lens; roughen it; change the
source size; change its spectrum; put a thin wall in the focus. Measure focal motion, broadening,
occlusion, total received flux over a fixed region, centroid and width, against (a) an analytic
refractive slab/prism, (b) an independent bidirectional reference (Mitsuba stays offline per L1),
(c) the same G3 tracer with the class *included* as a brute-force comparator at high sample counts.
*Evidence:* Laboratory scene, published readings, error versus photons and radius.
*Depends on:* Q5.

**Q7 · Robustness and residency closeout.**
Long settling with the memory cap, a mid-batch cancellation, an edit during a batch, a source gain
edit, a Sun-angle edit, an IOR edit, a fog edit, an alpha-tested receiver, an imported unclosed
solid, a refused product label. Charge every byte. Confirm `caustic-photon-cap` and the withheld
states are visible and never bright.
*Evidence:* the G4 qualification README with measured tables.

**Dependency boundaries that must not be crossed:**

- Q1 and Q2 do not depend on D1's solve; they use V1 and the materials only.
- Q3 depends on D1's *chart set*, not on its solve. A frozen fixture lattice is enough.
- Q4 is the first step that needs the live D1 product and its `closure`.
- Q5 is the first step that needs the Stage and the Preview.
- No step may weaken a G3 or D1 label to make its own result pass.

---

## 10. Risks, failure modes and remaining assumptions

| Risk | Failure mode | Mitigation / evidence |
| --- | --- | --- |
| Ownership gap between G3 and G4 | A spot that is neither drawn nor bounced; or a bright band where both producers meet | The class table (Q0) and the accounting identity (Q6). Both are cheap and decisive |
| Closure double count | The spot reads about twice too bright in every G3 tile pixel, while the raster is right | S13's check-out; the duplicated-term control in Q4 must fail loudly |
| Kernel bias read as a bug | "More photons do not sharpen the spot" | S12, the `R₀` rule, and the published error-versus-radius curve |
| Normalisation drift | A slow dimming or brightening with settling | Q3's two-pairing test; one pairing only |
| Spectral invalidity | A prism caustic with a negative channel, or a D1 solve refused | Packet 1 |
| Broad transmission too noisy | A frosted pane lights the room with speckle | Packet 2 |
| Stale focal energy | An old spot survives a lens move | S17's withhold-before-rebuild |
| Memory pressure | The optical worker is pushed past its budget during a rebuild | Deposit cap, rebin from raw, charge peak |
| Leak through partitions | Light appears on the wrong side of a wall | Surface ownership key plus the normal gate; the "thin wall in the focus" test |
| Emissive-mesh expectation | A user expects a Glow panel to make a caustic | S9's label; the proxy light is the admitted source |
| Regression in D1 or G3 | A G4 product changes an unrelated solve | `B₀` byte-identical check; G3's own witnesses re-run |

**Remaining assumptions.**

1. The G3 head stays as accepted. If G3's lobe mixture or sheet provenance changes, the class table
   must be re-derived before G4 continues.
2. D1's chart set covers the receivers the product must light. An uncharted import gets a fallback
   lattice or a labelled omission.
3. The declared emission budget is affordable on the supported laptop. The G3 tile settles in about
   4 s for a 192×128 tile at 64 spp; a photon batch of 20 k is a different shape of work and must be
   measured in Q1, not assumed.
4. The scene's bounding sphere is a serviceable aperture for a distant source. A very anisotropic
   world (a long corridor along the Sun direction) wastes photons but does not bias.
5. Fog in-scatter inside the caustic path is not modelled; only extinction is. E2 owns in-scatter.

---

## 11. Disposable experiments (measured, not retained)

Run outside the repository in `/tmp/g4-experiments` with plain Node. They test the mathematics, not
the integration; the integration acceptance lives in Q1–Q7.

1. **`ppm.mjs`** — one-dimensional progressive density estimation of a `σ = 4 cm` Gaussian caustic,
   six seeds. Produced the table in §5.4. This is the evidence for S11 and S12.
2. **`source.mjs`** — a 0.53° distant cone over a 30°-tilted 1 m receiver disk, with three aperture
   radii. Produced the 0.9999 / 0.566 / 0.142 ratios of §3.2 (S5), and the `1/η²` loss figure
   (S3).

Neither script is part of the change. They are recorded here so the numbers can be reproduced
without the repository; the qualification suite must reproduce them as witnesses rather than cite
them.

---

## 12. Proposed corrections to the approved G4 text

> **Superseded in part:** C1's `H_c = E_c + F B_c` checkout is replaced by D5's separate
> `H_ord`/`H_c` scoring (no `B₀` in `H_c`); C2's normalization pair is superseded by D6/D7 and
> adjudications §7, §10; C8's normaliser formula is superseded by source strata and unit-gain metadata.
> The table remains the brief's historical proposal record.

These are amendments for owner adjudication, not unilateral changes.

| # | Approved text | Problem | Amendment | § |
| --- | --- | --- | --- | --- |
| C1 | "at each diffuse-lobe gather add that caustic prefix" | `B` already contains the flux, which the same text puts into `H0`; adding again double counts at every G3 pixel that closes on D1 | add the *checked-out* channel `H_c = E_c + F B_c`, never the raw estimate on top of `B` | 6.2 |
| C2 | "divide by total photons emitted and support area" | pairs two normalisations that must not be mixed: a *full flux sum* with total-emitted power, or *batch power* with the α-weighted mean | state the pairing and forbid the mix | 5.3 |
| C3 | "radius tied to local footprint" | `R ∝ N^{-1/6}`, so an `R₀` larger than the feature never resolves it at any practical budget (measured: peak 0.50 at 0.1 m, 0.96 at 0.02 m) | use the smaller of the footprint and the estimated caustic scale, with a floor | 5.4 |
| C4 | "retain incident direction per deposit when the lobe requires it" | the first diffuse lobe is Lambertian, so direction is unused; it costs 12 B per photon | omit in v1; add only if a rough-dielectric receiver lobe is admitted | 5.8 |
| C5 | "may illuminate the first diffuse surface directly" | the bank is not named, and the two banks shade different responses | name the direct-response bank | 6.2 |
| C6 | emissive meshes | the boundary between "not admitted" and "dark caustic" is unstated | say they emit no photons, and report the excluded class as `caustic-emitter-unavailable` | S9 |
| C7 | "in importance mode" | the mode name does not say that the `η²` conversion must not apply to power | say "power transport: no `η²`"; G3's `etaScale` roulette adjustment does not apply | S3 |
| C8 | "Include selection probabilities in throughput" | true, but a gain edit also changes every channel's normaliser, which the text does not mention | store the gain-free weight `Φ_i/w_i`, apply `Σw/N` at query | 5.6 |
