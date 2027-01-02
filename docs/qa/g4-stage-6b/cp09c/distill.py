"""The records of the CP09C runs, cut down to what the README says of them.

Each entry names its raw file and that file's SHA-256, and what ran it: source revision, whether the
tree was clean, harness, host and load. A value that a run did not give is written as such, never left
out. Run from the folder that holds the raw records: python3 distill.py <out>. It prints the checks
that the README's tables rest on."""

import collections
import glob
import hashlib
import json
import sys

out = {}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:16]


def load(path):
    raw = open(path, 'rb').read()
    return json.loads(raw), {'file': path, 'sha256': hashlib.sha256(raw).hexdigest()}


def readings(probe):
    """A reading, or why there is none: a probe off the traced picture reads nothing."""
    got = {}
    for own in probe['probes']:
        sample = own['sample']
        got[own['id']] = (
            'missing: no sample returned' if not sample
            else 'missing: outside the traced picture' if sample.get('inside') is False
            else sample.get('radiance')
        )
    return {'generation': probe.get('generation'), 'spp': probe.get('spp'), 'samples': got}


def mark(own):
    """A mechanism marker: its name and time, and its detail as a digest where it is large."""
    kept = {'name': own['name'], 'at': own['at']}
    meta = own.get('meta')
    if own['name'] == 'design' and meta:
        kept['design'] = {k: digest(v) for k, v in meta.items() if k != 'contexts'}
        for field in ('sourceId', 'sampling', 'planKey', 'paths', 'guide'):
            kept['design'][f'contexts.{field}'] = digest([c[field] for c in meta['contexts']])
    elif meta is not None:
        kept['meta'] = meta if len(json.dumps(meta)) < 200 else digest(meta)
    return kept


def marks(step):
    """Repeated marks (one a redrawn seed) are counted, not listed."""
    count = collections.Counter(m['name'] for m in step['marks'])
    return {
        'seen': [mark(m) for m in step['marks'] if count[m['name']] <= 8],
        'counted': {name: n for name, n in count.items() if n > 8},
        'missing': step.get('missing', []),
    }


def capacity(step):
    report = step.get('report') or {}
    worker = step.get('worker') or {}
    memory = report.get('memory') or {}
    return {
        'memory': {k: memory.get(k, 'not reported') for k in (
            'ledgerPeakLiveCpuBytes', 'ledgerCeilingCpuBytes', 'receiverAccountedBytes', 'd1PeakBytes')},
        'scratchAtEnd': worker.get('jobScratch', 'not reported'),
        'pendingRetirementAtEnd': worker.get('pendingRetirement', 'not reported'),
        'exits': [
            [e['tokenId'], e['kind'], e['aborted'], e['tokenScratchAtExit']['gpu'], e['tokenScratchAtExit']['cpu']]
            for e in worker.get('recentExits') or []
        ],
    }


def measured(group, pattern):
    for path in sorted(glob.glob(pattern)):
        record, entry = load(path)
        identity = record['identity']
        steps = []
        for step in record['steps']:
            report = step.get('report') or {}
            stats = step.get('stats') or {}
            labels = lambda all: [l for l in sorted(all or []) if l.startswith('ws6-')]
            steps.append({
                'step': step['step'],
                'clocks': step['clocks'],
                'status': stats.get('lastStatus'),
                'reason': stats.get('lastReason'),
                'terminalSha256': digest(report.get('terminal')),
                'designSha256': {k: digest(report.get(k)) for k in ('allocation', 'rootRanges', 'roots', 'sources', 'guideKey')},
                'labels': labels(report.get('labels')),
                'installs': [{**i, 'labels': labels(i.get('labels'))} for i in step['installs']],
                'marks': marks(step),
                'capacity': capacity(step),
                'probes': {name: readings(p) for name, p in step['probes'].items()},
                'probesNotTaken': [name for name in ('base', 'final') if name not in step['probes']],
                'longestGapMs': {
                    k: 'not watched' if v is None else max((g['ms'] for g in v), default=0)
                    for k, v in step['gaps'].items()
                },
            })
        name = f'{group}/{path.split("/")[-1][:-5]}'
        out[name] = {**entry, 'identity': identity, 'placed': record.get('placed'), 'errors': record['errors'], 'steps': steps}


measured('comparison', 'cmp/light/*.json')
measured('fault', 'faults/*.json')
measured('independence', 'closure/pin4/*.json')


def pageside(path, record, entry):
    return {
        **entry,
        'identity': {k: record.get(k) for k in ('sha', 'dirty', 'tag', 'WORLD', 'browser', 'load')},
        'errors': record.get('errors'),
    }


TRIAL = (
    'state', 'kind', 'confirmed', 'reason', 'asked', 'during', 'latencyMs', 'workerReportedMs', 'stopObservedMs',
    'sinceStop', 'fromRequest', 'stages', 'late', 'leftBefore', 'leftEver', 'atCut', 'held', 'boundary',
    'requestEpochMs', 'tokenId',
)
for group, pattern in (
    ('cancel-state', 'states/*.json'),
    ('cancel-state-control', 'states-ctl/*.json'),
    ('cancel-state-closure', 'closure/states-w/*.json'),
    ('cancel40', 'cancel40/*.json'),
    ('cancel40', 'cancel/cancel*.json'),
    ('publication', 'publish/*.json'),
):
    for path in sorted(glob.glob(pattern)):
        record, entry = load(path)
        own = pageside(path, record, entry)
        own['steps'] = [{k: s.get(k) for k in ('name', 'lit', 'settled', 'reason', 'seconds', 'moved')} for s in record['steps']]
        cancel = next((s for s in record['steps'] if s['name'] == 'cancel'), None)
        if cancel:
            own['trials'] = [
                {
                    **{k: t.get(k, 'not recorded') for k in TRIAL},
                    'armedScratchOwners': t.get('armedScratchOwners'),
                    'exitScratchOwners': t.get('exitScratchOwners'),
                }
                for t in cancel['cancelled']['trials']
            ]
        out[f'{group}/{path.split("/")[-1][:-5]}'] = own

# The mounted timelines: capacity at its peak, and each run that loses the device.
for path in sorted(glob.glob('*/dbg/timeline.json')):
    folder = path.split('/')[0]
    record, entry = load(path)
    arm, _ = load(f'{folder}/dbg/arm.json')
    steps = [{k: s.get(k) for k in ('name', 'first', 'lit', 'settled', 'limit')} for s in record['steps']]
    identity = {k: arm.get(k) for k in ('head', 'sources', 'changed', 'harness', 'fixture')}
    if any(s['name'].startswith('lose') for s in record['steps']):
        out[f'device-loss/{folder}'] = {**entry, 'identity': identity, 'steps': steps}
    elif folder.startswith('pv'):
        out[f'preview/{folder}'] = {**entry, 'identity': identity, 'steps': steps}
    elif folder.startswith('peaks'):
        raw = arm['raw'][0]
        out[f'capacity/{folder}'] = {
            **entry,
            'identity': identity,
            'peakAt': raw['peak'],
            'capacity': {k: raw['capacity'][k] for k in ('limits', 'used', 'peak', 'unified', 'byClass', 'refusals', 'overruns', 'evictions')},
        }

json.dump(out, open(sys.argv[1], 'w'), separators=(',', ':'))

# What the README's tables rest on.
by = collections.defaultdict(lambda: collections.defaultdict(set))
for name, record in out.items():
    if not name.startswith('comparison/'):
        continue
    world, arm, _ = name.split('/')[1].split('-')
    for step in record['steps']:
        final = step['probes'].get('final', {}).get('samples', {})
        by[(world, step['step'])][arm].add(json.dumps([step['status'], step['reason'], step['terminalSha256'], final], sort_keys=True))
for key, arms in sorted(by.items()):
    every = set().union(*arms.values())
    *_, final = json.loads(next(iter(every)))
    read = sum(not isinstance(v, str) for v in final.values())
    print(key, 'distinct finals', len(every), '| probes read', read, 'of', len(final),
          '| missing', [k for k, v in final.items() if isinstance(v, str)])
stopped = [
    (name, step['step']) for name, record in out.items()
    if name.startswith('comparison/') and '-candidate-' in name
    for step in record['steps'] for e in step['capacity']['exits'] if e[1] == 'allocate' and e[2]
]
print('stopped allocation jobs in the candidate comparison:', stopped or 'none')
loss = collections.defaultdict(lambda: [0, 0])
for name, record in out.items():
    if name.startswith('device-loss/'):
        i = record['identity']
        own = loss[(i['head'][:9], 'clean' if not i['changed'] else 'uncommitted changes')]
        own[0] += 1
        own[1] += any(s['limit'] for s in record['steps'])
for key, (runs, hung) in sorted(loss.items()):
    print('device loss', key, 'runs', runs, 'stalled', hung)
