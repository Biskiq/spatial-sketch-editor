"""Score the complete cold solves at fixed work, without fitting convergence rates."""
from pathlib import Path
from collections import defaultdict
import csv
import numpy as np

for file in ('world-1','world-2','world-3','fine','world-0'):
    with Path(file+'.csv').open() as f:
        groups = defaultdict(list)
        for row in csv.DictReader(f):
            groups[row['arm'], float(row['tol']) or int(row['draws'])].append(row)
    print(file)
    print('arm     budget ms [p25,p75] discovery first peak_RMS field_RMS worst_RMS power_RMS max_bound mean_misses predicted_field_se')
    idx = np.random.default_rng(271).integers(0,32,(5000,32))
    def data(rows, name):
        assert len(rows)==32
        return np.array([float(r[name]) for r in rows])
    for (arm,n),rows in sorted(groups.items()):
        t=data(rows,'ms')
        q,m,r=np.percentile(t,[25,50,75])
        rms=[np.sqrt((data(rows,x+'_pct')**2).mean()) for x in ('peak','field','worst','power')]
        print(f'{arm:6} {n:7} {m:8.3f} [{q:.3f},{r:.3f}]',
              *[round(float(a),4) for a in (np.median(data(rows,'discovery')), np.median(data(rows,'first')),
                  *rms,max(data(rows,'allow_pct')),np.mean(data(rows,'misses')),np.mean(data(rows,'residual_se_pct')))])
    a=groups['area',32768]
    for key in [('cv',8), ('modes',8), ('bound',.002)]:
        if key not in groups: continue
        b=groups[key]
        def time(rows):
            return np.median(data(rows,'ms')[idx],axis=1)
        ratio=time(a)/time(b)
        print(key,'vs area 32768, bootstrap ratio 2.5/50/97.5%',np.percentile(ratio,[2.5,50,97.5]).round(2))
