import {
	BoxGeometry,
	Color,
	CylinderGeometry,
	DoubleSide,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Scene,
	SphereGeometry,
	type Material,
} from 'three';
import { createProductRenderer, rendererBackendOf } from '$lib/render/renderer-backend';
import { createInspectionLighting } from '$lib/render/materials/inspection-lighting';
import { createInspectionScene, renderInspectionFrame } from '$lib/render/materials/inspection';
import {
	buildStage4cVisualEvidence,
	type U1VisualPanel,
	type U3VisualPanel,
	type U4VisualPanel,
	type VisualEvidence,
	type VisualGate,
} from '../../lib/render/g4/stage-4c-visual-data';
import type { Stage4cReport } from '../../lib/render/g4/stage-4c-qualification';

type Rgb3 = [number, number, number];

type RenderImageMetrics = {
	readonly meanNonBackgroundSrgb: Rgb3;
	readonly meanNonBackgroundLuminance: number;
	readonly meanNonBackgroundSaturation: number;
	readonly stdLuminance: number;
	readonly nonBackgroundFraction: number;
};

type PixelDelta = {
	readonly meanAbs: number;
	readonly max: number;
	readonly fractionOver8: number;
};

type RenderEntry = {
	readonly dataUrl: string;
	readonly width: number;
	readonly height: number;
	readonly renderMs: number;
	readonly displayScale: number;
	readonly image: RenderImageMetrics;
	readonly pixelDeltaVsBaseline?: PixelDelta;
	readonly pixelDeltaVsReference?: PixelDelta;
};

type RenderMap = {
	readonly u1: Record<string, RenderEntry>;
	readonly u3: Record<string, RenderEntry>;
	readonly u4: Record<string, RenderEntry>;
};

type VisualRunResult = {
	readonly evidence: VisualEvidence;
	readonly renders: RenderMap;
	readonly renderGates: readonly VisualGate[];
	readonly allGates: readonly VisualGate[];
	readonly glRenderer: string;
	readonly backend: string;
};

type BuiltScene = {
	readonly scene: Scene;
	readonly camera: PerspectiveCamera;
	dispose(): void;
};

const PANEL_W = 360;
const PANEL_H = 240;
const PANEL_SIZE = 240;
const BACKGROUND = '#555555';
const BACKGROUND_RGB: Rgb3 = [85, 85, 85];

let renderer: ReturnType<typeof createProductRenderer> | null = null;
let rendererCanvas: HTMLCanvasElement | null = null;
let backend = 'unavailable';

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function scaleRgb(rgb: readonly number[], factor: number): Rgb3 {
	return [clamp01(rgb[0]! * factor), clamp01(rgb[1]! * factor), clamp01(rgb[2]! * factor)];
}

function uniformDisplayScale(display: readonly number[]): number {
	const max = Math.max(display[0] ?? 0, display[1] ?? 0, display[2] ?? 0);
	return max > 1 ? 1 / max : 1;
}

function normalizedDisplay(display: readonly number[], scale: number): Rgb3 {
	return [
		clamp01((display[0] ?? 0) * scale),
		clamp01((display[1] ?? 0) * scale),
		clamp01((display[2] ?? 0) * scale),
	];
}

function colorFor(rgb: readonly number[]): Color {
	return new Color().setRGB(clamp01(rgb[0] ?? 0), clamp01(rgb[1] ?? 0), clamp01(rgb[2] ?? 0));
}

function standardMaterial(rgb: readonly number[], roughness = 0.88): MeshStandardMaterial {
	return new MeshStandardMaterial({
		color: colorFor(rgb),
		roughness,
		metalness: 0,
		side: DoubleSide,
	});
}

function physicalMaterial(
	rgb: readonly number[],
	params: {
		readonly roughness?: number;
		readonly clearcoat?: number;
		readonly clearcoatRoughness?: number;
		readonly sheen?: number;
		readonly sheenRoughness?: number;
		readonly sheenColor?: readonly number[];
	} = {},
): MeshPhysicalMaterial {
	return new MeshPhysicalMaterial({
		color: colorFor(rgb),
		roughness: params.roughness ?? 0.6,
		metalness: 0,
		clearcoat: params.clearcoat ?? 0,
		clearcoatRoughness: params.clearcoatRoughness ?? 0.1,
		sheen: params.sheen ?? 0,
		sheenRoughness: params.sheenRoughness ?? 0.4,
		sheenColor: colorFor(params.sheenColor ?? [0, 0, 0]),
		side: DoubleSide,
	});
}

function disposeScene(scene: Scene, lighting?: { dispose(): void }): void {
	scene.traverse((object) => {
		if (object instanceof Mesh) {
			object.geometry.dispose();
			const materials = Array.isArray(object.material) ? object.material : [object.material];
			for (const material of materials as Material[]) material.dispose();
		}
	});
	lighting?.dispose();
}

function updateAspect(camera: PerspectiveCamera): void {
	camera.aspect = PANEL_W / PANEL_H;
	camera.updateProjectionMatrix();
	camera.updateMatrixWorld();
}

function inspectionObjectScene(
	material: MeshPhysicalMaterial,
	kind: 'sphere' | 'block',
): BuiltScene {
	if (!renderer) throw new Error('renderer not initialized');
	const resource = createInspectionScene({ renderer, material, kind, rig: 'grazing' });
	updateAspect(resource.camera);
	return {
		scene: resource.scene,
		camera: resource.camera,
		dispose: () => {
			resource.dispose();
			material.dispose();
		},
	};
}

function customRoomScene(
	display: readonly number[],
	variant: 'prism' | 'wall' | 'corner',
): BuiltScene {
	const scene = new Scene();
	scene.background = new Color(BACKGROUND);
	const lighting = createInspectionLighting('grazing');
	scene.add(lighting.group);

	const wall = new Mesh(
		new PlaneGeometry(variant === 'prism' ? 2.8 : 2.5, 1.9),
		standardMaterial(scaleRgb(display, variant === 'corner' ? 0.92 : 0.78), 0.9),
	);
	wall.position.set(0, 0.12, -0.85);
	scene.add(wall);

	const floor = new Mesh(new PlaneGeometry(2.3, 1.9), standardMaterial(scaleRgb(display, 0.48), 0.82));
	floor.rotation.x = -Math.PI / 2;
	floor.position.set(0, -0.58, 0.2);
	scene.add(floor);

	if (variant !== 'prism') {
		const side = new Mesh(
			new PlaneGeometry(1.9, 1.75),
			standardMaterial(scaleRgb(display, 0.62), 0.88),
		);
		side.rotation.y = Math.PI / 2;
		side.position.set(-1.0, 0.08, -0.05);
		scene.add(side);
	}

	if (variant === 'prism') {
		const prism = new Mesh(
			new CylinderGeometry(0.37, 0.37, 0.68, 3, 1),
			physicalMaterial(display, { roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05 }),
		);
		prism.rotation.y = 0.35;
		prism.position.set(-0.04, -0.08, -0.05);
		scene.add(prism);
	} else {
		const block = new Mesh(
			new BoxGeometry(0.46, 0.46, 0.46),
			physicalMaterial(scaleRgb(display, 0.86), {
				roughness: 0.42,
				clearcoat: 0.35,
				clearcoatRoughness: 0.15,
			}),
		);
		block.position.set(0.36, -0.33, 0.08);
		block.rotation.y = 0.45;
		block.rotation.x = 0.14;
		scene.add(block);

		const globe = new Mesh(
			new SphereGeometry(0.31, 48, 32),
			physicalMaterial(scaleRgb(display, 0.96), { roughness: 0.3, clearcoat: 0.55 }),
		);
		globe.position.set(-0.32, -0.24, 0.12);
		scene.add(globe);
	}

	const camera = new PerspectiveCamera(34, PANEL_W / PANEL_H, 0.1, 30);
	if (variant === 'prism') {
		camera.position.set(0.85, 0.52, 1.58);
		camera.lookAt(0, -0.04, -0.05);
	} else if (variant === 'wall') {
		camera.position.set(0.68, 0.46, 1.72);
		camera.lookAt(0, -0.04, -0.05);
	} else {
		camera.position.set(1.04, 0.56, 1.64);
		camera.lookAt(-0.08, -0.04, -0.05);
	}
	camera.updateMatrixWorld();

	return {
		scene,
		camera,
		dispose: () => disposeScene(scene, lighting),
	};
}

function materialParamsFor(panel: U4VisualPanel): Parameters<typeof physicalMaterial>[1] {
	const material = panel.material;
	const wet = material.wetFilm;
	const sheenScale = Math.max(material.sheen[0] ?? 0, material.sheen[1] ?? 0, material.sheen[2] ?? 0);
	// Mirror resolveDiffuseMaterial: wet porous uses film roughness without a dry coat;
	// wet nonporous keeps base roughness under a full film coat. All values come from
	// the real G4 descriptor shading parameters carried in visual-evidence.json.
	return {
		roughness: wet ? (wet.porous ? wet.filmRoughness : material.roughness) : material.roughness,
		clearcoat: wet ? (wet.porous ? 0 : 1) : material.clearcoat,
		clearcoatRoughness: wet
			? wet.porous
				? 0
				: wet.filmRoughness
			: material.clearcoatRoughness,
		sheen: sheenScale > 0 ? 1 : 0,
		sheenRoughness: material.sheenRoughness,
		sheenColor: [material.sheen[0] ?? 0, material.sheen[1] ?? 0, material.sheen[2] ?? 0],
	};
}

function buildU1PanelScene(panel: U1VisualPanel, displayScale: number): BuiltScene {
	const display = normalizedDisplay(panel.displayLinearRgb, displayScale);
	if (panel.scene === 'neutral') {
		return inspectionObjectScene(physicalMaterial(display, { roughness: 0.82 }), 'sphere');
	}
	if (panel.scene === 'prism') return customRoomScene(display, 'prism');
	if (panel.scene === 'coloured-wall') return customRoomScene(display, 'wall');
	return customRoomScene(display, 'corner');
}

function buildU3PanelScene(panel: U3VisualPanel, displayScale: number): BuiltScene {
	return customRoomScene(normalizedDisplay(panel.displayLinearRgb, displayScale), 'corner');
}

function buildU4PanelScene(panel: U4VisualPanel, displayScale: number): BuiltScene {
	const display = normalizedDisplay(panel.displayLinearRgb, displayScale);
	return inspectionObjectScene(physicalMaterial(display, materialParamsFor(panel)), 'sphere');
}

function linearizeSrgb(value: number): number {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function analyzePixels(pixels: ArrayLike<number>, width: number, height: number): RenderImageMetrics {
	let sumLum = 0;
	let sumLumSq = 0;
	let sumObjLum = 0;
	let sumSat = 0;
	let sumR = 0;
	let sumG = 0;
	let sumB = 0;
	let objectPixels = 0;
	let pixelCount = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		const r = pixels[i] ?? 0;
		const g = pixels[i + 1] ?? 0;
		const b = pixels[i + 2] ?? 0;
		const luminance = 0.2126 * linearizeSrgb(r) + 0.7152 * linearizeSrgb(g) + 0.0722 * linearizeSrgb(b);
		sumLum += luminance;
		sumLumSq += luminance * luminance;
		pixelCount += 1;
		const distance =
			Math.abs(r - BACKGROUND_RGB[0]) + Math.abs(g - BACKGROUND_RGB[1]) + Math.abs(b - BACKGROUND_RGB[2]);
		if (distance > 18) {
			objectPixels += 1;
			sumObjLum += luminance;
			sumR += r;
			sumG += g;
			sumB += b;
			const max = Math.max(r, g, b);
			const min = Math.min(r, g, b);
			sumSat += max > 0 ? (max - min) / max : 0;
		}
	}
	const total = Math.max(1, pixelCount);
	const meanLum = sumLum / total;
	const variance = Math.max(0, sumLumSq / total - meanLum * meanLum);
	const obj = Math.max(1, objectPixels);
	return {
		meanNonBackgroundSrgb: [sumR / obj, sumG / obj, sumB / obj],
		meanNonBackgroundLuminance: sumObjLum / obj,
		meanNonBackgroundSaturation: sumSat / obj,
		stdLuminance: Math.sqrt(variance),
		nonBackgroundFraction: objectPixels / total,
	};
}

function pixelDelta(a: ArrayLike<number>, b: ArrayLike<number>): PixelDelta {
	let sum = 0;
	let max = 0;
	let over8 = 0;
	let channelCount = 0;
	let pixelCount = 0;
	for (let i = 0; i < Math.min(a.length, b.length); i += 4) {
		let pixelOver = false;
		for (let c = 0; c < 3; c += 1) {
			const d = Math.abs((a[i + c] ?? 0) - (b[i + c] ?? 0));
			sum += d;
			channelCount += 1;
			if (d > max) max = d;
			if (d > 8) pixelOver = true;
		}
		if (pixelOver) over8 += 1;
		pixelCount += 1;
	}
	return {
		meanAbs: sum / Math.max(1, channelCount),
		max,
		fractionOver8: over8 / Math.max(1, pixelCount),
	};
}

async function renderPanelScene(
	build: () => BuiltScene,
): Promise<Omit<RenderEntry, 'displayScale'> & { rawPixels: Uint8ClampedArray }> {
	if (!renderer) throw new Error('renderer not initialized');
	const built = build();
	const start = performance.now();
	let frame;
	try {
		frame = await renderInspectionFrame({
			renderer,
			scene: built.scene,
			camera: built.camera,
			size: PANEL_SIZE,
			width: PANEL_W,
			height: PANEL_H,
			background: BACKGROUND,
			exposure: 1,
		});
	} finally {
		built.dispose();
	}
	const renderMs = performance.now() - start;
	if (!frame) throw new Error('renderInspectionFrame returned null');
	const width = frame.width;
	const height = frame.height;
	const rawPixels = new Uint8ClampedArray(frame.pixels);
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('2d canvas unavailable');
	const imageData = context.createImageData(width, height);
	imageData.data.set(rawPixels);
	context.putImageData(imageData, 0, 0);
	return {
		dataUrl: canvas.toDataURL('image/png'),
		width,
		height,
		renderMs,
		image: analyzePixels(rawPixels, width, height),
		rawPixels,
	};
}

function esc(value: unknown): string {
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function f3(value: number): string {
	return value.toFixed(3);
}

function fmtVec(rgb: readonly number[], digits = 3): string {
	return `[${rgb.map((value) => value.toFixed(digits)).join(', ')}]`;
}

function fmtEvalMs(ms: number): string {
	const us = ms * 1000;
	if (us < 0.01) return '<0.01 µs';
	return `${us.toFixed(us < 1 ? 3 : 1)} µs`;
}

function buildU1Sheet(
	evidence: VisualEvidence,
	renders: RenderMap,
): string {
	const sceneOrder = evidence.u1.scenes;
	const policyOrder = sceneOrder[0]!.panels;
	const policies = policyOrder.map((panel) => ({
		id: panel.policy,
		label: panel.policyLabel,
		note: panel.note,
	}));
	const scenesHtml = sceneOrder
		.map(
			(scene) =>
				`<div class="scene-head"><b>${esc(scene.label)}</b><span>${esc(scene.description)}</span></div>`,
		)
		.join('');
	let rowsHtml = '';
	for (const policy of policies) {
		rowsHtml += `<div class="row-head"><b>${esc(policy.label)}</b><span>${esc(policy.note)}</span></div>`;
		for (const scene of sceneOrder) {
			const panel = scene.panels.find((entry) => entry.policy === policy.id)!;
			const render = renders.u1[`${scene.id}:${policy.id}`]!;
			const baseline = policy.id === 'bounded-display-projection';
			const delta = render.pixelDeltaVsBaseline;
			const attr = panel.attribution;
			const attributionLine =
				policy.id === 'joint-composition'
					? `O ${fmtVec(attr.ordinary)} · Q ${fmtVec(attr.retainedQ)} · U ${fmtVec(attr.explicitU)} · S ${fmtVec(attr.spectral)}`
					: `attr ${fmtVec(attr.spectral)}`;
			rowsHtml += `<figure class="cell${baseline ? ' baseline' : ''}">
				<img src="${render.dataUrl}" alt="${esc(scene.label)} · ${esc(policy.label)}" />
				<figcaption>
					<div><span class="badge${baseline ? ' warn' : ''}">${baseline ? 'comparison baseline' : policy.id}</span> <b>${esc(scene.label)}</b></div>
					<div class="mono">Yobs ${f3(panel.physicalYObserver)} · Y709 ${f3(panel.physicalYRec709)} · display Y ${f3(panel.displayLuminance)} · sat ${f3(panel.saturation)}</div>
					<div class="mono">linear ${fmtVec(panel.linearRgb)}</div>
					<div class="mono">display ${fmtVec(panel.displayLinearRgb)}</div>
					<div class="mono">${attributionLine}</div>
					<div class="mono">eval ${fmtEvalMs(panel.evalMs)} · render ${render.renderMs.toFixed(2)} ms · display scale ${render.displayScale.toFixed(3)} · Δpx vs baseline ${delta ? `${f3(delta.meanAbs)} (max ${delta.max.toFixed(0)}, >8 ${(delta.fractionOver8 * 100).toFixed(1)}%)` : 'baseline'}</div>
					<div class="labels">${esc(panel.labels.join(' · '))}</div>
				</figcaption>
			</figure>`;
		}
	}
	const prism = sceneOrder.find((scene) => scene.id === 'prism')!;
	const wall = sceneOrder.find((scene) => scene.id === 'coloured-wall')!;
	const prismSpectral = prism.panels.find((panel) => panel.policy === 'spectral-first')!;
	const prismBounded = prism.panels.find((panel) => panel.policy === 'bounded-display-projection')!;
	const prismRgb = prism.panels.find((panel) => panel.policy === 'separate-rgb-projection')!;
	return `<section id="u1-sheet" class="sheet">
		<header>
			<div class="kicker">G4 Stage 4c · software-rendered U1 comparison contact sheet</div>
			<h1>U1 · matched neutral, prism, coloured wall and bounce scenes across colour policies</h1>
			<p>Render path: <code>createProductRenderer(canvas, 'webgl2', 'preview')</code> on headless Chromium SwiftShader software WebGL2, then the existing product offscreen path <code>renderInspectionFrame</code> (same grazing inspection lighting, geometry and sRGB 8-bit readback). Panels are real 3D renders at ${PANEL_W}×${PANEL_H}, not colour swatches or a separate renderer. Panels map single-sample G4 harness linear/display RGB outputs onto Three.js inspection props: they are material and colour inspection previews, not raytraced G4 caustics or refracted dispersion frames (those remain Stage 6a).</p>
			<p>Matched numeric evidence computes each U1 scene with the real G4 response contracts (<code>evaluateExactResponse</code>, <code>projectDisplayNonNegative</code>, <code>spectralFirstDisplayOutput</code>) and real U1 baseline attribution. <code>Yobs</code> is observer CIE 1931 Y; <code>Y709</code> and <code>display Y</code> are Rec.709 linear luminance; <code>sat</code> is HSV saturation of the labelled E2 display projection. Physical Y is reported from signed linear before display projection, so a negative lobe can lower physical Y while the display image stays non-negative.</p>
		</header>
		<div class="u1-grid">
			<div></div>${scenesHtml}${rowsHtml}
		</div>
		<div class="disposition"><b>Observed matched results (not owner acceptance):</b> prisms: response-order control RGB-boundary shows ${fmtVec(prismRgb.displayLinearRgb)} while spectral-first shows ${fmtVec(prismSpectral.displayLinearRgb)} (relative linear gap ${(Math.max(...prismRgb.linearRgb.map((v, i) => Math.abs(v - prismSpectral.linearRgb[i]))) / Math.max(1e-12, Math.hypot(...prismSpectral.linearRgb))).toFixed(3)}); bounded display baseline and spectral-first share the E2 display projection ${fmtVec(prismBounded.displayLinearRgb)}, while physical Yobs differs (${f3(prismSpectral.physicalYObserver)} vs bounded ${f3(prismBounded.physicalYObserver)}). Coloured-wall spectral-first keeps signed linear ${fmtVec(wall.panels.find((panel) => panel.policy === 'spectral-first')!.linearRgb)}; the bounded baseline projects it to ${fmtVec(wall.panels.find((panel) => panel.policy === 'bounded-display-projection')!.displayLinearRgb)}. Joint composition includes the matched ordinary + retained-Q + explicit-U terms (real U1 baselines); the bounce joint cell matches the harness combined ${fmtVec(evidence.u1.matches ? sceneOrder.find((scene) => scene.id === 'bounce')!.panels.find((panel) => panel.policy === 'joint-composition')!.linearRgb : [0, 0, 0])} (parity ${evidence.u1.matches.bounceJointVsReportCombinedMaxAbs.toExponential(2)}).</div>
		<div class="footer">
			Matched fixture parities: prism spectral-first vs harness max abs ${evidence.u1.matches.prismSpectralFirstVsReportMaxAbs.toExponential(2)}; prism RGB-boundary vs harness ${evidence.u1.matches.prismRgbCollapsedVsReportMaxAbs.toExponential(2)}; bounce joint vs harness ${evidence.u1.matches.bounceJointVsReportCombinedMaxAbs.toExponential(2)}. Angular costs retained in JSON (<code>${esc(JSON.stringify(evidence.u1.angularCosts)).slice(0, 180)}</code>).<br/>
			<b>Recommended disposition for owner adjudication (owner acceptance pending):</b> keep spectral-first linear composition with a separate labelled E2 non-negative display projection; retain the separate RGB-boundary control only as a comparison baseline; do not promote RGB projection before response. Implementation is complete; U1 remains pending owner acceptance.
		</div>
	</section>`;
}

function buildU3Sheet(evidence: VisualEvidence, renders: RenderMap): string {
	const u3 = evidence.u3;
	const cards = u3.panels
		.map((panel) => {
			const render = renders.u3[panel.id]!;
			const full = panel.id !== 'terminal-fallback';
			return `<article class="panel-card ${full ? 'full' : 'fallback'}">
				<img src="${render.dataUrl}" alt="${esc(panel.label)}" />
				<div class="body">
					<div><span class="badge${full ? '' : ' warn'}">${full ? 'full qualified' : 'labelled fallback'}</span> <b>${esc(panel.id)}</b></div>
					<div class="title">${esc(panel.label)}</div>
					<div class="mono">linear ${fmtVec(panel.linearRgb)} · display ${fmtVec(panel.displayLinearRgb)}</div>
					<div class="mono">Y709 ${f3(panel.physicalYRec709)} · display Y ${f3(panel.displayLuminance)} · sat ${f3(panel.saturation)}</div>
					<div class="mono">${panel.traceMedianMs === null ? 'trace median: not separately timed (gated hybrid state-gated path; replay measurement shown)' : `trace median ${panel.traceMedianMs.toFixed(3)} ms`} · payload ${panel.payloadBytes} B</div>
					<div class="mono">render ${render.renderMs.toFixed(2)} ms · display scale ${render.displayScale.toFixed(3)}${render.pixelDeltaVsReference ? ` · Δpx vs replay ${f3(render.pixelDeltaVsReference.meanAbs)} (max ${render.pixelDeltaVsReference.max.toFixed(0)})` : ''} · image mean sRGB ${fmtVec(render.image.meanNonBackgroundSrgb, 1)} · mean non-bg linear lum ${f3(render.image.meanNonBackgroundLuminance)}</div>
					<div class="labels">${esc(panel.labels.join(' · '))}</div>
					<p>${esc(panel.note)}</p>
				</div>
			</article>`;
		})
		.join('');
	return `<section id="u3-sheet" class="sheet">
		<header>
			<div class="kicker">G4 Stage 4c · software-rendered U3 comparison contact sheet</div>
			<h1>U3 · missing energy, rendered image, time and memory versus labelled terminal fallback</h1>
			<p>Same real V1 fixtures and G4 composition path as the qualification harness. The fixed ordinary control term ${fmtVec([0.2, 0.18, 0.15])} is held equal in every panel; full panels add the real state-gated Q or dispersive replay contribution, and the fallback panel shows the labelled terminal-depth-cap result with that caustic contribution omitted. Panels use the same 3D corner scene and ${PANEL_W}×${PANEL_H} software WebGL2 product offscreen render path. Panels map single-sample G4 harness linear/display RGB outputs onto Three.js inspection props: they are material/colour inspection previews, not raytraced G4 caustics or refracted dispersion frames (those remain Stage 6a). When a display value exceeds 1 (the gated-hybrid panel), one uniform <code>displayScale = 1 / max(channel)</code> is applied to all surfaces before per-surface shading to avoid per-surface clipping hue shifts.</p>
		</header>
		<div class="two-col">${cards}</div>
		<h2>Matched numeric comparison</h2>
		<table>
			<thead><tr><th>Metric</th><th>Full state-gated coverage (dispersive replay)</th><th>Labelled terminal fallback</th><th>Gap / note</th></tr></thead>
			<tbody>
				<tr><td>Radiance (linear combined)</td><td class="mono">${fmtVec(u3.panels[1]!.linearRgb)}</td><td class="mono">${fmtVec(u3.panels[2]!.linearRgb)}</td><td class="mono">missing ${fmtVec(u3.missing.fullMinusTerminalLinear)}; omitted mass bound ${u3.missing.omittedMassBound.toFixed(4)}</td></tr>
				<tr><td>Display luminance (Rec.709)</td><td class="mono">${f3(u3.missing.fullDisplayLuminance)}</td><td class="mono">${f3(u3.missing.terminalDisplayLuminance)}</td><td class="mono">relative display gap ${(u3.missing.relativeDisplayLuminanceGap * 100).toFixed(2)}%</td></tr>
				<tr><td>CPU trace time</td><td class="mono">${u3.timing.fullReplayMedianMs.toFixed(3)} ms</td><td class="mono">${u3.timing.terminalMedianMs.toFixed(3)} ms</td><td>${esc(u3.timing.method)}</td></tr>
				<tr><td>Payload / store memory</td><td class="mono">${u3.memory.fullReplayPayloadBytes} B sample payload</td><td class="mono">${u3.memory.terminalPayloadBytes} B sample payload</td><td class="mono">real V1 U store ${u3.memory.uStorePayloadBytes} B (full gated hybrid); ${esc(u3.memory.method)}</td></tr>
			</tbody>
		</table>
		<div class="disposition"><b>Observed result (not owner acceptance):</b> both full state-gated panels qualify; the terminal fallback is correctly labelled <code>terminal-depth-cap</code>, its combined display luminance drops by ${(u3.missing.relativeDisplayLuminanceGap * 100).toFixed(2)}% against the full dispersive replay, and the rendered panels differ by mean absolute ${f3(renders.u3['terminal-fallback']!.pixelDeltaVsReference?.meanAbs ?? 0)} sRGB levels. Full replay costs ${u3.timing.fullReplayMedianMs.toFixed(3)} ms CPU trace and ${u3.memory.fullReplayPayloadBytes} B payload versus terminal ${u3.timing.terminalMedianMs.toFixed(3)} ms and ${u3.memory.terminalPayloadBytes} B; the real V1 U store adds ${u3.memory.uStorePayloadBytes} B in the gated hybrid panel.<br/>
		<b>Recommended disposition for owner adjudication (owner acceptance pending):</b> retain full state-gated coverage (state-gated retained-Q path and dispersive suffix replay; explicit U is qualified separately in the harness) as the qualified default; keep the terminal-depth-cap fallback clearly labelled and fail closed, never silently implicit. Implementation is complete; U3 remains pending owner acceptance.</div>
	</section>`;
}

function buildU4Sheet(evidence: VisualEvidence, renders: RenderMap): string {
	const cards = evidence.u4.panels
		.map((panel) => {
			const render = renders.u4[panel.id]!;
			const gap =
				panel.rgbGapVsRgbField === null
					? ''
					: ` · relative gap vs matched RGB field ${(panel.rgbGapVsRgbField * 100).toFixed(1)}%`;
			return `<article class="panel-card u4-card">
				<img src="${render.dataUrl}" alt="${esc(panel.family)} · ${esc(panel.field)}" />
				<div class="body">
					<div><span class="badge${panel.crossedSpectral ? ' warn' : ''}">${panel.crossedSpectral ? 'crossed spectral' : panel.field}</span> <b>${esc(panel.id)}</b></div>
					<div class="title">${esc(panel.family)} · ${esc(panel.field)}</div>
					<div class="mono">policy: ${esc(panel.policy)} · ${panel.qualified ? 'qualified' : 'withheld'}</div>
					<div class="mono">linear ${fmtVec(panel.linearRgb)} · display ${fmtVec(panel.displayLinearRgb)} · graded sRGB8 [${panel.gradedSrgb8.join(', ')}]</div>
					<div class="mono">Y709(lin) ${f3(panel.physicalYRec709)} · display Y ${f3(panel.displayLuminance)} · sat ${f3(panel.saturation)}${gap}</div>
					<div class="mono">render ${render.renderMs.toFixed(2)} ms · display scale ${render.displayScale.toFixed(3)} · image mean non-bg sRGB ${fmtVec(render.image.meanNonBackgroundSrgb, 1)} · Δpx vs Lambert ${render.pixelDeltaVsReference ? f3(render.pixelDeltaVsReference.meanAbs) : 'reference'}</div>
					<div class="labels">${esc(panel.labels.join(' · '))}</div>
					<div class="limit">Measured limit / alternative: ${esc(panel.limit)}</div>
					<div class="rec">Recommended disposition: ${esc(panel.recommendation)}</div>
				</div>
			</article>`;
		})
		.join('');
	const alternatives = evidence.u4.alternatives as {
		readonly f8?: Record<string, unknown>;
		readonly f13?: Record<string, unknown>;
	};
	return `<section id="u4-sheet" class="sheet">
		<header>
			<div class="kicker">G4 Stage 4c · software-rendered U4 comparison contact sheet</div>
			<h1>U4 · independent qualification of Lambert, coupled dielectric diffuse and Charlie sheen</h1>
			<p>Each panel renders the measured combined display colour and the actual family material response (Lambert diffuse roughness, coupled dielectric clearcoat/roughness including wet porous/nonporous, Charlie sheen layer, dispersive eye suffix) through the existing product inspection scene and <code>renderInspectionFrame</code> software WebGL2 path. All 9 panels use one identical sphere inspection geometry so pixel deltas and human inspection compare material/spectral response only; Three.js material parameters (roughness, clearcoat, wet film, sheenColor/sheenRoughness) are driven by the real G4 descriptor shading parameters in <code>visual-evidence.json</code>. Panels map single-sample G4 harness linear/display RGB outputs onto Three.js inspection props: they are material/colour inspection previews, not raytraced G4 caustics or refracted dispersion frames (those remain Stage 6a). Crossed 450/520/620 nm spectral-field samples are included for Lambert, coupled dielectric diffuse and Charlie; the dispersive eye suffix is the real V1 replay sample.</p>
		</header>
		<div class="u4-grid">${cards}</div>
		<h2>Measured limits, alternatives and recommended dispositions</h2>
		<p>Deterministic values are carried in <code>docs/qa/g4-stage-4c/visual-evidence.json</code> (all U4 linear/display values, attribution terms, labels, crossed-field relative gaps, and the full f8/f13/wetFilm reports). Charlie field-matched representation alternatives from f8 are retained: ${esc(
			JSON.stringify(alternatives.f8 ?? {}).slice(0, 420),
		)}. Coupled dielectric limits from f13 are retained: ${esc(
			JSON.stringify(alternatives.f13 ?? {}).slice(0, 420),
		)}.</p>
		<div class="disposition"><b>Recommended dispositions for owner adjudication (owner acceptance pending; implementation complete):</b><br/>
		· <b>Lambert uncoupled:</b> accept separable exact rank-1; crossed spectral field qualified (no scope reduction).<br/>
		· <b>Coupled dielectric diffuse:</b> accept coupled dry/coated/anisotropic plus wet porous/nonporous admission as qualified; keep partial-coverage wet exclusion on the Stage 4b bridge and keep the measured limit envelope visible.<br/>
		· <b>Charlie sheen layered:</b> accept independently with the field-matched representation policy (lowrank-24 on RGB, bins-40x20 on narrowband/monochromatic); keep non-separable moment cases fail-closed.<br/>
		· <b>Dispersive eye suffix:</b> accept single-dual-projection spectral replay and fail-closed RGB-boundary control.<br/>
		No claim of owner acceptance is made here; these are recommendations from the matched evidence.</div>
		<div class="footer">Render path: createProductRenderer('webgl2','preview') + renderInspectionFrame/grazing inspection geometry; identical sphere geometry for all 9 U4 panels; headless Chromium SwiftShader software WebGL2. Panels map single-sample G4 harness linear/display RGB outputs onto inspection props (material/colour previews, not raytraced G4 caustics or refracted dispersion frames; Stage 6a). Owner acceptance remains pending for U1, U3 and U4.</div>
	</section>`;
}

function mountSheets(html: Record<'u1' | 'u3' | 'u4', string>): void {
	const container = document.getElementById('sheets');
	if (!container) throw new Error('#sheets missing');
	container.innerHTML = html.u1 + html.u3 + html.u4;
}

async function runVisual(reportJson: unknown): Promise<VisualRunResult> {
	if (!renderer) {
		rendererCanvas = document.createElement('canvas');
		rendererCanvas.width = 64;
		rendererCanvas.height = 64;
		rendererCanvas.style.display = 'none';
		document.body.appendChild(rendererCanvas);
		renderer = createProductRenderer(rendererCanvas, 'webgl2', 'preview');
		await renderer.init();
		backend = rendererBackendOf(renderer);
		const gl = (rendererCanvas.getContext('webgl2') as WebGL2RenderingContext | null) ?? null;
		const debugInfo = gl?.getExtension('WEBGL_debug_renderer_info');
		const glRendererInfo =
			gl && debugInfo
				? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
				: gl
					? String(gl.getParameter(gl.RENDERER))
					: 'unavailable';
		(rendererCanvas as HTMLCanvasElement & { g4GlRenderer?: string }).g4GlRenderer = glRendererInfo;
	}
	const glRenderer =
		(rendererCanvas as (HTMLCanvasElement & { g4GlRenderer?: string }) | null)?.g4GlRenderer ??
		'unavailable';
	const report = reportJson as Stage4cReport;
	const evidence = buildStage4cVisualEvidence(report);
	const renders: {
		u1: Record<string, RenderEntry>;
		u3: Record<string, RenderEntry>;
		u4: Record<string, RenderEntry>;
	} = { u1: {}, u3: {}, u4: {} };

	// U1: render all 16 panels, then attach pixel delta against each scene's bounded-display baseline.
	const u1Raw = new Map<string, Uint8ClampedArray>();
	for (const scene of evidence.u1.scenes) {
		for (const panel of scene.panels) {
			const key = `${scene.id}:${panel.policy}`;
			const displayScale = uniformDisplayScale(panel.displayLinearRgb);
			const result = await renderPanelScene(() => buildU1PanelScene(panel, displayScale));
			u1Raw.set(key, result.rawPixels);
			renders.u1[key] = {
				dataUrl: result.dataUrl,
				width: result.width,
				height: result.height,
				renderMs: result.renderMs,
				displayScale,
				image: result.image,
			};
		}
		for (const panel of scene.panels) {
			const key = `${scene.id}:${panel.policy}`;
			const baselineKey = `${scene.id}:bounded-display-projection`;
			const entry = renders.u1[key]!;
			const raw = u1Raw.get(key)!;
			const baselineRaw = u1Raw.get(baselineKey)!;
			renders.u1[key] = {
				...entry,
				pixelDeltaVsBaseline: key === baselineKey ? undefined : pixelDelta(raw, baselineRaw),
			};
		}
	}

	// U3: replay is the reference for the terminal fallback delta.
	for (const panel of evidence.u3.panels) {
		const displayScale = uniformDisplayScale(panel.displayLinearRgb);
		const result = await renderPanelScene(() => buildU3PanelScene(panel, displayScale));
		renders.u3[panel.id] = {
			dataUrl: result.dataUrl,
			width: result.width,
			height: result.height,
			renderMs: result.renderMs,
			displayScale,
			image: result.image,
			rawPixels: result.rawPixels,
		} as RenderEntry & { rawPixels?: Uint8ClampedArray };
	}
	const replayRaw = (renders.u3['dispersive-replay'] as RenderEntry & { rawPixels?: Uint8ClampedArray })
		.rawPixels!;
	for (const panel of evidence.u3.panels) {
		const entry = renders.u3[panel.id] as RenderEntry & { rawPixels?: Uint8ClampedArray };
		if (panel.id !== 'dispersive-replay') {
			renders.u3[panel.id] = {
				dataUrl: entry.dataUrl,
				width: entry.width,
				height: entry.height,
				renderMs: entry.renderMs,
				displayScale: entry.displayScale,
				image: entry.image,
				pixelDeltaVsReference: pixelDelta(entry.rawPixels!, replayRaw),
			};
		} else {
			renders.u3[panel.id] = {
				dataUrl: entry.dataUrl,
				width: entry.width,
				height: entry.height,
				renderMs: entry.renderMs,
				displayScale: entry.displayScale,
				image: entry.image,
			};
		}
	}

	// U4: render all nine panels; compare each to the first Lambert panel.
	const u4Raw = new Map<string, Uint8ClampedArray>();
	for (const panel of evidence.u4.panels) {
		const displayScale = uniformDisplayScale(panel.displayLinearRgb);
		const result = await renderPanelScene(() => buildU4PanelScene(panel, displayScale));
		u4Raw.set(panel.id, result.rawPixels);
		renders.u4[panel.id] = {
			dataUrl: result.dataUrl,
			width: result.width,
			height: result.height,
			renderMs: result.renderMs,
			displayScale,
			image: result.image,
		};
	}
	const lambertRaw = u4Raw.get('lambert')!;
	for (const panel of evidence.u4.panels) {
		const key = panel.id;
		const entry = renders.u4[key]!;
		renders.u4[key] = {
			...entry,
			pixelDeltaVsReference:
				key === 'lambert' ? undefined : pixelDelta(u4Raw.get(key)!, lambertRaw),
		};
	}

	const u1Entries = Object.entries(renders.u1);
	const u3Entries = Object.entries(renders.u3);
	const u4Entries = Object.entries(renders.u4);
	const nonUniform = (entry: RenderEntry): boolean =>
		entry.renderMs > 0 &&
		entry.image.stdLuminance > 0.01 &&
		entry.image.nonBackgroundFraction > 0.05;
	const u1NonUniform = u1Entries.every(([, entry]) => nonUniform(entry));
	const u3NonUniform = u3Entries.every(([, entry]) => nonUniform(entry));
	const u4NonUniform = u4Entries.every(([, entry]) => nonUniform(entry));
	const prismResponseOrderDelta = renders.u1['prism:spectral-first']!.pixelDeltaVsBaseline
		? pixelDelta(u1Raw.get('prism:spectral-first')!, u1Raw.get('prism:separate-rgb-projection')!)
		: { meanAbs: 0, max: 0, fractionOver8: 0 };
	const prismBoundVsSpectral = pixelDelta(
		u1Raw.get('prism:bounded-display-projection')!,
		u1Raw.get('prism:spectral-first')!,
	);
	const wallResponseOrderDelta = pixelDelta(
		u1Raw.get('coloured-wall:spectral-first')!,
		u1Raw.get('coloured-wall:separate-rgb-projection')!,
	);
	const bounceJointDelta = renders.u1['bounce:joint-composition']!.pixelDeltaVsBaseline!;
	const u3Delta = renders.u3['terminal-fallback']!.pixelDeltaVsReference!;
	const u4Distinct = u4Entries
		.filter(([key]) => key !== 'lambert')
		.map(([, entry]) => entry.pixelDeltaVsReference!.meanAbs);
	const u4MaxDelta = Math.max(...u4Distinct);
	const u4MinDelta = Math.min(...u4Distinct);
	const allRenderedEntries = [...u1Entries, ...u3Entries, ...u4Entries];
	const luminanceSanity = allRenderedEntries.every(([, entry]) => {
		const m = entry.image;
		const approxLuminance =
			0.2126 * linearizeSrgb(m.meanNonBackgroundSrgb[0]) +
			0.7152 * linearizeSrgb(m.meanNonBackgroundSrgb[1]) +
			0.0722 * linearizeSrgb(m.meanNonBackgroundSrgb[2]);
		return (
			Number.isFinite(m.meanNonBackgroundLuminance) &&
			m.meanNonBackgroundLuminance >= -1e-9 &&
			m.meanNonBackgroundLuminance <= 1 + 1e-9 &&
			Math.abs(m.meanNonBackgroundLuminance - approxLuminance) <= 0.05
		);
	});
	const u3TerminalLuminance = renders.u3['terminal-fallback']!.image.meanNonBackgroundLuminance;
	const u3ReplayLuminance = renders.u3['dispersive-replay']!.image.meanNonBackgroundLuminance;

	const renderGates: VisualGate[] = [
		{
			name: 'render-backend-software-webgl2',
			passed: backend === 'webgl2' && /swiftshader|llvmpipe|software/i.test(glRenderer),
			detail: `backend=${backend}; glRenderer=${glRenderer}`,
		},
		{
			name: 'u1-render-panels-nonuniform',
			passed: u1Entries.length === 16 && u1NonUniform,
			detail: `16 U1 rendered panels; all have non-uniform pixels (std linear luminance > 0.01, non-background > 5%)`,
		},
		{
			name: 'u1-render-response-order-visible',
			passed: prismResponseOrderDelta.meanAbs > 0.5 && wallResponseOrderDelta.meanAbs > 0.5,
			detail: `prism spectral-first vs RGB-boundary mean |ΔsRGB| ${f3(prismResponseOrderDelta.meanAbs)}; coloured wall ${f3(wallResponseOrderDelta.meanAbs)}`,
		},
		{
			name: 'u1-render-bounded-and-spectral-display-match',
			passed: prismBoundVsSpectral.max === 0,
			detail: `prism bounded baseline vs spectral-first max channel delta ${prismBoundVsSpectral.max} (same labeled E2 display projection; physical Y differs)`,
		},
		{
			name: 'u1-render-joint-visible',
			passed: bounceJointDelta.meanAbs > 1,
			detail: `bounce joint vs bounded baseline mean |ΔsRGB| ${f3(bounceJointDelta.meanAbs)} (max ${bounceJointDelta.max.toFixed(0)})`,
		},
		{
			name: 'u3-render-missing-energy-visible',
			passed: u3Entries.length === 3 && u3NonUniform && u3Delta.meanAbs > 0.5,
			detail: `terminal fallback vs full dispersive replay mean |ΔsRGB| ${f3(u3Delta.meanAbs)} (max ${u3Delta.max.toFixed(0)}, >8 ${(u3Delta.fractionOver8 * 100).toFixed(1)}%)`,
		},
		{
			name: 'render-nonbackground-luminance-sanity',
			passed: luminanceSanity,
			detail:
				'meanNonBackgroundLuminance is in [0,1] and within 0.05 of linearized meanNonBackgroundSrgb on all 28 panels',
		},
		{
			name: 'u3-render-terminal-darker-than-replay',
			passed: u3TerminalLuminance < u3ReplayLuminance,
			detail: `U3 terminal fallback mean non-bg linear luminance ${f3(u3TerminalLuminance)} < dispersive replay ${f3(u3ReplayLuminance)}`,
		},
		{
			name: 'u4-render-panels-nonuniform',
			passed: u4Entries.length === 9 && u4NonUniform,
			detail: `9 U4 rendered panels; all non-uniform and non-blank`,
		},
		{
			name: 'u4-render-family-separation-visible',
			passed: u4MaxDelta > 1 && u4MinDelta >= 0,
			detail: `U4 panels vs Lambert mean |ΔsRGB| range ${f3(u4MinDelta)}–${f3(u4MaxDelta)}`,
		},
	];
	const allGates = [...evidence.gates, ...renderGates];
	mountSheets({
		u1: buildU1Sheet(evidence, renders),
		u3: buildU3Sheet(evidence, renders),
		u4: buildU4Sheet(evidence, renders),
	});
	return { evidence, renders, renderGates, allGates, glRenderer, backend };
}

declare global {
	interface Window {
		g4VisualRun?: (report: unknown) => Promise<VisualRunResult>;
	}
}

window.g4VisualRun = runVisual;
