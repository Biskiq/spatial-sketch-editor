#!/bin/sh
# The holdout of README.md, run once: ./holdout.sh <folder with ./forward ./reverse ./reverse-first> <gallery|hall>
B=$1; r=$2; X="sensors=sensors/$r-holdout.txt contact=glued colour=waves"
[ $r = gallery ] && { f=2e7; d=2e6; l=1e6; } || { f=1e7; d=7.5e5; l=4e5; }
$B/forward $r all $f 8 1501 $B/r/$r-HF $X
$B/forward $r all $f 8 1502 $B/r/$r-HN $X
$B/reverse $r day $d 8 1601 $B/r/$r-HR $X
$B/reverse $r lamps $l 8 1602 $B/r/$r-HR $X
$B/reverse $r glass 6e6 8 1603 $B/r/$r-HR-glass $X
[ $r = gallery ] || exit 0
$B/forward gallery all 1e7 8 1503 $B/r/gallery-HD $X defect=direct-twice
for m in day:1604 lamps:1605; do $B/reverse-first gallery ${m%:*} 2e5 8 ${m#*:} $B/r/gallery-HO $X only=h-eye-print; done
