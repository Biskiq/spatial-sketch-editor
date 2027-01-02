#!/usr/bin/env bash
# The editor comparison: balanced rounds of the accepted control, the control without tracing ahead
# of the plan, and the candidate, in Gallery and Hall.
#
#   CONTROL=<checkout of ba41a2142> OUT=<folder> docs/qa/g4-stage-6b/cp09c/compare.sh <round>…
#
# Each round runs every arm once in each World, in an order that turns from round to round. The light
# of edits is timed with nobody at the page (measure.mjs); a hand on the view is measured on its own
# (responsive.mjs), since it changes when the light comes. A record that is there is not run again.
set -u
: "${CONTROL:?}" "${OUT:?}"
cd "$(dirname "$0")/../../../.."
here=$PWD
mkdir -p "$OUT/light" "$OUT/input" "$OUT/log"
git merge-base --is-ancestor ba41a2142 "$(git -C "$CONTROL" rev-parse HEAD)" || exit 1

lease() {
	node tools/qualification/coord.mjs run --class=gpu-timing --owner=cp09c --label="$1" -- env "${@:2}"
}

for round in "$@"; do
	case $(((round - 1) % 3)) in
	0) order='control noahead candidate' ;;
	1) order='noahead candidate control' ;;
	2) order='candidate control noahead' ;;
	esac
	for world in gallery hall; do
		for arm in $order; do
			root=$CONTROL fault= ahead=
			[ "$arm" = candidate ] && root=$here
			[ "$arm" = noahead ] && fault=no-ahead ahead=off
			name=$world-$arm-r$round
			if [ ! -e "$OUT/light/$name.json" ]; then
				lease "$name-light" WORLD=$world ARM=$arm ROUND="$round" ROOT="$root" FAULT=$fault \
					STEPS=cold,move,supersede LIMIT=150 OUT="$OUT/light" \
					node docs/qa/g4-stage-6b/cp09c/measure.mjs >"$OUT/log/$name-light.log" 2>&1
				echo "light $name $? $(date +%T)"
			fi
			if [ ! -e "$OUT/input/$name.json" ]; then
				lease "$name-input" WORLD=$world AHEAD=$ahead ED="$root/apps/editor" OUT="$OUT/input" \
					SETTLE=cold STEPS=cold,edit,orbit LIMIT=150 \
					node apps/editor/tests/e2e/g4-stage-6b/responsive/responsive.mjs "$name" >"$OUT/log/$name-input.log" 2>&1
				echo "input $name $? $(date +%T)"
			fi
		done
	done
done
