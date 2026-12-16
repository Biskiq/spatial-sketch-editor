/**
 * X1 · the qualification World: a small room with a keyed window opening, an
 * occluding panel, a folded screen, a cylinder and a sphere. Charts and rendered
 * triangles come from the same source, so what the plates show is exactly what
 * the marks are attached to. The curved and folded parts exist to prove that a
 * footprint is clipped to the real surface, not to one tangent plane.
 */
import { CylinderGeometry, SphereGeometry, TorusKnotGeometry } from "three";
import type { ChartDomain } from "@portfolio/geometry-core";
import { triangleLocalDomain } from "$lib/render/correspondence/triangle-local-chart";
import {
  importStyleDomains,
  type ImportStylePrimitive,
} from "$lib/render/presentation/style/import-domains";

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
export function backWallDomain(shift = 0): ChartDomain {
  const { width, height } = ROOM;
  const opening = {
    x0: Math.min(width - 1.6, Math.max(0.2, ROOM.window.x0 + shift)),
    x1: Math.min(width - 0.2, Math.max(1.8, ROOM.window.x1 + shift)),
    y0: ROOM.window.y0,
    y1: ROOM.window.y1,
  };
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

/**
 * A folded screen: two planes meeting at a real crease. The shared edge is a
 * keyed physical fold, and a mark that spans it must bend, not bridge.
 */
export function foldedDomain(): ChartDomain {
  const left = rectangle(0, 0, 1.2, 1.8, (u, v) => [5.5 + u, 0.4 + v, 2.2]);
  const right = rectangle(0, 0, 1.2, 1.8, (u, v) => [
    6.7 + v * 0.45,
    0.4 + u,
    2.2 - v * 0.45,
  ]);
  return {
    roleKey: "folded-screen:qualification",
    chart: [...left.chart, ...right.chart],
    world: [...left.world, ...right.world],
  };
}

function meshDomains(
  roleKey: string,
  geometry: CylinderGeometry | SphereGeometry,
  place: (x: number, y: number, z: number) => [number, number, number],
): ChartDomain[] {
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex();
  const normal = geometry.getAttribute("normal");
  const triangles = index === null ? position.count / 3 : index.count / 3;
  const corner = (triangle: number, k: number): [number, number, number] => {
    const vertex = index === null ? triangle * 3 + k : index.getX(triangle * 3 + k);
    return place(position.getX(vertex), position.getY(vertex), position.getZ(vertex));
  };
  const cornerNormal = (triangle: number, k: number): [number, number, number] => {
    const vertex = index === null ? triangle * 3 + k : index.getX(triangle * 3 + k);
    const x = normal.getX(vertex);
    const y = normal.getY(vertex);
    const z = normal.getZ(vertex);
    const length = Math.hypot(x, y, z) || 1;
    return [x / length, y / length, z / length];
  };
  const domains: ChartDomain[] = [];
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const local = triangleLocalDomain(
      `${roleKey}/t${triangle}`,
      [corner(triangle, 0), corner(triangle, 1), corner(triangle, 2)],
      [cornerNormal(triangle, 0), cornerNormal(triangle, 1), cornerNormal(triangle, 2)],
    );
    if (local !== null) domains.push(local);
  }
  geometry.dispose();
  return domains;
}

/** A stood cylinder: many small charts, each with its own plane. */
export function cylinderDomains(): ChartDomain[] {
  const geometry = new CylinderGeometry(0.42, 0.42, 1.35, 20, 1);
  return meshDomains("primitive/cylinder", geometry, (x, y, z) => [5.7 + x, 0.85 + y, 3.4 + z]);
}

/** A sphere: curvature in two directions, the hardest footprint case. */
export function sphereDomains(): ChartDomain[] {
  const geometry = new SphereGeometry(0.42, 20, 14);
  return meshDomains("primitive/sphere", geometry, (x, y, z) => [4.55 + x, 0.55 + y, 2.55 + z]);
}

export const IMPORTED_PIN = "sha256:x1-imported-fixture";

type ImportedPlacement = { readonly pin?: string; readonly x?: number };

function importedPrimitive(radius = 0.28, tube = 0.095): ImportStylePrimitive {
  const geometry = new TorusKnotGeometry(radius, tube, 30, 6, 2, 3);
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const index = geometry.getIndex();
  const positions = new Float32Array(position.count * 3);
  const normals = new Float32Array(position.count * 3);
  for (let vertex = 0; vertex < position.count; vertex += 1) {
    positions[vertex * 3] = position.getX(vertex);
    positions[vertex * 3 + 1] = position.getY(vertex);
    positions[vertex * 3 + 2] = position.getZ(vertex);
    const length = Math.hypot(normal.getX(vertex), normal.getY(vertex), normal.getZ(vertex)) || 1;
    normals[vertex * 3] = normal.getX(vertex) / length;
    normals[vertex * 3 + 1] = normal.getY(vertex) / length;
    normals[vertex * 3 + 2] = normal.getZ(vertex) / length;
  }
  const indices = new Uint32Array(index === null ? position.count : index.count);
  if (index === null) {
    for (let vertex = 0; vertex < position.count; vertex += 1) indices[vertex] = vertex;
  } else {
    for (let at = 0; at < index.count; at += 1) indices[at] = index.getX(at);
  }
  geometry.dispose();
  return {
    mesh: 0,
    primitive: 0,
    partKey: "0:0:0",
    indices,
    positions,
    normals,
  };
}

const importedMesh = importedPrimitive();
// A replaced pin is a different approved asset: same occurrence slot and
// bounds, different internal mesh content, so optical dependency must change.
const replacedImportedMesh = importedPrimitive(0.31, 0.075);

/** A pinned imported model placed as a small foreground sculpture. */
export function importedDomains(placement: ImportedPlacement = {}): ChartDomain[] {
  const pin = placement.pin ?? IMPORTED_PIN;
  const x = 2.9 + (placement.x ?? 0);
  return importStyleDomains({
    pin,
    occurrence: "harness-import",
    matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0.5, 1.35, 1],
    primitives: [pin === IMPORTED_PIN ? importedMesh : replacedImportedMesh],
  });
}

export function roomDomains(shift = 0): ChartDomain[] {
  return [
    backWallDomain(shift),
    floorDomain(),
    leftWallDomain(),
    rightWallDomain(),
    panelDomain(),
    foldedDomain(),
    ...cylinderDomains(),
    ...sphereDomains(),
  ];
}
