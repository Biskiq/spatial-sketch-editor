"""The qualification of README.md, frozen in qualification.json and run once.
qualify.py freeze                     writes qualification.json: the hash of every file that takes part, seeds, counts, gates
qualify.py run <work> [--rehearse]    checks the hashes and inputs, builds both programs and runs the plan once, stage by stage.
                                      After each stage its gates are read into <work>/stage-<k>; the first that fails ends the run
qualify.py report <work> <out> [--rehearse]   every reader over all stages, its exit status kept; exits 1 when a gate fails or was not reached.
                                      Only after a whole formal run that passed does it write <out>/qualified.json, which scope.total reads
qualify.py pack <work> <folder>       batches, histories and the log as one archive, and a manifest of them
qualify.py check <folder> <work>      unpacks that archive into an empty folder and checks every file against the manifest
A run that was cut off goes on where it stopped, if its log is what this program would have written; a line that finished is never run again. A rehearsal has a hundredth of the
light, other seeds, and the second holdout in place of the third, whose light nobody has looked at. Its gates fail for want of light,
so it goes on through all stages, unless told to stop as the real one does (--stop)."""
import glob, json, os, platform, re, shutil, subprocess, sys, tarfile, tempfile, time
import archive, evidence

HERE = os.path.dirname(os.path.abspath(__file__))
NAME = 'g4-cp05-v2'
CXX = ['clang++', '-O3', '-std=c++20', '-mcpu=native', '-Wall']
FILES = ['forward.cpp', 'reverse.cpp', *(f'{n}.py' for n in 'qualify archive evidence judge pool planted controls histories places materials scope surfaces test_judge'.split()),
         *(f'inputs/{r}.txt' for r in ('gallery', 'hall')), *(f'sensors/{r}{k}.txt' for r in ('gallery', 'hall') for k in ('', '-holdout-2', '-holdout-3'))]
TOOLS = ('machine', 'python', 'numpy', 'scipy', 'pillow', 'compiler') # what is frozen of the machine that runs it
TEXTURES = '../../../../apps/editor/static/textures'
FILES += [f'{TEXTURES}/{t}' for t in ('plaster-warm/map.png', 'plaster-warm/roughness.png', 'stone-travertine/color.webp', 'stone-travertine/orm.webp', 'wood-walnut-veneer/color.webp', 'wood-walnut-veneer/orm.webp')]
# In this order. The controls that failed before come first, then the tightest precision.
STAGES = ['gallery-frozen', 'hall-holdout-3', 'gallery-holdout-3', 'hall-frozen']
RULES = {'stop': 'the first stage with a failed gate, or a line that fails twice, ends the run as failed; later stages stay unmeasured and nothing is run again with other seeds or counts',
         'forward': 'a defect in forward.cpp voids every forward run, control and comparison; reverse stands', 'reverse': 'a defect in reverse.cpp voids every reverse run and comparison; forward stands',
         'inputs': 'a wrong room input voids both runs of that room; a wrong sensor voids that sensor alone if both programs read the same', 'readers': 'a defect in a reader voids no batches; they are read again and both readings are kept',
         'holdout': 'a correction made after a look at a holdout needs a new holdout', 'authority': 'only a formal run with every stage recorded and every gate passed, read again by report, qualifies anything; rehearsals, probes, unfinished and failed runs are diagnosis, whatever their pairs say',
         'more': 'more light later is another protocol with its own seeds, declared before it runs; these batches stay as they are'}
GATES = {'differs': 'no pair of either room, frozen or holdout, is DIFFERS', 'coverage': 'the 95% interval holds zero in 90% of the lit pairs of each holdout',
         'returned': 'returned light pooled over a holdout, for all sensors and for incident flux alone, is within 1% with a half-width below 1/3%',
         'planted': 'of two forward runs, an error of 4% or 10% planted in one never agrees; with none planted nothing DIFFERS and something agrees',
         'controls': 'no-side-exit at 5 of 5, hide-sliver at 1 of 1, direct-twice at 29 of 29, under Holm over all lit pairs of the room; the untouched and the impossible defect nowhere',
         'inputs': 'materials.py finds no constant that is not as authored; places.py finds every sensor bare', 'scope': 'only pairs that the judge calls agrees are qualified; open is not agreement'}


def plan():
    """name, program, room, sensors, light or mode, paths a batch, seed, defect"""
    rows = []
    def add(name, program, room, sensors, what, count, seed, defect=''):
        rows.append(dict(name=name, program=program, room=room, sensors=sensors, what=what, count=int(count), batches=8, seed=seed, defect=defect))
    for r, room in enumerate(('gallery', 'hall')):
        hall = room == 'hall'
        for k, kind in enumerate(('frozen', 'holdout-3')):
            n, q, z = f'{room}-{kind}', f'sensors/{room}{"" if kind == "frozen" else "-" + kind}.txt', 51000 + 2000 * r + 1000 * k
            if n == 'gallery-frozen': # the west lamp gets four times the light: `sill` is the hardest control
                for light in ('moon', 'sun', 'sky', 'sky-ground', *(f'gallery-light-{l}' for l in ('centre', 'east', 'west'))):
                    add(f'{n}-F', 'forward', room, q, light, 1e8 if light.endswith('west') else 2.5e7, z + 100)
            else: add(f'{n}-F', 'forward', room, q, 'all', 1.5e7 if hall else 2.5e7, z + 100)
            add(f'{n}-R', 'reverse', room, q, 'day', (5e4 if kind == 'frozen' else 2e5) if hall else 1e5, z + 200)
            add(f'{n}-R', 'reverse', room, q, 'lamps', (5e4 if kind == 'frozen' else 2e5) if hall else 4e5 if kind == 'frozen' else 1e5, z + 300)
            add(f'{n}-R-glass', 'reverse', room, q, 'glass', 5e4, z + 400)
            if kind != 'frozen': add(f'{n}-N', 'forward', room, q, 'all', 1.5e7 if hall else 2.5e7, z + 500)
    for i, (light, defect) in enumerate([*(('sun', d) for d in ('no-side-exit', 'hide-sliver', 'no-next-side-exit')), *((f'gallery-light-{l}', 'direct-twice') for l in ('centre', 'east', 'west'))]):
        add(f'gallery-frozen-{defect}', 'forward', 'gallery', 'sensors/gallery.txt', light, 1e8 if light.endswith('west') else 2.5e7, 55100 + 100 * i, defect)
    return sorted(rows, key=lambda r: STAGES.index(r['name'].split('-no-')[0].split('-hide-')[0].split('-direct-')[0].rsplit('-F', 1)[0].rsplit('-N', 1)[0].rsplit('-R', 1)[0]))


def rehearsal(rows):
    return [dict(r, count=max(200, r['count'] // 100), seed=r['seed'] + 40000, sensors=r['sensors'].replace('holdout-3', 'holdout-2')) for r in rows]


def line(r, programs='.', out='scored'):
    return [f'{programs}/{r["program"]}', r['room'], r['what'], str(r['count']), str(r['batches']), str(r['seed']), f'{out}/{r["name"]}',
            f'sensors={r["sensors"]}', 'contact=glued', 'colour=waves', *([f'defect={r["defect"]}'] if r['defect'] else [])]


def tools():
    import numpy, scipy, PIL
    return dict(machine=platform.machine(), python=platform.python_version(), numpy=numpy.__version__, scipy=scipy.__version__, pillow=PIL.__version__,
                compiler=subprocess.run([CXX[0], '--version'], capture_output=True, text=True, check=True).stdout.split('\n')[0])


def design(toolchain):
    """Everything that is frozen, as text. The manifest must be this text to the last byte: nothing missing, nothing more, nothing twice."""
    return json.dumps(dict(name=NAME, compiler=CXX, toolchain=toolchain, files={f: archive.sha(f) for f in FILES}, gates=GATES, stages=STAGES, rules=RULES, plan=plan()), indent=1) + '\n'


def frozen():
    text = ''.join(lines('qualification.json'))
    try: m = json.loads(text); t = m['toolchain']; whole = set(t) == set(TOOLS) and all(isinstance(v, str) and v for v in t.values())
    except (ValueError, KeyError, TypeError): sys.exit('not what was frozen: no manifest that can be read')
    if not whole: sys.exit('not what was frozen: toolchain')
    if text != design(t):
        want = json.loads(design(t)); sys.exit(f'not what was frozen: {[k for k in {**want, **m} if m.get(k) != want.get(k)] or "the text itself"}')
    return m


def freeze():
    text = design(tools())
    with open('qualification.json', 'w') as f: f.write(text)


def lines(path):
    with open(path) as f: return f.readlines()
def stage(r): return next(k for k in STAGES if r['name'].startswith(k))
def wrote(r):
    """The files that a line of the plan leaves behind."""
    every, suns = evidence.lights(r['room'])
    lamps = {l.split()[1] for l in lines(f'inputs/{r["room"]}.txt') if l.startswith('point')}
    which = {'all': every, 'day': [l for l in every if l not in lamps], 'lamps': [l for l in every if l in lamps], 'glass': [l for l in every if l in suns]}.get(r['what'], [r['what']])
    ends = ('batches', 'modes', 'bounds') if r['program'] == 'forward' else ('batches', 'modes')
    return [f'{r["name"]}.{l}.{e}' for l in which for e in ends]


def names(k):
    """The gates of a stage. Its record has these and no others."""
    if k == 'inputs': return ['materials', 'places gallery', 'places hall']
    return [f'judge {k}', *([f'returned {k}', f'planted {k}'] if 'holdout' in k else []), *(['controls'] if k == 'gallery-frozen' else [])]


def machine(rehearse, stop):
    git = lambda *a: subprocess.run(['git', *a], capture_output=True, text=True, check=True).stdout.strip()
    if not rehearse and git('status', '--porcelain', '--', 'qualification.json', *FILES): sys.exit('commit what is frozen first')
    return dict(name=NAME, manifest=archive.sha('qualification.json'), rehearsal=rehearse, stop=stop, commit=git('rev-parse', 'HEAD'), system=platform.platform(), **tools())


def records(path):
    def once(pairs):
        if len({k for k, _ in pairs}) != len(pairs): raise ValueError('a key twice')
        return dict(pairs)
    try: log = [json.loads(l, object_pairs_hook=once) for l in lines(path)]
    except (OSError, ValueError) as why: sys.exit(f'the log cannot be read: {why}')
    if not log or not all(isinstance(d, dict) for d in log): sys.exit('the log cannot be read: empty, or no records')
    return log


def follow(log, m, rehearse):
    """Walks the whole log in the one order in which `run` can write it and refuses any other: a record that is missing, empty, early, twice or
    not of its place. Gives the lines that finished, the stages with their gates, and what ended the run, if anything did. A failure ends it by itself: only its own
    `stopped` may stand behind it, and a run cut off before it could write that has ended as well."""
    def no(i, why): sys.exit(f'the log is not that of a run: record {i + 1}: {why}')
    is_hash = lambda h: isinstance(h, str) and re.fullmatch('[0-9a-f]{64}', h) is not None
    head = log[0]
    if set(head) != {'name', 'manifest', 'rehearsal', 'stop', 'commit', 'system', 'programs', *TOOLS}: no(0, 'not a whole heading')
    if head['name'] != NAME or head['manifest'] != archive.sha(f'{HERE}/qualification.json') or head['rehearsal'] is not rehearse: sys.exit('this folder belongs to another manifest')
    if {k: head[k] for k in TOOLS} != m['toolchain']: no(0, 'not the frozen toolchain')
    if type(head['stop']) is not bool or not (head['stop'] or rehearse): no(0, 'a formal run stops at a failed gate')
    if not isinstance(head['programs'], dict) or set(head['programs']) != {'forward', 'reverse'} or not all(map(is_hash, head['programs'].values())): no(0, 'programs')
    if not re.fullmatch('[0-9a-f]{40}', str(head['commit'])): no(0, 'commit')
    want = rehearsal(plan()) if rehearse else plan(); steps = ['inputs', *(x for k in STAGES for x in (*(r for r in want if stage(r) == k), k))]
    done, passed, at, misses, over, mark = [], {}, 0, 0, None, None
    for i, d in enumerate(log[1:], 1):
        if over:
            if mark and d == dict(stopped=mark): mark = None; continue
            no(i, f'something behind the end ({over})')
        if at == len(steps): no(i, 'something behind the last stage')
        x = steps[at]
        if isinstance(x, str):
            if set(d) != {'stage', 'passed'} or d['stage'] != x: no(i, f'the gates of {x} are due')
            p = d['passed']
            if not isinstance(p, dict) or sorted(p) != sorted(names(x)) or not all(type(v) is bool for v in p.values()): no(i, f'not the gates of {x}')
            passed[x] = p; at += 1
            if head['stop'] and not all(p.values()): over, mark = f'a gate failed in {x}', x
        elif 'failed' in d:
            if set(d) != {'failed', 'code'} or d['failed'] != x or type(d['code']) is not int or not d['code']: no(i, f'{x["name"]} {x["what"]} is due')
            misses += 1
            if misses == 2: over, mark = f'{x["name"]} {x["what"]} failed twice', f'{x["name"]} {x["what"]}'
        else:
            if set(d) != {'run', 'seconds', 'files'} or d['run'] != x: no(i, f'{x["name"]} {x["what"]} is due')
            if type(d['seconds']) not in (int, float) or not 0 <= d['seconds'] < float('inf'): no(i, 'seconds')
            if not isinstance(d['files'], dict) or sorted(d['files']) != sorted(wrote(x)) or not all(map(is_hash, d['files'].values())): no(i, f'{x["name"]} {x["what"]}: not all its files')
            done.append(d); at += 1; misses = 0
    return dict(done=done, want=want, passed=passed, over=over, misses=misses, whole=at == len(steps))


def history(work, m, rehearse):
    """The log, and every file it names as it was written. Beside them only the line that was cut off may have left files."""
    log = records(f'{work}/log.jsonl'); h = follow(log, m, rehearse)
    for d in h['done']:
        bad = [f for f, x in d['files'].items() if not os.path.exists(f'{work}/scored/{f}') or archive.sha(f'{work}/scored/{f}') != x]
        if bad: sys.exit(f'not as it was written: {bad}')
        r = d['run']; caps = [l.split()[2] for f in d['files'] if f.endswith('.bounds') for l in lines(f'{work}/scored/{f}') if l.startswith('cap')]
        if any(float(c) != r['count'] * r['batches'] for c in caps): sys.exit(f'{r["name"]} {r["what"]}: not the photons of the plan')
    known = {f for d in h['done'] for f in d['files']} | {f for r in h['want'][len(h['done']):][:1] for f in wrote(r)}
    more = sorted(set(os.listdir(f'{work}/scored')) - known) if os.path.isdir(f'{work}/scored') else []
    if more: sys.exit(f'files that no record of the log names: {more[:5]}')
    ahead = sorted(d for d in (os.path.basename(p) for p in glob.glob(f'{work}/stage-*')) if not any(re.fullmatch(f'stage-{k}(-[2-9]|-[1-9][0-9]+)?', d) for k in reached(h)))
    if ahead: sys.exit(f'gates read before their stage: {ahead}')
    return log, h


def reached(h):
    """The stages whose light is all there."""
    return ['inputs', *(k for k in STAGES if h['passed'].get('inputs') is not None and not any(stage(r) == k for r in h['want'][len(h['done']):]))]


def run(work, rehearse, stop=True):
    m = frozen(); here = machine(rehearse, stop); path = f'{work}/log.jsonl'
    if {k: here[k] for k in TOOLS} != m['toolchain']: sys.exit('not the frozen toolchain')
    def tell(**k):
        with open(path, 'a') as f: print(json.dumps(k), file=f, flush=True); os.fsync(f.fileno())
    if not os.path.exists(path):
        if glob.glob(f'{work}/scored/*') or glob.glob(f'{work}/stage-*'): sys.exit('there is light or a stage here, but no log')
        os.makedirs(f'{work}/scored', exist_ok=True)
        for p in ('forward', 'reverse'): subprocess.run([*CXX, f'{p}.cpp', '-o', f'{work}/{p}'], check=True)
        tell(**here, programs={p: archive.sha(f'{work}/{p}') for p in ('forward', 'reverse')})
    log, h = history(work, m, rehearse)
    if any(log[0][k] != v for k, v in here.items()) or any(archive.sha(f'{work}/{p}') != x for p, x in log[0]['programs'].items()): sys.exit('this folder belongs to another run')
    if h['over']: sys.exit('this run has ended: ' + h['over'])
    def gates(name):
        if name in h['passed']: return
        out = f'{work}/stage-{name}'; k = 1
        while os.path.exists(out): k += 1; out = f'{work}/stage-{name}-{k}' # cut off while reading
        os.makedirs(out); passed, _ = read(work, out, rehearse, name)
        if sorted(passed) != sorted(names(name)): sys.exit(f'{name}: not its gates')
        tell(stage=name, passed=passed)
        for g, ok in passed.items(): print('passed' if ok else 'FAILED', g, flush=True)
        if stop and not all(passed.values()): tell(stopped=name); sys.exit(f'stopped after {name}: a gate failed')
    gates('inputs'); n = len(h['done'])
    for k in STAGES:
        for i, r in enumerate(h['want']):
            if stage(r) != k or i < n: continue
            for again in range(h['misses'] if i == n else 0, 2): # the same line, seed and all: only for a crash of the machine, never for its numbers
                start = time.time(); code = subprocess.run(line(r, work, f'{work}/scored')).returncode
                if not code: break
                tell(failed=r, code=code)
            if code: tell(stopped=f'{r["name"]} {r["what"]}'); sys.exit('stopped: a line failed twice')
            tell(run=r, seconds=round(time.time() - start, 1), files={f: archive.sha(f'{work}/scored/{f}') for f in wrote(r)})
            print(f'{r["name"]} {r["what"]}: {time.time() - start:.0f} s', flush=True)
        gates(k)


def read(work, out, rehearse, only, programs=None):
    """The gates of one stage, as each reader judged them and never as they are read here: 0 is passed."""
    passed, verdicts = {}, {}
    def tell(name, *command):
        got = subprocess.run([sys.executable, *command], capture_output=True, text=True); text = got.stdout + ''.join(l + '\n' for l in got.stderr.splitlines()[-1:])
        with open(f'{out}/{name}.txt', 'a') as f: f.write(text + f'exit {got.returncode}\n\n')
        if got.returncode < 0: sys.exit(f'{command[0]} was killed: it judged nothing. Run the same command again') # no verdict, so no failed gate
        return got.returncode == 0, text
    if only == 'inputs':
        passed['materials'], _ = tell('inputs', 'materials.py')
        for room in ('gallery', 'hall'): passed[f'places {room}'], _ = tell('inputs', 'places.py', f'{programs or work}/forward', f'{programs or work}/reverse', room, f'sensors/{room}.txt', f'sensors/{room}-holdout-3.txt')
        return passed, verdicts
    room = only.split('-')[0]; holdout = 'holdout' in only; n = f'{work}/scored/{only}'
    q = f'sensors/{room}{("-holdout-2" if rehearse else "-holdout-3") if holdout else ""}.txt'
    passed[f'judge {only}'], text = tell(only, 'judge.py', room, q, n + '-F', n + '-R')
    verdicts[only] = next((l for l in text.splitlines() if l.startswith('{')), text.strip())
    ok, _ = tell(only, 'pool.py', room, q, n + '-F', n + '-R')
    if not tell(f'{only}-scope', 'scope.py', room, q, n + '-F', n + '-R', f'{out}/{only}-scope.json')[0] and passed[f'judge {only}']: sys.exit('scope.py broke off: what may be used is not written down') # no gate, so no verdict
    if holdout: passed[f'returned {only}'] = ok; passed[f'planted {only}'], _ = tell(only, 'planted.py', room, q, n + '-F', n + '-N')
    if only == 'gallery-frozen': passed['controls'], _ = tell('controls', 'controls.py', n)
    return passed, verdicts


def report(work, out, rehearse):
    m = frozen(); log, h = history(work, m, rehearse); os.makedirs(out); passed, verdicts = {}, {}
    with tempfile.TemporaryDirectory() as built: # the inputs are looked at again with programs built anew
        for p in ('forward', 'reverse'): subprocess.run([*CXX, f'{p}.cpp', '-o', f'{built}/{p}'], check=True)
        for k in ('inputs', *STAGES):
            if k not in reached(h): passed[f'{k}: not reached'] = False; continue
            a, b = read(work, out, rehearse, k, built); passed.update(a); verdicts.update(b)
            if k not in h['passed']: passed[f'{k}: not recorded'] = False
            elif h['passed'][k] != a: sys.exit(f'{k} reads otherwise than when it was run')
    if len(h['done']) == len(h['want']):
        with open(f'{out}/histories.txt', 'w') as f: subprocess.run([sys.executable, 'histories.py', f'{work}/scored', 'holdout-2' if rehearse else 'holdout-3'], stdout=f, stderr=f)
    if h['over']: passed[f'ended: {h["over"]}'] = False
    good = not rehearse and h['whole'] and all(passed.values()); shutil.copyfile(f'{work}/log.jsonl', f'{out}/log.jsonl')
    if good: # the one place that gives authority
        with open(f'{out}/qualified.json', 'x') as f:
            json.dump(dict(name=NAME, manifest=log[0]['manifest'], log=archive.sha(f'{out}/log.jsonl'), scopes={k: archive.sha(f'{out}/{k}-scope.json') for k in STAGES}), f, indent=1)
    with open(f'{out}/summary.txt', 'w') as f:
        print(m['name'], 'REHEARSAL' if rehearse else '', file=f); print('QUALIFIED: totals of agreeing pairs, by scope.total' if good else 'DIAGNOSIS ONLY: nothing here is qualified, agreeing pairs included', file=f)
        for k, v in passed.items(): print('passed' if v else 'FAILED', k, file=f)
        for k, v in verdicts.items(): print(k, v, file=f)
    print(*lines(f'{out}/summary.txt'), sep='', end=''); return 0 if all(passed.values()) else 1


def qualified(out):
    """The stages of a report with authority, or why it has none. It trusts that `report` wrote the folder, and checks all that it can see from there."""
    try: q = json.loads(''.join(lines(f'{out}/qualified.json')))
    except (OSError, ValueError): sys.exit('not qualified: no qualified.json, so this is diagnosis')
    here = os.getcwd(); os.chdir(HERE)
    try: h = follow(records(f'{out}/log.jsonl'), frozen(), False)
    finally: os.chdir(here)
    if not h['whole'] or h['over'] or not all(v for p in h['passed'].values() for v in p.values()): sys.exit('not qualified: the run did not pass every stage')
    want = dict(name=NAME, manifest=archive.sha(f'{HERE}/qualification.json'), log=archive.sha(f'{out}/log.jsonl'), scopes={k: archive.sha(f'{out}/{k}-scope.json') for k in STAGES})
    if q != want: sys.exit('not qualified: not the files that report wrote')
    return {k: json.loads(''.join(lines(f'{out}/{k}-scope.json'))) for k in STAGES}


def pack(work, folder):
    os.makedirs(folder); names = sorted(['log.jsonl', *(os.path.relpath(p, work) for d in ('scored', 'stage-*') for p in glob.glob(f'{work}/{d}/*'))])
    archive.tar(f'{folder}/batches.tar.xz', [(n, f'{work}/{n}') for n in names], 9)
    with open(f'{folder}/manifest.txt', 'w') as f:
        print(archive.sha(f'{folder}/batches.tar.xz'), 'batches.tar.xz', file=f)
        for n in names: print(archive.sha(f'{work}/{n}'), n, file=f)


def check(folder, work):
    os.makedirs(work); (whole, _), *rows = [l.split() for l in open(f'{folder}/manifest.txt')]
    if archive.sha(f'{folder}/batches.tar.xz') != whole: sys.exit('another archive')
    with tarfile.open(f'{folder}/batches.tar.xz') as t: t.extractall(work, filter='data')
    got = {os.path.relpath(os.path.join(b, n), work) for b, _, ns in os.walk(work) for n in ns}
    bad = [n for h, n in rows if n not in got or archive.sha(f'{work}/{n}') != h] + sorted(got - {n for _, n in rows})
    print(f'{len(rows) - len(bad)} of {len(rows)} files as recorded'); return int(bool(bad))


if __name__ == '__main__':
    os.chdir(HERE); what, *rest = sys.argv[1:]; rehearse = '--rehearse' in rest; stop = not rehearse or '--stop' in rest; rest = [os.path.abspath(a) for a in rest if a[:2] != '--']
    sys.exit({'freeze': freeze, 'run': lambda *a: run(*a, rehearse, stop), 'report': lambda *a: report(*a, rehearse), 'pack': pack, 'check': check}[what](*rest))
