#!/usr/bin/env python3
"""
The Absent Hand — Canonical 3D Orthographic Cutaway & Architectural Illustration Generator (AD-12)

Reproducible deterministic 3D renderer for both:
  1. Clean geometric blockouts (master-house-blockout-full.png, master-house-blockout-ground.png)
  2. Polished architectural cutaway plates (with shadow mapping, procedural materials,
     architectural ink linework, contact AO, and warm parchment plate framing)

Both 'full' and 'ground' modes share the EXACT same canonical coordinates, 3D geometry
proxies, and orthographic camera convention so their correspondence is 1-to-1 unambiguous.

Canonical coordinates remain owned by estate.svg, house.svg, construction.md, controls.mjs,
and house-plan-section.svg. This script is a reference/QA visualization tool only — NEVER a
second canonical World.

Coordinate system (metres, origin at Salon inside SW corner):
  x = east   [-20.0 .. +16.4]  (36.4 m)
  y = north  [  0.0 .. +14.4]  (14.4 m)
  z = up     [  0.0 ..  +7.2]

Usage:
  python3 -B blockout-generator.py --out-dir .
  python3 -B blockout-generator.py --out-dir . --emit-plates
"""

import argparse
import math
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter


# ---------------------------------------------------------------------------
# Color Palette (aligned with AD-11 / materials.md warm-cool mineral register)
# ---------------------------------------------------------------------------
C_BG_PARCHMENT = (246, 240, 226)
C_LIMESTONE = (234, 223, 200)
C_PLASTER = (244, 237, 220)
C_PLASTER_COOL = (228, 226, 218)
C_SAGE = (128, 148, 124)
C_PARQUET = (196, 148, 94)
C_FLAGSTONE = (186, 188, 186)
C_STONE_FLOOR = (212, 205, 190)
C_STONE_DARK = (132, 136, 140)
C_WALNUT = (102, 66, 46)
C_MAHOGANY = (114, 52, 40)
C_PINE = (206, 168, 118)
C_ZINC = (146, 156, 164)
C_COPPER = (112, 150, 134)
C_IRON = (62, 68, 72)
C_GLASS = (186, 212, 220)
C_WATER = (68, 96, 114)
C_WATER_STEP = (106, 134, 148)
C_BRICK_WHITE = (232, 228, 218)
C_COGNAC = (164, 98, 58)
C_BRASS = (220, 194, 126)
C_CHALK = (238, 234, 226)
C_TERRACOTTA = (176, 102, 72)
C_FOLIAGE = (98, 126, 78)
C_FOLIAGE_LIGHT = (122, 148, 96)
C_WALL_CUT = (214, 204, 186)
C_VELVET = (118, 46, 62)
C_PAPER = (248, 245, 236)
C_INK = (58, 49, 41)


# ---------------------------------------------------------------------------
# Orthographic Shadow Map + Supersampled Z-Buffer Architectural Renderer
# ---------------------------------------------------------------------------
class ShadowMap:
    """Orthographic depth buffer from the late-afternoon SW sun direction."""

    def __init__(self, light_dir, size=1024):
        self.size = size
        self.zbuf = np.full((size, size), -1e9, dtype=np.float32)
        self.lz = light_dir / np.linalg.norm(light_dir)
        up = np.array([0.0, 0.0, 1.0], dtype=np.float64)
        self.lx = np.cross(up, self.lz)
        self.lx /= np.linalg.norm(self.lx)
        self.ly = np.cross(self.lz, self.lx)
        self.center = np.array([-1.8, 7.2, 2.2], dtype=np.float64)
        self.scale = size / 44.0
        self.half = size * 0.5

    def project(self, pts):
        p = pts - self.center
        u = p @ self.lx * self.scale + self.half
        v = self.half - (p @ self.ly * self.scale)
        d = p @ self.lz
        return u, v, d

    def raster_tri(self, p0, p1, p2):
        pts = np.array([p0, p1, p2], dtype=np.float64)
        u, v, d = self.project(pts)
        min_x = max(0, int(math.floor(min(u))))
        max_x = min(self.size - 1, int(math.ceil(max(u))))
        min_y = max(0, int(math.floor(min(v))))
        max_y = min(self.size - 1, int(math.ceil(max(v))))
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
        zi = (w0 * z0 + w1 * z1 + w2 * z2).astype(np.float32)
        sub = self.zbuf[min_y:max_y + 1, min_x:max_x + 1]
        vis = mask & (zi > sub)
        if np.any(vis):
            sub[vis] = zi[vis]

    def sample_lit(self, wx, wy, wz, bias=0.11):
        """Return soft 5-tap visibility factor in [0, 1] for world points."""
        px = wx - self.center[0]
        py = wy - self.center[1]
        pz = wz - self.center[2]
        u = px * self.lx[0] + py * self.lx[1] + pz * self.lx[2]
        v = px * self.ly[0] + py * self.ly[1] + pz * self.ly[2]
        d = px * self.lz[0] + py * self.lz[1] + pz * self.lz[2]
        iu = np.rint(u * self.scale + self.half).astype(np.int32)
        iv = np.rint(self.half - v * self.scale).astype(np.int32)
        s = self.size - 1
        acc = np.zeros_like(d, dtype=np.float32)
        for du, dv in ((0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)):
            cu = np.clip(iu + du, 0, s)
            cv = np.clip(iv + dv, 0, s)
            acc += (d + bias >= self.zbuf[cv, cu]).astype(np.float32)
        return acc * 0.2


class ArchitecturalRenderer:
    """Deterministic 2x-supersampled orthographic z-buffer renderer with procedural
    materials, cast shadows, contact AO, and crisp architectural ink outlines."""

    def __init__(self, width=1280, height=720, ss=2, bg=C_BG_PARCHMENT):
        self.out_W = width
        self.out_H = height
        self.ss = ss
        self.W = width * ss
        self.H = height * ss
        self.bg = np.array(bg, dtype=np.float32)
        self.img = np.zeros((self.H, self.W, 3), dtype=np.float32)
        self.img[:, :] = self.bg
        self.zbuf = np.full((self.H, self.W), -1e9, dtype=np.float32)
        self.nbuf = np.zeros((self.H, self.W, 3), dtype=np.float32)
        self.idbuf = np.zeros((self.H, self.W), dtype=np.int32)

        # Canonical camera convention shared identically by 'full' and 'ground' modes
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

        # Late-afternoon SW sun (consistent with AD-11 / M1 clear afternoon azimuth)
        l = np.array([-0.68, -0.45, 0.58], dtype=np.float64)
        self.light_dir = l / np.linalg.norm(l)

        # Scale proportional to output width so 1280x720 matches original 1344x756 framing
        self.scale = 30.2 * (self.W / 1344.0)
        self.cx = self.W * 0.505
        self.cy = self.H * 0.555
        self.center = np.array([-1.8, 7.2, 2.2], dtype=np.float64)

        self.tris = []       # opaque triangles: (p0, p1, p2, color, mat, oid, cast_shadow)
        self.glass_tris = [] # translucent glass triangles drawn after opaque pass
        self.lines = []      # crisp 3D ink lines: (p0, p1, color, width)
        self._next_oid = 1

    def new_oid(self):
        self._next_oid += 1
        return self._next_oid

    def project(self, pts):
        p = pts - self.center
        u = p @ self.rx * self.scale + self.cx
        v = self.cy - (p @ self.ry * self.scale)
        depth = p @ self.rz
        return u, v, depth

    def add_tri(self, p0, p1, p2, color, mat="plain", oid=None, cast_shadow=True, alpha=1.0):
        if oid is None:
            oid = self.new_oid()
        if alpha < 0.99:
            self.glass_tris.append((p0, p1, p2, color, alpha, oid))
        else:
            self.tris.append((p0, p1, p2, color, mat, oid, cast_shadow))

    def add_quad(self, p0, p1, p2, p3, color, mat="plain", oid=None, cast_shadow=True, alpha=1.0):
        if oid is None:
            oid = self.new_oid()
        self.add_tri(p0, p1, p2, color, mat, oid, cast_shadow, alpha)
        self.add_tri(p0, p2, p3, color, mat, oid, cast_shadow, alpha)

    def add_box(self, x0, x1, y0, y1, z0, z1, color, top_color=None,
                mat="plain", top_mat=None, oid=None, cast_shadow=True):
        if oid is None:
            oid = self.new_oid()
        tc = top_color if top_color is not None else color
        tm = top_mat if top_mat is not None else mat
        self.add_quad((x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1), tc, tm, oid, cast_shadow)
        self.add_quad((x0, y0, z0), (x0, y1, z0), (x1, y1, z0), (x1, y0, z0), color, mat, oid, cast_shadow)
        self.add_quad((x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1), color, mat, oid, cast_shadow)
        self.add_quad((x1, y1, z0), (x0, y1, z0), (x0, y1, z1), (x1, y1, z1), color, mat, oid, cast_shadow)
        self.add_quad((x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1), color, mat, oid, cast_shadow)
        self.add_quad((x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1), color, mat, oid, cast_shadow)

    def add_cyl(self, cx, cy, z0, z1, radius, color, sides=12, mat="plain", oid=None, cast_shadow=True):
        if oid is None:
            oid = self.new_oid()
        ang = np.linspace(0, 2 * math.pi, sides, endpoint=False)
        xs = cx + radius * np.cos(ang)
        ys = cy + radius * np.sin(ang)
        for i in range(sides):
            j = (i + 1) % sides
            self.add_quad((xs[i], ys[i], z0), (xs[j], ys[j], z0),
                          (xs[j], ys[j], z1), (xs[i], ys[i], z1), color, mat, oid, cast_shadow)
            self.add_tri((cx, cy, z1), (xs[i], ys[i], z1), (xs[j], ys[j], z1), color, mat, oid, cast_shadow)

    def add_line(self, p0, p1, color=C_INK, width=1):
        self.lines.append((p0, p1, color, width))

    def _shade_material(self, base_col, mat, wx, wy, wz, normal):
        """Vectorized procedural architectural textures in world coordinates."""
        n = wx.shape[0]
        c = np.broadcast_to(np.array(base_col, dtype=np.float32), (n, 3)).copy()

        if mat == "parquet":
            # Honey-oak herringbone field + 90 mm straight oak border + 4 mm walnut fillet
            in_border = (wx < 0.14) | (wx > 6.22) | (wy < 0.42) | (wy > 5.76)
            in_fillet = ((wx >= 0.14) & (wx < 0.19)) | ((wx <= 6.22) & (wx > 6.17)) | \
                        ((wy >= 0.42) & (wy < 0.47)) | ((wy <= 5.76) & (wy > 5.71))
            # Rotated 45 deg herringbone cells
            u = (wx + wy) * 2.2
            v = (wx - wy) * 2.2
            iu = np.floor(u).astype(np.int32)
            iv = np.floor(v).astype(np.int32)
            parity = (iu + iv) & 1
            grain = np.where(parity == 0, np.sin(u * 14.0), np.sin(v * 14.0))
            tone = 1.0 + np.where(parity == 0, 0.045, -0.045) + 0.025 * grain
            # Subtle seam lines between boards
            fu = u - iu
            fv = v - iv
            seam = (fu < 0.06) | (fv < 0.06)
            tone = np.where(seam, tone * 0.88, tone)
            c *= tone[:, None]
            c[in_border] = np.array([178, 132, 84], dtype=np.float32)
            c[in_fillet] = np.array([82, 52, 36], dtype=np.float32)

        elif mat == "flagstone":
            # Staggered blue-grey court flagstones with pale matte lime mortar joints
            row = np.floor(wy / 0.62).astype(np.int32)
            x_off = wx + (row & 1) * 0.42
            col_i = np.floor(x_off / 0.86).astype(np.int32)
            fx = (x_off / 0.86) - col_i
            fy = (wy / 0.62) - row
            h = np.sin(col_i * 12.9898 + row * 78.233) * 43758.5453
            h = h - np.floor(h)
            tone = 0.93 + 0.13 * h
            mortar = (fx < 0.045) | (fy < 0.055)
            c *= tone[:, None]
            c[mortar] = np.array([204, 199, 188], dtype=np.float32)

        elif mat == "stone_floor":
            # Interior honed pale limestone flags (Entry Gallery / East Hall)
            row = np.floor(wy / 0.72).astype(np.int32)
            col_i = np.floor(wx / 0.72).astype(np.int32)
            fx = (wx / 0.72) - col_i
            fy = (wy / 0.72) - row
            h = np.sin(col_i * 19.1 + row * 41.7) * 9137.3
            h = h - np.floor(h)
            c *= (0.96 + 0.07 * h)[:, None]
            joint = (fx < 0.03) | (fy < 0.03)
            c[joint] *= 0.88

        elif mat == "limestone":
            # Subtle horizontal ashlar stone courses & soft watercolor wash
            if abs(normal[2]) < 0.5:
                course = np.floor(wz / 0.44).astype(np.int32)
                along = wx if abs(normal[1]) > abs(normal[0]) else wy
                block = np.floor((along + (course & 1) * 0.45) / 0.92).astype(np.int32)
                fz = (wz / 0.44) - course
                fa = ((along + (course & 1) * 0.45) / 0.92) - block
                h = np.sin(block * 17.3 + course * 53.1) * 14231.7
                h = h - np.floor(h)
                c *= (0.95 + 0.09 * h)[:, None]
                joint = (fz < 0.045) | (fa < 0.028)
                c[joint] *= 0.90
            else:
                wash = 0.97 + 0.05 * np.sin(wx * 1.4 + wy * 1.1)
                c *= wash[:, None]

        elif mat == "plaster":
            # Quiet warm limewash variation
            wash = 0.975 + 0.035 * np.sin(wx * 1.7 + wz * 2.1) * np.cos(wy * 1.5 - wz * 1.2)
            c *= wash[:, None]

        elif mat == "sage":
            # Flat-panelled satin sage dado with recessed panel frames
            along = wx if abs(normal[1]) > abs(normal[0]) else wy
            bay = along - np.floor(along / 0.95) * 0.95
            in_panel = (bay > 0.14) & (bay < 0.81) & (wz > 0.22) & (wz < 0.80)
            frame = ((bay > 0.11) & (bay <= 0.14) | (bay >= 0.81) & (bay < 0.84) |
                     (wz > 0.19) & (wz <= 0.22) | (wz >= 0.80) & (wz < 0.83)) & \
                    (bay > 0.11) & (bay < 0.84) & (wz > 0.19) & (wz < 0.83)
            c[in_panel] *= 0.94
            c[frame] *= 0.82

        elif mat == "pine":
            # Oiled pine floorboards (Print Loft, Bridge, Stair Treads)
            plank = np.floor(wy / 0.20).astype(np.int32)
            fp = (wy / 0.20) - plank
            h = np.sin(plank * 23.7 + np.floor(wx * 0.5) * 7.1) * 4211.3
            h = h - np.floor(h)
            c *= (0.95 + 0.09 * h)[:, None]
            seam = fp < 0.07
            c[seam] *= 0.87

        elif mat == "zinc":
            # Standing-seam weathered zinc ribs at 500 mm pitch
            rib = np.abs(((wx * 2.0) % 1.0) - 0.5)
            seam = rib < 0.055
            wash = 0.95 + 0.08 * np.sin(wx * 0.9 + wy * 1.3)
            c *= wash[:, None]
            c[seam] *= 0.76

        elif mat == "water":
            # Dark slate shallow cistern water + delicate concentric ripple at copper spout (-7.78, 10.20)
            dist = np.hypot(wx - (-7.85), wy - 10.20)
            ring = np.exp(-dist * 1.35) * np.cos(dist * 24.0)
            # Subtle sky/reflection gradient
            grad = 0.90 + 0.14 * np.clip((wy - 9.2) / 2.0, 0.0, 1.0)
            c *= grad[:, None]
            ripple_hi = np.clip(ring, 0.0, 1.0)
            c += ripple_hi[:, None] * np.array([58, 66, 70], dtype=np.float32)

        elif mat == "water_step":
            # Strictly ONE flat submerged west limestone step (60 mm below water surface)
            grad = 0.96 + 0.06 * np.clip((wx - (-12.50)) / 0.65, 0.0, 1.0)
            c *= grad[:, None]
            # Crisp submerged east edge of the single step at x = -11.85
            edge = np.abs(wx - (-11.85)) < 0.045
            c[edge] *= 0.82

        elif mat == "foliage":
            noise = np.sin(wx * 13.0 + wy * 17.0 + wz * 11.0) * np.cos(wx * 9.0 - wy * 15.0)
            c *= (0.90 + 0.18 * noise)[:, None]

        return c

    def render(self, use_shadows=True, ink_edges=True, parchment_frame=False):
        # 1. Build shadow map from opaque shadow-casting triangles
        smap = None
        if use_shadows:
            smap = ShadowMap(self.light_dir, size=1024)
            for p0, p1, p2, _, _, _, cast_shadow in self.tris:
                if cast_shadow:
                    smap.raster_tri(p0, p1, p2)

        # 2. Rasterize all opaque triangles with shading, procedural textures, and shadow map
        for p0, p1, p2, color, mat, oid, _ in self.tris:
            pts = np.array([p0, p1, p2], dtype=np.float64)
            e1 = pts[1] - pts[0]
            e2 = pts[2] - pts[0]
            n = np.cross(e1, e2)
            nlen = np.linalg.norm(n)
            if nlen < 1e-9:
                continue
            n /= nlen
            if np.dot(n, self.rz) < 0:
                n = -n

            u, v, d = self.project(pts)
            min_x = max(0, int(math.floor(min(u))))
            max_x = min(self.W - 1, int(math.ceil(max(u))))
            min_y = max(0, int(math.floor(min(v))))
            max_y = min(self.H - 1, int(math.ceil(max(v))))
            if min_x > max_x or min_y > max_y:
                continue

            xs = np.arange(min_x, max_x + 1, dtype=np.float64) + 0.5
            ys = np.arange(min_y, max_y + 1, dtype=np.float64) + 0.5
            gx, gy = np.meshgrid(xs, ys)

            x0, y0, z0 = u[0], v[0], d[0]
            x1, y1, z1 = u[1], v[1], d[1]
            x2, y2, z2 = u[2], v[2], d[2]
            denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
            if abs(denom) < 1e-9:
                continue
            w0 = ((y1 - y2) * (gx - x2) + (x2 - x1) * (gy - y2)) / denom
            w1 = ((y2 - y0) * (gx - x2) + (x0 - x2) * (gy - y2)) / denom
            w2 = 1.0 - w0 - w1
            mask = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
            if not np.any(mask):
                continue

            z_interp = (w0 * z0 + w1 * z1 + w2 * z2).astype(np.float32)
            sub_z = self.zbuf[min_y:max_y + 1, min_x:max_x + 1]
            vis = mask & (z_interp > sub_z)
            if not np.any(vis):
                continue

            sub_z[vis] = z_interp[vis]
            self.nbuf[min_y:max_y + 1, min_x:max_x + 1][vis] = n.astype(np.float32)
            self.idbuf[min_y:max_y + 1, min_x:max_x + 1][vis] = oid

            # World coords for visible pixels
            vw0, vw1, vw2 = w0[vis], w1[vis], w2[vis]
            wx = vw0 * p0[0] + vw1 * p1[0] + vw2 * p2[0]
            wy = vw0 * p0[1] + vw1 * p1[1] + vw2 * p2[1]
            wz = vw0 * p0[2] + vw1 * p1[2] + vw2 * p2[2]

            base = self._shade_material(color, mat, wx, wy, wz, n)

            ndotl = max(0.0, float(np.dot(n, self.light_dir)))
            sky = 0.5 + 0.5 * max(0.0, float(n[2]))
            if mat == "cut":
                # Architectural cut-wall poché stays crisp and warm-bright
                lit_rgb = base * 0.98
            else:
                if smap is not None and ndotl > 0.02:
                    vis_sun = smap.sample_lit(wx, wy, wz)
                else:
                    vis_sun = np.zeros_like(wx, dtype=np.float32)
                # Luminous late-afternoon golden sunlight + airy warm-cool sky fill (AD-11 warmth)
                sun_term = (ndotl * vis_sun)[:, None] * np.array([0.46, 0.41, 0.31], dtype=np.float32)
                amb_term = np.array([0.52, 0.51, 0.51], dtype=np.float32) + \
                           sky * np.array([0.14, 0.14, 0.15], dtype=np.float32)
                lit_rgb = base * (amb_term + sun_term)

            self.img[min_y:max_y + 1, min_x:max_x + 1][vis] = np.clip(lit_rgb, 0, 255)

        # 3. Translucent glazing pass (Winter Garden glass & East Hall clerestory)
        for p0, p1, p2, color, alpha, oid in self.glass_tris:
            pts = np.array([p0, p1, p2], dtype=np.float64)
            u, v, d = self.project(pts)
            min_x = max(0, int(math.floor(min(u))))
            max_x = min(self.W - 1, int(math.ceil(max(u))))
            min_y = max(0, int(math.floor(min(v))))
            max_y = min(self.H - 1, int(math.ceil(max(v))))
            if min_x > max_x or min_y > max_y:
                continue
            xs = np.arange(min_x, max_x + 1, dtype=np.float64) + 0.5
            ys = np.arange(min_y, max_y + 1, dtype=np.float64) + 0.5
            gx, gy = np.meshgrid(xs, ys)
            x0, y0, z0 = u[0], v[0], d[0]
            x1, y1, z1 = u[1], v[1], d[1]
            x2, y2, z2 = u[2], v[2], d[2]
            denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
            if abs(denom) < 1e-9:
                continue
            w0 = ((y1 - y2) * (gx - x2) + (x2 - x1) * (gy - y2)) / denom
            w1 = ((y2 - y0) * (gx - x2) + (x0 - x2) * (gy - y2)) / denom
            w2 = 1.0 - w0 - w1
            mask = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
            if not np.any(mask):
                continue
            z_interp = (w0 * z0 + w1 * z1 + w2 * z2).astype(np.float32)
            sub_z = self.zbuf[min_y:max_y + 1, min_x:max_x + 1]
            vis = mask & (z_interp > sub_z)
            if not np.any(vis):
                continue
            sub_img = self.img[min_y:max_y + 1, min_x:max_x + 1]
            gcol = np.array(color, dtype=np.float32)
            sub_img[vis] = sub_img[vis] * (1.0 - alpha) + gcol * alpha

        # 4. Subtle contact ambient occlusion + crisp architectural sepia ink outlines
        if ink_edges:
            fg = self.idbuf > 0
            # Depth discontinuity & normal crease detection
            dz_x = np.abs(self.zbuf[:, 1:] - self.zbuf[:, :-1])
            dz_y = np.abs(self.zbuf[1:, :] - self.zbuf[:-1, :])
            ndot_x = np.sum(self.nbuf[:, 1:] * self.nbuf[:, :-1], axis=2)
            ndot_y = np.sum(self.nbuf[1:, :] * self.nbuf[:-1, :], axis=2)
            id_x = self.idbuf[:, 1:] != self.idbuf[:, :-1]
            id_y = self.idbuf[1:, :] != self.idbuf[:-1, :]

            edge = np.zeros((self.H, self.W), dtype=np.float32)
            ex = ((dz_x > 0.24) | (ndot_x < 0.82) | (id_x & (dz_x > 0.04))) & (fg[:, 1:] | fg[:, :-1])
            ey = ((dz_y > 0.24) | (ndot_y < 0.82) | (id_y & (dz_y > 0.04))) & (fg[1:, :] | fg[:-1, :])
            edge[:, :-1] = np.maximum(edge[:, :-1], ex.astype(np.float32))
            edge[:-1, :] = np.maximum(edge[:-1, :], ey.astype(np.float32))

            # Subtle corner AO from crease proximity
            crease = np.zeros((self.H, self.W), dtype=np.float32)
            cx = (ndot_x < 0.82) & fg[:, 1:] & fg[:, :-1] & (dz_x < 0.35)
            cy = (ndot_y < 0.82) & fg[1:, :] & fg[:-1, :] & (dz_y < 0.35)
            crease[:, :-1] = np.maximum(crease[:, :-1], cx.astype(np.float32))
            crease[:-1, :] = np.maximum(crease[:-1, :], cy.astype(np.float32))
            ao_img = Image.fromarray((crease * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=4.5))
            ao = (np.asarray(ao_img, dtype=np.float32) / 255.0) * fg.astype(np.float32)
            self.img *= (1.0 - 0.22 * ao)[:, :, None]

            # Apply crisp sepia architectural ink lines
            ink = np.array(C_INK, dtype=np.float32)
            alpha_e = (edge * 0.68)[:, :, None]
            self.img = self.img * (1.0 - alpha_e) + ink * alpha_e

        # 5. Explicit 3D architectural ink lines (mullions, glazing bars, zinc ribs, rafters)
        for p0, p1, color, width in self.lines:
            pts = np.array([p0, p1], dtype=np.float64)
            u, v, d = self.project(pts)
            steps = max(2, int(math.hypot(u[1] - u[0], v[1] - v[0]) * 1.6))
            ts = np.linspace(0.0, 1.0, steps)
            us = np.rint(u[0] + ts * (u[1] - u[0])).astype(np.int32)
            vs = np.rint(v[0] + ts * (v[1] - v[0])).astype(np.int32)
            ds = (d[0] + ts * (d[1] - d[0]) + 0.06).astype(np.float32)
            lw = max(1, int(round(width * self.ss * 0.65)))
            lcol = np.array(color, dtype=np.float32)
            for px, py, pz in zip(us, vs, ds):
                for dy in range(-lw + 1, lw):
                    for dx in range(-lw + 1, lw):
                        x, y = px + dx, py + dy
                        if 0 <= x < self.W and 0 <= y < self.H:
                            if pz >= self.zbuf[y, x]:
                                self.img[y, x] = lcol

        # 6. Downsample 2x -> 1x with LANCZOS for crisp anti-aliased architectural quality
        out = Image.fromarray(np.clip(self.img, 0, 255).astype(np.uint8))
        if self.ss > 1:
            out = out.resize((self.out_W, self.out_H), Image.Resampling.LANCZOS)

        # 7. Optional warm parchment wash & double-rule plate border (matching AD-11 presentation)
        if parchment_frame:
            arr = np.asarray(out, dtype=np.float32)
            # Subtle deterministic paper grain
            rng = np.random.default_rng(42)
            grain = rng.normal(0.0, 2.2, (self.out_H, self.out_W, 1)).astype(np.float32)
            # Soft warm vignette on parchment margins
            yy, xx = np.mgrid[0:self.out_H, 0:self.out_W]
            nx = (xx / self.out_W - 0.5) * 2.0
            ny = (yy / self.out_H - 0.5) * 2.0
            vig = 1.0 - 0.035 * np.clip(nx * nx + ny * ny, 0.0, 1.5)
            arr = np.clip((arr + grain) * vig[:, :, None], 0, 255).astype(np.uint8)
            out = Image.fromarray(arr)
            draw = ImageDraw.Draw(out)
            m1, m2 = 20, 26
            draw.rectangle([m1, m1, self.out_W - 1 - m1, self.out_H - 1 - m1], outline=(138, 128, 114), width=1)
            draw.rectangle([m2, m2, self.out_W - 1 - m2, self.out_H - 1 - m2], outline=(168, 158, 142), width=1)

        return out


# ---------------------------------------------------------------------------
# Canonical Scene Builder (AD-12 Geometry — shared identically by full & ground)
# ---------------------------------------------------------------------------
def build_scene(mode="full", width=1280, height=720, ss=2):
    """
    mode='full':   Two-storey cutaway showing roofs, 7.20 m East Hall clerestory,
                   true east-west-running north-facing sawtooth Print Loft roof,
                   +3.40 m bridge, straight dogleg stair (9 goings + 1.50 m landing,
                   320 mm View F well gap), salon, courts, and western Winter Garden.
    mode='ground': Horizontal slice at z = +2.55 m showing every 0.00 m room, doorway,
                   stair start, and furniture footprint unobstructed.
    """
    r = ArchitecturalRenderer(width=width, height=height, ss=ss)
    z_cap = 2.55 if mode == "ground" else 99.0

    def wall(x0, x1, y0, y1, z0, z1, col=C_LIMESTONE, mat="limestone"):
        zt = min(z1, z_cap)
        if zt <= z0:
            return
        is_cut = (zt < z1) or (mode == "ground")
        r.add_box(x0, x1, y0, y1, z0, zt, col,
                  top_color=C_WALL_CUT if is_cut else col,
                  mat=mat, top_mat="cut" if is_cut else mat)

    # 1. Ground plinth & material-coded floor slabs (36.4 x 14.4 m)
    r.add_box(-20.0, 16.4, 0.0, 14.4, -0.38, 0.0, (176, 168, 154),
              top_color=C_FLAGSTONE, mat="limestone", top_mat="flagstone")
    # Salon honey-oak herringbone parquet + 90 mm border + 4 mm walnut fillet
    r.add_box(0.0, 6.35, 0.35, 5.88, 0.0, 0.03, C_PARQUET, mat="parquet")
    # Entry Gallery honed pale limestone
    r.add_box(0.0, 6.35, 5.88, 8.40, 0.0, 0.03, C_STONE_FLOOR, mat="stone_floor")
    # East Hall & Stair House honed limestone
    r.add_box(6.35, 16.05, 0.35, 8.40, 0.0, 0.03, C_STONE_FLOOR, mat="stone_floor")
    # Casting Shop H & Packing Room utilitarian cool stone floor
    r.add_box(0.0, 16.05, 8.40, 14.05, 0.0, 0.03, (158, 160, 162), mat="stone_floor")
    # Winter Garden pale limestone interior floor
    r.add_box(-19.65, -14.15, 6.35, 13.75, 0.0, 0.03, (210, 202, 186), mat="stone_floor")

    # 2. Perimeter party walls & canonical SW braced service gate at x = -6.0 (E3 plane)
    wall(-20.0, -6.0, 14.05, 14.4, 0.0, 3.20, C_LIMESTONE)
    wall(-6.0, 10.4, 14.05, 14.4, 0.0, 5.90, C_LIMESTONE)
    wall(10.4, 16.4, 14.05, 14.4, 0.0, 5.20, C_LIMESTONE)
    wall(16.05, 16.4, 0.0, 14.4, 0.0, 5.20, C_LIMESTONE)
    # South perimeter wall (cut low along foreground for cutaway clarity)
    wall(-20.0, 0.0, 0.0, 0.35, 0.0, 1.35, C_LIMESTONE)
    wall(0.0, 16.4, 0.0, 0.35, 0.0, 0.88, C_LIMESTONE)
    wall(-20.0, -19.65, 0.0, 6.0, 0.0, 1.35, C_LIMESTONE)

    # Canonical SW braced service gate on Pear Court west boundary x = -6.0, y = 0.22..1.62
    gate_h = 2.05 if mode == "full" else 1.85
    # Flanking stone gate jamb piers (matching architectural-details-elements.svg Panel 1)
    wall(-6.12, -5.88, 0.0, 0.22, 0.0, gate_h + 0.12, C_LIMESTONE)
    wall(-6.12, -5.88, 1.62, 1.86, 0.0, gate_h + 0.12, C_LIMESTONE)
    r.add_box(-6.06, -5.94, 0.22, 1.62, 0.05, gate_h, C_WALNUT, mat="pine")
    # Gate Z-brace & wrought-iron strap hinges
    r.add_line((-5.93, 0.28, 0.35), (-5.93, 1.56, 0.35), C_IRON, width=1)
    r.add_line((-5.93, 0.28, gate_h - 0.28), (-5.93, 1.56, gate_h - 0.28), C_IRON, width=1)
    r.add_line((-5.93, 0.30, 0.36), (-5.93, 1.54, gate_h - 0.30), (54, 34, 24), width=1)

    # 3. Salon (x 0..6.4, y 0..6.0) & Entry Gallery (x 0..6.4, y 6.0..8.4)
    # West arch wall: 3.20 m clear span (y 1.20..4.40), 220 mm sill, true semicircular arch head to 3.80 m
    wall(-0.35, 0.0, 0.0, 1.20, 0.0, 4.20, C_LIMESTONE)
    wall(-0.35, 0.0, 4.40, 6.00, 0.0, 4.20, C_LIMESTONE)
    wall(-0.35, 0.0, 1.20, 4.40, 0.0, 0.22, C_LIMESTONE)  # 220 mm limestone sill
    if mode == "full":
        # Semicircular spandrels above springing y=2.80, r=1.60, z_spring=2.20 -> crown=3.80
        wall(-0.35, 0.0, 1.20, 4.40, 3.80, 4.20, C_LIMESTONE)
        n_seg = 12
        for k in range(n_seg):
            a0 = math.pi * k / n_seg
            a1 = math.pi * (k + 1) / n_seg
            y0a = 2.80 - 1.60 * math.cos(a0)
            z0a = 2.20 + 1.60 * math.sin(a0)
            y1a = 2.80 - 1.60 * math.cos(a1)
            z1a = 2.20 + 1.60 * math.sin(a1)
            # Spandrel fill from arch curve up to z=3.80 on both outer & inner faces
            r.add_quad((-0.35, y0a, z0a), (-0.35, y1a, z1a), (-0.35, y1a, 3.80), (-0.35, y0a, 3.80), C_LIMESTONE, "limestone")
            r.add_quad((0.0, y1a, z1a), (0.0, y0a, z0a), (0.0, y0a, 3.80), (0.0, y1a, 3.80), C_PLASTER, "plaster")
            r.add_quad((-0.35, y0a, z0a), (0.0, y0a, z0a), (0.0, y1a, z1a), (-0.35, y1a, z1a), C_LIMESTONE, "limestone")

    # Salon north wall (with wide portal to Entry Gallery y=5.85..6.05)
    wall(0.0, 2.0, 5.85, 6.05, 0.0, 4.20, C_PLASTER, mat="plaster")
    wall(4.0, 6.4, 5.85, 6.05, 0.0, 4.20, C_PLASTER, mat="plaster")
    if mode == "full":
        wall(2.0, 4.0, 5.85, 6.05, 2.60, 4.20, C_PLASTER, mat="plaster")
    # Flat-panelled satin sage dado (960 mm H)
    r.add_box(0.0, 2.0, 5.81, 5.86, 0.03, 0.96, C_SAGE, mat="sage")
    r.add_box(4.0, 6.30, 5.81, 5.86, 0.03, 0.96, C_SAGE, mat="sage")
    # Corot landscape in narrow ebonized slip frame on north wall (left of portal)
    r.add_box(0.55, 1.45, 5.79, 5.84, 1.38, 1.98, C_IRON)
    r.add_box(0.60, 1.40, 5.78, 5.81, 1.43, 1.93, (156, 166, 152))

    # Salon east wall (portal to East Hall y=3.60..4.80)
    wall(6.25, 6.50, 0.0, 3.60, 0.0, 4.20, C_PLASTER, mat="plaster")
    wall(6.25, 6.50, 4.80, 6.00, 0.0, 4.20, C_PLASTER, mat="plaster")
    if mode == "full":
        wall(6.25, 6.50, 3.60, 4.80, 2.40, 4.20, C_PLASTER, mat="plaster")
    r.add_box(6.21, 6.26, 0.35, 3.60, 0.03, 0.96, C_SAGE, mat="sage")
    r.add_box(6.21, 6.26, 4.80, 5.85, 0.03, 0.96, C_SAGE, mat="sage")

    # Salon hero & Preferred dressing furniture (mature house)
    # 1842 Pleyel-inspired mahogany grand piano (shaped rim + open lid + prop stick + keyboard)
    oid_piano = r.new_oid()
    r.add_box(2.38, 3.72, 2.75, 3.62, 0.72, 0.98, C_MAHOGANY, oid=oid_piano)
    r.add_box(2.42, 3.28, 1.85, 2.75, 0.72, 0.98, C_MAHOGANY, oid=oid_piano)  # curved tail proxy
    r.add_quad((3.28, 1.85, 0.98), (3.72, 2.75, 0.98), (3.28, 2.75, 0.98), (3.28, 1.85, 0.98), C_MAHOGANY, oid=oid_piano)
    r.add_quad((3.28, 1.85, 0.72), (3.72, 2.75, 0.72), (3.72, 2.75, 0.98), (3.28, 1.85, 0.98), C_MAHOGANY, oid=oid_piano)
    # Keyboard (ivory naturals facing north toward stool)
    r.add_box(2.48, 3.62, 3.55, 3.78, 0.71, 0.78, C_PAPER, oid=oid_piano)
    # Raised open mahogany lid + prop stick
    r.add_quad((2.38, 1.90, 0.98), (3.72, 2.40, 1.56), (3.72, 3.55, 1.56), (2.38, 3.55, 0.98), C_MAHOGANY, oid=oid_piano)
    r.add_line((3.56, 3.05, 0.98), (3.64, 3.05, 1.54), C_WALNUT, width=1)
    for lx, ly in [(2.50, 2.02), (3.60, 2.80), (2.52, 3.52), (3.58, 3.52)]:
        r.add_cyl(lx, ly, 0.03, 0.72, 0.045, C_MAHOGANY, sides=8, oid=oid_piano)
    # Round turned dark walnut stool (Ø400 x 450 H) at (3.05, 4.30)
    oid_stool = r.new_oid()
    r.add_cyl(3.05, 4.30, 0.41, 0.45, 0.20, C_WALNUT, sides=14, oid=oid_stool)
    for sx, sy in [(2.94, 4.19), (3.16, 4.19), (2.94, 4.41), (3.16, 4.41)]:
        r.add_cyl(sx, sy, 0.03, 0.41, 0.025, C_WALNUT, sides=6, oid=oid_stool)
    # Bronze hand vitrine console (NE corner) with brass rim & wine velvet tray
    oid_vit = r.new_oid()
    r.add_box(4.55, 5.55, 4.92, 5.42, 0.03, 0.86, C_WALNUT, oid=oid_vit)
    r.add_box(4.53, 5.57, 4.90, 5.44, 0.86, 0.89, C_BRASS, oid=oid_vit)
    r.add_box(4.59, 5.51, 4.96, 5.38, 0.89, 0.92, C_VELVET, oid=oid_vit)
    # West window writing ledge table (View C)
    r.add_box(0.55, 1.25, 1.65, 2.55, 0.75, 0.80, C_WALNUT)
    for tx, ty in [(0.62, 1.72), (1.18, 1.72), (0.62, 2.48), (1.18, 2.48)]:
        r.add_box(tx - 0.03, tx + 0.03, ty - 0.03, ty + 0.03, 0.03, 0.75, C_WALNUT)
    r.add_box(0.78, 1.08, 1.92, 2.26, 0.80, 0.815, C_PAPER)
    # SE reading/listening corner (P2): cognac leather armchair + round walnut side table
    oid_ch = r.new_oid()
    r.add_box(4.95, 5.75, 1.05, 1.85, 0.03, 0.42, C_COGNAC, oid=oid_ch)
    r.add_box(5.55, 5.78, 1.05, 1.85, 0.42, 0.88, C_COGNAC, oid=oid_ch)
    r.add_box(4.95, 5.75, 1.05, 1.18, 0.42, 0.64, C_COGNAC, oid=oid_ch)
    r.add_box(4.95, 5.75, 1.72, 1.85, 0.42, 0.64, C_COGNAC, oid=oid_ch)
    r.add_cyl(4.52, 1.48, 0.52, 0.56, 0.24, C_WALNUT, sides=12)
    r.add_cyl(4.52, 1.48, 0.03, 0.52, 0.04, C_WALNUT, sides=8)
    # Entry Gallery slim bench (P1) & framed oil studies
    r.add_box(1.15, 2.85, 7.72, 8.12, 0.42, 0.46, C_WALNUT)
    r.add_box(1.25, 1.35, 7.76, 8.08, 0.03, 0.42, C_WALNUT)
    r.add_box(2.65, 2.75, 7.76, 8.08, 0.03, 0.42, C_WALNUT)

    # 4. East Hall (7.20 m), Stair House (5.20 m) & Packing Room
    wall(0.0, 3.6, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    wall(4.8, 7.6, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    wall(8.8, 11.4, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    wall(12.6, 16.4, 8.20, 8.50, 0.0, 3.40, C_LIMESTONE)
    if mode == "full":
        wall(3.6, 4.8, 8.20, 8.50, 2.40, 3.40, C_LIMESTONE)
        wall(7.6, 8.8, 8.20, 8.50, 2.40, 3.40, C_LIMESTONE)
        wall(11.4, 12.6, 8.20, 8.50, 2.40, 3.40, C_LIMESTONE)
        wall(6.4, 10.4, 8.20, 8.50, 3.40, 7.20, C_LIMESTONE)

    # Solid canonical east 10.4 dividing wall (no extra wall slot; View F 320 mm slit is the stair well gap)
    div_h = 3.55 if mode == "full" else 2.55
    wall(10.25, 10.55, 0.0, 6.20, 0.0, div_h, C_PLASTER_COOL, mat="plaster")
    wall(10.25, 10.55, 7.60, 8.40, 0.0, 5.20 if mode == "full" else 2.55, C_PLASTER_COOL, mat="plaster")
    if mode == "full":
        # High 7.20 m East Hall east clerestory stepping 2.0 m above the 5.20 m Stair House roof
        wall(10.25, 10.55, 0.35, 8.20, 5.20, 5.55, C_LIMESTONE)
        r.add_quad((10.40, 0.60, 5.55), (10.40, 8.00, 5.55), (10.40, 8.00, 6.75), (10.40, 0.60, 6.75),
                   C_GLASS, alpha=0.45)
        for my in [0.6, 1.8, 3.2, 4.6, 6.0, 7.4, 8.0]:
            r.add_box(10.33, 10.47, my - 0.04, my + 0.04, 5.55, 6.75, C_IRON)
        wall(10.25, 10.55, 0.35, 8.20, 6.75, 7.20, C_LIMESTONE)
        r.add_box(6.4, 10.55, 6.80, 8.50, 7.05, 7.25, C_ZINC, mat="zinc")

        # +3.40 m East Hall bridge with dark walnut guard & satin-brass handrail
        r.add_box(6.4, 10.4, 6.25, 7.85, 3.16, 3.40, C_WALNUT, top_color=C_PINE, top_mat="pine")
        r.add_box(6.4, 10.4, 6.24, 6.32, 3.40, 4.30, C_WALNUT)
        r.add_box(6.4, 10.4, 6.22, 6.34, 4.30, 4.36, C_BRASS)
        r.add_box(4.8, 6.4, 6.25, 8.40, 3.16, 3.40, C_WALNUT, top_color=C_PINE, top_mat="pine")
    # Large stoneware vessel on floor plinth in East Hall
    r.add_cyl(9.65, 1.05, 0.03, 0.62, 0.22, C_TERRACOTTA, sides=12)

    # Exact canonical straight dogleg stair (construction.md & controls.mjs):
    # 9 goings of 0.28 m = 2.52 m (y 3.68..6.20) + 1.50 m half-landing (y 2.18..3.68) = 4.02 m exact.
    # Two flights w = 1.40 m (x 11.40..12.80 and 13.12..14.52), 320 mm View F well gap (x 12.80..13.12).
    rise, going = 0.17, 0.28
    for i in range(9):
        y_n = 6.20 - i * going
        y_s = y_n - going
        z_top = (i + 1) * rise
        r.add_box(11.40, 12.80, y_s, y_n, max(0.0, z_top - 0.24), z_top,
                  C_PLASTER_COOL, top_color=C_PINE, mat="plaster", top_mat="pine")
    r.add_box(11.40, 14.52, 2.18, 3.68, 1.46, 1.70,
              C_PLASTER_COOL, top_color=C_PINE, mat="plaster", top_mat="pine")
    for i in range(9):
        y_s = 3.68 + i * going
        y_n = y_s + going
        z_top = 1.70 + (i + 1) * rise
        if z_top > z_cap + 0.15:
            break
        r.add_box(13.12, 14.52, y_s, y_n, z_top - 0.24, min(z_top, z_cap),
                  C_PLASTER_COOL, top_color=C_PINE, mat="plaster", top_mat="pine")
    if mode == "full":
        # +3.40 m upper east landing over Packing Room (x 10.55..16.05, y 8.40..14.05)
        r.add_box(10.55, 14.52, 6.20, 7.85, 3.16, 3.40, C_PLASTER_COOL, top_color=C_PINE, top_mat="pine")
        r.add_box(10.55, 16.05, 8.40, 14.05, 3.16, 3.40, C_PLASTER_COOL, top_color=C_PINE, top_mat="pine")
        # Crisp stair well handrails framing the 320 mm View F gap
        r.add_line((12.80, 6.20, 1.05), (12.80, 3.68, 2.60), C_WALNUT, width=2)
        r.add_line((13.12, 3.68, 2.60), (13.12, 6.20, 4.30), C_WALNUT, width=2)
        r.add_line((11.40, 2.22, 2.60), (14.52, 2.22, 2.60), C_WALNUT, width=2)
        # Stair House & Packing Room zinc roof band at z = 5.20 m
        r.add_box(10.55, 16.4, 6.80, 8.40, 5.05, 5.25, C_ZINC, mat="zinc")
    # Ground chair stack at (13.40, 7.60) (View F target)
    r.add_box(13.18, 13.62, 7.38, 7.82, 0.03, 0.92, C_WALNUT)
    # Packing Room crates & worktable (visible clearly in ground cutaway)
    r.add_box(11.4, 13.6, 12.6, 13.5, 0.03, 0.85, C_PINE, mat="pine")
    r.add_box(14.3, 15.2, 11.4, 12.3, 0.03, 0.78, (186, 150, 104))
    r.add_box(14.5, 15.3, 12.5, 13.2, 0.03, 0.56, (176, 140, 96))

    # 5. North Range (strictly 2 storeys: Casting Shop H at 0.00 m, Print Loft G at +3.40 m)
    wall(-0.25, 0.0, 8.4, 14.4, 0.0, 3.40 if mode == "full" else 2.55, C_LIMESTONE)
    wall(10.25, 10.55, 8.4, 14.4, 0.0, 5.90 if mode == "full" else 2.55, C_LIMESTONE)
    # Casting Shop H (0.00 m): lead-grey stone bench + pine cradle + chalk mould + pine utility shelf
    r.add_box(3.2, 6.2, 10.6, 11.7, 0.03, 0.86, C_STONE_DARK)
    r.add_box(4.2, 5.0, 10.85, 11.45, 0.86, 1.00, C_PINE)
    r.add_box(4.3, 4.9, 10.95, 11.35, 1.00, 1.05, C_CHALK)
    r.add_box(9.4, 10.15, 9.6, 13.4, 0.03, 2.15, C_PINE, mat="pine")

    if mode == "full":
        # Print Loft G (+3.40 m floor slab, oiled pine over limestone slab)
        r.add_box(-6.0, 10.4, 8.4, 14.4, 3.16, 3.40, C_LIMESTONE, top_color=C_PINE, top_mat="pine")
        wall(-6.0, -5.65, 8.4, 14.4, 3.40, 5.90, C_LIMESTONE)
        # Ascetic north print bed (G) with white rag paper
        r.add_box(-3.6, 1.6, 12.2, 13.4, 3.40, 4.22, C_PINE, mat="pine")
        r.add_box(-2.4, -0.8, 12.4, 13.2, 4.22, 4.26, C_PAPER)
        # South repair bench (M): relocated M1 loose key-action + wooden toolbox + leaning canvas
        r.add_box(3.2, 7.4, 8.75, 9.65, 3.40, 4.20, C_WALNUT)
        r.add_box(4.2, 5.5, 8.90, 9.40, 4.20, 4.34, C_PAPER)
        r.add_box(6.0, 6.7, 8.95, 9.45, 4.20, 4.52, C_PINE)
        r.add_box(-5.55, -5.45, 10.2, 11.6, 3.40, 4.75, C_PAPER)  # leaning canvas

        # TRUE NORTH-FACING SAWTOOTH ROOF (AD-12 canonical orientation):
        # Continuous east-west ridges & vertical north glazing (x = -6.0..+10.4),
        # repeating north-south in 2 parallel 3.00 m bays (south bay cut open to show Print Loft;
        # north bay y = 11.40..14.05 intact with eave 5.65 m, ridge 6.75 m, ~2.8 m E-W bay ribs).
        z_eave, z_ridge = 5.65, 6.75
        y_s, y_n = 11.40, 14.05
        r.add_quad((-5.85, y_s, z_eave), (10.30, y_s, z_eave),
                   (10.30, y_n, z_ridge), (-5.85, y_n, z_ridge), C_ZINC, mat="zinc")
        r.add_quad((-5.85, y_n, z_eave), (10.30, y_n, z_eave),
                   (10.30, y_n, z_ridge), (-5.85, y_n, z_ridge), C_GLASS, alpha=0.55)
        r.add_tri((-5.85, y_s, z_eave), (-5.85, y_n, z_eave), (-5.85, y_n, z_ridge), C_LIMESTONE, "limestone")
        r.add_tri((10.30, y_s, z_eave), (10.30, y_n, z_eave), (10.30, y_n, z_ridge), C_LIMESTONE, "limestone")
        for k in range(7):
            rx = -5.85 + k * (16.15 / 6.0)
            r.add_line((rx, y_s, z_eave), (rx, y_n, z_ridge), (72, 78, 84), width=1)
        r.add_line((-5.85, y_n, z_ridge), (10.30, y_n, z_ridge), (58, 64, 70), width=2)

    # 6. North Arcade & lean standing-seam zinc E canopy return
    for px in [-5.85, -3.90, -1.95]:
        # Stepped limestone plinth + chamfered shaft + impost cap
        r.add_box(px - 0.22, px + 0.22, 5.78, 6.22, 0.0, 0.26, C_LIMESTONE, mat="limestone")
        wall(px - 0.18, px + 0.18, 5.82, 6.18, 0.26, 3.00, C_LIMESTONE)
        if mode == "full":
            r.add_box(px - 0.22, px + 0.22, 5.78, 6.22, 3.00, 3.12, C_LIMESTONE, mat="limestone")
    # Slim E-canopy pier at (-3.90, 3.26)
    r.add_box(-4.07, -3.73, 3.09, 3.43, 0.0, 0.22, C_LIMESTONE, mat="limestone")
    wall(-4.03, -3.77, 3.13, 3.39, 0.22, 2.55, C_LIMESTONE)
    # Folded garden chair in North Arcade (P7)
    r.add_box(-2.8, -2.3, 6.8, 7.3, 0.03, 0.78, C_WALNUT)
    if mode == "full":
        r.add_box(-6.0, 0.0, 5.85, 8.40, 3.12, 3.36, C_ZINC, mat="zinc")
        wall(-6.0, 0.0, 5.82, 6.00, 3.12, 3.55, C_LIMESTONE)
        r.add_box(-6.0, -3.80, 2.40, 5.85, 2.55, 2.70, C_ZINC, mat="zinc")
        for sy in [2.8, 3.3, 3.8, 4.3, 4.8, 5.3]:
            r.add_line((-6.0, sy, 2.72), (-3.80, sy, 2.72), (82, 88, 94), width=1)

    # Pear Court tree at (-2.82, 4.30): soil pit + trunk + branching limbs + airy leaf clusters
    r.add_box(-3.32, -2.32, 3.80, 4.80, 0.0, 0.025, (124, 110, 92))
    oid_tree = r.new_oid()
    r.add_cyl(-2.82, 4.30, 0.02, 1.42, 0.075, C_WALNUT, sides=8, oid=oid_tree)
    r.add_line((-2.82, 4.30, 1.25), (-3.18, 4.08, 1.78), C_WALNUT, width=2)
    r.add_line((-2.82, 4.30, 1.32), (-2.46, 4.52, 1.84), C_WALNUT, width=2)
    r.add_line((-2.82, 4.30, 1.38), (-2.78, 4.60, 2.08), C_WALNUT, width=2)
    crown_z_max = 2.45 if mode == "ground" else 3.05
    blobs = [
        (-2.82, 4.30, 1.98, 0.54, C_FOLIAGE),
        (-3.24, 4.08, 1.82, 0.38, C_FOLIAGE_LIGHT),
        (-2.42, 4.50, 1.88, 0.40, C_FOLIAGE),
        (-2.74, 4.68, 2.28, 0.40, C_FOLIAGE_LIGHT),
        (-3.00, 3.96, 2.24, 0.36, C_FOLIAGE),
        (-2.62, 4.18, 2.52, 0.34, C_FOLIAGE_LIGHT),
    ]
    for bx, by, bz, br, bc in blobs:
        z_lo = max(1.38, bz - br * 0.55)
        z_hi = min(crown_z_max, bz + br * 0.55)
        if z_hi > z_lo:
            r.add_cyl(bx, by, z_lo, z_hi, br, bc, sides=10, mat="foliage", oid=oid_tree)

    # 7. Water Court — true 5.0 x 2.0 x 0.16 m (2.5:1) cistern with STRICTLY ONE submerged west step
    r.add_box(-12.75, -7.25, 8.95, 9.20, 0.0, 0.42, C_LIMESTONE, mat="limestone")
    r.add_box(-12.75, -7.25, 11.20, 11.45, 0.0, 0.42, C_LIMESTONE, mat="limestone")
    r.add_box(-12.75, -12.50, 9.20, 11.20, 0.0, 0.42, C_LIMESTONE, mat="limestone")
    r.add_box(-7.50, -7.25, 9.20, 11.20, 0.0, 0.42, C_LIMESTONE, mat="limestone")
    # Flat 160 mm shallow water basin (east -11.85..-7.50) + single flat submerged west step (-12.50..-11.85)
    r.add_box(-11.85, -7.50, 9.20, 11.20, 0.0, 0.34, C_WATER, mat="water", cast_shadow=False)
    r.add_box(-12.50, -11.85, 9.20, 11.20, 0.0, 0.345, C_WATER_STEP, mat="water_step", cast_shadow=False)
    # Water Court east masonry wall (x = -6.0) + short zinc wash roof & 800 mm copper discharge spout
    wall(-6.20, -5.90, 8.40, 14.05, 0.0, 3.30, C_LIMESTONE)
    if mode == "full":
        r.add_quad((-6.0, 8.8, 3.15), (-7.70, 8.8, 2.65),
                   (-7.70, 11.6, 2.65), (-6.0, 11.6, 3.15), C_ZINC, mat="zinc")
        r.add_box(-7.76, -7.64, 8.8, 11.6, 2.60, 2.68, C_COPPER)
        # Copper discharge downspout terminating at +0.80 m above cistern water (z = 1.14 m)
        r.add_cyl(-7.74, 10.20, 1.14, 2.62, 0.04, C_COPPER, sides=8)
        r.add_box(-7.92, -7.74, 10.16, 10.24, 1.12, 1.18, C_COPPER)

    # 8. Western Winter Garden (x = -20.0..-14.0, y = 6.0..14.10) — ALWAYS on the WEST/left!
    r.add_box(-20.0, -14.0, 13.75, 14.10, 0.0, 0.75, C_BRICK_WHITE, mat="limestone")
    r.add_box(-20.0, -19.65, 6.0, 14.10, 0.0, 0.75, C_BRICK_WHITE, mat="limestone")
    r.add_box(-20.0, -14.0, 6.0, 6.35, 0.0, 0.75, C_BRICK_WHITE, mat="limestone")
    r.add_box(-14.30, -14.0, 8.2, 14.10, 0.0, 0.75, C_BRICK_WHITE, mat="limestone")
    # Potting bench + terracotta pots (P8) + single pot in bare adjacent bay
    r.add_box(-19.2, -15.6, 12.2, 13.3, 0.03, 0.85, C_PINE, mat="pine")
    for tx in [-18.6, -17.6, -16.6]:
        r.add_cyl(tx, 12.70, 0.85, 1.12, 0.14, C_TERRACOTTA, sides=10)
    r.add_cyl(-15.02, 6.92, 0.03, 0.40, 0.17, C_TERRACOTTA, sides=10)
    # Airy horizontal espaliered pear on tension wires along east glazing bay (with red graft tie)
    oid_esp = r.new_oid()
    r.add_cyl(-14.48, 11.0, 0.03, 2.05, 0.045, C_WALNUT, sides=6, oid=oid_esp)
    for ez in [1.15, 1.55, 1.95]:
        r.add_line((-14.48, 9.3, ez), (-14.48, 12.7, ez), C_WALNUT, width=2)
        for ey in [9.7, 10.4, 11.6, 12.3]:
            r.add_cyl(-14.48, ey, ez - 0.12, ez + 0.14, 0.14, C_FOLIAGE_LIGHT if (ey > 11.0) else C_FOLIAGE, sides=8, mat="foliage", oid=oid_esp)
    # Signature small red linen graft tie at J
    r.add_box(-14.54, -14.42, 10.94, 11.06, 1.48, 1.62, (182, 54, 48), oid=oid_esp)

    if mode == "full":
        eave, ridge, y_mid = 2.65, 4.40, 10.05
        # Translucent glass roof slopes & walls
        r.add_quad((-19.8, y_mid, ridge), (-14.15, y_mid, ridge),
                   (-14.15, 13.92, eave), (-19.8, 13.92, eave), C_GLASS, alpha=0.42)
        r.add_quad((-19.8, 6.18, eave), (-14.15, 6.18, eave),
                   (-14.15, y_mid, ridge), (-19.8, y_mid, ridge), C_GLASS, alpha=0.22)
        r.add_quad((-19.8, 6.18, 0.75), (-14.15, 6.18, 0.75),
                   (-14.15, 6.18, eave), (-19.8, 6.18, eave), C_GLASS, alpha=0.18)
        # Crisp dark-iron glazing frame & mullions
        for gx in np.linspace(-19.8, -14.15, 7):
            r.add_line((gx, 6.18, 0.75), (gx, 6.18, eave), C_IRON, width=1)
            r.add_line((gx, 6.18, eave), (gx, y_mid, ridge), C_IRON, width=1)
            r.add_line((gx, 13.92, eave), (gx, y_mid, ridge), C_IRON, width=1)
        r.add_line((-19.8, y_mid, ridge), (-14.15, y_mid, ridge), C_IRON, width=2)
        r.add_line((-19.8, 6.18, eave), (-14.15, 6.18, eave), C_IRON, width=2)
        r.add_line((-19.8, 13.92, eave), (-14.15, 13.92, eave), C_IRON, width=2)
        r.add_line((-14.15, 6.18, 0.75), (-14.15, 6.18, eave), C_IRON, width=2)
        r.add_line((-14.15, 6.18, eave), (-14.15, y_mid, ridge), C_IRON, width=2)
        r.add_line((-14.15, 13.92, eave), (-14.15, y_mid, ridge), C_IRON, width=2)
        r.add_line((-19.8, 6.18, 0.75), (-19.8, 6.18, eave), C_IRON, width=2)
        r.add_line((-19.8, 6.18, eave), (-19.8, y_mid, ridge), C_IRON, width=2)
        r.add_line((-19.8, 13.92, eave), (-19.8, y_mid, ridge), C_IRON, width=2)

    return r


def apply_parchment_frame(img):
    """Apply subtle deterministic paper grain, soft margin vignette, and double-rule border."""
    w, h = img.size
    arr = np.asarray(img, dtype=np.float32)
    rng = np.random.default_rng(42)
    grain = rng.normal(0.0, 2.0, (h, w, 1)).astype(np.float32)
    yy, xx = np.mgrid[0:h, 0:w]
    nx = (xx / w - 0.5) * 2.0
    ny = (yy / h - 0.5) * 2.0
    vig = 1.0 - 0.032 * np.clip(nx * nx + ny * ny, 0.0, 1.5)
    out = Image.fromarray(np.clip((arr + grain) * vig[:, :, None], 0, 255).astype(np.uint8))
    draw = ImageDraw.Draw(out)
    m1, m2 = 20, 26
    draw.rectangle([m1, m1, w - 1 - m1, h - 1 - m1], outline=(138, 128, 114), width=1)
    draw.rectangle([m2, m2, w - 1 - m2, h - 1 - m2], outline=(168, 158, 142), width=1)
    return out


def main():
    parser = argparse.ArgumentParser(description="Generate canonical 3D orthographic cutaway blockouts and plates.")
    parser.add_argument("--out-dir", default=".", help="Directory to write deterministic renders")
    parser.add_argument("--emit-plates", action="store_true",
                        help="Also write parchment-framed architectural illustration JPEGs")
    args = parser.parse_args()

    os.makedirs(args.out_dir, exist_ok=True)
    full_blockout = os.path.join(args.out_dir, "master-house-blockout-full.png")
    ground_blockout = os.path.join(args.out_dir, "master-house-blockout-ground.png")

    img_full = build_scene("full", width=1280, height=720, ss=2).render(
        use_shadows=True, ink_edges=True, parchment_frame=False)
    img_full.save(full_blockout, optimize=True)
    print(f"Wrote {full_blockout} ({os.path.getsize(full_blockout):,} bytes)")

    img_ground = build_scene("ground", width=1280, height=720, ss=2).render(
        use_shadows=True, ink_edges=True, parchment_frame=False)
    img_ground.save(ground_blockout, optimize=True)
    print(f"Wrote {ground_blockout} ({os.path.getsize(ground_blockout):,} bytes)")

    if args.emit_plates:
        full_jpg = os.path.join(args.out_dir, "master-house-axonometric.jpg")
        ground_jpg = os.path.join(args.out_dir, "master-house-ground-cutaway.jpg")
        apply_parchment_frame(img_full).save(full_jpg, "JPEG", quality=86, optimize=True, progressive=True)
        print(f"Wrote {full_jpg} ({os.path.getsize(full_jpg):,} bytes)")
        apply_parchment_frame(img_ground).save(ground_jpg, "JPEG", quality=86, optimize=True, progressive=True)
        print(f"Wrote {ground_jpg} ({os.path.getsize(ground_jpg):,} bytes)")


if __name__ == "__main__":
    main()
