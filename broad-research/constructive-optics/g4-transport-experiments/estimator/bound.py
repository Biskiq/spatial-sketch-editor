# goals still missed if chosen parts of the variance fell by a factor; upper bounds from measured variances
import sys
import numpy as np, math
from read import load,missed
O = sys.argv[1]  # the folder of the runs
for base,c in ((['g0','g1','g2','g3'],'gc'),(['h1','h2','h3'],'hc')):
    r=[load(O,t) for t in base]; V=np.mean([x['var'] for x in r],0); g=r[0]['goals']; names=r[0]['names']
    cl={k:load(O,f'{c}{k}')for k in (1,2,3)}
    fw=np.array([n.endswith('forward') for n in names]); ga=np.array([n.endswith('gather') for n in names])
    noise={}; 
    for x in r:
        for k,v in x['noise'].items(): noise[k]=noise.get(k,0)+v/len(r)
    nb=sum(cl[3]['noise'].get(k,0) for k in noise if k.endswith('forward')); ng=sum(v for k,v in noise.items() if k.endswith(('direct','reflected'))); n1=sum(cl[1]['noise'].get(k,0)+cl[2]['noise'].get(k,0) for k in noise if k.endswith('forward')); nf=sum(v for k,v in noise.items() if k.endswith('forward')); N=sum(noise.values())
    F=V[fw].sum(0); G=V[ga].sum(0); P=V.sum(0)-F-G; B=np.minimum(F,cl[3]['var'][fw].sum(0)); S=np.minimum(F-B,(cl[1]['var']+cl[2]['var'])[fw].sum(0)); W=F-B-S
    m=lambda v:int(missed(v,g)[0].sum()); pc=lambda x:'%.2f%%'%(100*math.sqrt(max(x,0)))
    print(c,'now',m(F+G+P),pc(N))
    for q in (4,10,100,1e9): print('  /%g: broad'%q,m(B/q+S+W+G+P),pc(N-nb+nb/q),'| broad+sheets',m((B+W)/q+S+G+P),pc(N-(nf-n1)*(1-1/q)),'| these+gather',m((B+W+G)/q+S+P),pc(N-(nf-n1+ng)*(1-1/q)),'| only smooth',m(F-S+S/q+G+P),'| gather only',m(F+P+G/q))
