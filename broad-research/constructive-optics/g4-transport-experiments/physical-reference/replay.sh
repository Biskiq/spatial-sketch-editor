#!/bin/sh
# Reproduce historical results and check the review evidence, including the expected failure.
set -eu
export PYTHONDONTWRITEBYTECODE=1
W=${1:?empty folder}
mkdir -p "$W"
mkdir "$W/out" "$W/v1" "$W/probe"
tar -xJf raw/batches.tar.xz -C "$W"
python3 archive.py check "$W" --git-only
python3 test_judge.py
for p in judge evidence controls planted pool histories; do
    git show "e20ea174db7a9dc294933d42007b8ec69d1f25f9:./$p.py" > "$W/v1/$p.py"
done
./report.sh "$W/scored" "$W/out" "$W/v1"
for f in controls-2 histories frozen-gallery frozen-hall holdout-2-gallery holdout-2-hall; do
    cmp "$W/out/$f.txt" "results/$f.txt"
    echo "same (historical): $f"
done
status=0
python3 controls.py "$W/scored/gallery-frozen" --audit-v1 > "$W/audit" || status=$?
[ "$status" = 1 ]
cmp "$W/audit" results/control-audit.txt
echo 'Reproduced failed replacement control (28/29).'
shasum -a 256 -c raw/review-probe.sha256
tar -xJf raw/review-probe.tar.xz -C "$W/probe"
python3 probe.py "$W/probe" > "$W/probe.txt"
cmp "$W/probe.txt" results/review-probe.txt
echo 'Reproduced matched diagnostics. Replay is not qualification.'
