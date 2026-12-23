# WS8 canonical spectral basis and response contract

**Status:** authoritative for the production G4 pipeline. Measurements are in
[the WS8 evidence record](../../qa/g4-stage-6b/ws8-evidence.md).
**Module:** `apps/editor/src/lib/render/g4/spectral-contract.ts`
**Tests:** `apps/editor/tests/lib/render/g4/spectral-contract.test.ts`
**Contract version:** `g4-spectral-contract/v1` (`SPECTRAL_CONTRACT_VERSION`)

One representation. Do not add a second spectral schema or convert through RGB for
physical transport. Import these types and validators directly. The module composes the
accepted Stage 4b/4c primitives (`basis-layout`, `units`, `spectral-sampling`,
`response-span`, `spectral-moments`, `spectral-projection`, `spectral-eye-suffix`).

## Interfaces WS6 consumes

- `createSpectralBasisContract()` / `DEFAULT_SPECTRAL_BASIS` → `SpectralBasisContract`
  - `SPECTRAL_BASIS_ID = 'g3-dual-rec709-v1'`, `SPECTRAL_MEASURE_TAG = 'radiometric-extensive'`.
  - `lanes`: exactly three ordered lanes `r, g, b` (`index 0,1,2`), each
    `{ kind: 'signed-dual', signed: true, unit: 'W', absoluteBound }`.
  - `layout` / `layoutKey`: the versioned `BasisLayout` with three `signed-dual`
    channels; `dimension: 3`; `units` (`radiometric`, `W`, `coupled-spectral`,
    observer `cie-1931-2deg`, basis version 1, 380–780 nm, quadrature `coupled-lanes`
    for full-domain wavelength sampling);
    `fieldUnits` (`incident-density`, `W/m2`).
  - `normalization.jointPdf = LAMBDA_PDF = 1/400`; extensive weight law is
    `conditionalIntegrand / pdf`; linear lanes are never clamped.
  - `bounds`: per-lane positive finite `absoluteBound` from
    `spectralLaneAbsoluteBounds({ sourcePowerW, receiverAreaM2 })` =
    `sourcePowerW * max|w_k(λ)| / receiverAreaM2`. Use these as WS6 absolute score
    bounds; `SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS` holds `max|w_k(λ)|` (with margin).
- `createSpectralSamplingContract({ proposal?, strata? })` / `DEFAULT_SPECTRAL_SAMPLING`
  → `SpectralSamplingContract`
  - Domain 380–780 nm; `proposal.jointPdfNormalization = 1`; uniform PDF
    `1/400` or a validated `uniform-floor-mixture` plan with strata summary.
  - Wavelength is conditional on the root; the same achromatic proposal is used on
    every wavelength; weights are homogeneous in source radiometry.
- `createSpectralResponseContract(descriptor)` → `SpectralResponseContract`
  - Validated `ResponseDescriptor` (`readResponseDescriptor`), `frameValid`,
    `responseValid`, `family`, `query`, frozen span row (required/alternative
    moments, reuse inputs, invalidations, approval) and canonical
    `descriptorKey` / `spanKey`. `basisCompatibility.ok` is true only for a
    coupled-spectral descriptor; an RGB descriptor is a labelled comparison
    control, not a spectral-first response.
  - `spectralResponseSpanKey(query, descriptor)` and
    `spectralResponseDescriptorKey(descriptor)` are available for standalone
    identity keys.
- Observer projection and source ranking:
  - `SPECTRAL_PROJECTION_POLICY`: linear composition, CIE 1931 2° observer
    ranking (`OBSERVER_Y_WEIGHTS`), one final Rec.709 E2 display projection, no
    linear clamping.
  - `spectralObserverLuminance(dual)` (linear Y, ranking row),
    `spectralDisplayLuminance(dual)` (Rec.709 Y),
    `projectSpectralDisplay(dual)` (delegates to `projectDisplayNonNegative`),
    `rankSpectralSources(entries)` (descending captured flux observer Y, tie by
    source ID).
- Gain proportionality and frozen-field reuse:
  - `checkSpectralGainProportionality({ base, scaled, factor })` checks
    `scaled = factor · base` on every signed lane; zero factor requires exact
    zero lanes.
  - `checkSpectralFrozenReuse({ previous, next })` requires identical
    `basisKey`, `responseSpanKey`, `replayKey`; a changed `storedGain` is a
    transport change (`stored-gain-changed`); returns the relative `factor`.
- Replay and suffix identity:
  - `createSpectralReplayIdentity({ basis, sampling, quadratureId,
    replayManifestKey, nodeCount?, responseSpanKey? })` →
    `{ basisKey, samplingKey, domain, conditionalLaw, quadrature:
    { quadratureId, replayManifestKey, suffixKey, nodeCount }, responseSpanKey, key }`.
  - `spectralSuffixKey({ quadratureId, replayManifestKey, nodeCount?,
    responseSpanKey? })`.
  - `spectralReplayMatches(previous, next)` returns `{ same, reasons }`;
    `SPECTRAL_REPLAY_INVALIDATION_CAUSES` lists the invalidation causes.
  - `validateSpectralSamplingContract(response, basis)` / the validators
    `validateSpectralBasisContract`, `validateSpectralSamplingContract`,
    `validateSpectralResponseContract` fail closed with explicit issue codes.
- Packed storage and covariance dimensionality:
  - `packedCovarianceLength(D) = D(D+1)/2`, `packCovarianceUpper(full)`,
    `unpackCovarianceUpper(upper, D)`.
  - `spectralStorageSizing({ dimension, leaves, domains, sources, replicates })`:
    per source and replicate raw FP64 bytes are
    `8 (L + domains)(D + D(D+1)/2)`; returns `rawBytesPerSourceReplicate` and
    `rawMomentBytes`.
- `createSpectralProductionContract({ basis?, sampling?, responseDescriptor?,
  replay? })` bundles the above with canonical `key` and `spectralContractKey`.
  Use this as the single policy/realization input for WS6's physical request,
  realization proof and retained reuse checks.

## Invariants WS6 must preserve

1. Lanes stay ordered `r, g, b` with `signed-dual`; negative lobes are never
   clamped or moved into nonnegative RGB before the single final display
   projection.
2. The wavelength PDF integrates to one over 380–780 nm and the joint
   normalization is one; stratified plans use per-stratum PDF and selection
   probabilities, never averaged widths.
3. A receiver response enters once at its evaluated destination; response frame
   and span identity are part of the physical key. Do not smooth across
   incompatible preweighted responses or multiply RGB-projected spectra.
4. Source ranking uses linear observer Y on the lanes; display uses Rec.709 E2
   projection only at output. No power is inferred from RGB.
5. Gains multiply linear lanes only. Frozen-field reuse is valid only when
   `checkSpectralFrozenReuse` returns `ok`; covariance scales as `g Σ gᵀ` and
   packed covariance dimensionality follows the active layout `D`.
6. Any change of basis, sampling law/strata, quadrature, suffix response,
   replay manifest, response span, material/frame or stored gain invalidates;
   use `spectralReplayMatches` / `checkSpectralFrozenReuse` reasons in reports.

## Production use (WS8)

The production producer uses `DEFAULT_SPECTRAL_BASIS` and
`createSpectralSamplingContract()` in spectral-first mode (default) and keeps
`rgb-control` as an explicitly labelled comparison control. RGB control uses the
legacy linear-RGB three-channel basis with `'rgb-control'` labels and is not a
fallback architecture.

- Production receiver families live in `receiver-families.ts`: `lambert-uncoupled` (Q),
  `coupled-dielectric-diffuse` and `charlie-sheen-layered` (U). The diffuse part of a partial metal
  is scaled by `(1 − metalness)` once; a pure metal receives nothing. Other shadings are reported as
  `receiver-family-withheld`.
- A spectral deposit carries eight coupled nodes. Coupled U receivers keep one signed moment, its
  power and its covariance per lit cell and source; cloth keeps its deposits
  (`production-u-store.ts`, `u-receiver-table.ts`). Rows are bids against the shared memory ledger.
  A refusal withholds all U light as `u-store-capacity` and leaves Q light as it was.
- With an admitted dispersive caster the table also keeps twelve wavelength bands, read by eye paths
  that carry one wavelength.
- An armed dispersive replay chooses the wavelength and its density. A receiver that kept its spectrum
  supplies the light at that wavelength, once per vertex; the payload's own field is used only where
  no spectrum was kept.
- A gain edit relights the retained table. A medium, caster, material or geometry change replays it.
- WS2 navigation consumes signed spectral-first field/readback values by projecting each
  triple once to nonnegative E2 display RGB with labels
  `linear-spectral-first` / `display-projection-e2`; RGB control keeps the existing
  nonnegative navigation validation path.
- WS6-measure's calibration harness pins `produceCaustic` to the labelled
  `rgb-control` path for its bit-identical RGB parity; production default remains
  spectral-first.
