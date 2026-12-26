"""Distance of every saved picture to the last one of its step: `python3 -I timeline-pictures.py <folder>`.

Root mean square difference of the graded 8-bit picture, all pixels and the worst 1 %, on 4 x 4 block means
(what the eye takes in at arm's length) and on single pixels.

coherent    from here on every picture is within 4 of the last one: the same light, still grainy
convincing  from here on within 1.5, and its worst 1 % of blocks within 6
"""
import json
import sys

from PIL import Image, ImageChops

folder = sys.argv[1]
record = json.load(open(f"{folder}/timeline.json"))


def score(a, b):
    bins = [0] * 256
    for band in ImageChops.difference(a, b).split():
        for v, n in enumerate(band.histogram()):
            bins[v] += n
    total = sum(bins)
    rms = (sum(v * v * n for v, n in enumerate(bins)) / total) ** 0.5
    seen = 0
    for v in range(255, -1, -1):
        seen += bins[v]
        if seen >= total * 0.01:
            return rms, v
    return rms, 0


for step in record["steps"]:
    rows = [p for p in record["pictures"] if p["step"] == step["name"] and p["at"] >= step["from"]]
    if not rows:
        continue
    full = [Image.open(f"{folder}/{p['file']}").convert("RGB") for p in rows]
    small = [i.reduce(4) for i in full]
    rows4 = [score(b, small[-1]) for b in small]
    clocks = {}
    for name, far, worst in (("coherent", 4, 255), ("convincing", 1.5, 6)):
        k = len(rows)
        while k and rows4[k - 1][0] <= far and rows4[k - 1][1] <= worst:
            k -= 1
        clocks[name] = round(rows[k]["at"] - step["from"], 2)
    print({**step, **clocks})
    for p, a, b in zip(rows, full, small):
        (r1, w1), (r4, w4) = score(a, full[-1]), score(b, small[-1])
        print(f"  +{p['at'] - step['from']:7.1f}  gen {p['gen']} spp {p['spp']:>3}  blocks rms {r4:5.2f} worst1% {w4:3d}  pixels rms {r1:5.2f} worst1% {w1:3d}  {p['file']}")
