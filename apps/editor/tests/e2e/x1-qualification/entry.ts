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
  PerspectiveCamera,
  Scene,
  Color,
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
import { roomDomains } from "./world";

type Plate = {
  readonly name: string;
  readonly marks: number;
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
const camera = new PerspectiveCamera(46, innerWidth / innerHeight, 0.05, 100);
camera.layers.enable(0);
camera.layers.enable(STYLE_RENDER_LAYER);

const domains = roomDomains();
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
for (const domain of domains) {
  const positions: number[] = [];
  for (const triangle of domain.world)
    for (const point of triangle)
      positions.push(point[0]!, point[1]!, point[2]!);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  const mesh = new Mesh(
    geometry,
    domain.roleKey.startsWith("panel") ? panelMaterial : surface,
  );
  scene.add(mesh);
}

scene.add(new AmbientLight("#ffffff", 1.1));
const sun = new DirectionalLight("#fff1dc", 3.2);
sun.position.set(5, 7, 6);
scene.add(sun);
const fill = new DirectionalLight("#cfe0ff", 0.9);
fill.position.set(-6, 3, 4);
scene.add(fill);

const overlay = createStyleOverlay();
scene.add(overlay.object3d);

const layouts = new Map<string, StyleLayout>();
function layoutFor(recipe: StyleRecipe): StyleLayout {
  const key = recipe.kind;
  let layout = layouts.get(key);
  if (layout === undefined) {
    layout = chartStyleLayout(domains, normalizeStyleRecipe(recipe), {
      levels: 4,
    });
    layouts.set(key, layout);
  }
  return layout;
}

let style: "physical" | "illustrated" | "painterly" = "physical";
let frames = 0;
let plate: Plate | null = null;
let lastFrameStart = 0;
let lastFrameMs = 0;

function pose(step: number): void {
  // An interior arc at normal viewing speed: the same room, walked around.
  const angle = -0.85 + step * 0.42;
  const radius = 3.9;
  camera.position.set(
    4 + Math.sin(angle) * radius,
    1.62 + step * 0.05,
    2.2 + Math.cos(angle) * radius,
  );
  camera.up.set(0, 1, 0);
  camera.lookAt(4, 1.45, 0);
  camera.updateMatrixWorld();
}

function apply(next: typeof style): void {
  style = next;
  if (next === "physical") overlay.clear();
  else
    overlay.update(
      layoutFor(STYLE_PRESETS[next]),
      normalizeStyleRecipe(STYLE_PRESETS[next]),
    );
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
  stats: () => ({
    ...(plate ?? {
      name: style,
      marks: 0,
      segments: 0,
      instanceBytes: 0,
      frameMilliseconds: 0,
    }),
    frames,
  }),
  layoutStats: () =>
    [...layouts].map(([kind, layout]) => ({
      kind,
      ...layout.counts,
      area: layout.surfaceAreaMeters,
      work: layout.work,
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
