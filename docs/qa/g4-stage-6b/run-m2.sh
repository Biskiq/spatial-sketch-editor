#!/bin/sh
# G4 Stage 6b · executable M2 qualification runbook.
#
# Runs the current worktree production qualification runner on observed WebGPU from
# the repo root and writes the evidence bundle under docs/qa/g4-stage-6b/evidence.
# The runner is the WS0 foundation plus later workstream gates; WS1 evidence is in
# docs/qa/g4-stage-6b/evidence/ws1/ and docs/qa/g4-stage-6b/ws1-evidence.md.
# WebGL2 is unsupported for G4: a non-webgpu argument is rejected with `webgpu-required`.
#
# Usage:
#   docs/qa/g4-stage-6b/run-m2.sh [output-dir]
#
# Floor-tier certification is restricted to the base Apple M2 MacBook with
# exactly 16 GiB unified memory. Above-floor hosts (M2 Pro/Max or more memory)
# are refused rather than misclassified as floor evidence.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../../.." && pwd)
OUT_DIR=${1:-"$REPO_ROOT/docs/qa/g4-stage-6b/evidence"}
FLOOR_BYTES=17179869184

fail() {
	printf 'run-m2: %s\n' "$1" >&2
	exit 2
}

[ "$(uname -s)" = "Darwin" ] || fail "this runbook requires macOS on the M2 floor tier (found $(uname -s))"
[ "$(uname -m)" = "arm64" ] || fail "this runbook requires Apple silicon arm64 (found $(uname -m))"

MODEL=$(sysctl -n hw.model 2>/dev/null || true)
case "$MODEL" in
	Mac14,2|Mac14,7|Mac14,15)
		;;
	Mac14,5|Mac14,6|Mac14,9|Mac14,10)
		fail "hw.model=$MODEL is an M2 Pro/Max MacBook, above the floor tier. Only the base M2 MacBook with 16 GB is floor-tier evidence."
		;;
	*)
		fail "this runbook requires a base Apple M2 MacBook (hw.model=$MODEL). The floor tier is the M2 MacBook with 16 GB."
		;;
esac

CHIP=$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo unknown)
[ "$CHIP" = "Apple M2" ] || fail "floor tier requires the base Apple M2 chip (found: $CHIP). Above-floor or non-M2 hosts are not floor-tier evidence."

MEM_BYTES=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
[ "$MEM_BYTES" -eq "$FLOOR_BYTES" ] || fail "floor tier requires exactly 16 GiB (${FLOOR_BYTES} bytes); found ${MEM_BYTES} bytes. Above-floor hosts are not floor-tier evidence."

command -v node >/dev/null 2>&1 || fail "node is not on PATH"
NODE_VERSION=$(node --version)

mkdir -p "$OUT_DIR"
ENV_FILE="$OUT_DIR/run-environment.txt"
GIT_COMMIT=$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)
GIT_BRANCH=$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)
if [ -n "$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null || true)" ]; then
	WORKTREE_DIRTY=true
else
	WORKTREE_DIRTY=false
fi
TRACKED_SOURCE_DIRTY=$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null | grep -v '^??' | grep -v 'docs/qa/g4-stage-6b/evidence/' | grep -v 'docs/qa/g4-stage-6b/run-environment.txt' | grep -c . || true)
if [ "$TRACKED_SOURCE_DIRTY" -gt 0 ]; then
	TRACKED_SOURCE_DIRTY=true
else
	TRACKED_SOURCE_DIRTY=false
fi
{
	printf 'date_utc: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
	printf 'os: %s\n' "$(sw_vers -productName 2>/dev/null || echo macOS) $(sw_vers -productVersion 2>/dev/null || true) ($(sw_vers -buildVersion 2>/dev/null || true))"
	printf 'kernel: %s\n' "$(uname -srm)"
	printf 'hardware_model: %s\n' "$MODEL"
	printf 'chip: %s\n' "$CHIP"
	printf 'physical_memory_bytes: %s\n' "$MEM_BYTES"
	printf 'hardware_tier: floor-m2-16gb\n'
	printf 'floor_memory_requirement_bytes: %s\n' "$FLOOR_BYTES"
	printf 'node: %s\n' "$NODE_VERSION"
	printf 'git_commit: %s\n' "$GIT_COMMIT"
	printf 'git_branch: %s\n' "$GIT_BRANCH"
	printf 'worktree_dirty: %s\n' "$WORKTREE_DIRTY"
	printf 'tracked_source_dirty: %s\n' "$TRACKED_SOURCE_DIRTY"
} >"$ENV_FILE"

printf 'G4 Stage 6b M2 qualification\n'
printf '  host: %s (%s), %s bytes, %s\n' "$MODEL" "$(uname -m)" "$MEM_BYTES" "$CHIP"
printf '  tier: floor-m2-16gb\n'
printf '  output: %s\n' "$OUT_DIR"
printf '  This run settles D1, G3 and G4 on both surfaces on WebGPU only.\n'
printf '  G4 withheld: 10-30 minutes. WS1 G4 composition: about 2 h 05 min.\n'

cd "$REPO_ROOT"
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs "$OUT_DIR" webgpu
