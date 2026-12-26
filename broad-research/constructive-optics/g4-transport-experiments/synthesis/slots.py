"""Finite ray enumeration, common support, marginal averaging and a plane sweep."""
from fractions import Fraction as F
from collections import defaultdict

# Launch from 64 unit intervals at quarter-cell midpoints. 33 equally likely
# discrete slopes from -4 to +4. Two apertures and a receiver at z=1,3,4.
widths = [12, 8, 7, 3, 5, 4, 8, 17]
edges = [sum(widths[:i]) for i in range(1, len(widths)+1)]
bins = [next(i for i, e in enumerate(edges) if x < e) for x in range(64)]
mass = F(1, 4*33)


def overlap(shift):
    a, b = (24, 40), (28+shift, 36+shift)
    def open_at(x, z):
        lo, hi = a if z == 1 else b
        return lo <= x < hi

    # Matched source / receiver overlap, direct enumeration in quarter units.
    c = defaultdict(F)
    for x in range(256):
        for s in range(-16, 17):
            y = x + 4*s
            if (0 <= y < 256 and open_at((x+s)//4, 1) and open_at((x+3*s)//4, 3)):
                c[bins[y//4], bins[x//4]] += mass
    # Clip the launch interval at each slope, then at both bin boundaries.
    for j, end in enumerate(edges):
        for i, start in enumerate(edges):
            v = sum(max(0, min(start*4, 4*a[1]-s, 4*b[1]-3*s, end*4-4*s) -
                         max(4*(start-widths[i]), 4*a[0]-s, 4*b[0]-3*s, 4*(end-widths[j])-4*s))
                    for s in range(-16, 17))
            assert v*mass == c[j, i]
    field = [sum(c[j, i] for i in range(8)) for j in range(8)]
    # Two bad controls. Lose angular correlation, or interpolate at each step.
    product, swept = [F() for _ in widths], [F() for _ in widths]
    for s in range(-16, 17):
        p = defaultdict(F, {x: F(1,33) for x in range(64)})
        for z in range(1,5):
            d, r = divmod(s,4)
            q = defaultdict(F)
            for x in range(64):
                if z in (1,3) and not open_at(x,z):
                    continue
                q[x] = ((4-r)*p[x-d]+r*p[x-d-1])/4
            p = q
        for y in range(64):
            swept[bins[y]] += p[y]
    for y in range(256):
        valid = [s for s in range(-16,17) if 0 <= y-4*s < 256]
        first = sum(open_at((y-3*s)//4,1) for s in valid)
        second = sum(open_at((y-s)//4,3) for s in valid)
        product[bins[y//4]] += mass*first*second/len(valid)
    # Density transfer and its area-weighted transpose vs a plain transpose.
    x, z = range(1,9), range(5,-3,-1)
    lhs = sum(v*x[i]*z[j] for (j,i),v in c.items())
    rhs = sum(widths[i]*x[i]*(v/widths[i])*z[j] for (j,i),v in c.items())
    wrong = sum(widths[i]*x[i]*(v/widths[j])*z[j] for (j,i),v in c.items())
    assert lhs == rhs and lhs != wrong
    def err(f):
        return float(sum(abs(v-w) for v,w in zip(f,field))/sum(field))
    print(shift, 'flux', float(sum(field)), 'L1 product / sweep', err(product), err(swept),
          'dot error weighted / plain', float(abs(lhs-rhs)), float(abs(lhs-wrong)))


for shift in (0, 1, 4):
    overlap(shift)
