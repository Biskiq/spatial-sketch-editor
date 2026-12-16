/**
 * X1 · browser qualification harness.
 *
 * Renders the same World physically, illustrated and painterly on a real
 * renderer (WebGPU, or WebGL2 through `forceWebGL`), so the plates show the
 * production overlay code and the measurements come from the GPU path the app
 * uses. The test owns no material or mark logic of its own.
 */
import {
  AmbientLight,
  BufferGeometry,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  Color,
  Group,
  MeshBasicMaterial,
  PlaneGeometry,
  RGBAFormat,
  RenderTarget,
  UnsignedByteType,
} from "three";
import { MeshStandardNodeMaterial, WebGPURenderer } from "three/webgpu";
import { createStyleOverlay } from "$lib/render/presentation/style/overlay";
import {
  chartStyleLayout,
  type StyleLayout,
} from "$lib/render/presentation/style/marks";
import {
  normalizeStyleRecipe,
  STYLE_PRESETS,
  type StyleRecipe,
} from "$lib/render/presentation/style/recipe";
import { STYLE_RENDER_LAYER } from "$lib/render/render-layers";
import { createWorldOpticalQueries } from "$lib/render/optics/client";
import { registerOpticalEntity } from "$lib/render/optics/identity";
import { solvePresentationProbe } from "$lib/render/illumination/probe";
import { illuminationFieldIdentity, type IlluminationField } from "$lib/render/illumination/field";
import {
  artisticBounceEnabled,
  sampleStyleIllumination,
} from "$lib/render/presentation/style/illumination";
import {
  IMPORTED_PIN,
  ROOM,
  importedDomains,
  roomDomains,
} from "./world";

type Plate = {
  readonly name: string;
  readonly marks: number;
  readonly fragments: number;
  readonly vertices: number;
  readonly segments: number;
  readonly instanceBytes: number;
  readonly frameMilliseconds: number;
};

const query = new URLSearchParams(location.search);
const forceWebGL = query.get("forceWebgl") === "1";
const canvas = document.createElement("canvas");
canvas.style.width = "100%";
canvas.style.height = "100%";
document.body.appendChild(canvas);

const renderer = new WebGPURenderer({ canvas, antialias: true, forceWebGL });
await renderer.init();
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);

const scene = new Scene();
scene.background = new Color("#1b1d20");
const aspect = innerWidth / innerHeight;
const perspective = new PerspectiveCamera(58, aspect, 0.05, 100);
const orthographic = new OrthographicCamera(
  -2.2 * aspect,
  2.2 * aspect,
  2.2,
  -2.2,
  0.05,
  100,
);
for (const lens of [perspective, orthographic]) {
  lens.layers.enable(0);
  lens.layers.enable(STYLE_RENDER_LAYER);
}
let camera: PerspectiveCamera | OrthographicCamera = perspective;

let openingShift = 0;
let imported = { pin: IMPORTED_PIN, x: 0 };
function buildDomains() {
  return [...roomDomains(openingShift), ...importedDomains(imported)];
}
let domains = buildDomains();
const surface = new MeshStandardNodeMaterial({
  color: "#d9d2c6",
  roughness: 0.86,
  metalness: 0,
  side: DoubleSide,
});
const panelMaterial = new MeshStandardNodeMaterial({
  color: "#b9aca0",
  roughness: 0.8,
  metalness: 0,
  side: DoubleSide,
});
const maskMaterial = new MeshStandardNodeMaterial({
  color: "#ffffff",
  emissive: "#ffffff",
  roughness: 1,
  metalness: 0,
  side: DoubleSide,
});
const surfaceGroup = new Group();
scene.add(surfaceGroup);
let maskVisible = false;

function rebuildSurfaces(): void {
  for (const child of [...surfaceGroup.children]) {
    surfaceGroup.remove(child);
    const mesh = child as Mesh;
    mesh.geometry.dispose();
  }
  for (const domain of domains) {
    const positions: number[] = [];
    const normals: number[] = [];
    let smooth = true;
    for (let index = 0; index < domain.world.length; index += 1) {
      const triangle = domain.world[index]!;
      for (let corner = 0; corner < 3; corner += 1) {
        const point = triangle[corner]!;
        positions.push(point[0]!, point[1]!, point[2]!);
        const normal = domain.cornerNormals?.[index]?.[corner];
        if (normal === undefined) smooth = false;
        else normals.push(normal[0]!, normal[1]!, normal[2]!);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    if (smooth && normals.length === positions.length) {
      geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    } else {
      geometry.computeVertexNormals();
    }
    const mesh = new Mesh(
      geometry,
      maskVisible
        ? maskMaterial
        : domain.roleKey.startsWith("panel")
          ? panelMaterial
          : surface,
    );
    // Stable authored identity, as production World entities carry: optical
    // patch seeds and keys must not depend on runtime mesh UUIDs.
    registerOpticalEntity(mesh, `x1-domain:${domain.roleKey}`);
    surfaceGroup.add(mesh);
  }
}

rebuildSurfaces();

// A calibrated-Artwork proxy: it is rendered but never part of a style domain,
// so its pixels must survive every style change untouched.
const artwork = new Mesh(
  new PlaneGeometry(1.1, 0.8),
  new MeshBasicMaterial({ color: "#e040a0" }),
);
artwork.position.set(6.75, 1.55, 0.03);
scene.add(artwork);

scene.add(new AmbientLight("#ffffff", 1.1));
const sun = new DirectionalLight("#fff1dc", 3.2);
sun.position.set(5, 7, 6);
scene.add(sun);
const fill = new DirectionalLight("#cfe0ff", 0.9);
fill.position.set(-6, 3, 4);
scene.add(fill);

const overlay = createStyleOverlay();
scene.add(overlay.object3d);

const layouts = new Map<string, { identity: string; layout: StyleLayout }>();

// The production optical client and the shared D1 presentation field. The
// harness owns no lighting approximation: marks consume the same solved
// scene-linear transport (direct, sky, first and higher diffuse) the product
// publishes to presentation.
const optical = createWorldOpticalQueries(() => [surfaceGroup]);
let illumination: IlluminationField | null = null;
let fieldGeneration = 0;
let fieldSolves = 0;
let fieldOutcome = "pending";
const fieldControllers: AbortController[] = [];

async function solveField(): Promise<void> {
  scene.updateMatrixWorld(true);
  for (const controller of fieldControllers.splice(0)) controller.abort();
  const controller = new AbortController();
  fieldControllers.push(controller);
  const generation = ++fieldGeneration;
  optical.invalidate('source');
  const outcome = await solvePresentationProbe({
    client: optical,
    scene,
    roots: [surfaceGroup],
    sky: null,
    signal: controller.signal,
    generation,
  });
  if (generation !== fieldGeneration) return;
  fieldOutcome = outcome.status === "failed" ? `failed:${outcome.reason}` : outcome.status;
  if (outcome.status === "published") {
    illumination = outcome.field;
    fieldSolves += 1;
  } else if (outcome.status !== "cancelled") {
    illumination = null;
  }
}

function layoutFor(recipe: StyleRecipe): StyleLayout {
  const key = recipe.kind;
  const identity = illumination === null ? "no-field" : illuminationFieldIdentity(illumination);
  const hit = layouts.get(key);
  if (hit !== undefined && hit.identity === identity) return hit.layout;
  const normalized = normalizeStyleRecipe(recipe);
  const layout = chartStyleLayout(domains, normalized, {
    levels: 4,
    illumination,
    lightIdentity: identity,
    ...(illumination === null
      ? {}
      : {
          lightAt: (position, normal) =>
            sampleStyleIllumination(illumination, position, normal, normalized.bounce),
        }),
  });
  layouts.set(key, { identity, layout });
  return layout;
}

let style: "physical" | "illustrated" | "painterly" = "physical";
let frames = 0;
let plate: Plate | null = null;
let lastFrameStart = 0;
let lastFrameMs = 0;

function poseGrazing(degrees: number): void {
  const angle = (degrees * Math.PI) / 180;
  camera.position.set(0.55, 1.55, 0.75);
  camera.up.set(0, 1, 0);
  camera.lookAt(6.3, 1.4, 0.75 - 5.85 * Math.tan(angle));
  camera.updateMatrixWorld();
}

function pose(step: number, radius = 4.6): void {
  // An interior arc at normal viewing speed: the same room, walked around.
  // The props sit inside this arc, so the plates show the curved and folded
  // surfaces the footprint clip has to follow.
  const angle = -0.55 + step * 0.28;
  camera.position.set(
    4 + Math.sin(angle) * radius,
    1.78 + step * 0.03,
    2.2 + Math.cos(angle) * radius,
  );
  camera.up.set(0, 1, 0);
  camera.lookAt(4, 1.2, 0.8);
  camera.updateMatrixWorld();
}

function syncOverlay(next: typeof style): void {
  if (next === "physical") overlay.clear();
  else
    overlay.update(
      layoutFor(STYLE_PRESETS[next]),
      normalizeStyleRecipe(STYLE_PRESETS[next]),
    );
}

function apply(next: typeof style): void {
  style = next;
  syncOverlay(next);
  pose(0);
  plate = null;
}

let accumulating = 0;
let accumulated = 0;
renderer.setAnimationLoop(() => {
  const started = performance.now();
  renderer.render(scene, camera);
  lastFrameMs = performance.now() - started;
  frames += 1;
  if (plate === null && frames > 2) {
    accumulating += 1;
    accumulated += lastFrameMs;
    if (accumulating >= 30) {
      const stats = overlay.stats();
      plate = {
        name: style,
        marks: stats.marks,
        fragments: stats.fragments,
        vertices: stats.vertices,
        segments: stats.segments,
        instanceBytes: stats.instanceBytes,
        frameMilliseconds: accumulated / accumulating,
      };
    }
  }
  lastFrameStart = started;
});

/**
 * Main-thread render cost of `count` frames. It samples the renderer call
 * itself, not the display refresh interval, so a vsynced 16.7 ms frame does
 * not hide what the overlay adds.
 */
function measureFrames(count: number): Promise<number> {
  return new Promise((resolve) => {
    let seen = 0;
    let total = 0;
    const tick = (): void => {
      total += lastFrameMs;
      seen += 1;
      if (seen >= count) {
        resolve(total / count);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

await solveField();
apply("physical");
layoutFor(STYLE_PRESETS.illustrated);
layoutFor(STYLE_PRESETS.painterly);

window.x1 = {
  ready: () => plate !== null,
  backend: () =>
    (renderer.backend as unknown as { constructor?: { name?: string } })
      ?.constructor?.name === "WebGLBackend"
      ? "webgl2"
      : "webgpu",
  set: async (next) => {
    apply(next);
    await measureFrames(8);
  },
  orbit: async (step: number) => {
    pose(step);
    await measureFrames(4);
  },
  zoom: async (radius: number) => {
    pose(0, radius);
    await measureFrames(4);
  },
  moveOpening: async (shift: number) => {
    openingShift = shift;
    domains = buildDomains();
    rebuildSurfaces();
    await solveField();
    apply(style);
    await measureFrames(6);
  },
  moveImport: async (x: number) => {
    imported = { ...imported, x };
    domains = buildDomains();
    rebuildSurfaces();
    await solveField();
    apply(style);
    await measureFrames(6);
  },
  replaceImport: async (pin: string) => {
    imported = { ...imported, pin };
    domains = buildDomains();
    rebuildSurfaces();
    await solveField();
    apply(style);
    await measureFrames(6);
  },
  importMarks: () => {
    const layout = (layouts.get("illustrated") ?? layouts.get("painterly"))?.layout;
    const marks = layout?.marks.filter((mark) => mark.roleKey.startsWith("import-style/")) ?? [];
    const centroidX = marks.length === 0
      ? 0
      : marks.reduce((sum, mark) => sum + mark.position[0], 0) / marks.length;
    return { count: marks.length, ids: marks.map((mark) => mark.id), centroidX };
  },
  ortho: async (zoom: number) => {
    camera = orthographic;
    pose(0);
    orthographic.zoom = 1 / Math.max(0.05, zoom);
    orthographic.updateProjectionMatrix();
    await measureFrames(8);
  },
  perspective: async () => {
    camera = perspective;
    perspective.zoom = 1;
    perspective.updateProjectionMatrix();
    pose(0);
    await measureFrames(8);
  },
  grazing: async (degrees: number) => {
    camera = perspective;
    poseGrazing(degrees);
    await measureFrames(8);
  },
  lod: async () => styledCoverageReport(),
  relight: async () => {
    sun.position.set(-4, 6.5, 5.5);
    fill.position.set(6, 2.3, 4);
    await solveField();
    apply(style);
    await measureFrames(6);
  },
  recolour: async () => {
    panelMaterial.color.set("#8f5f45");
    await solveField();
    apply(style);
    await measureFrames(4);
  },
  mask: async (visible: boolean) => {
    maskVisible = visible;
    overlay.object3d.visible = !visible && style !== "physical";
    rebuildSurfaces();
    await measureFrames(4);
  },
  footprint: async () => footprintReport(),
  opening: () => openingReport(),
  artworkRegion: () => artworkRegion(),
  stats: () => ({
    illumination:
      illumination === null
        ? null
        : {
            key: illumination.key,
            generation: illumination.generation,
            source: illumination.source,
            qualified: illumination.qualified,
            artisticEmphasis: artisticBounceEnabled(
              illumination,
              style === "physical"
                ? undefined
                : normalizeStyleRecipe(STYLE_PRESETS[style]).bounce,
            ),
          },
    fieldSolves,
    fieldOutcome,
    ...(plate ?? {
      name: style,
      marks: 0,
      fragments: 0,
      vertices: 0,
      segments: 0,
      instanceBytes: 0,
      frameMilliseconds: 0,
    }),
    frames,
  }),
  layoutStats: () =>
    [...layouts].map(([kind, entry]) => ({
      kind,
      ...entry.layout.counts,
      area: entry.layout.surfaceAreaMeters,
      work: entry.layout.work,
      litMarks: entry.layout.marks.filter((mark) => mark.illumination > 0).length,
      maxIllumination: Math.max(0, ...entry.layout.marks.map((mark) => mark.illumination)),
    })),
  cost: async () => {
    const physical = await measureFrames(60);
    apply("illustrated");
    await measureFrames(4);
    const illustrated = await measureFrames(60);
    apply("painterly");
    await measureFrames(4);
    const painterly = await measureFrames(60);
    apply("physical");
    return { physical, illustrated, painterly };
  },
  errors: () => consoleErrors.slice(),
  debug: () => ({
    forceWebGL,
    search: location.search,
    backendClass: (renderer.backend as unknown as { constructor?: { name?: string } })
      ?.constructor?.name,
    calls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    camera: camera.position.toArray(),
    size: [canvas.width, canvas.height],
    children: scene.children.length,
  }),
};

const READBACK = new RenderTarget(canvas.width, canvas.height, {
  format: RGBAFormat,
  type: UnsignedByteType,
  depthBuffer: true,
});

async function readPixels(): Promise<Uint8Array> {
  const width = canvas.width;
  const height = canvas.height;
  renderer.setRenderTarget(READBACK);
  // The first render after a state change may still compile a pipeline; render
  // twice so the readback is the settled frame, not a partially built one.
  renderer.render(scene, camera);
  renderer.render(scene, camera);
  const pixels = await renderer.readRenderTargetPixelsAsync(READBACK, 0, 0, width, height);
  renderer.setRenderTarget(null);
  return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
}

function hashPixels(pixels: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < pixels.length; index += 1) {
    hash ^= pixels[index]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function isArtwork(pixels: Uint8Array, index: number): boolean {
  const r = pixels[index]!;
  const g = pixels[index + 1]!;
  const b = pixels[index + 2]!;
  return r > 120 && b > 60 && g < r * 0.62;
}

function countArtwork(pixels: Uint8Array): number {
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (isArtwork(pixels, index)) count += 1;
  }
  return count;
}

async function artworkRegion(): Promise<Record<string, number>> {
  const pixels = await readPixels();
  return { pixels: countArtwork(pixels), hash: hashPixels(pixels) };
}

/** Current-camera styled coverage and leak check without moving the pose. */
async function styledCoverageReport(): Promise<Record<string, number>> {
  const active = style;
  syncOverlay("physical");
  const physicalPixels = await readPixels();
  syncOverlay("illustrated");
  const styledPixels = await readPixels();
  const marks = overlay.stats().marks;
  const segments = overlay.stats().segments;
  maskVisible = true;
  overlay.object3d.visible = false;
  const background = scene.background;
  scene.background = new Color("#000000");
  rebuildSurfaces();
  const maskPixels = await readPixels();
  maskVisible = false;
  scene.background = background;
  rebuildSurfaces();
  syncOverlay(active);
  let styled = 0;
  let leak = 0;
  let maxDelta = 0;
  for (let index = 0; index < physicalPixels.length; index += 4) {
    const delta =
      Math.abs(physicalPixels[index]! - styledPixels[index]!) +
      Math.abs(physicalPixels[index + 1]! - styledPixels[index + 1]!) +
      Math.abs(physicalPixels[index + 2]! - styledPixels[index + 2]!);
    if (delta <= 12) continue;
    styled += 1;
    maxDelta = Math.max(maxDelta, delta);
    if (maskPixels[index]! <= 40) leak += 1;
  }
  return { styledPixels: styled, leakPixels: leak, maxDelta, marks, segments };
}

/** Visible footprint integrity: a style may change only a surface pixel. */
async function footprintReport(): Promise<Record<string, number>> {
  const previousStyle = style;
  apply("physical");
  const physicalPixels = await readPixels();
  const physicalHash = hashPixels(physicalPixels);
  apply("illustrated");
  const styledPixels = await readPixels();
  const styledHash = hashPixels(styledPixels);
  const artworkPhysical = countArtwork(physicalPixels);
  const artworkStyled = countArtwork(styledPixels);
  // A white-surface mask: every marked pixel must be on it.
  maskVisible = true;
  overlay.object3d.visible = false;
  scene.background = new Color("#000000");
  rebuildSurfaces();
  const maskPixels = await readPixels();
  maskVisible = false;
  scene.background = new Color("#1b1d20");
  rebuildSurfaces();
  apply(previousStyle);
  let styled = 0;
  let leak = 0;
  let maxDelta = 0;
  for (let index = 0; index < physicalPixels.length; index += 4) {
    const delta =
      Math.abs(physicalPixels[index]! - styledPixels[index]!) +
      Math.abs(physicalPixels[index + 1]! - styledPixels[index + 1]!) +
      Math.abs(physicalPixels[index + 2]! - styledPixels[index + 2]!);
    if (delta <= 12) continue;
    styled += 1;
    maxDelta = Math.max(maxDelta, delta);
    const lit = maskPixels[index]! > 40;
    if (!lit) leak += 1;
  }
  apply("physical");
  const resetPixels = await readPixels();
  let resetDeltaPixels = 0;
  let resetMaxDelta = 0;
  for (let index = 0; index < physicalPixels.length; index += 4) {
    const delta =
      Math.abs(physicalPixels[index]! - resetPixels[index]!) +
      Math.abs(physicalPixels[index + 1]! - resetPixels[index + 1]!) +
      Math.abs(physicalPixels[index + 2]! - resetPixels[index + 2]!);
    if (delta > 0) {
      resetDeltaPixels += 1;
      resetMaxDelta = Math.max(resetMaxDelta, delta);
    }
  }
  apply(previousStyle);
  return {
    resetDeltaPixels,
    resetMaxDelta,
    physicalHash,
    styledHash,
    resetHash: hashPixels(resetPixels),
    styledPixels: styled,
    leakPixels: leak,
    maxChannelDelta: maxDelta,
    artworkPhysical,
    artworkStyled,
    maskWidth: canvas.width,
    maskHeight: canvas.height,
    sceneWidthMeters: Math.round(ROOM.width * 1000),
    sceneHeightMeters: Math.round(ROOM.height * 1000),
    sceneDepthMeters: Math.round(ROOM.depth * 1000),
  };
}

/** Marks whose world vertex falls inside the current opening rectangle. */
function openingReport(): Record<string, number> {
  const { x0, x1, y0, y1 } = ROOM.window;
  const shift = openingShift;
  const start = Math.min(ROOM.width - 1.6, Math.max(0.2, x0 + shift));
  const end = Math.min(ROOM.width - 0.2, Math.max(1.8, x1 + shift));
  let inside = 0;
  let total = 0;
  const mesh = overlay.object3d.getObjectByName("StyleOverlayMarks") as Mesh | undefined;
  if (mesh === undefined) return { inside, total };
  const positions = mesh.geometry.getAttribute("position");
  for (let index = 0; index < positions.count; index += 1) {
    total += 1;
    const x = positions.getX(index);
    const y = positions.getY(index);
    const z = positions.getZ(index);
    if (
      z > -0.01 &&
      z < 0.01 &&
      x > start + 1e-4 &&
      x < end - 1e-4 &&
      y > y0 + 1e-4 &&
      y < y1 - 1e-4
    )
      inside += 1;
  }
  return { inside, total };
}

const consoleErrors: string[] = [];
window.addEventListener("error", (event) =>
  consoleErrors.push(String(event.message)),
);

declare global {
  interface Window {
    x1: {
      ready: () => boolean;
      backend: () => string;
      set: (next: "physical" | "illustrated" | "painterly") => Promise<void>;
      orbit: (step: number) => Promise<void>;
      zoom: (radius: number) => Promise<void>;
      moveOpening: (shift: number) => Promise<void>;
      moveImport: (x: number) => Promise<void>;
      replaceImport: (pin: string) => Promise<void>;
      importMarks: () => { count: number; ids: string[]; centroidX: number };
      ortho: (zoom: number) => Promise<void>;
      perspective: () => Promise<void>;
      grazing: (degrees: number) => Promise<void>;
      lod: () => Promise<Record<string, number>>;
      relight: () => Promise<void>;
      recolour: () => Promise<void>;
      mask: (visible: boolean) => Promise<void>;
      footprint: () => Promise<Record<string, number>>;
      opening: () => Record<string, number>;
      artworkRegion: () => Promise<Record<string, number>>;
      stats: () => Record<string, unknown>;
      layoutStats: () => Record<string, unknown>[];
      cost: () => Promise<{
        physical: number;
        illustrated: number;
        painterly: number;
      }>;
      errors: () => string[];
      debug: () => Record<string, unknown>;
    };
  }
}
