#!/bin/sh
# The tables of the scored runs: ./report.sh <folder with the runs of score.sh> <out>
R=$1; O=$2
for r in gallery hall; do for k in frozen holdout-2; do
	q=sensors/$r.txt; [ $k = frozen ] || q=sensors/$r-$k.txt
	{ python3 judge.py $r $q $R/$r-$k-F $R/$r-$k-R; echo; python3 pool.py $r $q $R/$r-$k-F $R/$r-$k-R
	[ $k = frozen ] || { echo; python3 planted.py $r $q $R/$r-$k-F $R/$r-$k-N; }; } > $O/$k-$r.txt &
done; done
python3 controls.py $R/gallery-frozen > $O/controls-2.txt &
python3 histories.py $R > $O/histories.txt &
wait
