# the split of broad and sheet paths, as classes.py does it, in one table
import sys
import numpy as np, os
from read import load,missed
O = sys.argv[1]  # the folder of the runs
for base,p in ((['g0','g1','g2','g3'],'g'),(['h1','h2','h3'],'h')):
    r=[load(O,t) for t in base]; V=np.mean([x['var'] for x in r],0); g=r[0]['goals']; names=r[0]['names']
    miss=missed(V.sum(0),g)[0]; sel=np.repeat(miss,[x[2] for x in g]); tot=V.sum(0)
    fw=[i for i,n in enumerate(names) if n.endswith('forward')]
    print(p, 'forward share of missed variance %.3f'%np.mean((V[fw].sum(0)/np.maximum(tot,1e-300))[sel]))
    for way in ('open1','pane1','panes1','broad2','through2','back'):
        if not os.path.exists(f'{O}/{p}-{way}/noise.json'): continue
        x=load(O,f'{p}-{way}'); row=[]
        for i in fw:
            if np.mean((V[i]/np.maximum(tot,1e-300))[sel])<.03: continue
            row.append('%s %.2f'%(names[i][:10],V[i][sel].sum() and x['var'][x['names'].index(names[i])][sel].sum()/V[i][sel].sum()))
        a=np.mean((x['var'][[x['names'].index(names[i]) for i in fw]].sum(0)/np.maximum(tot,1e-300))[sel].clip(0,1.5))
        print('  %-9s share of all missed variance %.3f |'%(way,a),' '.join(row),'| field noise', {k[:10]:round(v/r[0]['noise'][k],2) for k,v in x['noise'].items() if 'forward' in k and r[0]['noise'][k]>1e-6})
