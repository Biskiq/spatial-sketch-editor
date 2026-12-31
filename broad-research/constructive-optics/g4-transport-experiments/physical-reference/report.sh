#!/bin/sh
# Generate all tables. A failed reader or gate must fail the entire report.
set -eu
R=${1:?runs}; O=${2:?output}; P=${3:-.}
mkdir -p "$O"
for r in gallery hall; do
    for k in frozen holdout-2; do
        q=sensors/$r.txt
        if [ "$k" != frozen ]; then q=sensors/$r-$k.txt; fi
        prefix=$R/$r-$k
        {
            python3 "$P/judge.py" "$r" "$q" "$prefix-F" "$prefix-R"
            echo
            python3 "$P/pool.py" "$r" "$q" "$prefix-F" "$prefix-R"
            if [ "$k" != frozen ]; then
                echo
                python3 "$P/planted.py" "$r" "$q" "$prefix-F" "$prefix-N"
            fi
        } > "$O/$k-$r.txt"
    done
done
python3 "$P/controls.py" "$R/gallery-frozen" > "$O/controls-2.txt"
python3 "$P/histories.py" "$R" > "$O/histories.txt"
