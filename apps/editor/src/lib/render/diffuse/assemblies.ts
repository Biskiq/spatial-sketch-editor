/**
 * D4 · shared assembly geometry and boundary basis.
 *
 * Native definition/repeat metadata identifies occurrences that share one
 * internal optical geometry. This module groups them from V1's accepted
 * occurrences, derives a local cage around the prototype, rejects ineligible
 * placements (non-rigid transform, foreign geometry inside the cage, internal
 * source), and defines the 6 × 4 face cells × 4 projected-solid-angle bins.
 *
 * Nothing here caches illumination. A group is only a geometry and eligibility
 * plan; transport factors and boundary responses are measured separately and
 * keyed by optical coefficients.
 */
import { Box3, Matrix4, Triangle, Vector3 } from 'three';
import type { Vec3 } from '../atmosphere/types';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { PatchSet } from './exchange';
import type { PatchGeometry } from './patches';

export type AssemblyMode = 'off' | 'exact' | 'boundary' | 'auto';

export type AssemblyBox = { min: Vec3; max: Vec3 };

export type AssemblyCage = {
  /** Local-frame box, metres. */
  local: AssemblyBox;
  /** World AABB enclosing the rotated local box (fast rejection only). */
  world: AssemblyBox;
  faceArea: number;
};

export type AssemblyOccurrenceEligibility = {
  eligible: boolean;
  reason?: string;
  rigid: boolean;
  cage: AssemblyCage;
};

export type AssemblyGroup = {
  key: string;
  definitionKey: string;
  repeatId: string | null;
  memberId: string;
  meshKey: string;
  opticsKey: string;
  /** Every occurrence in the candidate group, sorted by path. */
  occurrences: string[];
  /** Occurrences eligible for shared response, sorted by path. */
  eligible: string[];
  /** Why an occurrence is excluded. */
  excluded: Map<string, string>;
  prototype: string;
  localPatches: number;
  map: Map<string, Int32Array>;
};

export type AssemblyPlan = {
  groups: AssemblyGroup[];
  /** Eligible, promoted occurrence paths that use local-frame discretization. */
  localFrames: Set<string>;
  /** Eligible occurrence path → group. */
  groupByPath: Map<string, AssemblyGroup>;
  /** All candidate (promoted or not) occurrences that carry repeat metadata. */
  candidatePaths: number;
  /** Duplicate local patch count removed from the shared factor construction. */
  duplicateLocalPatches: number;
  bytes: number;
};

export type AssemblyPlanOptions = {
  /** Extra clearance between the local mesh bounds and the cage, metres. */
  cageMargin: number;
  /** Internal light predicate in world coordinates. */
  hasInternalSource?: (box: AssemblyBox, occurrence: BuiltOccurrence) => boolean;
};

/** Boundary bin record: 6 faces × 4 cells (2×2) × 4 angular quadrants. */
export type BoundaryBin = {
  index: number;
  face: number;
  cell: number;
  quadrant: number;
  /** Face cell area, m². */
  area: number;
  /** Projected solid-angle measure of the quadrant, sr·cos (π/4). */
  omega: number;
  /** Face cell centre and outward normal in cage-local coordinates. */
  center: Vec3;
  outward: Vec3;
};

export const BOUNDARY_FACES = 6;
export const BOUNDARY_CELLS_PER_FACE = 4;
export const BOUNDARY_BINS_PER_FACE = 16;
export const BOUNDARY_BIN_COUNT = BOUNDARY_FACES * BOUNDARY_BINS_PER_FACE;

const TANGENT_AXES: readonly [number, number][] = [
  [1, 2],
  [0, 2],
  [0, 1],
];
/** Cosines of an approximate camera basis are not used; axes are exact cage axes. */

export function rigidTransform(world: readonly number[]): boolean {
  const m = world;
  if (!m.every(Number.isFinite)) return false;
  const cols: Vec3[] = [
    [m[0]!, m[1]!, m[2]!],
    [m[4]!, m[5]!, m[6]!],
    [m[8]!, m[9]!, m[10]!],
  ];
  for (const col of cols) {
    const l = Math.hypot(...col);
    if (!(Math.abs(l - 1) <= 1e-4)) return false;
  }
  if (Math.abs(cols[0]![0] * cols[1]![0] + cols[0]![1] * cols[1]![1] + cols[0]![2] * cols[1]![2]) > 1e-4)
    return false;
  if (Math.abs(cols[0]![0] * cols[2]![0] + cols[0]![1] * cols[2]![1] + cols[0]![2] * cols[2]![2]) > 1e-4)
    return false;
  if (Math.abs(cols[1]![0] * cols[2]![0] + cols[1]![1] * cols[2]![1] + cols[1]![2] * cols[2]![2]) > 1e-4)
    return false;
  // A mirror placement cannot reuse a proper local rotation with the same world normals.
  return new Matrix4().fromArray(world).determinant() > 0;
}

function expanded(box: AssemblyBox, margin: number): AssemblyBox {
  return {
    min: [box.min[0] - margin, box.min[1] - margin, box.min[2] - margin],
    max: [box.max[0] + margin, box.max[1] + margin, box.max[2] + margin],
  };
}

function worldAabbOfLocalBox(occurrence: BuiltOccurrence, local: AssemblyBox): AssemblyBox {
  const point = new Vector3();
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    point
      .set(
        i & 1 ? local.max[0] : local.min[0],
        i & 2 ? local.max[1] : local.min[1],
        i & 4 ? local.max[2] : local.min[2],
      )
      .applyMatrix4(occurrence.world);
    min[0] = Math.min(min[0], point.x);
    max[0] = Math.max(max[0], point.x);
    min[1] = Math.min(min[1], point.y);
    max[1] = Math.max(max[1], point.y);
    min[2] = Math.min(min[2], point.z);
    max[2] = Math.max(max[2], point.z);
  }
  return { min, max };
}

/** World AABB of a local cage box under one occurrence (fast rejection only). */
export function cageWorldBoundsFor(occurrence: BuiltOccurrence, local: AssemblyBox): AssemblyBox {
  return worldAabbOfLocalBox(occurrence, local);
}

function foreignIntersectsCage(
  scene: OpticalScene,
  target: BuiltOccurrence,
  localCage: AssemblyBox,
  worldCage: AssemblyBox,
): string | null {
  const local = new Matrix4();
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const tri = new Triangle();
  const cage = new Box3(
    new Vector3(localCage.min[0], localCage.min[1], localCage.min[2]),
    new Vector3(localCage.max[0], localCage.max[1], localCage.max[2]),
  );
  const positionCache = new Map<string, Float32Array>();
  for (const [path, other] of scene.occurrences) {
    if (path === target.record.path) continue;
    const ob = other.bounds;
    if (
      !(
        ob.min.x <= worldCage.max[0] &&
        ob.max.x >= worldCage.min[0] &&
        ob.min.y <= worldCage.max[1] &&
        ob.max.y >= worldCage.min[1] &&
        ob.min.z <= worldCage.max[2] &&
        ob.max.z >= worldCage.min[2]
      )
    )
      continue;
    local.copy(target.inverse).multiply(other.world);
    const position = positionCache.get(other.record.mesh) ?? other.mesh.data.position;
    positionCache.set(other.record.mesh, position);
    for (const { primitive } of other.mesh.ranges) {
      const indices = primitive.indices;
      for (let f = 0; f < primitive.triangleCount; f++) {
        const ia = indices[f * 3]!;
        const ib = indices[f * 3 + 1]!;
        const ic = indices[f * 3 + 2]!;
        a.set(position[ia * 3]!, position[ia * 3 + 1]!, position[ia * 3 + 2]!).applyMatrix4(local);
        b.set(position[ib * 3]!, position[ib * 3 + 1]!, position[ib * 3 + 2]!).applyMatrix4(local);
        c.set(position[ic * 3]!, position[ic * 3 + 1]!, position[ic * 3 + 2]!).applyMatrix4(local);
        if (tri.set(a, b, c).intersectsBox(cage)) return path;
      }
    }
  }
  return null;
}

const coverageKeys = new WeakMap<object, string>();
const HEX = '0123456789abcdef';
function exactPixelBytes(pixels: Uint8Array): string {
  // Exact reversible encoding (no reduced digest): only used for coverage
  // planes that do not carry capture's exact source/revision resourceKey.
  let out = '';
  for (let offset = 0; offset < pixels.length; offset += 4096) {
    const end = Math.min(pixels.length, offset + 4096);
    let chunk = '';
    for (let i = offset; i < end; i++) {
      const byte = pixels[i]!;
      chunk += HEX[byte >> 4]! + HEX[byte & 15]!;
    }
    out += chunk;
  }
  return out;
}
function coverageContentKey(coverage: NonNullable<BuiltOccurrence['materials'][number]>['coverage']): string {
  if (!coverage) return 'none';
  const cached = coverageKeys.get(coverage);
  if (cached !== undefined) return cached;
  const texture = (t: typeof coverage.map) =>
    t === null
      ? null
      : [
          t.resourceKey ?? exactPixelBytes(t.pixels),
          t.width,
          t.height,
          t.channel,
          t.matrix,
          t.wrapS,
          t.wrapT,
          t.flipY,
          t.nearest,
          t.pixels.length,
        ];
  // Captured coverage carries the exact source/revision resourceKey (pixels are
  // retained by that key); test-constructed planes without a key encode every
  // byte exactly. Neither path uses a reduced hash that could collide.
  const key = JSON.stringify([coverage.cutoff, coverage.opacity, coverage.vertex, texture(coverage.map), texture(coverage.alpha)]);
  coverageKeys.set(coverage, key);
  return key;
}

function opticsKeyOf(occurrence: BuiltOccurrence): string {
  return JSON.stringify(
    occurrence.materials.map((material) =>
      material === null
        ? null
        : [material.side, material.surface.kind, coverageContentKey(material.coverage)],
    ),
  );
}

function localBoundsOf(occurrence: BuiltOccurrence): AssemblyBox {
  return { min: occurrence.mesh.bounds.min.toArray(), max: occurrence.mesh.bounds.max.toArray() };
}

/**
 * Build groups from accepted occurrences. Only occurrences carrying S2 repeat
 * identity enter; a non-repeated mesh is left exactly to D1. Eligibility is a
 * geometric predicate on the current scene, so inserting a shelf into a cage or
 * moving an occurrence into another forever invalidates reuse by construction.
 */
export function planAssemblies(
  scene: OpticalScene,
  options: AssemblyPlanOptions & {
    mode: AssemblyMode;
    minInstances: number;
  },
): AssemblyPlan {
  const empty: AssemblyPlan = {
    groups: [],
    localFrames: new Set(),
    groupByPath: new Map(),
    candidatePaths: 0,
    duplicateLocalPatches: 0,
    bytes: 0,
  };
  if (options.mode === 'off') return empty;

  type Candidate = {
    occurrence: BuiltOccurrence;
    path: string;
    repeat: NonNullable<BuiltOccurrence['record']['repeat']>;
    opticsKey: string;
  };
  const byKey = new Map<string, Candidate[]>();
  for (const [path, occurrence] of [...scene.occurrences].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const repeat = occurrence.record.repeat;
    if (!repeat) continue;
    const opticsKey = opticsKeyOf(occurrence);
    const key = JSON.stringify([
      repeat.definitionKey,
      repeat.repeatId ?? 'literal',
      repeat.memberId,
      occurrence.record.mesh,
      opticsKey,
    ]);
    const list = byKey.get(key) ?? [];
    list.push({ occurrence, path, repeat, opticsKey });
    byKey.set(key, list);
  }
  const groups: AssemblyGroup[] = [];
  const localFrames = new Set<string>();
  const groupByPath = new Map<string, AssemblyGroup>();
  let candidatePaths = 0;
  let duplicateLocalPatches = 0;
  const margin = Math.max(0, options.cageMargin);

  for (const [key, list] of [...byKey].sort(([a], [b]) => (a < b ? -1 : 1))) {
    candidatePaths += list.length;
    const prototypeCandidate = list[0]!;
    const localBounds = localBoundsOf(prototypeCandidate.occurrence);
    const localCage = expanded(localBounds, margin);
    const prototypePath = prototypeCandidate.path;
    const excluded = new Map<string, string>();
    const eligible: string[] = [];
    const maps = new Map<string, Int32Array>();
    let worldCage: AssemblyBox | null = null;
    for (const candidate of list) {
      const { occurrence, path } = candidate;
      if (!rigidTransform(occurrence.record.world)) {
        excluded.set(path, 'non-rigid-transform');
        continue;
      }
      const cage: AssemblyCage = {
        local: localCage,
        world: worldAabbOfLocalBox(occurrence, localCage),
        faceArea: 0,
      };
      cage.faceArea = boundaryCellArea(cage.local, 0);
      if (options.hasInternalSource?.(cage.world, occurrence)) {
        excluded.set(path, 'internal-source');
        continue;
      }
      const foreign = foreignIntersectsCage(scene, occurrence, localCage, cage.world);
      if (foreign !== null) {
        excluded.set(path, `cage-intersected:${foreign}`);
        continue;
      }
      eligible.push(path);
      if (worldCage === null) worldCage = cage.world;
      maps.set(path, new Int32Array(0));
    }
    // Auto promotion only where the measured threshold is met; manual modes keep
    // even a single eligible occurrence (useful for the 1-bay crossover witness).
    const promoteCount = options.mode === 'auto' ? Math.max(1, options.minInstances) : 1;
    if (eligible.length < promoteCount) {
      for (const path of eligible) excluded.set(path, 'below-promotion-threshold');
      const group: AssemblyGroup = {
        key,
        definitionKey: prototypeCandidate.repeat.definitionKey,
        repeatId: prototypeCandidate.repeat.repeatId,
        memberId: prototypeCandidate.repeat.memberId,
        meshKey: prototypeCandidate.occurrence.record.mesh,
        opticsKey: prototypeCandidate.opticsKey,
        occurrences: list.map((candidate) => candidate.path),
        eligible: [],
        excluded,
        prototype: prototypePath,
        localPatches: 0,
        map: maps,
      };
      groups.push(group);
      continue;
    }
    for (const path of eligible) localFrames.add(path);
    const group: AssemblyGroup = {
      key,
      definitionKey: prototypeCandidate.repeat.definitionKey,
      repeatId: prototypeCandidate.repeat.repeatId,
      memberId: prototypeCandidate.repeat.memberId,
      meshKey: prototypeCandidate.occurrence.record.mesh,
      opticsKey: prototypeCandidate.opticsKey,
      occurrences: list.map((candidate) => candidate.path),
      eligible,
      excluded,
      prototype: prototypePath,
      localPatches: 0,
      map: maps,
    };
    for (const path of eligible) groupByPath.set(path, group);
    groups.push(group);
  }

  // Promoted groups whose occurrence was excluded are still known but not mapped.
  return {
    groups,
    localFrames,
    groupByPath,
    candidatePaths,
    duplicateLocalPatches,
    bytes: groups.length * 256 + groups.reduce((sum, g) => sum + g.occurrences.length * 96, 0),
  };
}

/** World patch geometry expressed in one occurrence's local frame. */
function localPatchShape(occurrence: BuiltOccurrence, patch: PatchGeometry) {
  const e = occurrence.inverse.elements;
  const point = (x: number, y: number, z: number): Vec3 => [
    e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
    e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
    e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
  ];
  const dir = (x: number, y: number, z: number): Vec3 => {
    const v: Vec3 = [
      e[0]! * x + e[4]! * y + e[8]! * z,
      e[1]! * x + e[5]! * y + e[9]! * z,
      e[2]! * x + e[6]! * y + e[10]! * z,
    ];
    const l = Math.hypot(...v);
    return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : v;
  };
  const triangles = new Float64Array(patch.triangles.length);
  for (let i = 0; i < patch.triangles.length; i += 3) {
    const q = point(patch.triangles[i]!, patch.triangles[i + 1]!, patch.triangles[i + 2]!);
    triangles[i] = q[0];
    triangles[i + 1] = q[1];
    triangles[i + 2] = q[2];
  }
  return {
    area: patch.area,
    centroid: point(...patch.centroid),
    normal: dir(...patch.normal),
    triangles,
  };
}

/** True when two occurrences' patches have congruent local-frame geometry. */
export function congruentLocal(
  prototype: BuiltOccurrence,
  prototypePatch: PatchGeometry,
  occurrence: BuiltOccurrence,
  patch: PatchGeometry,
): boolean {
  const a = localPatchShape(prototype, prototypePatch);
  const b = localPatchShape(occurrence, patch);
  const scale = Math.max(1, ...a.centroid.map(Math.abs), ...b.centroid.map(Math.abs));
  if (Math.abs(a.area - b.area) > 1e-5 * Math.max(1, a.area)) return false;
  if (Math.hypot(a.centroid[0] - b.centroid[0], a.centroid[1] - b.centroid[1], a.centroid[2] - b.centroid[2]) > 1e-4 * scale)
    return false;
  if (a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2] < 1 - 1e-6)
    return false;
  if (a.triangles.length !== b.triangles.length) return false;
  for (let i = 0; i < a.triangles.length; i++)
    if (Math.abs(a.triangles[i]! - b.triangles[i]!) > 1e-4 * scale) return false;
  return true;
}

/**
 * Attach global/local patch maps to a plan after the patch set is built.
 * Groups lose eligibility if a patch was contact-split (no single global block
 * per local patch), if patch counts disagree, or if the local geometry is not
 * congruent in the local frame (a modified member or non-shared range layout).
 */
export function bindAssemblyPlan(
  plan: AssemblyPlan,
  set: PatchSet,
  scene: OpticalScene,
  prototypeLocalPatches: (local: Int32Array) => boolean = () => true,
): AssemblyPlan {
  const groups: AssemblyGroup[] = [];
  const localFrames = new Set<string>();
  const groupByPath = new Map<string, AssemblyGroup>();
  let duplicateLocalPatches = 0;
  for (const group of plan.groups) {
    const eligible: string[] = [];
    const excluded = new Map(group.excluded);
    let prototypeLocal: Int32Array | null = null;
    let prototypeCount = -1;
    let prototypeOccurrence: BuiltOccurrence | null = null;
    let prototypePatches: PatchGeometry[] = [];
    const map = new Map<string, Int32Array>();
    for (const path of group.eligible) {
      const entry = set.occurrences.get(path);
      const occurrence = scene.occurrences.get(path);
      if (!entry || !occurrence) {
        excluded.set(path, 'missing-patch-entry');
        continue;
      }
      if (entry.splits.size > 0) {
        excluded.set(path, 'contact-split');
        continue;
      }
      const count = entry.local.patches.length;
      if (count === 0) {
        excluded.set(path, 'no-opaque-patches');
        continue;
      }
      if (prototypeLocal === null) {
        if (!prototypeLocalPatches(entry.global)) {
          excluded.set(path, 'prototype-ineligible');
          continue;
        }
        const globalMap = new Int32Array(count);
        let ok = true;
        for (let p = 0; p < count; p++) {
          if (entry.global[p]! < 0) {
            ok = false;
            break;
          }
          globalMap[p] = entry.global[p]!;
        }
        if (!ok) {
          excluded.set(path, 'contact-split');
          continue;
        }
        prototypeCount = count;
        prototypeLocal = entry.global;
        prototypeOccurrence = occurrence;
        prototypePatches = Array.from(globalMap, (g) => set.patches[g]!);
        eligible.push(path);
        map.set(path, globalMap);
        continue;
      }
      if (count !== prototypeCount) {
        excluded.set(path, 'discretization-mismatch');
        continue;
      }
      // Local patch maps must cover every local patch exactly once. The local
      // shape must also be congruent with the prototype in the local frame: a
      // member modified without changing its canonical content key (or a stale
      // prototype row) must not be substituted silently.
      const globalMap = new Int32Array(count);
      let ok = true;
      for (let p = 0; p < count; p++) {
        if (entry.global[p]! < 0) {
          ok = false;
          break;
        }
        globalMap[p] = entry.global[p]!;
      }
      if (!ok) {
        excluded.set(path, 'contact-split');
        continue;
      }
      let congruent = prototypeOccurrence !== null;
      if (prototypeOccurrence) {
        for (let p = 0; p < count; p++) {
          if (!congruentLocal(prototypeOccurrence, prototypePatches[p]!, occurrence, set.patches[globalMap[p]!]!)) {
            congruent = false;
            break;
          }
        }
      }
      if (!congruent) {
        excluded.set(path, 'local-geometry-mismatch');
        continue;
      }
      eligible.push(path);
      map.set(path, globalMap);
    }
    const promoted = eligible.length > 0;
    const boundGroup: AssemblyGroup = {
      ...group,
      eligible: promoted ? eligible : [],
      excluded,
      localPatches: promoted ? prototypeCount : 0,
      map,
      prototype: promoted ? eligible[0]! : group.prototype,
    };
    if (promoted) {
      for (const path of eligible) {
        localFrames.add(path);
        groupByPath.set(path, boundGroup);
      }
      duplicateLocalPatches += (eligible.length - 1) * prototypeCount;
    }
    groups.push(boundGroup);
  }
  return {
    ...plan,
    groups,
    localFrames,
    groupByPath,
    duplicateLocalPatches,
    bytes:
      plan.bytes +
      groups.reduce((sum, group) => sum + group.map.size * group.localPatches * 8, 0),
  };
}

/* ----------------------------------------------------------------- boundary cage */

export function boundaryCellArea(local: AssemblyBox, face: number): number {
  const axis = face >> 1;
  const [a, b] = TANGENT_AXES[axis]!;
  const wa = local.max[a]! - local.min[a]!;
  const wb = local.max[b]! - local.min[b]!;
  return (wa * wb) / 4;
}

export function faceCellBounds(local: AssemblyBox, face: number, cell: number): {
  /** Inward-pointing normal of the cage face. */
  inward: Vec3;
  /** Outward-pointing normal of the cage face. */
  outward: Vec3;
  center: Vec3;
  axes: [number, number];
  min: [number, number];
  max: [number, number];
  area: number;
} {
  const axis = face >> 1;
  const positive = (face & 1) === 1;
  const [a, b] = TANGENT_AXES[axis]!;
  const cx = cell & 1;
  const cy = (cell >> 1) & 1;
  const wa = (local.max[a]! - local.min[a]!) / 2;
  const wb = (local.max[b]! - local.min[b]!) / 2;
  const u0 = local.min[a]! + cx * wa;
  const v0 = local.min[b]! + cy * wb;
  const point: [number, number, number] = [
    (local.min[0]! + local.max[0]!) / 2,
    (local.min[1]! + local.max[1]!) / 2,
    (local.min[2]! + local.max[2]!) / 2,
  ];
  point[axis] = positive ? local.max[axis]! : local.min[axis]!;
  point[a] = u0 + wa / 2;
  point[b] = v0 + wb / 2;
  const outward: Vec3 = [0, 0, 0];
  outward[axis] = positive ? 1 : -1;
  const inward: Vec3 = [0, 0, 0];
  inward[axis] = positive ? -1 : 1;
  return {
    inward,
    outward,
    center: point,
    axes: [a, b],
    min: [u0, v0],
    max: [u0 + wa, v0 + wb],
    area: wa * wb,
  };
}

export function boundaryBins(local: AssemblyBox): BoundaryBin[] {
  const bins: BoundaryBin[] = [];
  for (let face = 0; face < BOUNDARY_FACES; face++) {
    for (let cell = 0; cell < BOUNDARY_CELLS_PER_FACE; cell++) {
      const bounds = faceCellBounds(local, face, cell);
      for (let quadrant = 0; quadrant < 4; quadrant++) {
        bins.push({
          index: bins.length,
          face,
          cell,
          quadrant,
          area: bounds.area,
          omega: Math.PI / 4,
          center: bounds.center,
          outward: bounds.outward,
        });
      }
    }
  }
  return bins;
}

/** The bin for a point on `face` with `outwardDir` pointing out of the cage. */
export function boundaryBinAt(
  local: AssemblyBox,
  face: number,
  point: Vec3,
  outwardDir: Vec3,
): number {
  const axis = face >> 1;
  const [a, b] = TANGENT_AXES[axis]!;
  const cx = point[a]! < (local.min[a]! + local.max[a]!) / 2 ? 0 : 1;
  const cy = point[b]! < (local.min[b]! + local.max[b]!) / 2 ? 0 : 1;
  const cell = cx + 2 * cy;
  const su = outwardDir[a]! >= 0 ? 1 : 0;
  const sv = outwardDir[b]! >= 0 ? 1 : 0;
  const quadrant = su + 2 * sv;
  return face * BOUNDARY_BINS_PER_FACE + cell * 4 + quadrant;
}

/** Slab intersection with the local box; returns entry/exit distances and faces. */
export function rayBox(
  local: AssemblyBox,
  origin: Vec3,
  direction: Vec3,
): {
  enter: number;
  exit: number;
  enterFace: number;
  exitFace: number;
  enterAxis: number;
  exitAxis: number;
} | null {
  let near = -Infinity;
  let far = Infinity;
  let enterAxis = -1;
  let exitAxis = -1;
  let enterSign = 0;
  let exitSign = 0;
  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis]!;
    const d = direction[axis]!;
    if (Math.abs(d) < 1e-15) {
      if (o < local.min[axis]! || o > local.max[axis]!) return null;
      continue;
    }
    let t0 = (local.min[axis]! - o) / d;
    let t1 = (local.max[axis]! - o) / d;
    let s0 = 0;
    let s1 = 1;
    if (t0 > t1) {
      [t0, t1] = [t1, t0];
      [s0, s1] = [s1, s0];
    }
    if (t0 > near) {
      near = t0;
      enterAxis = axis;
      enterSign = s0; // 0 = min face, 1 = max face
    }
    if (t1 < far) {
      far = t1;
      exitAxis = axis;
      exitSign = s1;
    }
    if (near > far) return null;
  }
  if (enterAxis < 0) return null;
  return {
    enter: near,
    exit: far,
    enterFace: enterAxis * 2 + enterSign,
    exitFace: exitAxis * 2 + exitSign,
    enterAxis,
    exitAxis,
  };
}

/** Transform a world point/direction into a cage's local frame (rigid placements). */
export function worldToLocalPoint(occurrence: BuiltOccurrence, p: Vec3): Vec3 {
  const e = occurrence.inverse.elements;
  return [
    e[0]! * p[0] + e[4]! * p[1] + e[8]! * p[2] + e[12]!,
    e[1]! * p[0] + e[5]! * p[1] + e[9]! * p[2] + e[13]!,
    e[2]! * p[0] + e[6]! * p[1] + e[10]! * p[2] + e[14]!,
  ];
}

export function worldToLocalDirection(occurrence: BuiltOccurrence, d: Vec3): Vec3 {
  const e = occurrence.inverse.elements;
  const v: Vec3 = [
    e[0]! * d[0] + e[4]! * d[1] + e[8]! * d[2],
    e[1]! * d[0] + e[5]! * d[1] + e[9]! * d[2],
    e[2]! * d[0] + e[6]! * d[1] + e[10]! * d[2],
  ];
  const l = Math.hypot(...v);
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : v;
}

export function localToWorldPoint(occurrence: BuiltOccurrence, p: Vec3): Vec3 {
  const e = occurrence.world.elements;
  return [
    e[0]! * p[0] + e[4]! * p[1] + e[8]! * p[2] + e[12]!,
    e[1]! * p[0] + e[5]! * p[1] + e[9]! * p[2] + e[13]!,
    e[2]! * p[0] + e[6]! * p[1] + e[10]! * p[2] + e[14]!,
  ];
}

export function localToWorldDirection(occurrence: BuiltOccurrence, d: Vec3): Vec3 {
  const e = occurrence.world.elements;
  const v: Vec3 = [
    e[0]! * d[0] + e[4]! * d[1] + e[8]! * d[2],
    e[1]! * d[0] + e[5]! * d[1] + e[9]! * d[2],
    e[2]! * d[0] + e[6]! * d[1] + e[10]! * d[2],
  ];
  const l = Math.hypot(...v);
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : v;
}

/**
 * Sample a uniform cell point and conditional cosine-weighted outward direction
 * in one boundary bin (cage-local). The outgoing radiance bin is indexed by the
 * outward direction quadrant; incoming light uses the reversed direction. `u`
 * uses four independent [0,1) samples.
 */
export function sampleBoundaryBin(
  local: AssemblyBox,
  binIndex: number,
  random: (dimension: number) => number,
): {
  point: Vec3;
  outward: Vec3;
  inward: Vec3;
  face: number;
  cell: number;
  quadrant: number;
} {
  const perFace = BOUNDARY_BINS_PER_FACE;
  const face = Math.floor(binIndex / perFace);
  const rest = binIndex - face * perFace;
  const cell = rest >> 2;
  const quadrant = rest & 3;
  const bounds = faceCellBounds(local, face, cell);
  const [a, b] = bounds.axes;
  const point: [number, number, number] = [bounds.center[0], bounds.center[1], bounds.center[2]];
  point[a] = bounds.min[0] + random(0) * (bounds.max[0] - bounds.min[0]);
  point[b] = bounds.min[1] + random(1) * (bounds.max[1] - bounds.min[1]);
  const u = random(2);
  const r = Math.sqrt(u);
  const phi = (Math.PI / 2) * random(3);
  const signA = quadrant & 1 ? 1 : -1;
  const signB = (quadrant >> 1) & 1 ? 1 : -1;
  const ta = signA * r * Math.cos(phi);
  const tb = signB * r * Math.sin(phi);
  const normal = Math.sqrt(Math.max(0, 1 - u));
  const axis = face >> 1;
  const outward: [number, number, number] = [0, 0, 0];
  outward[a] = ta;
  outward[b] = tb;
  outward[axis] = normal * bounds.outward[axis]!;
  const inward: Vec3 = [-outward[0], -outward[1], -outward[2]];
  return { point, outward, inward, face, cell, quadrant };
}
