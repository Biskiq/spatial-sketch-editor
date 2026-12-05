# Broad research

Research input for future design work. **Not** a product contract or routed authority —
`docs/README.md` and the `docs/reference/` contracts govern product truth. The whole
root is quarantined in `.ignore`, so routine `rg` searches return only live code and
contracts.

## Harvested records

Unique measurements, falsified hypotheses, spikes and strategic records kept verbatim
from earlier trees. Recover anything else by its pre-refactor path with
`git show 2ca766335:<path>`.

| Record | Path |
| --- | --- |
| North Star (November 2026) | [`north-star-2026-11.md`](./north-star-2026-11.md) |
| Repository audit (October 2026) | [`repo-audit-2026-10.md`](./repo-audit-2026-10.md) |
| Spatial computation architecture | [`spatial-computation-architecture.md`](./spatial-computation-architecture.md) |
| T1 S1 connected curves | [`t1-s1-connected-curves.md`](./t1-s1-connected-curves.md) |
| T1 S2 space conversion | [`t1-s2-space-conversion.md`](./t1-s2-space-conversion.md) |
| T1/T2 consolidation measurements | [`t1-t2-consolidation-measurements.md`](./t1-t2-consolidation-measurements.md) |
| T2 S0 rendering gate | [`t2-s0-rendering-gate/`](./t2-s0-rendering-gate/report.md) |
| T2 S8 E7 material inspection | [`t2-s8-e7-material-inspection.md`](./t2-s8-e7-material-inspection.md) |
| Archive harvest: performance | [`archive-harvest/performance/`](./archive-harvest/performance/performance-method.md) |
| Archive harvest: P23 foundation | [`archive-harvest/p23-foundation/`](./archive-harvest/p23-foundation/P23-H3-robust-geometry.md) |
| Archive harvest: technical | [`archive-harvest/technical/`](./archive-harvest/technical/composition/Pascal-editor-harvest.md) |

`repository-context-evidence.md` records why this refactor happened.

Each of the five domain studies is a pair of files:

| Topic | Interactive synthesis | Verbatim report |
| --- | --- | --- |
| Multi-level spatial representation and authoring UX | [`multi-level-spatial-authoring-ux.html`](./multi-level-spatial-authoring-ux.html) | [`multi-level-spatial-authoring-ux.md`](./multi-level-spatial-authoring-ux.md) |
| Creative scene composition, surface authoring and look development | [`creative-scene-composition-ux.html`](./creative-scene-composition-ux.html) | [`creative-scene-composition-ux.md`](./creative-scene-composition-ux.md) |
| Interactive experience authoring and spatial storytelling | [`spatial-storytelling-ux.html`](./spatial-storytelling-ux.html) | [`spatial-storytelling-ux.md`](./spatial-storytelling-ux.md) |
| Expressive roofs, ceilings and volumetric spatial authoring | [`expressive-roof-volume-authoring-ux.html`](./expressive-roof-volume-authoring-ux.html) | [`expressive-roof-volume-authoring-ux.md`](./expressive-roof-volume-authoring-ux.md) |
| Visitor interfaces, interactive content and spatial web authoring | [`spatial-interface-authoring-ux.html`](./spatial-interface-authoring-ux.html) | [`spatial-interface-authoring-ux.md`](./spatial-interface-authoring-ux.md) |

- **Verbatim report (`.md`)** — the research chapters exactly as the original export has them,
  with all tables and works cited. It is self-contained, and this text is canonical. Every
  heading, paragraph (`…-pN`) and table (`…-tN`) has a stable `<a id>` anchor. Citations link
  to `#ref-N`. Inline equation images are transcribed as text. Figure positions are marked
  with a link to the HTML page that shows them. The front matter names the source export.
- **Interactive synthesis (`.html`)** — a single self-contained file: open it directly in a
  browser, with no network needed. The theme can be Auto, Light or Dark. It has two views:
  - **Interactive** (`#/interactive`) — explorable panels, charts and simulators rebuilt from
    the report and from widget snapshots the export flattened to images.
  - **Source notes** (`#/notes`) — provenance, the reconstruction log, the embedded
    widget/figure snapshots with their transcriptions, flagged in-source variances, and the
    equation transcriptions.

  Panels quote report paragraphs and tables from a hidden excerpt store. That store is
  generated in the same pass as the Markdown, with the same anchor ids, so quoted text matches
  the report exactly. "Read in verbatim report ↗" links and the header's **Verbatim report ↗**
  open the `.md` at the matching anchor.

Panels marked *reconstruction* are rebuilt from flattened widget snapshots. Panels marked
*illustrative* act out a mechanism the report describes, using sample content that is not in
the source. Each page's Source notes say which is which.

## Constructive optics

- [Specialist entry point](./constructive-optics/README.md) connects the selected creative direction,
  cross-domain synthesis, technical transport corrections, experiments and existing T2 Visual Depth
  companions. It separates research from the proposed LF engineering programme and product contracts.
- [Creative direction](./constructive-optics/creative-direction.md) records the selected capability
  destinations separately from unverified mechanisms and technical sequencing.
- [Reproducible experiments](./constructive-optics-experiments/README.md) retain the four original
  scripts and recorded outputs, the reproduction environment and supplementary checks.
- The two new original research reports and the creative-director roadmap are retained losslessly
  under [`constructive-optics-sources/`](./constructive-optics/README.md#source-preservation-and-reproducibility),
  with exact decompressed hashes and recovery commands. They are historical evidence, not contracts.

## T2 Visual Depth source reports

The owner-supplied originals below are retained verbatim as provenance for the consolidated
[T2 Visual Depth research](../docs/plans/t2-visual-depth/README.md), not product contracts or
approved architecture. Their full SHA-256 hashes and the inspected revision are recorded there;
the consolidation carries the actionable mechanisms and corrections for ordinary planning.
This quarantined directory is excluded from routine search.

- [`ARCH-GI.md`](./t2-visual-depth-sources/ARCH-GI.md)
- [`ARCH-GI-Review.md`](./t2-visual-depth-sources/ARCH-GI-Review.md)
- [`Natural-clestial-light.md`](./t2-visual-depth-sources/Natural-clestial-light.md)
- [`Strategic-exploration.md.gz`](./t2-visual-depth-sources/Strategic-exploration.md.gz) — lossless gzip to retain the original Markdown hard breaks while satisfying the repository's whitespace gate. Recover the exact source with `gzip -dc broad-research/t2-visual-depth-sources/Strategic-exploration.md.gz`; the recorded SHA-256 is of the decompressed original.

## Focused technical study

The same pair format, for a narrower engineering question:

| Topic | Interactive synthesis | Verbatim report |
| --- | --- | --- |
| Intuitive procedural architectural authoring: interaction grammars, geometric representations and reactive dependencies (the Tiny Glade lineage) | [`procedural-architectural-authoring-ux.html`](./procedural-architectural-authoring-ux.html) | [`procedural-architectural-authoring-ux.md`](./procedural-architectural-authoring-ux.md) |

Its source is a shared Gemini Deep Research page rather than a `.docx` export, so two things
differ. Equations stay as the page's LaTeX. Citations are the source cards Gemini shows for each
passage (`[Sn]`), because the page's citation numbers cannot be resolved to URLs. The front
matter and the page's Source notes record both. The Source notes also carry dated
verification notes: country-slice checked against its source, the roof formulas rechecked and
the performance figures classed. They correct the page's explanatory material and leave the
verbatim report untouched.

- **Architecture assessment:** [`procedural-architectural-authoring-assessment.md`](./procedural-architectural-authoring-assessment.md)
  weighs the study against Biskiq's wall-first Layout. It keeps the Wall as the authored
  primitive, recommends gestures that compile into canonical Walls and a Layout family for
  slabs, ceilings and roofs, lists the owner decisions this would need, and gives
  falsification experiments for P3. Review input for the owner, not a contract, roadmap change
  or ratification.
- **Geometry library harvest:** [`geometry-library-harvest.md`](./geometry-library-harvest.md)
  compares P3 Vellum's roof/footprint algorithms with polygon-clipping, Clipper2, straight-skeleton
  solvers (CGAL and ports) and Manifold, with measured probes on the P3 fixtures, for T1 / RR-2
  library choices. Evidence, not a dependency decision.
- **Cinematic-scale computational strategy:** [`cinematic-scale-computational-strategy.md`](./cinematic-scale-computational-strategy.md)
  works backward from a richly detailed museum on an 8 GB laptop. It treats the problem as work
  elimination: a necessary-work ratio per stage, credit only for eliminated or reused work, and
  a fixed-view, fixed-edit sweep that adds irrelevant complexity. It separates semantic influence
  from visual influence, and ranks five moves, each removing a category of work: maintained
  derivations, architecture-driven visibility, bounded GPU-native residency, describe-once
  sharing and screen-error detail. Each has its limit and falsifier. Measurements, arithmetic
  and hypotheses are labelled. Research input for T1.P02.S06 and owner review, not a contract,
  plan or decision.
- **Rendering and compute architecture (2026-11-12):** [`rendering-compute-architecture-assessment.md`](./rendering-compute-architecture-assessment.md)
  separates the WebGPU and Rust/WASM questions. Rust/WASM stays closed under the P23B.8 reopen
  conditions; WebGPU's open question is per-backend cost and T2 shader portability, not browser
  support. Inventories the current renderer lock-in surface, proposes a T2 portability rule and
  three minutes-scale probes (count census, unit-cost calibration, prediction check). §7 records
  the owner's decisions and the P1/P2 outcome (stay on `WebGLRenderer`; WebGPU reopen conditions;
  `DynamicLighting` as WebGPU's measured many-light advantage). Research input, not a contract or plan.

## Cross-domain synthesis

- **Research 6:** [`biskiq-integrated-product-synthesis.md`](./biskiq-integrated-product-synthesis.md) — integrated product direction, reviewed creator journeys, cross-domain revision principles, capability seams, and UX/architecture handoffs. This **Markdown-only editorially reconciled synthesis** is research input, not a ratified product contract. No interactive companion is added by this PR; the five domain-study HTML companions remain available above.
- **Research 6 unified reconciliation:** [`research-6-unified-reconciliation.md`](./research-6-unified-reconciliation.md) — one reconciled judgment on Research 6 across three independent reviews (PRs #151, #152 and #153): verified implementation gaps, creator priorities, rejected mechanisms, experiments and owner decisions. Research input for owner review, not a contract, roadmap change or authorization.

- **Spatial Modeling Depth (2026-10-25):** [`spatial-modeling-depth-research-2026-10-25.md`](./spatial-modeling-depth-research-2026-10-25.md) — comprehensive research on spatial Ink, editable forms, reusable patterns, revision continuity, and fast visual/experiential finishing; inspects Hew and DraftDown and proposes falsifiable UX and geometry experiments. Original research preserved verbatim. Research input only; no product ratification, implementation release, or dependency decision.
- **Native creative depth (2026-10-25):** [`native-creative-depth/`](./native-creative-depth/README.md) — extends the Spatial Modeling Depth study rather than replacing it. Creator evidence from SketchUp and similar communities (the spiral-railing anchor case, stairs, roofs, curved hosts, trim, objects, surfaces, patterns); clay-like, procedural, AI and asset precedents; licence-checked geometry options with local probes; an identity and correspondence policy; one profile, carrier and rule creative language; a status ledger; twelve ranked proofs; a roadmap handoff with owner decisions; reproducible probe methods; and a response to peer review. Research input only; no product ratification, implementation release, or dependency decision.

## After P01

- **T5 Object Studio and modeling reconciliation (PR #266):** [evidence and alternatives](./native-modeling-freedom/PROPOSAL.md) support the single [T5 umbrella](../docs/plans/t5-expressive-geometry/umbrella-plan.md). The umbrella replaces the earlier C1–C6 experimental promotion sequence with canonical Studio, profile revision, procedural and reusable assemblies, controlled surfaces and bounded refinement capabilities. Research remains evidence; the plan identifies owner decisions and does not claim shipped behavior.
- **T5 solid geometry:** [recessed casework experiments](./native-modeling-freedom/solid-geometry/README.md) compare source replay with mesh chaining, investigate the retained grazing cases and narrow the proposed cut/add family.
- **Native object creation UX (revised 2026-11-01):** [proposal](./native-object-creation-ux/PROPOSAL.md) and [connected PNG storyboard](./native-object-creation-ux/STORYBOARD.md) — World-first and standalone creation converge on Object Focus, with explicit refinement, whole/part selection, return, save/reopen and placement. Distinguishes shipped S17A/P01 behavior, planned P02 and proposed workspace UX; retains chair/piano ceiling illustrations without specifying geometry tools or component storage. Retained PR #244 research and artwork; its implementation proposal is superseded by the T5 umbrella, with no retrospective UX approval implied.
- **Coordinated roadmaps:** [`post-p01-roadmaps/`](./post-p01-roadmaps/README.md) — [engineering foundations](./post-p01-roadmaps/engineering-authorization-roadmap.md), the [original creative briefs](./post-p01-roadmaps/prototype-roadmap.md), one capability disposition ledger and focused research triggers. Live registers retain operational state; these proposals register, authorize and ratify nothing.
- **P1–P3 convergence (scope revised 2026-10-22):** `git show 2ca766335:docs/archive/roadmap/coordination-2026-10/product-convergence-2026-10-21.md`
  and three executable research commissions, routed from the coordinated roadmaps above. The owner
  accepted Guide-free Presentation, Smart Wall manipulation/revision and Vellum sketching; P4 is now
  deferred. PR #173 includes research, owning-contract reconciliation and the canonical roadmap/DAG
  with the next batch recommendation. Step 1 revises scope/briefs; later execution and decisions
  remain pending. Production implementation stays held until explicit owner release.
