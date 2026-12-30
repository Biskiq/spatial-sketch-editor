"""Brief B. Fixed cells, one specified optical word per fixture. SI units."""
from dataclasses import dataclass
from math import pi
import numpy as np

INDEX = 1.49 + .005 / (np.arange(.405, .780, .05) ** 2)
MU = .32
R, Z, ALPHA = .1, .122, .00465
WORLD = 2.
FINE, COARSE = .00125, .04
HALF = np.array([.18, .12])  # rectangle, centred at z=0, emits into +z


@dataclass(frozen=True)
class Slab:
    air: float  # total axial air distance in unfolded geometry
    thick: float
    front: float
    x: float
    width: float
    height: float
    target: float
    mirror: float = 0.  # physical mirror z (if present)

    @property
    def gain(self):
        return .91 if self.mirror else 1.


BLOCK = Slab(1.45, .28, .55, 0., .225, .16, 0.)
# Mirror centre .51, half widths .27 and .25. Pane behind emitter at z=-.35.
FOLD = Slab(2.25, .02, 1.75, 1.30, .36, .24, 1.62, .70)
CASES = {'sphere': None, 'block': BLOCK, 'mirror': FOLD}


def transmission(c, n, length):
    ct = np.sqrt(1 - (1-c*c)/(n*n))
    f = .5 * (((c-n*ct)/(c+n*ct))**2 + ((n*c-ct)/(n*c+ct))**2)
    return (1-f)**2 * np.exp(-MU*length)


def bins(x, y, w, size, step):
    i = np.floor(x / step + size/2).astype(int)
    j = np.floor(y / step + size/2).astype(int)
    ok = (i >= 0) & (j >= 0) & (i < size) & (j < size)
    return np.bincount(size*i[ok]+j[ok], w[ok], minlength=size**2).reshape(size, size)


def overlap(left, right, shift, edges):
    # Nonnegative lengths along each axis. Their outer product is the cell area.
    return np.maximum(0., np.minimum((right+shift)[..., None], edges[1:])
                      - np.maximum((left+shift)[..., None], edges[:-1]))


def slab(g, count, rng, area, reps=1, control=False):
    # Integrate in slopes s=(dx/dz,dy/dz). All launches see only the near box face.
    if area:
        k = int(np.sqrt(count//reps))
        assert k*k*reps == count
        lo = np.array([g.target, 0.]) - .18 - HALF
        hi = np.array([g.target, 0.]) + .18 + HALF
        # Total shift = s times a scalar between air and air + thickness.
        a = lo / np.where(lo < 0, g.air, g.air+g.thick)
        b = hi / np.where(hi > 0, g.air, g.air+g.thick)
        grid = np.array(np.divmod(np.arange(count) % (k*k), k)).T
        s = a + (b-a)*(grid+rng.random((count, 2)))/k
        w = np.prod(b-a)/(1+(s*s).sum(1))**2
        if control:
            src = (2*rng.random((count, 2))-1)*HALF
            low = high = src
            w *= np.prod(2*HALF)
        else:
            low, high = -HALF, HALF
    else:
        src = (2*rng.random((count, 2))-1)*HALF
        # The pane proposal points into the back hemisphere and scores zero.
        m = count//4
        nlive = m + (3*m//2 if g.mirror else 3*m)
        src = src[:nlive]
        z, centre, h = ((g.mirror, .51, np.array([.27, .25])) if g.mirror else
                        (g.front, 0., np.array([g.width, g.height])))
        u, v = rng.random((2, m))
        base = np.sqrt(u/(1-u))[:, None]*np.stack([np.cos(2*pi*v), np.sin(2*pi*v)], 1)
        face = [centre, 0.] + h*(2*rng.random((nlive-m, 2))-1)
        s = np.concatenate([base, (face-src[m:])/z])
        good = (np.abs(src+z*s-[centre, 0.]) <= h).all(1)
        s, src = s[good], src[good]
        c4 = (1+(s*s).sum(1))**-2
        q = .25*c4/pi + ((nlive-m)/count)*z*z/np.prod(2*h)
        w = np.prod(2*HALF)*c4/q
        low = high = src

    def cut(a, b, shift, x, half):
        centre = [x, 0.]-shift
        return np.maximum(a, centre-half), np.minimum(b, centre+half)

    if g.mirror and area:
        low, high = cut(low, high, g.mirror*s, .51, np.array([.27, .25]))
    glass = np.array([g.width, g.height])
    if g.mirror or area:
        low, high = cut(low, high, g.front*s, g.x, glass)
    ss = (s*s).sum(1)
    c = 1/np.sqrt(1+ss)
    edges = COARSE*(np.arange(10)-4.5)
    result = np.zeros((9, 9))
    for n in INDEX:
        t = g.thick/np.sqrt(n*n+(n*n-1)*ss)
        left, right = cut(low, high, (g.front+t[:, None])*s, g.x, glass)
        shift = (g.air+t[:, None])*s - [g.target, 0.]
        power = g.gain*w*transmission(c, n, np.sqrt(g.thick**2+ss*t*t))
        if area and not control:
            lengths = overlap(left, right, shift, edges)
            result += (power[:, None]*lengths[:, 0]).T @ lengths[:, 1]
        else:
            x, y = (src+shift).T
            result += bins(x, y, power*(left <= right).all(1), 9, COARSE)
    return result / (count*len(INDEX)*COARSE**2)


def solar(count, rng):
    # World disk in the plane perpendicular to the sun, plus projected cube.
    # For a valid sphere ray the projected cube PDF is constant on its support.
    c = 1-(1-np.cos(ALPHA))*rng.random(count)
    a = rng.random(count)*2*pi
    d = np.stack([np.cos(a)*np.sqrt(1-c*c), np.sin(a)*np.sqrt(1-c*c), c], 1)
    face = np.abs(d)*(np.abs(d) > 1e-4)
    total = face.sum(1)
    m = count//4
    f = (np.cumsum(face[m:], 1) < (rng.random(count-m)*total[m:])[:, None]).sum(1)
    p = R*(2*rng.random((count, 3))-1)
    rows = np.arange(m, count)
    p[rows, f] = -R*np.sign(d[rows, f])
    radius = WORLD*np.sqrt(rng.random(m))
    phi = 2*pi*rng.random(m)
    p[:m, :2] = radius[:, None]*np.stack([np.cos(phi), np.sin(phi)], 1)
    p[:m, 2] = 0.
    # Rotate xy disk by the Householder map sending -z to d.
    h = d[:m]+[0., 0., 1.]
    p[:m] -= h*((h*p[:m]).sum(1)/(1+c[:m]))[:, None]
    p -= d*(d*p).sum(1)[:, None]
    r = np.linalg.norm(p, axis=1)
    ok = r < R
    p, d, r, total = p[ok], d[ok], r[ok], total[ok]
    # Faces omitted by the grazing cut can leave a thin strip outside the guide.
    entry = np.max((-R-np.sign(d)*p)/np.maximum(np.abs(d), 1e-30), axis=1)
    guided = np.all((np.abs(d)>1e-4) | (np.abs(p+entry[:, None]*d)<R), axis=1)
    q = .25/(pi*WORLD**2) + .75*guided/(4*R**2*total)
    return r/R, d, p/r[:, None], 1/q


def rings(radius, power):
    # First quadrant CDF for |x|,|y|, then unfold the four signs.
    # Arc in [0,pi/2] with r cos(phi)<X and r sin(phi)<Y.
    keep = radius < np.sqrt(2)*2.5*FINE
    r = np.maximum(radius[keep], 1e-30)
    t = np.arcsin(np.minimum(1., FINE*np.array([.5, 1.5, 2.5])[:, None]/r))
    cdf = np.maximum(0., t[:, None]+t[None, :]-pi/2) @ power[keep] * (2/pi)
    quad = np.diff(np.diff(np.pad(cdf, ((1, 0), (1, 0))), axis=0), axis=1)
    split = np.array([[0, 0, .5], [0, .5, 0], [1, 0, 0], [0, .5, 0], [0, 0, .5]])
    return split @ quad @ split.T


def sphere(count, rng, area, reps=1, control=False):
    if area:
        # One independent jitter per equal projected-area annulus.
        m = count//reps
        b = np.sqrt((np.arange(count) % m+rng.random(count))/m)
        c = 1-(1-np.cos(ALPHA))*rng.random(count)
        d = np.stack([np.sqrt(1-c*c), np.zeros(count), c], 1)
        a = rng.random(count)*2*pi
        e = np.stack([np.cos(a)*c, np.sin(a), -np.cos(a)*d[:, 0]], 1)
        if control:
            phi = 2*pi*rng.random(count)
            cosine, sine = np.cos(phi), np.sin(phi)
            for axis in (d, e):
                x, y = axis[:, :2].T
                axis[:, 0], axis[:, 1] = cosine*x-sine*y, sine*x+cosine*y
        w = pi*R*R
    else:
        b, d, e, w = solar(count, rng)
    result = np.zeros((5, 5))
    i = np.arcsin(b)
    for n in INDEX:
        refr = np.arcsin(b/n)
        delta = 2*(i-refr)
        sd, cd = np.sin(delta)[:, None], np.cos(delta)[:, None]
        v = cd*d-sd*e
        p = (R*b[:, None])*(sd*d+cd*e)
        distance = (Z-p[:, 2])/np.maximum(v[:, 2], 1e-10)
        hit = p[:, :2]+distance[:, None]*v[:, :2]
        power = w*transmission(np.cos(i), n, 2*R*np.cos(refr))*(v[:, 2]>0)
        if area and not control:
            result += rings(np.linalg.norm(hit, axis=1), power)
        else:
            result += bins(*hit.T, power, 5, FINE)
    return result/(count*len(INDEX)*FINE**2)


def solve(g, count, rng, area, reps=1, control=False):
    assert count % (8*reps) == 0 or (area and count % reps == 0)
    assert not control or area
    if g is None:
        return sphere(count, rng, area, reps, control)
    return slab(g, count, rng, area, reps, control)
