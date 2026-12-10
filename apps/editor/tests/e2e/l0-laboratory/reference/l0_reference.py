#!/usr/bin/env python3
"""L0 independent reference: offline, Python standard library only.

Reads an `l0-evaluated-world@1` export (JSON header + FP32 triangle sidecar) and
answers its optical queries without any Biskiq, three.js or BVH-library code:

* an independent geometric audit against the fixture's hand-declared control
  boxes (bounds, receivers on a correctly wound receiving surface, handedness,
  source-table identities);
* a high-sample sky-direct estimator: cosine-weighted hemisphere rays from each
  footprint point, an own median-split BVH and Moller-Trumbore intersection,
  >= 4 independent seeds and a Student-t 95% half-width of the footprint mean;
* the fixture's closed-form expectations, checked against the estimate.

Writes `reference-readings.json` (l0-optical-reading@1 records), `audit.json`
and `reference-points.json`. Exit status 0 only if the audit is clean and every
closed-form control agrees with the estimate within the LF5 band.

    python3 -I l0_reference.py EXPORT.json --out DIR [--rays 1024] [--seeds 11,23,37,51]
"""
import argparse
import json
import math
import os
import random
import struct
import sys
import time

READING_VERSION = 'l0-optical-reading@1'
EXPORT_VERSION = 'l0-evaluated-world@1'
FRAME = 'world-m-y-up-right-handed'
MAGIC = b'BQL0F32\0'
T975 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262,
        10: 2.228, 11: 2.201, 15: 2.131, 20: 2.086, 30: 2.042}
ON_SURFACE = 0.005   # metres between a receiver point and its receiving plane
BOUNDS_TOL = 0.001   # metres between exported bounds and the declared control
ORIGIN_OFFSET = 0.001


def t975(df):
    if df <= 0:
        return float('inf')
    keys = sorted(k for k in T975 if k <= df)
    return T975[keys[-1]] if df <= 30 else 1.96


def lum(rgb):
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def cross(a, b): return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def norm(a):
    length = math.sqrt(dot(a, a))
    return (a[0] / length, a[1] / length, a[2] / length) if length > 0 else (0.0, 0.0, 0.0)


def read_raw(path):
    with open(path, 'rb') as f:
        data = f.read()
    if data[:8] != MAGIC:
        raise SystemExit(f'{path}: bad magic')
    (length,) = struct.unpack_from('<I', data, 8)
    header = json.loads(data[12:12 + length].decode('utf-8'))
    count = 1
    for n in header['shape']:
        count *= n
    values = struct.unpack_from(f'<{count}f', data, 12 + length)
    return header, values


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


# ---------------------------------------------------------------- queries

def footprint_points(fp):
    if fp['kind'] == 'point':
        return [tuple(fp['position'])]
    c, u, v, g = fp['center'], fp['u'], fp['v'], fp['grid']
    out = []
    for j in range(g):
        for i in range(g):
            a = (i + 0.5) / g - 0.5
            b = (j + 0.5) / g - 0.5
            out.append(tuple(c[k] + a * u[k] + b * v[k] for k in range(3)))
    return out


def footprint_area(fp):
    if fp['kind'] == 'point':
        return 0.0
    n = cross(fp['u'], fp['v'])
    return math.sqrt(dot(n, n))


def percentile(values, fraction):
    s = sorted(values)
    rank = min(len(s) - 1, max(0, math.ceil(fraction * len(s)) - 1))
    return s[rank]


def basis(n):
    helper = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
    t = norm(cross(helper, n))
    return t, cross(n, t)


def sky_radiance(sources, d):
    total = [0.0, 0.0, 0.0]
    for s in sources:
        if s['kind'] != 'constant-sky':
            raise SystemExit(f"unsupported source kind {s['kind']}")
        if s['ground'] != 'sky' and dot(d, s['up']) < 0:
            continue
        for k in range(3):
            total[k] += s['radiance'][k]
    return total


# ---------------------------------------------------------------- audit

def audit(header, tris, owners):
    issues = []
    if header.get('version') != EXPORT_VERSION:
        issues.append(f"export version {header.get('version')}")
    if header.get('frame') != FRAME or header.get('lengthUnit') != 'm' or header.get('handedness') != 1:
        issues.append('frame, unit or handedness is not the declared World frame')
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for t in tris:
        for p in t[:3]:
            for k in range(3):
                lo[k] = min(lo[k], p[k])
                hi[k] = max(hi[k], p[k])
    boxes = header['control']['boxes']
    clo = [min(b['min'][k] for b in boxes) for k in range(3)]
    chi = [max(b['max'][k] for b in boxes) for k in range(3)]
    bounds_error = max(max(abs(lo[k] - clo[k]), abs(hi[k] - chi[k])) for k in range(3))
    if bounds_error > BOUNDS_TOL:
        issues.append(f'exported bounds {fmt3(lo)}..{fmt3(hi)} differ from the declared control '
                      f'{fmt3(clo)}..{fmt3(chi)} by {bounds_error:.4g} m')
    # Every triangle must lie inside one declared box.
    outside = 0
    for t in tris:
        for p in t[:3]:
            if not any(all(b['min'][k] - BOUNDS_TOL <= p[k] <= b['max'][k] + BOUNDS_TOL for k in range(3)) for b in boxes):
                outside += 1
                break
    if outside:
        issues.append(f'{outside} triangles lie outside every declared control box')
    ids = [s['id'] for s in header['sources']]
    if len(ids) != len(set(ids)):
        issues.append(f'duplicate source identities {ids}')
    return issues, {'bounds': [lo, hi], 'control': [clo, chi], 'boundsError': bounds_error}


def fmt3(v):
    return '(' + ', '.join(f'{x:.3f}' for x in v) + ')'


def receiving_surface(point, side, tris, owners, participants):
    """Nearest correctly wound, declared receiving triangle containing the point."""
    for t, owner in zip(tris, owners):
        n = t[5]
        facing = dot(n, side)
        if abs(facing) < 0.999:
            continue
        sides = participants[owner]['sides'] if owner < len(participants) else []
        if (facing > 0 and 1 not in sides) or (facing < 0 and -1 not in sides):
            continue
        a = t[0]
        if abs(dot(sub(point, a), n)) > ON_SURFACE:
            continue
        # barycentric containment in the triangle's plane
        e1, e2 = t[3], t[4]
        w = sub(point, a)
        d00, d01, d11 = dot(e1, e1), dot(e1, e2), dot(e2, e2)
        d20, d21 = dot(w, e1), dot(w, e2)
        den = d00 * d11 - d01 * d01
        if den <= 0:
            continue
        v = (d11 * d20 - d01 * d21) / den
        u = (d00 * d21 - d01 * d20) / den
        if v >= -1e-6 and u >= -1e-6 and u + v <= 1 + 1e-6:
            return True
    return False


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('export')
    ap.add_argument('--out', required=True)
    ap.add_argument('--rays', type=int, default=1024, help='cosine rays per point per seed')
    ap.add_argument('--max-rays', type=int, default=16384, help='adaptive ceiling per point per seed')
    ap.add_argument('--seeds', default='11,23,37,51')
    args = ap.parse_args()
    seeds = [int(s) for s in args.seeds.split(',')]
    if len(seeds) < 4:
        raise SystemExit('the LF5 protocol needs at least four independent seeds')
    with open(args.export) as f:
        header = json.load(f)
    raw_header, values = read_raw(os.path.join(os.path.dirname(args.export), header['triangles']['file']))
    stride = header['triangles']['stride']
    tris, owners = [], []
    for i in range(header['triangles']['count']):
        row = values[i * stride:(i + 1) * stride]
        a, b, c = tuple(row[0:3]), tuple(row[3:6]), tuple(row[6:9])
        e1, e2 = sub(b, a), sub(c, a)
        tris.append((a, b, c, e1, e2, norm(cross(e1, e2))))
        owners.append(int(row[9]))
    started = time.time()
    root = build(tris, list(range(len(tris))))
    issues, geometry = audit(header, tris, owners)
    sources = header['sources']
    readings, points_out, analytic = [], {}, []
    rays = 0
    for q in header['queries']:
        side = tuple(q['side'])
        pts = footprint_points(q['footprint'])
        supported = [receiving_surface(p, side, tris, owners, header['participants']) for p in pts]
        if not all(supported):
            issues.append(f"{q['id']}: {supported.count(False)} of {len(pts)} receiver points lie on no "
                          'correctly wound receiving surface')
        t, b = basis(side)
        # LF5 protocol: increase samples until the 95% half-width is below one
        # third of the tolerance, or report what the budget reached.
        per_ray = args.rays
        while True:
            replicate_means, per_point = [], [[0.0, 0.0, 0.0] for _ in pts]
            for seed in seeds:
                rng = random.Random(f"{seed}:{q['id']}:{per_ray}")
                total = 0.0
                for pi, p in enumerate(pts):
                    o = tuple(p[k] + ORIGIN_OFFSET * side[k] for k in range(3))
                    acc = [0.0, 0.0, 0.0]
                    for _ in range(per_ray):
                        u1, u2 = rng.random(), rng.random()
                        r, phi = math.sqrt(u1), 2 * math.pi * u2
                        x, y, z = r * math.cos(phi), r * math.sin(phi), math.sqrt(max(0.0, 1 - u1))
                        d = tuple(x * t[k] + y * b[k] + z * side[k] for k in range(3))
                        rays += 1
                        if occluded(root, tris, o, d):
                            continue
                        L = sky_radiance(sources, d)
                        for k in range(3):
                            acc[k] += L[k]
                    # cosine pdf cos/pi: E = pi * mean(L)
                    e = [math.pi * acc[k] / per_ray for k in range(3)]
                    if q['quantity'] == 'outgoing-radiance':
                        e = [q['albedo'][k] * e[k] / math.pi for k in range(3)]
                    for k in range(3):
                        per_point[pi][k] += e[k] / len(seeds)
                    total += lum(e)
                replicate_means.append(total / len(pts))
            n = len(replicate_means)
            mean_rep = sum(replicate_means) / n
            sd = math.sqrt(sum((m - mean_rep) ** 2 for m in replicate_means) / (n - 1)) if n > 1 else math.inf
            half = t975(n - 1) * sd / math.sqrt(n)
            target = 0.1 * mean_rep / 3 if q['role'] == 'exposed' else math.inf
            if half < target or per_ray * 2 > args.max_rays:
                break
            per_ray *= 2
        lums = [lum(v) for v in per_point]
        rgb = [sum(v[k] for v in per_point) / len(pts) for k in range(3)]
        outgoing = q['quantity'] == 'outgoing-radiance'
        readings.append({
            'version': READING_VERSION,
            'queryId': q['id'],
            'producer': 'l0-python-reference',
            'epoch': header['epoch'],
            'units': {'quantity': 'relative radiance (W·sr⁻¹·m⁻² per unit source)' if outgoing
                      else 'relative irradiance (W·m⁻² per unit source radiance)',
                      'calibration': 'relative', 'sourceScale': 1},
            'stage': 'outgoing-after-declared-albedo' if outgoing else 'incident-before-albedo',
            'footprint': {'kind': q['footprint']['kind'], 'areaM2': footprint_area(q['footprint']),
                          'points': len(pts), 'angular': 'hemisphere', 'time': 'static'},
            'pathClasses': ['sky-direct'],
            'coverage': {'supported': supported.count(True) / len(pts),
                         'unsupportedParticipants': header['unsupported']},
            'estimator': {'name': 'cosine-hemisphere-rays-own-bvh', 'version': 'l0_reference.py@1',
                          'deterministic': False, 'samplesPerPoint': per_ray * len(seeds),
                          'replicates': len(seeds), 'seeds': seeds, 'halfWidth95': half,
                          'notes': ['Moller-Trumbore, median-split BVH, Python random (Mersenne Twister) per seed',
                                    f'origin offset {ORIGIN_OFFSET} m along the receiving side']},
            'rgb': rgb, 'mean': lum(rgb), 'median': percentile(lums, 0.5), 'p95': percentile(lums, 0.95),
            'min': min(lums), 'max': max(lums),
            'labels': ['relative: unit control radiance, not photometric', 'sky-direct only'],
        })
        points_out[q['id']] = lums
        expect = header['expectations'].get(q['id'])
        if expect is not None:
            value = expect['value']
            band = 0.1 * value if value > 0 else 0.01 * math.pi
            ok = abs(lum(rgb) - value) <= band and half < band / 3 or (value == 0 and lum(rgb) == 0)
            analytic.append({'queryId': q['id'], 'analytic': value, 'reference': lum(rgb), 'halfWidth95': half,
                             'band': band, 'derivation': expect['derivation'], 'pass': ok})
            if not ok:
                issues.append(f"{q['id']}: reference {lum(rgb):.5g} ± {half:.2g} disagrees with the closed form "
                              f'{value:.5g} (band {band:.3g})')
    os.makedirs(args.out, exist_ok=True)
    report = {
        'version': 'l0-reference-audit@1',
        'export': os.path.basename(args.export),
        'fixture': header['fixture'],
        'fault': header.get('fault'),
        'epoch': header['epoch'],
        'python': sys.version.split()[0],
        'rays': rays,
        'seconds': round(time.time() - started, 2),
        'geometry': geometry,
        'analytic': analytic,
        'issues': issues,
        'verdict': 'pass' if not issues else 'fail',
    }
    with open(os.path.join(args.out, 'reference-readings.json'), 'w') as f:
        json.dump(readings, f, indent=1)
    with open(os.path.join(args.out, 'reference-points.json'), 'w') as f:
        json.dump(points_out, f)
    with open(os.path.join(args.out, 'audit.json'), 'w') as f:
        json.dump(report, f, indent=1)
    print(f"{header['fixture']} [{header.get('fault')}] {report['verdict']}: {len(issues)} issue(s), "
          f"{rays} rays, {report['seconds']} s")
    for issue in issues:
        print('  -', issue)
    return 0 if not issues else 1


if __name__ == '__main__':
    sys.exit(main())
