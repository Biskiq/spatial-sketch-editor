#!/bin/sh
# Production's idealisations, each alone and each left out of the whole, over 8 seeds: ./mechanisms.sh <work folder> <room>
# The folder holds ./forward, <r>.cells, <room>.gloss, <room>.patches and cap/<room>-a. Cells are summed by surface and dropped.
B=$1; r=$2; c=$(echo $r | cut -c1)
for m in full p a s g b pasgb asgb psgb pagb pasb pasg; do
	n=1e6; o="d1=$m"; [ $m = full ] && { n=4e6; o=; }
	for i in 1 2 3 4 5 6 7 8; do
		$B/forward $r all $n 1 $((7000 + i)) $B/m/$r-$m-$i threads=1 cells=$B/$c.cells contact=glued colour=waves gloss=$B/$r.gloss patches=$B/$r.patches $o &
	done; wait
	python3 surfaces.py sum $B/cap/$r-a $B/m/$r-$m.npz $(for i in 1 2 3 4 5 6 7 8; do echo $B/m/$r-$m-$i; done) || exit 1
	rm $B/m/$r-$m-[1-8].*
done
