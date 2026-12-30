"""How much noise photons would keep if they only carried what a sum of few products a_k(in) b_k(out) leaves of a low
gloss lobe. GGX, Smith height-correlated, Schlick, F0 = 0.04. The products are fitted to f in the measure that counts:
the residual's variance under draws from f, the integral of (f - f~)^2 / f over both hemispheres with their cosines.
A bound for one bounce in the open: visibility, texture and cell size only add to it."""
import numpy as np
nt, naz = 24, 48
x, w = np.polynomial.legendre.leggauss(nt); mu, w = (x + 1) / 2, w / 2
phi = np.arange(naz) * 2 * np.pi / naz
def lobe(rough, F0=.04):
    a2 = rough ** 4; MI, MO, P = np.meshgrid(mu, mu, phi, indexing='ij'); si, so = np.sqrt(1 - MI ** 2), np.sqrt(1 - MO ** 2)
    hx, hy, hz = si + so * np.cos(P), so * np.sin(P), MI + MO; n = np.sqrt(hx * hx + hy * hy + hz * hz); nh, ih = hz / n, (si * hx + MI * hz) / n
    return a2 / (np.pi * (nh * nh * (a2 - 1) + 1) ** 2) * .5 / (MO * np.sqrt(MI * MI * (1 - a2) + a2) + MI * np.sqrt(MO * MO * (1 - a2) + a2)) * (F0 + (1 - F0) * (1 - ih) ** 5)
if __name__ == '__main__':
    print('roughness | noise kept (variance over that of plain photons) with 1, 3, 6, 10, 16, 25, 49 products')
    for r in (.4, .5, .6, .7, .85, .9, 1.):
        f = lobe(r); W = (w * mu)[:, None, None] * (w * mu)[None, :, None] * 2 * np.pi / naz
        F = np.fft.rfft(f, axis=2).real / naz; parts = []
        for m in range(F.shape[2]):
            s = np.sqrt(w * mu); U, S, V = np.linalg.svd(s[:, None] * F[:, :, m] * s[None, :])
            parts += [(sv, m, U[:, k] / s, V[k] / s) for k, sv in enumerate(S)]
        parts.sort(key=lambda p: -p[0]); left, used, g, i = [], 0, np.zeros_like(f), 0
        plain = (f * W).sum()
        for K in (1, 3, 6, 10, 16, 25, 49):
            while used < K:
                sv, m, u, v = parts[i]; i += 1; used += 1 if m == 0 else 2
                g += sv * np.outer(u, v)[:, :, None] * np.cos(m * phi) * (1 if m in (0, naz // 2) else 2)
            left.append(((f - g) ** 2 / f * W).sum() / plain)
        print(f'{r:9.2f} | ' + ' '.join('%.3f' % v for v in left))
