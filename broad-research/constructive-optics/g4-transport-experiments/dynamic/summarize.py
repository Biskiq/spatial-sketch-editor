"""Compact mounted observations. All measurements are diagnostic and instrumented."""

import json
import sys
from collections import Counter
from pathlib import Path
import numpy as np
from PIL import Image

base = Path(sys.argv[1])


def read(path):
    return json.loads(path.read_text())


def reference(folder, t):
    pic = next(
        a for a in reversed(t["pictures"]) if a["step"] == "cold" and a["spp"] == 64
    )
    return np.array(Image.open(folder / pic["file"]), dtype=float)[:, :, :3]


ref = reference(base / "full", read(base / "full/timeline.json"))
print(
    "arm step | publication traced lit cold64 (s) | capturedCompute gather residentTrace aimLists addSample (ms through lit) | cells roots peakMiss votedFluxMiss otherFluxMiss unsupported | cold64 RGB rms vs full (/255) | status"
)
for arm in [
    "current",
    "full",
    "full2",
    "identity",
    "prefix",
    "cheap",
    "both2",
    "sun2",
    "sky2",
    "dynamic",
]:
    folder = base / arm
    if not (folder / "timeline.json").exists():
        continue
    t = read(folder / "timeline.json")
    if t["log"]:
        print("timeline log", str(t["log"])[:300])
    stamps = read(folder / "stamps.json")
    for s in t["steps"]:
        start = s["from"]
        end = start + s["lit"]
        counter = Counter()
        for ts, passes in stamps:
            if start <= ts <= end:
                for k, v in passes:
                    counter[k] += v
        a = s["accuracy"]
        g = {row["group"]: row["missed"] for row in a["groups"]}
        peak = g.pop("peak:voted-interior")
        flux = g.pop("flux:voted-interior")
        rms = "-"
        if s["name"] == "cold":
            rms = round(float(np.sqrt(np.mean((reference(folder, t) - ref) ** 2))), 4)
        status = next(
            e["reason"] for e in reversed(t["events"]) if start <= e["at"] <= end + 0.06
        )
        print(
            arm,
            s["name"],
            "|",
            s["first"],
            s["traced"],
            s["lit"],
            s.get("settled", "-") if s["name"] == "cold" else "-",
            "|",
            round(sum(counter.values())),
            *(
                round(counter[k])
                for k in (
                    "gatherDirectReduced",
                    "tracePhotonsResident",
                    "aimLists",
                    "addSample",
                )
            ),
            "|",
            a["cells"]["count"],
            sum(x["actualRootsPerReplicate"] for x in a["sources"]) * 8
            if "sources" in a
            else "-",
            peak,
            flux,
            sum(g.values()),
            sum(o["unsupported"] for o in a["groups"]),
            "|",
            rms,
            "|",
            status,
        )
    if arm in ("full", "identity", "cheap", "prefix", "dynamic"):
        log = read(folder / "log.json")
        for _, item in log:
            if arm == "full" and "cases" in item:
                print(
                    "noise factors forward,gather,planar[,sun gather] -> above positive target peak, voted flux, other flux",
                    list(zip(item["cases"], item["failed"])),
                )
        print(
            "continuation phases ms",
            [
                (k["name"], round(k["ms"]))
                for ts, k in log
                if k.get("kind") == "continuation"
            ],
        )
