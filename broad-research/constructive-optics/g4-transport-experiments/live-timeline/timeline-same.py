"""Whether runs planned and measured the same light: `python3 -I timeline-same.py <OUT> <tag> <tag> ...`.

Compares, bit for bit, the allocation of every source, the casters, the groups and the accuracy of each step with
those of the first tag. Pictures and times are not compared.
"""
import json
import sys

out, *tags = sys.argv[1:]


def flat(value, path=""):
    if isinstance(value, dict):
        for key, part in value.items():
            yield from flat(part, f"{path}/{key}")
    elif isinstance(value, list):
        for i, part in enumerate(value):
            yield from flat(part, f"{path}/{i}")
    else:
        yield path, value


found = {}
for tag in tags:
    for step in json.load(open(f"{out}/{tag}/timeline.json"))["steps"]:
        kept = {k: (step.get("accuracy") or {}).get(k) for k in ("sources", "casters", "groups", "flux")}
        found.setdefault(step["name"], {})[tag] = dict(flat(kept))
for step, of in found.items():
    first, *others = of
    for tag in others:
        a, b = of[first], of[tag]
        differ = sorted(k for k in a.keys() | b.keys() if a.get(k) != b.get(k))
        print(f"{step}: {tag} against {first}, {len(differ)} of {len(a.keys() | b.keys())} values differ", differ[:5])
