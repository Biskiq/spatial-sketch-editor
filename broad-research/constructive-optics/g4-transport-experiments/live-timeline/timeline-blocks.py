"""What each stretch of a live timeline was spent on: `python3 -I timeline-blocks.py <folder>`.

Splits every sampled worker at the recorded events and adds up time by the first known module on the
stack, seen from the outermost call inwards.
"""
import collections
import glob
import json
import sys

folder = sys.argv[1]
record = json.load(open(f"{folder}/timeline.json"))
# Order matters: the first name found on a stack, from its outermost call inwards, names the work.
KINDS = [
    ("denoise/filter", ("bounce-filter.ts", "uneven-pixels.ts")),
    ("caustic solve for viewing", ("caustic-closure.ts",)),
    ("guide places", ("createBroadGuide",)),
    ("gathered light", ("gathered-light.ts", "gather-block.ts", "received-daylight.ts", "reflected-gather.ts")),
    ("photon tracing", ("forward-blocks.ts", "forward-executor.ts", "forward-transport.ts", "forward-walk-handlers.ts")),
    ("smoothing u", ("u-field-smoother.ts", "production-u-store.ts")),
    ("reconstruction", ("ws6-reconstruction.ts", "receiver-reconstruction.ts", "receiver-bandwidth.ts")),
    ("coverage", ("receiver-coverage.ts", "receiver-support-forest.ts", "receiver-geometry-cache.ts")),
    ("allocation/terminal", ("ws6-allocation.ts", "ws6-terminal-checks.ts", "ws6-pilots.ts", "ws6-validation-allocation.ts")),
    ("coupled rhs", ("caustic-rhs.ts", "caustic-resident.ts")),
    ("measure store", ("measure-store.ts", "measure-stage.ts", "packed-field.ts")),
    ("publication", ("publication.ts", "caustic-readback.ts", "studio-readback.ts", "relightable-store.ts")),
    ("view tile", ("tile-block.ts", "tile-worker.ts", "host.ts@transport")),
    ("ordinary diffuse", ("engine.ts", "solve.ts", "patches.ts", "contact.ts", "links.ts", "host.ts@diffuse")),
    ("scene install", ("scene-host.ts", "scene.ts", "tlas.ts", "bvh-adapter.ts")),
    ("other caustic", ("ws6-caustic-continuation.ts", "caustic-producer.ts")),
]


def name(frame):
    parts = frame["url"].split("?")[0].split("/")
    base = parts[-1]
    return f"{base}@{parts[-2]}" if base == "host.ts" else base


events = [(0.0, "start")]
last = None
for e in record["events"]:
    label = f"{e['step']} d1={e['d1']} gen={e['gen']} spp={e['spp'] if e['shown'] else 0}{' running' if e['running'] else ''}"
    if label != last:
        events.append((e["at"], label))
        last = label
for path in sorted(glob.glob(f"{folder}/*.cpuprofile")):
    p = json.load(open(path))
    nodes = {n["id"]: n for n in p["nodes"]}
    parent = {c: n["id"] for n in p["nodes"] for c in n.get("children", [])}
    kind = {}
    for i in nodes:
        stack, k = [], i
        while k in nodes:
            f = nodes[k]["callFrame"]
            stack.append((name(f), f["functionName"]))
            k = parent.get(k)
        leaf = nodes[i]["callFrame"]["functionName"]
        if leaf in ("(idle)", "(program)", "(garbage collector)"):
            kind[i] = leaf
            continue
        found = "other"
        names = {s[0] for s in stack} | {s[1] for s in stack}
        for label, files in KINDS:
            if any(f in names for f in files):
                found = label
                break
        kind[i] = found
    t = p["attached"]
    blocks = [collections.Counter() for _ in events]
    for sample, delta in zip(p["samples"], p["timeDeltas"]):
        t += delta / 1e6
        j = max((n for n, (a, _) in enumerate(events) if a <= t), default=0)
        blocks[j][kind[sample]] += delta / 1e6
    print(f"\n{path.split('/')[-1]} from {p['attached']} s")
    for (a, label), block, nxt in zip(events, blocks, [e[0] for e in events[1:]] + [t]):
        if nxt - a < 0.8 or sum(block.values()) < 0.3:
            continue
        shares = ", ".join(f"{k} {v:.1f}" for k, v in block.most_common(9) if v >= 0.15)
        print(f"  {a:7.1f} +{nxt - a:6.1f}  [{label}]  {shares}")
