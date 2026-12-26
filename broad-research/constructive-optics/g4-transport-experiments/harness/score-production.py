import json,glob,math,statistics as st,collections,sys
B=1/64; E=10*math.sqrt(.5)*(.9+.1*(1-math.sqrt(.5))**5)
def ana(sc,sample):
  h=.45 if sc=='mirror9' else .5; out={}
  # floor side facing the light: brightest key with y bin 0/-1
  c=collections.Counter()
  for k,v in sample.items():
    p,q=k.rsplit('|',1); i,j,l=map(int,q.split(',')); room=round((i+.5)*B/5) if sc=='hall' else 0
    if abs(j*B)<=2*B and abs((i+.5)*B-5*room)<h-.05 and abs((l+.5)*B)<h-.05: c[(p,j,room)]+=v
  for room in range(3 if sc=='hall' else 1):
    (p,j),_=max((((p,j),v) for (p,j,r),v in c.items() if r==room),key=lambda t:t[1])
    for i in range(math.floor((5*room-h)/B),math.ceil((5*room+h)/B)):
      for l in range(math.floor(-h/B),math.ceil(h/B)):
        ox=max(0,min((i+1)*B,5*room+h)-max(i*B,5*room-h)); oz=max(0,min((l+1)*B,h)-max(l*B,-h))
        if ox*oz>0: out[f'{p}|{i},{j},{l}']=E*ox*oz
  return out
def co(b,f):
  if f==1: return b
  o=collections.defaultdict(float)
  for k,v in b.items():
    h,p=k.rsplit('|',1); i,j,l=p.split(','); o[f'{h}|{int(i)//f},{int(j)//f},{int(l)//f}']+=v
  return o
def bins(fn):
  for r in json.load(open(fn)):
    for s in r['stages']:
      if s.get('bins'): yield s
OUT={}
for sc in sys.argv[1:] or ('mirror9','glass','hall'):
  d=collections.defaultdict(list)
  for fn in sorted(glob.glob(f'f2-*-{sc}-*')):
    for s in bins(fn): d[s['stage']].append(s)
  if not d: continue
  if sc=='glass':
    R=[s['bins'] for fn in sorted(glob.glob('q-ref-*')) for s in bins(fn)]
    A={k:sum(r.get(k,0) for r in R)/len(R) for k in set().union(*R)}
  else: A=ana(sc,next(iter(d.values()))[0]['bins']); R=None
  F=sum(A.values()); print(sc,'truth flux',round(F,3))
  T={}
  for f in (1,4,16):
    m=co(A,f); P=sum(x*x for x in m.values()); n=0
    if R: a,b=co(R[0],f),co(R[1],f); n=sum((a.get(k,0)-b.get(k,0))**2 for k in m)/4/P
    T[f]=(m,P,n)
  print('  reference noise',[round(t[2],5) for t in T.values()])
  per={}
  for a,v in sorted(d.items()):
    row=[]
    for f in (1,4,16):
      m,P,n=T[f]; e=[];l=[]
      for s in v:
        b=co(s['bins'],f); K=set(m)|set(b); e.append(sum((b.get(k,0)-m.get(k,0))**2 for k in K)/P-n); l.append(sum(abs(b.get(k,0)-m.get(k,0)) for k in K)/F)
      per[a,f]=e
      row.append(f"{st.mean(e):.5f} {st.mean(l)*100:5.1f}%")
    print(f"  {a:12} n={len(v)} 1.6cm {row[0]} | 6cm {row[1]} | 25cm {row[2]} | {st.mean(s.get('ms',0) for s in v)/1000:5.1f}s leaves {round(st.mean(s['leaves'] for s in v))} roots {v[0]['roots']}")

  OUT[sc]={a:[{'seed':i+1,'cells':v[i]['leaves'],'rootsPerSource':v[i]['roots'],'ms':round(v[i]['ms']),'relativeSquaredError':{'1.6cm':round(per[a,1][i],6),'6cm':round(per[a,4][i],6),'25cm':round(per[a,16][i],6)}} for i in range(len(v))] for a,v in sorted(d.items())}
  tm={a:[s.get('ms',0)/1000 for s in v] for a,v in d.items()}
  for ref in sorted(d):
    if ref=='adaptive-m2' or ref in('main-4096','main-8192'): continue
    for tgt in ('adaptive-m0','adaptive-m2'):
      if ref==tgt: continue
      o=[]
      for f in (1,4,16):
        L=[math.log(max(x,1e-9)/max(y,1e-9)) for x,y in zip(per[ref,f],per[tgt,f])]; n=len(L); h=2.365*st.stdev(L)/math.sqrt(n); m=st.mean(L); o.append(f"{math.exp(m):.2f} [{math.exp(m-h):.2f},{math.exp(m+h):.2f}]")
      print(f"    {ref:12} / {tgt}: 1.6cm {o[0]} | 6cm {o[1]} | 25cm {o[2]} | time {st.median(tm[ref])/st.median(tm[tgt]):.2f} (n={n})")

json.dump({'date':'2026-12-22','ws6':'93b66db47','main':'5ff475e0e','scenes':OUT},open('production-comparison.json','w'),indent=1)
