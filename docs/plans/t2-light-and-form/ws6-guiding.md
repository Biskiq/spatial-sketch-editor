# WS6-correct · launch proposals

This is the guiding slice of the [Stage 6b](./g4-stage-6b.md) implementation design.
Apply [A1, A7, B12](./g4-stage-6b-adjudication.md) and
[G4 §§1–2, 4, 6–7](./g4-architecture.md). Keep the per-source-complete IID estimator.
The proposal changes only *where* a root starts or *which way* it travels. Every sample
still traces the real scene from the physical launch, including occluders, media, remote
casters and nested occurrences. Never shoot directly from a target, condition on first
caster hit, filter by chosen caster, retry a miss or multiply the number of sources.

## Ownership and sequence

1. **WS1 owns eligibility.** Consume its admitted occurrence paths, world bounds,
   caster/revision identities, actual sheet disposition, dielectric exclusion for shadow-off
   sources, sky input and change classification. Keep WS1 responsible for physical source
   encoding, D1 partition, raster replacement and W1–W7. On the in-flight WS1 snapshot
   `03fb21623`, the seams are `scanCausticCasters`, `casterAdmission`,
   `forwardSkyFieldFromInput` and the occurrence-to-bounds loop in `caustic-producer.ts`,
   `createSkyCasterGuide` in `forward-aperture.ts` and projected faces in
   `forward-emission.ts`. Confirm names at merge. Generalize that one helper and its
   tests in place, behind the existing `sampleForwardEmission` call. Retain its unguided
   control. Never nest mixtures or introduce a parallel sky path. A refused caster is no
   proposal target and its physical disposition stays WS1's. Require one box per eligible
   occurrence path, deduplicating materials on that occurrence only. Sort by canonical
   occurrence identity in code-unit order. Repeated identical geometry still has distinct
   preimages. Extend WS1's solid-box helper to zero thickness with one positive-area face
   pair. Drop line/point boxes from the proposal with telemetry. Invalid bounds, unmatched
   revisions or an aperture missing a participating bound refuse the plan.
2. **WS6 owns proposal, never transport.** Add the following internal handles to
   `forward-surface-address.ts` context, binding and `deriveForwardProducerRecipe`.
   Make constructor and arrays private, with immutable generation ownership as for
   admitted forward sources. Revalidate the descriptor on import. Explain each changed
   draw by the bound sampling recipe and versioned PDF family.

   ```ts
   type LaunchGuide = {
     readonly key: string       // canonical tuple, includes support and CDF version
     readonly mode: 'geometry' | 'receiver'
     readonly targets: number
     readonly pilotKey?: string
   }
   type LaunchTrace = {
     target: number            // -1 for base, also on a degenerate target
     face: number
     bin: number
     basePdf: number           // conditional, same measure as mixturePdf
     mixturePdf: number
   }
   ```

   `planFor` binds `samplingLaw.kind='iid'` (independent draws from one fixed
   mixture), law key, proposal key and `proposalEpoch` to the descriptor. Extend both
   `validateForwardProducerBinding` and the verified-binding interval fast path in
   `forward-transport.ts` to require this exact law. Recover table bytes, ordered target
   identities, bounds, coordinate convention, all constants, admitted physical inputs
   and pilot provenance from the versioned recipe. For compact references use the
   owning plan's immutable descriptor table and validated indices. Include the table in
   canonical plan identity once, memoize the RNG prefix, and never accept an orphan
   index or hash-only match. Bind the descriptor to WS4a dependencies and WS4b replay.
   Use the original source basis and guide for deterministic replay. If a guide was
   released, reproduce its exact descriptor via deterministic pilot replay and verify
   against retained identity before using its ordinals. If identity or reconstruction
   inputs were lost, start fresh under a new measurement epoch. This does not invalidate
   recombination on already frozen fields.
3. **No other estimator changes.** WS8 owns wavelengths and their joint normalization,
   dispersive transport and spectral response. Use the same achromatic proposal on each
   root irrespective of wavelength, keeping WS8's conditional wavelength law intact.
   Carry the launch weight through the existing `ForwardEmissionSample` scores including
   any independent power channel, before the existing spectral factor. Ensure any
   nonlinear source upsampling acts on source radiometry before PDF scaling, or prove
   homogeneity. Keep unsplit scattering and current event PDFs. Learned rough-event
   guides and RQMC remain experimental. [Stage 5c](../../qa/g4-stage-5c/README.md)
   supports pilot guiding on a rough fixture but does not qualify those extensions.

## One evaluable mixture

Work in metres and FP64. Let `u` be the *unchanged* outer draw with density or mass
`p₀(u)`. Let `p(v|u)` be the original conditional PDF. For `C>0` eligible boxes use

```text
q(v|u) = p(v|u)/4 + (3/(4C)) Σ_b g_b(v|u)
score  = physical numerator / [p₀(u) q(v|u)]
```

With no box, `q=p`. A box without a valid front face for this outer draw contributes
`g_b=p` on **both** branches. Uniform box selection prevents a large facade starving a
small remote lens. For disjoint projected areas 1 and 100, uniform box selection
sends half of targeted launches to each. Global area weighting would give the smaller
one only 1/101. This is a deliberate discovery trade against uniform projected flux.
No visibility test enters the PDF. A component with zero physical emission gets zero
weight and a closed launch, including guided directions outside a spot or hemisphere.

**Distant and sky.** Draw the direction ω towards the source with the existing cone or
disc-free sky sampler, including its full-support floor. Travel along −ω. The base is
`1/(πR²)` on the perpendicular scene disc. For box face f with outward normal n, area A
and `c=n·ω>10⁻⁴`, choose with `P_f=A c/Σ A c`. Draw its face point y. Translate onto
the **same** plane as `sampleApertureLaunch`, with aperture centre O and launch distance D,
using `y + ω(D − (y−O)·ω)`. This preserves line and origin across components, including
for cloud/fog. A launch-distance-dependent visibility or extinction difference blocks
qualification. All face projections lie inside the certified disc. For each crossed front
face add `P_f m_f/(A c)` to that box's `g_b` in m⁻². Here `m_f` is the dimensionless
within-face multiplier below. Set `pdfPosition=q`, `pdfDirection=p₀` and numerator
`L(ω)`, using the G1 cone calibration as admitted. A delta sun has separate direction
mass one and numerator normal irradiance. Preserve its delta flag. Never divide by a
zero solid angle. The uniform sky control and finite-sun calibration are distinct.

**Local sources.** Keep the point's position mass or the existing area sample,
offset and normal (`pdfPosition=p₀`). Let x be the ray origin. Base `p` is the point's
evaluable profile/cone/sphere PDF or the emitter's cosine PDF. For each face centred
at y₀ with `h=n·(x−y₀)>10⁻⁹ m` and `h>10⁻⁴(|x−y₀|+e)`, e half the sum of the face's
edges, weight by `A h / |x−y₀|³` and normalize within the
box. This centre approximation controls only *face selection*. Draw y, travel along
`d=(y−x)/|y−x|`. At each positive-distance intersection add
`P_f m_f |y−x|² / (A |n·d|)` to `g_b` in sr⁻¹, as in `sampling-proposal.ts`.
Set `pdfDirection=q`. Numerators are intensity × `pointDirectionalFactor` or radiance
× positive emitter cosine. Apply the existing point distance residual exactly once at
first interaction. Leave compare-only emissive mesh admission unchanged.

```text
draw u as usual
w = rng.launch('launch-fallback')       # independent of proposal-choice (sky/Type C)
if C == 0 or w < .25: v = base pair()
else:
    b, r = integer and fractional parts of C*(w-.25)/.75
    if no eligible face in b: v = base pair()
    else:
        f = inverse discrete face CDF at r
        y = face sample from the original conditional pair
        v = aperture projection or local direction
for every b, including boxes behind the first occluder:
    evaluate g_b at this v from its eligible intersections, else 0
    substitute p only if the eligible set was empty
evaluate q and store the two conditional PDFs in LaunchTrace for pilots/audits
```

Use the existing position pair for the aperture or direction pair locally. Keep
`proposal-choice` for its incumbent semantic role. No shift of bounce or wavelength
slots. Use normalized face coordinates along the next two cyclic world axes after the
normal axis, increasing from min to max. Half-open bins, terminal endpoint in last bin,
face ties by axis then sign at shared box edges. Use identical face validity in sampling
and evaluation, no singular-density clamp. The `10⁻⁴` grazing limit is a precision bound:
the projection round trip loses `1/c`, and a flat target edge-on to a finite sun has no
other face to select, so a smaller limit refuses whole jobs. Interiorize exact zero jitter coordinates at
half a PRNG step, test endpoint rounding and reject a numerically inconsistent target
round trip. Refuse nonfinite or nonpositive sampled q and unsupported delta measures.
Never drop and retry a numerically bad root.

Conditional on the independent pilot, integrating each component's score weighted by
its selection probability produces `∫p₀ q F/(p₀ q) = ∫F`, where F includes expected
downstream transport. The area Jacobians above integrate each face to `P_f`. Overlap
adds preimages in q, never physical paths. Thus `p/q ≤ 4` bounds **only** the conditional
proposal ratio. It gives no upper bound on full path variance, and no unbiasedness
claim for nonlinear later selection, discretization or bounded truncation. For a
previously unseen set of complete histories of base probability p*, the conditional
miss probability at N independent launches is at most `exp(−N p*/4)` with unchanged
continuation. No finite miss count establishes p*=0.

## Receiver feedback without path replay

Use geometry only (`m=1`) for first valid light and all discovery waves. For each source,
use the first half by planned ordinal order of each discovery wave to flag covered base tile quadrants taking ≥1/64
of its positive extensive score total (use the ranking scalar below). An empty total flags none. Use the same stable
chart quadrant IDs and covered pilot sums as the spatial planner. In the second half,
for each complete **target-branch** root accumulate a single weight into the selected
box/face/bin, whether or not that box was the actual caster. Use a nonnegative scalar
per eligible receiver observation (sum of absolute linear RGB channel scores, or sum
of absolute WS8 linear observer contributions across normalized lanes, used only for
ranking). Multiply by four in flagged quadrants and one elsewhere, then sum within root.
Include the actual mixture weight once. Do not estimate power from RGB. Retain bin sums
and one sum of squared root weights per face across waves. These are proposal heuristics,
including the deliberately conditional branch selection. They never enter measurements.

Partition each face into 8×8 equal-area bins. With masses W_j, total S and sum of root
squares H, use uniform if S or H is zero, `e=S²/H < 32` or
`e(64 Σ(W_j/S)² − 1) ≤ 126`. The last criterion is twice the 63-degree uniform
multinomial noise scale, a regularizer with no significance claim under uneven weights.
Otherwise use `p_j = 1/128 + W_j/(2S)`. Freeze the 65-entry prefix CDF starting at zero
and ending at one. Use its actual differences for sampling and `m=64 ΔCDF_j`.
With the first uniform coordinate select the bin by upper bound and use the conditional
residual for its first within-bin coordinate, the second for the other. Uniform fallback
uses the pair directly. The floor keeps at least half of geometry exploration inside
every face. No application-level learning or dependence on prior illumination is needed.

Freeze before independent A/B and production. Record `proposalOrigin='frozen-pilot'`
(kind, discovery purpose, common discovery measurement/design epochs and all discovery
randomization IDs), disjoint from every estimation identity. Bind wave intervals and
the exact fitted CDFs too. Analytic-only plans use `analytic-fixed`. For a new adaptive
decision run fresh discovery. Never adapt a table on its own reported estimates.
Keep frozen tables through pure gain recombination, camera and display changes. On
caster, shape, profile, spectrum, receiver support, material, sky shape, weather, fog or
time edits invalidate affected proposals per WS4a, broadly absent proof. Topology-only
rebin may replay original PDFs on unchanged support. A new proposal cannot reinterpret
old draws. Do not reuse a stale table even though the defensive floor preserves support.

## Bounded work and acceptance

Use WS5 timeline reservations before constructing arrays. Shared bounds require
`52C` bytes (six doubles plus occurrence index per box). Per fitted source reserve
`6C × 65 × 8 = 3120C` bytes for CDFs, plus the same transient for sums and H, plus
8 bytes per base quadrant per active training source unless already counted. Use
uniform CDFs for skipped faces. Charge descriptors, keys, containers, source samplers,
pilot state, scratch and any old/new overlap separately under WS5. Do not hide a
WeakMap cache. On refusal drop fitting for the whole new plan, then base-only if
necessary with an explicit degraded label and renewed admission. Preserve WS1's
mandatory sky geometry guidance or withhold that result. No numerical waiver.
Serialize fitting across sources so transient table storage is charged once.
Use an O(C) stable scan per root with O(1) face scratch. Pause at least every 32 boxes
and between 64-bin rows under the WS5 deadline, carrying the selected component,
RNG identity and partial PDF sum. Do not commit a partial root. Rerun permutation,
chunk and resume replay parity. Consider indexing only if measured cost warrants it,
with full-precision differential parity for overlaps and half-open seams.

Require density round-trip and integral tests (analytic simple faces, probability
sums within 10⁻¹², relative sampled/evaluated PDF within 10⁻¹⁰ away from edges),
identical and partially overlapping boxes, degenerate planes, inside-box fallback,
obscured and remote casters, cone/Type C, area offsets, sky grids, delta and finite
sun, visible and newly opened bins, zero-hit roots and wrong-epoch rejection. Mutate
one denominator term and require failure. Require the full Stage 6b transport gates
and WS1 witnesses on the merged path. Compare base, geometry and fitted arms at matched
reported roots and total cost including discovery. Record useful hit counts, weighted
root second moments, largest weight, per-target SE, peak and L1, memory and time.
Reject a speedup bought by changing support or tolerances. If fitting costs more
variance × time than geometry on both obstructed and lens controls, retain geometry
and block promotion of fitting pending diagnosis.

## Isolated evidence

[Source](../../qa/g4-stage-6b/ws6-correct/guiding.mjs) and
[output](../../qa/g4-stage-6b/ws6-correct/guiding.json) use Node 26,
`node guiding.mjs > guiding.json` in that directory. Each arm has 64 independent
32,768-root estimates, with another 8,192 discovery roots per fitted estimate.
Seeds are `0x6012cafe + 4096 fixture + 512 arm + 2 run + phase` in file order,
zero-based, phase 0 discovery and 1 production. The bounds are
`(|mean−truth| + t₉₇.₅% Welch × combined SE)/truth` at one fixed look, per fixture.
Use them as sampler diagnostics. They do not certify production coverage.

| Target | Useful roots, base / geometry / fitted | Relative bound, same order |
| --- | ---: | ---: |
| Ball lens floor ROI | 32.9 / 16,979 / 19,597 | 5.31% / 0.143% / 0.202% |
| 1/16 exposed mask | 2.94 / 1,539 / 13,062 | 17.19% / 0.676% / 0.180% |
| Mask moved after training | 3.19 / 1,539 / 773 | 25.52% / 0.711% / 1.517% |
| Uniform sky → sphere | 36.4 / 13,020 / 13,008 | 4.75% / 0.177% / 0.305% |
| Point → square | 106 / 24,600 / 24,623 | 5.12% / 0.091% / 0.165% |

The 3 m aperture and 0.1 m sphere use the independent WS6-measure Snell/Fresnel routine
and exact-normal cone, compared with the archived 12×250k Tier 2 flux
0.25077544 W (95% half-width 0.00010104 W). This isolates launch integration with
shared lens physics. Analytic controls use unit irradiance × exposed area, unit
radiance × 4π × sphere cross section, and unit point intensity × exact square solid
angle. Two coincident proposal boxes in the controls represent one physical target.
Omitting half the target density shifts mask flux from 0.0025 to about 0.005.
Lens flux SD falls from 0.04699 to 0.001299 and 0.001189 W. Charging discovery to
fitting alone erases its small variance advantage over geometry on the lens, while
the exposed-mask SD ratio of 0.295 still warrants the table where discovery already
runs. Deliberately opening a disjoint region after training gives **inconclusive**
fitted accuracy at 1%. Geometry remains essential. These experiments exclude V1,
real latency, adaptive reconstruction, broad scattering and final spectral transport.
