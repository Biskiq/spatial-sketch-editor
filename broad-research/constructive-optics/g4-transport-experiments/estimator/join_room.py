"""Ending photons one bounce early: a falsification test in a closed box room with one box in it.

Light leaves a window pane, reflects off GGX lobes of low F0 any number of times, and we ask for the irradiance that
every reflection chain of at least one broad bounce leaves on cells of 12.5 cm. Three estimators of the same light:
  photons  every photon follows its lobe and lights the cell where it lands (production today)
  join     a photon leaves its landings, and every cell picks one of M of them per sample, by its light there, and sends
           one shadow ray. Segments of length r belong to the join by w(r) = r^4/(r^4+R^4) and to the photon by 1-w, so
           that 1/r^2 near an edge stays bounded and no density of paths is needed. Both parts estimate w and 1-w times
           the same integral, so their sum is unbiased for any R.
  wrong    the join without the photons' share 1-w: the control that has to fail.
Usage: join_room.py [roughness ...]"""
import sys, time
import numpy as np
from scipy.stats import qmc
ROOM = np.array([6., 3., 5.]); LO, HI = np.array([2.2, 0., 1.6]), np.array([3.4, 1.1, 2.6])
F0, BOUNCES, H = .04, 5, .125
rng = None
class Draws:
    """Twelve numbers for each path: a point of a scrambled Sobol set, or independent ones. Later draws are independent."""
    def __init__(self, k, sobol):
        self.p = np.random.default_rng(rng.integers(1 << 62)).random((k, 12)) if not sobol else qmc.Sobol(12, seed=np.random.default_rng(rng.integers(1 << 62))).random(k)
        self.at = np.arange(k); self.d = 0
    def pair(self):
        k = len(self.at)
        if self.d >= 12: return rng.random(k), rng.random(k)
        u = self.p[self.at, self.d], self.p[self.at, self.d + 1]; self.d += 2; return u
    def keep(self, k): self.at = self.at[k]
def dot(a, b): return np.einsum('ij,ij->i', a, b)
def slab(o, d):
    with np.errstate(divide='ignore', invalid='ignore'):
        a, b = (LO - o) / d, (HI - o) / d
    n, f = np.minimum(a, b).max(1), np.maximum(a, b).min(1)
    return np.where((n < f) & (n > 1e-6), n, np.inf), np.minimum(a, b).argmax(1)
def hit(o, d):
    """Distance, face (0-5 room, 6-11 box), inward normal."""
    with np.errstate(divide='ignore', invalid='ignore'):
        t = np.where(d > 0, (ROOM - o) / d, np.where(d < 0, -o / d, np.inf))
    t = np.where(t > 1e-7, t, np.inf)
    ax = t.argmin(1); i = np.arange(len(o)); far = t[i, ax]; s = d[i, ax] > 0
    n = np.zeros_like(o); n[i, ax] = np.where(s, -1., 1.); face = 2 * ax + s
    tb, ab = slab(o, d); inn = tb < far
    n[inn] = 0; sb = d[i, ab] > 0; n[i[inn], ab[inn]] = np.where(sb[inn], -1., 1.)
    return np.where(inn, tb, far), np.where(inn, 6 + 2 * ab + sb, face), n
def frame(n):
    a = np.where(np.abs(n[:, :1]) > .5, np.array([[0., 1., 0.]]), np.array([[1., 0., 0.]])); t = np.cross(n, a); t /= np.linalg.norm(t, axis=1)[:, None]
    return t, np.cross(n, t)
def lobe(wi, wo, n, a):
    h = wi + wo; h /= np.maximum(np.linalg.norm(h, axis=1), 1e-30)[:, None]
    i, o, m, c = dot(wi, n), dot(wo, n), dot(h, n), dot(wi, h); a2 = a * a
    ok = (i > 1e-6) & (o > 1e-6); i, o = np.maximum(i, 1e-6), np.maximum(o, 1e-6)
    D = a2 / (np.pi * ((m * m) * (a2 - 1) + 1) ** 2)
    V = .5 / (o * np.sqrt(i * i * (1 - a2) + a2) + i * np.sqrt(o * o * (1 - a2) + a2))
    return np.where(ok, D * V * (F0 + (1 - F0) * (1 - np.clip(c, 0, 1)) ** 5), 0), D, m, c
def bounce(wi, n, a, draws):
    """Direction by the normal distribution, and its weight f cos / pdf."""
    u, v = draws.pair(); c = np.sqrt((1 - u) / (1 + (a * a - 1) * u)); s = np.sqrt(1 - c * c); p = 2 * np.pi * v
    t, b = frame(n); h = (s * np.cos(p))[:, None] * t + (s * np.sin(p))[:, None] * b + c[:, None] * n
    wo = 2 * dot(wi, h)[:, None] * h - wi
    f, D, m, ch = lobe(wi, wo, n, a); o = dot(wo, n)
    return wo, np.where((o > 1e-6) & (ch > 1e-6), f * o * 4 * np.maximum(ch, 1e-9) / np.maximum(D * m, 1e-30), 0)
def launch(k, draws):
    """A pane in the wall x = 0, brighter towards the floor as a sky is through frosted glass; unit flux."""
    u, v = draws.pair(); o = np.stack([np.full(k, 1e-6), .9 + 1.5 * u, 1.2 + 2.2 * v], 1)
    u, v = draws.pair(); r = np.sqrt(u); d = np.stack([np.sqrt(1 - u), r * np.cos(2 * np.pi * v), r * np.sin(2 * np.pi * v)], 1)
    d2 = d.copy(); d2[:, 1] -= .7; d2 /= np.linalg.norm(d2, axis=1)[:, None]

    return o, d2, np.full(k, 1. / k)
# Receivers: cells of the six room faces.
CELLS, KEY = [], {}
for ax in range(3):
    p, q = [x for x in range(3) if x != ax]; np_, nq = int(ROOM[p] / H), int(ROOM[q] / H)
    for s in (0, 1):
        KEY[2 * ax + s] = (len(CELLS), p, q, np_, nq)
        for i in range(np_):
            for j in range(nq):
                c = np.zeros(3); c[ax] = ROOM[ax] * s; c[p] = i * H; c[q] = j * H; CELLS.append((c, ax, s, p, q))
C0 = np.array([c[0] for c in CELLS]); AX, SD, PP, QQ = (np.array([c[k] for c in CELLS]) for k in (1, 2, 3, 4)); NC = len(CELLS)
CN = np.zeros((NC, 3)); CN[np.arange(NC), AX] = np.where(SD == 1, -1., 1.)
def cell_of(face, x):
    out = np.full(len(x), -1)
    for f, (first, p, q, a, b) in KEY.items():
        m = face == f; out[m] = first + np.minimum((x[m, p] / H).astype(int), a - 1) * b + np.minimum((x[m, q] / H).astype(int), b - 1)
    return out
def solve(paths, a, R=None, samples=0, M=16, photons_share=True, sobol=False, lands_out=None):
    E = np.zeros(NC); lands = []; rays = 0
    draws = Draws(paths, sobol); o, d, w = launch(paths, draws)
    for step in range(BOUNCES + 1):
        t, face, n = hit(o, d); rays += len(o); x = o + t[:, None] * d
        if step:
            share = 1. if R is None else (R ** 4 / (t ** 4 + R ** 4) if photons_share else 0.)
            c = cell_of(face, x); k = c >= 0; np.add.at(E, c[k], (w * share)[k] / H ** 2)
        if step == BOUNCES: break
        if R is not None: lands.append((x, n, -d, w))
        wo, g = bounce(-d, n, a, draws); w = w * g
        k = w > 0; o, d, w = x[k] + 1e-6 * n[k], wo[k], w[k]; draws.keep(k)
        if step >= 2:
            s = np.clip(w / (w.mean() + 1e-30), .05, 1); k = rng.random(len(w)) < s; o, d, w = o[k], d[k], w[k] / s[k]; draws.keep(k)
    if R is not None:
        X, N, W, P = (np.concatenate([l[k] for l in lands]) for k in range(4))
        if lands_out is not None: lands_out.append((X, N, W, P))
        cdf = np.cumsum(P); total = cdf[-1]; cdf /= total      # landings in proportion to their light
        for _ in range(samples):
            at = C0.copy(); i = np.arange(NC); at[i, PP] += H * rng.random(NC); at[i, QQ] += H * rng.random(NC)
            free = ~((at > LO - 1e-9) & (at < HI + 1e-9)).all(1)
            S = np.zeros(NC); kept = np.zeros(NC, int); kv = np.zeros(NC)
            for _ in range(M):
                j = np.minimum(np.searchsorted(cdf, rng.random(NC)), len(P) - 1); v = X[j] - at; r2 = dot(v, v); r = np.sqrt(r2); v /= np.maximum(r, 1e-9)[:, None]
                f = lobe(W[j], -v, N[j], a)[0]
                val = np.maximum(dot(v, CN), 0) * np.maximum(-dot(v, N[j]), 0) * f * r2 / (r2 * r2 + R ** 4)
                S += val; take = rng.random(NC) * S < val; kept[take] = j[take]; kv[take] = val[take]
            v = X[kept] - at; r = np.linalg.norm(v, axis=1); v /= np.maximum(r, 1e-9)[:, None]
            t, _, _ = hit(at + 1e-6 * CN, v); rays += NC
            E += np.where(free & (S > 0) & (t > r - 1e-4), S / M * total / samples, 0)
    return E, rays
def goals(E):
    """Cells, squares of 1 m, whole faces."""
    out = [E]
    big, face = [], []
    for f, (first, p, q, a, b) in KEY.items():
        g = E[first:first + a * b].reshape(a, b); face.append(g.mean()); big += list(g[:a // 8 * 8, :b // 8 * 8].reshape(a // 8, 8, b // 8, 8).mean((1, 3)).ravel())
    return out + [np.array(big), np.array(face)]
ARMS = {
    'photons':        dict(paths=32768),
    'photons sobol':  dict(paths=32768, sobol=True),
    'join':           dict(paths=8192, R=.35, samples=4),
    'join sobol':     dict(paths=8192, R=.35, samples=4, sobol=True),
    'join sobol R.1': dict(paths=8192, R=.1, samples=4, sobol=True),
    'join sobol R.8': dict(paths=8192, R=.8, samples=4, sobol=True),
    'join sobol 32k': dict(paths=32768, R=.35, samples=4, sobol=True),
    'join sobol M64': dict(paths=8192, R=.35, samples=4, M=64, sobol=True),
    'wrong':          dict(paths=8192, R=.35, samples=4, photons_share=False, sobol=True),
}
if __name__ == '__main__':
    for rough in [float(v) for v in sys.argv[1:]] or [.85]:
        a, res = rough ** 2, {}
        for i, (name, arg) in enumerate([*ARMS.items(), ('reference', dict(paths=1 << 21))]):
            L = []; runs = 6 if name == 'reference' else 16; t = time.time()
            for s in range(runs):
                rng = np.random.default_rng([s, i, int(rough * 100)]); e, rays = solve(a=a, **arg); L.append(goals(e))
            res[name] = [np.array([l[k] for l in L]) for k in range(3)], rays, (time.time() - t) / runs
        ref = res['reference'][0]
        print(f'roughness {rough}: relative se of one run at cells, 1 m squares and faces; gain in variance x rays over photons; rms z; total light off')
        base = None
        for name in ARMS:
            v3, rays, sec = res[name]; row, gain = [], []
            for k in range(3):
                mr, vr = ref[k].mean(0), ref[k].var(0, ddof=1) / len(ref[k]); lit = mr > .02 * mr.max(); m, s2 = v3[k].mean(0), v3[k].var(0, ddof=1)
                rel = (s2[lit] / mr[lit] ** 2).mean(); row.append(np.sqrt(rel)); gain.append(rel * rays)
                if k == 1: z = np.sqrt((((m - mr) ** 2 / (s2 / len(v3[k]) + vr))[lit]).mean()); off = 100 * (m - mr)[lit].sum() / mr[lit].sum()
            base = base or gain
            print(f'  {name:15s} rays {rays:7d} se ' + ' '.join('%.4f' % r for r in row) + '  gain ' + ' '.join('%6.1f' % (b / g) for b, g in zip(base, gain)) + f'  z {z:.2f} off {off:+.2f}%')
