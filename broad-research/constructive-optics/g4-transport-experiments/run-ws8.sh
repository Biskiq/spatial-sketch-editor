#!/bin/sh
# usage: LAB=<checkout> ./run-ws8.sh <path-phases|final-image|refusal-tally|receiver-geometry|wavelength-variance>
# Copies one bench into a scratch checkout, runs it, and takes it away again.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cd "$LAB/apps/editor"
bench=tests/lib/render/g4/zz-$1.test.ts
fixtures=tests/lib/render/g4/ws5-inventory/zz-fixtures.ts
trap 'rm -f "$bench" "$fixtures"' EXIT
cp "$here/harness/ws8/$1.test.ts" "$bench"
# The inventory scenes, with exact shapes admitted as the mounted editor admits them.
python3 - "$fixtures" <<'PY'
import os, sys
if os.path.exists('src/lib/render/optics/exact-surface-admission.ts'):
    module, admit = 'exact-surface-admission', 'createExactSurfaceAdmission'
else:  # before finite cylinders
    module, admit = 'exact-sphere-admission', 'createExactSphereAdmission'
s = open('tests/lib/render/g4/ws5-inventory/fixtures.ts').read()
s = f"import {{ {admit} }} from '$lib/render/optics/{module}';\n" + s
mark = '\tstabiliseIdentities(root, name);\n'
at = s.rindex(mark) + len(mark)
s = s[:at] + f'\t{admit}(() => true).sync([root]);\n' + s[at:]
open(sys.argv[1], 'w').write(s)
PY
npx vitest run --config vitest.fast.config.ts "$bench" --disable-console-intercept --testTimeout 900000 |
	grep -E '^BENCH|strata|Error|FAIL|Tests'
