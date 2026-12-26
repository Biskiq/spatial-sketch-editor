#!/bin/zsh
# Run one experiment in an instrumented scratch checkout (see README.md).
#
#   LAB=<checkout> OUT=<results directory> ./run.sh silhouettes <mesh|facet|exact1|exact2> <32x24>
#   LAB=... OUT=... ./run.sh optics   <mesh|facet|exact> <32x24>
#   LAB=... OUT=... ./run.sh sampling <iid|owen|burley> <scene> <seeds> <tag>
#   LAB=... OUT=... ./run.sh split    <base|cov|trace|half|share> <scene> <seeds>
#
# Replaces the four session scripts, which differed only in fixed paths and these switches.
set -eu
HERE=${0:A:h}; RES=${OUT:A}; LAB=${LAB:A}; mkdir -p $RES
cd $LAB/apps/editor; DIR=tests/lib/render/g4/ws6-correct; cp $HERE/harness/zz-fixtures.ts $DIR/
node_run() { # <harness> <log>
	local file=$DIR/zz-$$-$1.ts; cp $HERE/harness/$1.ts $file
	node --expose-gc --max-old-space-size=5000 $LAB/node_modules/vite-node/vite-node.mjs --config vitest.config.ts $file > $RES/$2.txt 2>&1 || true
	rm -f $file; tail -n 12 $RES/$2.txt | cut -c1-400
}
case $1 in
	silhouettes) ARM=$2 SEG=$3 N=8 node_run silhouettes silhouettes-$2-$3 ;;
	optics) ARM=$2 SEG=$3 KINDS=glass,metal,rough N=250000 M=100000 node_run sphere-optics optics-$2-$3 ;;
	sampling) RQMC=${2/iid/} ONLY=1 MODE=ws6 SCENES=$3 SEEDS=$4 OUT=$RES/$2-$3-$5.json node_run sampling $2-$3-$5 ;;
	split)
		case $2 in cov) export COV=1 ;; trace) export COV=trace ;; half) export COV=1 DOUBT=0.5 ;; share) export SHARE=0.95 ;; esac
		# The glass focus needs fine bins.
		if [[ $3 == glass ]]; then BIN=0.015625 ONLY=1 MODE=ws6 SCENES=$3 SEEDS=$4 OUT=$RES/$2-$3-a.json node_run sampling-fine-bins $2-$3-a
		else ONLY=1 MODE=ws6 SCENES=$3 SEEDS=$4 OUT=$RES/$2-$3-a.json node_run sampling $2-$3-a; fi ;;
esac
