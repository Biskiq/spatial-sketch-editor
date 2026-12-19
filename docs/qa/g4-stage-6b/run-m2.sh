#!/bin/sh
# G4 Stage 6b WS0 · executable M2 qualification runbook.
#
# Runs the production qualification runner on both backends from the repo root
# and writes the evidence bundle under docs/qa/g4-stage-6b/evidence.
#
# Usage:
#   docs/qa/g4-stage-6b/run-m2.sh [output-dir]
#
# The Apple M2 MacBook with 16 GB is the minimum supported qualification tier.
# This script refuses other hosts rather than extrapolating evidence.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../../.." && pwd)
OUT_DIR=${1:-"$REPO_ROOT/docs/qa/g4-stage-6b/evidence"}

fail() {
	printf 'run-m2: %s\n' "$1" >&2
	exit 2
}

[ "$(uname -s)" = "Darwin" ] || fail "this runbook requires macOS on the M2 floor tier (found $(uname -s))"
[ "$(uname -m)" = "arm64" ] || fail "this runbook requires Apple silicon arm64 (found $(uname -m))"

MODEL=$(sysctl -n hw.model 2>/dev/null || true)
case "$MODEL" in
	Mac14,2|Mac14,5|Mac14,6|Mac14,7|Mac14,9|Mac14,10|Mac14,15)
		;;
	*)
		fail "this runbook requires an Apple M2 MacBook (hw.model=$MODEL). The floor tier is the M2 MacBook with 16 GB."
		;;
esac

MEM_BYTES=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
MIN_BYTES=17179869184
[ "$MEM_BYTES" -ge "$MIN_BYTES" ] || fail "physical memory ${MEM_BYTES} bytes is below the 16 GiB floor (${MIN_BYTES} bytes)"

command -v node >/dev/null 2>&1 || fail "node is not on PATH"
NODE_VERSION=$(node --version)

mkdir -p "$OUT_DIR"
ENV_FILE="$OUT_DIR/run-environment.txt"
{
	printf 'date_utc: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
	printf 'os: %s\n' "$(sw_vers -productName 2>/dev/null || echo macOS) $(sw_vers -productVersion 2>/dev/null || true) ($(sw_vers -buildVersion 2>/dev/null || true))"
	printf 'kernel: %s\n' "$(uname -srm)"
	printf 'hardware_model: %s\n' "$MODEL"
	printf 'chip: %s\n' "$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo unknown)"
	printf 'physical_memory_bytes: %s\n' "$MEM_BYTES"
	printf 'node: %s\n' "$NODE_VERSION"
	printf 'git_commit: %s\n' "$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
	printf 'git_branch: %s\n' "$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
} >"$ENV_FILE"

printf 'G4 Stage 6b WS0 M2 qualification\n'
printf '  host: %s (%s), %s bytes, Node %s\n' "$MODEL" "$(uname -m)" "$MEM_BYTES" "$NODE_VERSION"
printf '  output: %s\n' "$OUT_DIR"
printf '  This run settles D1, G3 and G4 on both surfaces and both backends. Expect 10-30 minutes.\n'

cd "$REPO_ROOT"
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs "$OUT_DIR" webgpu webgl2
