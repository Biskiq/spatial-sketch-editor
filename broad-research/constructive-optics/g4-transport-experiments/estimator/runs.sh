#!/bin/zsh
# Runs the lines "tag scene VAR=... VAR=..." of a queue one after another, from the root of the repository:
#   OUT=<folder> broad-research/constructive-optics/g4-transport-experiments/estimator/runs.sh <queue>
# Never two at once: they share the GPU, and a crowded memory adds 10 to 40 s (hn0, hx1 and hx2 were lost to that).
export ED=$PWD/apps/editor OUT QUICK=1
while read -r tag scene vars; do
  [[ -z $tag ]] && continue
  if [[ $scene == hall ]]; then x=(LOAD='{"variant":"hall"}' POSE=hall CAMERA=hallLower); else x=(); fi
  env $x ${(Q)${(z)vars}} node ${0:A:h}/probe.mjs $tag > $OUT/$tag.log 2>&1 < /dev/null || echo "$tag failed: $(tail -c 700 $OUT/$tag.log)"
done < $1
