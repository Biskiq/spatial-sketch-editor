"""Today's rule and the alternatives it is compared with."""
import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import splu
from lightfield import Table, UNIT, ONE
from scene import DEPTH, SEAM, SIDE, morton

BASE = 3                       # cells of 12.5 cm
SHRINK = (1 + 16384 / 1000) ** (-1 / 6)


def unmorton(code):
    def pack(v):
        v = v.astype(np.uint64) & np.uint64(0x5555555555555555)
        for s, m in ((1, 0x3333333333333333), (2, 0x0F0F0F0F0F0F0F0F), (4, 0x00FF00FF00FF00FF),
                     (8, 0x0000FFFF0000FFFF), (16, 0x00000000FFFFFFFF)):
            v = (v | (v >> np.uint64(s))) & np.uint64(m)
        return v.astype(np.int64)
    return pack(code), pack(code.astype(np.uint64) >> np.uint64(1))


def today_split(pilot, half_paths, final_paths, cells=None):
    """The rule of the brief as the engine applies it: two halves, four deposits in each, best pruned tree."""
    cells = np.arange(SIDE * SIDE << (2 * BASE)) if cells is None else cells
    levels, code = [], cells
    count = Table(pilot.key, np.ones_like(pilot.key), pilot.half, 2)
    for level in range(BASE, DEPTH):
        kids = (code[:, None] * 4 + np.arange(4)).ravel()
        e, sq = pilot.block(level + 1, kids)
        hits = count.block(level, code)[0].min(0) >= 4
        a = 4.0 ** -(level + 1)
        m = e.astype(float).reshape(2, -1, 4) / half_paths
        second = sq.astype(float).reshape(2, -1, 4).sum(0) * 65536.0 / (2 * half_paths)
        var = np.maximum(second - m.mean(0) ** 2, 0)
        whole = np.maximum(second.sum(1) - m.sum(2).mean(0) ** 2, 0)
        removed = (m[0] * m[1]).sum(1) / a - m[0].sum(1) * m[1].sum(1) / (4 * a)
        doubt = np.sqrt(((var / half_paths / a) ** 2).sum(1))
        added = (var.sum(1) / a - whole / (4 * a)) / final_paths
        levels.append((level, code, hits, removed - doubt - added))
        code = (code[hits][:, None] * 4 + np.arange(4)).ravel()
    value_below, splits = None, []
    for level, code, hits, gain in reversed(levels):
        value = np.where(hits, gain, 0.0)
        if value_below is not None:
            value[hits] += value_below.reshape(-1, 4).sum(1)
        split = hits & (value > 0)
        value_below = np.where(split, value, 0)
        splits.append((level, code, split))
    leaf_level, leaf_code, open_ = [], [], cells
    for level, code, split in reversed(splits):
        at = np.searchsorted(code, open_)
        s = split[at]
        leaf_level.append(np.full((~s).sum(), level)), leaf_code.append(open_[~s])
        open_ = (open_[s][:, None] * 4 + np.arange(4)).ravel()
    leaf_level.append(np.full(len(open_), DEPTH)), leaf_code.append(open_)
    return sort_leaves(np.concatenate(leaf_level), np.concatenate(leaf_code))


def sort_leaves(level, code):
    order = np.argsort(code << (2 * (DEPTH - level)), kind='stable')
    return level[order], code[order]


def neighbours(level, code):
    """For every leaf and side: the leaf that covers the equal-sized block beside it (or -1), and its level."""
    start = code << (2 * (DEPTH - level))
    ix, iy = unmorton(code)
    n = SIDE << level
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        jx, jy = ix + dx, iy + dy
        ok = (jx >= 0) & (jy >= 0) & (jx < n) & (jy < n)
        seam = (SEAM * (1 << level)).astype(np.int64)
        ok &= ~(((ix < seam) & (jx >= seam)) | ((ix >= seam) & (jx < seam)))       # another surface
        want = morton(np.where(ok, jx, 0), np.where(ok, jy, 0)) << (2 * (DEPTH - level))
        j = np.searchsorted(start, want, side='right') - 1
        ok &= (j >= 0) & (want >> (2 * (DEPTH - level[j])) == code[j])                # there is a leaf at all
        yield np.where(ok, j, -1)


def balance(level, code):
    """The least refinement in which leaves that share an edge differ by one level at most."""
    while True:
        coarse = np.zeros(len(code), bool)
        for j in neighbours(level, code):
            bad = (j >= 0) & (level[j] < level - 1)
            coarse[j[bad]] = True
        if not coarse.any():
            return level, code
        kids = (code[coarse][:, None] * 4 + np.arange(4)).ravel()
        level, code = sort_leaves(np.concatenate([level[~coarse], np.repeat(level[coarse] + 1, 4)]),
                                  np.concatenate([code[~coarse], kids]))


def conductance(level, code, factor=SHRINK ** 2):
    """Symmetric couplings g_ab = (r_a^2 + r_b^2)/16 * edge / (d_a + d_b), as in the engine."""
    side = 2.0 ** -level
    rows, cols, g = [], [], []
    me = np.arange(len(code))
    for j in neighbours(level, code):
        # Seen from the finer side, or once from equals.
        use = (j >= 0) & ((level[j] < level) | ((level[j] == level) & (j > me)))
        a, b = me[use], j[use]
        reach = np.minimum(side[a], side[b])            # never more than twice the finer cell
        rb = np.minimum(side[b], 2 * reach)
        rows.append(a), cols.append(b)
        g.append(factor * (reach ** 2 + rb ** 2) / 16 * side[a] / ((side[a] + side[b]) / 2))
    a, b, g = map(np.concatenate, (rows, cols, g))
    n = len(code)
    w = sp.coo_matrix((g, (a, b)), (n, n))
    w = (w + w.T).tocsr()
    return sp.diags(np.asarray(w.sum(1)).ravel()) - w, side ** 2


def implicit(level, code, x):
    """Four steps (M + L/4) x' = M x. x: [replicates, cells]."""
    lap, area = conductance(level, code)
    solve = splu((sp.diags(area) + lap / 4).tocsc())
    for _ in range(4):
        x = solve.solve((x * area).T).T
    return x


def explicit(level, code, x, steps=1):
    """x' = x - L x / area: flows across edges, so conservative; nonnegative while the outflow stays below 1."""
    lap, area = conductance(level, code)
    lap = lap / steps
    assert (lap.diagonal() / area).max() <= 1
    for _ in range(steps):
        x = x - (lap @ x.T).T / area
    return x
