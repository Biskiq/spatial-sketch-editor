"""The difference of two runs by class, with standard errors: split.py <a>,<b>,<light>..."""
import sys
import numpy as np
from pair import load, NAMES
for a,b,l in [x.split(',') for x in sys.argv[1:]]:
    x,y,g=load(f'{a}.{l}.batches'),load(f'{b}.{l}.batches'),load(f'{b}-glass.{l}.batches')
    print('==',a.split('/')[-1],b.split('/')[-1],l)
    D=[];W=[]
    for n in y:
        if n not in x: continue
        p=x[n]; T=p.sum(1).mean()
        if not T: continue
        out=[]
        for c in range(5):
            q=(g if c==2 and g else y)[n][:,c]; u=p[:,c]
            if u.mean()<.01*T and q.mean()<.01*T: continue
            d=q.mean()/max(u.mean(),1e-99)-1; e=np.hypot(u.std(ddof=1)/len(u)**.5,q.std(ddof=1)/len(q)**.5)/max(u.mean(),1e-99)
            out.append(f'{NAMES[c]} {100*u.mean()/T:.0f}%: {100*d:+.2f}±{100*e:.2f}')
        print(f'  {n:18s}','  '.join(out))
