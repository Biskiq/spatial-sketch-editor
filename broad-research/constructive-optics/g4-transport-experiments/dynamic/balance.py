"""Where does a small edit stop being local? Expose the factors of production K."""

from response import Graph, np, csr_matrix
from scipy.sparse.csgraph import connected_components


def factors(g, c):
    def read(key):
        return g.read(key + str(c))

    def mat(key):
        return csr_matrix(
            (read(key)[: len(g.col)], g.col, g.row), shape=(len(g.keys),) * 2
        )

    return mat("own"), mat("mean"), read("available"), read("scale"), read("clamp")


def support(g):
    _, S, a, v, guard = factors(g, 0)
    active = (S.data > 0) & (a[g.rows] > 0) & (a[g.col] > 0)
    count = np.bincount(g.rows[active], minlength=len(a))
    forced = active & (count[g.rows] == 1)
    demand = np.bincount(g.col[forced], weights=a[g.rows[forced]], minlength=len(a))
    q = np.argmax(demand - a)
    conflict = demand > a + 1e-12
    print(
        g.tag,
        "capacity violations",
        conflict.sum(),
        "worst neighbor, needed, available",
        q,
        demand[q],
        a[q],
    )
    print("positive scale min max", v[v > 0].min(), v.max())
    H = csr_matrix((S.data[active], (g.rows[active], g.col[active])), shape=S.shape)
    _, labels = connected_components(H)
    sizes = np.bincount(labels)
    print(
        "largest conflicting component",
        max(sizes[labels[conflict]]),
        "largest overall",
        sizes.max(),
    )
    # Exclude zero-mass rows, but preserve their full contributions in the production control.
    main = labels == np.argmax(sizes)
    v = np.where(a > 0, 1.0, 0.0)
    print(
        "parallel balance iterations until max relative scale change <1e-12 on main",
        end=" ",
    )
    for k in range(1, 501):
        m = v * (H @ v)
        t = np.sqrt(np.divide(a, m, out=np.ones_like(a), where=m > 0))
        v *= t
        if abs(t[main] - 1).max() < 1e-12:
            print(k)
            break
    else:
        print(">500")
    return main


def delta(g, P):
    main = support(g)
    changes = np.zeros((len(g.keys), 3))
    errs = []
    large = []
    acc = []
    for c in range(3):
        lhs, S, a, s, guard = factors(g, c)
        lhs0, S0, _, s0, _ = factors(still, c)
        for i, (now, old) in enumerate([(lhs, lhs0), (S, S0), (g.K[c], still.K[c])]):
            diff = abs(now - P @ old @ P.T)
            changes[:, i] = np.maximum(
                changes[:, i], np.asarray(diff.sum(axis=1)).ravel()
            )

        def make(v, clamp):
            i, j = g.rows, g.col
            return (
                S.data
                * v[i]
                * v[j]
                * np.minimum(1, np.minimum(clamp[i], clamp[j]))
                * g.rho[i, c]
                / g.area[i, 0]
            )

        assert np.max(abs(make(s, guard) - g.val[:, c])) < 1e-12
        # Simultaneous, guard after each chosen depth. Compare packed K against production.
        for initial in (np.ones_like(s), P @ s0):
            v = initial.copy()
            v[(v == 0) & (a > 0)] = 1
            v[a == 0] = 0
            curve = []
            core = []
            for k in range(501):
                m = v * (S @ v)
                t = np.divide(a, m, out=np.ones_like(a), where=m > 0)
                if k in [0, 2, 8, 16, 32, 64, 128, 500]:
                    d = abs(make(v, t) - g.val[:, c])
                    rowerr = np.bincount(g.rows, weights=d, minlength=len(v))
                    curve.append(rowerr.max())
                    core.append(rowerr[main].max())
                if k == 500:
                    break
                v *= np.sqrt(t)
            errs.append(curve)
            large.append(core)
        # Two-step iteration on log scale. Measure only on the largest component.
        # Never apply this across infeasible components or use this as a stopping proof.
        ids = np.where(main)[0]
        A = S[ids][:, ids]
        old = P @ s0
        trial = []
        for init in (np.ones_like(a), np.where(old > 0, old, 1.0)):
            z = np.log(init[ids])
            prior = z.copy()
            curve = []
            for k in range(129):
                u = np.exp(z)
                m = u * (A @ u)
                if k in [0, 2, 8, 16, 32, 64, 128]:
                    vb = s.copy()
                    vb[ids] = u
                    cl = guard.copy()
                    cl[ids] = a[ids] / m
                    d = abs(make(vb, cl) - g.val[:, c])
                    curve.append(
                        np.bincount(g.rows, weights=d, minlength=len(vb))[main].max()
                    )
                prior, z = z, z + np.log(a[ids] / m) + 0.5 * (z - prior)
            trial.append(curve)
        acc.append(trial)
    print("log momentum max row L1 on largest component @0/2/8/16/32/64/128")
    for label, cost in zip(("unit", "reuse"), np.max(acc, axis=0)):
        print(label, *(f"{v:.4g}" for v in cost))
    print(
        g.tag,
        "directed paired balanced (row difference >1e-10), balanced >1e-2",
        *(changes > 1e-10).sum(axis=0),
        (changes[:, 2] > 0.01).sum(),
    )
    for label, curve in zip(
        ["unit", "reuse"], np.max(np.array(errs).reshape(3, 2, -1), axis=0)
    ):
        print(
            label, "max K row L1 @0/2/8/16/32/64/128/500", *(f"{v:.4g}" for v in curve)
        )
    print(
        "reused max K error in largest component",
        *(f"{v:.4g}" for v in np.max(np.array(large)[1::2], axis=0)),
    )


still = Graph("still")
support(still)
ix = {k: i for i, k in enumerate(still.keys)}
for tag in ("bench", "glass"):
    g = Graph(tag)
    j = np.array([ix.get(k, -1) for k in g.keys])
    row = np.where(j >= 0)[0]
    delta(g, csr_matrix((np.ones(len(row)), (row, j[row])), shape=(len(j), len(ix))))
