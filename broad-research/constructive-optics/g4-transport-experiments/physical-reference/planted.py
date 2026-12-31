"""Does the judge refuse a known error? planted.py <forward> <forward, other seeds> <light>...
The two runs are the same physics. The second is scaled by a planted error and judged against the first."""
import sys, io, os, tempfile, contextlib
import numpy as np
import judge, pair
a, b, lights = sys.argv[1], sys.argv[2], sys.argv[3:]
load = pair.load
for error in (0, .04, -.04, .1, -.1):
    judge.load = lambda f: {k: v * (1 + error) for k, v in load(f).items()} if f.startswith(b + '.') else load(f)
    sys.argv = ['judge', a, b, *lights]
    out = io.StringIO()
    with contextlib.redirect_stdout(out): judge.main()
    print(f'planted {100 * error:+.0f}%: {out.getvalue().splitlines()[-1]}')
