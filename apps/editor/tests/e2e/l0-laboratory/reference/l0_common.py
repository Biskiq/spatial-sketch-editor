"""L0 reference boundary shared by every offline reference: standard library only.

One reader of the `l0-evaluated-world@2` export, one geometric audit, one
admission rule, one adaptive uncertainty loop and one reading/artifact writer.
An estimator (the own-BVH integrator, the Mitsuba adapter) supplies only the
per-point radiometric sample; everything that decides what a number means lives
here, so references stay comparable and a new reference extends this boundary
instead of re-deriving it.
"""
import hashlib
import json
import math
import os
import struct
import time
from decimal import Decimal

READING_VERSION = 'l0-optical-reading@2'
ARTIFACT_VERSION = 'l0-reference-artifact@1'
EXPORT_VERSION = 'l0-evaluated-world@2'
FRAME = 'world-m-y-up-right-handed'
MAGIC = b'BQL0F32\0'
T975 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262,
        10: 2.228, 11: 2.201, 15: 2.131, 20: 2.086, 30: 2.042}
ON_SURFACE = 0.005   # metres between a receiver point and its receiving plane
BOUNDS_TOL = 0.001   # metres between exported bounds and the declared control
ORIGIN_OFFSET = 0.001


# ---------------------------------------------------------------- canonical identity

def js_number(x):
    """ECMAScript Number::toString, so digests match the TypeScript side byte for byte."""
    if isinstance(x, bool):
        return 'true' if x else 'false'
    if isinstance(x, int):
        return str(x)
    if not math.isfinite(x):
        raise ValueError('canonical JSON has no non-finite numbers')
    if x == 0:
        return '0'
    sign, digits, exponent = Decimal(repr(x)).normalize().as_tuple()
    digits = ''.join(map(str, digits))
    k = len(digits)
    n = exponent + k
    neg = '-' if sign else ''
    if k <= n <= 21:
        return neg + digits + '0' * (n - k)
    if 0 < n <= 21:
        return neg + digits[:n] + '.' + digits[n:]
    if -6 < n <= 0:
        return neg + '0.' + '0' * (-n) + digits
    e = n - 1
    tail = ('+' if e >= 0 else '-') + str(abs(e))
    return neg + digits + 'e' + tail if k == 1 else neg + digits[0] + '.' + digits[1:] + 'e' + tail


def canonical(value):
    if isinstance(value, dict):
        items = sorted((k, v) for k, v in value.items())
        return '{' + ','.join(json.dumps(k, ensure_ascii=False) + ':' + canonical(v) for k, v in items) + '}'
    if isinstance(value, (list, tuple)):
        return '[' + ','.join(canonical(v) for v in value) + ']'
    if value is None:
        return 'null'
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    return js_number(value)


def digest(value):
    return hashlib.sha256(canonical(value).encode('utf-8')).hexdigest()


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


# ---------------------------------------------------------------- vectors

def lum(rgb):
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def cross(a, b): return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def norm(a):
    length = math.sqrt(dot(a, a))
    return (a[0] / length, a[1] / length, a[2] / length) if length > 0 else (0.0, 0.0, 0.0)


def t975(df):
    if df <= 0:
        return float('inf')
    keys = sorted(k for k in T975 if k <= df)
    return T975[keys[-1]] if df <= 30 else 1.96


def percentile(values, fraction):
    s = sorted(values)
    rank = min(len(s) - 1, max(0, math.ceil(fraction * len(s)) - 1))
    return s[rank]


def fmt3(v):
    return '(' + ', '.join(f'{x:.3f}' for x in v) + ')'


# ---------------------------------------------------------------- export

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
    return header, struct.unpack_from(f'<{count}f', data, 12 + length)


class World:
    """The export as read: header, triangles (a, b, c, e1, e2, unit normal), owners and identity."""

    def __init__(self, export_path):
        self.path = export_path
        with open(export_path, encoding='utf-8') as f:
            self.header = json.load(f)
        triangles_path = os.path.join(os.path.dirname(export_path), self.header['triangles']['file'])
        _, values = read_raw(triangles_path)
        stride = self.header['triangles']['stride']
        self.tris, self.owners = [], []
        for i in range(self.header['triangles']['count']):
            row = values[i * stride:(i + 1) * stride]
            a, b, c = tuple(row[0:3]), tuple(row[3:6]), tuple(row[6:9])
            e1, e2 = sub(b, a), sub(c, a)
            self.tris.append((a, b, c, e1, e2, norm(cross(e1, e2))))
            self.owners.append(int(row[9]))
        self.identity = {
            'runId': self.header.get('runId'),
            'epoch': self.header.get('epoch'),
            'fixture': self.header.get('fixture'),
            'fault': self.header.get('fault'),
            'worldJsonSha256': file_sha256(export_path),
            'trianglesSha256': file_sha256(triangles_path),
        }


# ---------------------------------------------------------------- audit

def issue(code, message):
    return {'code': code, 'message': message}


def audit(world):
    """Geometric and identity audit of the export against the hand-declared control."""
    header, tris = world.header, world.tris
    issues = []
    if header.get('version') != EXPORT_VERSION:
        issues.append(issue('export-version', f"export version {header.get('version')}"))
    if header.get('frame') != FRAME or header.get('lengthUnit') != 'm' or header.get('handedness') != 1:
        issues.append(issue('frame', 'frame, unit or handedness is not the declared World frame'))
    declared = header.get('triangles', {}).get('sha256')
    if declared != world.identity['trianglesSha256']:
        issues.append(issue('artifact-identity', 'the triangle sidecar is not the one the header declares'))
    lo, hi = [math.inf] * 3, [-math.inf] * 3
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
        issues.append(issue('control-bounds', f'exported bounds {fmt3(lo)}..{fmt3(hi)} differ from the declared control '
                                              f'{fmt3(clo)}..{fmt3(chi)} by {bounds_error:.4g} m'))
    outside = 0
    for t in tris:
        for p in t[:3]:
            if not any(all(b['min'][k] - BOUNDS_TOL <= p[k] <= b['max'][k] + BOUNDS_TOL for k in range(3)) for b in boxes):
                outside += 1
                break
    if outside:
        issues.append(issue('control-bounds', f'{outside} triangles lie outside every declared control box'))
    ids = [s['id'] for s in header['sources']]
    if len(ids) != len(set(ids)):
        issues.append(issue('duplicate-source', f'duplicate source identities {ids}'))
    for q in header['queries']:
        declared_query = header.get('querySha256', {}).get(q['id'])
        if declared_query != digest(q):
            issues.append(issue('query-identity', f"{q['id']}: the declared query digest does not match its definition"))
    return issues, {'bounds': [lo, hi], 'control': [clo, chi], 'boundsError': bounds_error}


def receiving(world, point, side):
    """Is the point on a correctly wound, declared receiving triangle facing `side`?"""
    participants = world.header['participants']
    for t, owner in zip(world.tris, world.owners):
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


def admit(query, table, extra=None):
    """Sky-direct over constant skies: the only combination these references answer."""
    reasons = []
    if query['quantity'] not in ('hemispherical-irradiance', 'outgoing-radiance'):
        reasons.append(f"unsupported-quantity: {query['quantity']}")
    if query['quantity'] == 'outgoing-radiance' and not query.get('albedo'):
        reasons.append('unsupported-quantity: outgoing radiance without a declared albedo')
    if query['basis'] != 'linear-rec709-rgb':
        reasons.append(f"unsupported-basis: {query['basis']}")
    if list(query['pathClasses']) != ['sky-direct']:
        reasons.append(f"unsupported-path-classes: {'+'.join(query['pathClasses'])} (only sky-direct)")
    group = query['sourceGroup']
    if group == 'all':
        sources = list(table)
    else:
        sources = [s for s in table if s['id'] in group]
        unknown = [g for g in group if not any(s['id'] == g for s in table)]
        if unknown:
            reasons.append('unknown-source: ' + ', '.join(unknown))
    if not sources:
        reasons.append('empty-source-group')
    for s in sources:
        if s['kind'] != 'constant-sky':
            reasons.append(f"unsupported-source-kind: {s['kind']}")
    if extra:
        reasons.extend(extra(query, sources))
    return reasons, sources


def sky_radiance(sources, d):
    total = [0.0, 0.0, 0.0]
    for s in sources:
        if s['ground'] != 'sky' and dot(d, s['up']) < 0:
            continue
        for k in range(3):
            total[k] += s['radiance'][k]
    return total


def target_for(query, header, measured):
    """The predeclared 95% half-width this query's reference must reach."""
    policy = header['uncertainty']
    role = query['role']
    if role == 'exposed':
        return lambda mean: policy['exposed']['relative'] * mean + policy['exposed']['absolute']
    if role == 'sentinel':
        return lambda mean: max(policy['sentinel']['relative'] * mean, policy['sentinel']['absolute'])
    normalizer = header['normalizers'].get(query['id'])
    signal = measured.get(normalizer)
    if signal is None or not signal > 0:
        return lambda mean: 0.0  # no positive normalizer: no precision can be claimed
    return lambda mean: policy['sealed']['normalizerFraction'] * signal


def estimate(query, points, supported, seeds, start, ceiling, target, sample, peak):
    """
    Replicate means over distinct seeds, doubling rays until the Student-t 95%
    half-width is below `target(mean)` or the ceiling is reached. An all-dark
    estimate is bounded by the rule of three on the pooled ray count instead of
    claiming zero uncertainty.
    """
    per_ray = start
    covered = [i for i, ok in enumerate(supported) if ok]
    while True:
        replicate_means = []
        per_point = {i: [0.0, 0.0, 0.0] for i in covered}
        for seed in seeds:
            total = 0.0
            for i in covered:
                e = sample(seed, per_ray, i)
                for k in range(3):
                    per_point[i][k] += e[k] / len(seeds)
                total += lum(e)
            replicate_means.append(total / len(covered))
        n = len(replicate_means)
        mean = sum(replicate_means) / n
        sd = math.sqrt(sum((m - mean) ** 2 for m in replicate_means) / (n - 1)) if n > 1 else math.inf
        half = t975(n - 1) * sd / math.sqrt(n)
        if all(m == 0 for m in replicate_means):
            half = max(half, 3 * peak / (per_ray * len(seeds) * len(covered)))
        goal = target(mean)
        if half < goal:
            return per_point, half, goal, per_ray, 'met'
        if per_ray * 2 > ceiling:
            return per_point, half, goal, per_ray, 'insufficient'
        per_ray *= 2


def reading(query, sources, world, producer, estimator, status, reasons, coverage, per_point=None, labels=()):
    outgoing = query['quantity'] == 'outgoing-radiance'
    record = {
        'version': READING_VERSION,
        'queryId': query['id'],
        'querySha256': digest(query),
        'producer': producer,
        'status': status,
        'reasons': list(reasons),
        'epoch': world.header['epoch'],
        'quantity': query['quantity'],
        'basis': query['basis'],
        'pathClasses': list(query['pathClasses']),
        'sourceGroup': [s['id'] for s in sources],
        'sourceTableSha256': digest(sources),
        'units': {'quantity': ('relative radiance (W·sr⁻¹·m⁻² per unit source)' if outgoing
                               else 'relative irradiance (W·m⁻² per unit source radiance)') if status != 'refused' else 'none',
                  'calibration': 'relative', 'sourceScale': 1},
        'stage': 'outgoing-after-declared-albedo' if outgoing else 'incident-before-albedo',
        'footprint': {'kind': query['footprint']['kind'], 'areaM2': footprint_area(query['footprint']),
                      'points': len(footprint_points(query['footprint'])),
                      'angular': 'direction' if query['quantity'] == 'incoming-radiance' else 'hemisphere',
                      'time': 'static'},
        'coverage': {'supported': coverage, 'unsupportedParticipants': world.header['unsupported']},
        'estimator': estimator,
        'rgb': None, 'mean': None, 'median': None, 'p95': None, 'min': None, 'max': None,
        'labels': ['relative: unit control radiance, not photometric', 'sky-direct only', *labels],
    }
    if status == 'measured':
        values = list(per_point.values())
        lums = [lum(v) for v in values]
        rgb = [sum(v[k] for v in values) / len(values) for k in range(3)]
        record.update({'rgb': rgb, 'mean': lum(rgb), 'median': percentile(lums, 0.5), 'p95': percentile(lums, 0.95),
                       'min': min(lums), 'max': max(lums)})
    return record


def run(world, args, producer, estimator_meta, make_sampler, extra_admission=None, environment=None):
    """Audit, admit, estimate every query and write `reference-<name>.json`. Returns the exit status."""
    started = time.time()
    header = world.header
    seeds = [int(s) for s in args.seeds.split(',')]
    if len(seeds) < 4:
        raise SystemExit('the LF5 protocol needs at least four independent seeds')
    if len(set(seeds)) != len(seeds):
        raise SystemExit(f'replicate seeds must be distinct: {seeds}')
    issues, geometry = audit(world)
    readings, points_out, analytic = [], {}, []
    measured = {}
    # Exposed and sentinel queries first: sealed targets are fractions of their exposed normalizer.
    order = sorted(header['queries'], key=lambda q: q['role'] == 'sealed')
    by_id = {}
    for q in order:
        pts = footprint_points(q['footprint'])
        reasons, sources = admit(q, header['sources'], extra_admission)
        if reasons:
            by_id[q['id']] = reading(q, sources, world, producer, {**estimator_meta, 'samplesPerPoint': 0, 'replicates': 0,
                                     'seeds': [], 'halfWidth95': 0, 'precision': 'exact'}, 'refused', reasons, 0)
            continue
        side = tuple(q['side'])
        supported = [receiving(world, p, side) for p in pts]
        coverage = supported.count(True) / len(pts)
        if not any(supported):
            by_id[q['id']] = reading(q, sources, world, producer, {**estimator_meta, 'samplesPerPoint': 0, 'replicates': 0,
                                     'seeds': [], 'halfWidth95': 0, 'precision': 'exact'}, 'unavailable',
                                     ['no-receiver: no footprint point lies on a correctly wound declared receiving surface'], 0)
            continue
        sample = make_sampler(q, pts, sources)
        peak = math.pi * max(lum(s['radiance']) for s in sources) * len(sources)
        if q['quantity'] == 'outgoing-radiance':
            peak *= max(q['albedo']) / math.pi
        per_point, half, goal, per_ray, precision = estimate(
            q, pts, supported, seeds, args.rays, args.max_rays, target_for(q, header, measured), sample, peak)
        record = reading(q, sources, world, producer,
                         {**estimator_meta, 'samplesPerPoint': per_ray * len(seeds), 'replicates': len(seeds), 'seeds': seeds,
                          'halfWidth95': half, 'target95': goal, 'precision': precision},
                         'measured', [], coverage, per_point)
        measured[q['id']] = record['median']
        by_id[q['id']] = record
        points_out[q['id']] = [lum(per_point[i]) if i in per_point else None for i in range(len(pts))]
        expect = header['expectations'].get(q['id'])
        if expect is not None:
            value = expect['value']
            band = 0.1 * value if value > 0 else 0.01 * math.pi
            ok = abs(record['mean'] - value) <= band and half < band / 3
            analytic.append({'queryId': q['id'], 'analytic': value, 'reference': record['mean'], 'halfWidth95': half,
                             'band': band, 'derivation': expect['derivation'], 'pass': ok})
            if not ok:
                issues.append(issue('closed-form', f"{q['id']}: reference {record['mean']:.5g} ± {half:.2g} disagrees with "
                                                   f"the closed form {value:.5g} (band {band:.3g})"))
    readings = [by_id[q['id']] for q in header['queries']]
    artifact = {
        'version': ARTIFACT_VERSION,
        'producer': producer,
        'input': world.identity,
        'environment': environment or {},
        'audit': {'verdict': 'pass' if not issues else 'fail', 'issues': issues, 'geometry': geometry, 'analytic': analytic},
        'readings': readings,
        'points': points_out,
        'seconds': round(time.time() - started, 2),
    }
    os.makedirs(args.out, exist_ok=True)
    name = os.path.join(args.out, f'reference-{args.name}.json')
    with open(name + '.partial', 'w', encoding='utf-8') as f:
        json.dump(artifact, f, indent=1, ensure_ascii=False)
    os.replace(name + '.partial', name)
    insufficient = sum(1 for r in readings if r['estimator'].get('precision') == 'insufficient')
    print(f"{producer} {header['fixture']} [{header.get('fault')}] audit {artifact['audit']['verdict']}: "
          f"{len(issues)} issue(s), {insufficient} insufficient, {artifact['seconds']} s")
    for item in issues:
        print(f"  - {item['code']}: {item['message']}")
    return 0 if not issues else 1


def arguments(description, default_name):
    import argparse
    ap = argparse.ArgumentParser(description=description, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('export')
    ap.add_argument('--out', required=True)
    ap.add_argument('--name', default=default_name, help='artifact name: reference-<name>.json')
    ap.add_argument('--rays', type=int, default=1024, help='samples per point per seed to start from')
    ap.add_argument('--max-rays', type=int, default=65536, help='adaptive ceiling per point per seed')
    ap.add_argument('--seeds', default='11,23,37,51')
    return ap.parse_args()
