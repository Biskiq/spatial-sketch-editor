# Probe notebook for the handoff

Archival source for the bounded local probes. Use a clean disposable checkout at the product revision in the handoff. The examples reproduce the original scratch layout; set a fresh scratch directory and update the hardcoded paths if necessary. The mutation probes temporarily edit the disposable source and restore it. Run experiments serially. Local timings include machine load and are specific to the observed runs.

The historical archive and paired-run JSON inputs for the census and frontier come from the [first audit](measurements.md). For a different machine, reconstruct those inputs from that audit, or read the per-pair candidate counts directly from its ledger. The outputs and their interpretation are in the [experiments and replay](frontier.md).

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

The Bazel probe assumes the official 7.4.1 Darwin/arm64 binary has been checked against its published SHA-256 and placed beside the script. Execute from the audit checkout so the copied input is the real reference fixture. The synthetic action checks a declaration, not geometry correctness.

<details>
<summary>Discrete replay of the 18 integrations (supersedes the fractional scenario arithmetic)</summary>

```python
# Discrete hit/miss replay of the 18 integrations under the final policy.
# Run from the audit-tip lab checkout: the static graph is built from its tracked tree.
import json, re, sys, math, datetime, statistics as st, subprocess, collections
sys.path.insert(0, '/tmp/biskiq-radical-ci')
from graph import closure, tests as FAST, git
R = '/tmp/biskiq-radical-ci/'; SCR = sys.argv[1]
ts = lambda s: datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()
pairs = json.load(open(R + 'pairs.json')); runs = {r['id']: r for r in json.load(open(R + 'runs.json'))['workflow_runs']}
rows = json.load(open(R + 'rows.json')); last = {r['id']: r for r in rows if r['last']}
suites = json.load(open('/tmp/biskiq-v2/suites.json'))
release = {r[0]: r[2]['success'] for r in json.load(open(SCR + '/../deploy/release.json'))}
med = lambda a: round(st.median(a), 1)
p95 = lambda a: sorted(a)[math.ceil(len(a) * .95) - 1]
def jobs(i):
    a = runs[i]['run_attempt']
    return [j for j in json.load(open(f'{R}jobs-{i}-{a}.json'))['jobs'] if j.get('runner_id') and j['conclusion'] in ('success', 'failure', 'cancelled')]
dur = lambda j: ts(j['completed_at']) - ts(j['started_at'])
def step(j, names):
    return sum(ts(s['completed_at']) - ts(s['started_at']) for s in j['steps'] if s.get('completed_at') and any(s['name'].startswith(n) for n in names))
MAIN = ['Run the suites', 'Run node tools/harness/run-suite', 'Run npx biome', 'Run npm run test:tooling', 'Check pinned', 'Run npm run check:']
# ---- measured hosted constants from the 18 Full groups
lane_of = {'npm run test:fast': 'fast', 'npm run test:arch': 'arch', 'npm run build': 'build', 'npm run test:heavy': 'heavy', 'npm run check': 'check', 'npm run check:api': 'apicheck', 'package checks': 'pkg', 'npm run test:api': 'db', 'static checks': 'static', 'linux-x64': 'goldens', 'classify and check static changes': 'prepare', 'merge gate': 'gate'}
setup = collections.defaultdict(list); work = collections.defaultdict(list); gap = []
for q in pairs:
    js = jobs(q['group']); by = {}
    for j in js:
        lane = lane_of.get(j['name'])
        if not lane: continue
        by[lane] = j; w = step(j, MAIN); setup[lane].append(dur(j) - w); work[lane].append(w)
    lanes = [j for l, j in by.items() if l not in ('prepare', 'gate')]
    gap.append(last[q['group']]['wall'] - dur(by['prepare']) - dur(by['gate']) - max(dur(j) for j in lanes))
SET = {k: med(v) for k, v in setup.items()}; WORK = {k: med(v) for k, v in work.items()}
GAP = med(gap)
minimal = sorted(r['wall'] for r in rows if r['last'] and r['profile'] == 'minimal' and r['final'] == 'success')
FLOOR = med(minimal)  # measured hosted prepare + join with no lanes
print('setup', SET); print('work', WORK); print('dispatch gap', GAP, 'minimal floor', FLOOR, 'n', len(minimal))
# ---- fast-file weights: body ms + per-file collection/environment share, calibrated to the Full step
OVER = (37.15 + 2.02 + 359.59 + 51.03 + 46.08) / 605
fastfiles = sorted(FAST)
cost = {f: (suites.get(f, [0, 0])[1] / 1000) + OVER for f in fastfiles}
KAPPA = WORK['fast'] / sum(cost.values())  # job wall per unit file cost on one hosted runner
print('fast files', len(fastfiles), 'missing timings', sum(f not in suites for f in fastfiles), 'kappa', round(KAPPA, 4))
def lpt(files, k):
    bins = [0.0] * k
    for c in sorted((cost[f] for f in files), reverse=True): bins[bins.index(min(bins))] += c
    return [b * KAPPA for b in bins]
DOCS = re.compile(r'^(?:(?:docs|broad-research)/.*\.md|README\.md)$', re.I)
CONFIG = re.compile(r'(?:^|/)(?:\.[^/]+|[^/]*config[^/]*|package(?:-lock)?\.json|Dockerfile[^/]*)$', re.I)
BROAD = re.compile(r'^(?:\.github/|tools/harness/|apps/editor/tests/(?:setup|support|kit|helpers)|apps/editor/vitest|vitest)')
HEAVY = re.compile(r'^(?:packages/|apps/editor/src/lib/(?:layout|render|authoring)/)')
CONSEQ_EDITOR = re.compile(r'^apps/editor/tests/.*(?:/save/|/f4/|project-session|/visitor/|publication|save-)')
APIENV = re.compile(r'^(?:apps/api/(?!AGENTS\.md$)|packages/(?!tsconfig/))')
def plan(paths):
    code = [p for p in paths if not DOCS.match(p)]
    if not code: return {'lanes': set(), 'fast': set(), 'broad': False}
    broad = any(CONFIG.search(p) or BROAD.match(p) for p in code)
    if broad: return {'lanes': {'arch', 'check', 'build', 'heavy', 'pkg', 'apicheck', 'db', 'static'}, 'fast': set(fastfiles), 'broad': True}
    lanes = {'arch', 'static'}
    if any(p.startswith(('apps/editor/', 'packages/')) for p in code): lanes |= {'check', 'build'}
    if any(HEAVY.match(p) for p in code): lanes.add('heavy')
    if any(p.startswith('packages/') for p in code): lanes.add('pkg')
    if any(APIENV.match(p) for p in code): lanes |= {'apicheck', 'db'}
    fast = (closure(code) & FAST) | {p for p in code if p in FAST}
    # Consequential suites use their sound (workspace-package) envelope, not the import closure.
    PKGDEPS = {'packages/camera-core': {'packages/camera-core'}, 'packages/geometry-core': {'packages/geometry-core'}, 'packages/layout-core': {'packages/layout-core'},
               'packages/project-model': {'packages/project-model', 'packages/camera-core', 'packages/geometry-core', 'packages/layout-core'}}
    for pkg, env in PKGDEPS.items():
        if any(p.startswith(tuple(e + '/' for e in env)) for p in code): fast |= {f for f in fastfiles if f.startswith(pkg + '/')}
    if any(p.startswith(('apps/editor/src/', 'packages/')) for p in code): fast |= {f for f in fastfiles if CONSEQ_EDITOR.search(f)}
    return {'lanes': lanes, 'fast': fast, 'broad': False}
def lane_roots_touched(lane, paths):
    code = [p for p in paths if not DOCS.match(p)]
    if not code: return False
    return bool(plan(code)['lanes'] & {lane}) or any(CONFIG.search(p) or BROAD.match(p) for p in code)
def diff(a, b): return git('diff', '--no-renames', '--name-only', a, b)
def tree(c): return git('rev-parse', c + '^{tree}')[0]
out = []
for q in pairs:
    # Same-tree pairs: the group commit carries the identical tree (pr_tree from the API).
    pr_tree_commit = q['group_sha'] if q['same_tree'] else q['pr_merge']
    d_g = diff(q['base'], q['group_sha']); d_pr = diff(q['pr_base'], pr_tree_commit); d_pg = diff(pr_tree_commit, q['group_sha'])
    same_tree = tree(pr_tree_commit) == tree(q['group_sha']); assert same_tree == q['same_tree'] and (not same_tree or tree(q['group_sha']) == q['pr_tree']), q['pr']
    Pg, Pp = plan(d_g), plan(d_pr)
    stale_fast = closure([p for p in d_pg if not DOCS.match(p)]) if d_pg else set()
    broad_pg = any(CONFIG.search(p) or BROAD.match(p) for p in d_pg)
    miss_fast = {f for f in Pg['fast'] if f not in Pp['fast'] or f in stale_fast or broad_pg}
    HIST = 'packages/project-model/tests/shipped-model-pins.test.ts'; LEDGER = 'packages/project-model/shipped-model-pins.json'
    blob = lambda c: subprocess.run(['git', 'rev-parse', c + ':' + LEDGER], capture_output=True, text=True).stdout.strip()
    hist_changed = blob(q['pr_base']) != blob(q['base'])
    if HIST in Pg['fast'] and hist_changed: miss_fast.add(HIST)
    miss_lanes = set()
    for lane in Pg['lanes']:
        if lane not in Pp['lanes']: miss_lanes.add(lane)
        elif lane == 'db' or lane == 'apicheck':
            if not same_tree: miss_lanes.add(lane)
        elif d_pg and lane_roots_touched(lane, d_pg): miss_lanes.add(lane)
    # broad-fallback sensitivity: any fast miss pays the whole fast lane; any miss at all pays every planned lane
    fastwall = {k: (max(lpt(miss_fast, k)) if miss_fast else 0) for k in (1, 2, 4)}
    def wall(k, warm=False, dbsplit=False, fallback=False):
        mf, ml = (set(Pg['fast']) if (fallback and (miss_fast or miss_lanes)) else miss_fast), (set(Pg['lanes']) if (fallback and (miss_fast or miss_lanes)) else miss_lanes)
        fw = max(lpt(mf, k)) if mf else 0
        paths = ([fw + (0 if warm else SET['fast'])] if mf else [])
        for l in ml:
            if l == 'db': w = (3 + 5 + 36.26) if dbsplit else WORK['db'] + (14 if warm else 0)
            else: w = WORK[l]
            paths.append(w + (0 if warm else SET[l] + (0 if l != 'db' else 0)))
        if warm: return 6 + max(paths, default=0)
        return FLOOR + ((GAP + max(paths)) if paths else 0)
    def runner(k, fallback=False):
        mf, ml = (set(Pg['fast']) if (fallback and (miss_fast or miss_lanes)) else miss_fast), (set(Pg['lanes']) if (fallback and (miss_fast or miss_lanes)) else miss_lanes)
        c = SET['prepare'] + SET['gate'] + WORK.get('prepare', 0)
        if mf: c += k * SET['fast'] + sum(lpt(mf, k))
        for l in ml: c += SET[l] + WORK[l]
        return c
    def preflight_cost(k):  # cold hosted selected preflight for the final PR revision, excluding push diagnostics already paid
        c = 0; mf = Pp['fast']
        if mf: c += k * SET['fast'] + sum(lpt(mf, k))
        for l in Pp['lanes'] - {'arch', 'static'}: c += SET[l] + WORK[l]
        return c
    def preflight_wall(k):
        paths = ([SET['fast'] + max(lpt(Pp['fast'], k))] if Pp['fast'] else []) + [SET[l] + WORK[l] for l in Pp['lanes']]
        return FLOOR + ((GAP + max(paths)) if paths else 0)
    # postsubmit cached Full on the merge commit: sound envelope = workspace-package roots; misses are what integration did not run
    pk = set()
    for p in d_g:
        m = re.match(r'^(apps/editor|apps/api|packages/[^/]+)/', p)
        if m and not DOCS.match(p): pk.add(m.group(1))
    deps = {'packages/project-model': {'apps/editor', 'apps/api'}, 'packages/layout-core': {'packages/project-model', 'apps/editor', 'apps/api'}, 'packages/camera-core': {'packages/project-model', 'apps/editor'}, 'packages/geometry-core': {'packages/project-model', 'apps/editor'}}
    reach = set(pk); todo = list(pk)
    while todo:
        for n in deps.get(todo.pop(), ()):
            if n not in reach: reach.add(n); todo.append(n)
    sound = set(fastfiles) if Pg['broad'] else {f for f in fastfiles if any(f.startswith(r + '/') for r in reach)}
    post_miss = sound - Pg['fast']
    post_wall = (FLOOR + GAP + SET['fast'] + max(lpt(post_miss, 2))) if post_miss else FLOOR
    post_cost = (SET['prepare'] + SET['gate'] + (2 * SET['fast'] + sum(lpt(post_miss, 2)))) if post_miss else SET['prepare'] + SET['gate']
    TEST = {'fast', 'arch', 'heavy', 'db', 'static'}
    tw = lambda files, lanes: (sum(cost[f] for f in files) * KAPPA if files else 0) + sum((WORK[l] if l != 'static' else 6) for l in lanes if l in TEST)
    pre_test = round(tw(Pp['fast'], Pp['lanes'] - {'arch', 'static'})); integ_test = round(tw(miss_fast, miss_lanes)); post_test = round(tw(post_miss, set()))
    G = last[q['group']]; Rr = last[q['run']]
    ev = q['events']; adm = max(ts(t) for t in ev['added_to_merge_queue'] if ts(t) <= ts(runs[q['group']]['created_at']))
    enq_merge = ts(ev['merged'][-1]) - adm; handoff = enq_merge - G['wall']
    o = dict(pre_test=pre_test, integ_test=integ_test, post_test=post_test, hist_in_plan=HIST in Pg['fast'], hist_changed=hist_changed, pr=q['pr'], same_tree=same_tree, same_base=q['pr_base'] == q['base'], docs=not Pg['lanes'] and not Pg['fast'], broad=Pg['broad'],
             g_fast=len(Pg['fast']), pr_fast=len(Pp['fast']), miss_fast=len(miss_fast), miss_lanes=sorted(miss_lanes), lanes=sorted(Pg['lanes']),
             hit=not miss_fast and not miss_lanes,
             obs_group=G['wall'], obs_pr=Rr['wall'], obs_enq=round(enq_merge), handoff=round(handoff),
             cold={k: round(wall(k)) for k in (1, 2, 4)}, cold_split=round(wall(4, dbsplit=True)), cold_fallback=round(wall(4, fallback=True)),
             warm=round(wall(4, warm=True, dbsplit=True)), warm_fallback=round(wall(4, warm=True, dbsplit=True, fallback=True)),
             runner={k: round(runner(k)) for k in (1, 2, 4)}, runner_fallback=round(runner(4, fallback=True)),
             pre_cost=round(preflight_cost(2)), pre_wall=round(preflight_wall(2)),
             post_miss=len(post_miss), post_wall=round(post_wall), post_cost=round(post_cost), release=release.get(q['pr']))
    out.append(o); print(json.dumps(o), flush=True)
json.dump(dict(rows=out, setup=SET, work=WORK, gap=GAP, floor=FLOOR, kappa=KAPPA, over=OVER), open(SCR + '/discrete.json', 'w'))
```

</details>

Run from the audit-tip lab checkout: `python3 -I discrete.py <dir>`, where `<dir>/../deploy/release.json` holds the per-pair merge-to-success seconds from the deployment query below.

<details>
<summary>Native-form fold against catalog canaries 11 and 12</summary>

```python
# Native-form fold vs catalog canaries 11 and 12, original then folded.
from pathlib import Path
import subprocess, os, sys
lab = Path('/tmp/biskiq-v2/lab'); os.chdir(lab)
f = Path('packages/geometry-core/tests/profile-corpus.test.ts'); s = f.read_text()
a = s.index("      it('repeats bit-identically"); b = s.index('        const repeated', a)
edit = s[:a].rstrip(); assert edit.endswith('});'); edit = edit[:-3] + s[b:]
edit = edit.replace("it('evaluates to a closed, outward-oriented 2-manifold'", "it('checks manifold, footprint, determinism and golden'")
try:
    for label, content in [('original', s), ('folded', edit)]:
        f.write_text(content)
        r = subprocess.run(['node_modules/.bin/vitest', 'run', '--mode', 'fast', '--maxWorkers=1', str(f)], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        tail = [l for l in r.stdout.splitlines() if 'Tests' in l][-1:]
        print(label, 'clean', r.returncode, tail, flush=True)
        for cid in ['11-orientation-sign', '12-mesh-digest-multiplier']:
            r = subprocess.run(['node', 'tools/canaries/run.mjs', '--only', cid], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            lines = [l for l in r.stdout.splitlines() if cid in l or 'killed' in l or 'survived' in l]
            print(label, cid, r.returncode, lines[-3:], flush=True)
finally:
    f.write_text(s)
print(subprocess.run(['git', 'status', '--short'], text=True, capture_output=True).stdout or 'clean')
```

</details>

<details>
<summary>P23B.11 duplicate builds</summary>

```python
# P23B.11: reuse liveRows for the nonce baseline and share production-carry analyses.
from pathlib import Path
import subprocess, os, json, time
lab = Path('/tmp/biskiq-v2/lab'); os.chdir(lab)
out = Path('<scratch>')
f = Path('packages/layout-core/tests/p23b11-correspondence-reference.test.ts'); s = f.read_text()
e = s
old_base = "const baseRows = frozenCaseRows(plannerCases);"
assert e.count(old_base) == 1
e = e.replace(old_base, "const baseRows = plannerCases.map((entry) => liveRows[P23B11_CORRESPONDENCE_CASES.indexOf(entry)]!);")
memo = """
const carryAnalyses = new Map<string, ReturnType<typeof analyzeCorrespondenceCase>>();
function carryAnalysis(entry: (typeof P23B11_CORRESPONDENCE_CASES)[number]) {
	let analysis = carryAnalyses.get(entry.id);
	if (!analysis) {
		analysis = analyzeCorrespondenceCase(entry, captureFor(`p23b11-${entry.id}`), 'production-carry');
		carryAnalyses.set(entry.id, analysis);
	}
	return analysis;
}
"""
anchor = "/** The OR-1 letters a case's `covers` field names. */"
assert e.count(anchor) == 1
e = e.replace(anchor, memo.strip() + "\n\n" + anchor)
call1 = """			const analysis = analyzeCorrespondenceCase(
				entry,
				captureFor(`p23b11-${entry.id}`),
				'production-carry'
			);"""
assert e.count(call1) == 1
e = e.replace(call1, "			const analysis = carryAnalysis(entry);")
call2 = """			return productionCarryRow(
				analyzeCorrespondenceCase(
					entry,
					captureFor(`p23b11-${entry.id}`),
					'production-carry'
				)
			);"""
assert e.count(call2) == 1
e = e.replace(call2, "			return productionCarryRow(carryAnalysis(entry));")
rows = []
def run(label, content):
    f.write_text(content)
    rep = out / f'p23b11-{label}-{len(rows)}.json'
    t = time.monotonic()
    r = subprocess.run(['node_modules/.bin/vitest', 'run', '--mode', 'fast', '--maxWorkers=1', '--reporter=default', '--reporter=json', '--outputFile.json=' + str(rep), str(f)], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    sec = round(time.monotonic() - t, 2)
    j = json.loads(rep.read_text())
    body = sum((a.get('duration') or 0) for tr in j['testResults'] for a in tr['assertionResults'])
    file_ms = [tr['endTime'] - tr['startTime'] for tr in j['testResults']]
    row = [label, sec, r.returncode, j['numPassedTests'], j['numFailedTests'], round(body), file_ms]
    print(row, flush=True); rows.append(row)
try:
    for label in ['original', 'deduped', 'deduped', 'original', 'original', 'deduped']:
        run(label, s if label == 'original' else e)
finally:
    f.write_text(s)
(out / 'p23b11-rows.json').write_text(json.dumps(rows))
print(subprocess.run(['git', 'status', '--short'], text=True, capture_output=True).stdout or 'clean')
```

</details>

<details>
<summary>Nx 24.1.0 probe</summary>

```sh
# Disposable worktree of the audited tree; scripts disabled; daemon and Cloud off.
git -C /tmp/biskiq-v2/lab worktree add --detach /tmp/biskiq-v2/nx-lab HEAD && cd /tmp/biskiq-v2/nx-lab
npm ci --no-audit --no-fund
npm install --no-save --ignore-scripts --no-audit --no-fund nx@24.1.0 @nx/vitest@24.1.0 @nx/vite@24.1.0 @nx/js@24.1.0
npm audit signatures
cat > nx.json <<'JSON'
{ "namedInputs": { "default": ["{projectRoot}/**/*", "sharedGlobals"], "sharedGlobals": ["{workspaceRoot}/package-lock.json"],
                   "production": ["default", "!{projectRoot}/tests/**/*"] },
  "plugins": [{ "plugin": "@nx/vitest", "include": ["packages/*/vitest.config.ts"],
                "options": { "testTargetName": "test", "ciTargetName": "test-ci" } }] }
JSON
export NX_DAEMON=false NX_NO_CLOUD=true NX_TUI=false
npx nx show project @portfolio/geometry-core --json            # child targets and their inputs
npx nx affected -t test-ci --files=packages/layout-core/src/level/document-gate-changed.ts --explain=stdout
npx nx run-many -t test-ci -p @portfolio/project-model       # refused without Nx Cloud
T=$(npx nx show project @portfolio/project-model --json | node -e "let j='';process.stdin.on('data',d=>j+=d).on('end',()=>console.log(Object.keys(JSON.parse(j).targets).filter(k=>k.startsWith('test-ci--')).join(',')))")
npx nx run-many -t "$T" -p @portfolio/project-model --parallel=4   # cold, then repeat for warm
(cd packages/project-model && ../../node_modules/.bin/vitest run)  # one-process comparison
npx nx reset --only-cache && npx nx run-many -t "$T" -p @portfolio/project-model --parallel=4
NX_DAEMON=true npx nx daemon --start && npx nx show projects && ps -A -o rss,command | grep daemon/server
# Clean up: the default cache lives under ~/.nx/<repo key>.
npx nx daemon --stop; git -C /tmp/biskiq-v2/lab worktree remove --force /tmp/biskiq-v2/nx-lab; rm -rf ~/.nx
```

</details>

<details>
<summary>Deployment timing and synthetic merge commits</summary>

```sh
# Merge-to-production per sampled merge commit (read-only).
gh api "repos/Biskiq/spatial-sketch-editor/deployments?per_page=100" > deployments.json
# For each group_sha in pairs.json: find its deployment, then
gh api "repos/Biskiq/spatial-sketch-editor/deployments/<id>/statuses" --jq '.[] | [.state, .created_at] | @tsv'
# Fetch the synthetic PR merge commits for the three pairs whose trees differ.
git fetch --no-tags origin <pr_merge_sha>
```

</details>
