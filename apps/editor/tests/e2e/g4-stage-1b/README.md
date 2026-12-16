# G4 Stage 1b · Independent Physical Qualification Suite

This directory implements the Stage 1b independent physical qualification harness specified in
[G4 programme](../../../../../docs/plans/t2-light-and-form/g4-programme.md) and
[G4 foundations](../../../../../docs/plans/t2-light-and-form/g4-foundations.md). Every file lives
outside the production import graph.

## Architecture and independence

1. **Reproducible L0 F2 manifests (`manifests.ts`)**: Evaluates four accepted F2 `ProjectEnvelope`
   scenes (`furnace-plane`, `sealed-room`, `partition-plane`, `lf1-study` with the real F4
   `study-l0` edit/Undo/Redo replay) through L0's production pipeline (`evaluateWorld`,
   `exportWorld`, `replay`). No second scene resolver exists.
2. **Candidate observation bridge (`candidate.ts`)**: Exercises the 32 retained Stage 1a modules
   under `apps/editor/src/lib/render/g4/` alongside accepted G1/G3/dielectric optics and exports
   raw numerical/structural observations (`candidate-observations.json`) across W1–W8.
3. **Independent Python 3 FP64 stdlib reference (`reference/g4_stage1b_reference.py`)**: Shares
   zero code with TypeScript, Three.js, BVH, or `render/g4/`. Uses Python 3 standard library only
   (`math`, `fractions`, `struct`, `hashlib`, `json`) to derive from first principles:
   - L0 world export audit (SHA-256 sidecar, metres, right-handed Y-up, 1 mm control-box bounds)
     and exhaustive FP64 Möller–Trumbore ray-triangle intersection (no BVH) plus enclosing-sphere
     projection across cardinal and diagonal directions;
   - Analytic emission integrals (16-point Gauss–Legendre & closed forms for rect, disc, isotropic
     point, small solar cone `4π sin²(α/2)`, axial irradiance), Fresnel/Snell/TIR/matched-index,
     Beer–Lambert, `radiance` vs `importance` `1/η²` ratio, and sensor (150 W) vs exclusive (100 W)
     energy ledgers;
   - Exhaustive 97,655-word `{S,Q,U,C,T}` forward maximal-run tagger (tagging full path before
     exclusion) and independent reverse eye-walk automaton, plus FP64 pivoted linear solve of
     `(I − K)x = b` cross-checked against 64-step Neumann series;
   - Direct XYZ spectral dual via FP64 pivoted elimination (without `XYZ_TO_LINEAR_709` cofactor
     inverse) at 0.5 nm midpoint, 0.0625 nm fine midpoint, and composite 16-point Gauss–Legendre
     aligned to the exact `C¹` smoothstep basis knots `[380, 480, 510, 570, 600, 780]` nm, plus
     Cauchy prism deviation angles, E13 5-line null-space metamer pair, 5× angular-spectral swap,
     and exact rational (`fractions.Fraction`) verification of all 4 spectral normalization laws;
   - Exact rational raw measure `q_i = F_i/(N_i A_c)`, gain recombination, extensive conservation,
     leave-one-out jackknife variance, area-weighted irregular-cell diffusion, and converged
     two-patch radiosity solve `(I − diag(ρ)F)B = ρH_0` cross-checked against 40-order Neumann;
   - Sampling plan dimension/prefix/epoch/replay verification and independent ABA/ownership
     state-machine verification over the live L0 `study-l0` replay trace.
4. **Discriminating mutation controls (`mutations.ts`)**: Runs 18 deliberate mathematical, physical,
   structural, lifecycle and L0 world-geometry faults (`W1-M01`..`W8-M16`, `L0-M17`, `L0-M18`)
   through the exact same Python 3 FP64 reference script and asserts 18/18 kills (0 survivors).

## Reproducible commands

Run from repository root:

```sh
# Full Stage 1b qualification (L0 manifests + candidate + Python FP64 reference + 18 mutants)
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-1b/run.ts

# Fast-lane Vitest parity and negative-control suite
npx vitest run --mode fast apps/editor/tests/e2e/g4-stage-1b/g4-stage-1b.test.ts
```

## Explicit Stage 1b scope and limitations

- Stage 1b establishes finite mathematical and physical reference qualification for the reconciled
  five-authority foundation and existing accepted optics. It does **not** certify Stage 2–6
  producers, reconstruction, fine D1 solver integration, explicit eye suffixes, Stage/Preview
  rendering, backend captures, or measured hardware residency.
- Pilot-only provisional publication remains explicitly deferred to Stage 2b alongside its actual
  consumer; pilot and training plans remain excluded from independent `RawMeasureStore` estimation.
- The separately held independent Stage 1a acceptance package remains under coordinator custody
  outside this branch.
