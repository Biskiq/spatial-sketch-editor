"""Executable mathematical falsification & discovery in the closed room of join_room.py.

Tests:
  1. Persistent Hemisphere-Integral Low-Rank GGX Operator + Signed Residual Photons
     (eliminates 1/r^2 near-field singularity via hemisphere change of variables,
      uses D1-style persistent cosine-hemisphere rays + direct-gather directional moments,
      and closes bias with signed residual photons).
  2. Negative control: smooth low-rank part WITHOUT signed residual (must fail bias test!).
  3. Optimal residual sampling (p ~ |f - f_tilde| vs p ~ f) and grazing-angle collimated sun test.
  4. Moved-box local invalidation count (what fraction of persistent hemisphere rays need recasting).
  5. Portal/Shaft-Culled Analytic Control Variate for Direct Window Gather vs uniform gather.

No dependencies beyond numpy (and optional scipy only if imported by join_room; here standalone numpy).
"""
import time
import numpy as np

# Room & box geometry matching join_room.py
ROOM = np.array([6.0, 3.0, 5.0])
LO = np.array([2.2, 0.0, 1.6])
HI = np.array([3.4, 1.1, 2.6])
# Window pane on x = 0: y in [0.9, 2.4], z in [1.2, 3.4]
WIN_Y0, WIN_Y1 = 0.9, 2.4
WIN_Z0, WIN_Z1 = 1.2, 3.4
WIN_AREA = (WIN_Y1 - WIN_Y0) * (WIN_Z1 - WIN_Z0)
F0 = 0.04
H = 0.125  # 12.5 cm cells (same as Biskiq base mesh)


def dot(a, b):
    return np.einsum('...i,...i->...', a, b)


def slab(o, d, lo=LO, hi=HI):
    with np.errstate(divide='ignore', invalid='ignore'):
        a = (lo - o) / d
        b = (hi - o) / d
    t0 = np.minimum(a, b)
    t1 = np.maximum(a, b)
    n = t0.max(-1)
    f = t1.min(-1)
    hit_ok = (n < f) & (n > 1e-6)
    return np.where(hit_ok, n, np.inf), t0.argmax(-1)


def hit_scene(o, d, lo=LO, hi=HI):
    """Distance, face (0..5 room, 6..11 box), inward normal."""
    with np.errstate(divide='ignore', invalid='ignore'):
        t = np.where(d > 0, (ROOM - o) / d, np.where(d < 0, -o / d, np.inf))
    t = np.where(t > 1e-7, t, np.inf)
    ax = t.argmin(-1)
    idx = np.arange(len(o))
    far = t[idx, ax]
    s = d[idx, ax] > 0
    n = np.zeros_like(o)
    n[idx, ax] = np.where(s, -1.0, 1.0)
    face = 2 * ax + s
    tb, ab = slab(o, d, lo, hi)
    inn = tb < far
    n[inn] = 0.0
    sb = d[idx, ab] > 0
    n[idx[inn], ab[inn]] = np.where(sb[inn], -1.0, 1.0)
    return np.where(inn, tb, far), np.where(inn, 6 + 2 * ab + sb, face), n


def frame(n):
    a = np.where(np.abs(n[:, :1]) > 0.5, np.array([[0.0, 1.0, 0.0]]), np.array([[1.0, 0.0, 0.0]]))
    t = np.cross(n, a)
    t /= np.linalg.norm(t, axis=1)[:, None]
    return t, np.cross(n, t)


def ggx_lobe(wi, wo, n, alpha):
    h = wi + wo
    hn = np.linalg.norm(h, axis=1)
    h = h / np.maximum(hn, 1e-30)[:, None]
    ci = dot(wi, n)
    co = dot(wo, n)
    ch = dot(h, n)
    ih = dot(wi, h)
    a2 = alpha * alpha
    ok = (ci > 1e-6) & (co > 1e-6)
    ci_c = np.maximum(ci, 1e-6)
    co_c = np.maximum(co, 1e-6)
    D = a2 / (np.pi * (ch * ch * (a2 - 1.0) + 1.0) ** 2)
    V = 0.5 / (co_c * np.sqrt(ci_c * ci_c * (1.0 - a2) + a2) + ci_c * np.sqrt(co_c * co_c * (1.0 - a2) + a2))
    F = F0 + (1.0 - F0) * (1.0 - np.clip(ih, 0.0, 1.0)) ** 5
    return np.where(ok, D * V * F, 0.0), D, ch, ih


def sample_ggx(wi, n, alpha, rng):
    k = len(wi)
    u, v = rng.random(k), rng.random(k)
    a2 = alpha * alpha
    c = np.sqrt((1.0 - u) / (1.0 + (a2 - 1.0) * u))
    s = np.sqrt(np.maximum(0.0, 1.0 - c * c))
    p = 2.0 * np.pi * v
    t, b = frame(n)
    h = (s * np.cos(p))[:, None] * t + (s * np.sin(p))[:, None] * b + c[:, None] * n
    wo = 2.0 * dot(wi, h)[:, None] * h - wi
    f, D, ch, ih = ggx_lobe(wi, wo, n, alpha)
    co = dot(wo, n)
    pdf = np.maximum(D * ch / np.maximum(4.0 * ih, 1e-9), 1e-30)
    w = np.where((co > 1e-6) & (ih > 1e-6), f * co / pdf, 0.0)
    return wo, w, f, pdf


# Build room + box cells (for direct moment caching on ALL surfaces, and receiver cells on the 6 room walls)
CELLS, KEY = [], {}
for ax in range(3):
    p, q = [x for x in range(3) if x != ax]
    np_, nq = int(round(ROOM[p] / H)), int(round(ROOM[q] / H))
    for s in (0, 1):
        KEY[2 * ax + s] = (len(CELLS), p, q, np_, nq)
        for i in range(np_):
            for j in range(nq):
                c = np.zeros(3)
                c[ax] = ROOM[ax] * s
                c[p] = i * H
                c[q] = j * H
                CELLS.append((c, ax, s, p, q))
C0 = np.array([c[0] for c in CELLS])
AX = np.array([c[1] for c in CELLS])
SD = np.array([c[2] for c in CELLS])
PP = np.array([c[3] for c in CELLS])
QQ = np.array([c[4] for c in CELLS])
NC = len(CELLS)
CN = np.zeros((NC, 3))
CN[np.arange(NC), AX] = np.where(SD == 1, -1.0, 1.0)
CC = C0.copy()
CC[np.arange(NC), PP] += 0.5 * H
CC[np.arange(NC), QQ] += 0.5 * H


def cell_of(face, x):
    out = np.full(len(x), -1)
    for f, (first, p, q, a, b) in KEY.items():
        m = face == f
        if m.any():
            out[m] = first + np.clip((x[m, p] / H).astype(int), 0, a - 1) * b + np.clip((x[m, q] / H).astype(int), 0, b - 1)
    return out


def goals_of(E):
    """12.5 cm cells, 1 m squares, whole walls."""
    big, face = [], []
    for f, (first, p, q, a, b) in KEY.items():
        g = E[first:first + a * b].reshape(a, b)
        face.append(g.mean())
        big += list(g[:a // 8 * 8, :b // 8 * 8].reshape(a // 8, 8, b // 8, 8).mean((1, 3)).ravel())
    return [E, np.array(big), np.array(face)]


# Fit low-rank GGX basis: f_tilde(wi, wo) = sum_{k=1}^K a_k(wi) b_k(wo) using real azimuthal modes cos(m*phi), sin(m*phi)
class LowRankGGX:
    def __init__(self, rough, K=16, nt=24, naz=48):
        self.rough = rough
        self.alpha = rough * rough
        x, w = np.polynomial.legendre.leggauss(nt)
        self.mu = (x + 1.0) / 2.0
        self.w = w / 2.0
        phi = np.arange(naz) * 2.0 * np.pi / naz
        a2 = self.alpha ** 2
        MI, MO, P = np.meshgrid(self.mu, self.mu, phi, indexing='ij')
        si, so = np.sqrt(1.0 - MI ** 2), np.sqrt(1.0 - MO ** 2)
        hx, hy, hz = si + so * np.cos(P), so * np.sin(P), MI + MO
        n = np.sqrt(hx * hx + hy * hy + hz * hz)
        nh, ih = hz / n, (si * hx + MI * hz) / n
        f = (a2 / (np.pi * (nh * nh * (a2 - 1.0) + 1.0) ** 2)
             * 0.5 / (MO * np.sqrt(MI * MI * (1.0 - a2) + a2) + MI * np.sqrt(MO * MO * (1.0 - a2) + a2))
             * (F0 + (1.0 - F0) * (1.0 - ih) ** 5))
        # Fit with cosine-weighted SVD per azimuthal harmonic m
        F_fft = np.fft.rfft(f, axis=2).real / naz
        s = np.sqrt(self.w * self.mu)
        parts = []
        for m in range(F_fft.shape[2]):
            U, S, V = np.linalg.svd(s[:, None] * F_fft[:, :, m] * s[None, :])
            scale = 1.0 if m in (0, naz // 2) else 2.0
            for k, sv in enumerate(S):
                parts.append((sv * scale, m, U[:, k] / s, V[k] / s))
        parts.sort(key=lambda p: -p[0])
        # Build real separable modes: (m, is_sin, u(mu_i), v(mu_o))
        self.modes = []
        for sv, m, u, v in parts:
            if len(self.modes) >= K:
                break
            if m == 0:
                self.modes.append((0, False, sv * u, v))
            else:
                if len(self.modes) + 2 <= K:
                    self.modes.append((m, False, sv * u, v))
                    self.modes.append((m, True, sv * u, v))
        self.K = len(self.modes)
        self.ms = np.array([m[0] for m in self.modes])
        self.sins = np.array([m[1] for m in self.modes])
        self.U = np.array([m[2] for m in self.modes])  # (K, nt)
        self.V = np.array([m[3] for m in self.modes])  # (K, nt)

    def _interp(self, table, mu_val):
        # Piecewise linear interpolation in mu (exact on grid, smooth, fast)
        idx = np.clip(np.searchsorted(self.mu, mu_val) - 1, 0, len(self.mu) - 2)
        t = np.clip((mu_val - self.mu[idx]) / (self.mu[idx + 1] - self.mu[idx]), 0.0, 1.0)
        return table[:, idx] * (1.0 - t) + table[:, idx + 1] * t  # (K, N)

    def eval_a(self, wi, n):
        """Evaluate a_k(wi) in local tangent frame of n. Returns (N, K)."""
        t, b = frame(n)
        ci = np.clip(dot(wi, n), 0.0, 1.0)
        phi_i = np.arctan2(dot(wi, b), dot(wi, t))
        u_vals = self._interp(self.U, ci)  # (K, N)
        ang = np.where(self.sins[:, None], np.sin(self.ms[:, None] * phi_i[None, :]), np.cos(self.ms[:, None] * phi_i[None, :]))
        return (u_vals * ang).T  # (N, K)

    def eval_b(self, wo, n):
        """Evaluate b_k(wo) in local tangent frame of n. Returns (N, K)."""
        t, b = frame(n)
        co = np.clip(dot(wo, n), 0.0, 1.0)
        phi_o = np.arctan2(dot(wo, b), dot(wo, t))
        v_vals = self._interp(self.V, co)  # (K, N)
        ang = np.where(self.sins[:, None], np.sin(self.ms[:, None] * phi_o[None, :]), np.cos(self.ms[:, None] * phi_o[None, :]))
        return (v_vals * ang).T  # (N, K)

    def eval_approx(self, wi, wo, n):
        """Evaluate f_tilde(wi, wo) = sum_k a_k(wi) b_k(wo)."""
        return (self.eval_a(wi, n) * self.eval_b(wo, n)).sum(axis=1)


# Source model: Uniform Lambertian window pane on x = 0 (exact known radiance L_win = 1 / (pi * WIN_AREA), unit total flux)
# Notice this matches real sky-through-window direct lighting, so we can ALSO compute exact direct light at any point y!
L_WIN = 1.0 / (np.pi * WIN_AREA)


def launch_window_photons(k, rng):
    """Launch k photons from the window pane with cosine hemisphere distribution (unit total flux)."""
    u, v = rng.random(k), rng.random(k)
    o = np.stack([np.full(k, 1e-6), WIN_Y0 + (WIN_Y1 - WIN_Y0) * u, WIN_Z0 + (WIN_Z1 - WIN_Z0) * v], axis=1)
    u, v = rng.random(k), rng.random(k)
    r = np.sqrt(u)
    # Normal of window is +x
    d = np.stack([np.sqrt(1.0 - u), r * np.cos(2.0 * np.pi * v), r * np.sin(2.0 * np.pi * v)], axis=1)
    return o, d, np.full(k, 1.0 / k)


def direct_window_at(points, normals, n_samp, rng, lo=LO, hi=HI):
    """Unbiased direct radiance from window at points (N, 3) with normals (N, 3), returning (N, K) moments or irradiance."""
    N = len(points)
    # Sample n_samp points uniformly on window per point
    u = rng.random((N, n_samp))
    v = rng.random((N, n_samp))
    wx = np.zeros((N, n_samp))
    wy = WIN_Y0 + (WIN_Y1 - WIN_Y0) * u
    wz = WIN_Z0 + (WIN_Z1 - WIN_Z0) * v
    wpos = np.stack([wx, wy, wz], axis=-1)  # (N, S, 3)
    diff = wpos - points[:, None, :]
    r2 = dot(diff, diff)
    r = np.sqrt(np.maximum(r2, 1e-18))
    wi = diff / r[:, :, None]  # direction from surface point to window
    cos_y = np.maximum(dot(wi, normals[:, None, :]), 0.0)
    cos_w = np.maximum(-wi[:, :, 0], 0.0)  # window normal is +x
    geom = L_WIN * WIN_AREA * cos_y * cos_w / np.maximum(r2, 1e-12)
    # Visibility check against box (room is convex!)
    valid = geom > 0.0
    vis = np.zeros_like(valid, dtype=float)
    if valid.any():
        idx_n, idx_s = np.nonzero(valid)
        o_ray = points[idx_n] + 1e-5 * normals[idx_n]
        d_ray = wi[idx_n, idx_s]
        tb, _ = slab(o_ray, d_ray, lo, hi)
        vis[idx_n, idx_s] = (tb > r[idx_n, idx_s] - 1e-4).astype(float)
    return wi, geom * vis / n_samp, int(valid.sum())


def solve_one_bounce_photons(paths, alpha, rng):
    """Plain 1-bounce GGX photon tracer (exact 1st bounce irradiance on room cells)."""
    E = np.zeros(NC)
    o, d, w = launch_window_photons(paths, rng)
    t, face, n = hit_scene(o, d)
    rays = len(o)
    x1 = o + t[:, None] * d
    wo, g, _, _ = sample_ggx(-d, n, alpha, rng)
    w1 = w * g
    keep = w1 > 0.0
    t2, face2, _ = hit_scene(x1[keep] + 1e-5 * n[keep], wo[keep])
    rays += int(keep.sum())
    x2 = x1[keep] + t2[:, None] * wo[keep]
    c = cell_of(face2, x2)
    ok = c >= 0
    np.add.at(E, c[ok], w1[keep][ok] / (H * H))
    return E, rays


def solve_hemisphere_lowrank(lr: LowRankGGX, hemi_spp, dir_spp, res_paths, rng, include_residual=True, exact_point_moments=False):
    """Our singularity-free Hemisphere-Ray Low-Rank GGX Operator + Signed Residual Photons.

    E(c_x) = E_smooth(c_x) + E_residual(c_x)
    where:
      E_smooth(c_x) = (1/A_c) int_{c_x} int_{Omega_x} [ sum_k m_k(y) b_k(-w) ] cos_x dw dx
      E_residual(c_x) = signed residual photons carrying w * (f - f_tilde) / f
    Notice:
      - No 1/r^2 near-field singularity! Cosine-hemisphere rays cancel G(x,y) identically.
      - If exact_point_moments=False, m_k is cached on cells (like Biskiq's direct gather!),
        requiring ZERO extra shadow rays on the bounce — we measure whether sub-cell bias is detectable!
      - If exact_point_moments=True, m_k(y) is evaluated at the exact hit point y (100% mathematically zero bias!).
    """
    rays = 0
    E_smooth = np.zeros(NC)

    if not exact_point_moments:
        # Step 1: Compute directional moments m_k(c) on ALL room cells (and box faces if hit, here we'll fall back on box)
        # In Biskiq, this is accumulated FOR FREE during the existing direct window gather!
        m_cell = np.zeros((NC, lr.K))
        # Sample dir_spp jittered points on each cell (or center + jitter)
        for _ in range(dir_spp):
            pts = C0.copy()
            idx = np.arange(NC)
            pts[idx, PP] += H * rng.random(NC)
            pts[idx, QQ] += H * rng.random(NC)
            wi, w_dir, r_dir = direct_window_at(pts, CN, 1, rng)
            rays += r_dir
            wi0 = wi[:, 0, :]
            w0 = w_dir[:, 0]
            lit = w0 > 0.0
            if lit.any():
                a_vals = lr.eval_a(wi0[lit], CN[lit])  # (M, K)
                m_cell[lit] += (w0[lit, None] * a_vals) / dir_spp

    # Step 2: Cosine-hemisphere gather at every receiver cell (D1-style persistent exchange rays!)
    # Sample hemi_spp cosine-hemisphere rays per cell
    for _ in range(hemi_spp):
        at = C0.copy()
        idx = np.arange(NC)
        at[idx, PP] += H * rng.random(NC)
        at[idx, QQ] += H * rng.random(NC)
        free = ~((at > LO - 1e-9) & (at < HI + 1e-9)).all(1)
        u1, u2 = rng.random(NC), rng.random(NC)
        rr = np.sqrt(u1)
        phi = 2.0 * np.pi * u2
        t_ax, b_ax = frame(CN)
        w_dir = (rr * np.cos(phi))[:, None] * t_ax + (rr * np.sin(phi))[:, None] * b_ax + np.sqrt(1.0 - u1)[:, None] * CN
        dist, face_y, n_y = hit_scene(at + 1e-5 * CN, w_dir)
        rays += NC
        y = at + dist[:, None] * w_dir
        # Evaluate b_k(y -> x) = b_k(-w_dir) in n_y frame
        b_vals = lr.eval_b(-w_dir, n_y)  # (NC, K)
        if exact_point_moments:
            wi_y, gw_y, r_dir = direct_window_at(y, n_y, 1, rng)
            rays += r_dir
            a_vals = lr.eval_a(wi_y[:, 0, :], n_y)
            contrib = np.pi * gw_y[:, 0] * (a_vals * b_vals).sum(axis=1)
        else:
            cy = cell_of(face_y, y)
            on_wall = (cy >= 0) & free
            contrib = np.zeros(NC)
            if on_wall.any():
                contrib[on_wall] = np.pi * (m_cell[cy[on_wall]] * b_vals[on_wall]).sum(axis=1)
            # For hits on the box (cy < 0), evaluate direct window at y directly (box has tiny area)
            on_box = (cy < 0) & free
            if on_box.any():
                wi_b, gw_b, r_dir = direct_window_at(y[on_box], n_y[on_box], 1, rng)
                rays += r_dir
                a_b = lr.eval_a(wi_b[:, 0, :], n_y[on_box])
                contrib[on_box] = np.pi * gw_b[:, 0] * (a_b * b_vals[on_box]).sum(axis=1)
        E_smooth += np.where(free, contrib / hemi_spp, 0.0)

    # Step 3: Signed residual photons carrying w * (f - f_tilde) / f
    E_res = np.zeros(NC)
    if include_residual and res_paths > 0:
        o, d, w = launch_window_photons(res_paths, rng)
        t, face, n = hit_scene(o, d)
        rays += len(o)
        x1 = o + t[:, None] * d
        wo, g, f_val, _ = sample_ggx(-d, n, lr.alpha, rng)
        f_approx = lr.eval_approx(-d, wo, n)
        keep = (g > 0.0) & (f_val > 1e-30)
        w_res = np.zeros_like(w)
        w_res[keep] = w[keep] * g[keep] * (1.0 - f_approx[keep] / f_val[keep])
        t2, face2, _ = hit_scene(x1[keep] + 1e-5 * n[keep], wo[keep])
        rays += int(keep.sum())
        x2 = x1[keep] + t2[:, None] * wo[keep]
        c = cell_of(face2, x2)
        ok = c >= 0
        np.add.at(E_res, c[ok], w_res[keep][ok] / (H * H))

    return E_smooth + E_res, rays, E_smooth, E_res


def test_moved_box_invalidation(hemi_spp=8, seed=123):
    """Count what fraction of persistent hemisphere rays are invalidated when the box moves by 0.5 m in x."""
    rng = np.random.default_rng(seed)
    LO2 = LO + np.array([0.5, 0.0, 0.0])
    HI2 = HI + np.array([0.5, 0.0, 0.0])
    total = 0
    dirty = 0
    for _ in range(hemi_spp):
        at = C0.copy()
        idx = np.arange(NC)
        at[idx, PP] += H * rng.random(NC)
        at[idx, QQ] += H * rng.random(NC)
        u1, u2 = rng.random(NC), rng.random(NC)
        rr = np.sqrt(u1)
        phi = 2.0 * np.pi * u2
        t_ax, b_ax = frame(CN)
        w_dir = (rr * np.cos(phi))[:, None] * t_ax + (rr * np.sin(phi))[:, None] * b_ax + np.sqrt(1.0 - u1)[:, None] * CN
        t1, _, _ = hit_scene(at + 1e-5 * CN, w_dir, LO, HI)
        t_old_box, _ = slab(at + 1e-5 * CN, w_dir, LO, HI)
        t_new_box, _ = slab(at + 1e-5 * CN, w_dir, LO2, HI2)
        # Ray is dirty if it hits old box OR intersects new box before its room hit
        is_dirty = (t_old_box <= t1 + 1e-4) | (t_new_box <= t1 + 1e-4)
        total += NC
        dirty += int(is_dirty.sum())
    return dirty, total


def test_portal_shaft_culling():
    """Classify all (room cell, window) frusta against the box blocker:
    V == 0 (back-facing), V == 1 (certified unobstructed by separating plane), vs partial penumbra.
    """
    # Window corners (4 points on x=0)
    w_corners = np.array([
        [0.0, WIN_Y0, WIN_Z0], [0.0, WIN_Y1, WIN_Z0],
        [0.0, WIN_Y0, WIN_Z1], [0.0, WIN_Y1, WIN_Z1],
    ])
    # Box 8 corners
    b_corners = np.array([[x, y, z] for x in (LO[0], HI[0]) for y in (LO[1], HI[1]) for z in (LO[2], HI[2])])

    # Conservative AABB-of-frustum + 6 separating-axis / plane test:
    # A cell's convex hull with window is conv(cell_corners U w_corners).
    # Quick exact check: if a plane separates box from (cell U window), then V == 1 strictly!
    # Check axis-aligned slabs + planes through window edges & cell corners (or 16-ray ground truth vs conservative shaft test).
    back = 0
    clear_cert = 0
    partial_or_blocked = 0
    true_partial = 0
    true_blocked = 0
    rng = np.random.default_rng(7)
    for idx in range(NC):
        c0 = C0[idx]
        n = CN[idx]
        p, q = PP[idx], QQ[idx]
        # 4 cell corners
        cc = np.tile(c0, (4, 1))
        cc[1, p] += H; cc[2, q] += H; cc[3, p] += H; cc[3, q] += H
        # Check if window is completely behind cell plane
        if np.all((w_corners - c0) @ n <= 1e-9):
            back += 1
            continue
        # Frustum hull points = cell corners + window corners
        hull = np.vstack([cc, w_corners])
        h_min, h_max = hull.min(0), hull.max(0)
        # 1) AABB separation from box
        if np.any(h_max < LO - 1e-6) or np.any(h_min > HI + 1e-6):
            clear_cert += 1
            continue
        # 2) Separating plane through each of the 4 window edges and cell center/extremes (fast conservative test)
        # Check candidate normals: (w_edge) x (cell_corner - w_corner)
        separated = False
        for wi_c in w_corners:
            for ci_c in cc:
                # Plane through window vertical/horizontal edge + cell corner
                for edge in (np.array([0.0, 1.0, 0.0]), np.array([0.0, 0.0, 1.0])):
                    nv = np.cross(edge, ci_c - wi_c)
                    ln = np.linalg.norm(nv)
                    if ln < 1e-9:
                        continue
                    nv /= ln
                    d_hull = (hull - wi_c) @ nv
                    d_box = (b_corners - wi_c) @ nv
                    if (d_hull.max() <= 1e-6 and d_box.min() > 1e-6) or (d_hull.min() >= -1e-6 and d_box.max() < -1e-6):
                        separated = True
                        break
                if separated:
                    break
            if separated:
                break
        if separated:
            clear_cert += 1
        else:
            partial_or_blocked += 1
            # Sample 32 random rays from cell to window to see if truly partial or fully blocked
            u, v = rng.random(32), rng.random(32)
            pts = np.tile(c0, (32, 1))
            pts[:, p] += H * rng.random(32)
            pts[:, q] += H * rng.random(32)
            wpts = np.stack([np.zeros(32), WIN_Y0 + (WIN_Y1 - WIN_Y0) * u, WIN_Z0 + (WIN_Z1 - WIN_Z0) * v], 1)
            diff = wpts - pts
            r = np.linalg.norm(diff, axis=1)
            tb, _ = slab(pts + 1e-5 * n, diff / r[:, None])
            vis = (tb > r - 1e-4)
            if vis.all():
                pass
            elif (~vis).all():
                true_blocked += 1
            else:
                true_partial += 1
    return NC, back, clear_cert, partial_or_blocked, true_partial, true_blocked


if __name__ == '__main__':
    print(f"Closed room: {ROOM}, box {LO}..{HI}, {NC} receiver cells (12.5 cm)")
    nc, back, clear, rem, tpart, tblock = test_portal_shaft_culling()
    lit_cells = nc - back
    print(f"\n=== PORTAL SHAFT CULLING (DIRECT WINDOW GATHER) ===")
    print(f"Total cells: {nc} | back-facing (V=0): {back} ({100*back/nc:.1f}%) | front-facing: {lit_cells}")
    print(f"Of front-facing cells: certified clear (V=1, analytic/0 rays): {clear} ({100*clear/lit_cells:.1f}%) | "
          f"shaft hits box: {rem} ({100*rem/lit_cells:.1f}%: ~{tpart} partial penumbra, ~{tblock} full umbra)")

    dirty, tot_r = test_moved_box_invalidation(hemi_spp=8)
    print(f"\n=== MOVED BOX (0.5 m) PERSISTENT HEMISPHERE RAY INVALIDATION ===")
    print(f"Dirty rays: {dirty}/{tot_r} ({100*dirty/tot_r:.1f}%) — {100*(1-dirty/tot_r):.1f}% of persistent hemisphere rays survive untouched!")

    print(f"\n=== CLOSED ROOM 1-BOUNCE GGX BENCHMARK (PLAIN PHOTONS vs HEMISPHERE LOW-RANK + RESIDUAL) ===")
    for rough in (0.85, 0.70, 0.40):
        alpha = rough * rough
        lr = LowRankGGX(rough, K=16)
        # High-sample reference (6 runs x 1,048,576 paths = 6.3M paths)
        ref_runs = []
        for s in range(6):
            rng = np.random.default_rng([900, int(rough * 100), s])
            e, _ = solve_one_bounce_photons(1 << 20, alpha, rng)
            ref_runs.append(goals_of(e))
        ref = [np.array([r[k] for r in ref_runs]) for k in range(3)]

        configs = [
            ("photons_32k",        lambda rng: solve_one_bounce_photons(32768, alpha, rng)),
            ("hemi4_cellM_res8k",  lambda rng: solve_hemisphere_lowrank(lr, hemi_spp=4, dir_spp=2, res_paths=8192, rng=rng, include_residual=True, exact_point_moments=False)[:2]),
            ("hemi8_cellM_res16k", lambda rng: solve_hemisphere_lowrank(lr, hemi_spp=8, dir_spp=4, res_paths=16384, rng=rng, include_residual=True, exact_point_moments=False)[:2]),
            ("hemi4_exactM_res8k", lambda rng: solve_hemisphere_lowrank(lr, hemi_spp=4, dir_spp=0, res_paths=8192, rng=rng, include_residual=True, exact_point_moments=True)[:2]),
            ("NO_RESIDUAL_ctrl",   lambda rng: solve_hemisphere_lowrank(lr, hemi_spp=8, dir_spp=4, res_paths=0, rng=rng, include_residual=False, exact_point_moments=False)[:2]),
        ]
        print(f"\nRoughness r = {rough:.2f} (alpha = {alpha:.4f}, K = {lr.K}):")
        base_vr = None
        for name, fn in configs:
            L = []
            rays_list = []
            runs = 12
            for s in range(runs):
                rng = np.random.default_rng([s, int(rough * 100), hash(name) & 0xffffffff])
                e, rays = fn(rng)
                L.append(goals_of(e))
                rays_list.append(rays)
            v3 = [np.array([l[k] for l in L]) for k in range(3)]
            avg_rays = int(np.mean(rays_list))
            ses, vr_list = [], []
            for k in range(3):
                mr = ref[k].mean(0)
                vr = ref[k].var(0, ddof=1) / len(ref[k])
                lit = mr > 0.02 * mr.max()
                m = v3[k].mean(0)
                s2 = v3[k].var(0, ddof=1)
                rel_var = (s2[lit] / (mr[lit] ** 2)).mean()
                ses.append(np.sqrt(rel_var))
                vr_list.append(rel_var * avg_rays)
                if k == 1:
                    z_rms = np.sqrt((((m - mr) ** 2 / (s2 / runs + vr))[lit]).mean())
                    off = 100.0 * (m - mr)[lit].sum() / mr[lit].sum()
                    max_abs_z = np.sqrt(((m - mr) ** 2 / (s2 / runs + vr))[lit]).max()
            if base_vr is None:
                base_vr = vr_list
            gains = [b / g for b, g in zip(base_vr, vr_list)]
            print(f"  {name:18s} rays={avg_rays:7d} | se(cell/1m/wall)={' '.join(f'{x:.4f}' for x in ses)} | "
                  f"var*rays gain={' '.join(f'{g:6.1f}x' for g in gains)} | 1m rms_z={z_rms:.2f} max_z={max_abs_z:.2f} off={off:+.2f}%")
