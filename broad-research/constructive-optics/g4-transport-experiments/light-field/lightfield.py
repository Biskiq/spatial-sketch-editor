"""The proposed scheme: a table of deposits in integers, and everything else a pure function of it.

Vocabulary. A block is a dyadic square: level 0 is a page of 1 m, level 3 a cell of 12.5 cm, level 8 one of
3.9 mm. A block that splits passes a share `lam` (0..256) of the difference between its children on to them:

    light(child) = light(block) + lam/256 * (raw(child) - raw(block))         with lam falling from page to leaf,

which is the same as a mean of block averages with weights >= 0. So the light is nonnegative, its total is that
of the page, and it is linear in the paths once `lam` is chosen. `lam` for replicates 0-3 is chosen from
replicates 4-7, and the other way round.
"""
import numpy as np
from scene import DEPTH, UNIT

ONE = 256
LEAST_HITS = 4.0      # fewer effective deposits cannot justify a split
CAUTION = 1.0         # standard errors taken off the measured structure
SWAP = ((4, 5, 6, 7), (0, 1, 2, 3))     # group g is chosen from these replicates ...
SWAP_OF = np.repeat((0, 1), 4)          # ... and replicate r is read through group SWAP_OF[r]


class Table:
    """Deposits sorted by cell, with running integer sums: any block's sum is one difference.

    `path` names the path of each deposit when a path can leave several. What counts as noise is the square of all that one
    path leaves in a block, so the squares then differ from level to level: two deposits of a path count together in every
    block that holds both. They stay integers that are added and subtracted path by path.
    """

    def __init__(self, key, weight, replicate, replicates=8, path=None):
        ok = key >= 0
        key, weight, replicate = key[ok], weight[ok], replicate[ok]
        order = np.argsort(key, kind='stable')
        self.key, weight, replicate = key[order], weight[order], replicate[order]
        self.sum = self._running(weight, replicate, replicates, np.int64)
        squares = lambda w: (w.astype(np.uint64) ** 2) >> np.uint64(16)
        if path is None:
            self.square = [self._running(squares(weight), replicate, replicates, np.uint64)] * (DEPTH + 1)
            return
        path, self.square = path[ok][order], []
        for level in range(DEPTH + 1):
            block = self.key >> (2 * (DEPTH - level))
            by = np.lexsort((path, block))
            first = np.r_[True, (np.diff(block[by]) != 0) | (np.diff(path[by]) != 0)][:len(by)]
            together = np.zeros(len(by), np.int64)
            together[by[first]] = np.add.reduceat(weight[by], np.flatnonzero(first)) if len(by) else 0
            self.square.append(self._running(squares(together), replicate, replicates, np.uint64))

    @staticmethod
    def _running(value, replicate, replicates, kind):
        out = np.zeros((replicates, len(value) + 1), kind)
        for r in range(replicates):
            np.cumsum(np.where(replicate == r, value, kind(0)), out=out[r, 1:])
        return out

    def block(self, level, code):
        shift, square = 2 * (DEPTH - level), self.square[level]
        lo, hi = np.searchsorted(self.key, code << shift), np.searchsorted(self.key, (code + 1) << shift)
        return self.sum[:, hi] - self.sum[:, lo], square[:, hi] - square[:, lo]


def structure(e, sq, sq_all, paths, final_paths, level):
    """Signal and noise of the four children of each block, per page area. e, sq: [blocks, 4]; sq_all: [blocks].

    signal = |difference|^2 - its own noise (unbiased), noise = what splitting adds at `final_paths`.
    """
    a = e.dtype.type(4.0 ** -(level + 1))
    m = e / paths
    var = np.maximum(sq * 65536.0 / paths - m * m, 0) / paths        # variance of each child's mean
    whole = m.sum(1)
    noise = var.sum(1) / a - np.maximum(sq_all * 65536.0 / paths - whole ** 2, 0) / paths / (4 * a)
    signal = (m * m).sum(1) / a - whole ** 2 / (4 * a) - noise
    spread = np.sqrt(2 * (var ** 2).sum(1)) / a
    hits = e.sum(1) ** 2 / np.maximum(sq_all * 65536.0, 1.0)
    return signal, noise * paths / final_paths, spread, hits


def choose(table, pages, groups, paths_per_replicate, final_paths, *, rule='split', caution=CAUTION, base=0, price=0.0, real=np.float64):
    """The shares `lam` of every block, for every group. A function of the sums below a page, and of nothing else.

    rule 'split': the best pruned tree, all or nothing. 'shrink': the best share for every block.
    'both': the pruned tree, and inside it the best share.
    """
    soft = rule == 'shrink'
    levels, code = [], np.sort(pages)
    for level in range(DEPTH):
        kids = (code[:, None] * 4 + np.arange(4)).ravel()
        e, sq = table.block(level + 1, kids)
        whole = table.block(level, code)[1]
        lam, gain, signal, noise = (np.zeros((len(groups), len(code))) for _ in range(4))
        deep = np.zeros(len(code), bool)
        for g, members in enumerate(groups):
            eg = e[list(members)].sum(0).astype(real).reshape(-1, 4)
            sg = sq[list(members)].sum(0).astype(real).reshape(-1, 4)
            c, v, spread, hits = structure(eg, sg, whole[list(members)].sum(0).astype(real), real(len(members) * paths_per_replicate), real(final_paths), level)
            enough = hits >= LEAST_HITS
            deep |= enough
            b = np.where(enough, np.maximum(c - caution * spread, 0), 0)
            signal[g], noise[g] = np.where(enough, np.maximum(c, 0), 0) if rule == 'both' else b, v
            if soft:
                lam[g] = np.where(b > 0, b / np.maximum(b + v, 1e-300), 0)
                gain[g] = lam[g] * b
            else:
                gain[g] = np.where(enough, c - caution * spread - v - 3 * price * UNIT ** 2, -np.inf)
        if level < base:
            deep[:] = True
        levels.append(dict(level=level, code=code, deep=deep, lam=lam, gain=gain, signal=signal, noise=noise))
        code = (code[deep][:, None] * 4 + np.arange(4)).ravel()
    # From the leaves up: a block carries at least the share of its children if they gain more than it costs.
    below = None
    for at in reversed(levels):
        deep, k = at['deep'], len(groups)
        most, total = np.zeros_like(at['lam']), np.zeros_like(at['lam'])
        if below is not None and deep.any():
            most[:, deep] = below['lam'].reshape(k, -1, 4).max(2)
            total[:, deep] = below['value'].reshape(k, -1, 4).sum(2)
        if soft:
            loss = lambda x: (1 - x) ** 2 * at['signal'] + x * x * at['noise']
            raised = (most > at['lam']) & (loss(most) - loss(at['lam']) < total)
            at['value'] = np.where(raised, at['signal'] - loss(most), at['gain']) + np.where(raised | (most <= at['lam']), total, 0)
            at['lam'] = np.where(raised, most, at['lam'])
        else:
            value = at['gain'] + total
            at['lam'] = (value > 0).astype(float)
            at['value'] = np.maximum(value, 0)
            if rule == 'both':
                best = at['signal'] / np.maximum(at['signal'] + at['noise'], 1e-300)
                at['lam'] = np.where(value > 0, np.maximum(best, most), 0)
        if at['level'] < base:
            at['lam'][:] = 1.0
        below = at
    above = None
    for at in levels:                                # and from the page down: never more than the block above
        lam = np.floor(at['lam'] * ONE).astype(np.int64)
        if above is not None:
            lam = np.minimum(lam, np.repeat(above, 4, axis=1))
        at['share'] = lam
        above = lam[:, at['deep']]
    return levels


def light(levels, table, group_of, truth=None):
    """Leaves (level, code) and the light of each replicate on them, in exact integers per page area.

    With `truth`, also the true light seen through the same choice: what the estimate should have on average.
    """
    replicates = len(group_of)
    out = []
    code = levels[0]['code']
    done = np.zeros((replicates, len(code)), np.int64)
    before = np.full((replicates, len(code)), ONE, np.int64)
    aim = np.zeros((replicates, len(code)))
    for level in range(DEPTH + 1):
        raw = table.block(level, code)[0]
        assert raw.size == 0 or raw.max() < 1 << (54 - 2 * level), 'would not fit 64 bits'
        raw = raw << (2 * level)
        real = None if truth is None else truth[level][code] * 4.0 ** level
        if level < DEPTH:
            at = levels[level]
            here = np.searchsorted(at['code'], code)
            share = at['share'][:, here]
            split = at['deep'][here] & (share > 0).any(0)
            share = share[group_of]
        else:
            split, share = np.zeros(len(code), bool), np.zeros_like(before)
        leaf = ~split
        goal = None if truth is None else ((aim + before * real)[:, leaf] / ONE).mean(0)
        out.append((np.full(leaf.sum(), level), code[leaf], (done + before * raw)[:, leaf], goal))
        step = before - share
        done = np.repeat((done + step * raw)[:, split], 4, axis=1)
        if truth is not None:
            aim = np.repeat((aim + step * real)[:, split], 4, axis=1)
        before = np.repeat(share[:, split], 4, axis=1)
        code = (code[split][:, None] * 4 + np.arange(4)).ravel()
    level, code = np.concatenate([o[0] for o in out]), np.concatenate([o[1] for o in out])
    value = np.concatenate([o[2] for o in out], axis=1)
    goal = None if truth is None else np.concatenate([o[3] for o in out])
    order = np.argsort(code << (2 * (DEPTH - level)), kind='stable')
    return level[order], code[order], value[:, order], None if goal is None else goal[order]


def density(value, paths_per_replicate):
    """Integers to power per square metre, for each replicate."""
    return value / (ONE * UNIT * paths_per_replicate)


def standard_error(value):
    """Of the mean of 8 replicates, from exact integers; the only rounding is in the last few operations."""
    r = value.shape[0]
    d = (r * value - value.sum(0)).astype(np.float64)
    return np.sqrt((d * d).sum(0) / (r ** 3 * (r - 1)))
