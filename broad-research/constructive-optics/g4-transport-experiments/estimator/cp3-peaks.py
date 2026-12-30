"""Gather noise on peak goals, candidate against shipped. python3 -B cp3-peaks.py <runs folder> <g|h>"""
import os, sys, numpy as np
sys.dont_write_bytecode=True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from read import load, slots_of
folder, w = sys.argv[1], sys.argv[2]
A=[load(folder,f'{w}p_ship_{i}') for i in range(1,9)]; B=[load(folder,f'{w}s_cand_{i}') for i in range(1,9)]
goals=A[0]['goals']; of,group,target=slots_of(goals)
start=np.cumsum([0]+[g[2] for g in goals])
names=A[0]['names']; g=[k for k,n in enumerate(names) if n.endswith('|gather')]
def parts(rs,k):
    M=np.array([r['mean'][k] for r in rs]); V=np.array([r['var'][k] for r in rs])
    return M.mean(0), V.mean(0), M.var(0,ddof=1), (56*V.mean(0)+7*M.var(0,ddof=1))/63
tot={id(rs): sum(parts(rs,k)[3] for k in g) for rs in (A,B)}
peaks=[i for i in range(len(goals)) if group[i].startswith('peak')]
rows=[]
for i in peaks:
    sl=np.arange(start[i],start[i+1])
    a,b=tot[id(A)][sl].max(),tot[id(B)][sl].max()
    if a>0: rows.append((np.sqrt(b/a),i,sl[tot[id(B)][sl].argmax()],np.sqrt(a),np.sqrt(b)))
rows.sort(reverse=True)
for ratio,i,s,a,b in rows[:6]:
    src=max(g,key=lambda k: parts(B,k)[3][s])
    ma,va,ba,pa=parts(A,src); mb,vb,bb,pb=parts(B,src)
    print(f'{goals[i][0][:46]:46s} SE x{ratio:.2f} ({a/target[i]:.2f}->{b/target[i]:.2f} of target) {names[src]:18s} mean {ma[s]:.4g}->{mb[s]:.4g}  within-SE {np.sqrt(va[s]):.3g}->{np.sqrt(vb[s]):.3g}  between-SD {np.sqrt(ba[s]):.3g}->{np.sqrt(bb[s]):.3g}')
# By the source that carries the gather noise.
import collections
c=collections.Counter(); 
for ratio,i,s,a,b in rows:
    src=names[max(g,key=lambda k: parts(B,k)[3][s])]
    c[(src, 'worse' if ratio>1.25 else 'better' if ratio<0.8 else 'same')]+=1
print(sorted(c.items()))
print('over target on gather alone: shipped', sum(a>target[i] for _,i,_,a,_ in rows), 'candidate', sum(b>target[i] for _,i,_,_,b in rows), 'of', len(rows))
