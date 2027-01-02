"""The records of the CP09C runs, cut down to what the README says of them; each with its file's SHA-256.
Run from the folder that holds `cmp/`, `faults/`, `publish/`, `states/` and `cancel40/`: python3 distill.py <out>."""
import json,glob,hashlib,sys,collections
def probes(s):
    return {w:{'spp':p['spp'],'samples':{x['id']:(x['sample'] or {}).get('radiance') for x in p['probes']}} for w,p in s['probes'].items()}
def report(s):
    r=s.get('report') or {}; st=s.get('stats') or {}
    return {'status':st.get('lastStatus'),'reason':st.get('lastReason'),'terminalSha256':hashlib.sha256(json.dumps(r.get('terminal'),sort_keys=True).encode()).hexdigest()[:16],'labels':[l for l in sorted(r.get('labels') or []) if l.startswith('ws6-')]}
out={}
for group,pattern in (('comparison','cmp/light/*.json'),('fault','faults/*.json')):
    for f in sorted(glob.glob(pattern)):
        raw=open(f,'rb').read(); d=json.loads(raw)
        i=d['identity']
        out[f'{group}/{f.split("/")[-1][:-5]}']={'sha256':hashlib.sha256(raw).hexdigest(),
          'identity':{k:i[k] for k in ('sources','head','dirty','harness','fault','host','load','began')},
          'errors':d['errors'],
          'steps':[{'step':s['step'],'clocks':s['clocks'],'probes':probes(s),'report':report(s),
             'installs':[{**x,'generation':None,'labels':[l for l in (x.get('labels') or []) if l.startswith('ws6-')]} for x in s['installs']],'longestGapMs':{k:max((g['ms'] for g in (v or [])),default=0) for k,v in s['gaps'].items()}} for s in d['steps']]}
for world in ('gallery','hall'):
    for arm in ('control','candidate'):
        for group,f in (('publish',f'publish/{world}-{arm}.json'),):
            raw=open(f,'rb').read(); d=json.loads(raw)
            out[f'{group}/{world}-{arm}']={'sha256':hashlib.sha256(raw).hexdigest(),'steps':[{k:s.get(k) for k in ('name','lit','settled','reason','seconds','moved')} for s in d['steps']]}
def cancels(f):
    raw=open(f,'rb').read(); d=json.loads(raw)
    s=next(s for s in d['steps'] if s['name']=='cancel')
    keep=('state','kind','confirmed','reason','latencyMs','stopObservedMs','workerReportedMs','sinceStop','fromRequest','stages','late','leftEver')
    return {'sha256':hashlib.sha256(raw).hexdigest(),'trials':[{**{k:t.get(k) for k in keep},'exitScratchOwners':t.get('exitScratchOwners')} for t in s['cancelled']['trials']]}
for name,f in [(f'cancel-state/{x}',f'states/hall-{x}.json') for x in ('plan','admit','trace','final')]+[('cancel-state/control-trace','states-ctl/hall-trace.json'),('cancel40/candidate','cancel40/hall-candidate.json'),('cancel40/control-earlier','cancel/cancel-control.json'),('cancel40/candidate-earlier-1','cancel/cancel.json'),('cancel40/candidate-earlier-2','cancel/cancel-prod2.json')]:
    out[name]=cancels(f)
json.dump(out,open(sys.argv[1],'w'),separators=(',',':'))
# parity between the arms, by world and step
by=collections.defaultdict(dict)
for k,v in out.items():
    if not k.startswith('comparison'): continue
    w,arm,r=k.split('/')[1].split('-')
    for s in v['steps']:
        rep=s['report']; 
        by[(w,s['step'])].setdefault(arm,set()).add(json.dumps([rep['status'],rep['reason'],rep['terminalSha256'],s['probes'].get('final',{}).get('samples')],sort_keys=True))
for k,v in sorted(by.items()):
    allv=set().union(*v.values())
    one=json.loads(next(iter(v['control'])))
    print(k,'distinct final(status,reason,terminal,probes):',len(allv),'| per arm',{a:len(x) for a,x in v.items()},'|',one[:2])
lab=collections.defaultdict(dict)
for k,v in out.items():
    if not k.startswith('comparison'): continue
    w,arm,r=k.split('/')[1].split('-')
    for s in v['steps']: lab[(w,s['step'])].setdefault(arm,set()).update(s['report']['labels'])
for k,v in sorted(lab.items()):
    print(k,'labels only in candidate',sorted(v['candidate']-v['control']),'| only control',sorted(v['control']-v['candidate']))
