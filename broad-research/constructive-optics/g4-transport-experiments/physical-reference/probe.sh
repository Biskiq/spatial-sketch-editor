#!/bin/sh
# Matched diagnostics only. Use a new folder, on the same platform for both halves.
set -eu
W=${1:?work folder}
mkdir -p "$W"
mkdir "$W/before" "$W/after" "$W/cone"
grep '^h-mirror-side ' sensors/gallery-holdout.txt > "$W/cuts"
grep -E '^j-(panel|eye)-floor ' sensors/gallery-holdout-2.txt >> "$W/cuts"
for v in before after cone; do
    dir=$W/$v
    for p in forward reverse; do
        src=$p.cpp
        if [ "$v" != cone ]; then
            rev=e20ea174db7a9dc294933d42007b8ec69d1f25f9
            if [ "$v" = after ]; then rev=ab2eb535c9b2511e8e405c811681dc1fb025925c; fi
            src=$dir/$p.cpp
            git show "$rev:./$p.cpp" > "$src"
        fi
        clang++ -O3 -mcpu=native -Wall -std=c++20 "$src" -o "$dir/$p"
    done
    "$dir/forward" gallery sun 4e6 8 2981 "$dir/f" "sensors=$W/cuts" contact=glued colour=waves
    "$dir/reverse" gallery day 250000 8 2982 "$dir/r" "sensors=$W/cuts" contact=glued colour=waves
    if [ "$v" = cone ]; then continue; fi
    "$dir/reverse" gallery lamps 150000 8 2983 "$dir/r" "sensors=$W/cuts" contact=glued colour=waves
done
python3 probe.py "$W"
