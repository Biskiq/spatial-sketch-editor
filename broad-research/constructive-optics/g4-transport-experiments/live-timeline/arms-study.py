"""The arms of a milestone, run in alternating order, and what their pairs say.

    python3 -I arms-study.py run  <study> <OUT> <first round> <last round> [<arm>=<checkout> ...]
    python3 -I arms-study.py read <OUT> <file for the raw results>
    python3 -I arms-study.py pictures <OUT>

Studies, every run in a browser and a server of its own:
  arms    one round of integrated, incumbent, cp3b (212ff3440) and start (3ff1f64db) over STEPS, in turned order every other round. A round
          has one salt, so the arms of a round share their random streams and rounds are independent of one another.
  ref     an independent reference: points alone at four times the roots, with salts that no arm has. It has another estimator than the
          arms and other peaks to answer for, so it says how far off an arm is and not what more roots would do for it.
  roots   what more roots do and what the estimator does, each by itself: both estimators at one and at four times the roots, on the same
          salts. A group whose number of aims differs is marked, since its counts then say nothing.
  flux    more rounds of points alone, cold: is a source off by chance or not?
  repair  a move and its undo, each stage left to itself (REUSE=off), beside a move of which nothing is repaired: roots, pilots and gathered cells are all made again.
  hall    the Grand Hall instead of the gallery, for this build alone: the start refuses its light, and CP3B loses it when cold.
  fresh   a cold start whose kernels the driver has never seen, for this build and for CP3B.

`read` writes one line for each run and step to the file and prints the paired differences. An interval is a paired bootstrap of the mean, 95 %:
whole rounds are drawn again, so what the two arms of a round share stays shared.

`run` keeps a round only if every run in it is complete, was made from the sources, fixture, harness and settings that it would be
made from now, on the same browser, adapter and power, and all of them were taken together. Otherwise the whole round is moved to
<OUT>/stale and taken again in turn: a run is never paired with one of another hour. `read` checks the same of what it is given.
"""
import glob
import hashlib
import json
import os
import random
import statistics as st
import subprocess
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
OURS = os.path.normpath(f"{HERE}/../../../../apps/editor")
RESAMPLES = 20000
ARMS = {"integrated": {}, "incumbent": {"MODE": "incumbent"}, "cp3b": {}, "start": {}}
# Runs of a round follow one another within this time, a failed one and its repetition aside.
APART_S = 900
STEPS = "cold,move,undo,preview,stage"
ROOTS = ("repairHits", "undoHits", "repairRootsReused", "repairRootsRetraced", "undecidedRoots", "gatherCellsKept", "gatherCellsAgain")
# Copies that belong to the light of the view itself, and those that prepare the exchange of the whole World.
OUTSIDE = ("record-runner:trace gpu-patch-rays:records",)
# Every way back to the whole of the light, or to a part of it, for something that runs on the CPU.
FALLBACK = ("resident-light:fetch", "device-leave:taken", "batches:Object.sweep")
FIXTURE = [":(top,glob)apps/editor/tests/e2e/g4-stage-6b/*", ":(top)apps/editor/tests/e2e/i2-qualification", ":(top)apps/editor/static", ":(top)packages", ":(top)package-lock.json", ":(top,glob)apps/editor/tests/lib/render/g4/stage-6*"]
COMMON = {"DRAWS": "1", "LIMIT": "120", "SETTLE": "1", "QUICK": "0", "ALLOW_FALLBACK": "0"}
FOUR_TIMES = json.dumps({"rootsPerReplicate": 131072})


def rounds(study, n):
    """The runs of a round: tag, arm and settings."""
    if study == "arms":
        order = list(ARMS) if n % 2 else list(ARMS)[::-1]
        return [(f"arms-{arm}-{n}", arm, {"SALT": f"cp3c-{n}", "STEPS": STEPS, "FRAMES": "1", **ARMS[arm]}) for arm in order]
    if study == "ref":
        return [(f"ref-{n}", "integrated", {"MODE": "resident-stochastic", "SALT": f"cp3c-ref-{n}", "BUDGET": FOUR_TIMES, "STEPS": "cold"})]
    if study == "roots":
        runs = [(f"{name}x{times}", {"MODE": mode, **more}) for name, mode in (("integrated", "resident-integrated"), ("points", "resident-stochastic")) for times, more in ((1, {}), (4, {"BUDGET": FOUR_TIMES}))]
        return [(f"roots-{name}-{n}", "integrated", {"SALT": f"cp3c-{n}", "STEPS": "cold", "SETTLE": "0", **more}) for name, more in (runs if n % 2 else runs[::-1])]
    if study == "flux":
        return [(f"flux-points-{n}", "integrated", {"MODE": "resident-stochastic", "SALT": f"cp3c-flux-{n}", "STEPS": "cold", "SETTLE": "0"})]
    if study == "repair":
        own = {"REUSE": "off", "SALT": f"cp3c-{n}", "SETTLE": "0"}
        runs = [("kept", {"STEPS": "cold,move,undo,moveglass"}), ("traced", {"STEPS": "cold,move", "REPAIR": "off"})]
        return [(f"repair-{name}-{n}", "integrated", {**own, **more}) for name, more in (runs if n % 2 else runs[::-1])]
    if study == "hall":
        hall = {"LOAD": json.dumps({"variant": "hall"}), "POSE": "hall", "CAMERA": "hallLower"}
        return [(f"hall-{arm}-{n}", arm, {"SALT": f"cp3c-hall-{n}", "STEPS": "cold,move,undo", "SETTLE": "0", **hall}) for arm in ["integrated"]]
    if study == "fresh":
        order = ["integrated", "cp3b"] if n % 2 else ["cp3b", "integrated"]
        return [(f"fresh-{arm}-{n}", arm, {"FRESH": str(1000 * os.getpid() % 100000000 + n), "STEPS": "cold", "SETTLE": "0"}) for arm in order]
    raise SystemExit(f"No study is called {study}.")


def asked(ed, own, plan):
    """What the harness would run with now (PLAN=1), or what it would run on (PLAN=here)."""
    env = {**os.environ, "ED": ed, **COMMON, **own, "PLAN": plan}
    return json.loads(subprocess.run(["node", f"{HERE}/live-timeline.mjs"], env=env, check=True, capture_output=True, text=True).stdout.splitlines()[-1])


def missing(arm, timeline):
    """Steps that a run was asked for and did not measure to their end."""
    names = arm["steps"].split(",")
    diagnostic = any(
        r.get("drawClock") != 1 or r.get("quick") or r.get("allowFallback") for r in (arm, timeline)
    )
    if (diagnostic or not arm.get("complete") or arm.get("changed") or arm.get("fixtureChanged")
            or arm.get("other", {}).get("TRACER") == "cpu"):
        return ["complete non-diagnostic draw evidence"]
    if (len(set(names)) != len(names) or names != [s["step"] for s in arm["raw"]]
            or names != [s["name"] for s in timeline["steps"]]
            or timeline.get("settle") != arm.get("settle") or arm.get("settle") not in ("0", "1")):
        return ["matching steps and endpoint"]
    left = []
    for raw, step in zip(arm["raw"], timeline["steps"]):
        lit = step.get("litPass") or {}
        final = step.get("finalPass") or {}
        clocks = ("first", "traced", "lit") + (("settled",) if arm["settle"] == "1" else ())
        times = [step.get(k) for k in clocks]
        if (not raw.get("flux") or step.get("limit") or step.get("fallback") or step.get("refused")
                or any(t is None or t < 0 or t != raw["clocks"].get(k) for k, t in zip(clocks, times))
                or times != sorted(times) or lit.get("interim") is not False
                or not all(lit.get(k) for k in ("generation", "version", "epoch", "pass"))
                or (arm["settle"] == "1" and (
                    not final.get("final") or final.get("interim") is not False
                    or final.get("pass", 0) < lit["pass"]
                    or any(final.get(k) != lit[k] for k in ("generation", "version", "epoch"))))):
            left.append(step["name"])
    return left


def unusable(folder, settings, here):
    """Why a run that is there cannot stand for the one that would be made now; None if it can."""
    try:
        arm, timeline = (json.load(open(f"{folder}/{name}.json")) for name in ("arm", "timeline"))
    except (OSError, ValueError):
        return "it was not finished"
    if settings["changed"] or settings["fixtureChanged"]:
        return "uncommitted sources or fixture"
    for key, value in settings.items():
        # Other commits may have the same sources, and a kernel need only be new.
        if key in ("head", "ed") or (key == "fresh" and value and arm.get(key)):
            continue
        if arm.get(key) != value:
            return f"another {key}"
    for key, value in here.items():
        if (arm.get("here") or {}).get(key) != value:
            return f"another {key}"
    left = missing(arm, timeline)
    return f"without {', '.join(left)}" if left else None


def apart(folders):
    """Why runs were not taken together; None if they were."""
    arms = [json.load(open(f"{folder}/arm.json")) for folder in folders]
    if len({arm.get("round") for arm in arms}) > 1 or (len(arms) > 1 and not arms[0].get("round")):
        return "its runs were taken in different rounds"
    began = sorted(datetime.fromisoformat(arm["began"].replace("Z", "+00:00")) for arm in arms if arm.get("began"))
    if any((b - a).total_seconds() > APART_S for a, b in zip(began, began[1:])):
        return "its runs were taken too far apart"
    return None


def run(study, out, first, last, *checkouts):
    where = {"integrated": OURS, "incumbent": OURS, **{name: f"{path}/apps/editor" for name, path in (c.split("=", 1) for c in checkouts)}}
    known = {}
    for n in range(int(first), int(last) + 1):
        own_runs = [(tag, where[arm], own) for tag, arm, own in rounds(study, n) if arm in where]
        for _, ed, _ in own_runs:
            if ed not in known:
                settings = asked(ed, {}, "1")
                if settings["changed"] or settings["fixtureChanged"]:
                    raise SystemExit(f"Uncommitted sources or fixtures in {ed}. Use live-timeline directly for diagnostics.")
                known[ed] = asked(ed, {}, "here")
        there = [f"{out}/{tag}" for tag, _, _ in own_runs if os.path.isdir(f"{out}/{tag}")]
        if there:
            why = next((f"{tag}: {w}" for tag, ed, own in own_runs if (w := unusable(f"{out}/{tag}", asked(ed, own, "1"), known[ed]))), None) or apart(there)
            if not why:
                continue
            os.makedirs(f"{out}/stale", exist_ok=True)
            for folder in there:
                os.rename(folder, f"{out}/stale/{os.path.basename(folder)}-{len(os.listdir(f'{out}/stale'))}")
            print(study, n, "is taken again, all of it:", why, flush=True)
        together = f"{study}-{n}-{datetime.now(timezone.utc).isoformat()}"
        for tag, ed, own in own_runs:
            env = {**os.environ, "ED": ed, "OUT": out, "ROUND": together, **COMMON, **own}
            with open(f"{out}/{tag}.log", "w") as log:
                code = subprocess.run(["node", f"{HERE}/live-timeline.mjs", tag], env=env, stdout=log, stderr=log).returncode
            print(tag, "exit", code, flush=True)
            if code:
                raise SystemExit(f"{tag} failed. Inspect {out}/{tag}.log before continuing.")
            if why := unusable(f"{out}/{tag}", asked(ed, own, "1"), known[ed]):
                raise SystemExit(f"{tag}: {why}")


def terminal(own):
    """Which accuracy aims a finished light met and missed, by group; casters sampled thinly and those that are dark."""
    if not own.get("groups"):
        return None
    by_source = lambda casters: {source: sorted(c["casterId"] for c in casters if c["sourceId"] == source) for source in sorted({c["sourceId"] for c in casters or []})}
    # `arm.json` of the run has the reason for each caster and the name of each worst aim.
    return {
        "groups": {g["group"]: {k: g[k] for k in ("objectives", "missed", "unsupported", "worstSe", "worstTarget")} for g in own["groups"]},
        "fieldNoise": own.get("fieldNoise"), "sparse": by_source(own.get("casters")), "dark": by_source(own.get("dark")),
        # No root showed these at all, so nothing measured bounds what was missed.
        "unseen": by_source([c for c in own.get("casters") or [] if "unobserved-caster" in c["reasons"]]), "casterCount": own.get("casterCount"),
    }


def rows(out):
    """What was measured of every step."""
    for path in sorted(glob.glob(f"{out}/*/arm.json")):
        tag = path.split("/")[-2]
        study, *name, n = tag.split("-")
        if study not in ("arms", "ref", "roots", "flux", "repair", "fresh", "hall"):
            continue
        arm = json.load(open(path))
        timeline = json.load(open(path.replace("arm.json", "timeline.json")))
        times = {s["name"]: s for s in timeline["steps"]}
        if left := missing(arm, timeline):
            raise SystemExit(f"{tag} lacks {', '.join(left)}")
        expected = next((own for key, _, own in rounds(study, int(n)) if key == tag), None)
        if (not expected or arm["steps"] != expected["STEPS"]
                or arm["settle"] != expected.get("SETTLE", COMMON["SETTLE"])
                or arm.get("salt") != expected.get("SALT")
                or arm.get("mode") != expected.get("MODE")
                or arm["repair"] != expected.get("REPAIR", "on") or arm["reuse"] != expected.get("REUSE", "on")
                or arm["budget"] != json.loads(expected.get("BUDGET", "null"))):
            raise SystemExit(f"{tag} does not match its study settings")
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
                "tag": tag, "harness": (arm.get("harness") or "")[:12], "fixture": (arm.get("fixture") or "")[:12], "here": hashlib.sha256(json.dumps(arm.get("here"), sort_keys=True).encode()).hexdigest()[:12],
                "study": study, "arm": "-".join(name) or "ref", "round": int(n), "step": step["step"],
                "sources": arm["sources"][:12], "changed": arm["changed"], "salt": arm["salt"], "mode": arm["mode"], "budget": arm["budget"], "reuse": arm["reuse"],
                "freshened": step.get("freshened"),
                "clocks": {k: timed.get(k) for k in ("first", "traced", "lit", "settled")},
                "frames": {k: frames.get(k) for k in ("p95", "p99", "most")},
                "solveMs": {k: round(v) for k, v in (step.get("timingsMs") or {}).items()},
                "copiedBytes": copied, "copies": waits,
                "capacity": {k: capacity.get(k) for k in ("peak", "refusals", "overruns")},
                "flux": step.get("flux"), "fieldNoise": step.get("fieldNoise"), "cells": (step.get("cells") or {}).get("count"),
                "terminal": terminal(timed.get("accuracy") or {}),
                "roots": own,
                "pilotsRefused": (stages.get("pilots") or {}).get("refused"),
                "labels": [w for w in step.get("labels") or [] if any(k in w for k in ("resident", "brought", "returned", "refused", "lost", "limited"))],
            }


def drawn(out, found):
    """Stops unless fixtures that differ do so, by commit, only in files that no run here loaded, as each of them says itself."""
    heads = {}
    for r in found:
        heads.setdefault(r["fixture"], json.load(open(f"{out}/{r['tag']}/arm.json"))["head"])
    first, *others = sorted(heads)
    for other in others:
        names = subprocess.run(["git", "-C", HERE, "diff", "--name-only", heads[first], heads[other], "--", *FIXTURE], check=True, capture_output=True, text=True).stdout.split()
        if not names:
            raise SystemExit("Runs differ in what they draw, and the commits do not say how")
        for r in found:
            loaded = json.load(open(f"{out}/{r['tag']}/arm.json")).get("loaded")
            if not loaded:
                raise SystemExit(f"Runs differ in {names}, and {r['tag']} does not say what it loaded")
            if both := sorted(set(names) & set(loaded)):
                raise SystemExit(f"Runs differ in what they draw: {r['tag']} loaded {both}")
        print(f"The fixtures {first} and {other} draw the same: they differ in {names}, which no run loaded", file=sys.stderr)


def interval(more):
    """The mean of paired differences and the bounds of its 95 % bootstrap interval."""
    draw = random.Random(20261227)
    means = sorted(st.fmean(draw.choices(more, k=len(more))) for _ in range(RESAMPLES))
    return st.mean(more), means[int(0.025 * RESAMPLES)], means[int(0.975 * RESAMPLES) - 1]


def pairs(found, a, b, step, value):
    """`value` of `b` less that of `a`, by round."""
    selected = [r for r in found if r["step"] == step and r["arm"] in (a, b)]
    if len({r["arm"] for r in selected}) < 2:
        return
    of = {(r["arm"], r["round"]): value(r) for r in selected}
    numbers = sorted({n for _, n in of})
    if len(of) != len(selected) or len(of) != 2 * len(numbers) or None in of.values():
        raise SystemExit(f"Incomplete or duplicate pair for {a}, {b}, {step}")
    both = [(of[a, n], of[b, n]) for n in numbers]
    if len(both) < 2:
        return
    mean, low, high = interval([y - x for x, y in both])
    return st.mean(x for x, _ in both), st.mean(y for _, y in both), mean, (low, high), max(y - x for x, y in both), len(both)


def read(out, file):
    found = list(rows(out))
    if not found:
        raise SystemExit("No complete study")
    for arm in {(r["study"], r["arm"]) for r in found}:
        if len(made := {(r["sources"], r["changed"]) for r in found if (r["study"], r["arm"]) == arm}) > 1:
            raise SystemExit(f"The runs of {arm} come from several sources: {made}")
    if lost := [r["tag"] for r in found if r["pilotsRefused"] and r["arm"] == "integrated"]:
        raise SystemExit(f"The GPU refused the pilots of {lost}")
    drawn(out, found)
    made = {(r["study"], r["harness"], r["here"]) for r in found}
    if len(made) > len({r["study"] for r in found}):
        raise SystemExit("The runs of a study differ in harness or machine")
    for study, n in {(r["study"], r["round"]) for r in found}:
        folders = sorted({f"{out}/{r['tag']}" for r in found if (r["study"], r["round"]) == (study, n)})
        optional = {"start", "cp3b"} if study == "arms" else set()
        requested = {r["arm"] for r in found if r["study"] == study}
        expected = {tag for tag, arm, _ in rounds(study, n) if arm not in optional or arm in requested}
        if {os.path.basename(folder) for folder in folders} != expected:
            raise SystemExit(f"{study} {n} has an incomplete block")
        if why := apart(folders):
            raise SystemExit(f"{study} {n}: {why}")
    if without := [r for r in found if not r["terminal"]]:
        print(f"{len(without)} of {len(found)} rows have no terminal accuracy", file=sys.stderr)
    with open(file, "w") as to:
        to.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in found) + "\n]\n")
    arms = [r for r in found if r["study"] == "arms"]
    for other in ("cp3b", "start", "incumbent"):
        print(f"\nintegrated less {other}")
        for step in STEPS.split(","):
            values = {f"{c} s": (lambda r, c=c: r["clocks"][c]) for c in ("first", "traced", "lit", "settled")}
            values |= {"frame p95 ms": lambda r: r["frames"]["p95"], "frame most ms": lambda r: r["frames"]["most"]}
            values |= {"copied MB": lambda r: sum(r["copiedBytes"].values()) / 1e6, "peak GPU MB": lambda r: ((r["capacity"].get("peak") or {}).get("gpu") or 0) / 1e6}
            for name, value in values.items():
                own = pairs(arms, other, "integrated", step, value)
                if own:
                    print(f"  {step:8}{name:14} {own[0]:9.2f} {own[1]:9.2f}  {own[2]:+9.2f} ({own[3][0]:+.2f} to {own[3][1]:+.2f}) worst {own[4]:+.2f}, {own[5]} pairs")
    print("\nwhat a step was spared, means over the rounds: roots kept / traced again, sources kept whole, gathered cells kept / again; copies and MB for this light, for the exchange, for a reader on the CPU (runs that had one)")
    for arm in ARMS:
        for step in STEPS.split(","):
            own = [r for r in arms if r["arm"] == arm and r["step"] == step]
            if not own:
                continue
            mean = lambda value: st.mean(value(r) for r in own)
            part = lambda r, keys, yes=True: sum(b for k, b in r["copiedBytes"].items() if k.startswith(keys) == yes and not (keys == FALLBACK and "residentRhs" in k)) / 1e6
            print(
                f"  {arm:11}{step:8} {mean(lambda r: r['roots']['repairRootsReused']):11,.0f} /{mean(lambda r: r['roots']['repairRootsRetraced']):8,.0f} {mean(lambda r: r['roots']['undoHits']):4.0f} {mean(lambda r: r['roots']['gatherCellsKept']):7,.0f} /{mean(lambda r: r['roots']['gatherCellsAgain']):7,.0f}"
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
    matched(out, [r for r in found if r["study"] == "roots"])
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
        for clock in ("first", "lit"):
            own = pairs(repair, "traced", "kept", "move", lambda r: r["clocks"][clock])
            if own:
                print(f"  move {clock} s: traced {own[0]:.2f}, kept {own[1]:.2f}, {own[2]:+.2f} ({own[3][0]:+.2f} to {own[3][1]:+.2f}), worst {own[4]:+.2f}")
    hall = [r for r in found if r["study"] == "hall"]
    for step in ("cold", "move", "undo"):
        for clock in ("first", "lit"):
            own = [r["clocks"][clock] for r in hall if r["step"] == step]
            if own:
                print(f"hall {step} {clock} s: {st.mean(own):.2f}, from {min(own):.2f} to {max(own):.2f}, {len(own)} runs")
    fresh = [r for r in found if r["study"] == "fresh"]
    for clock in ("first", "lit"):
        own = pairs(fresh, "cp3b", "integrated", "cold", lambda r: r["clocks"][clock])
        if own:
            print(f"\nkernels never seen before, cold {clock}: cp3b {own[0]:.2f}, integrated {own[1]:.2f}, {own[2]:+.2f} ({own[3][0]:+.2f} to {own[3][1]:+.2f}), worst {own[4]:+.2f}, {own[5]} pairs")


def matched(out, found):
    """One thing changed at a time: aims missed in either run of a pair, among those that both have."""
    if not found:
        return
    of = {(r["arm"], r["round"]): r["terminal"] for r in found if r["terminal"]}
    print("\nroots and estimator apart, cold: aims / missed by group, mean over the rounds that have both")
    for a, b, what in (("integratedx1", "integratedx4", "four times the roots"), ("pointsx1", "pointsx4", "four times the roots"), ("pointsx1", "integratedx1", "another estimator"), ("pointsx4", "integratedx4", "another estimator")):
        both = [(of[a, n], of[b, n]) for n in sorted({n for _, n in of}) if (a, n) in of and (b, n) in of]
        if not both:
            continue
        print(f"  {a} -> {b} ({what}), {len(both)} rounds")
        for group in both[0][0]["groups"]:
            x, y = ([side["groups"].get(group) for side in sides] for sides in zip(*both))
            if any(g is None for g in x + y):
                continue
            count = lambda gs, k: st.mean(g[k] for g in gs)
            alike = all(p["objectives"] == q["objectives"] for p, q in zip(x, y))
            print(f"    {group:26} {count(x, 'missed'):8.1f} of {count(x, 'objectives'):8.1f} -> {count(y, 'missed'):8.1f} of {count(y, 'objectives'):8.1f}{'' if alike else '   NOT THE SAME AIMS: no conclusion from these counts'}")
        seen = lambda t: {(s, c) for s, cs in t["unseen"].items() for c in cs}
        print(f"    unseen {st.mean(len(seen(x)) for x, _ in both):.1f} -> {st.mean(len(seen(y)) for _, y in both):.1f}, in both {st.mean(len(seen(x) & seen(y)) for x, y in both):.1f}")


def pictures(out):
    """The last picture of the cold start of every arm against the mean of those of the reference."""
    import numpy as np
    from PIL import Image

    def of(tag, side):
        arm, timeline = (json.load(open(f"{out}/{tag}/{key}.json")) for key in ("arm", "timeline"))
        cold = timeline["steps"][0]
        if (missing(arm, timeline) or arm["settle"] != "1" or cold["name"] != "cold"
                or not cold.get("finalPicture")):
            raise SystemExit(f"{tag} lacks a settled cold picture")
        path = f"{out}/{tag}/{cold['finalPicture']}"
        graded = np.asarray(Image.open(path).convert("RGB"), dtype=float) @ (0.2126, 0.7152, 0.0722)
        h, w = (n // side * side for n in graded.shape)
        return graded[:h, :w].reshape(h // side, side, w // side, side).mean((1, 3))

    # Means of blocks leave less of the grain and hide what one pixel does, so both are given and never mixed.
    for side in (1, 4):
        print(f"\n{'single pixels' if side == 1 else 'means of blocks of 4 x 4 pixels: no extreme below is that of a pixel'}")
        compare(out, lambda tag: of(tag, side), np)


def compare(out, of, np):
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
