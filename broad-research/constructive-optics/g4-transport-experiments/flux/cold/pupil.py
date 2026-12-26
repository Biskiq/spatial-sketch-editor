"""Cold pupil allocation for the original dispersive ball, no cached light."""
import sys
from pathlib import Path
from time import perf_counter_ns
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import numpy as np
from flux import INDEX, ALPHA, R, Z, FINE, rings, transmission, sphere
from reference import ball
import flux
import reference


def solve(count, rng, guided, net, reps=8):
    m = count//reps
    assert count == m*reps and m>0 and m & (m-1) == 0
    if guided:
        # Monotone deflection in b. Interval bound on the on-axis miss.
        b = np.linspace(0., 1., 257)[None, :]
        d = 2*(np.arcsin(b)-np.arcsin(b/INDEX[:, None]))
        sd = np.sin(d)
        upper = np.where((d[:, :-1] <= np.pi/2) & (d[:, 1:] >= np.pi/2),
                         1., np.maximum(sd[:, 1:], sd[:, :-1]))
        lower = np.minimum(sd[:, 1:], sd[:, :-1])
        margin = Z*ALPHA + np.sqrt(2)*2.5*FINE + 1e-12
        active = ((R*b[:, :-1] - Z*upper <= margin)
                  & (R*b[:, 1:] - Z*lower >= -margin))
        # Concentrate on the central cell as well, without dropping the wings.
        inner = Z*ALPHA + .5*np.sqrt(2)*FINE
        hot = ((R*b[:, :-1] - Z*upper <= inner)
               & (R*b[:, 1:] - Z*lower >= -inner))
        edges = np.arange(257.)**2 / 256**2
        density = active + 3.*hot
        cdf = np.cumsum(density*np.diff(edges), axis=1)
    if net:
        # A fresh 3D randomly translated digital net. Base-2 direction numbers.
        j = np.arange(m)
        pts = np.zeros((3, m), dtype=np.uint32)
        v = np.full(3, 1 << 31, dtype=np.uint32)
        v2 = np.uint32(3 << 30)
        for k in range(m.bit_length()-1):
            pts ^= v[:, None]*((j >> k) & 1).astype(np.uint32)
            v[0] >>= 1
            v[1] ^= v[1] >> 1
            v[2], v2 = v2, v[2] ^ (v[2] >> 2) ^ v2
        u, a, t = ((pts[:, None, :]*(2.**-32)+rng.random((3, reps, 1)))%1).reshape(3, -1)
    else:
        u, a, t = rng.random((3, count))
        u = (np.arange(count)%m+u)/m
    c = 1-(1-np.cos(ALPHA))*t
    e = -np.cos(2*np.pi*a)*np.sqrt(1-c*c)
    result = np.zeros((5, 5))
    for j, n in enumerate(INDEX):
        if guided:
            mass = cdf[j, -1]
            p = np.minimum(u*mass, np.nextafter(mass, 0.))
            q = np.searchsorted(cdf[j], p, side='right')
            inv = 1./density[j, q]
            b = np.sqrt(edges[q+1]-(cdf[j, q]-p)*inv)
            weight = mass*inv
        else:
            b, weight = np.sqrt(u), 1.
        # Rotate the emerging line. Tangential component along the meridian
        # and component perpendicular to that meridian, without subtracting Z².
        si, ci = b, np.sqrt(1-b*b)
        sj, cj = b/n, np.sqrt(1-(b/n)**2)
        s, co = si*cj-ci*sj, ci*cj+si*sj
        sd, cd = 2*s*co, 1-2*s*s
        vz = cd*c-sd*e
        pz = sd*c+cd*e
        y2 = np.maximum(0., 1.-c*c-e*e)
        # In the plane normal to v, components are Rb-Z*pz and -Z*sqrt(y2).
        # Project onto z=Z along v. Extra squared term from the z component.
        r = np.sqrt((R*b-Z*pz)**2 + Z*Z*y2 +
                    ((R*b*pz-Z*(1-vz*vz))/np.maximum(vz, 1e-10))**2)
        result += rings(r, weight*transmission(ci, n, 2*R*cj)*(vz>0))
    return result*np.pi*R**2/(count*len(INDEX)*FINE**2)


if __name__ == '__main__':
    # All three routines use the same declared fixture, with separate optics.
    if '--sharp' in sys.argv:
        flux.R = reference.R = R = 1.
        flux.Z = reference.Z = Z = 1.22
        flux.ALPHA = reference.ALPHA = ALPHA = .000465
    truth = ball(20)
    print('peak',truth[2,2],'max relative change 14 to 20', abs(ball(14)/truth-1).max())
    jobs = [('box', 131072), ('ring', 32768)]
    for arm in ('plain', 'pupil', 'net', 'both'):
        jobs.extend((arm, n) for n in (512, 1024, 2048, 4096, 8192))
    rows = {job: [] for job in jobs}
    for seed in range(49):
        for key in np.random.default_rng(seed).permutation(len(jobs)):
            arm, n = jobs[key]
            t0 = perf_counter_ns()
            rng = np.random.default_rng([seed, 912, int(key)])
            if arm in ('box', 'ring'):
                a = sphere(n, rng, arm == 'ring', 8)
            else:
                a = solve(n, rng, arm in ('both', 'pupil'), arm in ('both', 'net'))
            dt = (perf_counter_ns()-t0)*1e-6
            if seed:
                rows[arm, n].append((dt, *((a/truth-1)*100).ravel()))
    print('arm roots ms_median ms25 ms75 peak_pct lo95 hi95 field_pct worst_pct max_mean_in_SE')
    idx=np.random.default_rng(171).integers(0,48,(5000,48))
    for (arm, n), rows_ in rows.items():
        a = np.array(rows_)
        e = a[:, 1:]
        rms = np.sqrt((e**2).mean(0))
        print(arm, n, *[round(float(v), 4) for v in
                       [*np.percentile(a[:, 0],[50,25,75]), rms[12],
                        *np.percentile(np.sqrt((e[idx,12]**2).mean(1)),[2.5,97.5]),
                        np.sqrt((e**2).mean()), rms.max(),
                        np.max(abs(e.mean(0))/e.std(0, ddof=1))*np.sqrt(len(e))]])
