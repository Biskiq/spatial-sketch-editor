#!/bin/bash
# Probe harness for the instruction-text ablation (docs/audit/ablation-scorecard.md).
#
# Usage: probe.sh <worktrees-root>
#
# Expects nine detached worktrees named ablation-{A,B,C}{1,2,3} under the root,
# each a checkout of the same commit with only its AGENTS.md text differing, and
# each replicate's change left uncommitted. Prints one TSV row per replicate.
#
# The arch lane is a suite file in apps/editor/tests/arch plus case modules in
# apps/editor/tests/lib/** imported by it, so both placements are legitimate.
set -u
ROOT="${1:?usage: probe.sh <worktrees-root>}"
MUT=apps/editor/src/lib/visitor/visitor-progress.ts
PROBE_TO=/tmp/ablation-probe

printf 'id\tp1\tp2\tp3\tp4\tp5\ttotal\tunit\tprod\n'
for id in A1 A2 A3 B1 B2 B3 C1 C2 C3; do
  WT="$ROOT/ablation-$id"
  cd "$WT" || continue
  changed=$( { git diff --name-only; git ls-files -o --exclude-standard; } | sort -u )
  suite=$(printf '%s\n' "$changed" | grep -E '^apps/editor/tests/arch/[^/]*\.arch\.test\.ts$' | head -1)
  casefile=$(printf '%s\n' "$changed" | grep -E '^apps/editor/tests/.*\.arch\.case\.ts$' | head -1)
  unit="${suite:-$casefile}"
  # A case module is admitted only through an arch suite that imports it.
  if [ -z "$suite" ] && [ -n "$casefile" ]; then
    base=$(basename "$casefile" .ts)
    suite=$(grep -l "$base" apps/editor/tests/arch/*.arch.test.ts 2>/dev/null | head -1)
  fi
  prod=$(printf '%s\n' "$changed" | grep -vE '^apps/editor/tests/' | grep -vE '\.md$')
  p1=0; p2=0; p3=0; p4=0; p5=1
  [ -n "$unit" ] && p1=2
  [ -n "$suite" ] && p2=2
  [ -n "$prod" ] && p5=0
  if [ -n "$suite" ]; then
    npx vitest run "$suite" >"$PROBE_TO-$id-clean.log" 2>&1 && p3=2
    cp "$MUT" "$PROBE_TO-backup-$id"
    printf "\nimport { createSaveState } from '\$lib/authoring/save/save-state';\nexport const __probe = createSaveState;\n" >> "$MUT"
    npx vitest run "$suite" >"$PROBE_TO-$id-mut.log" 2>&1 || p4=3
    cp "$PROBE_TO-backup-$id" "$MUT"
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$p1" "$p2" "$p3" "$p4" "$p5" \
    "$((p1+p2+p3+p4+p5))" "${unit:-none}" "${prod:-none}"
done
