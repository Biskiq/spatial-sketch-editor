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
import {
  birthLevel,
  boundsOfChart,
  buildCellIndex,
  chartWeights,
  domainBounds,
  markStyle,
  referenceAxis,
  triangleArea,
  trianglesInBox,
  worldAxis,
  type Bounds2,
  type TriangleCellIndex,
} from "./mark-chart";
import { STYLE_VERSION, styleIdentity, type StyleRecipe } from "./recipe";
import { domainBoundarySegments, type StyleSegment } from "./segments";
import {
  chartTangentOf,
  markFootprint,
  quadCorners,
  type StyleFootprint,
} from "./footprint";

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
  /**
   * Surface-owned fragments: the quad clipped to the chart's real triangles.
   * Every vertex lies inside the domain, so pigment cannot cross a reveal.
   */
  readonly footprints: readonly StyleFootprint[];
  /** Scene-relative linear illumination at the mark, after artistic gains. */
  readonly illumination: number;
  /** Normalized light chroma at the mark, for palette temperature. */
  readonly lightTint: StyleVec3;
  /** 0 is a drawn stroke, 1 is a broad low-contrast ground wash. */
  readonly layer: 0 | 1;
};

export type StyleLayoutCounts = {
  readonly marks: number;
  readonly segments: number;
  readonly creases: number;
  readonly thinned: number;
  readonly level0: number;
  readonly stipple: number;
  readonly refusedCells: number;
  /** Chart cell size actually used after the resource bound coarsened it. */
  readonly cellMeters: number;
  readonly coarsened: number;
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
  /** Deterministic cap on enumerated cells; a larger chart coarsens first. */
  readonly maxCells?: number;
  /** Optical illumination field for presentation; read-only and recipe-independent. */
  readonly illumination?: import('$lib/render/illumination/field').IlluminationField | null;
  /** Scene-relative linear illumination at a point, after artistic gains. */
  readonly lightAt?: (
    position: StyleVec3,
    normal: StyleVec3,
  ) => { readonly luminance: number; readonly tint: StyleVec3 };
};

const DEFAULT_LEVELS = 5;
const DEFAULT_MAX_MARKS = 48_000;
const DEFAULT_MAX_SEGMENTS = 12_000;
const DEFAULT_MAX_CELLS = 260_000;
/** Two triangles sharing an edge count as a crease below this cosine. */
const CREASE_COSINE = 0.82;
/** Domains whose chart U is not a fabrication direction: use a world frame. */
const WORLD_FRAME_ROLE = /^(primitive\/|import-style\/|folded-|panel-|screen-)/;
const GRID_EPSILON = 1e-9;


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
  const maxCells = Math.max(
    1,
    Math.round(options.maxCells ?? DEFAULT_MAX_CELLS),
  );
  // Bound enumeration **before** allocating any mark: estimate the cells the
  // chart bounds would visit, and coarsen the cell deterministically until the
  // estimate fits. A cap applied after building every candidate is not a bound.
  const boxes = domains.map((domain) => domainBounds(domain));
  let estimatedCells = 0;
  for (const box of boxes) {
    if (box === null) continue;
    estimatedCells +=
      (Math.floor(box.maxU / recipe.markMeters) -
        Math.floor(box.minU / recipe.markMeters) +
        2) *
      (Math.floor(box.maxV / recipe.markMeters) -
        Math.floor(box.minV / recipe.markMeters) +
        2);
  }
  const coarseFactor =
    estimatedCells > maxCells
      ? Math.ceil(Math.sqrt(estimatedCells / maxCells))
      : 1;
  const cell = recipe.markMeters * coarseFactor;
  const cellMeters = cell;
  const style = markStyle(recipe);
  const candidates: Candidate[] = [];
  // Edges are merged across domains: a curved primitive is many triangle-local
  // charts, and one tessellation edge must not become an ink boundary in each.
  const mergedSegments = new Map<
    string,
    {
      roleKey: string;
      a: StyleVec3;
      b: StyleVec3;
      normal: StyleVec3;
      crease: boolean;
      adjacent?: readonly StyleVec3[];
    }
  >();
  let work = 0;
  let refusedCells = 0;
  let surfaceAreaMeters = 0;
  let stippleCount = 0;
  let generated = 0;
  const keepBest = (): void => {
    candidates.sort((a, b) =>
      a.rank !== b.rank ? a.rank - b.rank : a.mark.id.localeCompare(b.mark.id),
    );
    candidates.length = Math.min(candidates.length, maxMarks * 2);
  };

  for (let domainIndex = 0; domainIndex < domains.length; domainIndex += 1) {
    const domain = domains[domainIndex]!;
    const box = boxes[domainIndex]!;
    if (box === null) continue;
    for (const triangle of domain.world) {
      surfaceAreaMeters += triangleArea(
        triangle[0] as unknown as StyleVec3,
        triangle[1] as unknown as StyleVec3,
        triangle[2] as unknown as StyleVec3,
      );
    }
              const chartReference = referenceAxis(domain) ?? [1, 0, 0];
    const index = buildCellIndex(domain, cell);
    const x0 = Math.floor((box.minU - GRID_EPSILON) / cell);
    const x1 = Math.floor((box.maxU + GRID_EPSILON) / cell);
    const y0 = Math.floor((box.minV - GRID_EPSILON) / cell);
    const y1 = Math.floor((box.maxV + GRID_EPSILON) / cell);
    // A painted ground is layered: three dabs per cell, each offset and turned.
    // A printed hatch is two passes, so its families cross into a weave. The
    // last candidate is a broad ground wash, so the strokes sit on tonal mass.
    const perCell = recipe.kind === "painterly" ? 12 : 5;
    for (let cellX = x0; cellX <= x1; cellX += 1) {
      for (let cellY = y0; cellY <= y1; cellY += 1) {
        work += 1;
        const cellId = cellSeed(recipe.seed, domain.roleKey, 0, cellX, cellY);
        for (let sub = 0; sub < perCell; sub += 1) {
          const seed = hash32(cellId, 11, sub);
          const wash =
            style.wash !== null &&
            sub === perCell - 1 &&
            unitOf(hash32(seed, 31)) < style.wash.probability;
          if (sub === perCell - 1 && !wash) continue;
          const factors = wash && style.wash !== null ? style.wash : style;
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
          // A chart's own U axis is the fabrication direction on a wall. A
          // triangle-local chart (curve, import) has no such meaning, so it
          // takes a stable world axis projected into its plane; neighbouring
          // triangles then share one direction instead of the tessellation's.
          // On a curved native part, a contour follows the surface: the
          // horizontal tangent of the normal turns with the form, so a sphere
          // hatches in latitude bands and a cylinder in rings, instead of each
          // triangle choosing its own world axis.
          const triangleLocal = /\/t\d+$/.test(domain.roleKey);
          const contour =
            triangleLocal && !/^(folded-|panel-|screen-)/.test(domain.roleKey)
              ? normalize(cross(normal, [0, 1, 0])) ?? null
              : null;
          const reference =
            contour ??
            (WORLD_FRAME_ROLE.test(domain.roleKey)
              ? worldAxis(normal)
              : chartReference);
          // Local frame agreement: a chart whose tangent turns far from the
          // role's reference is at a fold or a singularity. Blend to stipple
          // there instead of forcing a direction that would flip.
          const coherence = Math.abs(dot(dPda, chartReference));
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
          // A printed plate hatches in broad bands: four bands follow the
          // surface direction, one crosses it and one turns back. A painted
          // stroke follows the form almost everywhere, with a sparse scumble.
          const band = Math.abs(
            Math.floor((cellX * 0.63 + cellY * 0.37) / 2.6),
          ) % 6;
          const familyAngle = !style.crossHatch
            ? 0
            : recipe.kind === "painterly"
              ? band === 5
                ? 0.9
                : band === 4
                  ? -0.55
                  : 0.04
              : band === 4
                ? 0.82
                : band === 5
                  ? -0.7
                  : 0.06;
          const direction = rotateAround(reference, normal, familyAngle + jitter);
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
            reference,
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
          const contourScale = contour === null ? 1 : 0.62;
          const length =
            recipe.markMeters *
            (factors.lengthFactor[0] - factors.lengthFactor[1] * lengthUnit) *
            contourScale;
          const width =
            recipe.markMeters *
            (factors.widthFactor[0] - factors.widthFactor[1] * widthUnit) *
            (contour === null ? 1 : 0.9);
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
            factors.density[0] - factors.density[1] * unitOf(hash32(seed, 9));
          if (round > 0) stippleCount += 1;
          const lengthMeters =
            length * (1 - round) + Math.min(width, length) * round;
          const widthMeters =
            width * (1 - round) + Math.min(width, length) * round;
          const chartTangent =
            chartTangentOf(
              point.dPda as unknown as StyleVec3,
              point.dPdb as unknown as StyleVec3,
              blended,
            ) ?? [1, 0];
          const quad = {
            centre: [pointU, pointV] as const,
            tangent: chartTangent,
            halfLength: Math.max(1e-5, lengthMeters * 0.5),
            halfWidth: Math.max(1e-5, widthMeters * 0.5),
          };
          const corners = quadCorners(quad);
          const quadBox: Bounds2 = {
            minU: Math.min(...corners.map((corner) => corner[0])),
            minV: Math.min(...corners.map((corner) => corner[1])),
            maxU: Math.max(...corners.map((corner) => corner[0])),
            maxV: Math.max(...corners.map((corner) => corner[1])),
          };
          const footprint = markFootprint({
            domain,
            quad,
            candidates: trianglesInBox(index, quadBox, cell),
          });
          // A mark whose quad leaves the domain has no surface to draw on.
          if (footprint.length === 0) {
            refusedCells += 1;
            continue;
          }
          generated += 1;
          const lightSample = options.lightAt?.(
            point.position as unknown as StyleVec3,
            normal,
          );
          if (candidates.length >= maxMarks * 4) keepBest();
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
              lengthMeters,
              widthMeters,
              density: Math.min(1, density + round * 0.1),
              stipple: round,
              family,
              footprints: footprint,
              illumination: lightSample?.luminance ?? 0,
              lightTint: lightSample?.tint ?? [1, 1, 1],
              layer: wash ? 1 : 0,
            },
          });
        }
      }
    }
    if (recipe.edge > 0.015) {
      for (const segment of domainBoundarySegments(domain)) {
        const key = segmentKey(segment);
        const existing = mergedSegments.get(key);
        if (existing === undefined) {
          if (mergedSegments.size >= maxSegments) continue;
          mergedSegments.set(key, { ...segment });
          continue;
        }
        // A second owner means the edge is shared. Its two normals decide
        // whether it is a real crease or a silhouette candidate; tessellation
        // alone never makes it ink.
        if (existing.adjacent === undefined) {
          existing.adjacent = [existing.normal, segment.normal];
          existing.crease = dot(existing.normal, segment.normal) < CREASE_COSINE;
        }
      }
    }
  }
  const segments: StyleSegment[] = [...mergedSegments.values()].map((segment) => ({
    roleKey: segment.roleKey,
    a: segment.a,
    b: segment.b,
    crease: segment.crease,
    normal: segment.normal,
    ...(segment.crease || segment.adjacent === undefined
      ? {}
      : { adjacent: [segment.adjacent[0]!, segment.adjacent[1]!] as const }),
  }));

  const thinned = Math.max(0, generated - maxMarks);
  const kept =
    candidates.length <= maxMarks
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
    cellMeters,
    coarsened: coarseFactor,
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
