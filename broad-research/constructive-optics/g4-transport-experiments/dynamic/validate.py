import base64
from response import Graph, np, json, base
from collections import defaultdict

g = Graph("still")
rows = defaultdict(list)
for r in json.loads((base / "results.json").read_text())["records"]:
    k = r["frame"]
    x = (
        np.frombuffer(base64.b64decode(r["values"]), np.float32)
        .astype(float)
        .reshape(2, -1, 4)
    )
    b = g.rhs("jump" if k == 13 else "lamp" + str(k))
    y = g.exact(b)
    got = x[0, :, :3]
    indirect = x[1, :, :3] - got
    worst = np.max(np.abs(got - b), axis=1)
    flagged = x[0, :, 3] > 0
    key = (r["rays"], r["depth"], "jump" if k == 13 else "smooth")
    rows[key].append(
        [
            flagged.sum(),
            x[0, :, 3].sum(),
            (worst > 1e-5 * b.max()).sum(),
            g.norm(got - b, b),
            worst.max() / b.max(),
            g.norm(indirect - (y - b), y - b),
            abs(indirect - (y - b)).max() / abs(y - b).max(),
            g.bound(b, x[1, :, :3]),
        ]
    )
print(
    "samples products edit | max flagged_patches flagged_rays b_errors>1e-5_peak rel_b_L2 rel_b_max rel_J_L2 rel_J_max bound/peak"
)
for key, values in rows.items():
    print(*key, "|", " ".join("%.6g" % v for v in np.max(values, axis=0)))
