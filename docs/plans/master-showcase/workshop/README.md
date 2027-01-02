# The fitting room

[Programme](../roadmap.md) · [Capability decisions](../adoption.md#construction-register) · [Materials](../samples.md) · [Build sequence](../creation.md)

![Shortening the run by ten millimetres](hold.png)

Open [index.html](index.html) **locally in a browser** from this checkout. No server or install. Select any sheet and use the sliders or arrow keys. Apply keeps a trial until reload. Cancel drops the preview. Undo restores the last accepted values on that sheet. Changing sheets discards an unapplied draft. These are isolated product studies, not Stage, a project format or a second construction tool.

Run from this folder with Node. [check.cjs](check.cjs) checks the controls, failures, placement identities and the seven checked-in SVGs against [trials.js](trials.js). Add `--write` only when deliberately revising illustrations. [section.cjs](section.cjs) compares swept volume, vent access and path fall. No dependencies or production imports.

```sh
node check.cjs
node section.cjs
```

## Follow a section

![Ring and profile](arch.svg)

Compare the inner radius 2200 with 16 then 56 straight spans. Maximum radial deficit falls from 10.59 to 0.87 mm. The inner arc needs at least 53 equal spans for this 1 mm study. Check the outer edge too. At 56 its error is 0.90 mm. The second test carries the full stepped profile along circular stations, checks every edge length and compares signed tetrahedral volume to section area × centroid travel. End faces contribute zero about this origin. Against 14.412 litres the loss is 0.6413%, 0.0524%, 0.0131% at 16, 56 and 112. A plausible volume can still hide a visible chord. Inspect silhouette and grazing shadows independently. A circular study does not cover twists, branch junctions or self-contact.

[Blender Curve to Mesh](https://docs.blender.org/manual/en/5.0/modeling/geometry_nodes/curve/operations/curve_to_mesh.html) separates guide and section, while [Open CASCADE’s pipe shell](https://github.com/Open-Cascade-SAS/OCCT/blob/master/src/ModelingAlgorithms/TKOffset/BRepOffsetAPI/BRepOffsetAPI_MakePipeShell.hxx) exposes frame and transition choices. For Biskiq let a maker mark the wall side and choose a joint at the turn. Test a reversed asymmetric profile, R85 rolled grip and stopped trim separately. Use [existing sweep research](../fit-studies.md#swept-rails-and-cornices) for competing frame treatments. A straight extruded length is sufficient for an unturned piece.

![Landing](stair.svg)

Fix the clear run. At 5500 rise, 28 risers would be 196.43 each. Thirty give 183.33 and 260 going. The specimen flags departures from the study window of 160–190 rise and 260–310 going. Bars are field stations only, before end standards. Neither comfort nor headroom is certified. Inspect the actual well and return in [section](../construction.md#stair-and-bridge).

## Hold a datum

![Tile setting out](clay.svg)

On a 2140 wide test strip including 50 borders, a centred joint leaves 20 end modules. A centred tile leaves 120. All 126 test widths at 10 increments from 1550 to 2800 admit at least one phase with end modules ≥65. Show both at once. Depth here is schematic. Check actual cut faces, thresholds and corners separately.

![Tray footprints](tray.svg)

Hold three vessel footprints to the 420 × 280 tray. Move its centre 700 along the breakfast table. The centre is supported but the outside corners leave the ellipse. At 340, replacing it with a 270 wide tray loses child contacts. Rectangular corners suffice here because the table is convex. This test covers vessels and tray versus plates, excluding utensils, handle clearance, tilt and complex imported supports. Recheck those on installed geometry.

![Bookcases](library.svg)

Each case carries six rows of sixteen books on 804 clear shelves with a 3 gap. Reduce 2560 to 2550. The 96 subjects in case three now require disposition. Keep one yellow book identifiable. Increase its width to 300 instead and inspect a row conflict with all three cases intact. A rigid group alone misses both decisions. A fixed seed is insufficient unless edits preserve individual addresses. The browser trial checks preview, refusal, Cancel, Apply and Undo. It does not transfer actual assets.

## Cut back a bed

![Bed with setback](bed.svg)

[Blender’s face distribution](https://docs.blender.org/manual/en/4.5/modeling/geometry_nodes/point/distribute_points_on_faces.html) suggests separate spacing, selection and stable variation. Compare a simple ordered minimum-distance rejection with the same order and neighbouring cells of one spacing each. Two centres closer than that must occupy the same or adjacent cells. On 700 candidates in the rounded bed both keep 98 at 330 spacing. Distance tests fall from 20,366 to 2,026. All 160 tested spacing/setback pairs give identical ordered survivors. Counts exclude indexing overhead. No runtime speed claim.

Taking the west exclusion from 150 to 680 keeps 86 original centres and admits two new ones. Keep locked specimens first. A different edit can propagate farther through rejection order. Show displaced plants outside the brush before accepting. Compare region selection cost and visible count by patch against a single large batch, given [Godot's whole-batch visibility tradeoff](https://docs.godotengine.org/en/4.4/tutorials/performance/using_multimesh.html). Preserve a creator's per-plant exceptions through any grouping. [USD instance masking](https://openusd.org/24.08/api/class_usd_geom_point_instancer.html) is a useful comparison.

## Two paths through glass

![Rain and the vent](rain.svg)

Day, rain, opening and drop time are coupled illustrative indices. Close the vent over the potting bench, then scrub the lip across 19 and 20 hundredths. One drop released from rest through 187 mm hits at 195.25 ms absent drag. Ring speed, palette, wind and leaf coverage are sketches.

The independent section test at Z 18.25 follows a point on the floor at X 23.50 toward the east. For an unobstructed unit direct beam and parallel clear faces, IOR 1.51, use the product of two unpolarized Fresnel transmissions. Ignore thickness shift, returning flux, other frames, vent leaf and absorption. Open means the tested patch of roof has been removed. At 60° elevation the beam crosses at X 25.376 through glass, fraction .919, even while **vertical rain enters** at X 23.50. At 80° the opening admits both and the beam rises from .917 to 1. These are directional laboratory cases. Measure actual weather and leaf occlusion separately. A single exposure mask cannot decide both behaviours.

## Restore a sample drawer

The [receipt](archives.json) pins the 12 CC0 source ZIPs (99,992,328 bytes) and all 71 JPG members, including both normal conventions. Original archives and extracted maps live in the local Biskiq material library under `house-626`. Git carries the supplier PNGs. Use any separate writable cache on another machine. Python 3 alone verifies and extracts. Optional downloads use curl. No Blender or USD content is opened.

```sh
python3 stock.py /path/to/house-626 --fetch --extract
python3 stock.py /path/to/house-626
python3 stock.py /path/to/house-626 --measure
```

[stock.py](stock.py) never replaces a changed receipt or file. Re-review changed bytes at the source. The optional last command needs an existing Pillow and NumPy environment. It averages the rows or columns of displacement (colour for two stock controls), removes DC and reports the strongest cycles per repeat and fractions of one-sided spectral power. Check orientation and actual seams by eye before using the [coupon decisions](../materials.md#at-the-cutting-table).
