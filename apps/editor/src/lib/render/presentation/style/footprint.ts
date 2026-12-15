/**
 * X1 · a mark's true surface footprint.
 *
 * A mark is authored as an oriented quad in the chart's metric plane, but the
 * chart is a **triangulated domain with holes**. Drawing the quad as one
 * tangent-plane rectangle makes pigment cross a reveal or leave the wall, which
 * depth testing cannot repair. This module clips the quad against every chart
 * triangle it overlaps and evaluates each surviving fragment through the same
 * `chartDomainPoint` the mark used. The result is a set of small polygons that:
 *
 * - lie exactly inside the owning domain (openings and removed regions cut);
 * - follow a fold, because each fragment uses its own triangle's plane;
 * - never leave the surface, so a silhouette is the geometry's own edge;
 * - keep the quad's local coordinates, so one brush pattern crosses all its
 *   fragments without a seam.
 *
 * The clip is exact in chart space: a boundary is the chart's own boundary, not
 * a triangle edge. Adjacent fragments share their clip edge, so interior
 * triangulation never shows.
 */
import {
  chartDomainPoint,
  type Chart2,
  type ChartDomain,
} from "@portfolio/geometry-core";

export type StyleVec3 = readonly [number, number, number];

export type StyleFootprintVertex = {
  readonly position: StyleVec3;
  /** Quad-local coordinates in [-1, 1]; the brush pattern reads these. */
  readonly uv: readonly [number, number];
  /** Smooth interpolated surface normal at this fragment vertex, when known. */
  readonly normal?: StyleVec3;
};

export type StyleFootprint = {
  /** The chart triangle this fragment is evaluated on. */
  readonly triangle: number;
  /** That triangle's own unit normal. */
  readonly normal: StyleVec3;
  readonly vertices: readonly StyleFootprintVertex[];
};

export type FootprintQuad = {
  readonly centre: Chart2;
  /** Unit chart direction of the stroke. */
  readonly tangent: Chart2;
  readonly halfLength: number;
  readonly halfWidth: number;
};

type MutablePoint = { u: number; v: number };

const EPSILON = 1e-9;

const dot = (a: StyleVec3, b: StyleVec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Chart weights of a point in a triangle, or null when the triangle is degenerate. */
export function chartWeights(
  point: Chart2,
  a: Chart2,
  b: Chart2,
  c: Chart2,
): readonly [number, number, number] | null {
  const v0x = b[0] - a[0];
  const v0y = b[1] - a[1];
  const v1x = c[0] - a[0];
  const v1y = c[1] - a[1];
  const det = v0x * v1y - v1x * v0y;
  if (!(Math.abs(det) > 1e-300)) return null;
  const dx = point[0] - a[0];
  const dy = point[1] - a[1];
  const wb = (dx * v1y - v1x * dy) / det;
  const wc = (v0x * dy - dx * v0y) / det;
  return [1 - wb - wc, wb, wc];
}

/** The four corners of the oriented quad, counter-clockwise in chart space. */
export function quadCorners(quad: FootprintQuad): Chart2[] {
  const [cu, cv] = quad.centre;
  const [tu, tv] = quad.tangent;
  const nu = -tv;
  const nv = tu;
  const l = quad.halfLength;
  const w = quad.halfWidth;
  return [
    [cu - tu * l - nu * w, cv - tv * l - nv * w],
    [cu + tu * l - nu * w, cv + tv * l - nv * w],
    [cu + tu * l + nu * w, cv + tv * l + nv * w],
    [cu - tu * l + nu * w, cv - tv * l + nv * w],
  ];
}

function signedArea(points: readonly Chart2[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]!;
    const b = points[(index + 1) % points.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

/** Clip a convex chart polygon by one directed edge (inside = left side). */
function clipEdge(
  points: readonly Chart2[],
  a: Chart2,
  b: Chart2,
): Chart2[] {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const side = (p: Chart2): number => ex * (p[1] - a[1]) - ey * (p[0] - a[0]);
  const out: Chart2[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    const sc = side(current);
    const sn = side(next);
    if (sc >= -EPSILON) out.push(current);
    const crosses = sc >= -EPSILON ? sn < -EPSILON : sn >= -EPSILON;
    if (crosses) {
      const t = sc / (sc - sn);
      out.push([
        current[0] + (next[0] - current[0]) * t,
        current[1] + (next[1] - current[1]) * t,
      ]);
    }
  }
  return out;
}

/** Clip a chart polygon by one triangle; the result lies inside its winding. */
export function clipToTriangle(
  points: readonly Chart2[],
  triangle: readonly [Chart2, Chart2, Chart2],
): Chart2[] {
  const [a, b, c] =
    signedArea(triangle) >= 0 ? triangle : [triangle[0], triangle[2], triangle[1]];
  let polygon = points.slice();
  for (const [from, to] of [
    [a, b],
    [b, c],
    [c, a],
  ] as const) {
    if (polygon.length === 0) return polygon;
    polygon = clipEdge(polygon, from, to);
  }
  return polygon;
}

/**
 * Build the surface-owned footprint of one mark.
 *
 * `candidates` are the chart triangles near the quad. A quad that misses every
 * triangle has no footprint: the mark is refused, never drawn outside a surface.
 */
export function markFootprint(input: {
  readonly domain: ChartDomain;
  readonly quad: FootprintQuad;
  readonly candidates: readonly number[];
}): StyleFootprint[] {
  const corners = quadCorners(input.quad);
  const footprints: StyleFootprint[] = [];
  for (const index of input.candidates) {
    const chart = input.domain.chart[index];
    const world = input.domain.world[index];
    if (chart === undefined || world === undefined) continue;
    const clipped = clipToTriangle(corners, chart);
    if (clipped.length < 3 || Math.abs(signedArea(clipped)) < 1e-10) continue;
    const vertices: StyleFootprintVertex[] = [];
    const normal = unitNormal(world);
    if (normal === null) continue;
    let valid = true;
    for (const point of clipped) {
      const weights = chartWeights(point, chart[0], chart[1], chart[2]);
      if (weights === null) {
        valid = false;
        break;
      }
      const evaluated = chartDomainPoint(input.domain, index, weights);
      if (evaluated === null) {
        valid = false;
        break;
      }
      const relative: Chart2 = [
        point[0] - input.quad.centre[0],
        point[1] - input.quad.centre[1],
      ];
      vertices.push({
        position: evaluated.position as unknown as StyleVec3,
        normal: evaluated.normal as unknown as StyleVec3,
        uv: [
          (relative[0] * input.quad.tangent[0] +
            relative[1] * input.quad.tangent[1]) /
            Math.max(1e-9, input.quad.halfLength),
          (-relative[0] * input.quad.tangent[1] +
            relative[1] * input.quad.tangent[0]) /
            Math.max(1e-9, input.quad.halfWidth),
        ],
      });
    }
    if (!valid) continue;
    footprints.push({ triangle: index, normal, vertices });
  }
  return footprints;
}

function unitNormal(
  triangle: readonly [readonly number[], readonly number[], readonly number[]],
): StyleVec3 | null {
  const e1: StyleVec3 = [
    triangle[1][0]! - triangle[0][0]!,
    triangle[1][1]! - triangle[0][1]!,
    triangle[1][2]! - triangle[0][2]!,
  ];
  const e2: StyleVec3 = [
    triangle[2][0]! - triangle[0][0]!,
    triangle[2][1]! - triangle[0][1]!,
    triangle[2][2]! - triangle[0][2]!,
  ];
  const cross: StyleVec3 = [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ];
  const length = Math.hypot(cross[0], cross[1], cross[2]);
  return length > 1e-12
    ? [cross[0] / length, cross[1] / length, cross[2] / length]
    : null;
}

/** The chart-space unit direction of a world tangent, through the chart Jacobian. */
export function chartTangentOf(
  dPda: StyleVec3,
  dPdb: StyleVec3,
  worldTangent: StyleVec3,
): Chart2 | null {
  const aa = dot(dPda, dPda);
  const ab = dot(dPda, dPdb);
  const bb = dot(dPdb, dPdb);
  const det = aa * bb - ab * ab;
  if (!(Math.abs(det) > 1e-15)) return null;
  const r1 = dot(dPda, worldTangent);
  const r2 = dot(dPdb, worldTangent);
  const u = (r1 * bb - r2 * ab) / det;
  const v = (aa * r2 - ab * r1) / det;
  const length = Math.hypot(u, v);
  return length > 1e-12 ? [u / length, v / length] : null;
}

/** Area of a footprint polygon, in square metres, for resource and coverage stats. */
export function footprintArea(footprint: StyleFootprint): number {
  let area = 0;
  for (let index = 1; index + 1 < footprint.vertices.length; index += 1) {
    const a = footprint.vertices[0]!.position;
    const b = footprint.vertices[index]!.position;
    const c = footprint.vertices[index + 1]!.position;
    const e1: StyleVec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2: StyleVec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    area +=
      0.5 *
      Math.hypot(
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      );
  }
  return area;
}

/** Mutable point helper for tests and clipping callers. */
export function chartPoint(p: { u: number; v: number }): Chart2 {
  return [p.u, p.v];
}

export function mutablePoint(p: Chart2): MutablePoint {
  return { u: p[0], v: p[1] };
}
