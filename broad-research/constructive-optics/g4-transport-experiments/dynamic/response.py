"""Fixed-discretization oracles. Requires numpy + scipy. Paths are scratch only."""

import sys, json
from pathlib import Path
import numpy as np
from scipy.sparse import csr_matrix

base = Path(sys.argv[1])


class Graph:
    def __init__(self, tag):
        self.tag = tag
        self.info = json.loads((base / f"{tag}.json").read_text())
        self.keys = self.info["keys"]
        self.area = self.read("area")[:, None]
        self.rho = self.read("rho").reshape(-1, 3)
        self.row, self.col = (self.read(k, np.int32) for k in ["row", "col"])
        self.rows = np.repeat(np.arange(len(self.keys)), np.diff(self.row))
        self.val = self.rho[self.rows] * self.read("value").reshape(-1, 3)
        self.K = [
            csr_matrix((v, self.col, self.row), shape=(len(self.keys),) * 2)
            for v in self.val.T
        ]
        self.w = np.ones_like(self.rho)
        for _ in range(63):
            self.w = 1 + self.step(self.w)
        self.q = np.max(self.step(self.w) / self.w)
        print(tag, len(self.keys), len(self.col), "q", self.q)
        assert self.q < 1 and np.min(self.val) >= 0

    def read(self, k, dtype=np.float64):
        return np.fromfile(base / f"{self.tag}-{k}.bin", dtype)

    def rhs(self, key):
        return self.read(key).reshape(-1, 3) * self.rho

    def step(self, x):
        return np.stack([k @ v for k, v in zip(self.K, x.T)], axis=1)

    def bound(self, b, x):
        return (
            np.max(abs(b + self.step(x) - x) / self.w)
            * self.w.max()
            / (1 - self.q)
            / max(np.max(abs(x)), np.max(abs(b)), 1e-30)
        )

    def norm(self, x, ref):
        return np.sqrt(np.sum(self.area * x * x) / np.sum(self.area * ref * ref))

    def exact(self, b):
        x = b
        for i in range(150):
            y = b + self.step(x)
            if np.max(abs(y - x)) < max(1e-30, np.max(abs(b))) * 1e-14:
                assert self.bound(b, y) < 1e-12
                return y
            x = y
        raise ValueError("no convergence")


def errors(g, b, x, y):
    return np.array(
        [g.norm(x - y, y - b), np.max(abs(x - y)) / np.max(abs(y - b)), g.bound(b, x)]
    )


def report(k, err):
    print(k, " ".join(f"{v:.6g}" for v in np.max(err, axis=0)))


def replay(g, label, old, series):
    print(label, "max relative indirect L2(area), indirect Linf, bound / B peak")
    for m in [0, 1, 2, 4, 8, 12, "cert", "EMA"]:
        j = old
        errs = []
        depths = []
        for b, y in series:
            x = b + j
            if m == "cert":
                for i in range(128):
                    if g.bound(b, x) <= 1e-3:
                        break
                    x = b + g.step(x)
                depths.append(i)
            elif m == "EMA":
                x = b + 0.9 * j + 0.1 * (y - b)
            else:
                for _ in range(m):
                    x = b + g.step(x)
            j = x - b
            errs.append(errors(g, b, x, y))
        report(m, errs)
        if depths:
            print("products to bound (checks excluded)", depths)


def changes(a, old, name):
    g = Graph(name)
    find = {key: i for i, key in enumerate(a.keys)}
    ix = np.array([find.get(k, -1) for k in g.keys])
    mask = ix >= 0
    P = csr_matrix(
        (np.ones(mask.sum()), (np.where(mask)[0], ix[mask])), shape=(len(ix), len(find))
    )
    delta = [(k - P @ l @ P.T) for k, l in zip(g.K, a.K)]
    change = np.maximum.reduce([np.asarray(abs(d).sum(axis=1)).ravel() for d in delta])
    b = g.rhs("all")
    y = g.exact(b)
    print(
        "unmatched, K rows L1 >1e-10, b changed >1e-10, B changed >1e-10",
        (~mask).sum(),
        (change > 1e-10).sum(),
        np.any(abs(b - P @ a.rhs("all")) > 1e-10, axis=1).sum(),
        np.any(abs(y - P @ old) > 1e-10, axis=1).sum(),
    )
    j = P @ (old - a.rhs("all"))
    replay(g, name, j, [(b, y)])
    save(name + "-warm", b + j)
    save(name + "-exact", y)
    assert g.bound(b, g.read("sol").reshape(-1, 3)) <= 0.00101


def save(key, x):
    np.asarray(x, dtype=np.float64).tofile(base / (key + ".bin"))


def angular(g):
    rows = g.read("sky").reshape(-1, 7)
    ix = rows[:, 0].astype(int)
    dirs = rows[:, 1:4]

    def integrate(v):
        return (
            np.stack(
                [
                    np.bincount(ix, v * col, minlength=len(g.keys))
                    for col in rows[:, 4:].T
                ],
                axis=1,
            )
            * g.rho
        )

    u = dirs[np.argmax(rows[:, 4])]
    b = integrate(1 + 0.8 * (dirs @ u))
    combined = integrate(1) + sum(0.8 * u[i] * integrate(dirs[:, i]) for i in range(3))
    exact = g.exact(b)
    lin = g.exact(integrate(1)) + sum(
        0.8 * u[i] * g.exact(integrate(dirs[:, i])) for i in range(3)
    )
    print(
        "escape count, linear sky relative b and B errors",
        len(ix),
        g.norm(combined - b, b),
        g.norm(lin - exact, exact),
    )
    lat = np.arcsin(dirs[:, 1])
    lon = np.arctan2(dirs[:, 0], dirs[:, 2])
    for deg in (10, 2):

        def disk(d):
            return (d @ u > np.cos(np.deg2rad(deg))).astype(float)

        bb = integrate(disk(dirs))
        yy = g.exact(bb)
        for n in (8, 32, 128):
            a, p = ((np.floor(x * n / np.pi) + 0.5) * np.pi / n for x in (lat, lon))
            z = integrate(
                disk(
                    np.stack(
                        [np.sin(p) * np.cos(a), np.sin(a), np.cos(p) * np.cos(a)],
                        axis=1,
                    )
                )
            )
            print(
                "cap degrees, bins(lat), samples in cap, rel b, J",
                deg,
                n,
                int(disk(dirs).sum()),
                "%.6g %.6g"
                % (g.norm(z - bb, bb), g.norm(g.exact(z) - z - (yy - bb), yy - bb)),
            )


def hierarchy(g, states):
    pos = np.asarray(g.info["pos"])
    normal = np.round(g.info["normals"], 4)
    ids = [key.rsplit("|", 1)[0] for key in g.keys]
    # Optimistic single-level far compression. Keep distinct parent surfaces and normal.
    for size in [1, 2, 4]:
        bins = {}
        c = np.array(
            [
                bins.setdefault((s, *n, *p), len(bins))
                for s, n, p in zip(ids, normal, np.floor(pos / size))
            ]
        )
        G = csr_matrix((np.ones(len(c)), (np.arange(len(c)), c)))
        far = np.linalg.norm(pos[g.rows] - pos[g.col], axis=1) > size * 2
        A = G.T @ g.area
        C = [csr_matrix((v * far, g.col, g.row), shape=g.K[0].shape) for v in g.val.T]
        F = [m @ G for m in C]
        print(
            "tile, far nnz, compressed, original, worst 1 product relative J error",
            size,
            far.sum(),
            F[0].nnz,
            len(g.col),
            end=" ",
        )

        def err(b, y):
            coarse = (G.T @ (g.area * y)) / A
            diff = np.stack(
                [f @ z - m @ x for f, m, z, x in zip(F, C, coarse.T, y.T)], axis=1
            )
            return g.norm(diff, y - b)

        print(max(err(*pair) for pair in states))


if __name__ == "__main__":
    g = Graph("still")
    bs = [g.rhs("lamp" + str(i)) for i in range(13)] + [g.rhs("jump")]
    ys = [g.exact(b) for b in bs]
    series = list(zip(bs, ys))
    replay(g, "continuous 12 steps", ys[0] - bs[0], series[1:13])
    replay(g, "jump", ys[12] - bs[12], series[-1:])
    replay(g, "cold", np.zeros_like(bs[0]), [(g.rhs("all"), g.exact(g.rhs("all")))])
    errs = []
    for i in range(1, 12):
        lo = i // 4 * 4
        t = (i - lo) / 4
        approx = (ys[lo] - bs[lo]) * (1 - t) + (ys[lo + 4] - bs[lo + 4]) * t
        errs.append(errors(g, bs[i], bs[i] + approx, ys[i]))
    report("4 lamp knots interpolation", errs)
    print(
        "gain superposition relative error",
        g.norm(
            ys[0] + 0.37 * ys[6] - g.exact(bs[0] + 0.37 * bs[6]), ys[0] + 0.37 * ys[6]
        ),
    )
    save("warm", ys[6] - bs[6])
    save("lamp7-exact", ys[7])
    full = g.exact(g.rhs("all"))
    for name in ("bench", "glass"):
        changes(g, full, name)
    angular(g)
    hierarchy(g, series)
