#!/bin/sh
# Recompute results/returned-paired.txt from the unpacked v1 evidence.
set -eu
W=${1:?unpacked evidence}; C=$W/captures; M=$W/mechanisms
t() {
    r=$1; shift
    for m in pasg pasb pagb psgb asgb pasgb b g s a p; do set -- "$M/$r-$m.npz" "$@"; done
    python3 surfaces.py table "$C/$r-a" "$M/$r-full.npz" "$@"
}
cat <<'END'
Returned flux in lumens on the frozen v1 surface support. Percent changes ± one Monte Carlo standard error.
Reference arms are paired by seed 7001..7008. Production observations and selection of surfaces are held fixed.
p ends returns at panes, a redistributes within a patch, s goes straight through solids, g uses exchange gloss,
b flattens the first bounce. Each arm is compared with full, then production with that arm.

END
echo "== Gallery"
t gallery "$C/gallery-d-seed2" "$C/gallery-d-tolonly" "$C/gallery-d-rays" "$C/gallery-d-tol" all
for b in a d-seed2 d-tolonly d-rays d-tol; do
    echo "== Gallery, production $b against the reference with all five put in"
    lines=$(python3 surfaces.py table "$C/gallery-$b" "$M/gallery-full.npz" "$M/gallery-pasgb.npz")
    printf '%s\n' "$lines" | tail -1
done
echo; echo "== Hall"; t hall all
