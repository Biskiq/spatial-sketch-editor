/**
 * X1 · deterministic marks in S1 metric chart cells.
 *
 * A mark is authored in the **surface's own intrinsic chart**, never in screen
 * space and never in world space. The chart is S1's: a persistent role's
 * metric triangles plus the world triangle each one evaluates to. That single
 * choice is what makes the treatment surface-attached:
 *
 * - marks travel with a rigid surface move because the chart does;
 * - a surviving mark keeps its intrinsic coordinate across an accepted edit;
 * - a removed or newly cut region has no chart cell, so no old pigment can be
 *   spread across it and a new region starts with new marks;
 * - an occluded mark is hidden by real depth, not by a mask;
 * - a distant mark is thinned by its own nested level, not by a screen filter.
 *
 * Every decision is a pure function of the recipe seed, the role key and the
 * chart cell (`./hash.ts`), so a cold reopen builds byte-identical marks.
 *
 * LOD is a **nested hierarchy**: each mark has a birth level from a hashed
 * sequence, and a coarser level draws the marks with `level <= current`. A
 * coarse set is therefore always a subset of the fine set, so an LOD change can
 * only thin marks — it can never move one.
 */
import {
  chartDomainPoint,
  type Chart2,
  type ChartDomain,
} from "@portfolio/geometry-core";
import { cellSeed, hash32, unitOf } from "./hash";
import { STYLE_VERSION, styleIdentity, type StyleRecipe } from "./recipe";
import { domainBoundarySegments, type StyleSegment } from "./segments";

export type { StyleSegment };
export { domainBoundarySegments };

export type StyleVec3 = readonly [number, number, number];

export type StyleMark = {
  /** Stable: role key, LOD level and chart cell. */
  readonly id: string;
  readonly roleKey: string;
  /** 0 is the fine level; a coarser level draws `level <= current`. */
  readonly level: number;
  /** Surviving intrinsic coordinate in the role's chart (metres). */
  readonly intrinsic: readonly [number, number];
  readonly position: StyleVec3;
  readonly normal: StyleVec3;
  /** Unit stroke direction, sign-resolved against the role's reference. */
  readonly tangent: StyleVec3;
  readonly lengthMeters: number;
  readonly widthMeters: number;
  /** Pigment density, 0..1. */
  readonly density: number;
  /** 0 directional stroke .. 1 isotropic stipple. */
  readonly stipple: number;
  /** `cos(2·angle)` in [-1, 1]: the palette temperature family. */
  readonly family: number;
};

export type StyleLayoutCounts = {
  readonly marks: number;
  readonly segments: number;
  readonly creases: number;
  readonly thinned: number;
  readonly level0: number;
  readonly stipple: number;
  readonly refusedCells: number;
};

export type StyleLayout = {
  /** Presentation-derived identity; never an optical product key. */
  readonly identity: string;
  readonly marks: readonly StyleMark[];
  readonly segments: readonly StyleSegment[];
  readonly counts: StyleLayoutCounts;
  /** Cells considered; the CPU build cost for the performance plate. */
  readonly work: number;
  readonly surfaceAreaMeters: number;
};

export type ChartMarkOptions = {
  /** Nested LOD levels; 1 disables thinning. */
  readonly levels?: number;
  /** Deterministic cap on marks (the finest level is thinned first). */
  readonly maxMarks?: number;
  /** Deterministic cap on boundary/crease segments. */
  readonly maxSegments?: number;
};

const DEFAULT_LEVELS = 5;
const DEFAULT_MAX_MARKS = 48_000;
const DEFAULT_MAX_SEGMENTS = 12_000;
/** Two triangles sharing an edge count as a crease below this cosine. */
const CREASE_COSINE = 0.82;
const GRID_EPSILON = 1e-9;

type Bounds2 = {
  readonly minU: number;
  readonly minV: number;
  readonly maxU: number;
  readonly maxV: number;
};

type Candidate = {
  readonly mark: StyleMark;
  readonly rank: number;
};

const dot = (a: StyleVec3, b: StyleVec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a: StyleVec3, b: StyleVec3): StyleVec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function normalize(v: StyleVec3): StyleVec3 | null {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-12 && Number.isFinite(length)
    ? [v[0] / length, v[1] / length, v[2] / length]
    : null;
}

/** Rodrigues rotation of `v` around the unit axis `axis`. */
function rotateAround(v: StyleVec3, axis: StyleVec3, angle: number): StyleVec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = cross(axis, v);
  const d = dot(axis, v) * (1 - c);
  return [
    v[0] * c + k[0] * s + axis[0] * d,
    v[1] * c + k[1] * s + axis[1] * d,
    v[2] * c + k[2] * s + axis[2] * d,
  ];
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (!(edge1 > edge0)) return value >= edge1 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function triangleArea(a: StyleVec3, b: StyleVec3, c: StyleVec3): number {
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

function boundsOfChart(triangle: ChartDomain["chart"][number]): Bounds2 {
  const [a, b, c] = triangle;
  return {
    minU: Math.min(a[0], b[0], c[0]),
    minV: Math.min(a[1], b[1], c[1]),
    maxU: Math.max(a[0], b[0], c[0]),
    maxV: Math.max(a[1], b[1], c[1]),
  };
}

function domainBounds(domain: ChartDomain): Bounds2 | null {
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
function chartWeights(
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
function referenceAxis(domain: ChartDomain): StyleVec3 | null {
  for (let index = 0; index < domain.chart.length; index += 1) {
    const point = chartDomainPoint(domain, index, [1 / 3, 1 / 3, 1 / 3]);
    if (point === null) continue;
    const axis = normalize(point.dPda as unknown as StyleVec3);
    if (axis !== null) return axis;
  }
  return null;
}

type TriangleCellIndex = {
  readonly get: (cellX: number, cellY: number) => readonly number[];
  readonly cells: number;
};

function buildCellIndex(domain: ChartDomain, cell: number): TriangleCellIndex {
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

/** The first `levels` digits of the nested birth sequence: ~50 % per level. */
function birthLevel(hash: number, levels: number): number {
  let remaining = unitOf(hash);
  let level = 0;
  while (level < levels - 1 && remaining > 0.5) {
    remaining = (remaining - 0.5) * 2;
    level += 1;
  }
  return level;
}

type MarkStyle = {
  readonly lengthFactor: readonly [number, number];
  readonly widthFactor: readonly [number, number];
  readonly density: readonly [number, number];
  readonly angleJitter: number;
  readonly crossHatch: boolean;
};

function markStyle(recipe: StyleRecipe): MarkStyle {
  return recipe.kind === "illustrated"
    ? {
        // Long, thin printed strokes: longer than one cell so neighbouring
        // strokes knit into a hatch rather than reading as dashes. Two passes
        // per cell cross the families into a plate texture.
        lengthFactor: [3.4, 2.4],
        widthFactor: [0.09, 0.045],
        density: [0.9, 0.35],
        angleJitter: 0.04,
        crossHatch: true,
      }
    : {
        // Broad, soft brush loads: long enough to read as a stroke, wide enough
        // to overlap its neighbours, with a light secondary scumble.
        lengthFactor: [3.0, 2.2],
        widthFactor: [1.1, 0.85],
        density: [0.7, 0.3],
        angleJitter: 0.12,
        crossHatch: true,
      };
}

/**
 * Build the deterministic mark layout for S1 chart domains.
 *
 * Every mark is one hashed chart cell, evaluated through `chartDomainPoint`:
 * position, normal and both chart derivatives come from the actual triangle
 * the cell falls in, so a mark lies on the surface and follows its orientation.
 */
export function chartStyleLayout(
  domains: readonly ChartDomain[],
  recipe: StyleRecipe,
  options: ChartMarkOptions = {},
): StyleLayout {
  const levels = Math.max(
    1,
    Math.min(8, Math.round(options.levels ?? DEFAULT_LEVELS)),
  );
  const maxMarks = Math.max(
    1,
    Math.round(options.maxMarks ?? DEFAULT_MAX_MARKS),
  );
  const maxSegments = Math.max(
    0,
    Math.round(options.maxSegments ?? DEFAULT_MAX_SEGMENTS),
  );
  const cell = recipe.markMeters;
  const style = markStyle(recipe);
  const candidates: Candidate[] = [];
  const segments: StyleSegment[] = [];
  const seenSegments = new Set<string>();
  let work = 0;
  let refusedCells = 0;
  let surfaceAreaMeters = 0;
  let stippleCount = 0;

  for (const domain of domains) {
    const box = domainBounds(domain);
    if (box === null) continue;
    for (const triangle of domain.world) {
      surfaceAreaMeters += triangleArea(
        triangle[0] as unknown as StyleVec3,
        triangle[1] as unknown as StyleVec3,
        triangle[2] as unknown as StyleVec3,
      );
    }
    const reference = referenceAxis(domain) ?? [1, 0, 0];
    const index = buildCellIndex(domain, cell);
    const x0 = Math.floor((box.minU - GRID_EPSILON) / cell);
    const x1 = Math.floor((box.maxU + GRID_EPSILON) / cell);
    const y0 = Math.floor((box.minV - GRID_EPSILON) / cell);
    const y1 = Math.floor((box.maxV + GRID_EPSILON) / cell);
    // A painted ground is layered: three dabs per cell, each offset and turned.
    // A printed hatch is two passes, so its families cross into a weave.
    const perCell = recipe.kind === "painterly" ? 4 : 2;
    for (let cellX = x0; cellX <= x1; cellX += 1) {
      for (let cellY = y0; cellY <= y1; cellY += 1) {
        work += 1;
        const cellId = cellSeed(recipe.seed, domain.roleKey, 0, cellX, cellY);
        for (let sub = 0; sub < perCell; sub += 1) {
          const seed = hash32(cellId, 11, sub);
          const pointU = (cellX + 0.12 + 0.76 * unitOf(hash32(seed, 1))) * cell;
          const pointV = (cellY + 0.12 + 0.76 * unitOf(hash32(seed, 2))) * cell;
          let best = -1;
          let bestSlack = -Infinity;
          let weights: readonly [number, number, number] | null = null;
          for (const triangle of index.get(cellX, cellY)) {
            const chart = domain.chart[triangle]!;
            const candidate = chartWeights(
              [pointU, pointV],
              chart[0],
              chart[1],
              chart[2],
            );
            if (candidate === null) continue;
            const slack = Math.min(...candidate);
            if (slack > bestSlack) {
              bestSlack = slack;
              best = triangle;
              weights = candidate;
            }
          }
          if (best < 0 || weights === null || bestSlack < -GRID_EPSILON) {
            refusedCells += 1;
            continue;
          }
          const point = chartDomainPoint(domain, best, weights);
          if (point === null) {
            refusedCells += 1;
            continue;
          }
          const normal = normalize(point.normal as unknown as StyleVec3);
          const dPda = normalize(point.dPda as unknown as StyleVec3);
          if (normal === null || dPda === null) {
            refusedCells += 1;
            continue;
          }
          // Local frame agreement: a chart whose tangent turns far from the
          // role's reference is at a fold or a singularity. Blend to stipple
          // there instead of forcing a direction that would flip.
          const coherence = Math.abs(dot(dPda, reference));
          const degenerateArea = triangleArea(
            domain.world[best]![0] as unknown as StyleVec3,
            domain.world[best]![1] as unknown as StyleVec3,
            domain.world[best]![2] as unknown as StyleVec3,
          );
          const stipple = Math.max(
            smoothstep(0.45, 0.93, 1 - coherence),
            degenerateArea < cell * cell * 1e-4 ? 1 : 0,
          );
          const jitter = style.angleJitter * (unitOf(hash32(seed, 3)) * 2 - 1);
          // Deliberate hatch direction: one dominant family with a sparser
          // cross-hatch, not an even scatter of directions.
          const familyRoll = unitOf(hash32(seed, 4));
          const familyAngle = style.crossHatch
            ? recipe.kind === "painterly"
              ? familyRoll < 0.8
                ? 0
                : 1.2
              : familyRoll < 0.72
                ? 0.12
                : 0.95
            : 0;
          const direction = rotateAround(dPda, normal, familyAngle + jitter);
          // Undirected orientation resolution: never let a neighbouring mark
          // adopt the opposite sign of the role reference.
          const signed =
            dot(direction, reference) < 0
              ? [-direction[0], -direction[1], -direction[2]]
              : direction;
          const tangent = normalize(signed as StyleVec3) ?? dPda;
          // At a stipple singularity the direction is deliberately isotropic:
          // a hashed in-plane angle, still stable for that cell.
          const isotropic = rotateAround(
            dPda,
            normal,
            (unitOf(hash32(seed, 5)) * 2 - 1) * Math.PI,
          );
          const blended =
            normalize([
              tangent[0] * (1 - stipple) + isotropic[0] * stipple,
              tangent[1] * (1 - stipple) + isotropic[1] * stipple,
              tangent[2] * (1 - stipple) + isotropic[2] * stipple,
            ] as StyleVec3) ?? tangent;
          const lengthUnit = unitOf(hash32(seed, 6));
          const widthUnit = unitOf(hash32(seed, 7));
          const length =
            recipe.markMeters *
            (style.lengthFactor[0] - style.lengthFactor[1] * lengthUnit);
          const width =
            recipe.markMeters *
            (style.widthFactor[0] - style.widthFactor[1] * widthUnit);
          const round = stipple;
          const level = birthLevel(hash32(seed, 8), levels);
          // Print ink keys its temperature to the hatch family; a painted dab
          // takes a stable per-mark temperature, so warm and cool strokes lie
          // side by side without breaking the shared direction.
          const family =
            recipe.kind === "painterly"
              ? unitOf(hash32(seed, 12)) * 2 - 1
              : Math.cos(2 * (familyAngle + jitter));
          const density =
            style.density[0] - style.density[1] * unitOf(hash32(seed, 9));
          if (round > 0) stippleCount += 1;
          candidates.push({
            rank: hash32(seed, 10),
            mark: {
              id: `${domain.roleKey}|${level}|${cellX}|${cellY}|${sub}`,
              roleKey: domain.roleKey,
              level,
              intrinsic: [pointU, pointV],
              position: point.position as unknown as StyleVec3,
              normal,
              tangent: blended,
              lengthMeters:
                length * (1 - round) + Math.min(width, length) * round,
              widthMeters:
                width * (1 - round) + Math.min(width, length) * round,
              density: Math.min(1, density + round * 0.1),
              stipple: round,
              family,
            },
          });
        }
      }
    }
    if (recipe.edge > 0.015) {
      for (const segment of domainBoundarySegments(domain)) {
        const key = segmentKey(segment);
        if (seenSegments.has(key)) continue;
        seenSegments.add(key);
        if (segments.length >= maxSegments) continue;
        segments.push(segment);
      }
    }
  }

  const thinned = Math.max(0, candidates.length - maxMarks);
  const kept =
    thinned === 0
      ? candidates
      : [...candidates]
          .sort((a, b) =>
            a.rank !== b.rank
              ? a.rank - b.rank
              : a.mark.id.localeCompare(b.mark.id),
          )
          .slice(0, maxMarks);
  // A stable product: identical input gives an identical order.
  kept.sort((a, b) => a.mark.id.localeCompare(b.mark.id));
  const marks = kept.map((candidate) => candidate.mark);
  const counts: StyleLayoutCounts = {
    marks: marks.length,
    segments: segments.length,
    creases: segments.filter((segment) => segment.crease).length,
    thinned,
    level0: marks.filter((mark) => mark.level === 0).length,
    stipple: stippleCount,
    refusedCells,
  };
  return {
    identity: layoutIdentity(marks, segments, recipe, counts),
    marks,
    segments,
    counts,
    work,
    surfaceAreaMeters,
  };
}

function segmentKey(segment: StyleSegment): string {
  const round = (value: number) => Math.round(value * 1e4) / 1e4;
  const a = `${round(segment.a[0])},${round(segment.a[1])},${round(segment.a[2])}`;
  const b = `${round(segment.b[0])},${round(segment.b[1])},${round(segment.b[2])}`;
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function layoutIdentity(
  marks: readonly StyleMark[],
  segments: readonly StyleSegment[],
  recipe: StyleRecipe,
  counts: StyleLayoutCounts,
): string {
  let roleHash = 0x2545f491;
  for (const mark of marks) {
    for (let index = 0; index < mark.roleKey.length; index += 1) {
      roleHash = hash32(roleHash, mark.roleKey.charCodeAt(index));
    }
  }
  return [
    styleIdentity(recipe),
    `v${STYLE_VERSION}`,
    counts.marks,
    counts.segments,
    counts.creases,
    roleHash,
  ].join("|");
}
