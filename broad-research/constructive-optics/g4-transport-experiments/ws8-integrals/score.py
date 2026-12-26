"""Summarize archived independent trials. Optional --collect PREFIX reads Vitest logs."""
import json
import math
import pathlib
import statistics as st
import sys

here = pathlib.Path(__file__).parent
dest = here / "observations.json"
if len(sys.argv) == 3 and sys.argv[1] == "--collect":
    obs = {}
    for tag in 'history current a b tree bins near ordinary joint paired edge full return spectrum split quiet gpu'.split():
        lines = pathlib.Path(sys.argv[2]+tag+'.log').read_text().splitlines()
        assert tag == 'gpu' or any('Test Files  1 passed' in l for l in lines), tag
        run = {}
        for l in lines:
            name, _, val = l.partition(' ')
            if name in ['draw','mask'] and tag in ['current','history']:
                run.setdefault(name, []).append([float(x) for x in val.split()])
            if name in 'result field tree bins overlap link counts peaks tail split spectrum setup audit reference edge row floor return gpu'.split() and val.startswith('{'):
                run.setdefault(name, []).append(json.loads(val))
        obs[tag] = run
    dest.write_text(json.dumps(obs, separators=(',',':'), allow_nan=False)+'\n')
data = json.loads(dest.read_text())
for tag in ['history','current']:
    records = data[tag]['result']
    print(tag, 'pilot median, pixels, blocks', data[tag]['mask'])
    assert len(data[tag]['draw'])==11 and all(x[2]==0 for x in data[tag]['draw'])
    for config in records[:6]:
        arm = [d for d in records if d['w']==config['w']]
        assert len(arm)==5
        b = [d['bias'][2] for d in arm]
        print(tag, config['w'], 'bias²', round(st.mean(b),6),'SE',round(st.stdev(b)/math.sqrt(len(b)),6),
              'signed',round(st.mean(z['signed'] for z in arm),5),'noise',round(st.mean(z['noise'] for z in arm),4),
              'diffuse²',round(st.mean(z['bias'][0] for z in arm),6))
for tag in ['a','b','tree','bins','near','ordinary','joint','paired']:
    assert len(data[tag]['link'])==6
    for z in data[tag]['link']:
        assert z['outside']==z['uncertain']==0
        arms=[]
        for v in z['result']:
            n=z['n']
            m=sum(r['sum'] for r in v)/n
            var=sum(r['ss'] for r in v)/n-m*m
            arms.append((m,var,sum(r['ms'] for r in v)))
        m0,v0,t0=arms[0]
        print(tag,z['k'],'mean, variance ratio, time-adjusted, z',
              [(round(m,2), round(v0/v,2),round(v0*t0/(v*(t+z['prep'])),2),round((m-m0)*math.sqrt(n/(v+v0)),2)) for m,v,t in arms[1:]])
        if tag in ['bins','near','ordinary','joint','paired']:
            m,v,t=arms[1]
            print('  modeled ratio with both plans per 64 reads',round(v0*t0/(v*(t+n*z['prep']/64)),2))
print('common fraction', [round(z['total'],4) for z in data['paired']['overlap']])
assert len(data['edge']['audit'])==4
assert sum(i['fp']+i['fn']+i['unclear'] for i in data['edge']['audit'])==0
assert sum(data['full']['counts'][0]['counts'].values())==786432
for a,ref in zip(data['edge']['audit'],data['edge']['reference']):
    print('V1',a,'repeat',ref['repeat'],'constant',ref['block'])
    for trial in data['edge']['edge']:
        if trial['i']!=a['i']:continue
        err,flux,ms=zip(*trial['stats'])
        if err[0] is None:
            assert max(ref['v'])==0
            continue
        print(trial['kind'],trial['count'],'rms',round(math.sqrt(st.mean(e*e for e in err)),5),
              'flux', round(st.mean(flux),5),'ms',round(st.median(ms),4))
for a in data['full']['tail']:
    print(a['name'],[(k,q[0],round(q[1]/a['sum'],5)) for k,q in a['top'][:3]])
for z in data['return']['return']:
    m,a,b,h= [st.mean(r[k] for r in z['values']) for k in ['m','a2','b2','hits']]
    print('finite target',z['cy'],z['cz'],'mean',m,'CV', math.sqrt(a/m**2-1),'hit probability',h,'variance ratio',(b-m*m)/(a-m*m))
sp=data['spectrum']['spectrum'][0]
assert sp['diff']==0 and max(sp['err'],sp['split'])<1e-10
print('spectral max, bands, MC, JS/WASM/unrolled ms',sp['err'],sp['split'],sp['noise'],[st.median(x[4:]) for x in sp['ms']])
for tag in ['split','quiet']:
    pair=data[tag]['split'][0]['paired'][2:]
    print('split medians', [st.median(v[k]['ms'] for v in pair) for k in [0,1]],'ratios', [round(b['ms']/a['ms'],3) for a,b in pair])
for gpu in data['gpu']['gpu']:
    assert not gpu['fallback'] and not gpu['errors'] and gpu['relativeRMS']<.001
    ts=gpu['times'][2:]
    print('GPU',gpu['setup'],st.median(ts),sorted(ts)[math.ceil(.95*len(ts))-1],'CPU',st.median(gpu['cpu'][4:]),gpu['relativeRMS'])
