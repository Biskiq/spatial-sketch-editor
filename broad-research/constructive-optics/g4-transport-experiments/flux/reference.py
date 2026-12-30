"""Independent deterministic references. Only constants and geometry are shared."""
from math import pi
import numpy as np
from flux import INDEX, MU, HALF, COARSE, ALPHA, FINE, Z, R


def gauss(k, a=0., b=1.):
    x, w = np.polynomial.legendre.leggauss(k)
    return a+(b-a)*(x+1)*.5, w*((b-a)*.5)


def pass_factor(p, n, length):
    # Fresnel in terms of optical admittances at conserved tangential momentum p.
    a, b = np.sqrt(1-p*p), np.sqrt(n*n-p*p)
    ts = 4*a*b/(a+b)**2
    tp = 4*n*n*a*b/(n*n*a+b)**2
    return (.5*(ts+tp))**2 / np.exp(MU*length)


def planar(g, k):
    # Product quadrature over source and receiver points. Bisection in sin(theta).
    x, w = gauss(k, -1, 1)
    u, v, a, b = [t.ravel() for t in np.meshgrid(x, x, x, x)]
    weight = np.einsum('i,j,k,l->ijkl', w, w, w, w).ravel()*HALF.prod()/4
    sx, sy = u*HALF[0], v*HALF[1]
    out = np.zeros((9, 9))
    for i, j in np.ndindex(9, 9):
        dx = g.target+(i-4+.5*a)*COARSE-sx
        dy = (j-4+.5*b)*COARSE-sy
        r = np.hypot(dx, dy)
        for n in INDEX:
            lo, hi = np.zeros_like(r), np.ones_like(r)
            for _ in range(48):
                p = .5*(lo+hi)
                short = p*(g.air/np.sqrt(1-p*p)+g.thick/np.sqrt(n*n-p*p)) < r
                lo, hi = np.where(short, p, lo), np.where(short, hi, p)
            p = .5*(lo+hi)
            ca, cg = np.sqrt(1-p*p), np.sqrt(n*n-p*p)
            tang = g.air/ca + g.thick/cg
            radial = g.air/ca**3 + g.thick*n*n/cg**3

            def check(distance, centre, width, height):
                f = distance/tang
                return (abs(sx+f*dx-centre) < width) & (abs(sy+f*dy) < height)

            valid = check(g.front/ca, g.x, g.width, g.height)
            valid &= check(g.front/ca+g.thick/cg, g.x, g.width, g.height)
            if g.mirror:
                valid &= check(g.mirror/ca, .51, .27, .25)
            assert valid.all(), 'quadrature assumes an uncut patch'
            out[i, j] += weight @ (pass_factor(p, n, n*g.thick/cg)/(tang*radial))
    return out*g.gain/len(INDEX)


def radius2(b, n, dz, ez):
    # Vector Snell in the ray's (impact,incident) basis. Intersect the second
    # sphere surface by a chord, then intersect the emergent line with z=Z.
    ci = np.sqrt(1-b*b)
    ct = np.sqrt(1-(b/n)**2)
    u = (ci/n-ct)*b
    v = 1/n-(ci/n-ct)*ci
    x, y = b+2*ct*u, -ci+2*ct*v
    l, m = n*u+(ci-n*ct)*x, n*v+(ci-n*ct)*y
    t = (Z-R*(x*ez+y*dz))/(l*ez+m*dz)
    return (R*x+t*l)**2+(R*y+t*m)**2-Z**2


def enclosed(r, n, dz, ez, k):
    # For these thresholds the illuminated pupil is a disk plus an annulus.
    # A ray whose untilted image is on axis separates the last two brackets.
    lo, hi = .6, .85
    for _ in range(46):
        b = (lo+hi)/2
        if b*R > Z*np.sin(2*(np.arcsin(b)-np.arcsin(b/n))):
            lo = b
        else:
            hi = b
    roots = []
    for low, high, rising in [(0., .47, True), (.47, hi, False), (hi, .90, True)]:
        assert np.all((radius2(low, n, dz, ez) < r*r) == rising)
        assert np.all((radius2(high, n, dz, ez) > r*r) == rising)
        for _ in range(43):
            b = (low+high)*.5
            left = (radius2(b, n, dz, ez) < r*r) == rising
            low, high = np.where(left, b, low), np.where(left, high, b)
        roots.append(b)
    flux = 0.
    a, w = gauss(k)
    for low, high in [(0., roots[0]), (roots[1], roots[2])]:
        width = high**2-low**2
        for node, weight in zip(a, w):
            p = np.sqrt(low**2+node*width)
            flux += width*weight*pass_factor(p, n, 2*R*np.sqrt(1-(p/n)**2))
    return flux*pi*R*R


def ball(k):
    # Integrate probability of a centred rectangle via radial thresholds.
    # Each octant ray crosses the grid boundaries in constant order between cuts.
    dz, w = gauss(k, np.cos(ALPHA), 1.)
    w /= w.sum()
    # Periodic quadrature of relative azimuth (cosine symmetry).
    ez = np.sqrt(1-dz[:, None]**2)*np.cos(pi*(np.arange(2*k)+.5)/(2*k))
    dz, ez = dz[:, None, None], ez[:, :, None]
    edges = FINE*np.array([.5, 1.5, 2.5])
    mass = np.zeros((3, 3))
    for i, j in np.ndindex(3, 3):
        if i > j:
            mass[i, j] = mass[j, i]
            continue
        corner = np.arctan2(edges[j], edges[i])
        for a, b in [(0., corner), (corner, pi/2)]:
            angle, wa = gauss(k, a, b)
            r = np.minimum(edges[i]/np.cos(angle), edges[j]/np.sin(angle))
            for n in INDEX:
                f = enclosed(r, n, dz, ez, k)
                mass[i, j] += (w @ f.mean(1) @ wa)*(2/pi)/len(INDEX)
    # Inclusion-exclusion of nested rectangles, divide among reflected cells.
    out = np.zeros((5, 5))
    for i, j in np.ndindex(5, 5):
        x, y = abs(i-2), abs(j-2)
        v = mass[x, y]
        if x:
            v -= mass[x-1, y]
        if y:
            v -= mass[x, y-1]
        if x and y:
            v += mass[x-1, y-1]
        out[i, j] = v/((1+(x>0))*(1+(y>0))*FINE**2)
    return out


def reference(g, fine):
    return ball(20 if fine else 14) if g is None else planar(g, 6 if fine else 4)
