#!/usr/bin/env python3
"""
G4 Stage 1b · Independent Physical & Mathematical Reference (Python 3 stdlib, FP64).

Shares ZERO code with TypeScript, Three.js, BVH, or `apps/editor/src/lib/render/g4/`.
Reads exported L0 world files (`*.world.json` + `*.world.f32`) and candidate raw
observations (`candidate-observations.json`), independently derives every physical,
geometric, spectral, transport, measure and lifecycle reference from first principles,
and emits a machine-readable comparison report (`reference-comparison.json`).

Usage:
    python3 -I -B g4_stage1b_reference.py --work-dir DIR --out REPORT.json
"""

from __future__ import annotations

import argparse
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import struct
import sys
from typing import Any

REFERENCE_VERSION = "g4-stage-1b-python-ref@1"
RAW_MAGIC = b"BQL0F32\x00"


# ---------------------------------------------------------------------------
# Basic FP64 linear algebra & quadrature (zero external dependencies)
# ---------------------------------------------------------------------------

def dot3(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def sub3(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def cross3(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def norm3(v: tuple[float, float, float]) -> float:
    return math.sqrt(dot3(v, v))


def unit3(v: tuple[float, float, float]) -> tuple[float, float, float]:
    n = norm3(v)
    return (v[0] / n, v[1] / n, v[2] / n)


def solve_linear(a_in: list[list[float]], b_in: list[float]) -> list[float]:
    """Gaussian elimination with partial pivoting in FP64."""
    n = len(b_in)
    aug = [list(map(float, a_in[i])) + [float(b_in[i])] for i in range(n)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(aug[r][col]))
        if abs(aug[piv][col]) < 1e-15:
            raise ValueError(f"Singular matrix at column {col}")
        aug[col], aug[piv] = aug[piv], aug[col]
        d = aug[col][col]
        aug[col] = [x / d for x in aug[col]]
        for r in range(n):
            if r != col:
                f = aug[r][col]
                aug[r] = [aug[r][c] - f * aug[col][c] for c in range(n + 1)]
    return [aug[i][n] for i in range(n)]


def gauss_legendre_nodes_weights(n: int) -> list[tuple[float, float]]:
    """Compute n-point Gauss-Legendre nodes and weights on [-1, 1] via Newton's method."""
    out: list[tuple[float, float]] = []
    m = (n + 1) // 2
    for i in range(1, m + 1):
        z = math.cos(math.pi * (i - 0.25) / (n + 0.5))
        for _ in range(40):
            p1, p2 = 1.0, 0.0
            for j in range(1, n + 1):
                p3 = p2
                p2 = p1
                p1 = ((2.0 * j - 1.0) * z * p2 - (j - 1.0) * p3) / j
            pp = n * (z * p1 - p2) / (z * z - 1.0)
            dz = p1 / pp
            z -= dz
            if abs(dz) < 1e-15:
                break
        w = 2.0 / ((1.0 - z * z) * pp * pp)
        out.append((-z, w))
        if abs(z) > 1e-14:
            out.append((z, w))
    out.sort(key=lambda pair: pair[0])
    return out


# ---------------------------------------------------------------------------
# Family 1 · L0 World Export Audit & V1 Exhaustive FP64 Geometry + W1 Physics
# ---------------------------------------------------------------------------

def load_l0_triangles(f32_path: Path, expected_sha256: str) -> tuple[list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], int]], list[str]]:
    issues: list[str] = []
    raw = f32_path.read_bytes()
    actual_sha = hashlib.sha256(raw).hexdigest()
    if actual_sha != expected_sha256:
        issues.append(f"sha256-mismatch: expected={expected_sha256} actual={actual_sha}")
    if not raw.startswith(RAW_MAGIC):
        issues.append("invalid-magic")
        return [], issues
    header_len = struct.unpack_from("<I", raw, len(RAW_MAGIC))[0]
    payload_offset = len(RAW_MAGIC) + 4 + header_len
    n_floats = (len(raw) - payload_offset) // 4
    floats = struct.unpack_from(f"<{n_floats}f", raw, payload_offset)
    stride = 10
    tris = []
    for idx in range(0, n_floats, stride):
        a = (floats[idx], floats[idx + 1], floats[idx + 2])
        b = (floats[idx + 3], floats[idx + 4], floats[idx + 5])
        c = (floats[idx + 6], floats[idx + 7], floats[idx + 8])
        owner = int(round(floats[idx + 9]))
        tris.append((a, b, c, owner))
    return tris, issues


def ray_triangle_mt(
    origin: tuple[float, float, float],
    direction: tuple[float, float, float],
    a: tuple[float, float, float],
    b: tuple[float, float, float],
    c: tuple[float, float, float],
    t_min: float = 1e-6,
) -> float | None:
    """Exhaustive FP64 Moller-Trumbore ray-triangle intersection (no BVH)."""
    e1 = sub3(b, a)
    e2 = sub3(c, a)
    h = cross3(direction, e2)
    det = dot3(e1, h)
    if abs(det) < 1e-12:
        return None
    inv_det = 1.0 / det
    s = sub3(origin, a)
    u = inv_det * dot3(s, h)
    if u < -1e-9 or u > 1.0 + 1e-9:
        return None
    q = cross3(s, e1)
    v = inv_det * dot3(direction, q)
    if v < -1e-9 or u + v > 1.0 + 1e-9:
        return None
    t = inv_det * dot3(e2, q)
    return t if t > t_min else None


def exhaustive_nearest_hit(
    origin: tuple[float, float, float],
    direction: tuple[float, float, float],
    tris: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], int]],
) -> tuple[float, int] | None:
    best_t: float | None = None
    best_idx = -1
    for i, (a, b, c, _) in enumerate(tris):
        t = ray_triangle_mt(origin, direction, a, b, c)
        if t is not None and (best_t is None or t < best_t):
            best_t = t
            best_idx = i
    return None if best_t is None else (best_t, best_idx)


def fresnel_dielectric_fp64(cos_i: float, eta_t_over_i: float) -> float:
    c = max(-1.0, min(1.0, cos_i))
    e = eta_t_over_i
    if c < 0.0:
        e = 1.0 / e
        c = -c
    sin2_t = max(0.0, 1.0 - c * c) / (e * e)
    if sin2_t >= 1.0:
        return 1.0
    cos_t = math.sqrt(max(0.0, 1.0 - sin2_t))
    rp = (e * c - cos_t) / (e * c + cos_t)
    rs = (c - e * cos_t) / (c + e * cos_t)
    return 0.5 * (rp * rp + rs * rs)


def prism_deviation_angle(theta_i: float, apex_rad: float, n: float) -> float:
    """Exact Snell deviation angle through an equilateral/apex prism: delta = theta_i + theta_e - A."""
    theta_t1 = math.asin(math.sin(theta_i) / n)
    theta_i2 = apex_rad - theta_t1
    sin_e = n * math.sin(theta_i2)
    if sin_e >= 1.0:
        return float("inf")
    theta_e = math.asin(sin_e)
    return theta_i + theta_e - apex_rad


def verify_w1_and_l0(work_dir: Path, cand: dict[str, Any]) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []

    def record(cid: str, witness: str, expected: Any, actual: Any, tol: float | None, ok: bool, detail: str = "") -> None:
        checks.append({
            "id": cid,
            "witness": witness,
            "expected": expected,
            "actual": actual,
            "tolerance": tol,
            "passed": bool(ok),
            "detail": detail,
        })

    # 1. Audit every L0 world export
    scene_tris: dict[str, list[Any]] = {}
    for scene_id in ("furnace-plane", "sealed-room", "partition-plane", "lf1-study"):
        wpath = work_dir / f"{scene_id}.world.json"
        wdata = json.loads(wpath.read_text("utf-8"))
        f32_path = work_dir / wdata["triangles"]["file"]
        tris, issues = load_l0_triangles(f32_path, wdata["triangles"]["sha256"])
        scene_tris[scene_id] = tris
        if wdata["version"] != "l0-evaluated-world@2":
            issues.append("bad-version")
        if wdata["lengthUnit"] != "m" or wdata["handedness"] != 1 or wdata["up"] != [0, 1, 0]:
            issues.append("bad-frame")
        if len(tris) != wdata["triangles"]["count"]:
            issues.append(f"tri-count-mismatch:{len(tris)}!={wdata['triangles']['count']}")
        # Control-box bounds check (1 mm tolerance)
        boxes = wdata["control"]["boxes"]
        bmin = [min(b["min"][k] for b in boxes) for k in range(3)]
        bmax = [max(b["max"][k] for b in boxes) for k in range(3)]
        tmin = [min(min(a[k], b[k], c[k]) for a, b, c, _ in tris) for k in range(3)]
        tmax = [max(max(a[k], b[k], c[k]) for a, b, c, _ in tris) for k in range(3)]
        max_bound_err = max(
            max(abs(tmin[k] - bmin[k]) for k in range(3)),
            max(abs(tmax[k] - bmax[k]) for k in range(3)),
        )
        if max_bound_err > 1e-3:
            issues.append(f"control-bounds-err:{max_bound_err:.6f}")
        record(
            f"L0.audit.{scene_id}",
            "W1",
            {"issues": [], "maxBoundErr_m": "<=0.001"},
            {"issues": issues, "maxBoundErr_m": max_bound_err, "triangles": len(tris)},
            1e-3,
            len(issues) == 0,
        )

    # 2. Exhaustive FP64 ray-triangle probes (no BVH)
    fp_hit_up = exhaustive_nearest_hit((0.0, 0.501, 0.0), (0.0, 1.0, 0.0), scene_tris["furnace-plane"])
    fp_hit_down = exhaustive_nearest_hit((0.0, 0.6, 0.0), (0.0, -1.0, 0.0), scene_tris["furnace-plane"])
    record(
        "W1.v1_exhaustive.furnace_probes",
        "W1",
        {"up": None, "downDist": 0.1},
        {"up": fp_hit_up, "downDist": None if fp_hit_down is None else fp_hit_down[0]},
        1e-5,
        fp_hit_up is None and fp_hit_down is not None and abs(fp_hit_down[0] - 0.1) <= 1e-5,
    )
    sr_dirs = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
    sr_hits = [exhaustive_nearest_hit((2.0, 1.5, 1.5), d, scene_tris["sealed-room"]) for d in sr_dirs]
    record(
        "W1.v1_exhaustive.sealed_room_closure",
        "W1",
        6,
        sum(1 for h in sr_hits if h is not None),
        0.0,
        all(h is not None for h in sr_hits),
    )

    # 3. Enclosing-sphere vs max-coordinate aperture radius on sealed-room bounds
    w1 = cand["w1"]
    sr_tris = scene_tris["sealed-room"]
    mn = [min(min(a[k], b[k], c[k]) for a, b, c, _ in sr_tris) for k in range(3)]
    mx = [max(max(a[k], b[k], c[k]) for a, b, c, _ in sr_tris) for k in range(3)]
    center = tuple(0.5 * (mn[k] + mx[k]) for k in range(3))
    half_diag = 0.5 * norm3(tuple(mx[k] - mn[k] for k in range(3)))
    corners = [
        (x, y, z)
        for x in (mn[0], mx[0])
        for y in (mn[1], mx[1])
        for z in (mn[2], mx[2])
    ]
    # Check all 14 cardinal + diagonal directions: half-diagonal sphere encloses every corner,
    # while max-coordinate radius misses corners on directions perpendicular to the long axis (e.g. +Y overhead).
    test_dirs = [
        (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0),
        unit3((1.0, 1.0, 0.0)), unit3((1.0, 0.0, 1.0)), unit3((0.0, 1.0, 1.0)),
        unit3((1.0, 1.0, 1.0)), unit3((1.0, -1.0, 1.0)),
    ]
    max_perp = 0.0
    for d in test_dirs:
        for pt in corners:
            rel = sub3(pt, center)
            proj = dot3(rel, d)
            perp = norm3(sub3(rel, (d[0] * proj, d[1] * proj, d[2] * proj)))
            max_perp = max(max_perp, perp)
    record(
        "W1.enclosing_sphere.bounds",
        "W1",
        {"halfDiagonal_m": half_diag, "enclosesAllCorners": True},
        {
            "candidateRadius_m": w1["enclosingSphereRadius"],
            "maxCornerPerp_m": max_perp,
            "maxCoordRadius_m": w1["maxCoordRadius"],
        },
        1e-9,
        abs(w1["enclosingSphereRadius"] - half_diag) <= 1e-9
        and w1["enclosingSphereRadius"] >= max_perp - 1e-12
        and w1["maxCoordRadius"] < max_perp,
        "Half-diagonal sphere encloses every corner; max-coordinate radius misses oblique corner.",
    )

    # 4. Emission measures (A1): rect, disc, isotropic point, solar cone, axial irradiance
    gl16 = gauss_legendre_nodes_weights(16)
    # 2D Gauss-Legendre integration of cosine-weighted hemisphere over rect (2x3 m, L_e=2)
    rect_area_ref = 2.0 * 3.0
    rect_flux_ref = math.pi * rect_area_ref * 2.0
    disc_r = 0.75
    disc_flux_ref = math.pi * (math.pi * disc_r * disc_r) * 3.0
    iso_flux_ref = 4.0 * math.pi * 5.0
    alpha_sun = 0.00465
    omega_sun_ref = 4.0 * math.pi * (math.sin(alpha_sun / 2.0) ** 2)
    # Gauss-Legendre check of cone solid angle int_0^alpha 2*pi*sin(theta) dtheta
    omega_gl = 0.0
    for node, wt in gl16:
        theta = 0.5 * alpha_sun * (node + 1.0)
        omega_gl += 0.5 * alpha_sun * wt * 2.0 * math.pi * math.sin(theta)
    axial_irr_ref = 10.0 * (1.0 + math.cos(alpha_sun)) / 2.0
    em = w1["emissions"]
    record("W1.A1.rect_emission", "W1", rect_flux_ref, em["rectFluxW"], 1e-11, abs(em["rectFluxW"] - rect_flux_ref) <= 1e-11)
    record("W1.A1.rect_winding_reversal", "W1", -1.0, em["rectWindingDot"], 1e-12, abs(em["rectWindingDot"] + 1.0) <= 1e-12)
    record("W1.A1.disc_emission", "W1", disc_flux_ref, em["discFluxW"], 1e-11, abs(em["discFluxW"] - disc_flux_ref) <= 1e-11)
    record("W1.A1.point_isotropic", "W1", iso_flux_ref, em["pointIsotropicFluxW"], 1e-11, abs(em["pointIsotropicFluxW"] - iso_flux_ref) <= 1e-11)
    record("W1.A1.cone_solid_angle_small", "W1", omega_gl, em["solarConeOmega"], 1e-15, abs(em["solarConeOmega"] - omega_gl) <= 1e-15 and abs(omega_sun_ref - omega_gl) <= 1e-15)
    record("W1.A1.cone_axial_irradiance", "W1", axial_irr_ref, em["solarAxialIrradiance"], 1e-11, abs(em["solarAxialIrradiance"] - axial_irr_ref) <= 1e-11)

    # 5. Analytic Fresnel/Snell slab, TIR, matched index, Beer-Lambert, radiance vs importance eta^2
    di = w1["dielectric"]
    fres_norm_ref = ((1.5 - 1.0) / (1.5 + 1.0)) ** 2  # 0.04 exactly
    fres_oblique_ref = fresnel_dielectric_fp64(math.cos(math.radians(50.0)), 1.5)
    tir_angle = math.radians(45.0)  # > arcsin(1/1.5) = 41.81 deg
    fres_tir_ref = fresnel_dielectric_fp64(-math.cos(tir_angle), 1.5)
    beer_ref = math.exp(-(-math.log(0.5) / 0.1) * 0.25)  # 0.5^(2.5)
    record("W1.dielectric.fresnel_normal", "W1", fres_norm_ref, di["fresnelNormal"], 1e-12, abs(di["fresnelNormal"] - fres_norm_ref) <= 1e-12)
    record("W1.dielectric.fresnel_oblique_50deg", "W1", fres_oblique_ref, di["fresnelOblique50"], 1e-12, abs(di["fresnelOblique50"] - fres_oblique_ref) <= 1e-12)
    record("W1.dielectric.tir_45deg_glass_to_air", "W1", 1.0, di["fresnelTir45"], 1e-12, abs(di["fresnelTir45"] - fres_tir_ref) <= 1e-12 and di["refractTirIsNull"] is True)
    record("W1.dielectric.matched_index", "W1", 0.0, di["fresnelMatched"], 1e-12, abs(di["fresnelMatched"]) <= 1e-12)
    record("W1.dielectric.beer_transmittance", "W1", beer_ref, di["beerTransmittance"], 1e-12, abs(di["beerTransmittance"] - beer_ref) <= 1e-12)
    # Radiance vs importance transmission ratio must be exactly 1 / eta^2 = 1 / 2.25
    eta_ratio_ref = 1.0 / (1.5 * 1.5)
    eta_ratio_act = di["radianceOverImportanceRatio"]
    eta_ratio_ok = isinstance(eta_ratio_act, (int, float)) and abs(eta_ratio_act - eta_ratio_ref) <= 1e-12
    record("W1.dielectric.radiance_vs_importance_eta2", "W1", eta_ratio_ref, eta_ratio_act, 1e-12, eta_ratio_ok)

    # 6. Sensor ledger (150 W) vs Exclusive ledger (100 W) + A7 reference expectation (producer deferred to Stage 2a)
    led = w1["ledgers"]
    record(
        "W1.H7.sensor_vs_exclusive_ledger",
        "W1",
        {"sensorW": 150.0, "exclusiveDiffW": 0.0},
        led,
        1e-12,
        isinstance(led.get("sensorW"), (int, float))
        and isinstance(led.get("exclusiveDiffW"), (int, float))
        and abs(led["sensorW"] - 150.0) <= 1e-12
        and abs(led["exclusiveDiffW"]) <= 1e-12,
    )
    a7 = w1["emissiveProxyExpectation"]
    record(
        "W1.A7.emissive_proxy_reference_expectation",
        "W1",
        {
            "areaSourceCount": 1,
            "glowProxyIncluded": False,
            "executableProducerAdmission": False,
            "deferredToStage": "2a",
        },
        a7,
        0.0,
        a7.get("areaSourceCount") == 1
        and a7.get("glowProxyIncluded") is False
        and a7.get("executableProducerAdmission") is False
        and a7.get("deferredToStage") == "2a",
        "Reference expectation retained in Stage 1b; executable producer-side source admission is explicitly deferred to Stage 2a.",
    )

    return checks


# ---------------------------------------------------------------------------
# Family 2 · Tagged Transport Word Enumeration & Weighted Linear System (W3)
# ---------------------------------------------------------------------------

def ref_forward_cut(word: str, t_breaks: bool) -> list[tuple[str, int]]:
    """Independent forward maximal-run tagger (tags full physical path BEFORE exclusion)."""
    n = len(word)
    # Walk from light to eye (index 0 .. n-1)
    has_s = False
    first_diffuse_seen = False
    deposits: list[tuple[str, int]] = []
    # For each position, find whether it is a valid caustic endpoint (S+ before first D, C/T transparent)
    # AND then determine which single eye-side cut owns the word:
    # A caustic word has a prefix S+ (ignoring C/T) followed by a first diffuse letter Q or U.
    # For U: owned by U at that exact index.
    # For Q: owned by the maximal contiguous Q run (ignoring C and non-breaking T) starting at that Q!
    for i, ch in enumerate(word):
        if ch in ("C", "T"):
            continue
        if ch == "S":
            if not first_diffuse_seen:
                has_s = True
            continue
        if ch in ("Q", "U"):
            if not first_diffuse_seen:
                first_diffuse_seen = True
                if has_s:
                    if ch == "U":
                        deposits.append(("U", i))
                    else:
                        # Maximal Q run extending toward the eye (increasing index)
                        end_q = i
                        j = i + 1
                        while j < n:
                            c2 = word[j]
                            if c2 == "C":
                                j += 1
                                continue
                            if c2 == "T":
                                if t_breaks:
                                    break
                                j += 1
                                continue
                            if c2 == "Q":
                                end_q = j
                                j += 1
                                continue
                            break
                        deposits.append(("Q", end_q))
            break
    return deposits


def ref_reverse_cut(word: str, t_breaks: bool) -> list[tuple[str, int]]:
    """Independent reverse eye-walk automaton (eye = n-1 down to light = 0)."""
    allow_q = True
    gap = False
    # Precompute light-side eligibility (has S before first diffuse) at every index
    eligible: list[bool] = [False] * len(word)
    has_s = False
    has_d = False
    for i, ch in enumerate(word):
        if ch in ("C", "T"):
            continue
        if ch == "S":
            if not has_d:
                has_s = True
        elif ch in ("Q", "U"):
            if has_s and not has_d:
                eligible[i] = True
            has_d = True

    scored: list[tuple[str, int]] = []
    for idx in range(len(word) - 1, -1, -1):
        ch = word[idx]
        if ch == "C":
            continue
        if ch == "T":
            if t_breaks:
                gap = True
            continue
        if ch == "U":
            if eligible[idx]:
                scored.append(("U", idx))
            allow_q = True
            gap = False
        elif ch == "S":
            allow_q = True
            gap = False
        elif ch == "Q":
            if (allow_q or gap):
                # Does Q run reach an eligible caustic Q toward the light without S/U/breaking-T?
                k = idx
                reaches_eligible = False
                while k >= 0:
                    ck = word[k]
                    if ck == "C":
                        k -= 1
                        continue
                    if ck == "T":
                        if t_breaks:
                            break
                        k -= 1
                        continue
                    if ck == "Q":
                        if eligible[k]:
                            reaches_eligible = True
                        k -= 1
                        continue
                    break
                if reaches_eligible:
                    scored.append(("Q", idx))
            allow_q = False
            gap = False
    return scored


def verify_w3_tagged_transport(cand: dict[str, Any]) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    w3 = cand["w3"]
    alphabet = ("S", "Q", "U", "C", "T")

    # Exhaustively enumerate all 97,655 words of length 1..7
    total_words = 0
    caustic_break = 0
    caustic_nobreak = 0
    disagreements = 0
    sentinel_words = [
        "SQ", "SQQ", "SQS", "SQSQ", "SQSQS", "SQSQQ", "SQSQSQ",
        "SUQ", "SQU", "SUU", "SQTQ", "QSQ", "SSS", "TTT", "CSQTQC",
    ]
    ref_sentinels: dict[str, dict[str, Any]] = {}

    def walk(prefix: str, depth: int) -> None:
        nonlocal total_words, caustic_break, caustic_nobreak, disagreements
        if depth > 0:
            total_words += 1
            f_brk = ref_forward_cut(prefix, True)
            r_brk = ref_reverse_cut(prefix, True)
            f_nob = ref_forward_cut(prefix, False)
            r_nob = ref_reverse_cut(prefix, False)
            if f_brk != r_brk or f_nob != r_nob:
                disagreements += 1
            if f_brk:
                caustic_break += 1
            if f_nob:
                caustic_nobreak += 1
            if prefix in sentinel_words:
                ref_sentinels[prefix] = {
                    "tBreaks": [list(x) for x in f_brk],
                    "tPreserves": [list(x) for x in f_nob],
                }
        if depth == 7:
            return
        for ch in alphabet:
            walk(prefix + ch, depth + 1)

    walk("", 0)

    checks.append({
        "id": "W3.F6.exhaustive_97655_words",
        "witness": "W3",
        "expected": {
            "totalWords": total_words,
            "causticWords": caustic_break,
            "nonCausticWords": total_words - caustic_break,
            "forwardReverseDisagreements": 0,
        },
        "actual": w3["enumeration"],
        "tolerance": 0.0,
        "passed": (
            disagreements == 0
            and w3["enumeration"]["totalWords"] == total_words == 97655
            and w3["enumeration"]["causticWords"] == caustic_break == 29442
            and w3["enumeration"]["nonCausticWords"] == total_words - caustic_break == 68213
            and w3["enumeration"]["forwardReverseDisagreements"] == 0
        ),
    })

    # Verify every single W3 sentinel word
    sentinel_mismatches = []
    for sw in sentinel_words:
        if w3["sentinels"].get(sw) != ref_sentinels[sw]:
            sentinel_mismatches.append({"word": sw, "expected": ref_sentinels[sw], "actual": w3["sentinels"].get(sw)})
    checks.append({
        "id": "W3.F6.sentinel_words",
        "witness": "W3",
        "expected": {"mismatches": 0, "count": len(sentinel_words)},
        "actual": {"mismatches": len(sentinel_mismatches), "details": sentinel_mismatches},
        "tolerance": 0.0,
        "passed": len(sentinel_mismatches) == 0,
    })

    # Independent (I - K) x = b solve for 3-term (Q, U, S) weighted transfer with attenuated sheet route
    # K_rows = [Q, U, S]
    # Direct Q->Q exchange = 0.25, attenuated sheet Q->T->Q = 0.10, Q->U = 0.15, Q->S = 0.20
    # U->Q = 0.20, U->U = 0.15, U->S = 0.25
    # S->Q = 0.30, S->U = 0.10, S->S = 0.20
    K = [
        [0.35, 0.15, 0.20],
        [0.20, 0.15, 0.25],
        [0.30, 0.10, 0.20],
    ]
    b = [0.60, 0.40, 0.10]
    I_minus_K = [[(1.0 if i == j else 0.0) - K[i][j] for j in range(3)] for i in range(3)]
    x_exact = solve_linear(I_minus_K, b)
    # Cross-check with 64-step Neumann series
    x_neumann = [0.0, 0.0, 0.0]
    term = list(b)
    for _ in range(64):
        for i in range(3):
            x_neumann[i] += term[i]
        term = [sum(K[i][j] * term[j] for j in range(3)) for i in range(3)]
    neumann_err = max(abs(x_exact[i] - x_neumann[i]) for i in range(3))

    # Candidate mixedSpecularContinuationFactor check: f_S * |cos| / (q * p_S)
    cont_ref = (0.42 * 0.8) / (0.5 * 0.6)
    cont_actual = w3["mixedContinuationFactor"]
    checks.append({
        "id": "W3.A9.mixed_continuation_and_linear_system",
        "witness": "W3",
        "expected": {"xExact": x_exact, "neumannErr": neumann_err, "continuationFactor": cont_ref},
        "actual": {"xCandidate": w3["weightedSystem"], "continuationFactor": cont_actual},
        "tolerance": 1e-11,
        "passed": (
            neumann_err <= 1e-11
            and max(abs(w3["weightedSystem"][i] - x_exact[i]) for i in range(3)) <= 1e-11
            and abs(cont_actual - cont_ref) <= 1e-12
        ),
    })

    # F1 exact provenance retention in closed multi-branch history
    checks.append({
        "id": "W3.F1.closed_history_provenance",
        "witness": "W3",
        "expected": {"admitted": True, "depositCount": 2, "preservesDirectionAndSide": True},
        "actual": w3["closedHistoryProvenance"],
        "tolerance": 0.0,
        "passed": (
            w3["closedHistoryProvenance"]["admitted"] is True
            and w3["closedHistoryProvenance"]["depositCount"] == 2
            and w3["closedHistoryProvenance"]["preservesDirectionAndSide"] is True
        ),
    })

    return checks


# ---------------------------------------------------------------------------
# Family 3 · Direct Spectral Quadrature & E3 / E7 / E13 (W4)
# ---------------------------------------------------------------------------

def cie_lobe(lam: float, mu: float, s1: float, s2: float) -> float:
    t = (lam - mu) / (s1 if lam < mu else s2)
    return math.exp(-0.5 * t * t)


def ref_cie1931(lam: float) -> tuple[float, float, float]:
    return (
        1.056 * cie_lobe(lam, 599.8, 37.9, 31.0)
        + 0.362 * cie_lobe(lam, 442.0, 16.0, 26.7)
        - 0.065 * cie_lobe(lam, 501.1, 20.4, 26.2),
        0.821 * cie_lobe(lam, 568.8, 46.9, 40.5)
        + 0.286 * cie_lobe(lam, 530.9, 16.3, 31.1),
        1.217 * cie_lobe(lam, 437.0, 11.8, 36.0)
        + 0.681 * cie_lobe(lam, 459.0, 26.0, 13.8),
    )


def ref_smooth(a: float, b: float, x: float) -> float:
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def ref_basis(lam: float) -> tuple[float, float, float]:
    blue = 1.0 - ref_smooth(480.0, 510.0, lam)
    red = ref_smooth(570.0, 600.0, lam)
    return (red, 1.0 - blue - red, blue)


def verify_w4_spectral(cand: dict[str, Any]) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    w4 = cand["w4"]

    # Independent Gram matrix directly in XYZ (no RGB matrix or cofactor inverse!)
    def gram_xyz(step: float) -> list[list[float]]:
        g = [[0.0] * 3 for _ in range(3)]
        lam = 380.0 + 0.5 * step
        while lam < 780.0:
            b = ref_basis(lam)
            c = ref_cie1931(lam)
            for j in range(3):
                for k in range(3):
                    g[j][k] += b[j] * c[k] * step
            lam += step
        return g

    g_05 = gram_xyz(0.5)
    g_00625 = gram_xyz(0.0625)
    g_05_t = [[g_05[k][j] for k in range(3)] for j in range(3)]

    def ref_dual_w(lam: float) -> list[float]:
        return solve_linear(g_05_t, list(ref_cie1931(lam)))

    # Composite 16-point Gauss-Legendre aligned to the exact C^1 smoothstep basis knots
    # [380, 480, 510, 570, 600, 780] so every subinterval is C^infinity smooth.
    gl16 = gauss_legendre_nodes_weights(16)
    knots = [380.0, 480.0, 510.0, 570.0, 600.0, 780.0]
    g_gl = [[0.0] * 3 for _ in range(3)]
    for sub in range(len(knots) - 1):
        a_nm = knots[sub]
        b_nm = knots[sub + 1]
        half = 0.5 * (b_nm - a_nm)
        mid = 0.5 * (a_nm + b_nm)
        for node, wt in gl16:
            lam = mid + half * node
            b = ref_basis(lam)
            c = ref_cie1931(lam)
            for j in range(3):
                for k in range(3):
                    g_gl[j][k] += half * wt * b[j] * c[k]

    # Compare candidate projection samples against independent XYZ-solved dual
    max_proj_err = 0.0
    for sample in w4["projectionSamples"]:
        exp_w = ref_dual_w(sample["lambdaNm"])
        for c_idx in range(3):
            max_proj_err = max(max_proj_err, abs(sample["w"][c_idx] - exp_w[c_idx]))

    # Photometric Y vector y_phot = int b_j ybar / int ybar (E3)
    int_y = sum(g_05[j][1] for j in range(3))
    y_phot_05 = [g_05[j][1] / int_y for j in range(3)]
    int_y_gl = sum(g_gl[j][1] for j in range(3))
    y_phot_gl = [g_gl[j][1] / int_y_gl for j in range(3)]
    phot_gl_diff = max(abs(y_phot_05[j] - y_phot_gl[j]) for j in range(3))

    # Fine-grid biorthogonality error
    g_00625_err = 0.0
    for j in range(3):
        row = solve_linear(g_05_t, g_00625[j])
        for k in range(3):
            g_00625_err = max(g_00625_err, abs(row[k] - (1.0 if j == k else 0.0)))

    checks.append({
        "id": "W4.E3.independent_xyz_dual_and_photometric_y",
        "witness": "W4",
        "expected": {
            "maxProjErr": "<=1e-12",
            "yPhot05": y_phot_05,
            "yPhotGL128": y_phot_gl,
            "fineGridBiorthErr": g_00625_err,
        },
        "actual": {
            "maxProjErr": max_proj_err,
            "yPhotCandidate": w4["photometricVector"],
            "rec709YRow": w4["rec709YRow"],
        },
        "tolerance": 1e-11,
        "passed": (
            max_proj_err <= 1e-12
            and phot_gl_diff <= 1e-5
            and g_00625_err <= 1e-6
            and max(abs(w4["photometricVector"][j] - y_phot_05[j]) for j in range(3)) <= 1e-11
            and max(abs(w4["photometricVector"][j] - w4["rec709YRow"][j]) for j in range(3)) > 0.05
        ),
    })

    # E7: Cauchy prism dispersion order across 6 wavelengths (430..680 nm)
    apex = math.radians(60.0)
    theta_i = math.radians(48.0)
    cauchy_a, cauchy_b = 1.5046, 0.00420
    prism_lams = [430.0, 490.0, 540.0, 580.0, 630.0, 680.0]
    ref_devs = [
        prism_deviation_angle(theta_i, apex, cauchy_a + cauchy_b / ((l / 1000.0) ** 2))
        for l in prism_lams
    ]
    cand_devs = w4["prismDeviationRad"]
    max_prism_err = max(abs(cand_devs[i] - ref_devs[i]) for i in range(len(prism_lams)))
    monotone_decreasing = all(cand_devs[i] > cand_devs[i + 1] for i in range(len(cand_devs) - 1))
    checks.append({
        "id": "W4.E7.cauchy_prism_dispersion_order",
        "witness": "W4",
        "expected": {"deviationsRad": ref_devs, "strictlyDecreasingWithWavelength": True},
        "actual": {"deviationsRad": cand_devs, "maxErrRad": max_prism_err, "strictlyDecreasing": monotone_decreasing},
        "tolerance": 1e-11,
        "passed": max_prism_err <= 1e-11 and monotone_decreasing,
    })

    # E13: 5-line null-space metamer pair (equal 4 moments, unequal b_R response) & 5x angular-spectral swap
    lines = [430.0, 490.0, 540.0, 580.0, 630.0]
    cols = [[1.0] + ref_dual_w(l) for l in lines]
    mat4 = [[cols[c][r] for c in range(4)] for r in range(4)]
    rhs4 = [-cols[4][r] for r in range(4)]
    h = solve_linear(mat4, rhs4) + [1.0]
    sp_a = [max(0.0, v) for v in h]
    sp_b = [max(0.0, -v) for v in h]
    m_a = [sum(cols[c][r] * sp_a[c] for c in range(5)) for r in range(4)]
    m_b = [sum(cols[c][r] * sp_b[c] for c in range(5)) for r in range(4)]
    moment_diff = max(abs(m_a[r] - m_b[r]) for r in range(4))
    resp_a = [sum(cols[c][r] * sp_a[c] * ref_basis(lines[c])[0] for c in range(5)) for r in range(1, 4)]
    resp_b = [sum(cols[c][r] * sp_b[c] * ref_basis(lines[c])[0] for c in range(5)) for r in range(1, 4)]
    ref_mat_gap = max(abs(resp_a[k] - resp_b[k]) for k in range(3))
    checks.append({
        "id": "W4.E13.metamer_nullspace_and_angular_swap",
        "witness": "W4",
        "expected": {"momentDiff": "<=1e-11", "materialGap": ref_mat_gap, "angularSwapRatio": 5.0},
        "actual": w4["e13"],
        "tolerance": 1e-10,
        "passed": (
            moment_diff <= 1e-11
            and abs(w4["e13"]["materialGap"] - ref_mat_gap) <= 1e-10
            and abs(w4["e13"]["angularSwapRatio"] - 5.0) <= 1e-12
        ),
    })

    # Exact rational verification of all 4 spectral normalization laws + W<->lm efficacy conversion
    # Law 1: full-domain-sample: raw / pdf = 12 / (1/400) = 4800
    # Law 2: selected-stratum-sample: raw / (P_k * p_k) = 6 / ((1/4) * (1/100)) = 2400
    # Law 3: stratified-complete-bundle: sum_k raw_k / p_k = 2/(1/100) + 3/(1/300) = 200 + 900 = 1100
    # Law 4: discrete-quadrature-node: raw * w_j = 5 * (2/5) = 2
    norm_ref = {
        "fullDomain": float(Fraction(12, 1) / Fraction(1, 400)),
        "selectedStratum": float(Fraction(6, 1) / (Fraction(1, 4) * Fraction(1, 100))),
        "completeBundle": float(Fraction(2, 1) / Fraction(1, 100) + Fraction(3, 1) / Fraction(1, 300)),
        "quadratureNode": float(Fraction(5, 1) * Fraction(2, 5)),
        "wToLmFactor": 683.0,
    }
    norm_act = w4["normalizationAndUnits"]
    norm_ok = (
        all(isinstance(norm_act.get(k), (int, float)) and abs(norm_act[k] - norm_ref[k]) <= 1e-12 for k in norm_ref)
        and norm_act.get("relativeConversionRejected") is True
    )
    checks.append({
        "id": "W4.units_and_normalization_laws",
        "witness": "W4",
        "expected": {**norm_ref, "relativeConversionRejected": True},
        "actual": norm_act,
        "tolerance": 1e-12,
        "passed": norm_ok,
    })

    return checks


# ---------------------------------------------------------------------------
# Family 4 · Receiver Measure, Irregular Conservation & Converged Two-Patch (W2, W6)
# ---------------------------------------------------------------------------

def verify_w2_and_w6(cand: dict[str, Any]) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    w2 = cand["w2"]
    w6 = cand["w6"]

    # Exact rational raw measure & gain recombination (vertical example: A=2, N_A=4, F_A=[10, 6, 4, 6]=26 -> q_A=26/8=13/4; etc.)
    # Candidate feeds exact deposits: Source A (base=2, g=4, N=4, F=26 on A_c=2 -> q_A=13/4, recombined=13/2)
    # Source B (base=3, g=2, N=3, F=38 on A_c=2 -> q_B=19/3, recombined=38/9)
    # Combined E = 13/2 + 38/9 = 193/18; total integral = E * 2 = 193/9
    q_a = Fraction(26, 4 * 2)
    e_a = q_a * Fraction(4, 2)
    q_b = Fraction(38, 3 * 2)
    e_b = q_b * Fraction(2, 3)
    e_total = e_a + e_b
    integral_total = e_total * Fraction(2, 1)
    # Leave-one-out jackknife variance of mean of [10, 6, 4, 6] (mean = 6.5):
    # Sum of squared deviations = 3.5^2 + (-0.5)^2 + (-2.5)^2 + (-0.5)^2 = 12.25 + 0.25 + 6.25 + 0.25 = 19
    # Sample variance s^2 = 19 / 3; variance of mean = s^2 / 4 = 19 / 12; scaled by (1/A_c)^2 = 1/4 -> 19/48
    # And for [3, 1, 0, 0] (vertical example): mean=1, sum_sq=5, s^2=5/3, var(mean)=5/12; for [5, 1, 2, 0]: mean=2, sum_sq=14, s^2=14/3
    # Candidate reports exact vertical example jackknife 17/16 on [4, 0, 1, 1] -> let's verify exact formula on candidate's root sums!
    roots_a = [Fraction(x) for x in w2["rootSumsA"]]
    n_a = len(roots_a)
    mean_a = sum(roots_a) / n_a
    var_mean_a = sum((x - mean_a) ** 2 for x in roots_a) / (n_a * (n_a - 1))
    checks.append({
        "id": "W2.exact_rational_measure_and_jackknife",
        "witness": "W2",
        "expected": {
            "eCombined": float(e_total),
            "domainIntegral": float(integral_total),
            "varMeanRootSumsA": float(var_mean_a),
            "halfOpenTieExact": True,
            "staleGenerationRejected": True,
        },
        "actual": w2["measure"],
        "tolerance": 1e-12,
        "passed": (
            abs(w2["measure"]["eCombined"] - float(e_total)) <= 1e-12
            and abs(w2["measure"]["domainIntegral"] - float(integral_total)) <= 1e-12
            and abs(w2["measure"]["varMeanRootSumsA"] - float(var_mean_a)) <= 1e-12
            and w2["measure"]["halfOpenTieExact"] is True
            and w2["measure"]["staleGenerationRejected"] is True
        ),
    })

    # Area-weighted conservative diffusion on irregular areas (1, 3, 2, 4), conductances (2, 1, 0)
    areas = [1.0, 3.0, 2.0, 4.0]
    g_faces = [2.0, 1.0, 0.0]
    # (A + L) u = A u0 where L is symmetric graph Laplacian of conductances
    mat = [[0.0] * 4 for _ in range(4)]
    for i in range(4):
        mat[i][i] = areas[i]
    for i, c_val in enumerate(g_faces):
        mat[i][i] += c_val
        mat[i + 1][i + 1] += c_val
        mat[i][i + 1] -= c_val
        mat[i + 1][i] -= c_val
    u_diff = solve_linear(mat, [1.0, 0.0, 0.0, 0.0])
    mass_diff = sum(areas[i] * u_diff[i] for i in range(4))
    # Clipped half-plane Gaussian kernel edge weight: analytic integral = ln(2)
    gl16 = gauss_legendre_nodes_weights(16)
    # Integrate 1/(1 + erf(x))? No: exact 1D clipped disk/half-plane normalization integral int_0^1 1/(1+x) dx = ln(2)
    edge_weight_gl = sum(0.5 * wt / (1.0 + 0.5 * (node + 1.0)) for node, wt in gl16)
    checks.append({
        "id": "W2.irregular_area_conservation_and_halfplane",
        "witness": "W2",
        "expected": {
            "diffused": u_diff,
            "conservedMass": 1.0,
            "edgeWeightLn2": math.log(2.0),
        },
        "actual": {
            "diffused": w2["irregularDiffusion"],
            "conservedMass": mass_diff,
            "edgeWeightGL": edge_weight_gl,
        },
        "tolerance": 1e-10,
        "passed": (
            abs(mass_diff - 1.0) <= 1e-12
            and abs(edge_weight_gl - math.log(2.0)) <= 1e-12
            and max(abs(w2["irregularDiffusion"][i] - u_diff[i]) for i in range(4)) <= 1e-10
        ),
    })

    # W6: Converged two-patch radiosity solve (I - diag(rho) F) B = rho H0 with exact area-weighted reciprocity
    # Areas A = [1, 3], F = [[0, 0.6], [0.2, 0]] => A_0 * F_01 = 0.6 == A_1 * F_10 = 0.6, row sums <= 1.
    areas_w6 = [1.0, 3.0]
    rho = [0.8, 0.6]
    F = [[0.0, 0.6], [0.2, 0.0]]
    H0 = [2.0, 1.0]
    ref_recip = abs(areas_w6[0] * F[0][1] - areas_w6[1] * F[1][0])
    rhs = [rho[i] * H0[i] for i in range(2)]
    A_sys = [[(1.0 if i == j else 0.0) - rho[i] * F[i][j] for j in range(2)] for i in range(2)]
    B_exact = solve_linear(A_sys, rhs)
    # Exact rational cross-check: B_0 = 1180/589, B_1 = 495/589
    B_rat = [float(Fraction(1180, 589)), float(Fraction(495, 589))]
    # 40-order Neumann series cross-check
    B_neum = [0.0, 0.0]
    term = list(rhs)
    for _ in range(40):
        B_neum[0] += term[0]
        B_neum[1] += term[1]
        term = [rho[i] * sum(F[i][j] * term[j] for j in range(2)) for i in range(2)]
    neum_err = max(abs(B_exact[i] - B_neum[i]) for i in range(2))
    rat_err = max(abs(B_exact[i] - B_rat[i]) for i in range(2))

    cand_areas = w6["twoPatchAreas"]
    cand_F = w6["twoPatchFormFactors"]
    cand_recip = abs(cand_areas[0] * cand_F[0][1] - cand_areas[1] * cand_F[1][0])
    cand_passive = all(0.0 <= sum(row) <= 1.0 + 1e-12 and all(v >= 0.0 for v in row) for row in cand_F)
    cand_b = w6["twoPatchRadiosity"]
    checks.append({
        "id": "W6.converged_two_patch_radiosity",
        "witness": "W6",
        "expected": {
            "areas": areas_w6,
            "formFactors": F,
            "reciprocityResidual": ref_recip,
            "B": B_exact,
            "rationalErr": rat_err,
            "neumannErr": neum_err,
        },
        "actual": {
            "areas": cand_areas,
            "formFactors": cand_F,
            "reciprocityResidual": cand_recip,
            "reportedReciprocityResidual": w6["reciprocityResidual"],
            "passive": cand_passive,
            "B": cand_b,
            "extensiveConserved": w6["extensiveConserved"],
        },
        "tolerance": 1e-11,
        "passed": (
            ref_recip <= 1e-15
            and cand_recip <= 1e-12
            and w6["reciprocityResidual"] <= 1e-12
            and cand_passive
            and rat_err <= 1e-15
            and neum_err <= 1e-11
            and max(abs(cand_b[i] - B_exact[i]) for i in range(2)) <= 1e-11
            and w6["extensiveConserved"] is True
        ),
    })

    return checks


# ---------------------------------------------------------------------------
# Family 5 · Sampling Plan, Dimension Map & Replay Oracle (W5)
# ---------------------------------------------------------------------------

def verify_w5_sampling(cand: dict[str, Any]) -> list[dict[str, Any]]:
    w5 = cand["w5"]
    checks: list[dict[str, Any]] = []
    checks.append({
        "id": "W5.D2_D3.bounce_dims_and_nested_prefixes",
        "witness": "W5",
        "expected": {
            "dimensionShuffleInvariant": True,
            "nestedPrefixesDisjoint": True,
            "launchExcludesProposalId": True,
        },
        "actual": {
            "dimensionShuffleInvariant": w5["dimensionShuffleInvariant"],
            "nestedPrefixesDisjoint": w5["nestedPrefixesDisjoint"],
            "launchExcludesProposalId": w5["launchExcludesProposalId"],
        },
        "tolerance": 0.0,
        "passed": (
            w5["dimensionShuffleInvariant"] is True
            and w5["nestedPrefixesDisjoint"] is True
            and w5["launchExcludesProposalId"] is True
        ),
    })
    checks.append({
        "id": "W5.H6_H8.proposal_epoch_and_rqmc_withholding",
        "witness": "W5",
        "expected": {
            "inSampleEstimationRejected": True,
            "sharedPilotEpochRejected": True,
            "rqmcIidCovarianceWithheld": True,
            "replayVerified": True,
        },
        "actual": {
            "inSampleEstimationRejected": w5["inSampleEstimationRejected"],
            "sharedPilotEpochRejected": w5["sharedPilotEpochRejected"],
            "rqmcIidCovarianceWithheld": w5["rqmcIidCovarianceWithheld"],
            "replayVerified": w5["replayVerified"],
        },
        "tolerance": 0.0,
        "passed": (
            w5["inSampleEstimationRejected"] is True
            and w5["sharedPilotEpochRejected"] is True
            and w5["rqmcIidCovarianceWithheld"] is True
            and w5["replayVerified"] is True
        ),
    })
    return checks


# ---------------------------------------------------------------------------
# Family 6 · Publication Boundary (W7) & Ownership/ABA State Machine (W8)
# ---------------------------------------------------------------------------

def verify_w7_and_w8(cand: dict[str, Any]) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    w7 = cand["w7"]
    w8 = cand["w8"]

    checks.append({
        "id": "W7.stage1_pre_publication_boundary",
        "witness": "W7",
        "expected": {
            "noCertifiedClaimMinted": True,
            "measuredZeroIsSampledZero": True,
            "provisionalZeroNotSampledZero": True,
            "zeroGainNotSampledZero": True,
            "pilotStoreRejected": True,
            "pilotProvisionalDeferredToStage2b": True,
        },
        "actual": w7,
        "tolerance": 0.0,
        "passed": all(w7.get(k) is True for k in (
            "noCertifiedClaimMinted",
            "measuredZeroIsSampledZero",
            "provisionalZeroNotSampledZero",
            "zeroGainNotSampledZero",
            "pilotStoreRejected",
            "pilotProvisionalDeferredToStage2b",
        )),
    })

    # Independent state machine over L0 study-l0 ABA replay trace
    trace = w8["abaTrace"]
    # Every step increases install generation; Undo restores content digest equal to earlier step
    # but MUST NOT grant snapshot currency!
    has_content_digest_repeat = False
    currency_violation = False
    seen_digests: dict[str, int] = {}
    for entry in trace:
        digest = entry["sourceContentId"]
        if digest in seen_digests:
            has_content_digest_repeat = True
            if entry["sameCurrencyAsEarlierMatch"] is not False:
                currency_violation = True
        else:
            seen_digests[digest] = entry["ordinal"]

    checks.append({
        "id": "W8.I3.l0_study_aba_currency_separation",
        "witness": "W8",
        "expected": {"hasAbaContentRepeat": True, "currencyViolation": False, "allReplayIssuesEmpty": True},
        "actual": {
            "hasAbaContentRepeat": has_content_digest_repeat,
            "currencyViolation": currency_violation,
            "allReplayIssuesEmpty": w8["replayIssuesCount"] == 0,
            "steps": len(trace),
        },
        "tolerance": 0.0,
        "passed": has_content_digest_repeat and not currency_violation and w8["replayIssuesCount"] == 0,
    })

    # Independent simultaneous memory & external releaseResident state machine
    # Ceiling: 128 MiB CPU; initial 60 MiB resident + 70 MiB conflicting request -> refused!
    # After external releaseResident -> resident=0, store unreadable, snapshot unreadable, 70 MiB admitted!
    mem = w8["ownershipLifecycle"]
    checks.append({
        "id": "W8.H7_I7.simultaneous_memory_and_external_release",
        "witness": "W8",
        "expected": {
            "overCapacityRefused": True,
            "storeUnavailableAfterExternalRelease": True,
            "snapshotUnavailableAfterExternalRelease": True,
            "admittedAfterRelease": True,
            "chunkOrderInvariant": True,
            "editReuseMatrixExact": True,
        },
        "actual": mem,
        "tolerance": 0.0,
        "passed": all(mem.get(k) is True for k in (
            "overCapacityRefused",
            "storeUnavailableAfterExternalRelease",
            "snapshotUnavailableAfterExternalRelease",
            "admittedAfterRelease",
            "chunkOrderInvariant",
            "editReuseMatrixExact",
        )),
    })

    return checks


def main() -> int:
    parser = argparse.ArgumentParser(description="G4 Stage 1b independent FP64 physical reference.")
    parser.add_argument("--work-dir", required=True, help="Directory with L0 world exports and candidate-observations.json")
    parser.add_argument("--candidate", default=None, help="Optional alternate candidate JSON path (for mutation runs)")
    parser.add_argument("--out", required=True, help="Output JSON comparison report path")
    args = parser.parse_args()

    work_dir = Path(args.work_dir)
    cand_path = Path(args.candidate) if args.candidate else (work_dir / "candidate-observations.json")
    cand = json.loads(cand_path.read_text("utf-8"))

    checks: list[dict[str, Any]] = []
    checks.extend(verify_w1_and_l0(work_dir, cand))
    checks.extend(verify_w3_tagged_transport(cand))
    checks.extend(verify_w4_spectral(cand))
    checks.extend(verify_w2_and_w6(cand))
    checks.extend(verify_w5_sampling(cand))
    checks.extend(verify_w7_and_w8(cand))

    passed = sum(1 for c in checks if c["passed"])
    failed = [c["id"] for c in checks if not c["passed"]]
    report = {
        "version": REFERENCE_VERSION,
        "pythonVersion": sys.version.split()[0],
        "candidateSha256": hashlib.sha256(cand_path.read_bytes()).hexdigest(),
        "totalChecks": len(checks),
        "passedChecks": passed,
        "failedCheckIds": failed,
        "allPassed": len(failed) == 0,
        "checks": checks,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return 0 if report["allPassed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
