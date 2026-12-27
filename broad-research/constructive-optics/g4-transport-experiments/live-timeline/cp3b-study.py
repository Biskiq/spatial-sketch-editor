"""The arms of CP3B, run in alternating order, and what their pairs say.

    python3 -I cp3b-study.py run  <study> <OUT> <first round> <last round> [checkout of CP3A]
    python3 -I cp3b-study.py read <OUT> <file for the raw results>
    python3 -I cp3b-study.py pictures <OUT>

Studies, every run in a browser and a server of its own:
  arms    one round of integrated, points, incumbent and cp3a over STEPS, in turned order every other round. A round
          has one salt, so the arms of a round share their random streams and rounds are independent of one another.
  ref     integrated light replaced by points alone at four times the roots, with salts that no arm has.
  flux    more rounds of points alone, cold: is a source off by chance or not?
  repair  a move and its undo, each stage left to itself (REUSE=off), beside a move whose roots are all traced again.
  fresh   a cold start whose kernels the driver has never seen, for this build and for CP3A.

`read` writes one line for each run and step to the file and prints the paired differences. An interval is Student's, 95 %.
"""
import glob
import json
import os
import statistics as st
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OURS = os.path.normpath(f"{HERE}/../../../../apps/editor")
T975 = {2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 11: 2.201, 15: 2.131}
ARMS = {"integrated": {}, "points": {"MODE": "resident-stochastic"}, "incumbent": {"MODE": "incumbent"}, "cp3a": {}}
STEPS = "cold,move,undo,preview,stage"
ROOTS = ("repairHits", "undoHits", "repairRootsReused", "repairRootsRetraced", "undecidedRoots")
# Copies that belong to the light of the view itself, and those that prepare the exchange of the whole World.
OUTSIDE = ("record-runner:trace gpu-patch-rays:records",)
# Every way back to the whole of the light, or to a part of it, for something that runs on the CPU.
FALLBACK = ("resident-light:fetch", "device-leave:taken", "batches:Object.sweep")
FOUR_TIMES = json.dumps({"rootsPerReplicate": 131072})


def rounds(study, n):
    """The runs of a round: tag, arm and settings."""
    if study == "arms":
        order = list(ARMS) if n % 2 else list(ARMS)[::-1]
        return [(f"arms-{arm}-{n}", arm, {"SALT": f"cp3b-{n}", "STEPS": STEPS, "FRAMES": "1", **ARMS[arm]}) for arm in order]
    if study == "ref":
        return [(f"ref-{n}", "integrated", {"MODE": "resident-stochastic", "SALT": f"cp3b-ref-{n}", "BUDGET": FOUR_TIMES, "STEPS": "cold"})]
    if study == "flux":
        return [(f"flux-points-{n}", "integrated", {"MODE": "resident-stochastic", "SALT": f"cp3b-flux-{n}", "STEPS": "cold", "SETTLE": "0"})]
    if study == "repair":
        own = {"REUSE": "off", "SALT": f"cp3b-{n}", "SETTLE": "0"}
        runs = [("kept", {"STEPS": "cold,move,undo,moveglass"}), ("traced", {"STEPS": "cold,move", "REPAIR": "off"})]
        return [(f"repair-{name}-{n}", "integrated", {**own, **more}) for name, more in (runs if n % 2 else runs[::-1])]
    if study == "fresh":
        order = ["integrated", "cp3a"] if n % 2 else ["cp3a", "integrated"]
        return [(f"fresh-{arm}-{n}", arm, {"FRESH": str(1000 * os.getpid() % 100000000 + n), "STEPS": "cold", "SETTLE": "0"}) for arm in order]
    raise SystemExit(f"No study is called {study}.")


def run(study, out, first, last, cp3a=None):
    for n in range(int(first), int(last) + 1):
        for tag, arm, own in rounds(study, n):
            if os.path.exists(f"{out}/{tag}/arm.json"):
                continue
            ed = f"{cp3a}/apps/editor" if arm == "cp3a" else OURS
            env = {**os.environ, "ED": ed, "OUT": out, "DRAWS": "1", "LIMIT": "120", **own}
            with open(f"{out}/{tag}.log", "w") as log:
                code = subprocess.run(["node", f"{HERE}/live-timeline.mjs", tag], env=env, stdout=log, stderr=log).returncode
            print(tag, "exit", code, flush=True)


def rows(out):
    """What was measured of every step."""
    for path in sorted(glob.glob(f"{out}/*/arm.json")):
        tag = path.split("/")[-2]
        study, *name, n = tag.split("-")
        if study not in ("arms", "ref", "flux", "repair", "fresh"):
            continue
        arm = json.load(open(path))
        times = {s["name"]: s for s in json.load(open(path.replace("arm.json", "timeline.json")))["steps"]}
        mapped = {}
        counted = {}
        done = {}
        for step in arm["raw"]:
            maps = {k: v["bytes"] for k, v in (step.get("maps") or {}).items()}
            copied = {k: b - mapped.get(k, 0) for k, b in maps.items() if b > mapped.get(k, 0)}
            calls = {k: v["count"] for k, v in (step.get("maps") or {}).items()}
            waits = sum(n - counted.get(k, 0) for k, n in calls.items() if n > counted.get(k, 0))
            mapped, counted = maps, calls
            timed = times.get(step["step"], {})
            frames = timed.get("frames") or {}
            capacity = step.get("capacity") or {}
            stages = step.get("stages") or {}
            # What the worker counts, it counts from its beginning.
            now = {k: stages.get(k) or 0 for k in ROOTS}
            own = {k: v - done.get(k, 0) for k, v in now.items()}
            done = now
            yield {
                "study": study, "arm": "-".join(name) or "ref", "round": int(n), "step": step["step"],
                "sources": arm["sources"][:12], "changed": arm["changed"], "salt": arm["salt"], "mode": arm["mode"], "budget": arm["budget"], "reuse": arm["reuse"],
                "freshened": step.get("freshened"),
                "clocks": {k: timed.get(k) for k in ("first", "traced", "lit", "settled")},
                "frames": {k: frames.get(k) for k in ("p95", "p99", "most")},
                "solveMs": {k: round(v) for k, v in (step.get("timingsMs") or {}).items()},
                "copiedBytes": copied, "copies": waits,
                "capacity": {k: capacity.get(k) for k in ("peak", "refusals", "overruns")},
                "flux": step.get("flux"), "fieldNoise": step.get("fieldNoise"), "cells": (step.get("cells") or {}).get("count"),
                "terminal": step.get("terminal"),
                "roots": own,
                "labels": [w for w in step.get("labels") or [] if any(k in w for k in ("resident", "brought", "returned", "refused", "lost", "limited"))],
            }


def interval(more):
    mean = st.mean(more)
    return mean, T975[len(more) - 1] * st.stdev(more) / len(more) ** 0.5 if len(more) > 2 else float("nan")


def pairs(found, a, b, step, value):
    """`value` of `b` less that of `a`, by round."""
    of = {(r["arm"], r["round"]): value(r) for r in found if r["step"] == step}
    both = [(of[a, n], of[b, n]) for _, n in sorted(k for k in of if k[0] == a) if of.get((b, n)) is not None and of[a, n] is not None]
    if len(both) < 2:
        return
    mean, half = interval([y - x for x, y in both])
    return st.mean(x for x, _ in both), st.mean(y for _, y in both), mean, half, max(y - x for x, y in both), len(both)


def read(out, file):
    found = list(rows(out))
    with open(file, "w") as to:
        to.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in found) + "\n]\n")
    arms = [r for r in found if r["study"] == "arms"]
    for other in ("cp3a", "incumbent", "points"):
        print(f"\nintegrated less {other}")
        for step in STEPS.split(","):
            values = {f"{c} s": (lambda r, c=c: r["clocks"][c]) for c in ("first", "traced", "lit", "settled")}
            values |= {"frame p95 ms": lambda r: r["frames"]["p95"], "frame most ms": lambda r: r["frames"]["most"]}
            values |= {"copied MB": lambda r: sum(r["copiedBytes"].values()) / 1e6, "peak GPU MB": lambda r: ((r["capacity"].get("peak") or {}).get("gpu") or 0) / 1e6}
            for name, value in values.items():
                own = pairs(arms, other, "integrated", step, value)
                if own:
                    print(f"  {step:8}{name:14} {own[0]:9.2f} {own[1]:9.2f}  {own[2]:+9.2f} ({own[2] - own[3]:+.2f} to {own[2] + own[3]:+.2f}) worst {own[4]:+.2f}, {own[5]} pairs")
    print("\nwhat a step was spared, means over the rounds: roots kept / traced again, sources kept whole; copies and MB for this light, for the exchange, for a reader on the CPU (runs that had one)")
    for arm in ARMS:
        for step in STEPS.split(","):
            own = [r for r in arms if r["arm"] == arm and r["step"] == step]
            if not own:
                continue
            mean = lambda value: st.mean(value(r) for r in own)
            part = lambda r, keys, yes=True: sum(b for k, b in r["copiedBytes"].items() if k.startswith(keys) == yes and not (keys == FALLBACK and "residentRhs" in k)) / 1e6
            print(
                f"  {arm:11}{step:8} {mean(lambda r: r['roots']['repairRootsReused']):11,.0f} /{mean(lambda r: r['roots']['repairRootsRetraced']):8,.0f} {mean(lambda r: r['roots']['undoHits']):4.0f}"
                f"  {mean(lambda r: r['copies']):6.0f} {mean(lambda r: part(r, OUTSIDE, False)):8.2f} {mean(lambda r: part(r, OUTSIDE)):8.2f} {mean(lambda r: part(r, FALLBACK)):8.2f} ({sum(part(r, FALLBACK) > 0 for r in own)}/{len(own)})"
            )
        cold = [r["solveMs"] for r in arms if r["arm"] == arm and r["step"] == "cold"]
        move = [r["solveMs"] for r in arms if r["arm"] == arm and r["step"] == "move"]
        for name, timed in (("cold", cold), ("move", move)):
            if timed:
                keys = ("total", "resident-trace", "forward", "planar-cohort", "gather-direct-sum", "gather-reflected-sum", "reconstruction", "rhs")
                print(f"    {name} ms:", ", ".join(f"{k} {st.mean(t.get(k, 0) for t in timed):.0f}" for k in keys))
    refs = [r for r in found if r["study"] == "ref"]
    if len(refs) > 1:
        print("\nerror against the reference, cold: mean of the arm less that of the reference, and its own s.e.; RMS error of one run, and the s.e. it claims")
        for source in refs[0]["flux"]:
            ref = [r["flux"][source]["flux"] for r in refs]
            # Each run says how sure it is; runs are independent.
            sure = sum(r["flux"][source]["standardError"] ** 2 for r in refs) ** 0.5 / len(refs)
            print(f"  {source}: reference {st.mean(ref):.4f} ± {sure:.4f}, {len(ref)} runs")
            more = [{**r, "arm": "points, more"} for r in found if r["study"] == "flux"]
            for arm in [*ARMS, "points, more"]:
                own = [r["flux"][source] for r in arms + more if r["arm"] == arm and r["step"] == "cold" and r["flux"]]
                if len(own) < 2:
                    continue
                off = st.mean(o["flux"] for o in own) - st.mean(ref)
                se = (st.variance(o["flux"] for o in own) / len(own) + sure**2) ** 0.5
                rms = max(0, st.mean((o["flux"] - st.mean(ref)) ** 2 for o in own) - sure**2) ** 0.5
                claimed = st.mean(o["standardError"] ** 2 for o in own) ** 0.5
                print(f"    {arm:12} {off:+10.4f} ± {se:.4f} (z {off / se:+.1f})  one run {rms:.4f}, claims {claimed:.4f}, {len(own)} runs")
    repair = [r for r in found if r["study"] == "repair"]
    if repair:
        print("\nrepair")
        worst = 0
        for n in {r["round"] for r in repair}:
            of = {(r["arm"], r["step"]): r for r in repair if r["round"] == n}
            for a, b in ((("kept", "move"), ("traced", "move")), (("kept", "undo"), ("kept", "cold"))):
                if a not in of or b not in of:
                    continue
                for source, own in of[a]["flux"].items():
                    for k in ("flux", "standardError"):
                        worst = max(worst, abs(own[k] / of[b]["flux"][source][k] - 1))
        print(f"  worst relative difference of a flux or s.e. from the fresh solve: {worst:.2e}")
        for step in ("move", "undo", "moveglass"):
            print(f"  {step}:", [r["roots"] for r in repair if r["arm"] == "kept" and r["step"] == step][:1])
        own = pairs([{**r} for r in repair], "traced", "kept", "move", lambda r: r["clocks"]["lit"])
        if own:
            print(f"  move lit s: traced {own[0]:.2f}, kept {own[1]:.2f}, {own[2]:+.2f} ± {own[3]:.2f}, worst {own[4]:+.2f}")
    fresh = [r for r in found if r["study"] == "fresh"]
    for clock in ("first", "lit"):
        own = pairs(fresh, "cp3a", "integrated", "cold", lambda r: r["clocks"][clock])
        if own:
            print(f"\nkernels never seen before, cold {clock}: cp3a {own[0]:.2f}, integrated {own[1]:.2f}, {own[2]:+.2f} ± {own[3]:.2f}, worst {own[4]:+.2f}, {own[5]} pairs")


def pictures(out):
    """The last picture of the cold start of every arm against the mean of those of the reference."""
    import numpy as np
    from PIL import Image

    def of(tag):
        path = sorted(glob.glob(f"{out}/{tag}/*-cold.png"))[-1]
        graded = np.asarray(Image.open(path).convert("RGB"), dtype=float) @ (0.2126, 0.7152, 0.0722)
        h, w = (n // 4 * 4 for n in graded.shape)
        # Means of 4 x 4 pixels, which leave less of the grain.
        return graded[:h, :w].reshape(h // 4, 4, w // 4, 4).mean((1, 3))

    refs = [of(os.path.basename(p)) for p in sorted(glob.glob(f"{out}/ref-*")) if os.path.isdir(p)]
    ref = np.mean(refs, 0)

    def errors(picture, against):
        off = picture - against
        steps = np.concatenate([np.abs(np.diff(off, axis=k)).ravel() for k in (0, 1)])
        bright = against >= np.quantile(against, 0.999)
        return (off.mean(), (off**2).mean() ** 0.5, np.quantile(off, 0.001), off.min(), np.quantile(steps, 0.999), steps.max(), off[bright].mean())

    print("graded levels of 255: mean, RMS, darkest 0.1 %, darkest, step between neighbours 99.9 %, largest step, mean of the brightest 0.1 %; mean of the runs, then the worst of them")
    found = {arm: [errors(of(os.path.basename(p)), ref) for p in sorted(glob.glob(f"{out}/arms-{arm}-*")) if os.path.isdir(p)] for arm in ARMS}
    # A run of the reference against the others shows how far apart equal light lies.
    found["reference"] = [errors(own, np.mean(refs[:i] + refs[i + 1 :], 0)) for i, own in enumerate(refs)]
    for arm, all_ in found.items():
        worst = [max(column, key=abs) for column in zip(*all_)]
        print(f"  {arm:11}", " ".join(f"{v:+7.2f}" for v in np.mean(all_, 0)), " worst", " ".join(f"{v:+7.2f}" for v in worst))


if __name__ == "__main__":
    {"run": run, "read": read, "pictures": pictures}[sys.argv[1]](*sys.argv[2:])
