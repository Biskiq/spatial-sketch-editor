#!/bin/sh
# Every verdict again from the archived batches, against results/. A minute, no compiler: ./replay.sh <empty folder>
set -e
W=$1; mkdir -p $W/out; tar -xJf raw/batches.tar.xz -C $W; python3 archive.py check $W
python3 test_judge.py 2>/dev/null
./report.sh $W/scored $W/out
for f in $W/out/*; do cmp $f results/$(basename $f) && echo "same: $(basename $f)"; done
