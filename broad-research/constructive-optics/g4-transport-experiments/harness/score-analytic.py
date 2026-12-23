import json,glob,math,statistics as st,collections,sys
# analytic 6.25 cm field for the mirror-lit unit square, bins offset by 0.1 m (see zz-final BIN)
E=10*math.sqrt(.5)*(.9+.1*(1-math.sqrt(.5))**5); import os
B=float(os.environ.get('BIN','.0625'))
def ana(sc,sample):
  out={}
  for room in range(3 if sc=='hall' else 1):
    cx=5*room; best=collections.Counter()
    for k,v in sample.items():
      p,s,q=k.rsplit('|',2); i,j,l=map(int,q.split(','))
      if abs(j*B-.1)<=B and abs((i+.5)*B-.1-cx)<.5: best[(p,s,j)]+=v
    (p,s,j),_=best.most_common(1)[0]
    for i in range(math.floor((cx-.6)/B),math.floor((cx+.8)/B)):
      for l in range(math.floor(-.7/B),math.ceil(.8/B)):
        ox=max(0,min((i+1)*B-.1,cx+.5)-max(i*B-.1,cx-.5)); oz=max(0,min((l+1)*B-.1,.5)-max(l*B-.1,-.5))
        if ox*oz>0: out[f'{p}|{s}|{i},{j},{l}']=E*ox*oz
  return out
def co(b,f):
  if f==1: return b
  o=collections.defaultdict(float)
  for k,v in b.items():
    *h,p=k.split('|'); o['|'.join(h+[','.join(str(int(x)//f) for x in p.split(','))])]+=v
  return o
for sc in ('mirror','hall'):
  d=collections.defaultdict(list)
  for pat in sys.argv[1:]:
    for fn in glob.glob(pat.replace('SC',sc)):
      for r in json.load(open(fn)):
        if r['scene']!=sc: continue
        for s in r['stages']:
          if s.get('bins'): d[s['stage']].append((s['bins'],s.get('ms',s['at'])/1000,s['leaves']))
  A=None
  for a,v in d.items():
    if A is None: A=ana(sc,v[0][0]); print(sc,'analytic flux',round(sum(A.values()),3))
    row=[]
    for f in (1,round(.0625/B),round(.25/B)):
      m=co(A,f); P=sum(x*x for x in m.values()); F=sum(m.values()); e=[];l=[]
      for b,_,_ in v:
        b=co(b,f); K=set(m)|set(b); e.append(sum((b.get(k,0)-m.get(k,0))**2 for k in K)/P); l.append(sum(abs(b.get(k,0)-m.get(k,0)) for k in K)/F)
      row+= [f"L1 {st.mean(l)*100:5.2f}% relMSE {st.mean(e):.5f}"]
    print(f"  {a:22} n={len(v)} point {row[0]} | 6cm {row[1]} | 25cm {row[2]} | {st.mean(x[1] for x in v):.1f}s leaves {max(x[2] for x in v)}")
