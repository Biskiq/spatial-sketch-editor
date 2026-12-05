"""Blueprint discriminator. Deterministic small systems, Python standard library."""
from math import sqrt


def apply(matrix, vector):
    return [sum(a * b for a, b in zip(row, vector)) for row in matrix]


def subtract(left, right):
    return [x - y for x, y in zip(left, right)]


def dot(left, right, areas):
    return sum(w * x * y for w, x, y in zip(areas, left, right))


def solve(matrix, rhs):
    rows = [row[:] + [value] for row, value in zip(matrix, rhs)]
    for k in range(len(rows)):
        pivot = max(range(k, len(rows)), key=lambda i: abs(rows[i][k]))
        rows[k], rows[pivot] = rows[pivot], rows[k]
        denom = rows[k][k]
        assert abs(denom) > 1e-12
        rows[k] = [v / denom for v in rows[k]]
        for i, row in enumerate(rows):
            if i != k:
                rows[i] = [v - row[k] * p for v, p in zip(row, rows[k])]
    return [row[-1] for row in rows]


def operator(areas, reflectance):
    # Reciprocal symmetric exchange areas, with absorption and escape.
    # Patches 0/1 and 2/3 enclose two bays. The 1/2 link is the opening.
    exchange = [[0, .91, 0, 0], [.91, 0, .33, 0],
                [0, .33, 0, .55], [0, 0, .55, 0]]
    return [[int(i == j) - reflectance[i] * e / areas[i]
             for j, e in enumerate(row)] for i, row in enumerate(exchange)]


def coarse_direction(matrix, residual, areas, groups):
    count = max(groups) + 1
    basis = [[int(group == k) for group in groups] for k in range(count)]
    columns = [apply(matrix, p) for p in basis]
    coarse = [[dot(p, column, areas) for column in columns] for p in basis]
    error = solve(coarse, [dot(p, residual, areas) for p in basis])
    return [error[group] for group in groups]


def edit():
    areas = [1., 1.4, 1., .6]
    old = operator(areas, [.98] * 4)
    new = operator(areas, [.22, .5, .92, .35])
    forcing = [1., 0., 0., 0.]
    prior = solve(old, forcing)
    residual = subtract(forcing, apply(new, prior))
    exact = solve(new, forcing)
    assert max(abs(x - y - z) for x, y, z in zip(exact, prior, solve(new, residual))) < 1e-12
    norm = lambda r: sqrt(dot(r, r, areas))
    for name, matrix, groups in [
            ('current bay', new, [0, 0, 1, 1]),
            ('current crossed', new, [0, 1, 0, 1]),
            ('stale bay', old, [0, 0, 1, 1])]:
        direction = coarse_direction(matrix, residual, areas, groups)
        step = apply(new, direction)
        alpha = min(1., max(0., dot(step, residual, areas) / dot(step, step, areas)))
        raw = norm(subtract(residual, step)) / norm(residual)
        guarded = norm(subtract(residual, [alpha * v for v in step])) / norm(residual)
        print(f'{name:16s} raw {raw:.6f}  alpha {alpha:.6f}  guarded {guarded:.6f}')
        assert guarded <= 1. + 1e-12


def difference():
    # Two disjoint strata of equal solid angle with deliberately unequal proposal mass.
    p = [.8, .2]
    old = [1., .5]  # integrated contributions of each stratum
    for name, new in [('source edit', [1.1, .5]), ('moving edge', [1.5, 0.])]:
        def variance(masses):
            return sum(v * v / prob for v, prob in zip(masses, p)) - sum(masses)**2
        delta = subtract(new, old)
        print(f'{name:16s} fresh variance {variance(new):.6f}  paired {variance(delta):.6f}')
        assert abs(sum(old) + sum(delta) - sum(new)) < 1e-12


if __name__ == '__main__':
    edit()
    difference()
