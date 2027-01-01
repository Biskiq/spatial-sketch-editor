#!/bin/sh
# ./mechanisms.sh <work folder with forward, g.cells/h.cells, room.gloss, room.patches, cap/room-a> <room>
set -eu
B=${1:?work folder}; r=$2
case $r in gallery) c=g;; hall) c=h;; *) exit 2;; esac
mkdir -p "$B/m"
# Only remove intermediate cells produced in this new folder after successful aggregation.
tmp=$(mktemp -d "$B/m/$r.XXXXXX")
for m in full p a s g b pasgb asgb psgb pagb pasb pasg; do
    n=1e6; o="d1=$m"
    if [ "$m" = full ]; then n=4e6; o=; fi
    dest=$B/m/$r-$m.npz
    if [ -e "$dest" ]; then echo "existing evidence: $dest" >&2; exit 1; fi
    pids=
    set --
    for i in 1 2 3 4 5 6 7 8; do
        set -- "$@" "$tmp/$i"
        "$B/forward" "$r" all "$n" 1 $((7000 + i)) "$tmp/$i" threads=1 "cells=$B/$c.cells" contact=glued colour=waves "gloss=$B/$r.gloss" "patches=$B/$r.patches" $o &
        pids="$pids $!"
    done
    status=0
    for pid in $pids; do wait "$pid" || status=1; done
    [ "$status" = 0 ]
    python3 surfaces.py sum "$B/cap/$r-a" "$dest" "$@"
    rm "$tmp"/[1-8].*
done
rmdir "$tmp"
