/**
 * X1 · chart-space helpers for marks: bounds, cell index, birth level and the
 * printed / painted mark vocabulary. Split from `marks.ts` to keep each file
 * inside the locality budget.
 */
import { chartDomainPoint, type Chart2, type ChartDomain } from "@portfolio/geometry-core";
import { unitOf } from "./hash";
import type { StyleRecipe } from "./recipe";

type StyleVec3 = readonly [number, number, number];

function normalize(v: StyleVec3): StyleVec3 | null {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-12 && Number.isFinite(length)
    ? [v[0] / length, v[1] / length, v[2] / length]
    : null;
}

const dot = (a: StyleVec3, b: StyleVec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a: StyleVec3, b: StyleVec3): StyleVec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export type Bounds2 = {
  readonly minU: number;
  readonly minV: number;
  readonly maxU: number;
  readonly maxV: number;
};

export const GRID_EPSILON = 1e-9;

export function triangleArea(a: StyleVec3, b: StyleVec3, c: StyleVec3): number {
  return (
    0.5 *
    Math.hypot(
      ...cross(
        [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
      ),
    )
  );
}

export function boundsOfChart(triangle: ChartDomain["chart"][number]): Bounds2 {
  const [a, b, c] = triangle;
  return {
    minU: Math.min(a[0], b[0], c[0]),
    minV: Math.min(a[1], b[1], c[1]),
    maxU: Math.max(a[0], b[0], c[0]),
    maxV: Math.max(a[1], b[1], c[1]),
  };
}

export function domainBounds(domain: ChartDomain): Bounds2 | null {
  let box: Bounds2 | null = null;
  for (const triangle of domain.chart) {
    const next = boundsOfChart(triangle);
    box =
      box === null
        ? next
        : {
            minU: Math.min(box.minU, next.minU),
            minV: Math.min(box.minV, next.minV),
            maxU: Math.max(box.maxU, next.maxU),
            maxV: Math.max(box.maxV, next.maxV),
          };
  }
  return box !== null && box.maxU > box.minU && box.maxV > box.minV
    ? box
    : null;
}

/** Barycentric weights of a chart point in a chart triangle, or null if degenerate. */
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

/** The domain's construction reference: its first valid world chart tangent. */
/** A stable in-plane axis for a triangle-local chart (curves, imports). */
export function worldAxis(normal: StyleVec3): StyleVec3 {
  const axes: readonly StyleVec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  let best = axes[0]!;
  for (const axis of axes) {
    if (Math.abs(dot(axis, normal)) < Math.abs(dot(best, normal))) best = axis;
  }
  const projected: StyleVec3 = [
    best[0] - normal[0] * dot(best, normal),
    best[1] - normal[1] * dot(best, normal),
    best[2] - normal[2] * dot(best, normal),
  ];
  return normalize(projected) ?? [1, 0, 0];
}

export function referenceAxis(domain: ChartDomain): StyleVec3 | null {
  for (let index = 0; index < domain.chart.length; index += 1) {
    const point = chartDomainPoint(domain, index, [1 / 3, 1 / 3, 1 / 3]);
    if (point === null) continue;
    const axis = normalize(point.dPda as unknown as StyleVec3);
    if (axis !== null) return axis;
  }
  return null;
}

export type TriangleCellIndex = {
  readonly get: (cellX: number, cellY: number) => readonly number[];
  readonly cells: number;
};

export function buildCellIndex(domain: ChartDomain, cell: number): TriangleCellIndex {
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number): string => `${x},${y}`;
  for (let triangle = 0; triangle < domain.chart.length; triangle += 1) {
    const box = boundsOfChart(domain.chart[triangle]!);
    const x0 = Math.floor((box.minU - GRID_EPSILON) / cell);
    const x1 = Math.floor((box.maxU + GRID_EPSILON) / cell);
    const y0 = Math.floor((box.minV - GRID_EPSILON) / cell);
    const y1 = Math.floor((box.maxV + GRID_EPSILON) / cell);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        const id = key(x, y);
        const list = grid.get(id);
        if (list === undefined) grid.set(id, [triangle]);
        else list.push(triangle);
      }
    }
  }
  return { get: (x, y) => grid.get(key(x, y)) ?? [], cells: grid.size };
}

/** Unique triangles in the chart cells that overlap a box. */
export function trianglesInBox(
  index: TriangleCellIndex,
  box: Bounds2,
  cell: number,
): number[] {
  const found = new Set<number>();
  const x0 = Math.floor((box.minU - GRID_EPSILON) / cell);
  const x1 = Math.floor((box.maxU + GRID_EPSILON) / cell);
  const y0 = Math.floor((box.minV - GRID_EPSILON) / cell);
  const y1 = Math.floor((box.maxV + GRID_EPSILON) / cell);
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (const triangle of index.get(x, y)) found.add(triangle);
    }
  }
  return [...found];
}

/** The first `levels` digits of the nested birth sequence: ~50 % per level. */
export function birthLevel(hash: number, levels: number): number {
  let remaining = unitOf(hash);
  let level = 0;
  while (level < levels - 1 && remaining > 0.5) {
    remaining = (remaining - 0.5) * 2;
    level += 1;
  }
  return level;
}

type WashStyle = {
  readonly probability: number;
  readonly lengthFactor: readonly [number, number];
  readonly widthFactor: readonly [number, number];
  readonly density: readonly [number, number];
};

type MarkStyle = {
  readonly lengthFactor: readonly [number, number];
  readonly widthFactor: readonly [number, number];
  readonly density: readonly [number, number];
  readonly angleJitter: number;
  readonly crossHatch: boolean;
  /** A broad ground wash under the strokes: body and tonal mass. */
  readonly wash: WashStyle | null;
};

export function markStyle(recipe: StyleRecipe): MarkStyle {
  return recipe.kind === "illustrated"
    ? {
        // Long, thin printed strokes: several cells long so neighbouring
        // strokes knit into a hatch instead of reading as dashes. The dominant
        // family is coherent across a band of cells; one band in six crosses it.
        lengthFactor: [5.2, 3.8],
        widthFactor: [0.2, 0.13],
        density: [1, 0.6],
        angleJitter: 0.012,
        crossHatch: true,
        wash: null,
      }
    : {
        // Loaded brush strokes: long, narrower than the soft washes of the old
        // plate, so each stroke keeps an edge and a bristle lane. A light
        // scumble under them holds the ground.
        lengthFactor: [3.0, 2.4],
        widthFactor: [0.42, 0.34],
        density: [0.95, 0.7],
        angleJitter: 0.02,
        crossHatch: true,
        wash: null,
      };
}
