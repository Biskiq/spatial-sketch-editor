# P4 · Align chart correspondence and phase transport — advisor question

**Status:** prepared for independent review of T2 P4. This note is self-contained;
it does not require the codebase.

## The object

A Finish's sampling is an affine map from canonical unwrapped metre chart
coordinates `p = (u, v)` to tile coordinates `t = (tx, ty)`:

```
t(p) = S · R(−θ) · (p − ½) + ½ + o,        S = diag(rx, ry),  R(α) = [[cos α, −sin α], [sin α, cos α]]
```

where `rx, ry > 0` are repeats (metres⁻¹), `θ` is the authored pattern rotation,
and `o` is the authored tile-fraction offset. The renderer floors/wraps `t` per
tile, so sampling values that differ by an integer vector are the same pattern:
the phase is `t mod 1`.

A P4 *assignment-local alignment* is an authored triple
`a = (s, φ, m)` with `s ∈ [0.1, 10]`, `φ ∈ [0, 2π)`, `m = (mu, mv)` in metres.
The contract says: sample the existing map at `A p + m`, where `A = s·R(−φ)`,
*before* the map's own repeat, pivot, rotation, offset and wrapping:

```
t_a(p) = S · R(−θ) · (A p + m − ½) + ½ + o.        (1)
```

`scale` is the inverse displayed tile size: `s = 2` draws every tile at half its
authored size.

## Claim 1 — the effective sampling is again of the same form

Because `S` is diagonal and multiplies before `R`, the linear part is

```
S · R(−θ) · s · R(−φ) = s·S · R(−(θ+φ)) = S' · R(−θ')
```

with `S' = diag(s·rx, s·ry)` and `θ' = θ + φ` (mod 2π). For the offset,

```
c = S · R(−θ) · (m − ½) + ½ + o            (= t(m), the base map at the metre anchor)
t_a(p) = S' · R(−θ') · (p − ½) + ½ + o'
o' = c + S' · R(−θ') · ½ − ½                (mod 1)             (2)
```

So one alignment is exactly another `(S', θ', o')`, with no approximation for
non-uniform `rx ≠ ry`. **Question 1.** Is (2) right, including the `½`? Our own
implementation initially dropped it and two compositions differed by a constant
`½` tile. Are there definitions of `m` under which the identity alignment is
`m = ½` rather than `m = 0`, and does the answer change the lineage shift below?

## Claim 2 — the overlay cannot reconstruct `t_a` independently

To drag a tile corner `k ∈ ℤ²` onto a chart point `q`, solve (1) for `m` with
`s` and `φ` fixed:

```
m = ½ + R(θ)·S⁻¹·(k − ½ − o) − s·R(−φ)·q.                       (3)
```

The first term is geometry-independent; the last is the only place the chart
enters. **Question 2.** Is (3) the unique solution, and does snapping `m` to
1 cm (1 mm with Shift) in *metres* preserve the intended handle semantics when
the two pattern axes have different tile lengths? We snap each component of `m`
independently, which can move the held corner by more than the snap on the other
axis when the pattern is rotated.

## Claim 3 — a Wall chart and its split witness

For an admitted planar run of a Wall side with exposed endpoints `P0, P1` at
compiled chainages `u0, u1`, the chart point at chainage `u` is

```
P(u) = P0 + (P1 − P0)·(u − u0)/(u1 − u0),   V = worldY − baseY(wall)
```

with `baseY` the Wall's Level datum (`subjectBaseY`), not world zero. U increases
from the authored start on both sides.

A forward split at arc distance `d` creates a downstream Wall whose new chainage
`u_new` corresponds to old chainage `u_old = u_new + d`. Layout attaches the
witness `p_old = p_new + d` (chart shift `(d, 0)`) to its existing surface
lineage. We transport the authored alignment by keeping `s, φ` and shifting

```
m_new = m_old + A·d = m_old + s·R(−φ)·(d, 0).                    (4)
```

**Question 3.** Is (4) the correct pullback of (1) under `p_old = p_new + d`?
Substituting shows `t_new(p_new) = t_old(p_new + d)`, i.e. the phase is preserved
at every point, not only at the split. For a 2.75 m split at `s = 2`, `φ = 0`,
this adds 5.5 m of U phase. Does anything change if the survivor's own origin
moves (`trim` at its start) rather than the created piece?

## Assumptions we want challenged

1. **Uniform scale only.** A non-uniform scale would not factor as
   `S'·R(−θ')`; the contract admits one uniform `s`. Is that restriction
   necessary and sufficient for exact composition?
2. **The anchor is a translation in map-input space.** `m` is not a uv pivot:
   `m = 0` is identity even though the map pivots at `½`. This choice makes (4)
   a simple additive shift. Is a pivot-based anchor more natural for creators,
   and would it break phase transport across different role tile lengths?
3. **Phase is tile-modular.** All equalities are modulo `ℤ²` per axis. The
   transported `m` is not wrapped (it is in metres, bounded by ±10 000 m), while
   the renderer's offset `o'` is wrapped into `[0, 1)`. Can the unwrapped metre
   value and the wrapped tile offset ever disagree about phase after a sequence
   of splits, joins and undos?
4. **Raised datums.** V is measured from the Wall's own base. Does the affine
   commute with a datum change, and is a Level elevation edit correctly a
   no-witness event (retain fields) rather than a chart shift?
5. **Horizontal faces.** Room floors and Region tops keep world X/−Z phase, so
   a split/claim that preserves the ref needs no witness (`d = 0`). At a seam
   between two carrier pieces claiming one Room floor, is "no witness" the same
   as `d = 0`, and does a translated floor duplicate need
   `d = old world anchor − new world anchor`?
6. **Failure cases we currently clear rather than guess:** reversed axis,
   unproved curvature/mitered/closed-seam domains, joins with conflicting
   predecessors, missing compiled stations, and any transported offset outside
   ±10 000 m. Is clearing the adjustment (retaining the Finish, with a visible
   consequence) the right failure mode, or is there a well-defined correspondence
   we are missing for reversed orientation?

## What would falsify the implementation

- A composition test at ≥ 3 non-collinear points where (1) and (2) disagree by a
  non-integer tile vector.
- An overlay placement where (3) fails to put `k` on `q` beyond the snap.
- A split where (4) changes the sampled phase at a point away from the split.
- A raised Wall whose V origin differs from `subjectBaseY`.
- A floor seam where two pieces of one ref disagree in phase.

Please state which of these are theorems, which are conventions we may choose,
and which are bugs.

## Advisor answer

**Proceed with the per-patch similarity in chart metres.** The sampler, lattice
inverse and translation transport are correct for a fixed base `B`. Two changes
are required before the remaining cases:

1. Make the equivalence between authored metres and rendered phase explicit.
2. Let a topology edit distinguish **incompatible predecessors** from **a
   correspondence that cannot yet be evaluated**. Clearing is a reasonable
   *reported* fallback for the first. For the second it can permanently discard a
   valid edit because geometry was temporarily unavailable.

### Equivalence, period and composition

For `L = S R(−θ)` and base constant `b`, the phase period is
`Λ = L⁻¹ℤ²`. The exact sampling equivalence is
`m' ~ m ⇔ m' − m ∈ Λ`. Wrapped translations generally **cannot** be operands
for arbitrary similarity composition (translations by `0` and `(1, 0)` render
identically, but composing both with scale `½` makes them differ). Keep one
authoritative unwrapped `m`; wrap only the display phase. Ordinary composition
on lifts stays associative.

### Trims, chainage and reversals

With `T(p) = Qp + d` taking new coordinates to old,
`A_new = A_old Q` and `m_new = m_old + A_old d`. A survivor trim is a **plus**
`A d` correction; apply a second correction only for a second actual coordinate
change. A nonzero emitted chainage `u0` at exposed start means the zero
reference is `X_start − u0·e_u`, or emit `uMeters = [0, span]`. A regression test
must compare the overlay and emitted coordinates at the **same exposed vertex**.
A reversal needs a reflection bit, equivalently `A = sO` with `O ∈ O(2)`, and is
determinant-impossible in the current `S R(−θ)` family. If chart generation
guarantees stable handedness, enforce and test that invariant; otherwise report
the reset explicitly.

### Datums, joins, snapping and displayed length

For a raised base by `Δ`, a fixed-world-height survivor needs
`m_new = m_old + A(0, Δ)`, while a material point carried upward keeps `m`
unchanged. Moving a level and trimming a stationary wall can therefore differ
even for the same base-height change. Choose the point correspondence per
operation. For a horizontal chart `p = (X, −Z)`, vertical displacement keeps
both chart coordinates; a translated floor copy needs transport if its pattern
should travel with it.

A join is compatible exactly when two transported lifted samplers satisfy
`M1 = M2` and `c1 − c2 ∈ ℤ²`; seam-tangent agreement alone is insufficient.
Treat `deferred` separately from conflict. Snap the **target chart coordinate**
for a promised 1 cm chart grid; snap `m` only when editing the offset itself.
Keep `s` internal and expose displayed tile length `ℓ` as
`s = ℓ_base / ℓ`, naming the reference axis for non-square repeats.

## Decisions implemented in this branch

1. **Explicit equivalence.** `alignmentPeriod(base)` returns `Λ`'s basis and
   `sameAlignmentSampling(a, b, base)` compares lifts modulo `Λ`. Composition
   stays on lifts; the wrapped offset is documented as display-only.
2. **Deferred topology.** `transportSurfaceAlignment` returns
   `{ kind: 'deferred' }` when Layout has no chart witness; only an explicit
   incompatibility clears. `applySurfaceLineage` reports `deferredAlignments` and
   `deferredComparisons` separately from `clearedAlignments` and `replaced`.
   The target keeps its shared Finish and no local Align until a later
   correspondence can be evaluated.
   **Open limitation:** the source assignment is still subject to Layout
   retirement and acceptance's newly-retired-reference rule, so the current
   fallback is a **visible, undoable deferral**, not persistent retention. A
   pending-assignment field would be needed to retain it across retirement.
3. **Survivor trim sign.** The isolated-circle release path now passes the
   survivor's own start shift (`split2.distance`) into the lineage witness, so its
   authored Align receives the required `+A·d` correction. The created fragment
   continues to start at `split1.distance`.
4. **Nonzero start chainage.** A Wall basis with emitted `u0 ≠ 0` now reports
   chart `(0, 0)` at `X_start − u0·e_u`; a clipped-wall regression covers the
   same exposed vertex.
5. **Chart snapping.** Offset drags snap the target chart coordinate to a 1 cm
   grid (1 mm with Shift), then solve for `m`; snapping `m` remains available
   only for controls that promise the offset itself.
6. **Handedness, datum and parameterization.** Handedness is treated as stable:
   no reflection bit is accepted in this family, and a reversal is reported
   rather than silently approximated. Vertical datum and copy transport are
   per-operation choices. `s` stays internal; displaying a tile length is a
   presentation choice, not a second authored field.

### Remaining falsifiers

- Composition outside the `S R(−θ)` family (non-uniform scale, shear or a
  reflection) must be refused, not approximated.
- A deferred source that remains retired across a reload needs the pending-state
  design above before it can be called retained.
- A translated Room/Room-top duplicate must state whether its pattern travels
  with the copy or stays world-anchored.
