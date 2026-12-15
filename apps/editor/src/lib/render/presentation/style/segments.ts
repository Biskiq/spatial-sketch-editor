/**
 * X1 · the keyed physical edges of a chart domain.
 *
 * A boundary edge is used by one triangle; a crease edge is shared by two whose
 * normals disagree. Both come from the actual geometry, so an opening clips the
 * line at the real reveal and a fold draws where it folds.
 *
 * A **smooth shared edge** is not a crease and is never inked for its own sake.
 * It is exported as a silhouette candidate with both adjacent normals, so the
 * ink shader can draw it only while the two faces sit on opposite sides of the
 * view. Arbitrary tessellation therefore never becomes a crease.
 */
import type { ChartDomain } from "@portfolio/geometry-core";

type Chart2 = readonly [number, number];

type StyleVec3 = readonly [number, number, number];

export type StyleSegment = {
  readonly roleKey: string;
  readonly a: StyleVec3;
  readonly b: StyleVec3;
  /** A physical crease between two differently oriented triangles. */
  readonly crease: boolean;
  /** The surface normal of the owning triangle, for coplanar ink ribbons. */
  readonly normal: StyleVec3;
  /**
   * The two adjacent face normals of a shared edge. Present means "draw this
   * only at a view-facing silhouette sign change"; absent means always draw.
   */
  readonly adjacent?: readonly [StyleVec3, StyleVec3];
};

const CREASE_COSINE = 0.82;

const dot = (a: StyleVec3, b: StyleVec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a: StyleVec3, b: StyleVec3): StyleVec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const normalize = (v: StyleVec3): StyleVec3 | null => {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-12 ? [v[0] / length, v[1] / length, v[2] / length] : null;
};

function triangleNormal(world: ChartDomain["world"][number]): StyleVec3 | null {
  const [a, b, c] = world;
  const n = cross(
    [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!],
    [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!],
  );
  return normalize(n);
}

/**
 * Keyed physical boundaries and creases of one chart domain.
 *
 * A boundary edge is used by one triangle; a crease edge is shared by two
 * triangles whose normals disagree. Both come from the actual geometry, so an
 * opening clips the line at the real reveal and a fold draws where it folds.
 */
export function domainBoundarySegments(domain: ChartDomain): StyleSegment[] {
  const edges = new Map<
    string,
    {
      readonly a: StyleVec3;
      readonly b: StyleVec3;
      readonly normal: StyleVec3;
      adjacent: StyleVec3 | null;
      count: number;
      feature: boolean;
    }
  >();
  const chartKey = (point: Chart2) =>
    `${Math.round(point[0] * 1e5)},${Math.round(point[1] * 1e5)}`;
  for (let triangle = 0; triangle < domain.chart.length; triangle += 1) {
    const chart = domain.chart[triangle]!;
    const world = domain.world[triangle]!;
    const normal = triangleNormal(world);
    if (normal === null) continue;
    for (let corner = 0; corner < 3; corner += 1) {
      const next = (corner + 1) % 3;
      const ka = chartKey(chart[corner]!);
      const kb = chartKey(chart[next]!);
      const key = ka < kb ? `${ka}>${kb}` : `${kb}>${ka}`;
      const existing = edges.get(key);
      if (existing === undefined) {
        edges.set(key, {
          a: [world[corner]![0]!, world[corner]![1]!, world[corner]![2]!],
          b: [world[next]![0]!, world[next]![1]!, world[next]![2]!],
          normal,
          adjacent: null,
          count: 1,
          feature: false,
        });
        continue;
      }
      existing.count += 1;
      existing.adjacent = existing.adjacent ?? normal;
      if (dot(existing.normal, normal) < CREASE_COSINE) existing.feature = true;
    }
  }
  const segments: StyleSegment[] = [];
  for (const edge of edges.values()) {
    if (edge.count === 1) {
      segments.push({
        roleKey: domain.roleKey,
        a: edge.a,
        b: edge.b,
        crease: false,
        normal: edge.normal,
      });
    } else {
      // Every shared edge is a silhouette candidate; a crease is inked always.
      segments.push({
        roleKey: domain.roleKey,
        a: edge.a,
        b: edge.b,
        crease: edge.feature,
        normal: edge.normal,
        ...(edge.adjacent === null || edge.feature
          ? {}
          : { adjacent: [edge.normal, edge.adjacent] as const }),
      });
    }
  }
  return segments;
}
