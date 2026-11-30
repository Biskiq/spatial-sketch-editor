# Probe notebook for the handoff

Archival source for the bounded local probes. Use a clean disposable checkout at the product revision in the handoff. The examples reproduce the original scratch layout; set a fresh scratch directory and update the hardcoded paths if necessary. The mutation probes temporarily edit the disposable source and restore it. Run experiments serially. Local timings include machine load and are specific to the observed runs.

The historical archive and paired-run JSON inputs for the census and frontier come from the [first audit](measurements.md). For a different machine, reconstruct those inputs from that audit, or read the per-pair candidate counts directly from its ledger. The outputs and their interpretation are in the [frontier](frontier.md).

<details>
<summary>Population extraction</summary>

```python
import zipfile,re,collections,pathlib,json
z=zipfile.ZipFile('/tmp/biskiq-radical-ci/full.zip');out={}
for f in z.namelist():
 if '/' in f or not any(n in f for n in ['testfast','testarch','testheavy','static checks']):continue
 raw=re.sub(r'\x1b\[[0-9;]*m','',z.read(f).decode())
 for m in re.finditer(r'✓\s+(?:(@portfolio/editor|[-\w]+-core|project-model)\s+)?((?:tooling-tests|tests)/\S+?\.(?:test|spec)\.(?:js|ts)) \((\d+) tests?\) (\d+)ms',raw):
  pr,path,count,ms=m.groups(); key=('apps/editor/' if pr in (None,'@portfolio/editor') else 'packages/'+pr+'/')+path
  out[key]=[int(count),int(ms)]
print(len(out),sum(v[0] for v in out.values()))
for k,v in sorted(out.items(),key=lambda p:-p[1][0])[:35]:print(*v,k)
pathlib.Path('/tmp/biskiq-v2/suites.json').write_text(json.dumps(out))
```

</details>

<details>
<summary>Isolation cohorts</summary>

```python
import pathlib as P,subprocess,time,re,json
root=P.Path('/tmp/biskiq-v2')
groups={'layout':['packages/layout-core/tests/'+s+'.test.ts' for s in ['layout-wall-chain','layout-section-representation','layout-snap','layout-identity-capture']],
'editor':['apps/editor/tests/lib/layout/'+s+'.test.ts' for s in ['wall-face','wall-mesh','wall-unfold','layout-wall-development']],
'route':['apps/editor/tests/lib/authoring/stage/spatial-route-gesture.mounted-'+s+'.test.ts' for s in ['stage-drawing','height-sheet','stage-measure-and-erase','stage-pointer-lifecycle']],
'arch':['apps/editor/tests/arch/'+s+'.arch.test.ts' for s in ['camera','geometry','visitor','design']]}
rows=[]
for name,files in groups.items():
 for k,(shared,seed) in enumerate([(False,17),(True,17),(True,73),(False,73)]):
  cmd=['node_modules/.bin/vitest','run','--mode','arch' if name=='arch' else 'fast','--maxWorkers=1','--sequence.shuffle.files','--sequence.seed='+str(seed),'--reporter=default','--reporter=json','--outputFile.json='+str(root/f'{name}{k}.json')]+(['--no-isolate'] if shared else [])+files
  a=time.monotonic();res=subprocess.run(cmd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True); sec=round(time.monotonic()-a,2);(root/f'{name}{k}.log').write_text(res.stdout)
  report=root/f'{name}{k}.json';j=json.loads(report.read_text()) if report.exists() else {}; row=[name,shared,seed,sec,res.returncode,j.get('numTotalTests'),j.get('numFailedTests'),re.findall(r'Duration\s+([^\n]+)',res.stdout)[-1:]]
  print(row,flush=True);rows.append(row);(root/'cohorts.json').write_text(json.dumps(rows))
```

</details>

<details>
<summary>Static duplicate-callback search</summary>

```javascript
const ts=require(process.cwd()+'/node_modules/typescript'),fs=require('node:fs'),cp=require('node:child_process'),crypto=require('node:crypto')
const files=cp.execFileSync('git',['ls-files','apps','packages','tools','prototypes'],{encoding:'utf8'}).split('\n').filter(f=>/\.(?:arch\.case|test|spec)\.[cm]?[jt]s$/.test(f));let groups=new Map, suites=[]
for(const f of files){let src=fs.readFileSync(f,'utf8'),ast=ts.createSourceFile(f,src,ts.ScriptTarget.Latest,true),records=[]
 function walk(n){if(ts.isCallExpression(n)&&/^(it|test)(?:\.(?:each|skip|only|concurrent|fails).*)?$/.test(n.expression.getText(ast))){let fn=n.arguments[n.arguments.length-1];if(fn&&(ts.isArrowFunction(fn)||ts.isFunctionExpression(fn))){
 const title=n.arguments[0].getText(ast),body=ts.createPrinter({removeComments:true}).printNode(ts.EmitHint.Unspecified,fn,ast),key=crypto.createHash('sha256').update(body).digest('hex'),r=[f,ast.getLineAndCharacterOfPosition(n.getStart()).line+1,title];(groups.get(key)||groups.set(key,[]).get(key)).push(r);records.push([r[1],title]);}}ts.forEachChild(n,walk)}walk(ast);suites.push([f,records]);}
fs.writeFileSync('/tmp/biskiq-v2/declarations.json',JSON.stringify(suites));let d=[...groups.values()].filter(g=>g.length>1);fs.writeFileSync('/tmp/biskiq-v2/dups.json',JSON.stringify(d));console.log(files.length,d.length,d.reduce((s,g)=>s+g.length-1,0));for(const g of d.slice(0,20)) console.log(JSON.stringify(g).slice(0,500))
```

</details>

<details>
<summary>Facade consolidation and notification-order control</summary>

```python
from pathlib import Path
import subprocess,json,time,re
base=Path('/tmp/biskiq-v2');folder=Path('apps/editor/tests/lib/authoring/stage');files=sorted(folder.glob('stage-facade.*.test.ts'))
tx=[f.read_text() for f in files];cut=tx[0].index("describe(",tx[0].index("it('binds pending"))
assert all(s[:cut]==tx[0][:cut] for s in tx)
def run(label,paths,args=[]):
 cmd=['node_modules/.bin/vitest','run','--mode','fast','--maxWorkers=1','--reporter=default','--reporter=json','--outputFile.json='+str(base/f'{label}.json'),*args,*map(str,paths)]
 start=time.monotonic();r=subprocess.run(cmd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True);(base/f'{label}.log').write_text(r.stdout); j=json.loads((base/f'{label}.json').read_text());print(label,round(time.monotonic()-start,2),j['numPassedTests'],j['numFailedTests'],r.returncode,flush=True)
merged=folder/'facade-compact.test.ts'
src=Path('apps/editor/src/lib/authoring/stage/facade/adapter-bindings.ts');original=src.read_text()
try:
 run('old-facade',files);merged.write_text(tx[0][:cut]+'\n'.join(s[cut:] for s in tx));run('new-facade',[merged])
 assert original.count('queueMicrotask(() => {')==1;src.write_text(original.replace('queueMicrotask(() => {','((run: () => void) => run())(() => {'))
 run('old-mut',files,['-t','binds pending registrations']);run('new-mut',[merged])
finally:src.write_text(original);merged.unlink(missing_ok=True)
```

</details>

<details>
<summary>Native-form evaluation folding</summary>

```python
from pathlib import Path
import subprocess,json,time
f=Path('packages/geometry-core/tests/profile-corpus.test.ts');s=f.read_text()
a=s.index("      it('repeats bit-identically");b=s.index('        const repeated',a)
edit=s[:a].rstrip();assert edit.endswith('});');edit=edit[:-3]+s[b:];edit=edit.replace("it('evaluates to a closed, outward-oriented 2-manifold'", "it('checks manifold, footprint, determinism and golden'")
for label,content in [('original',s),('folded',edit)]:
 try:
  f.write_text(content);r=subprocess.run(['node_modules/.bin/vitest','run','--mode','fast','--maxWorkers=1',str(f)],text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT);print(label,r.returncode,r.stdout[-390:]);assert r.returncode==0
 finally:f.write_text(s)
```

</details>

<details>
<summary>Training and held-out fault matrix</summary>

```python
from pathlib import Path
import subprocess,json
out=Path('/tmp/biskiq-v2');root=Path('apps/editor/src/lib/authoring/stage');suite='apps/editor/tests/lib/authoring/stage/stage-height-sheet.test.ts'
mutations=[('base',None,'',''),('clamp','stage-height-sheet','Math.min(maximum, Math.max(minimum, value))','value'),('nearest','stage-height-sheet','distance < bestDistance ? level : best','distance > bestDistance ? level : best'),('tie','stage-height-sheet','level.elevationMeters < best.elevationMeters','level.elevationMeters > best.elevationMeters'),('release','stage-horizon-ticks','if (tickRank < bestRank)','if (tickRank > bestRank)'),('unpin','stage-height-sheet','!sameHeight(pin, value)','sameHeight(pin, value)'),('chip','stage-horizon-ticks',"rounded > 0 ? '+'","rounded > 0 ? ''"),('pinOrder','stage-height-sheet','[...pinsValue, value].sort((a, b) => a - b)','[...pinsValue, value].sort((a, b) => b - a)')]
results={}
for label,file,b,a in mutations:
 src=root/(str(file)+'.ts');orig=src.read_text() if file else ''
 try:
  if file:assert orig.count(b)==1;src.write_text(orig.replace(b,a))
  dest=out/(label+'-cover.json');r=subprocess.run(['node_modules/.bin/vitest','run',suite,'--mode','fast','--maxWorkers=1','--reporter=json','--outputFile='+str(dest)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  rep=json.loads(dest.read_text());cases=rep['testResults'][0]['assertionResults'];results[label]={t['fullName']:t.get('duration',0) for t in cases if t['status']==('passed' if not file else 'failed')};print(label,len(results[label]),r.returncode,flush=True)
 finally:
  if file:src.write_text(orig)
from itertools import combinations
train=['clamp','nearest','tie','release'];ids=set.union(*(set(results[k]) for k in train))
for size in range(1,5):
 opts=[s for s in combinations(sorted(ids),size) if all(set(s)&results[k].keys() for k in train if results[k])]
 if opts:break
best=min(opts,key=lambda s:(sum(results['base'][x] for x in s),s))
print('retained',best,'heldout',[(k,bool(set(best)&results[k].keys())) for k in ['unpin','chip','pinOrder']],flush=True)
(out/'cover-summary.json').write_text(json.dumps(dict(best=best,kills=results)))
```

</details>

<details>
<summary>Strengthened detent assertion</summary>

```python
from pathlib import Path
import subprocess
src=Path('apps/editor/src/lib/authoring/stage/stage-horizon-ticks.ts');test=Path('apps/editor/tests/lib/authoring/stage/stage-height-sheet.test.ts');source=src.read_text();tests=test.read_text()
try:
 test.write_text(tests.replace('const atLevel = horizonDetentAt({',"""for (const ordered of [ticks, [...ticks].reverse()]) {
   expect(horizonDetentAt({ ticks: ordered, heightMeters: 0.375, toleranceMeters: 0.375, workingLevelId: 'floor' })?.kind).toBe('level');
  }
  const atLevel = horizonDetentAt({"""))
 for name,code in [('control',source),('mutant',source.replace('if (tickRank < bestRank)','if (tickRank > bestRank)'))]:
  src.write_text(code);r=subprocess.run(['node_modules/.bin/vitest','run','--maxWorkers=1',str(test)],text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT);print(name,r.returncode,r.stdout[-280:])
finally:src.write_text(source);test.write_text(tests)
```

</details>

<details>
<summary>Bazel action reuse</summary>

```python
from pathlib import Path
import subprocess,shutil,time
root=Path(__file__).parent;repo=Path.cwd()
rules='''def _impl(ctx):
    out = ctx.actions.declare_file(ctx.label.name + ".pass")
    ctx.actions.run_shell(inputs = ctx.files.srcs, outputs = [out], arguments = [ctx.file.srcs.path, out.path], command = """while IFS= read -r line; do case "$line" in *'export const GOLDEN_DIGESTS'*) echo verified > "$2"; exit 0;; esac; done < "$1"; exit 1""")
    return [DefaultInfo(files = depset([out]))]
finger = rule(implementation = _impl, attrs = {"srcs": attr.label(allow_single_file=True)})
'''
for k in ['a','b']:
 d=root/k;d.mkdir(exist_ok=True)
 (d/'WORKSPACE').write_text('workspace(name="biskiq_probe")\n')
 (d/'defs.bzl').write_text(rules)
 (d/'BUILD').write_text('load(":defs.bzl", "finger")\nfinger(name="corpus",srcs="goldens.ts")\n')
 shutil.copy(repo/'packages/geometry-core/tests/__fixtures__/goldens.ts',d/'goldens.ts')
def run(k,label):
 cmd=[str(root/'bazel-7.4.1-darwin-arm64'),'--output_user_root='+str(root/'state'),'build','--noenable_bzlmod','--jobs=1','--disk_cache='+str(root/'cache'),'//:corpus'];t=time.monotonic();r=subprocess.run(cmd,cwd=root/k,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True);print(label,round(time.monotonic()-t,2),r.returncode,[l for l in r.stdout.splitlines() if 'processes:' in l or 'ERROR:' in l][:3],flush=True);(root/(label+'.log')).write_text(r.stdout)
run('a','cold');run('a','warm');(root/'a/unrelated').write_text('x');run('a','unrelated');run('b','cross');f=root/'b/goldens.ts';before=f.read_text();f.write_text(before.replace('export const GOLDEN_DIGESTS','export const MISSING'));run('b','changed');f.write_text(before);run('b','restored')
for k in ['a','b']:subprocess.run([str(root/'bazel-7.4.1-darwin-arm64'),'--output_user_root='+str(root/'state'),'shutdown'],cwd=root/k,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
```

</details>

<details>
<summary>Scenario arithmetic</summary>

```python
import json,statistics as st,subprocess as sp
from pathlib import Path
root=Path('/tmp/biskiq-radical-ci');qs=json.load(open(root/'pairs.json'));rows=json.load(open(root/'replay.json'))['rows']
for f,c,h in [(1,1,0),(.8,.7,.5),(.5,.5,.8)]:
 v=280.5*(.35*f+.65*c); costs=[];times=[];other=[];wall=[]
 for q,r in zip(qs,rows):
  paths=sp.check_output(['git','diff','--name-only',q['base'],q['group_sha']],text=True).splitlines()
  doc=all(p.endswith('.md') and p.startswith('docs/') and p!='docs/README.md' for p in paths)
  db=any(p.startswith(('apps/api/','packages/project-model/','packages/layout-core/')) for p in paths)
  dirty=1-h;j=[] if doc else [v*max(.1,r[6]/605)*dirty,55*c*dirty,28*dirty,41.5*dirty,34.5*f*dirty]
  if db:j+=[65.5+3*3,6]
  costs.append(8+sum(j));fast=j[0]/4 if j else 0;rest=[fast]+j[1:5];old=6+max(rest+([79.5] if db else []));new=6+max(rest+([3+5+36.26] if db else []))
  times.append(new);wall.append(old)
  if not db:other.append(new)
 full=v+55*c+34.5*f+65.5+41.5+28+15+6+7+3*3+24
 total=sum(costs)+85*12+18*45+3*full
 print('f,c,h',f,c,h,'full_s',round(full,1),'paired_integrate_budget',round(sum(costs),1),'median_before_after',st.median(wall),st.median(times),'max',max(times),'nonDB med',st.median(other),'allin',round(total,1),'eff',round(74717/total,2))
```

</details>

The Bazel probe assumes the official 7.4.1 Darwin/arm64 binary has been checked against its published SHA-256 and placed beside the script. Execute from the audit checkout so the copied input is the real reference fixture. The synthetic action checks a declaration, not geometry correctness.
