#!/usr/bin/env python3
"""
The Absent Hand — Canonical 3D Orthographic Cutaway Blockout Generator (AD-12)

Reproducible deterministic reference geometry generator for spatial reconnaissance,
camera checks, and independent architectural QA. This script and its deterministic
renders (master-house-blockout-full.png, master-house-blockout-ground.png) are
reference tools only — NEVER a second canonical World (canonical coordinates are
owned by estate.svg, house.svg, construction.md, and house-plan-section.svg).

Coordinate system (metres, origin at Salon inside SW corner):
  x = east   [-20.0 .. +16.4]  (36.4 m)
  y = north  [  0.0 .. +14.4]  (14.4 m)
  z = up     [  0.0 ..  +7.2]

Usage:
  python3 blockout-generator.py --out-dir .
"""

import argparse
import math
import os
import numpy as np
from PIL import Image


class ZBufferRenderer:
    """Fast deterministic orthographic z-buffered polygon renderer (numpy + PIL only)."""

    def __init__(self, width=1344, height=756, bg=(244, 241, 232)):
        self.W = width
        self.H = height
        self.img = np.zeros((height, width, 3), dtype=np.uint8)
        self.img[:, :] = bg
        self.zbuf = np.full((height, width), -1e9, dtype=np.float32)

        az = math.radians(34.0)
        el = math.radians(31.0)
        self.rx = np.array([math.cos(az), math.sin(az), 0.0], dtype=np.float64)
        self.ry = np.array([
            -math.sin(az) * math.sin(el),
            math.cos(az) * math.sin(el),
            math.cos(el),
        ], dtype=np.float64)
        self.rz = np.array([
            math.sin(az) * math.cos(el),
            -math.cos(az) * math.cos(el),
            math.sin(el),
        ], dtype=np.float64)

        l = np.array([-0.68, -0.45, 0.58], dtype=np.float64)
        self.light_dir = l / np.linalg.norm(l)

        self.scale = 30.2
        self.cx = width * 0.505
        self.cy = height * 0.555
        self.center = np.array([-1.8, 7.2, 2.2], dtype=np.float64)

    def project(self, pts):
        p = pts - self.center
        u = p @ self.rx * self.scale + self.cx
        v = self.cy - (p @ self.ry * self.scale)
        depth = p @ self.rz
        return u, v, depth

    def draw_tri(self, p0, p1, p2, color):
        pts = np.array([p0, p1, p2], dtype=np.float64)
        e1 = pts[1] - pts[0]
        e2 = pts[2] - pts[0]
        n = np.cross(e1, e2)
        nlen = np.linalg.norm(n)
        if nlen < 1e-9:
            return
        n /= nlen
        if np.dot(n, self.rz) < 0:
            n = -n

        ndotl = max(0.0, float(np.dot(n, self.light_dir)))
        sky = 0.5 + 0.5 * max(0.0, float(n[2]))
        shade = 0.42 + 0.42 * ndotl + 0.16 * sky
        col = np.clip(np.array(color, dtype=np.float64) * shade, 0, 255).astype(np.uint8)

        u, v, d = self.project(pts)
        min_x = max(0, int(math.floor(min(u))))
        max_x = min(self.W - 1, int(math.ceil(max(u))))
        min_y = max(0, int(math.floor(min(v))))
        max_y = min(self.H - 1, int(math.ceil(max(v))))
        if min_x > max_x or min_y > max_y:
            return

        xs = np.arange(min_x, max_x + 1, dtype=np.float64) + 0.5
        ys = np.arange(min_y, max_y + 1, dtype=np.float64) + 0.5
        gx, gy = np.meshgrid(xs, ys)

        x0, y0, z0 = u[0], v[0], d[0]
        x1, y1, z1 = u[1], v[1], d[1]
        x2, y2, z2 = u[2], v[2], d[2]

        denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(denom) < 1e-9:
            return
        w0 = ((y1 - y2) * (gx - x2) + (x2 - x1) * (gy - y2)) / denom
        w1 = ((y2 - y0) * (gx - x2) + (x0 - x2) * (gy - y2)) / denom
        w2 = 1.0 - w0 - w1

        mask = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not np.any(mask):
            return

        z_interp = (w0 * z0 + w1 * z1 + w2 * z2).astype(np.float32)
        sub_z = self.zbuf[min_y:max_y + 1, min_x:max_x + 1]
        vis = mask & (z_interp > sub_z)
        if not np.any(vis):
            return

        sub_z[vis] = z_interp[vis]
        sub_img = self.img[min_y:max_y + 1, min_x:max_x + 1]
        sub_img[vis] = col

    def draw_quad(self, p0, p1, p2, p3, color):
        self.draw_tri(p0, p1, p2, color)
        self.draw_tri(p0, p2, p3, color)

    def draw_box(self, x0, x1, y0, y1, z0, z1, color, top_color=None):
        tc = top_color if top_color is not None else color
        self.draw_quad((x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1), tc)
        self.draw_quad((x0, y0, z0), (x0, y1, z0), (x1, y1, z0), (x1, y0, z0), color)
        self.draw_quad((x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1), color)
        self.draw_quad((x1, y1, z0), (x0, y1, z0), (x0, y1, z1), (x1, y1, z1), color)
        self.draw_quad((x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1), color)
        self.draw_quad((x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1), color)

    def draw_line(self, p0, p1, color=(55, 50, 44), width=1):
        pts = np.array([p0, p1], dtype=np.float64)
        u, v, d = self.project(pts)
        steps = max(2, int(math.hypot(u[1] - u[0], v[1] - v[0]) * 1.5))
        ts = np.linspace(0.0, 1.0, steps)
        us = (u[0] + ts * (u[1] - u[0])).astype(np.int32)
        vs = (v[0] + ts * (v[1] - v[0])).astype(np.int32)
        ds = (d[0] + ts * (d[1] - d[0]) + 0.04).astype(np.float32)
        for px, py, pz in zip(us, vs, ds):
            for dy in range(-width + 1, width):
                for dx in range(-width + 1, width):
                    x, y = px + dx, py + dy
                    if 0 <= x < self.W and 0 <= y < self.H:
                        if pz >= self.zbuf[y, x]:
                            self.img[y, x] = color

    def save(self, path):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        Image.fromarray(self.img).save(path)


C_LIMESTONE = (214, 206, 190)
C_PLASTER = (228, 222, 206)
C_PLASTER_COOL = (212, 214, 212)
C_SAGE = (126, 140, 120)
C_PARQUET = (176, 130, 86)
C_FLAGSTONE = (158, 162, 166)
C_STONE_DARK = (118, 122, 126)
C_WALNUT = (96, 62, 44)
C_MAHOGANY = (108, 48, 38)
C_PINE = (196, 156, 108)
C_ZINC = (132, 140, 146)
C_COPPER = (112, 144, 130)
C_IRON = (62, 66, 70)
C_GLASS = (178, 204, 212)
C_WATER = (72, 96, 114)
C_BRICK_WHITE = (224, 220, 212)
C_COGNAC = (156, 94, 58)
C_BRASS = (216, 192, 128)
C_CHALK = (232, 228, 220)
C_TERRACOTTA = (168, 100, 74)
C_FOLIAGE = (86, 116, 72)
C_WALL_CUT = (112, 106, 98)


def build_scene(mode="full"):
    """
    mode='full':   Two-storey cutaway showing roofs, 7.20 m East Hall clerestory,
                   true east-west-running north-facing sawtooth Print Loft roof,
                   +3.40 m bridge, straight dogleg stair (9 goings + 1.50 m landing,
                   320 mm View F well gap), salon, and courts.
    mode='ground': Horizontal slice at z = +2.55 m showing every 0.00 m room, doorway,
                   stair start, and furniture footprint unobstructed.
    """
    r = ZBufferRenderer(1344, 756)
    z_cap = 2.55 if mode == "ground" else 99.0

    def wall(x0, x1, y0, y1, z0, z1, col=C_LIMESTONE):
        zt = min(z1, z_cap)
        if zt <= z0:
            return
        r.draw_box(x0, x1, y0, y1, z0, zt, col, top_color=C_WALL_CUT if zt < z1 or mode == "ground" else col)

    # 1. Ground plinth & floors (36.4 x 14.4 m)
    r.draw_box(-20.0, 16.4, 0.0, 14.4, -0.35, 0.0, (172, 166, 156), top_color=C_FLAGSTONE)
    r.draw_box(0.0, 6.4, 0.0, 6.0, 0.0, 0.03, C_PARQUET)
    r.draw_box(0.0, 6.4, 6.0, 8.4, 0.0, 0.03, (186, 182, 174))
    r.draw_box(6.4, 16.4, 0.0, 8.4, 0.0, 0.03, (176, 174, 168))
    r.draw_box(0.0, 16.4, 8.4, 14.4, 0.0, 0.03, (148, 150, 152))

    # 2. Perimeter party walls & SW braced service gate at x = -6.0 (canonical E3 ray plane)
    wall(-20.0, -6.0, 14.05, 14.4, 0.0, 3.20, C_LIMESTONE)
    wall(-6.0, 10.4, 14.05, 14.4, 0.0, 5.90, C_LIMESTONE)
    wall(10.4, 16.4, 14.05, 14.4, 0.0, 5.20, C_LIMESTONE)
    wall(16.05, 16.4, 0.0, 14.4, 0.0, 5.20, C_LIMESTONE)
    # South low perimeter wall (cut low along foreground for cutaway clarity)
    wall(-20.0, 0.0, 0.0, 0.35, 0.0, 1.35, C_LIMESTONE)
    wall(0.0, 16.4, 0.0, 0.35, 0.0, 0.90, C_LIMESTONE)
    wall(-20.0, -19.65, 0.0, 6.0, 0.0, 1.35, C_LIMESTONE)
    # Canonical SW braced service gate on west court boundary x = -6.0, y = 0.22..1.62 (controls.mjs)
    r.draw_box(-6.08, -5.92, 0.22, 1.62, 0.05, 2.05 if mode == "full" else 1.85, C_WALNUT)

    # 3. Salon (x 0..6.4, y 0..6.0) & Entry Gallery (x 0..6.4, y 6.0..8.4)
    wall(-0.35, 0.0, 0.0, 1.20, 0.0, 4.20, C_LIMESTONE)
    wall(-0.35, 0.0, 4.40, 6.00, 0.0, 4.20, C_LIMESTONE)
    wall(-0.35, 0.0, 1.20, 4.40, 0.0, 0.22, C_LIMESTONE)
    if mode == "full":
        wall(-0.35, 0.0, 1.20, 4.40, 3.60, 4.20, C_LIMESTONE)
        wall(-0.35, 0.0, 1.20, 1.70, 2.65, 3.60, C_LIMESTONE)
        wall(-0.35, 0.0, 3.90, 4.40, 2.65, 3.60, C_LIMESTONE)

    wall(0.0, 2.0, 5.85, 6.05, 0.0, 4.20, C_PLASTER)
    wall(4.0, 6.4, 5.85, 6.05, 0.0, 4.20, C_PLASTER)
    if mode == "full":
        wall(2.0, 4.0, 5.85, 6.05, 2.60, 4.20, C_PLASTER)
    r.draw_box(0.0, 2.0, 5.82, 5.86, 0.03, 0.96, C_SAGE)
    r.draw_box(4.0, 6.4, 5.82, 5.86, 0.03, 0.96, C_SAGE)

    wall(6.25, 6.50, 0.0, 3.60, 0.0, 4.20, C_PLASTER)
    wall(6.25, 6.50, 4.80, 6.00, 0.0, 4.20, C_PLASTER)
    if mode == "full":
        wall(6.25, 6.50, 3.60, 4.80, 2.40, 4.20, C_PLASTER)
    r.draw_box(6.22, 6.26, 0.35, 3.60, 0.03, 0.96, C_SAGE)
    r.draw_box(6.22, 6.26, 4.80, 5.85, 0.03, 0.96, C_SAGE)

    # Salon furniture (mature house)
    r.draw_box(2.35, 3.75, 1.95, 3.65, 0.72, 0.98, C_MAHOGANY)
    r.draw_box(2.45, 3.65, 3.55, 3.78, 0.72, 0.78, (240, 238, 230))
    r.draw_quad((2.35, 1.95, 0.98), (3.75, 1.95, 1.55), (3.75, 3.55, 1.55), (2.35, 3.55, 0.98), C_MAHOGANY)
    for lx, ly in [(2.45, 2.1), (3.65, 2.1), (3.05, 3.55)]:
        r.draw_box(lx - 0.06, lx + 0.06, ly - 0.06, ly + 0.06, 0.03, 0.72, C_MAHOGANY)
    r.draw_box(2.85, 3.25, 4.10, 4.50, 0.42, 0.46, C_WALNUT)
    r.draw_box(2.92, 3.18, 4.17, 4.43, 0.03, 0.42, C_WALNUT)
    r.draw_box(4.55, 5.55, 4.90, 5.40, 0.03, 0.88, C_WALNUT)
    r.draw_box(4.60, 5.50, 4.94, 5.36, 0.88, 0.93, (112, 42, 56))
    r.draw_box(0.55, 1.25, 1.65, 2.55, 0.76, 0.80, C_WALNUT)
    r.draw_box(0.65, 1.15, 1.75, 2.45, 0.03, 0.76, C_WALNUT)
    r.draw_box(4.95, 5.75, 1.05, 1.85, 0.03, 0.42, C_COGNAC)
    r.draw_box(5.55, 5.78, 1.05, 1.85, 0.42, 0.85, C_COGNAC)
    r.draw_box(4.30, 4.75, 1.25, 1.70, 0.03, 0.56, C_WALNUT)
    r.draw_box(1.20, 2.80, 7.75, 8.15, 0.03, 0.45, C_WALNUT)

    # 4. East Hall (7.20 m) & Stair House (5.20 m)
    wall(0.0, 3.6, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    wall(4.8, 7.6, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    wall(8.8, 11.4, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    wall(12.6, 16.4, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    if mode == "full":
        wall(3.6, 4.8, 8.20, 8.50, 2.40, 3.40, C_LIMESTONE)
        wall(7.6, 8.8, 8.20, 8.50, 2.40, 3.40, C_LIMESTONE)
        wall(11.4, 12.6, 8.20, 8.50, 2.40, 3.40, C_LIMESTONE)
        wall(6.4, 10.4, 8.20, 8.50, 3.40, 7.20, C_LIMESTONE)

    # Canonical east 10.4 dividing wall (solid south run + ground portal y 6.20..7.60 + upper bridge portal)
    # Note: View F's 320 mm slit is the stair well gap (x 12.80..13.12), NOT an extra slot in this wall.
    div_h = 3.55 if mode == "full" else 2.55
    wall(10.25, 10.55, 0.0, 6.20, 0.0, div_h, C_PLASTER_COOL)
    wall(10.25, 10.55, 7.60, 8.40, 0.0, 5.20 if mode == "full" else 2.55, C_PLASTER_COOL)
    if mode == "full":
        # High 7.20 m East Hall east clerestory stepping 2.0 m above the 5.20 m Stair House roof
        wall(10.25, 10.55, 0.35, 8.20, 5.20, 5.55, C_LIMESTONE)
        r.draw_box(10.34, 10.46, 0.60, 8.00, 5.55, 6.75, C_GLASS)
        for my in [1.8, 3.2, 4.6, 6.0, 7.4]:
            r.draw_box(10.32, 10.48, my - 0.04, my + 0.04, 5.55, 6.75, C_IRON)
        wall(10.25, 10.55, 0.35, 8.20, 6.75, 7.20, C_LIMESTONE)
        r.draw_box(6.4, 10.55, 6.80, 8.50, 7.05, 7.25, C_ZINC)

        r.draw_box(6.4, 10.4, 6.25, 7.85, 3.16, 3.40, C_WALNUT, top_color=C_PINE)
        r.draw_box(6.4, 10.4, 6.24, 6.32, 3.40, 4.30, C_WALNUT)
        r.draw_box(6.4, 10.4, 6.22, 6.34, 4.30, 4.36, C_BRASS)
        r.draw_box(4.8, 6.4, 6.25, 8.40, 3.16, 3.40, C_WALNUT, top_color=C_PINE)
    r.draw_box(9.45, 9.85, 0.85, 1.25, 0.03, 0.55, C_TERRACOTTA)

    # Exact canonical straight dogleg stair (construction.md & controls.mjs):
    # m = 10 rises of 0.17 m, 9 goings of 0.28 m = 2.52 m (y 3.68..6.20),
    # half-landing d = 1.50 m (y 2.18..3.68) => total 4.02 m exact.
    # Flight width w = 1.40 m (x 11.40..12.80 and 13.12..14.52), well gap = 0.32 m (x 12.80..13.12) => 3.12 m exact.
    rise, going = 0.17, 0.28
    for i in range(9):
        y_n = 6.20 - i * going
        y_s = y_n - going
        z_top = (i + 1) * rise
        r.draw_box(11.40, 12.80, y_s, y_n, max(0.0, z_top - 0.24), z_top, C_PLASTER_COOL, top_color=C_PINE)
    # 10th riser meets +1.70 m half-landing at y = 3.68
    r.draw_box(11.40, 14.52, 2.18, 3.68, 1.46, 1.70, C_PLASTER_COOL, top_color=C_PINE)
    for i in range(9):
        y_s = 3.68 + i * going
        y_n = y_s + going
        z_top = 1.70 + (i + 1) * rise
        if z_top > z_cap + 0.15:
            break
        r.draw_box(13.12, 14.52, y_s, y_n, z_top - 0.24, min(z_top, z_cap), C_PLASTER_COOL, top_color=C_PINE)
    if mode == "full":
        # Upper east landing (+3.40 m) connecting stair top to bridge & upper east return over Packing Room
        r.draw_box(10.55, 14.52, 6.20, 7.85, 3.16, 3.40, C_PLASTER_COOL, top_color=C_PINE)
        r.draw_box(10.55, 16.05, 8.40, 14.05, 3.16, 3.40, C_PLASTER_COOL, top_color=C_PINE)
        r.draw_box(12.76, 12.82, 3.68, 6.20, 1.70, 2.55, C_WALNUT)
        r.draw_box(13.10, 13.16, 3.68, 6.20, 2.60, 4.25, C_WALNUT)
        # Stair House roof band at z = 5.20 m stepping clearly below East Hall 7.20 m
        r.draw_box(10.55, 16.4, 6.80, 8.40, 5.05, 5.25, C_ZINC)
    r.draw_box(13.18, 13.62, 7.38, 7.82, 0.03, 0.92, C_WALNUT)

    # 5. North Range (strictly 2 storeys: H at 0.00 m, G at +3.40 m)
    wall(-0.25, 0.0, 8.4, 14.4, 0.0, 3.40 if mode == "full" else 2.55, C_LIMESTONE)
    wall(10.25, 10.55, 8.4, 14.4, 0.0, 5.90 if mode == "full" else 2.55, C_LIMESTONE)
    r.draw_box(3.2, 6.2, 10.6, 11.7, 0.03, 0.86, C_STONE_DARK)
    r.draw_box(4.2, 5.0, 10.85, 11.45, 0.86, 1.00, C_PINE)
    r.draw_box(4.3, 4.9, 10.95, 11.35, 1.00, 1.05, C_CHALK)
    r.draw_box(9.4, 10.2, 9.6, 13.4, 0.03, 2.15, C_PINE)

    if mode == "full":
        r.draw_box(-6.0, 10.4, 8.4, 14.4, 3.16, 3.40, C_LIMESTONE, top_color=C_PINE)
        wall(-6.0, -5.65, 8.4, 14.4, 3.40, 5.90, C_LIMESTONE)
        r.draw_box(-3.6, 1.6, 12.2, 13.4, 3.40, 4.22, C_PINE)
        r.draw_box(-2.4, -0.8, 12.4, 13.2, 4.22, 4.26, (246, 244, 236))
        r.draw_box(3.2, 7.4, 8.75, 9.65, 3.40, 4.20, C_WALNUT)
        r.draw_box(4.2, 5.5, 8.90, 9.40, 4.20, 4.34, (238, 236, 228))
        r.draw_box(6.0, 6.7, 8.95, 9.45, 4.20, 4.52, C_PINE)

        # TRUE NORTH-FACING SAWTOOTH ROOF (AD-12 fix):
        # Ridges and north-facing glazing run EAST-WEST (x = -6.0..+10.4);
        # 2 parallel bays repeat NORTH-SOUTH (3.00 m each: y 8.4..11.4 cutaway, y 11.4..14.15 shown intact).
        # Sloped south-facing standing-seam dull zinc plane rises from y=11.4 (eave 5.65 m) to y=14.05 (ridge 6.75 m),
        # with vertical north-facing clerestory glazing along y=14.05 and 2.8 m structural bay mullions!
        z_eave, z_ridge = 5.65, 6.75
        y_s, y_n = 11.40, 14.05
        # Sloped south-facing standing-seam zinc roof plane (continuous east-west, zero terraces!)
        r.draw_quad((-5.85, y_s, z_eave), (10.30, y_s, z_eave), (10.30, y_n, z_ridge), (-5.85, y_n, z_ridge), C_ZINC)
        # Vertical north-facing glazed clerestory drop along y = y_n (facing true geographic north)
        r.draw_quad((-5.85, y_n, z_eave), (10.30, y_n, z_eave), (10.30, y_n, z_ridge), (-5.85, y_n, z_ridge), C_GLASS)
        # End triangular sawtooth cheeks at west (x=-5.85) and east (x=10.30)
        r.draw_tri((-5.85, y_s, z_eave), (-5.85, y_n, z_eave), (-5.85, y_n, z_ridge), C_LIMESTONE)
        r.draw_tri((10.30, y_s, z_eave), (10.30, y_n, z_eave), (10.30, y_n, z_ridge), C_LIMESTONE)
        # Canonical ~2.8 m east-west structural bay rhythm (6 bays across 16.4 m) shown as standing-seam ribs
        for k in range(7):
            rx = -5.85 + k * (16.15 / 6.0)
            r.draw_line((rx, y_s, z_eave), (rx, y_n, z_ridge), (72, 78, 84), width=1)
        r.draw_line((-5.85, y_n, z_ridge), (10.30, y_n, z_ridge), (64, 70, 76), width=2)

    # 6. North Arcade & lean zinc E canopy
    for px in [-5.85, -3.90, -1.95]:
        wall(px - 0.18, px + 0.18, 5.82, 6.18, 0.0, 3.10, C_LIMESTONE)
    wall(-4.04, -3.76, 3.12, 3.40, 0.0, 2.60, C_LIMESTONE)
    r.draw_box(-2.8, -2.3, 6.8, 7.3, 0.03, 0.78, C_WALNUT)
    if mode == "full":
        r.draw_box(-6.0, 0.0, 5.85, 8.40, 3.10, 3.35, C_ZINC)
        wall(-6.0, 0.0, 5.82, 6.00, 3.10, 3.55, C_LIMESTONE)
        r.draw_box(-6.0, -3.80, 2.40, 5.85, 2.55, 2.72, C_ZINC)
        for sy in [2.9, 3.5, 4.1, 4.7, 5.3]:
            r.draw_line((-6.0, sy, 2.74), (-3.80, sy, 2.74), (82, 88, 94), width=1)

    r.draw_box(-2.90, -2.74, 4.22, 4.38, 0.0, 1.45, C_WALNUT)
    r.draw_box(-3.35, -2.25, 3.75, 4.85, 1.45, 2.55 if mode == "ground" else 2.85, C_FOLIAGE)

    # 7. Water Court — true 5.0 x 2.0 x 0.16 m (2.5:1) cistern with SINGLE submerged west step
    r.draw_box(-12.75, -7.25, 8.95, 9.20, 0.0, 0.42, C_LIMESTONE)
    r.draw_box(-12.75, -7.25, 11.20, 11.45, 0.0, 0.42, C_LIMESTONE)
    r.draw_box(-12.75, -12.50, 9.20, 11.20, 0.0, 0.42, C_LIMESTONE)
    r.draw_box(-7.50, -7.25, 9.20, 11.20, 0.0, 0.42, C_LIMESTONE)
    r.draw_box(-12.50, -7.50, 9.20, 11.20, 0.0, 0.34, C_WATER)
    # Single flat submerged west step (x -12.50..-11.85, 60 mm below water surface) — zero extra steps
    r.draw_box(-12.50, -11.85, 9.20, 11.20, 0.34, 0.355, (104, 124, 138))
    wall(-6.20, -5.90, 8.40, 14.05, 0.0, 3.30, C_LIMESTONE)
    if mode == "full":
        r.draw_quad((-6.0, 8.8, 3.15), (-7.70, 8.8, 2.65), (-7.70, 11.6, 2.65), (-6.0, 11.6, 3.15), C_ZINC)
        r.draw_box(-7.76, -7.64, 8.8, 11.6, 2.60, 2.68, C_COPPER)

    # 8. Winter Garden
    r.draw_box(-20.0, -14.0, 13.75, 14.10, 0.0, 0.75, C_BRICK_WHITE)
    r.draw_box(-20.0, -19.65, 6.0, 14.10, 0.0, 0.75, C_BRICK_WHITE)
    r.draw_box(-20.0, -14.0, 6.0, 6.35, 0.0, 0.75, C_BRICK_WHITE)
    r.draw_box(-14.30, -14.0, 8.2, 14.10, 0.0, 0.75, C_BRICK_WHITE)
    r.draw_box(-19.2, -15.6, 12.2, 13.3, 0.03, 0.85, C_PINE)
    for tx in [-18.6, -17.6, -16.6]:
        r.draw_box(tx - 0.14, tx + 0.14, 12.55, 12.85, 0.85, 1.10, C_TERRACOTTA)
    r.draw_box(-15.2, -14.85, 6.75, 7.10, 0.03, 0.38, C_TERRACOTTA)

    if mode == "full":
        eave, ridge, y_mid = 2.65, 4.40, 10.05
        for gx in [-19.8, -18.35, -16.9, -15.45, -14.15]:
            r.draw_line((gx, 6.18, 0.75), (gx, 6.18, eave), C_IRON, width=1)
            r.draw_line((gx, 6.18, eave), (gx, y_mid, ridge), C_IRON, width=1)
            r.draw_line((gx, 13.92, eave), (gx, y_mid, ridge), C_IRON, width=1)
        r.draw_line((-19.8, y_mid, ridge), (-14.15, y_mid, ridge), C_IRON, width=2)
        r.draw_line((-19.8, 6.18, eave), (-14.15, 6.18, eave), C_IRON, width=2)
        r.draw_line((-19.8, 13.92, eave), (-14.15, 13.92, eave), C_IRON, width=2)
        r.draw_line((-14.15, 6.18, eave), (-14.15, y_mid, ridge), C_IRON, width=2)
        r.draw_line((-14.15, 13.92, eave), (-14.15, y_mid, ridge), C_IRON, width=2)
        r.draw_line((-19.8, 6.18, eave), (-19.8, y_mid, ridge), C_IRON, width=2)
        r.draw_line((-19.8, 13.92, eave), (-19.8, y_mid, ridge), C_IRON, width=2)
        r.draw_quad((-19.8, y_mid, ridge), (-14.15, y_mid, ridge), (-14.15, 13.92, eave), (-19.8, 13.92, eave), C_GLASS)

    return r


def main():
    parser = argparse.ArgumentParser(description="Generate canonical 3D orthographic cutaway blockouts.")
    parser.add_argument("--out-dir", default=".", help="Directory to write deterministic blockout PNGs")
    args = parser.parse_args()

    full_path = os.path.join(args.out_dir, "master-house-blockout-full.png")
    ground_path = os.path.join(args.out_dir, "master-house-blockout-ground.png")

    build_scene("full").save(full_path)
    print(f"Wrote {full_path}")
    build_scene("ground").save(ground_path)
    print(f"Wrote {ground_path}")


if __name__ == "__main__":
    main()
