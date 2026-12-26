# score-noise.py <scenes> <arms> <directory>: spread between seeds, with the first arm as control
import json,glob,sys,collections,statistics as st,math,re
S=sys.argv[3].rstrip('/')+'/'
def co(b,f):
  if f==1: return b
  o=collections.defaultdict(float)
  for k,v in b.items():
    h,s,p=k.rsplit('|',2); o[(h,s)+tuple(int(x)//f for x in p.split(','))]+=v
  return o
scenes=sys.argv[1].split(','); arms=sys.argv[2].split(',')
for sc in scenes:
  D=collections.defaultdict(list)
  for a in arms:
    for f in glob.glob(f'{S}{a}-{sc}-[ab].json'):
      for r in json.load(open(f)):
        for s in r['stages']:
          if s.get('bins'): D[(s['stage'][-2:],a)].append(s)
  # reference: pooled mean of all arms' last stage
  for stage in sorted({k[0] for k in D}):
    line=[]
    base=None
    for a in arms:
      v=D.get((stage,a));
      if not v: continue
      out=[]
      for f in (1,4):
        bs=[co(s['bins'],f) for s in v]; K=set().union(*bs); n=len(bs); mean={k:sum(b.get(k,0) for b in bs)/n for k in K}; P=sum(x*x for x in mean.values())
        out.append(sum(sum((b.get(k,0)-mean[k])**2 for k in K) for b in bs)/(n-1)/P)
      fl=[s['flux'] for s in v]; ms=st.mean(s['ms'] for s in v); m=st.mean(fl); sd=st.stdev(fl)/m if len(fl)>1 else 0
      if base is None: base=(out,sd,ms)
      line.append(f"{a:7}n={len(v)} noise6cm {out[0]:.2e} ({base[0][0]/out[0]:.2f}x) noise25cm {out[1]:.2e} ({base[0][1]/out[1]:.2f}x) flux {m:.4f} sd {sd*100:.3f}% ({(base[1]/sd)**2 if sd else 0:.1f}x) reported {st.mean(s['fluxRelSe'] for s in v)*100:.3f}% {ms/1000:.1f}s roots {v[0]['roots']} leaves {st.mean(s['leaves'] for s in v):.0f} cell {v[0]['cellSizeM']}")
    print(sc,stage); [print('   ',l) for l in line]
