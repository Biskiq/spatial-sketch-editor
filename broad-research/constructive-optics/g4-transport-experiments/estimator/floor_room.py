"""What is left of the noise when every landing serves every receiver: the room of join_room.py, 1 m squares.
Visibility between a landing and a receiver point is evaluated exactly here, as if it had been kept."""
import sys, time
import numpy as np
import join_room as J
SQ = []   # receiver points of each 1 m square: 4 x 4, jittered as one lattice
for f, (first, p, q, a, b) in J.KEY.items():
    for i in range(a // 8):
        for j in range(b // 8): SQ.append((f, p, q, i, j))
def all_join(L, R, side=4):
    X, N, W, P = L; out = np.zeros(len(SQ)); u = J.rng.random(2)
    for k, (f, p, q, i, j) in enumerate(SQ):
        g = (np.arange(side)[:, None] + u) / side; tot = 0; ax, s = f // 2, f % 2; n = np.zeros(3); n[ax] = 1 - 2 * s
        for a_ in g[:, 0]:
            for b_ in g[:, 1]:
                x = np.zeros(3); x[ax] = J.ROOM[ax] * s; x[p], x[q] = i + a_, j + b_
                if ((x > J.LO - 1e-9) & (x < J.HI + 1e-9)).all(): continue
                v = X - x; r2 = J.dot(v, v); r = np.sqrt(r2); v = v / np.maximum(r, 1e-9)[:, None]
                val = np.maximum(v @ n, 0) * np.maximum(-J.dot(v, N), 0) * J.lobe(W, -v, N, AL)[0] * r2 / (r2 * r2 + R ** 4) * P
                t, _ = J.slab(np.broadcast_to(x + 1e-6 * n, v.shape), v); tot += val[t > r - 1e-4].sum()
        out[k] = tot / side ** 2
    return out
if __name__ == '__main__':
    AL = float(sys.argv[1] if len(sys.argv) > 1 else .85) ** 2; runs = 8
    def photons(paths, R, sobol):
        """The photons' share alone, and the landings."""
        keep = []
        E, rays = J.solve(paths, AL, R=R, samples=0, sobol=sobol, lands_out=keep); return J.goals(E)[1], keep[0], rays
    ref = []
    for s in range(6): J.rng = np.random.default_rng([9, s]); ref.append(J.goals(J.solve(1 << 21, AL)[0])[1])
    mr, vr = np.mean(ref, 0), np.var(ref, 0, ddof=1) / 6; lit = mr > .02 * mr.max()
    for paths, R, sobol in ((2048, .35, 0), (2048, .35, 1), (8192, .35, 0), (8192, .35, 1), (8192, .1, 1)):
        A, B, t = [], [], time.time()
        for s in range(runs):
            J.rng = np.random.default_rng([s, paths, sobol]); near, L, rays = photons(paths, R, bool(sobol)); A.append(near); B.append(all_join(L, R))
        A, B = np.array(A), np.array(B); T = A + B; rel = lambda v: np.sqrt((v.var(0, ddof=1)[lit] / mr[lit] ** 2).mean())
        z = np.sqrt((((T.mean(0) - mr) ** 2 / (T.var(0, ddof=1) / runs + vr))[lit]).mean())
        print(f'paths {paths} R {R} sobol {sobol}: rays {rays} se whole {rel(T):.4f} near share {rel(A):.4f} joined {rel(B):.4f}  z {z:.2f} off {100*(T.mean(0)-mr)[lit].sum()/mr[lit].sum():+.2f}%  gain per ray over photons {(.1038**2*73116)/(rel(T)**2*rays):.0f}, joined alone {(.1038**2*73116)/(rel(B)**2*rays):.0f}  {time.time()-t:.0f}s', flush=True)
