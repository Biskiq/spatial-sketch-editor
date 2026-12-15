/**
 * X1 · the World's style overlay: surface-clipped pigment and keyed contour ink.
 *
 * The treatment is **geometry with a pigment blend**, not a screen filter:
 *
 * - every mark is clipped to the chart's real triangles before it is drawn, so
 *   pigment cannot cross a reveal, leave a wall or bridge an opening. A fold or
 *   a curved part is followed fragment by fragment, in each triangle's plane;
 * - the blend multiplies the **already shaded, tone-mapped frame colour** by the
 *   pigment. The renderer writes an sRGB-encoded target, so the multiply is a
 *   display-space pigment law, not a scene-linear one. The pigment itself is
 *   chosen from scene-relative linear illumination: `tonal.ts` bands the light
 *   field continuously and `bounce.ts` applies an artistic gain to separately
 *   retained contributions exactly once;
 * - LOD reads the **actual projected footprint** (`fwidth` of world position),
 *   never camera distance. A refined mark fades over a finite pixel range, and a
 *   mark below a pixel is prefiltered by coverage instead of aliasing;
 * - ink is a world-metre ribbon. Keyed boundaries and creases always draw; a
 *   smooth shared edge draws only at a view-facing silhouette sign change, so
 *   arbitrary tessellation never appears as a crease;
 * - the overlay lives on `STYLE_RENDER_LAYER`, casts and receives no shadow, is
 *   not pickable and is never registered for a reflection, a bounce or an
 *   optical capture. It cannot enter a physical AOV.
 *
 * Geometry is presentation-derived and rebuilt only when the accepted surface
 * or the recipe changes. A frame costs two draws and no per-frame CPU work.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  OneFactor,
  SrcColorFactor,
  ZeroFactor,
} from "three";
import { NodeMaterial } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  fwidth,
  positionGeometry,
  sin,
  smoothstep,
  vec3,
} from "three/tsl";
import type { StyleLayout, StyleMark } from "./marks";
import { footprintArea } from "./footprint";
import { stylePigment } from "./palette";
import { STYLE_TONE_MAX } from "./recipe";
import type { StyleRecipe } from "./recipe";
import { tonalLevel } from "./tonal";
import { STYLE_RENDER_LAYER } from "$lib/render/render-layers";

export type StyleOverlayStats = {
  readonly marks: number;
  /** Footprint fragments after chart clipping. */
  readonly fragments: number;
  readonly vertices: number;
  readonly segments: number;
  readonly levels: readonly number[];
  /** GPU bytes held by the vertex and index attributes. */
  readonly instanceBytes: number;
  readonly builds: number;
  readonly lastBuildMilliseconds: number;
  readonly visible: boolean;
};

export type StyleOverlay = {
  readonly object3d: Group;
  update(layout: StyleLayout, recipe: StyleRecipe): void;
  clear(): void;
  stats(): StyleOverlayStats;
  dispose(): void;
};

/** Ink as a pigment multiplier: cool in print, warm and lighter in paint. */
const PRINT_INK: readonly [number, number, number] = [0.05, 0.055, 0.075];
const PAINT_INK: readonly [number, number, number] = [0.3, 0.22, 0.17];

const clampPigment = (value: number): number =>
  Math.min(0.985, Math.max(0.04, value));

/** A stable scene-relative reference: the upper decile of the sampled field. */
function illuminationReference(marks: readonly StyleMark[]): number {
  const samples: number[] = [];
  for (let index = 0; index < marks.length; index += 7) {
    const value = marks[index]!.illumination;
    if (value > 0 && Number.isFinite(value)) samples.push(value);
  }
  if (samples.length === 0) return 0;
  samples.sort((a, b) => a - b);
  return samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.9))] ?? 0;
}

/** Light warmth in [-1, 1]: a warm key warms the pigment, a cool fill cools it. */
function lightWarmth(tint: readonly [number, number, number]): number {
  const sum = tint[0] + tint[1] + tint[2];
  return sum > 1e-9 ? Math.min(1, Math.max(-1, (tint[0] - tint[2]) / sum)) : 0;
}

/**
 * The one mark material. Its output is a per-pixel multiplier:
 * `1 − coverage·strength·(1 − pigment)`, blended as `destination × source`.
 * A feathered edge therefore approaches an exact identity, so a soft dab never
 * has a visible box.
 */
function createMarkMaterial(painted: boolean): NodeMaterial {
  const material = new NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  material.depthTest = true;
  material.side = DoubleSide;
  material.blending = CustomBlending;
  material.blendSrc = ZeroFactor;
  material.blendDst = SrcColorFactor;
  material.blendSrcAlpha = OneFactor;
  material.blendDstAlpha = ZeroFactor;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -2;
  material.polygonOffsetUnits = -2;
  material.toneMapped = false;

  const uvAttribute = attribute("aStyleUv", "vec2");
  const parameters = attribute("aStyleParams", "vec4");
  const pigment = attribute("aStylePigment", "vec3");
  const phase = attribute("aStylePhase", "float");
  const centred = uvAttribute;
  // The world size of one pixel, from the actual projected footprint.
  // Derivatives exist only after rasterisation. The whole multiplier is a
  // fragment expression (all inputs are per-vertex attributes), so it is not
  // hoisted into the vertex stage.
  const pixelSpan = fwidth(positionGeometry).length().max(1e-6);
  const markPixels = parameters.w.div(pixelSpan);
  const threshold = parameters.z;
  // Level 0 has threshold 0 and never fades; a refinement fades continuously.
  const lower = threshold.mul(0.6);
  const lod = smoothstep(lower, threshold.mul(1.4).max(lower.add(1e-4)), markPixels);
  // Distant coverage: a mark below a pixel keeps its average weight instead of
  // flickering between a full dab and nothing.
  const prefilter = clamp(markPixels.mul(0.6), 0.18, 1);
  const soft = parameters.y;
  const body = painted
    ? smoothstep(float(1.0), float(0.93).sub(soft.mul(0.05)), centred.length())
    : smoothstep(float(1.0), float(0.968).sub(soft.mul(0.02)), centred.length());
  // A loaded brush leaves parallel bristle lanes; a pen leaves three striations.
  // Both are keyed to the stroke's own width, so a clipped fragment keeps them.
  const bristle = painted
    ? float(0.45).add(
        float(0.55).mul(
          sin(centred.y.mul(15.2).add(phase.mul(6.2831853))),
        ),
      )
    : smoothstep(
        float(0.42),
        float(0.92),
        sin(centred.y.mul(9.2)).mul(0.5).add(0.5),
      ).mul(0.85).add(0.15);
  const taper = painted
    ? smoothstep(float(1.0), float(0.9), centred.x.abs())
    : smoothstep(float(1.0), float(0.955), centred.x.abs());
  // A painted stroke is a solid load with bristle texture inside it: alpha
  // holes would read as a blurred wash once eight strokes overlap.
  const coverage = body.mul(taper).mul(lod).mul(prefilter).mul(painted ? float(1) : bristle);
  const load = painted
    ? float(0.82).add(float(0.3).mul(sin(phase.mul(19.7))))
    : float(0.9).add(float(0.16).mul(sin(phase.mul(13.1))));
  const texture = painted ? float(0.82).add(bristle.mul(0.18)) : float(1);
  const multiplier = parameters.x.mul(load).mul(texture).mul(vec3(1).sub(pigment)).mul(coverage);
  material.colorNode = vec3(1).sub(multiplier);
  return material;
}

function createInkMaterial(recipe: StyleRecipe): NodeMaterial {
  const material = new NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  material.depthTest = true;
  material.side = DoubleSide;
  material.toneMapped = false;
  material.blending = CustomBlending;
  material.blendSrc = ZeroFactor;
  material.blendDst = SrcColorFactor;
  material.blendSrcAlpha = OneFactor;
  material.blendDstAlpha = ZeroFactor;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -4;
  material.polygonOffsetUnits = -4;
  const ink = recipe.kind === "illustrated" ? PRINT_INK : PAINT_INK;
  const strength = recipe.edge * (recipe.kind === "illustrated" ? 1 : 0.62);
  const across = attribute("aStyleAcross", "float").abs();
  const mode = attribute("aStyleMode", "float");
  const n1 = attribute("aStyleN1", "vec3");
  const n2 = attribute("aStyleN2", "vec3");
  const view = cameraPosition.sub(positionGeometry).normalize();
  // A silhouette is a sign change of the two adjacent face normals. The
  // transition is finite, so a rotating curved surface fades its contour on
  // instead of popping it.
  const facing = dot(n1, view).mul(dot(n2, view));
  const silhouette = float(1).sub(smoothstep(float(-0.05), float(0.05), facing));
  const show = float(1).sub(mode).add(mode.mul(silhouette));
  const edge = smoothstep(float(1), float(0.2), across);
  const coverage = edge.mul(show).mul(strength);
  material.colorNode = vec3(
    float(1).sub(coverage.mul(1 - ink[0])),
    float(1).sub(coverage.mul(1 - ink[1])),
    float(1).sub(coverage.mul(1 - ink[2])),
  );
  return material;
}

type GeometryBuild = {
  readonly mesh: Mesh;
  readonly fragments: number;
  readonly vertices: number;
  readonly levels: Set<number>;
  readonly bytes: number;
  readonly coverage: number;
};

function buildMarkMesh(
  layout: StyleLayout,
  recipe: StyleRecipe,
): GeometryBuild {
  const reference = illuminationReference(layout.marks);
  const strengthScale = 1;
  const levels = new Set<number>();
  let fragments = 0;
  let vertices = 0;
  let coverage = 0;
  for (const mark of layout.marks) {
    levels.add(mark.level);
    fragments += mark.footprints.length;
    for (const footprint of mark.footprints) {
      vertices += footprint.vertices.length;
      coverage += footprintArea(footprint);
    }
  }
  const position = new Float32Array(vertices * 3);
  const normal = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const pigment = new Float32Array(vertices * 3);
  const parameters = new Float32Array(vertices * 4);
  const phase = new Float32Array(vertices);
  const indices = new Uint32Array(Math.max(0, (vertices - fragments * 2) * 3));
  let vertex = 0;
  let index = 0;
  for (const mark of layout.marks) {
    const level = tonalLevel(
      reference > 0 ? Math.min(1, mark.illumination / reference) : 0.5,
      { bands: 4, width: 0.35 },
    );
    const warmth = lightWarmth(mark.lightTint);
    // Light warms a painted stroke, shade cools it; the mark's own stable
    // temperature only breaks exact ties.
    const family = Math.max(
      -1,
      Math.min(
        1,
        recipe.kind === "painterly"
          ? mark.family * 0.55 + warmth * 0.4 + (level - 0.5) * 1.4
          : mark.family * 0.7 + warmth * 0.3,
      ),
    );
    let rgb = stylePigment([1, 1, 1], family, mark.density, recipe.palette);
    if (recipe.kind === "painterly") {
      // Paint thins towards the light and keeps its body in shade: a painted
      // value hierarchy, not a uniform tint over the whole room.
      const paintAmount = 1.05 - 0.22 * level;
      rgb = [
        1 - (1 - rgb[0]) * paintAmount,
        1 - (1 - rgb[1]) * paintAmount,
        1 - (1 - rgb[2]) * paintAmount,
      ];
    }
    // The tonal model is applied exactly once: shade carries ink, light thins
    // it. A bright wall keeps paper; a shadow keeps its weight.
    const inkLoad = 1 - level;
    const tonalAmount = Math.min(STYLE_TONE_MAX, recipe.tone);
    const layerStrength = mark.layer === 1 ? (recipe.kind === "painterly" ? 0.32 : 0.3) : 1;
    const tonalLoad =
      recipe.kind === "painterly"
        ? 1
        : 0.12 + (0.9 + 0.35 * tonalAmount) * inkLoad * inkLoad;
    const strength =
      strengthScale * (0.55 + 0.45 * mark.density) * tonalLoad * layerStrength;
    const threshold =
      mark.level === 0
        ? 0
        : Math.max(1.5, recipe.markMeters * 45) * 2 ** (1 - mark.level);
    const markPhase =
      (mark.family * 0.37 + mark.density * 0.61 + mark.level * 0.19) % 1;
    for (const footprint of mark.footprints) {
      const first = vertex;
      for (let corner = 0; corner < footprint.vertices.length; corner += 1) {
        const point = footprint.vertices[corner]!;
        position[vertex * 3] = point.position[0];
        position[vertex * 3 + 1] = point.position[1];
        position[vertex * 3 + 2] = point.position[2];
        normal[vertex * 3] = footprint.normal[0];
        normal[vertex * 3 + 1] = footprint.normal[1];
        normal[vertex * 3 + 2] = footprint.normal[2];
        uv[vertex * 2] = point.uv[0];
        uv[vertex * 2 + 1] = point.uv[1];
        pigment[vertex * 3] = clampPigment(rgb[0]);
        pigment[vertex * 3 + 1] = clampPigment(rgb[1]);
        pigment[vertex * 3 + 2] = clampPigment(rgb[2]);
        parameters[vertex * 4] = strength;
        parameters[vertex * 4 + 1] =
          recipe.kind === "illustrated"
            ? mark.layer === 1
              ? 0.7
              : 0.08
            : mark.layer === 1
              ? 0.7
              : 0.34;
        parameters[vertex * 4 + 2] = threshold;
        parameters[vertex * 4 + 3] = Math.max(0.002, mark.widthMeters);
        phase[vertex] = markPhase;
        vertex += 1;
      }
      for (let corner = 1; corner + 1 < footprint.vertices.length; corner += 1) {
        indices[index] = first;
        indices[index + 1] = first + corner;
        indices[index + 2] = first + corner + 1;
        index += 3;
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setAttribute("normal", new BufferAttribute(normal, 3));
  geometry.setAttribute("aStyleUv", new BufferAttribute(uv, 2));
  geometry.setAttribute("aStylePigment", new BufferAttribute(pigment, 3));
  geometry.setAttribute("aStyleParams", new BufferAttribute(parameters, 4));
  geometry.setAttribute("aStylePhase", new BufferAttribute(phase, 1));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  const mesh = new Mesh(geometry, createMarkMaterial(recipe.kind === "painterly"));
  mesh.name = "StyleOverlayMarks";
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;
  mesh.layers.set(STYLE_RENDER_LAYER);
  mesh.raycast = () => {};
  const bytes =
    position.byteLength +
    normal.byteLength +
    uv.byteLength +
    pigment.byteLength +
    parameters.byteLength +
    phase.byteLength +
    indices.byteLength;
  return { mesh, fragments, vertices, levels, bytes, coverage };
}

function buildInkMesh(
  layout: StyleLayout,
  recipe: StyleRecipe,
): { mesh: Mesh; segments: number; bytes: number } | null {
  if (layout.segments.length === 0 || recipe.edge <= 0.015) return null;
  // A ribbon in world metres: polygon offset lets it win the depth test against
  // its own surface without leaking through the wall behind.
  const strength = recipe.edge * (recipe.kind === "illustrated" ? 1 : 0.62);
  const halfWidth = 0.004 + 0.009 * recipe.edge;
  const count = layout.segments.length;
  const positions = new Float32Array(count * 12);
  const across = new Float32Array(count * 4);
  const modes = new Float32Array(count * 4);
  const n1s = new Float32Array(count * 12);
  const n2s = new Float32Array(count * 12);
  const indices: number[] = [];
  const side = [0, 0, 0] as [number, number, number];
  for (let index = 0; index < count; index += 1) {
    const segment = layout.segments[index]!;
    const dx = segment.b[0] - segment.a[0];
    const dy = segment.b[1] - segment.a[1];
    const dz = segment.b[2] - segment.a[2];
    const length = Math.hypot(dx, dy, dz) || 1;
    const ux = dx / length;
    const uy = dy / length;
    const uz = dz / length;
    side[0] = segment.normal[1] * uz - segment.normal[2] * uy;
    side[1] = segment.normal[2] * ux - segment.normal[0] * uz;
    side[2] = segment.normal[0] * uy - segment.normal[1] * ux;
    const sideLength = Math.hypot(side[0], side[1], side[2]) || 1;
    const sx = (side[0] / sideLength) * halfWidth;
    const sy = (side[1] / sideLength) * halfWidth;
    const sz = (side[2] / sideLength) * halfWidth;
    const base = index * 12;
    positions[base] = segment.a[0] - sx;
    positions[base + 1] = segment.a[1] - sy;
    positions[base + 2] = segment.a[2] - sz;
    positions[base + 3] = segment.a[0] + sx;
    positions[base + 4] = segment.a[1] + sy;
    positions[base + 5] = segment.a[2] + sz;
    positions[base + 6] = segment.b[0] + sx;
    positions[base + 7] = segment.b[1] + sy;
    positions[base + 8] = segment.b[2] + sz;
    positions[base + 9] = segment.b[0] - sx;
    positions[base + 10] = segment.b[1] - sy;
    positions[base + 11] = segment.b[2] - sz;
    const mode = segment.adjacent === undefined ? 0 : 1;
    const first = segment.adjacent?.[0] ?? segment.normal;
    const second = segment.adjacent?.[1] ?? segment.normal;
    for (let corner = 0; corner < 4; corner += 1) {
      const slot = index * 4 + corner;
      across[slot] = corner === 0 || corner === 3 ? 1 : -1;
      modes[slot] = mode;
      n1s[slot * 3] = first[0];
      n1s[slot * 3 + 1] = first[1];
      n1s[slot * 3 + 2] = first[2];
      n2s[slot * 3] = second[0];
      n2s[slot * 3 + 1] = second[1];
      n2s[slot * 3 + 2] = second[2];
    }
    const vertex = index * 4;
    indices.push(vertex, vertex + 1, vertex + 2, vertex, vertex + 2, vertex + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("aStyleAcross", new Float32BufferAttribute(across, 1));
  geometry.setAttribute("aStyleMode", new Float32BufferAttribute(modes, 1));
  geometry.setAttribute("aStyleN1", new Float32BufferAttribute(n1s, 3));
  geometry.setAttribute("aStyleN2", new Float32BufferAttribute(n2s, 3));
  geometry.setIndex(indices);
  const mesh = new Mesh(geometry, createInkMaterial(recipe));
  mesh.name = "StyleOverlayInk";
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.layers.set(STYLE_RENDER_LAYER);
  mesh.raycast = () => {};
  return {
    mesh,
    segments: count,
    bytes:
      positions.byteLength +
      across.byteLength +
      modes.byteLength +
      n1s.byteLength +
      n2s.byteLength +
      indices.length * 4,
  };
}

export function createStyleOverlay(): StyleOverlay {
  const object3d = new Group();
  object3d.name = "StyleOverlay";
  let marks: Mesh | null = null;
  let lines: Mesh | null = null;
  let stats: StyleOverlayStats = {
    marks: 0,
    fragments: 0,
    vertices: 0,
    segments: 0,
    levels: [],
    instanceBytes: 0,
    builds: 0,
    lastBuildMilliseconds: 0,
    visible: false,
  };
  let disposed = false;

  function releaseMesh(): void {
    for (const mesh of [marks, lines]) {
      if (mesh === null) continue;
      object3d.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as NodeMaterial).dispose();
    }
    marks = null;
    lines = null;
  }

  function clear(): void {
    releaseMesh();
    stats = {
      ...stats,
      marks: 0,
      fragments: 0,
      vertices: 0,
      segments: 0,
      levels: [],
      instanceBytes: 0,
      visible: false,
    };
    object3d.visible = false;
  }

  return {
    object3d,

    update(layout, recipe) {
      if (disposed) return;
      const started = performance.now();
      releaseMesh();
      const count = layout.marks.length;
      if (count === 0) {
        clear();
        return;
      }
      const built = buildMarkMesh(layout, recipe);
      object3d.add(built.mesh);
      marks = built.mesh;
      const ink = buildInkMesh(layout, recipe);
      if (ink !== null) {
        object3d.add(ink.mesh);
        lines = ink.mesh;
      }
      object3d.visible = true;
      stats = {
        marks: count,
        fragments: built.fragments,
        vertices: built.vertices,
        segments: ink?.segments ?? 0,
        levels: [...built.levels].sort((a, b) => a - b),
        instanceBytes: built.bytes + (ink?.bytes ?? 0),
        builds: stats.builds + 1,
        lastBuildMilliseconds: performance.now() - started,
        visible: true,
      };
    },

    clear,

    stats: () => stats,

    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
      object3d.removeFromParent();
    },
  };
}

/** The overlay's draw cost on one styled frame: two draws, zero physics. */
export function styleOverlayDraws(stats: StyleOverlayStats): number {
  return (stats.marks > 0 ? 1 : 0) + (stats.segments > 0 ? 1 : 0);
}
