"""Offline checks for the adoption reader. Run with python3 -IB test_arms_study.py."""
import runpy
import unittest
from pathlib import Path

study = runpy.run_path(str(Path(__file__).with_name("arms-study.py")))


class Evidence(unittest.TestCase):
    def setUp(self):
        draw = {"pass": 2, "version": "v", "generation": "G", "epoch": "E", "interim": False, "final": False}
        final = {**draw, "pass": 3, "final": True}
        times = {"first": 0.1, "traced": 0.2, "lit": 1, "settled": 2}
        self.step = dict(name="move", litPass=draw, finalPass=final, **times)
        self.timeline = dict(steps=[self.step], drawClock=1, settle="1")
        raw = dict(step="move", flux={"sun": 0}, clocks=times)
        self.arm = dict(steps="move", raw=[raw], complete=True, drawClock=1, settle="1")

    def test_requested_endpoint(self):
        missing = study["missing"]
        self.assertFalse(missing(self.arm, self.timeline))
        del self.step["finalPass"], self.step["settled"]
        self.assertTrue(missing(self.arm, self.timeline))
        self.arm["settle"] = self.timeline["settle"] = "0"
        self.assertFalse(missing(self.arm, self.timeline))

    def test_invalid_draw(self):
        for key in ("generation", "epoch", "version", "pass", "final"):
            with self.subTest(key):
                final = self.step["finalPass"].copy()
                del final[key]
                bad = {**self.timeline, "steps": [{**self.step, "finalPass": final}]}
                self.assertTrue(study["missing"](self.arm, bad))
        for defect in ({"limit": True}, {"fallback": "gpu-view-refused"}, {"lit": 0.5}):
            bad = {**self.timeline, "steps": [{**self.step, **defect}]}
            self.assertTrue(study["missing"](self.arm, bad))

    def test_non_adoption_run(self):
        for defect in ({"complete": False}, {"drawClock": 0}, {"quick": True}, {"allowFallback": True},
                       {"changed": 1}, {"fixtureChanged": 1}, {"other": {"TRACER": "cpu"}}):
            self.assertTrue(study["missing"]({**self.arm, **defect}, self.timeline))
        self.timeline["steps"].append(self.step)
        self.assertTrue(study["missing"](self.arm, self.timeline))

    def test_no_silent_pair_drops(self):
        rows = [dict(arm=a, round=n, step="move", seconds=n) for a in ("a", "b") for n in range(2)]
        for bad in (rows[:-1], rows + rows[:1], rows[:-1] + [{**rows[-1], "seconds": None}]):
            with self.assertRaises(SystemExit):
                study["pairs"](bad, "a", "b", "move", lambda r: r["seconds"])


if __name__ == "__main__":
    unittest.main()
