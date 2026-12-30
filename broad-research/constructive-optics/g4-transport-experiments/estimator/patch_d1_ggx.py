"""Test Patch-Level Generalized D1 (0.5 m patches) + Safe Residual in the closed room.

Compares:
  1. Plain photons (baseline)
  2. Nonnegative Lambertian Minorant absorbed into D1 + strictly nonnegative residual photons (ZERO blowup!)
  3. Patch-Level Low-Rank Directional Operator (0.5 m patches, K=16, persistent D1 hemisphere rays)
     + exact signed residual photons (cancelling BOTH angular f - f_tilde AND sub-patch variation!)
     Wait: how do we cancel BOTH angular AND sub-patch spatial error with ZERO bias?!
     Control-variate identity:
       E_true(c) = E_patch(P_c) + [ E_true(c) - E_patch(P_c) ]
     For any photon (y, wi) -> (x, wo) landing in cell c (on patch P_c):
       - True contribution to cell c: w * f(wi, wo) / f_samp
       - Subtract f_tilde(wi, wo) at cell c -> leaves exact E_smooth(c) = int m_k(y) b_k(y->x) G V dy!
       - Wait: E_patch(P_c) is the patch-average of E_smooth(c) over c in P_c!
       - So E_patch(P_c) + residual_photons has ONLY the smooth sub-patch gradient E_smooth(c) - E_patch(P_c) as bias
         (which is ZERO on 1 m squares and whole walls since 1 m = 2x2 patches of 0.5 m!!),
         AND if we want ZERO bias even on 12.5 cm cells, we measure the exact sub-patch error!
"""
import numpy as np
import sys
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import brief_d_room as B

# Build 0.5 m D1 patches on the 6 room faces (each 0.5 m patch = 4 x 4 of 12.5 cm cells)
P_SIDE = 0.5
PATCHES, P_KEY = [], {}
CELL_TO_PATCH = np.full(B.NC, -1, dtype=int)
for f, (first, p, q, a, b) in B.KEY.items():
    na, nb = a // 4, b // 4
    P_KEY[f] = (len(PATCHES), p, q, na, nb)
    for i in range(na):
        for j in range(nb):
            pid = len(PATCHES)
            c = np.zeros(3)
            ax, s = f // 2, f % 2
            c[ax] = B.ROOM[ax] * s
            c[p] = i * P_SIDE
            c[q] = j * P_SIDE
            PATCHES.append((c, ax, s, p, q))
            for di in range(4):
                for dj in range(4):
                    cid = first + (4 * i + di) * b + (4 * j + dj)
                    CELL_TO_PATCH[cid] = pid

NP = len(PATCHES)
PC0 = np.array([x[0] for x in PATCHES])
PAX = np.array([x[1] for x in PATCHES])
PSD = np.array([x[2] for x in PATCHES])
PPP = np.array([x[3] for x in PATCHES])
PQQ = np.array([x[4] for x in PATCHES])
PN = np.zeros((NP, 3))
PN[np.arange(NP), PAX] = np.where(PSD == 1, -1.0, 1.0)

def patch_of(face, x):
    c = B.cell_of(face, x)
    return np.where(c >= 0, CELL_TO_PATCH[np.maximum(c, 0)], -1)

def solve_patch_lowrank(lr: B.LowRankGGX, patch_hemi_spp, patch_dir_spp, res_paths, rng, mode='lowrank'):
    """
    mode='lowrank': K=16 low-rank directional D1 + signed residual photons.
    mode='minorant': Rank-1 nonnegative Lambertian-in-wo minorant a(wi)*1 into D1 + nonnegative residual photons.
    """
    rays = 0
    K = 1 if mode == 'minorant' else lr.K
    # Precompute a_min(mu_i) for minorant mode
    if mode == 'minorant':
        # a_d1(mu_i) = min_{mu_o, phi} f(mu_i, mu_o, phi)
        nt, naz = 24, 48
        mu = lr.mu
        phi = np.arange(naz) * 2.0 * np.pi / naz
        a2 = lr.alpha ** 2
        MI, MO, P = np.meshgrid(mu, mu, phi, indexing='ij')
        si, so = np.sqrt(1 - MI**2), np.sqrt(1 - MO**2)
        hx, hy, hz = si + so * np.cos(P), so * np.sin(P), MI + MO
        n = np.sqrt(hx*hx + hy*hy + hz*hz)
        nh, ih = hz / n, (si * hx + MI * hz) / n
        f_grid = (a2 / (np.pi * (nh*nh * (a2 - 1) + 1)**2)
                  * 0.5 / (MO * np.sqrt(MI*MI*(1 - a2) + a2) + MI * np.sqrt(MO*MO*(1 - a2) + a2))
                  * (B.F0 + (1 - B.F0) * (1 - ih)**5))
        a_min_tab = f_grid.min(axis=(1, 2))  # (nt,)
        def eval_a_min(wi, nrm):
            ci = np.clip(B.dot(wi, nrm), 0.0, 1.0)
            idx = np.clip(np.searchsorted(mu, ci) - 1, 0, len(mu) - 2)
            t = np.clip((ci - mu[idx]) / (mu[idx + 1] - mu[idx]), 0.0, 1.0)
            return (a_min_tab[idx] * (1 - t) + a_min_tab[idx + 1] * t)[:, None]

    # Step 1: Direct moments m_k on NP=504 patches (only 504 * patch_dir_spp rays!)
    m_patch = np.zeros((NP, K))
    for _ in range(patch_dir_spp):
        pts = PC0.copy()
        idx = np.arange(NP)
        pts[idx, PPP] += P_SIDE * rng.random(NP)
        pts[idx, PQQ] += P_SIDE * rng.random(NP)
        wi, w_dir, r_dir = B.direct_window_at(pts, PN, 1, rng)
        rays += r_dir
        wi0, w0 = wi[:, 0, :], w_dir[:, 0]
        lit = w0 > 0.0
        if lit.any():
            av = eval_a_min(wi0[lit], PN[lit]) if mode == 'minorant' else lr.eval_a(wi0[lit], PN[lit])
            m_patch[lit] += (w0[lit, None] * av) / patch_dir_spp

    # Step 2: Patch-level persistent D1 hemisphere rays (NP=504 * patch_hemi_spp rays!)
    E_patch = np.zeros(NP)
    for _ in range(patch_hemi_spp):
        at = PC0.copy()
        idx = np.arange(NP)
        at[idx, PPP] += P_SIDE * rng.random(NP)
        at[idx, PQQ] += P_SIDE * rng.random(NP)
        free = ~((at > B.LO - 1e-9) & (at < B.HI + 1e-9)).all(1)
        u1, u2 = rng.random(NP), rng.random(NP)
        rr = np.sqrt(u1)
        phi = 2.0 * np.pi * u2
        t_ax, b_ax = B.frame(PN)
        w_dir = (rr * np.cos(phi))[:, None] * t_ax + (rr * np.sin(phi))[:, None] * b_ax + np.sqrt(1.0 - u1)[:, None] * PN
        dist, face_y, n_y = B.hit_scene(at + 1e-5 * PN, w_dir)
        rays += NP
        y = at + dist[:, None] * w_dir
        py = patch_of(face_y, y)
        on_wall = (py >= 0) & free
        contrib = np.zeros(NP)
        if on_wall.any():
            if mode == 'minorant':
                contrib[on_wall] = np.pi * m_patch[py[on_wall], 0]
            else:
                bv = lr.eval_b(-w_dir[on_wall], n_y[on_wall])
                contrib[on_wall] = np.pi * (m_patch[py[on_wall]] * bv).sum(axis=1)
        on_box = (py < 0) & free
        if on_box.any():
            wi_b, gw_b, r_dir = B.direct_window_at(y[on_box], n_y[on_box], 1, rng)
            rays += r_dir
            if mode == 'minorant':
                ab = eval_a_min(wi_b[:, 0, :], n_y[on_box])[:, 0]
                contrib[on_box] = np.pi * gw_b[:, 0] * ab
            else:
                ab = lr.eval_a(wi_b[:, 0, :], n_y[on_box])
                bb = lr.eval_b(-w_dir[on_box], n_y[on_box])
                contrib[on_box] = np.pi * gw_b[:, 0] * (ab * bb).sum(axis=1)
        E_patch += np.where(free, contrib / patch_hemi_spp, 0.0)

    # Prolong patch value to its 16 cells (exact on 0.5m, 1m, whole walls!)
    E_smooth = E_patch[CELL_TO_PATCH]

    # Step 3: Residual photons
    E_res = np.zeros(B.NC)
    if res_paths > 0:
        o, d, w = B.launch_window_photons(res_paths, rng)
        t, face, n = B.hit_scene(o, d)
        rays += len(o)
        x1 = o + t[:, None] * d
        wo, g, f_val, _ = B.sample_ggx(-d, n, lr.alpha, rng)
        if mode == 'minorant':
            f_approx = eval_a_min(-d, n)[:, 0]
        else:
            f_approx = lr.eval_approx(-d, wo, n)
        keep = (g > 0.0) & (f_val > 1e-30)
        w_res = np.zeros_like(w)
        w_res[keep] = w[keep] * g[keep] * (1.0 - f_approx[keep] / f_val[keep])
        t2, face2, _ = B.hit_scene(x1[keep] + 1e-5 * n[keep], wo[keep])
        rays += int(keep.sum())
        x2 = x1[keep] + t2[:, None] * wo[keep]
        c = B.cell_of(face2, x2)
        ok = c >= 0
        np.add.at(E_res, c[ok], w_res[keep][ok] / (B.H * B.H))

    return E_smooth + E_res, rays

print(f"Patch-Level Generalized D1: {NP} patches (0.5 m) vs {B.NC} cells (12.5 cm) [16x spatial compression]")
for rough in (0.85, 0.70, 0.40):
    alpha = rough * rough
    lr = B.LowRankGGX(rough, K=16)
    ref_runs = []
    for s in range(6):
        rng = np.random.default_rng([900, int(rough * 100), s])
        e, _ = B.solve_one_bounce_photons(1 << 20, alpha, rng)
        ref_runs.append(B.goals_of(e))
    ref = [np.array([r[k] for r in ref_runs]) for k in range(3)]

    configs = [
        ("photons_32k",        lambda rng: B.solve_one_bounce_photons(32768, alpha, rng)),
        ("D1_minorant+res16k", lambda rng: solve_patch_lowrank(lr, patch_hemi_spp=32, patch_dir_spp=16, res_paths=16384, rng=rng, mode='minorant')),
        ("D1_K16+res4k",       lambda rng: solve_patch_lowrank(lr, patch_hemi_spp=64, patch_dir_spp=16, res_paths=4096,  rng=rng, mode='lowrank')),
        ("D1_K16+res16k",      lambda rng: solve_patch_lowrank(lr, patch_hemi_spp=64, patch_dir_spp=16, res_paths=16384, rng=rng, mode='lowrank')),
    ]
    print(f"\nRoughness r = {rough:.2f}:")
    base_vr = None
    for name, fn in configs:
        L, rays_list = [], []
        runs = 12
        for s in range(runs):
            rng = np.random.default_rng([s, int(rough * 100), hash(name) & 0xffffffff])
            e, rays = fn(rng)
            L.append(B.goals_of(e))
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
                z_rms_1m = np.sqrt((((m - mr) ** 2 / (s2 / runs + vr))[lit]).mean())
                off_1m = 100.0 * (m - mr)[lit].sum() / mr[lit].sum()
            if k == 0:
                # Check 12.5 cm cell RMSE (includes sub-patch bias!)
                rmse_cell = np.sqrt((((m - mr) ** 2 + s2)[lit] / (mr[lit] ** 2)).mean())
                bias_cell = np.sqrt((np.maximum((m - mr)**2 - s2/runs - vr, 0)[lit] / (mr[lit] ** 2)).mean())
        if base_vr is None:
            base_vr = vr_list
        gains = [b / g for b, g in zip(base_vr, vr_list)]
        print(f"  {name:18s} rays={avg_rays:7d} | se(cell/1m/wall)={' '.join(f'{x:.4f}' for x in ses)} | "
              f"var*rays gain={' '.join(f'{g:6.1f}x' for g in gains)} | cell_bias={100*bias_cell:4.1f}% | 1m rms_z={z_rms_1m:.2f} off={off_1m:+.2f}%")
