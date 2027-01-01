#!/bin/sh
# The scored runs of README.md, once each. Every seed and count is here.
# ./score.sh <work folder with ./forward ./reverse> <gallery|hall> <frozen|holdout-2>
set -eu
B=${1:?work folder}; r=$2; k=$3
case $r in gallery|hall) ;; *) exit 2;; esac
case $k in frozen|holdout-2) ;; *) exit 2;; esac
O=$B/scored/$r-$k; mkdir -p "$B/scored"
for file in "$O"-*; do
    if [ -e "$file" ]; then echo "existing evidence: $file" >&2; exit 1; fi
done
[ $k = frozen ] && { q=sensors/$r.txt; z=0; } || { q=sensors/$r-$k.txt; z=10; }
case $r-$k in gallery-frozen) f=2e7 d=5e5 l=5e5;; gallery-*) f=2e7 d=1e6 l=1e6;; hall-frozen) f=2e7 d=2.5e5 l=2.5e5;; *) f=2e7 d=5e5 l=4e5;; esac
X="sensors=$q contact=glued colour=waves"
"$B/forward" $r all $f 8 $((2001 + z)) "$O"-F $X
"$B/reverse" $r day $d 8 $((2101 + z)) "$O"-R $X
"$B/reverse" $r lamps $l 8 $((2102 + z)) "$O"-R $X
"$B/reverse" $r glass 6e6 8 $((2103 + z)) "$O"-R-glass $X
[ $k = holdout-2 ] && "$B/forward" $r all $f 8 $((2002 + z)) "$O"-N $X # the same physics again, for planted.py
# The controls, on the frozen sensors of the Gallery
[ $r-$k = gallery-frozen ] || exit 0
for c in no-side-exit:sun:2201 hide-sliver:sun:2202 no-next-side-exit:sun:2203; do
	s=${c##*:}; c=${c%:*}; "$B/forward" $r ${c#*:} $f 8 $s "$O"-${c%:*} $X defect=${c%:*}
done
for i in centre east west; do "$B/forward" $r gallery-light-$i $f 8 2204 "$O"-direct-twice $X defect=direct-twice; done
