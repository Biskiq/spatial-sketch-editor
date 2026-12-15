/**
 * X1 · the qualification World: a small room with a keyed window opening and an
 * occluding panel. Charts and rendered triangles come from the same source, so
 * what the plates show is exactly what the marks are attached to.
 */
import type { ChartDomain } from "@portfolio/geometry-core";

type ChartTriangle = ChartDomain["chart"][number];
type WorldTriangle = ChartDomain["world"][number];

const chart = (a: [number, number], b: [number, number], c: [number, number]) =>
  [a, b, c] as unknown as ChartTriangle;
const world = (
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
) => [a, b, c] as unknown as WorldTriangle;

function rectangle(
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  toWorld: (u: number, v: number) => [number, number, number],
): { chart: ChartTriangle[]; world: WorldTriangle[] } {
  const chartTriangles = [
    chart([u0, v0], [u1, v0], [u1, v1]),
    chart([u0, v0], [u1, v1], [u0, v1]),
  ];
  return {
    chart: chartTriangles,
    world: chartTriangles.map(
      (triangle) =>
        triangle.map(([u, v]) => toWorld(u, v)) as unknown as WorldTriangle,
    ),
  };
}

export const ROOM = {
  width: 8,
  depth: 6,
  height: 3.2,
  window: { x0: 3.2, x1: 4.8, y0: 1, y1: 2.2 },
} as const;

/** Back wall in its own chainage/height chart, with the Window as a hole. */
export function backWallDomain(): ChartDomain {
  const { width, height, window: opening } = ROOM;
  const pieces = [
    rectangle(0, 0, opening.x0, height, (u, v) => [u, v, 0]),
    rectangle(opening.x1, 0, width, height, (u, v) => [u, v, 0]),
    rectangle(opening.x0, 0, opening.x1, opening.y0, (u, v) => [u, v, 0]),
    rectangle(opening.x0, opening.y1, opening.x1, height, (u, v) => [u, v, 0]),
  ];
  return {
    roleKey: "wall-side:qualification-left",
    chart: pieces.flatMap((piece) => piece.chart),
    world: pieces.flatMap((piece) => piece.world),
  };
}

/** The floor runs toward the viewer, so the interior plate shows a real room. */
export function floorDomain(): ChartDomain {
  const piece = rectangle(0, 0, ROOM.width, ROOM.depth, (u, v) => [u, 0, v]);
  return { roleKey: "room-floor:qualification", ...piece };
}

export function leftWallDomain(): ChartDomain {
  const piece = rectangle(0, 0, ROOM.depth, ROOM.height, (u, v) => [0, v, u]);
  return { roleKey: "wall-side:qualification-right", ...piece };
}

export function rightWallDomain(): ChartDomain {
  const piece = rectangle(0, 0, ROOM.depth, ROOM.height, (u, v) => [
    ROOM.width,
    v,
    u,
  ]);
  return { roleKey: "wall-side:qualification-left-2", ...piece };
}

/** A free-standing panel in front of the Wall: real depth occlusion of marks. */
export function panelDomain(): ChartDomain {
  const piece = rectangle(0, 0, 2.4, 1.6, (u, v) => [1.2 + u, 0.9 + v, 3.2]);
  return { roleKey: "panel:qualification", ...piece };
}

export function roomDomains(): ChartDomain[] {
  return [
    backWallDomain(),
    floorDomain(),
    leftWallDomain(),
    rightWallDomain(),
    panelDomain(),
  ];
}
