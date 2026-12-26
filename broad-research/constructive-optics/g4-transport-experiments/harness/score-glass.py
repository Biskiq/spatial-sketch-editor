# score-glass.py <directory>: split scores against two independent references, their noise removed
import json,collections,statistics as st
import sys
S=sys.argv[1].rstrip('/')+'/'
def co(b,f):
  if f==1:return b
  o=collections.defaultdict(float)
  for k,v in b.items():
    *h,p=k.split('|');o['|'.join(h+[','.join(str(int(x)//f) for x in p.split(','))])]+=v
  return o
refs=[s['bins'] for f in('reference-glass-95','reference-glass-96') for r in json.load(open(S+f+'.json')) for s in r['stages'] if s.get('bins')]
print(len(refs),[round(sum(r.values()),4) for r in refs])
for f,n in((1,'1.6cm'),(4,'6cm'),(16,'25cm')):
  R=[co(r,f) for r in refs];ks=set().union(*R);m={k:sum(r.get(k,0) for r in R)/len(R) for k in ks};P=sum(v*v for v in m.values());nz=sum((R[0].get(k,0)-R[1].get(k,0))**2 for k in ks)/4/P
  for a in('base','cov','trace','half'):
    d=collections.defaultdict(list)
    for r in json.load(open(f'{S}{a}-glass-a.json')):
      for s in r['stages']:
        b=co(s['bins'],f);K=ks|set(b);d[s['stage'][-2:]].append(sum((b.get(k,0)-m.get(k,0))**2 for k in K)/P-nz)
    print(n,a,{k:(round(st.mean(v),5),[round(x,5) for x in v]) for k,v in d.items()})
