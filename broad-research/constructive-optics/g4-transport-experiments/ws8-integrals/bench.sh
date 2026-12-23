#!/bin/sh
set -eu
export DEV_DIR=${DEV_DIR:-"$(cd "$(git rev-parse --git-common-dir)" && pwd)/qei/ws8-development"}
export SKY_CACHE="$DEV_DIR/references/sky.bin"
test -f "$SKY_CACHE"
DIR=broad-research/constructive-optics/g4-transport-experiments/ws8-integrals
node_modules/.bin/vitest run --config "$DIR/lab.config.mts" "$DIR/$1.probe.ts" --disable-console-intercept
