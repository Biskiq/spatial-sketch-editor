"""Times of two builds over rounds in alternating order, as paired differences.

    python3 -I timeline-pairs.py <OUT> <prefix of A> <prefix of B> [rounds] [file for the times]

reads <OUT>/<prefix><round>/timeline.json. A minus means that B is faster. The interval is Student's, 95 %.
"""
import json
import statistics as st
import sys

out, a, b = sys.argv[1:4]
rounds = int(sys.argv[4]) if len(sys.argv) > 4 else 8
T975 = {3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 11: 2.201, 15: 2.131}
times = {}
for build in (a, b):
    for n in range(1, rounds + 1):
        for step in json.load(open(f"{out}/{build}{n}/timeline.json"))["steps"]:
            frames = step.get("frames") or {}
            for clock in ("first", "traced", "lit"):
                times.setdefault(f"{step['name']} {clock}", {}).setdefault(build, []).append(step.get(clock))
            for clock in ("p95", "p99", "most"):
                times.setdefault(f"{step['name']} frame {clock}", {}).setdefault(build, []).append(frames.get(clock))
if len(sys.argv) > 5:
    json.dump(times, open(sys.argv[5], "w"), indent="\t")
for clock, of in times.items():
    pairs = [(x, y) for x, y in zip(of[a], of[b]) if x is not None and y is not None]
    if len(pairs) < 4:
        continue
    more = [y - x for x, y in pairs]
    mean, half = st.mean(more), T975[len(more) - 1] * st.stdev(more) / len(more) ** 0.5
    print(
        f"{clock:24} A {st.mean(x for x, _ in pairs):8.2f}  B {st.mean(y for _, y in pairs):8.2f}"
        f"  B-A {mean:+.2f} ({mean - half:+.2f} to {mean + half:+.2f}) worst {max(more):+.2f}, {len(more)} pairs"
    )
