#!/usr/bin/env python3
"""L0 independent reference: offline, Python standard library only.

Reads an `l0-evaluated-world@2` export (JSON header + FP32 triangle sidecar) and
answers its admitted optical queries without any Biskiq, three.js, Mitsuba or
BVH-library code: cosine-weighted hemisphere rays from each footprint point, an
own median-split BVH and Moller-Trumbore intersection. The audit, admission,
predeclared uncertainty targets and the reading contract come from the shared
reference boundary (`l0_common.py`).

Writes `reference-python.json` (l0-reference-artifact@1). Exit status 0 only if
the audit is clean and every closed-form control agrees with the estimate.

    python3 -I l0_reference.py EXPORT.json --out DIR [--rays 1024] [--max-rays 65536] [--seeds 11,23,37,51]
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from l0_common import (ORIGIN_OFFSET, World, arguments, cross, dot, norm, run,  # noqa: E402
                       sky_radiance, sub)


# ---------------------------------------------------------------- BVH

class Node:
    __slots__ = ('lo', 'hi', 'left', 'right', 'items')


def build(tris, items, depth=0):
    node = Node()
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for i in items:
        for p in tris[i][:3]:
            for k in range(3):
                lo[k] = min(lo[k], p[k])
                hi[k] = max(hi[k], p[k])
    node.lo, node.hi = lo, hi
    if len(items) <= 4 or depth > 40:
        node.left = node.right = None
        node.items = items
        return node
    axis = max(range(3), key=lambda k: hi[k] - lo[k])
    items = sorted(items, key=lambda i: sum(p[axis] for p in tris[i][:3]))
    mid = len(items) // 2
    node.items = None
    node.left = build(tris, items[:mid], depth + 1)
    node.right = build(tris, items[mid:], depth + 1)
    return node


def slab(node, o, inv):
    tmin, tmax = 0.0, math.inf
    for k in range(3):
        t1 = (node.lo[k] - o[k]) * inv[k]
        t2 = (node.hi[k] - o[k]) * inv[k]
        if t1 > t2:
            t1, t2 = t2, t1
        tmin = max(tmin, t1)
        tmax = min(tmax, t2)
        if tmin > tmax:
            return False
    return True


def hits(tri, o, d):
    a, e1, e2 = tri[0], tri[3], tri[4]
    p = cross(d, e2)
    det = dot(e1, p)
    if abs(det) < 1e-12:
        return False
    inv = 1.0 / det
    s = sub(o, a)
    u = dot(s, p) * inv
    if u < 0.0 or u > 1.0:
        return False
    q = cross(s, e1)
    v = dot(d, q) * inv
    if v < 0.0 or u + v > 1.0:
        return False
    return dot(e2, q) * inv > 1e-7


def occluded(root, tris, o, d):
    inv = tuple(1.0 / c if c != 0 else math.copysign(1e30, c) for c in d)
    stack = [root]
    while stack:
        node = stack.pop()
        if not slab(node, o, inv):
            continue
        if node.items is not None:
            for i in node.items:
                if hits(tris[i], o, d):
                    return True
        else:
            stack.append(node.left)
            stack.append(node.right)
    return False


# ---------------------------------------------------------------- estimator

def basis(n):
    helper = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
    t = norm(cross(helper, n))
    return t, cross(n, t)


def main():
    args = arguments(__doc__, 'python')
    world = World(args.export)
    root = build(world.tris, list(range(len(world.tris))))

    def make_sampler(query, points, sources):
        side = tuple(query['side'])
        t, b = basis(side)
        outgoing = query['quantity'] == 'outgoing-radiance'

        def sample(seed, rays, index):
            rng = random.Random(f"{seed}:{query['id']}:{index}:{rays}")
            p = points[index]
            o = tuple(p[k] + ORIGIN_OFFSET * side[k] for k in range(3))
            acc = [0.0, 0.0, 0.0]
            for _ in range(rays):
                u1, u2 = rng.random(), rng.random()
                r, phi = math.sqrt(u1), 2 * math.pi * u2
                x, y, z = r * math.cos(phi), r * math.sin(phi), math.sqrt(max(0.0, 1 - u1))
                d = tuple(x * t[k] + y * b[k] + z * side[k] for k in range(3))
                if occluded(root, world.tris, o, d):
                    continue
                radiance = sky_radiance(sources, d)
                for k in range(3):
                    acc[k] += radiance[k]
            # cosine pdf cos/pi: E = pi * mean(L)
            e = [math.pi * acc[k] / rays for k in range(3)]
            return [query['albedo'][k] * e[k] / math.pi for k in range(3)] if outgoing else e

        return sample

    meta = {'name': 'cosine-hemisphere-rays-own-bvh', 'version': 'l0_reference.py@2', 'deterministic': False,
            'notes': ['Moller-Trumbore, median-split BVH, Python random (Mersenne Twister) per seed, point and ray count',
                      f'origin offset {ORIGIN_OFFSET} m along the receiving side',
                      'outgoing radiance = declared albedo x E / pi (Lambert)']}
    return run(world, args, 'l0-python-reference', meta, make_sampler,
               environment={'python': sys.version.split()[0], 'dependencies': 'standard library only'})


if __name__ == '__main__':
    sys.exit(main())
