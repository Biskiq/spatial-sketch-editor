#!/bin/sh
# Paths of the furnished gallery, from the engine's own CPU tracer, for touched-pages.py and gallery-error.py.
#   LAB=<scratch checkout with dependencies> OUT=<folder for raw deposits> ./run.sh touched|sets
# The checkout is changed: a few lines write down where each path lands. Never use a working branch.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT"
cd "$LAB/apps/editor"
python3 - <<'PY'
def change(path, *pairs):
    s = open(path).read()
    if 'ZZ_' in s:
        return
    for old, new in pairs:
        assert s.count(old) == 1, (path, old)
        s = s.replace(old, new, 1)
    open(path, 'w').write(s)


change('src/lib/render/g4/ws6-pilots.ts',
       ("?? 'unknown';\n\tlet total = 0;\n\tfor (const deposit of trace.closedRoot?.deposits ?? []) {\n\t\tif (deposit.address.chart.kind !== 's1-chart') continue;\n",
        "?? 'unknown';\n\tlet total = 0;\n\tfor (const deposit of trace.closedRoot?.deposits ?? []) {\n\t\tif (deposit.address.chart.kind !== 's1-chart') continue;\n"
        "\t\t(globalThis as any).ZZ_LOG?.push([rootId, deposit.address.chart.chartId, deposit.leafId, deposit.address.chart.u, deposit.address.chart.v, ws6PilotDepositScores(deposit.payload).ranking]);\n"),
       ('\twhile (waves < PILOT_WAVES && !satisfied) {\n',
        '\t(globalThis as any).ZZ_SOURCE?.(input.sourceId);\n\twhile (waves < PILOT_WAVES && !satisfied) {\n'),
       ('\treturn {\n\t\tstream: {', '\t(globalThis as any).ZZ_DONE?.();\n\treturn {\n\t\tstream: {'),
       ('WS6_PILOT_WAVE_ROOTS = WS6_BASE_ROOTS / 2;', 'WS6_PILOT_WAVE_ROOTS = Number(process.env.ROOTS ?? 131072);'),
       ('const PILOT_WAVES = 2;', 'const PILOT_WAVES = 1;'))
change('src/lib/render/g4/ws6-partition-choice.ts',
       ('}): Generator<void, Ws6PartitionChoice, void> {\n',
        '}): Generator<void, Ws6PartitionChoice, void> {\n\t(globalThis as any).ZZ_MESH?.(input.mesh);\n'))
change('tests/lib/render/g4/ws5-inventory/fixtures.ts',
       ('await exhibitionEnvelope({ variant })', 'await exhibitionEnvelope({ variant, ...((globalThis as any).ZZ_MOVED ?? {}) })'))
PY
cp "$here/paths.test.ts" tests/lib/render/g4/zz-paths.test.ts
trace() { # name, object to move, name of the random numbers
	MOVE=$2 TAG=$3 RAW="$OUT/$1.json" npx vitest run --config vitest.fast.config.ts tests/lib/render/g4/zz-paths.test.ts \
		--disable-console-intercept --testTimeout 900000 2>&1 | grep -E '^BENCH|Error|Tests' | sed "s/^/$1: /"
}
case $1 in
touched)
	(trace before '' ''; trace again '' '') &
	(trace bench-west gallery-bench-west ''; trace glass-orb exhibit-glass-orb '') &
	(trace bench-centre gallery-bench-centre ''; trace plinth plinth-brass '') &
	wait
	python3 "$here/touched-pages.py" "$OUT" ;;
sets)
	(export ROOTS=16384 MESH="$OUT/mesh.json"; trace mesh-only '' mesh)
	(for k in ${SETS:-0 1 2 3}; do trace g$k '' g$k; done) &
	(for k in ${MORE:-4 5 6 7}; do trace g$k '' g$k; done) &
	wait
	[ -n "${SETS:-}" ] || python3 "$here/gallery-error.py" "$OUT" ;;
esac
