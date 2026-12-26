#!/bin/bash
# Run from the repository root. Artifacts, intermediate drivers and captures stay under OUT.
set -euo pipefail
D=broad-research/constructive-optics/g4-transport-experiments/dynamic
export OUT=${OUT:-$(mktemp -d "${TMPDIR:-/tmp}/g4-motion.XXXXXX")}
mkdir -p "$OUT"
echo "scratch $OUT"
export LIMIT=125
export PYTHONDONTWRITEBYTECODE=1
case "${1:-all}" in
  math|all)
    node "$D/capture.mjs" "$OUT/data" > "$OUT/capture.log" 2>&1 || { tail "$OUT/capture.log"; exit 1; }
    python3 "$D/response.py" "$OUT/data" > "$OUT/math.txt"
    python3 "$D/balance.py" "$OUT/data" > "$OUT/balance.txt"
    python3 "$D/edge.py" > "$OUT/edge.txt"
    ;;
esac
case "${1:-all}" in
  gpu|all)
    for arm in csr1 sell1 sell2 csr2; do
      LAYOUT=${arm%?} node "$D/gpu.mjs" "$OUT/data" > "$OUT/$arm.txt" 2>&1 || { tail "$OUT/$arm.txt"; exit 1; }
      python3 "$D/validate.py" "$OUT/data" > "$OUT/check-$arm.txt"
    done
    ;;
esac
case "${1:-all}" in
  mounted|all)
    TAG=current MODE=stamps STEPS=cold,relight,undo,move,undo node "$D/../synthesis/run.mjs"
    for arm in full cheap prefix both2 sun2 sky2 full2 identity; do
      mode=$arm
      if [[ "$arm" == full2 ]]; then mode=full; fi
      TAG=$arm ARM=$mode STEPS=cold node "$D/mounted.mjs"
    done
    TAG=dynamic ARM=full STEPS=cold,relight,undo,moveglass,undo,sky,undo node "$D/mounted.mjs"
    python3 "$D/summarize.py" "$OUT" > "$OUT/summary.txt"
    for control in 0 1; do
      DIAGNOSTIC_CONTROL=$control bash "$D/probes.sh" > "$OUT/review$control.txt" 2>&1
    done
    ;;
esac
case "${1:-all}" in
  report|all)
    {
      git rev-parse HEAD
      git diff --no-ext-diff --no-color | shasum -a 256
      grep -E '^balance |^\{"name":' "$OUT/capture.log"
      cat "$OUT/summary.txt" "$OUT/math.txt" "$OUT/balance.txt" "$OUT/edge.txt"
      for arm in csr1 sell1 sell2 csr2; do
        python3 - "$OUT/$arm.txt" <<'PY'
import json,sys
print('copies samples steps image gain bytes wall50 wall95 gpu50 gpu95 (ms)')
for line in open(sys.argv[1]):
    if not line.startswith('{'):
        print(line.strip())
        continue
    r=json.loads(line)
    print(*(int(r[k]) for k in ['count','rays','steps','show','gain','bytes']),*(round(t,5) for t in r['wall']+r['gpu']))
PY
        if [[ "$arm" == csr1 ]] || ! cmp -s "$OUT/check-csr1.txt" "$OUT/check-$arm.txt"; then
          cat "$OUT/check-$arm.txt"
        else
          echo "Validation summary matches csr1."
        fi
      done
      for control in 0 1; do
        echo "reflected shader diagnostic control $control"
        grep 'mirrored {' "$OUT/review$control.txt"
      done
      tail -23 "$OUT/review0.txt"
    } > "$OUT/measurements.txt"
    echo "$OUT/measurements.txt"
    ;;
  math|gpu|mounted) ;;
  *) echo 'use math, gpu, mounted, report or all' >&2; exit 1;;
esac
