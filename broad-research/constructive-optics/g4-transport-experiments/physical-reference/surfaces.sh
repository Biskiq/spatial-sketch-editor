#!/bin/sh
# results/returned-surfaces.txt again, from the unpacked evidence (raw/README.md): ./surfaces.sh <folder> | cmp - results/returned-surfaces.txt
W=$1; C=$W/captures; M=$W/mechanisms
t() { r=$1; shift; python3 surfaces.py table $C/$r-a $M/$r-full.npz $(for m in p a s g b pasgb asgb psgb pagb pasb pasg; do echo $M/$r-$m.npz; done) "$@"; }
sed '/^== Gallery$/,$d' results/returned-surfaces.txt # the heading
echo "== Gallery"; t gallery $C/gallery-d-seed2 $C/gallery-d-tolonly $C/gallery-d-rays $C/gallery-d-tol all
for b in a d-seed2 d-tolonly d-rays d-tol; do
	echo "== Gallery, production $b against the reference with all five put in"; python3 surfaces.py table $C/gallery-$b $M/gallery-full.npz $M/gallery-pasgb.npz | tail -1
done
echo; echo "== Hall"; t hall all
