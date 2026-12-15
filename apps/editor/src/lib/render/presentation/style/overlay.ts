/**
 * X1 · the World's style overlay: instanced pigment marks and keyed ink lines.
 *
 * The treatment is **geometry with a pigment blend**, not a screen filter:
 *
 * - every mark is a quad in world metres, attached to the chart point S1
 *   evaluated, so the depth buffer occludes it exactly as it occludes the wall;
 * - the blend multiplies the **already shaded, tone-mapped frame colour** by the
 *   pigment. The renderer writes an sRGB-encoded target, so the multiply is a
 *   display-space pigment law, not a scene-linear one. The mark still inherits
 *   the surface's material colour and its current illumination, and a relight
 *   changes it continuously with no second lighting solve, no per-frame
 *   sampling and no temporal history;
 * - the ink lines are the chart's keyed physical boundaries and creases;
 * - the overlay lives on `STYLE_RENDER_LAYER`, casts and receives no shadow, is
 *   not pickable and is never registered for a reflection, a bounce or an
 *   optical capture. It cannot enter a physical AOV.
 *
 * Instance data is presentation-derived and rebuilt only when the accepted
 * geometry or the recipe changes. A frame costs one instanced draw and one line
 * draw; no per-frame CPU work and no readback.
 */
import {
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OneFactor,
  SrcColorFactor,
  ZeroFactor,
} from "three";
import { NodeMaterial } from "three/webgpu";
import {
  attribute,
  cameraPosition,
  float,
  positionGeometry,
  sin,
  smoothstep,
  uv,
  vec3,
} from "three/tsl";
import type { StyleLayout, StyleSegment } from "./marks";
import { stylePigment } from "./palette";
import type { StyleRecipe } from "./recipe";
import { STYLE_RENDER_LAYER } from "$lib/render/render-layers";

export type StyleOverlayStats = {
  readonly marks: number;
  readonly segments: number;
  readonly levels: readonly number[];
  /** GPU bytes held by the overlay's instance and line attributes. */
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
/**
 * Per mark: a placement frame (origin + length, tangent + width, normal + LOD
 * level), the pigment and the coverage/fade parameters. Five instanced vec4s on
 * top of a unit quad — inside the eight-vertex-buffer limit of WebGPU, which a
 * per-instance matrix plus six separate attributes is not.
 */
const MARK_FLOATS = 16 + 3 + 4;

function clampPigment(value: number): number {
  return Math.min(0.985, Math.max(0.04, value));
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
  // The blend is a multiplier, so it must not pass through a tone curve: 1.0
  // has to mean "leave the shaded surface exactly as it is".
  material.toneMapped = false;

  // The quad's per-instance placement: origin, tangent·length, bitangent·width.
  const frame = attribute("aStyleFrame", "vec4");
  const frame2 = attribute("aStyleFrame2", "vec4");
  const frame3 = attribute("aStyleFrame3", "vec4");
  const parameters = attribute("aStyleParams", "vec4");
  const pigment = attribute("aStylePigment", "vec3");
  const tangent = frame2.xyz;
  const bitangent = frame3.xyz.cross(tangent).normalize();
  const worldPosition = frame.xyz
    .add(tangent.mul(positionGeometry.x.mul(frame.w)))
    .add(bitangent.mul(positionGeometry.y.mul(frame2.w)));
  material.positionNode = worldPosition;
  const distance = worldPosition.sub(cameraPosition).length();
  const fade = smoothstep(parameters.z, parameters.w, distance);
  // The fragment stage may not read an instanced attribute, so the pigment
  // multiplier and the edge softness cross the stage boundary as varyings.
  const multiplier = parameters.x
    .mul(float(1).sub(fade))
    .mul(vec3(1).sub(pigment))
    .toVarying();
  const softVarying = parameters.y.toVarying();
  const centred = uv().sub(0.5).mul(2);
  const inner = float(0.86).sub(softVarying.mul(0.8));
  const body = smoothstep(float(0.99), inner, centred.length());
  // A loaded flat brush, not a soft dot: a slightly tapered body with bristle
  // bands across the width. The phase is a stable per-mark attribute, so two
  // dabs never share a grain and nothing flickers.
  const phase = frame3.w.toVarying();
  const taper = smoothstep(float(1), float(0.88), centred.x.abs());
  const bristle = float(0.82).add(
    float(0.18).mul(sin(centred.y.mul(2.5).add(phase).mul(6.2831853))),
  );
  const coverage = painted ? body.mul(taper).mul(bristle) : body;
  material.colorNode = vec3(1).sub(multiplier.mul(coverage));
  return material;
}

function buildMarkMesh(
  layout: StyleLayout,
  recipe: StyleRecipe,
  material: NodeMaterial,
): { mesh: Mesh; levels: Set<number> } {
  const count = layout.marks.length;
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute(
    "position",
    new Float32BufferAttribute(
      [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
      3,
    ),
  );
  geometry.setAttribute(
    "uv",
    new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const pigment = new Float32Array(count * 3);
  const frame = new Float32Array(count * 4);
  const frame2 = new Float32Array(count * 4);
  const frame3 = new Float32Array(count * 4);
  const parameters = new Float32Array(count * 4);
  const strengthScale = recipe.kind === "illustrated" ? 0.8 : 0.45;
  const softness = recipe.kind === "illustrated" ? 0.2 : 0.4;
  const levels = new Set<number>();
  for (let index = 0; index < count; index += 1) {
    const mark = layout.marks[index]!;
    levels.add(mark.level);
    const rgb = stylePigment(
      [1, 1, 1],
      mark.family,
      mark.density,
      recipe.palette,
    );
    pigment[index * 3] = clampPigment(rgb[0]);
    pigment[index * 3 + 1] = clampPigment(rgb[1]);
    pigment[index * 3 + 2] = clampPigment(rgb[2]);
    frame[index * 4] = mark.position[0];
    frame[index * 4 + 1] = mark.position[1];
    frame[index * 4 + 2] = mark.position[2];
    frame[index * 4 + 3] = mark.lengthMeters;
    frame2[index * 4] = mark.tangent[0];
    frame2[index * 4 + 1] = mark.tangent[1];
    frame2[index * 4 + 2] = mark.tangent[2];
    frame2[index * 4 + 3] = mark.widthMeters;
    frame3[index * 4] = mark.normal[0];
    frame3[index * 4 + 1] = mark.normal[1];
    frame3[index * 4 + 2] = mark.normal[2];
    frame3[index * 4 + 3] = (mark.family + 1) / 2;
    // Level 0 is the backbone and never fades. A refinement level is extra
    // detail, visible only while its cells subtend enough pixels.
    const threshold =
      mark.level === 0
        ? null
        : Math.max(1.5, recipe.markMeters * 45) * 2 ** (1 - mark.level);
    parameters[index * 4] = strengthScale * (0.7 + 0.3 * mark.density);
    parameters[index * 4 + 1] = softness;
    parameters[index * 4 + 2] = threshold ?? 1e9;
    parameters[index * 4 + 3] = threshold === null ? 1e9 + 1 : threshold * 2;
  }
  geometry.setAttribute("aStyleFrame", new InstancedBufferAttribute(frame, 4));
  geometry.setAttribute(
    "aStyleFrame2",
    new InstancedBufferAttribute(frame2, 4),
  );
  geometry.setAttribute(
    "aStyleFrame3",
    new InstancedBufferAttribute(frame3, 4),
  );
  geometry.setAttribute(
    "aStyleParams",
    new InstancedBufferAttribute(parameters, 4),
  );
  geometry.setAttribute(
    "aStylePigment",
    new InstancedBufferAttribute(pigment, 3),
  );
  geometry.instanceCount = count;
  const mesh = new Mesh(geometry, material);
  mesh.name = "StyleOverlayMarks";
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;
  mesh.layers.set(STYLE_RENDER_LAYER);
  mesh.raycast = () => {};
  return { mesh, levels };
}

function buildInkMesh(
  segments: readonly StyleSegment[],
  recipe: StyleRecipe,
): { mesh: Mesh; material: NodeMaterial } | null {
  if (segments.length === 0 || recipe.edge <= 0.015) return null;
  // A one-pixel line is neither metric nor reliable on a coplanar surface.
  // Ink is a ribbon in world metres: polygon offset lets it win the depth
  // test against its own surface without leaking through the wall behind.
  const ink = recipe.kind === "illustrated" ? PRINT_INK : PAINT_INK;
  const strength = recipe.edge * (recipe.kind === "illustrated" ? 0.8 : 0.5);
  const halfWidth = 0.0025 + 0.0035 * recipe.edge;
  const positions = new Float32Array(segments.length * 12);
  const indices: number[] = [];
  const side = [0, 0, 0] as [number, number, number];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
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
    const vertex = index * 4;
    indices.push(
      vertex,
      vertex + 1,
      vertex + 2,
      vertex,
      vertex + 2,
      vertex + 3,
    );
  }
  const lineGeometry = new BufferGeometry();
  lineGeometry.setAttribute(
    "position",
    new Float32BufferAttribute(positions, 3),
  );
  lineGeometry.setIndex(indices);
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
  material.colorNode = vec3(
    1 - strength * (1 - ink[0]),
    1 - strength * (1 - ink[1]),
    1 - strength * (1 - ink[2]),
  );
  const line = new Mesh(lineGeometry, material);
  line.name = "StyleOverlayInk";
  line.frustumCulled = false;
  line.renderOrder = 3;
  line.layers.set(STYLE_RENDER_LAYER);
  line.raycast = () => {};
  return { mesh: line, material };
}

export function createStyleOverlay(): StyleOverlay {
  const object3d = new Group();
  object3d.name = "StyleOverlay";
  let marks: Mesh | null = null;
  let lines: Mesh | null = null;
  let material: NodeMaterial | null = null;
  let materialKind: string | null = null;
  let lineMaterial: NodeMaterial | null = null;
  let stats: StyleOverlayStats = {
    marks: 0,
    segments: 0,
    levels: [],
    instanceBytes: 0,
    builds: 0,
    lastBuildMilliseconds: 0,
    visible: false,
  };
  let disposed = false;

  function releaseMesh(): void {
    if (marks !== null) {
      object3d.remove(marks);
      marks.geometry.dispose();
      marks.dispose();
      marks = null;
    }
    if (lines !== null) {
      object3d.remove(lines);
      lines.geometry.dispose();
      lines = null;
    }
    lineMaterial?.dispose();
    lineMaterial = null;
  }

  function clear(): void {
    releaseMesh();
    stats = {
      ...stats,
      marks: 0,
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
      if (material === null || materialKind !== recipe.kind) {
        material?.dispose();
        material = createMarkMaterial(recipe.kind === "painterly");
        materialKind = recipe.kind;
      }
      const count = layout.marks.length;
      if (count === 0) {
        clear();
        return;
      }
      const built = buildMarkMesh(layout, recipe, material);
      object3d.add(built.mesh);
      marks = built.mesh;
      const ink = buildInkMesh(layout.segments, recipe);
      if (ink !== null) {
        object3d.add(ink.mesh);
        lines = ink.mesh;
        lineMaterial = ink.material;
      }
      const segmentCount = ink === null ? 0 : layout.segments.length;
      object3d.visible = true;
      stats = {
        marks: count,
        segments: segmentCount,
        levels: [...built.levels].sort((a, b) => a - b),
        instanceBytes: count * MARK_FLOATS * 4 + segmentCount * 12 * 4,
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
      material?.dispose();
      material = null;
      object3d.removeFromParent();
    },
  };
}

/** The overlay's draw cost on one styled frame: two draws, zero physics. */
export function styleOverlayDraws(stats: StyleOverlayStats): number {
  return (stats.marks > 0 ? 1 : 0) + (stats.segments > 0 ? 1 : 0);
}
