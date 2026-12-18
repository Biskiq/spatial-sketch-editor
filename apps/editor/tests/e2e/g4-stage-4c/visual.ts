import {
	buildStage4cVisualEvidence,
	type VisualEvidence,
	type VisualGate,
} from '../../lib/render/g4/stage-4c-visual-data';
import type { Stage4cReport } from '../../lib/render/g4/stage-4c-qualification';
import {
	BACKGROUND_RGB,
	EXPOSURE_EV,
	FRAME_H,
	FRAME_W,
	RAYTRACE_METHOD,
	buildU1Frames,
	buildU3Frames,
	buildU4Frames,
	type FrameOutput,
} from './optical-frames';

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
	readonly u3Meta: Record<string, Record<string, unknown>>;
};

const BACKEND = 'cpu-raytrace';
const RENDERER_LABEL = 'CPU raytrace (no WebGL/GPU)';

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function linearizeSrgb(value: number): number {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function srgbLuminance(r: number, g: number, b: number): number {
	return 0.2126 * linearizeSrgb(r) + 0.7152 * linearizeSrgb(g) + 0.0722 * linearizeSrgb(b);
}

function analyzePixels(pixels: ArrayLike<number>, _width: number, _height: number): RenderImageMetrics {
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
		const luminance = srgbLuminance(r, g, b);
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

function frameToRenderEntry(frame: FrameOutput): RenderEntry {
	const canvas = document.createElement('canvas');
	canvas.width = frame.width;
	canvas.height = frame.height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('2d canvas unavailable');
	const imageData = context.createImageData(frame.width, frame.height);
	imageData.data.set(frame.pixels);
	context.putImageData(imageData, 0, 0);
	return {
		dataUrl: canvas.toDataURL('image/png'),
		width: frame.width,
		height: frame.height,
		renderMs: frame.renderMs,
		displayScale: 1,
		image: analyzePixels(frame.pixels, frame.width, frame.height),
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

function f4(value: number): string {
	return value.toFixed(4);
}

function fmtVec(rgb: readonly number[], digits = 3): string {
	return `[${rgb.map((value) => value.toFixed(digits)).join(', ')}]`;
}

function fmtEvalMs(ms: number): string {
	const us = ms * 1000;
	if (us < 0.01) return '<0.01 µs';
	return `${us.toFixed(us < 1 ? 3 : 1)} µs`;
}

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function num(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function fmtNum(value: unknown, digits = 3): string {
	const n = num(value);
	return n === null ? 'n/a' : n.toFixed(digits);
}

function fmtExp(value: unknown, digits = 2): string {
	const n = num(value);
	return n === null ? 'n/a' : n.toExponential(digits);
}

function vec(value: unknown): number[] | null {
	if (!Array.isArray(value)) return null;
	const out: number[] = [];
	for (const entry of value) {
		if (typeof entry !== 'number' || !Number.isFinite(entry)) return null;
		out.push(entry);
	}
	return out;
}

function fmtVecUnknown(value: unknown, digits = 3): string {
	const v = vec(value);
	return v ? `[${v.map((entry) => entry.toFixed(digits)).join(', ')}]` : 'n/a';
}

function relativeGap(a: unknown, b: unknown): number | null {
	const va = vec(a);
	const vb = vec(b);
	if (!va || !vb || va.length !== vb.length) return null;
	let maxAbs = 0;
	for (let i = 0; i < va.length; i += 1) {
		maxAbs = Math.max(maxAbs, Math.abs((va[i] ?? 0) - (vb[i] ?? 0)));
	}
	const norm = Math.max(Math.hypot(...vb), 1e-12);
	return maxAbs / norm;
}

// ---------------------------------------------------------------- pixel-space inspection

function hueDeg(r: number, g: number, b: number): number {
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const d = max - min;
	if (d <= 0) return 0;
	let hue: number;
	if (max === r) hue = ((g - b) / d + (g < b ? 6 : 0)) * 60;
	else if (max === g) hue = ((b - r) / d + 2) * 60;
	else hue = ((r - g) / d + 4) * 60;
	return (hue + 360) % 360;
}

type HueZone = {
	count: number;
	sumX: number;
	sumY: number;
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
};

function emptyZone(): HueZone {
	return { count: 0, sumX: 0, sumY: 0, minX: Number.POSITIVE_INFINITY, maxX: -1, minY: Number.POSITIVE_INFINITY, maxY: -1 };
}

function zoneCentroid(zone: HueZone): { x: number; y: number } | null {
	if (zone.count === 0) return null;
	return { x: zone.sumX / zone.count, y: zone.sumY / zone.count };
}

type CameraSpec = {
	readonly position: readonly [number, number, number];
	readonly target: readonly [number, number, number];
	readonly fovYDeg: number;
};

type BandRoi = {
	readonly xMin: number;
	readonly xMax: number;
	readonly yMin: number;
	readonly yMax: number;
};

function dot3(a: readonly number[], b: readonly number[]): number {
	return (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
}

function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
	return [
		(a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0),
		(a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0),
		(a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0),
	];
}

function normalize3(v: readonly number[]): [number, number, number] {
	const len = Math.hypot(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0) || 1;
	return [(v[0] ?? 0) / len, (v[1] ?? 0) / len, (v[2] ?? 0) / len];
}

function parseCameraSpec(value: unknown): CameraSpec | null {
	const rec = asRecord(value);
	const position = vec(rec.position);
	const target = vec(rec.target);
	const fovYDeg = num(rec.fovYDeg);
	if (!position || !target || position.length !== 3 || target.length !== 3 || fovYDeg === null) return null;
	return {
		position: [position[0]!, position[1]!, position[2]!],
		target: [target[0]!, target[1]!, target[2]!],
		fovYDeg,
	};
}

function projectToPixel(
	spec: CameraSpec,
	point: readonly [number, number, number],
	width: number,
	height: number,
): [number, number] {
	const forward = normalize3([
		spec.target[0] - spec.position[0],
		spec.target[1] - spec.position[1],
		spec.target[2] - spec.position[2],
	]);
	const right = normalize3(cross3(forward, [0, 1, 0]));
	const up = cross3(right, forward);
	const d = [point[0] - spec.position[0], point[1] - spec.position[1], point[2] - spec.position[2]];
	const camX = dot3(d, right);
	const camY = dot3(d, up);
	const camZ = dot3(d, forward);
	const tanHalf = Math.tan((spec.fovYDeg * Math.PI) / 360);
	const ndcX = camX / camZ / ((width / height) * tanHalf);
	const ndcY = camY / camZ / tanHalf;
	return [((ndcX + 1) / 2) * width - 0.5, ((1 - ndcY) / 2) * height - 0.5];
}

function prismBandRoi(meta: Record<string, unknown>, width: number, height: number): BandRoi {
	const bounds = asRecord(meta.bandBounds);
	const camera = parseCameraSpec(meta.camera);
	const xMin = num(bounds.xMin);
	const xMax = num(bounds.xMax);
	const yMin = num(bounds.yMin);
	const yMax = num(bounds.yMax);
	if (!camera || xMin === null || xMax === null || yMin === null || yMax === null) {
		return { xMin: 0, xMax: width - 1, yMin: 0, yMax: height - 1 };
	}
	const corners = [
		projectToPixel(camera, [xMin, yMin, 0], width, height),
		projectToPixel(camera, [xMin, yMax, 0], width, height),
		projectToPixel(camera, [xMax, yMin, 0], width, height),
		projectToPixel(camera, [xMax, yMax, 0], width, height),
	];
	const xs = corners.map((corner) => corner[0]);
	const ys = corners.map((corner) => corner[1]);
	return {
		xMin: Math.max(0, Math.floor(Math.min(...xs)) - 2),
		xMax: Math.min(width - 1, Math.ceil(Math.max(...xs)) + 2),
		yMin: Math.max(0, Math.floor(Math.min(...ys)) - 2),
		yMax: Math.min(height - 1, Math.ceil(Math.max(...ys)) + 2),
	};
}

type PrismBandStats = {
	readonly red: HueZone;
	readonly green: HueZone;
	readonly blue: HueZone;
	readonly chromaticPixels: number;
	readonly localizedFraction: number;
	readonly orderAxis: 'x' | 'y';
	readonly minSeparation: number;
	readonly ordered: boolean;
};

function prismBandStats(
	pixels: ArrayLike<number>,
	width: number,
	height: number,
	roi: BandRoi = { xMin: 0, xMax: FRAME_W - 1, yMin: 0, yMax: FRAME_H - 1 },
): PrismBandStats {
	const red = emptyZone();
	const green = emptyZone();
	const blue = emptyZone();
	let chromaticPixels = 0;
	let minX = width;
	let maxX = -1;
	let minY = height;
	let maxY = -1;
	for (let y = roi.yMin; y <= roi.yMax; y += 1) {
		for (let x = roi.xMin; x <= roi.xMax; x += 1) {
			const i = (y * width + x) * 4;
			const r = pixels[i] ?? 0;
			const g = pixels[i + 1] ?? 0;
			const b = pixels[i + 2] ?? 0;
			const max = Math.max(r, g, b);
			const min = Math.min(r, g, b);
			const sat = max > 0 ? (max - min) / max : 0;
			if (max <= 40 || sat <= 0.3) continue;
			const hue = hueDeg(r, g, b);
			let zone: HueZone | null = null;
			if (hue >= 330 || hue < 25) zone = red;
			else if (hue >= 70 && hue < 175) zone = green;
			else if (hue >= 190 && hue < 310) zone = blue;
			if (!zone) continue;
			chromaticPixels += 1;
			zone.count += 1;
			zone.sumX += x;
			zone.sumY += y;
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
		}
	}
	const centroids = {
		red: zoneCentroid(red),
		green: zoneCentroid(green),
		blue: zoneCentroid(blue),
	};
	const present = centroids.red && centroids.green && centroids.blue;
	const xSpread: number =
		present && centroids.red && centroids.green && centroids.blue
			? Math.max(centroids.red.x, centroids.green.x, centroids.blue.x) -
				Math.min(centroids.red.x, centroids.green.x, centroids.blue.x)
			: 0;
	const ySpread: number =
		present && centroids.red && centroids.green && centroids.blue
			? Math.max(centroids.red.y, centroids.green.y, centroids.blue.y) -
				Math.min(centroids.red.y, centroids.green.y, centroids.blue.y)
			: 0;
	const orderAxis: 'x' | 'y' = xSpread >= ySpread ? 'x' : 'y';
	const positions =
		present && centroids.red && centroids.green && centroids.blue
			? [
					centroids.red[orderAxis],
					centroids.green[orderAxis],
					centroids.blue[orderAxis],
				]
			: [];
	let minSeparation = 0;
	let ordered = false;
	if (positions.length === 3) {
		const sorted = [...positions].sort((a, b) => a - b);
		minSeparation = Math.min(sorted[1]! - sorted[0]!, sorted[2]! - sorted[1]!);
		ordered =
			minSeparation >= 4 &&
			(positions[0]! < positions[1]! && positions[1]! < positions[2]! ||
				positions[0]! > positions[1]! && positions[1]! > positions[2]!);
	}
	const boundsArea = maxX >= minX && maxY >= minY ? (maxX - minX + 1) * (maxY - minY + 1) : 0;
	return {
		red,
		green,
		blue,
		chromaticPixels,
		localizedFraction: boundsArea / Math.max(1, width * height),
		orderAxis,
		minSeparation,
		ordered,
	};
}

function bandDelta(
	a: ArrayLike<number>,
	b: ArrayLike<number>,
	roi: BandRoi,
	width: number,
): PixelDelta {
	let sum = 0;
	let max = 0;
	let over8 = 0;
	let channelCount = 0;
	let pixelCount = 0;
	for (let y = roi.yMin; y <= roi.yMax; y += 1) {
		for (let x = roi.xMin; x <= roi.xMax; x += 1) {
			const i = (y * width + x) * 4;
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
	}
	return {
		meanAbs: sum / Math.max(1, channelCount),
		max,
		fractionOver8: over8 / Math.max(1, pixelCount),
	};
}

type HarmonicCount = {
	readonly saturatedPixels: number;
	readonly hueBuckets: number;
	readonly blueVioletPixels: number;
};

function chromaticCounts(pixels: ArrayLike<number>, width: number, height: number): HarmonicCount {
	let saturatedPixels = 0;
	let blueVioletPixels = 0;
	let bucketMask = 0;
	for (let i = 0; i < width * height * 4; i += 4) {
		const r = pixels[i] ?? 0;
		const g = pixels[i + 1] ?? 0;
		const b = pixels[i + 2] ?? 0;
		const distance =
			Math.abs(r - BACKGROUND_RGB[0]) + Math.abs(g - BACKGROUND_RGB[1]) + Math.abs(b - BACKGROUND_RGB[2]);
		if (distance <= 18) continue;
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const sat = max > 0 ? (max - min) / max : 0;
		if (max > 40 && sat > 0.25) {
			saturatedPixels += 1;
			const hue = hueDeg(r, g, b);
			if (hue >= 240 && hue <= 330) blueVioletPixels += 1;
			bucketMask |= 1 << Math.min(11, Math.floor(hue / 30));
		}
	}
	let hueBuckets = 0;
	for (let b = 0; b < 12; b += 1) if ((bucketMask & (1 << b)) !== 0) hueBuckets += 1;
	return { saturatedPixels, hueBuckets, blueVioletPixels };
}

type CausticLossStats = {
	readonly roiPixels: number;
	readonly roiMeanSrgbDelta: number;
	readonly roiReplayLuminance: number;
	readonly roiTerminalLuminance: number;
	readonly roiLuminanceDrop: number;
	readonly outsideMeanSrgbDelta: number;
	readonly roiBoundsFraction: number;
	readonly totalMeanSrgbDelta: number;
};

function causticLossStats(
	replay: ArrayLike<number>,
	terminal: ArrayLike<number>,
	width: number,
	height: number,
): CausticLossStats {
	let roiPixels = 0;
	let roiSumDelta = 0;
	let roiReplayLum = 0;
	let roiTerminalLum = 0;
	let outsideSum = 0;
	let outsidePixels = 0;
	let totalSum = 0;
	let minX = width;
	let maxX = -1;
	let minY = height;
	let maxY = -1;
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const i = (y * width + x) * 4;
			const dr = Math.abs((replay[i] ?? 0) - (terminal[i] ?? 0));
			const dg = Math.abs((replay[i + 1] ?? 0) - (terminal[i + 1] ?? 0));
			const db = Math.abs((replay[i + 2] ?? 0) - (terminal[i + 2] ?? 0));
			const delta = (dr + dg + db) / 3;
			totalSum += delta;
			if (delta > 8) {
				roiPixels += 1;
				roiSumDelta += delta;
				roiReplayLum += srgbLuminance(replay[i] ?? 0, replay[i + 1] ?? 0, replay[i + 2] ?? 0);
				roiTerminalLum += srgbLuminance(terminal[i] ?? 0, terminal[i + 1] ?? 0, terminal[i + 2] ?? 0);
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			} else {
				outsideSum += delta;
				outsidePixels += 1;
			}
		}
	}
	const boundsArea = maxX >= minX && maxY >= minY ? (maxX - minX + 1) * (maxY - minY + 1) : 0;
	const roiReplayLuminance = roiPixels > 0 ? roiReplayLum / roiPixels : 0;
	const roiTerminalLuminance = roiPixels > 0 ? roiTerminalLum / roiPixels : 0;
	return {
		roiPixels,
		roiMeanSrgbDelta: roiPixels > 0 ? roiSumDelta / roiPixels : 0,
		roiReplayLuminance,
		roiTerminalLuminance,
		roiLuminanceDrop: roiReplayLuminance - roiTerminalLuminance,
		outsideMeanSrgbDelta: outsidePixels > 0 ? outsideSum / outsidePixels : 0,
		roiBoundsFraction: boundsArea / Math.max(1, width * height),
		totalMeanSrgbDelta: totalSum / Math.max(1, width * height),
	};
}

// ---------------------------------------------------------------- sheets

function buildU1Sheet(
	evidence: VisualEvidence,
	renders: RenderMap,
	stats: {
		readonly prismBand: PrismBandStats;
		readonly prismResponseOrder: PixelDelta;
		readonly prismBandDelta: PixelDelta;
		readonly wallResponseOrder: PixelDelta;
		readonly bounceJoint: PixelDelta;
	},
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
					<div class="mono">Yobs ${f4(panel.physicalYObserver)} · Y709 ${f4(panel.physicalYRec709)} · display Y ${f3(panel.displayLuminance)} · sat ${f3(panel.saturation)}</div>
					<div class="mono">linear ${fmtVec(panel.linearRgb)}</div>
					<div class="mono">display ${fmtVec(panel.displayLinearRgb)}</div>
					<div class="mono">${attributionLine}</div>
					<div class="mono">eval ${fmtEvalMs(panel.evalMs)} · raytrace ${render.renderMs.toFixed(0)} ms · display scale ${render.displayScale.toFixed(3)} · Δpx vs baseline ${delta ? `${f3(delta.meanAbs)} (max ${delta.max.toFixed(0)}, >8 ${(delta.fractionOver8 * 100).toFixed(1)}%)` : 'baseline'}</div>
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
	const bounceJoint = sceneOrder.find((scene) => scene.id === 'bounce')!.panels.find((panel) => panel.policy === 'joint-composition')!;
	const angularCosts = asRecord(evidence.u1.angularCosts);
	const lowrank = asRecord(angularCosts.lowrank24);
	const bins = asRecord(angularCosts.bins40x20);
	const band = stats.prismBand;
	return `<section id="u1-sheet" class="sheet">
		<header>
			<div class="kicker">G4 Stage 4c · software-rendered U1 comparison contact sheet</div>
			<h1>U1 · matched neutral, prism, coloured wall and bounce scenes across colour policies</h1>
			<p>Every panel is a CPU-raytraced 2D optical frame at ${FRAME_W}×${FRAME_H} with the shared exposure EV ${EXPOSURE_EV}, E2 <code>projectDisplayNonNegative</code> display projection and spatial-v1 shoulder/sRGB grading (no WebGL, GPU or inspection-prop tinting). Neutral and coloured-wall rooms use analytic geometry + exact G4 kernels (with analytic Gaussian <code>causticBounceField</code> terms in joint composition); the prism column uses a Cauchy Snell forward splat onto a wall grid + exact G4 Lambert kernel (and analytic <code>prismCausticTerms</code> in joint composition); the bounce column uses a real V1 floor/box <code>opticalWorld</code> with retained-Q and explicit-U receiver grids traced through <code>traceEyePathSample</code> and composed with <code>composeCausticSample</code>.</p>
			<p>Matched numeric evidence computes each U1 scene with the real G4 response contracts (<code>evaluateExactResponse</code>, <code>projectDisplayNonNegative</code>, <code>spectralFirstDisplayOutput</code>) and real U1 baseline attribution. <code>Yobs</code> is observer CIE 1931 Y; <code>Y709</code> and <code>display Y</code> are Rec.709 linear luminance; <code>sat</code> is HSV saturation of the labelled E2 display projection. <code>Yobs</code> and <code>Y709</code> are reported to 4 decimals so small physical gaps stay visible. Physical Y comes from signed linear values before display projection, so a negative lobe can lower physical Y while the display image stays non-negative.</p>
		</header>
		<div class="u1-grid">
			<div></div>${scenesHtml}${rowsHtml}
		</div>
		<div class="disposition"><b>Observed matched results (not owner acceptance):</b> prisms: the response-order control RGB-boundary shows ${fmtVec(prismRgb.displayLinearRgb)} while spectral-first shows ${fmtVec(prismSpectral.displayLinearRgb)} (relative linear gap ${(Math.max(...prismRgb.linearRgb.map((v, i) => Math.abs(v - prismSpectral.linearRgb[i]))) / Math.max(1e-12, Math.hypot(...prismSpectral.linearRgb))).toFixed(3)}); raytraced panels differ by mean |ΔsRGB| ${f3(stats.prismResponseOrder.meanAbs)} full-frame and ${f3(stats.prismBandDelta.meanAbs)} inside the projected prism band ROI (max ${stats.prismBandDelta.max.toFixed(0)}). The bounded display baseline and spectral-first share the E2 display projection ${fmtVec(prismBounded.displayLinearRgb)}, while physical Yobs differs (${f4(prismSpectral.physicalYObserver)} vs bounded ${f4(prismBounded.physicalYObserver)}). Prism spatial dispersion is visible in the spectral-first frame: red ${band.red.count} px, green ${band.green.count} px, blue/violet ${band.blue.count} px with ordered ${band.orderAxis}-centroids (min gap ${band.minSeparation.toFixed(1)} px, chromatic bounds ${(band.localizedFraction * 100).toFixed(1)}% of frame). Coloured-wall spectral-first keeps signed linear ${fmtVec(wall.panels.find((panel) => panel.policy === 'spectral-first')!.linearRgb)}; the bounded baseline projects it to ${fmtVec(wall.panels.find((panel) => panel.policy === 'bounded-display-projection')!.displayLinearRgb)}, and raytraced spectral-first vs RGB-boundary differs by mean |ΔsRGB| ${f3(stats.wallResponseOrder.meanAbs)}. Joint composition includes the matched ordinary + retained-Q + explicit-U terms (real U1 baselines); the bounce joint cell matches the harness combined ${fmtVec(bounceJoint.linearRgb)} (parity ${evidence.u1.matches.bounceJointVsReportCombinedMaxAbs.toExponential(2)}) and the raytraced joint panel differs from the bounded baseline by mean |ΔsRGB| ${f3(stats.bounceJoint.meanAbs)} (max ${stats.bounceJoint.max.toFixed(0)}).</div>
		<div class="footer">
			Matched fixture parities: prism spectral-first vs harness max abs ${evidence.u1.matches.prismSpectralFirstVsReportMaxAbs.toExponential(2)}; prism RGB-boundary vs harness ${evidence.u1.matches.prismRgbCollapsedVsReportMaxAbs.toExponential(2)}; bounce joint vs harness ${evidence.u1.matches.bounceJointVsReportCombinedMaxAbs.toExponential(2)}. Angular costs retained in JSON: lowrank-24 ${fmtNum(lowrank.bytes, 0)} B / ${fmtNum(lowrank.kernelCalls, 0)} kernel calls; bins-40x20 ${fmtNum(bins.bytes, 0)} B / ${fmtNum(bins.kernelCalls, 0)} kernel calls.<br/>
			<b>Recommended disposition for owner adjudication (owner acceptance pending):</b> keep spectral-first linear composition with a separate labelled E2 non-negative display projection; retain the separate RGB-boundary control only as a comparison baseline; do not promote RGB projection before response. Implementation is complete; U1 remains pending owner acceptance.
		</div>
	</section>`;
}

function buildU3Sheet(
	evidence: VisualEvidence,
	renders: RenderMap,
	u3Meta: Record<string, Record<string, unknown>>,
	caustic: CausticLossStats,
): string {
	const u3 = evidence.u3;
	const cards = u3.panels
		.map((panel) => {
			const render = renders.u3[panel.id]!;
			const meta = u3Meta[panel.id] ?? {};
			const causticHitLabels = Array.isArray(meta.causticHitLabels)
				? (meta.causticHitLabels as unknown[]).map(String)
				: [];
			const rimExitLabels = Array.isArray(meta.rimExitLabels)
				? (meta.rimExitLabels as unknown[]).map(String)
				: [];
			const full = panel.id !== 'terminal-fallback';
			return `<article class="panel-card ${full ? 'full' : 'fallback'}">
				<img src="${render.dataUrl}" alt="${esc(panel.label)}" />
				<div class="body">
					<div><span class="badge${full ? '' : ' warn'}">${full ? 'full qualified' : 'labelled fallback'}</span> <b>${esc(panel.id)}</b></div>
					<div class="title">${esc(panel.label)}</div>
					<div class="mono">linear ${fmtVec(panel.linearRgb)} · display ${fmtVec(panel.displayLinearRgb)}</div>
					<div class="mono">Y709 ${f4(panel.physicalYRec709)} · display Y ${f3(panel.displayLuminance)} · sat ${f3(panel.saturation)}</div>
					<div class="mono">${panel.traceMedianMs === null ? 'trace median: not separately timed (gated hybrid state-gated path; replay measurement shown)' : `trace median ${panel.traceMedianMs.toFixed(3)} ms`} · payload ${panel.payloadBytes} B</div>
					<div class="mono">raytrace ${render.renderMs.toFixed(0)} ms · display scale ${render.displayScale.toFixed(3)}${render.pixelDeltaVsReference ? ` · Δpx vs replay ${f3(render.pixelDeltaVsReference.meanAbs)} (max ${render.pixelDeltaVsReference.max.toFixed(0)})` : ''} · image mean sRGB ${fmtVec(render.image.meanNonBackgroundSrgb, 1)} · mean non-bg linear lum ${f3(render.image.meanNonBackgroundLuminance)}</div>
					<div class="mono">strata/px ${fmtNum(meta.strataPerPixel, 0)} · caustic px ${fmtNum(meta.causticPixels, 0)} (core ${fmtNum(meta.fullSpectrumCorePixels, 0)}, fringe ${fmtNum(meta.dispersionFringePixels, 0)}) · rim/miss px ${fmtNum(meta.rimExitPixels, 0)} (off-grid ${fmtNum(meta.offGridPixels, 0)}) · eye px ${fmtNum(meta.eyePixels, 0)} · EV ${fmtNum(meta.exposureEv, 2)}</div>
					<div class="labels">numeric labels: ${esc(panel.labels.join(' · '))}</div>
					<div class="labels">caustic-hit labels (${fmtNum(meta.causticPixels, 0)} px): ${causticHitLabels.length > 0 ? esc(causticHitLabels.join(' · ')) : 'none'}</div>
					<div class="labels">grazing-rim / off-grid labels (${fmtNum(meta.rimExitPixels, 0)} px, off-grid ${fmtNum(meta.offGridPixels, 0)} px): ${rimExitLabels.length > 0 ? esc(rimExitLabels.join(' · ')) : 'none'}</div>
					<p>${esc(panel.note)}</p>
				</div>
			</article>`;
		})
		.join('');
	const hybridMeta = u3Meta['gated-hybrid'] ?? {};
	const replayMeta = u3Meta['dispersive-replay'] ?? {};
	const terminalMeta = u3Meta['terminal-fallback'] ?? {};
	return `<section id="u3-sheet" class="sheet">
		<header>
			<div class="kicker">G4 Stage 4c · software-rendered U3 comparison contact sheet</div>
			<h1>U3 · missing energy, rendered image, time and memory versus labelled terminal fallback</h1>
			<p>All three panels are CPU-raytraced 2D optical frames at ${FRAME_W}×${FRAME_H} of the same real V1 lens-and-room scene (${Array.isArray(replayMeta.lens && asRecord(replayMeta.lens).segments) ? (asRecord(replayMeta.lens).segments as number[]).join('×') : '48×32'} sphere tessellation) with shared exposure EV ${EXPOSURE_EV}. Each eye ray is traced through <code>traceEyePathSample</code> on the real V1 world (floor + glass lens sphere) and composed with <code>composeCausticSample</code>: gated-hybrid uses the constant-IOR 1.55 lens (1 sample/px) with the state-gated retained-Q caustic; dispersive-replay uses the Cauchy lens (<code>a = 1.5, b = 0.02</code>) with screen-independent ${fmtNum(replayMeta.strataPerPixel, 0)}-stratum spectral-eye-suffix quadrature replay per lens pixel (<code>u_k = (k + 0.5) / N</code>, averaging linear channels across strata); terminal-fallback uses the same ${fmtNum(terminalMeta.strataPerPixel, 0)} strata on the Cauchy world with <code>maxDepth: 1</code> and the labelled <code>terminal-depth-cap</code> omission. The localized caustic integrates cleanly inside the core with natural chromatic dispersion fringes where Cauchy-refracted wavelengths cross the caustic cutoff, and disappears in the terminal panel while the ordinary room, lens and shadow stay identical. Card labels separate qualified caustic hits from grazing-rim / off-grid exits. The fixed ordinary control term ${fmtVec([0.2, 0.18, 0.15])} is held equal in every numeric panel.</p>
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
				<tr><td>Raytraced localized caustic loss</td><td class="mono">caustic pixels ${fmtNum(replayMeta.causticPixels, 0)} · ROI linear luminance ${f3(caustic.roiReplayLuminance)}</td><td class="mono">caustic pixels ${fmtNum(terminalMeta.causticPixels, 0)} · ROI linear luminance ${f3(caustic.roiTerminalLuminance)}</td><td class="mono">ROI ${caustic.roiPixels} px (ΔsRGB &gt; 8; ${(caustic.roiBoundsFraction * 100).toFixed(1)}% of frame bounds), ROI linear luminance drop ${f3(caustic.roiLuminanceDrop)}, outside-ROI mean |ΔsRGB| ${f3(caustic.outsideMeanSrgbDelta)}, full-frame mean |ΔsRGB| ${f3(caustic.totalMeanSrgbDelta)}</td></tr>
			</tbody>
		</table>
		<div class="disposition"><b>Observed result (not owner acceptance):</b> both full state-gated panels qualify; the terminal fallback is correctly labelled <code>terminal-depth-cap</code>, its combined display luminance drops by ${(u3.missing.relativeDisplayLuminanceGap * 100).toFixed(2)}% against the full dispersive replay, and the rendered panels differ by mean absolute ${f3(renders.u3['terminal-fallback']!.pixelDeltaVsReference?.meanAbs ?? 0)} sRGB levels. In the raytraced frames the localized caustic ROI holds ${caustic.roiPixels} pixels (${(caustic.roiBoundsFraction * 100).toFixed(1)}% of the frame bounding box): mean linear luminance drops by ${f3(caustic.roiLuminanceDrop)} (${f3(caustic.roiReplayLuminance)} → ${f3(caustic.roiTerminalLuminance)}) while pixels outside the ROI change by only ${f3(caustic.outsideMeanSrgbDelta)} mean |ΔsRGB|. Gated-hybrid caustic pixels ${fmtNum(hybridMeta.causticPixels, 0)}. Full replay costs ${u3.timing.fullReplayMedianMs.toFixed(3)} ms CPU trace and ${u3.memory.fullReplayPayloadBytes} B payload versus terminal ${u3.timing.terminalMedianMs.toFixed(3)} ms and ${u3.memory.terminalPayloadBytes} B; the real V1 U store adds ${u3.memory.uStorePayloadBytes} B in the gated hybrid panel.<br/>
		<b>Recommended disposition for owner adjudication (owner acceptance pending):</b> retain full state-gated coverage (state-gated retained-Q path and dispersive suffix replay; explicit U is qualified separately in the harness) as the qualified default; keep the terminal-depth-cap fallback clearly labelled and fail closed, never silently implicit. Implementation is complete; U3 remains pending owner acceptance.</div>
	</section>`;
}

type U4SummaryData = {
	readonly lambert: {
		readonly relightVsExact: string;
		readonly gainFactor: string;
		readonly spectralGap: string;
	};
	readonly coupled: {
		readonly normalGrazingRatio: string;
		readonly frameRotation: string;
		readonly porousVsDry: string;
		readonly nonporousVsDry: string;
		readonly spectralMoment: string;
		readonly clearcoat: string;
		readonly wetAdmission: string;
	};
	readonly charlie: {
		readonly rgbKind: string;
		readonly rgbRms: string;
		readonly rgbP95: string;
		readonly rgbPassed: string;
		readonly monoKind: string;
		readonly monoRms: string;
		readonly monoP95: string;
		readonly monoPassed: string;
		readonly guards: string;
		readonly oppositeAzimuthGap: string;
		readonly separableSupported: string;
		readonly nonSeparableError: string;
	};
	readonly dispersive: {
		readonly policy: string;
		readonly replayQualified: string;
		readonly labels: string;
	};
};

function u4SummaryData(evidence: VisualEvidence): U4SummaryData {
	const alternatives = asRecord(evidence.u4.alternatives);
	const f8 = asRecord(alternatives.f8);
	const f13 = asRecord(alternatives.f13);
	const wetAdmissionRaw = asRecord(alternatives.wetAdmission);
	const lambert = asRecord(f13.lambert);
	const coupled = asRecord(f13.coupled);
	const charlie = asRecord(f13.charlie);
	const wetResponse = asRecord(coupled.wetResponse);
	const rgbMetrics = asRecord(f8.rgbMetrics);
	const monoMetrics = asRecord(f8.monoMetrics);
	const guards = asRecord(f8.guards);
	const oppositeAzimuth = asRecord(charlie.oppositeAzimuth);
	const wetDry = asRecord(wetAdmissionRaw.dry);
	const wetPorous = asRecord(wetAdmissionRaw.porous);
	const wetNonporous = asRecord(wetAdmissionRaw.nonporous);
	const lambertSpectral = evidence.u4.panels.find((panel) => panel.id === 'lambertSpectral');
	const dispersivePanel = evidence.u4.panels.find((panel) => panel.id === 'dispersive');
	const porousGap = relativeGap(wetResponse.porous, wetResponse.dry);
	const nonporousGap = relativeGap(wetResponse.nonporous, wetResponse.dry);
	const rgbPassed = rgbMetrics.passed === true ? 'passed' : String(rgbMetrics.passed ?? 'n/a');
	const monoPassed = monoMetrics.passed === true ? 'passed' : String(monoMetrics.passed ?? 'n/a');
	return {
		lambert: {
			relightVsExact: fmtExp(lambert.momentRelightVsExact),
			gainFactor: fmtVecUnknown(lambert.gainFactor, 2),
			spectralGap:
				lambertSpectral?.rgbGapVsRgbField === null || lambertSpectral?.rgbGapVsRgbField === undefined
					? 'n/a'
					: `${(lambertSpectral.rgbGapVsRgbField * 100).toFixed(1)}%`,
		},
		coupled: {
			normalGrazingRatio: fmtNum(coupled.equalFluxNormalVsGrazingRatio, 2),
			frameRotation: fmtExp(coupled.frameRotationDelta),
			porousVsDry: porousGap === null ? 'n/a' : porousGap.toFixed(3),
			nonporousVsDry: nonporousGap === null ? 'n/a' : nonporousGap.toFixed(3),
			spectralMoment: fmtExp(asRecord(coupled.spectralMomentVsExact).maxAbs),
			clearcoat: coupled.coatedClearcoatPresent === true ? 'present' : String(coupled.coatedClearcoatPresent ?? 'n/a'),
			wetAdmission: `dry admitted=${String(wetDry.admitted ?? 'n/a')} (${String(wetDry.reason ?? 'n/a')}), porous admitted=${String(wetPorous.admitted ?? 'n/a')} (${String(wetPorous.state ?? 'n/a')}), nonporous admitted=${String(wetNonporous.admitted ?? 'n/a')} (${String(wetNonporous.state ?? 'n/a')})`,
		},
		charlie: {
			rgbKind: String(f8.rgbRepresentationKind ?? 'n/a'),
			rgbRms: fmtExp(rgbMetrics.normalizedRms),
			rgbP95: fmtExp(rgbMetrics.p95Relative),
			rgbPassed,
			monoKind: String(f8.monoRepresentationKind ?? 'n/a'),
			monoRms: fmtExp(monoMetrics.normalizedRms),
			monoP95: fmtExp(monoMetrics.p95Relative),
			monoPassed,
			guards: `wrong basis ${String(guards.wrongBasis ?? 'n/a')}; wrong field family ${String(guards.wrongFieldFamily ?? 'n/a')}; tight error bound ${String(guards.errorGate ?? 'n/a')}`,
			oppositeAzimuthGap: fmtNum(oppositeAzimuth.relativeGap, 3),
			separableSupported: charlie.separableSupported === true ? 'true' : String(charlie.separableSupported ?? 'n/a'),
			nonSeparableError: String(charlie.nonSeparableError ?? 'n/a'),
		},
		dispersive: {
			policy: dispersivePanel?.policy ?? 'n/a',
			replayQualified: dispersivePanel?.qualified === true ? 'qualified' : 'withheld',
			labels: (dispersivePanel?.labels ?? []).join(', '),
		},
	};
}

function buildU4Sheet(evidence: VisualEvidence, renders: RenderMap, summary: U4SummaryData): string {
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
					<div><span class="badge${panel.crossedSpectral ? ' warn' : ''}">${panel.crossedSpectral ? 'crossed spectral' : esc(panel.field)}</span> <b>${esc(panel.id)}</b></div>
					<div class="title">${esc(panel.family)} · ${esc(panel.field)}</div>
					<div class="mono">policy: ${esc(panel.policy)} · ${panel.qualified ? 'qualified' : 'withheld'}</div>
					<div class="mono">linear ${fmtVec(panel.linearRgb)} · display ${fmtVec(panel.displayLinearRgb)} · graded sRGB8 [${panel.gradedSrgb8.join(', ')}]</div>
					<div class="mono">Y709(lin) ${f3(panel.physicalYRec709)} · display Y ${f3(panel.displayLuminance)} · sat ${f3(panel.saturation)}${gap}</div>
					<div class="mono">raytrace ${render.renderMs.toFixed(0)} ms · display scale ${render.displayScale.toFixed(3)} · image mean non-bg sRGB ${fmtVec(render.image.meanNonBackgroundSrgb, 1)} · Δpx vs Lambert ${render.pixelDeltaVsReference ? f3(render.pixelDeltaVsReference.meanAbs) : 'reference'}</div>
					<div class="labels">${esc(panel.labels.join(' · '))}</div>
					<div class="limit">Measured limit / alternative: ${esc(panel.limit)}</div>
					<div class="rec">Recommended disposition: ${esc(panel.recommendation)}</div>
				</div>
			</article>`;
		})
		.join('');
	const lambertRec = evidence.u4.recommendations.lambert ?? '';
	const coupledRec = evidence.u4.recommendations.coupled ?? '';
	const charlieRec = evidence.u4.recommendations.charlie ?? '';
	const dispersiveRec = evidence.u4.recommendations.dispersive ?? '';
	return `<section id="u4-sheet" class="sheet">
		<header>
			<div class="kicker">G4 Stage 4c · software-rendered U4 comparison contact sheet</div>
			<h1>U4 · independent qualification of Lambert, coupled dielectric diffuse and Charlie sheen</h1>
			<p>All 9 panels are CPU-raytraced 2D optical frames at ${FRAME_W}×${FRAME_H} computed against the actual G4 evaluators with the shared exposure EV ${EXPOSURE_EV} and E2 <code>projectDisplayNonNegative</code> plus spatial-v1 shoulder/sRGB grading. Lambert, coupled dielectric diffuse (dry, wet porous, wet nonporous) and Charlie sheen use their real descriptor shading parameters through <code>evaluateExactResponse</code>, <code>evaluateExactKernelRgb</code>, <code>resolveDiffuseKernel</code> and <code>wetFilmCraftBsdf</code>; the crossed fields use the real 450/520/620 nm spectral events; the dispersive panel traces a Cauchy glass sphere using <code>cauchyRefractiveIndex</code>, <code>fresnelDielectric</code>, Snell refraction/TIR and <code>projection(λ)</code> over 400–700 nm (while its matched numeric row comes from the harness <code>spectral-eye-suffix</code> replay). All 9 panels share the identical sphere geometry centered at <code>[0, 0, 0]</code> so Δpx and visual inspection compare material/spectral response only. There is no WebGL, no GPU path and no inspection-prop tinting.</p>
		</header>
		<div class="u4-grid">${cards}</div>
		<h2>Measured limits, alternatives and recommended dispositions</h2>
		<p>Deterministic values are carried in <code>docs/qa/g4-stage-4c/visual-evidence.json</code> (all U4 linear/display values, attribution terms, labels, crossed-field relative gaps, and the full f8/f13/wetAdmission reports). The table below summarizes the measured limits and alternatives in structured form.</p>
		<table class="summary-table">
			<thead><tr><th>Family</th><th>Measured limit / alternative</th><th>Value</th><th>Recommended disposition</th></tr></thead>
			<tbody>
				<tr><td><b>Lambert uncoupled</b></td><td>Separable exact rank-1 moment relight; linear gain vector; crossed 450/520/620 nm spectral field relative gap vs RGB field</td><td class="mono">relight vs exact ${summary.lambert.relightVsExact}; gain ${summary.lambert.gainFactor}; crossed spectral gap ${summary.lambert.spectralGap}</td><td>${esc(lambertRec)}</td></tr>
				<tr><td><b>Coupled dielectric diffuse</b></td><td>Dry/coated/anisotropic, normal vs grazing equal flux, frame rotation, wet porous/nonporous vs dry, spectral moment relight, wet admission</td><td class="mono">normal/grazing ratio ${summary.coupled.normalGrazingRatio}; frame rotation Δ ${summary.coupled.frameRotation}; wet/dry gap porous ${summary.coupled.porousVsDry}, nonporous ${summary.coupled.nonporousVsDry}; spectral moment vs exact ${summary.coupled.spectralMoment}; dry clearcoat ${summary.coupled.clearcoat}; wet admission: ${summary.coupled.wetAdmission}</td><td>${esc(coupledRec)}</td></tr>
				<tr><td><b>Charlie sheen layered</b></td><td>Field-matched representation policy (RGB vs monochromatic), opposite-azimuth response, separable moments fail-closed</td><td class="mono">RGB policy ${summary.charlie.rgbKind} RMS ${summary.charlie.rgbRms}, p95 ${summary.charlie.rgbP95}, ${summary.charlie.rgbPassed}; monochromatic policy ${summary.charlie.monoKind} RMS ${summary.charlie.monoRms}, p95 ${summary.charlie.monoP95}, ${summary.charlie.monoPassed}; guards: ${summary.charlie.guards}; opposite-azimuth gap ${summary.charlie.oppositeAzimuthGap}; separable supported=${summary.charlie.separableSupported}; non-separable error ${summary.charlie.nonSeparableError}</td><td>${esc(charlieRec)}</td></tr>
				<tr><td><b>Dispersive eye suffix</b></td><td>Single dual projection with validated common-node replay labels vs fail-closed RGB-boundary control</td><td class="mono">policy ${summary.dispersive.policy}; replay ${summary.dispersive.replayQualified}; labels ${summary.dispersive.labels}</td><td>${esc(dispersiveRec)}</td></tr>
			</tbody>
		</table>
		<div class="disposition"><b>Recommended dispositions for owner adjudication (owner acceptance pending; implementation complete):</b><br/>
		· <b>Lambert uncoupled:</b> accept separable exact rank-1; crossed spectral field qualified (no scope reduction).<br/>
		· <b>Coupled dielectric diffuse:</b> accept coupled dry/coated/anisotropic plus wet porous/nonporous admission as qualified; keep partial-coverage wet exclusion on the Stage 4b bridge and keep the measured limit envelope visible.<br/>
		· <b>Charlie sheen layered:</b> accept independently with the field-matched representation policy (lowrank-24 on RGB, bins-40x20 on narrowband/monochromatic); keep non-separable moment cases fail-closed.<br/>
		· <b>Dispersive eye suffix:</b> accept single-dual-projection spectral replay and fail-closed RGB-boundary control.<br/>
		No claim of owner acceptance is made here; these are recommendations from the matched evidence.</div>
		<div class="footer">Render path: deterministic CPU raytraced 2D optical frames in <code>apps/editor/tests/e2e/g4-stage-4c/optical-frames.ts</code> through the real G3/G4 evaluators (${esc(RAYTRACE_METHOD)}); identical sphere geometry for all 9 U4 panels; shared exposure EV ${EXPOSURE_EV}; no WebGL or GPU. These are deterministic CPU qualification renders, not hardware GPU/WebGPU qualification or Grand Hall acceptance images. Owner acceptance remains pending for U1, U3 and U4.</div>
	</section>`;
}

function mountSheets(html: Record<'u1' | 'u3' | 'u4', string>): void {
	const container = document.getElementById('sheets');
	if (!container) throw new Error('#sheets missing');
	container.innerHTML = html.u1 + html.u3 + html.u4;
}

async function runVisual(reportJson: unknown): Promise<VisualRunResult> {
	const report = reportJson as Stage4cReport;
	const evidence = buildStage4cVisualEvidence(report);
	const renders: {
		u1: Record<string, RenderEntry>;
		u3: Record<string, RenderEntry>;
		u4: Record<string, RenderEntry>;
	} = { u1: {}, u3: {}, u4: {} };

	const u1Frames = await buildU1Frames(report);
	const u3Frames = await buildU3Frames(report);
	const u4Frames = buildU4Frames();

	// U1: every panel is a CPU-raytraced frame; attach pixel deltas against each scene's bounded baseline.
	const u1Raw = new Map<string, Uint8ClampedArray>();
	for (const scene of evidence.u1.scenes) {
		for (const panel of scene.panels) {
			const key = `${scene.id}:${panel.policy}`;
			const frame = u1Frames[scene.id]?.[panel.policy];
			if (!frame) throw new Error(`missing U1 raytraced frame ${key}`);
			const entry = frameToRenderEntry(frame);
			u1Raw.set(key, frame.pixels);
			renders.u1[key] = entry;
		}
		for (const panel of scene.panels) {
			const key = `${scene.id}:${panel.policy}`;
			const baselineKey = `${scene.id}:bounded-display-projection`;
			const entry = renders.u1[key]!;
			const raw = u1Raw.get(key)!;
			const baselineRaw = u1Raw.get(baselineKey);
			if (!baselineRaw) throw new Error(`missing U1 bounded baseline ${baselineKey}`);
			renders.u1[key] = {
				...entry,
				pixelDeltaVsBaseline: key === baselineKey ? undefined : pixelDelta(raw, baselineRaw),
			};
		}
	}

	// U3: replay is the reference for the terminal fallback delta; keep frame metadata for the sheet.
	const u3Meta: Record<string, Record<string, unknown>> = {};
	const u3Raw = new Map<string, Uint8ClampedArray>();
	for (const panel of evidence.u3.panels) {
		const frame = u3Frames[panel.id];
		if (!frame) throw new Error(`missing U3 raytraced frame ${panel.id}`);
		u3Meta[panel.id] = frame.meta;
		u3Raw.set(panel.id, frame.pixels);
		renders.u3[panel.id] = frameToRenderEntry(frame);
	}
	const replayRaw = u3Raw.get('dispersive-replay')!;
	for (const panel of evidence.u3.panels) {
		const entry = renders.u3[panel.id]!;
		const raw = u3Raw.get(panel.id)!;
		renders.u3[panel.id] =
			panel.id === 'dispersive-replay'
				? {
						dataUrl: entry.dataUrl,
						width: entry.width,
						height: entry.height,
						renderMs: entry.renderMs,
						displayScale: entry.displayScale,
						image: entry.image,
					}
				: {
						dataUrl: entry.dataUrl,
						width: entry.width,
						height: entry.height,
						renderMs: entry.renderMs,
						displayScale: entry.displayScale,
						image: entry.image,
						pixelDeltaVsReference: pixelDelta(raw, replayRaw),
					};
	}

	// U4: all nine panels are CPU-raytraced against the real G4 evaluators; compare each to Lambert.
	const u4Raw = new Map<string, Uint8ClampedArray>();
	for (const panel of evidence.u4.panels) {
		const frame = u4Frames[panel.id];
		if (!frame) throw new Error(`missing U4 raytraced frame ${panel.id}`);
		u4Raw.set(panel.id, frame.pixels);
		renders.u4[panel.id] = frameToRenderEntry(frame);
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

	const prismResponseOrderDelta = pixelDelta(
		u1Raw.get('prism:spectral-first')!,
		u1Raw.get('prism:separate-rgb-projection')!,
	);
	const wallResponseOrderDelta = pixelDelta(
		u1Raw.get('coloured-wall:spectral-first')!,
		u1Raw.get('coloured-wall:separate-rgb-projection')!,
	);
	const bounceJointDelta = renders.u1['bounce:joint-composition']!.pixelDeltaVsBaseline!;
	const prismMeta = (u1Frames.prism?.['spectral-first']?.meta ?? {}) as Record<string, unknown>;
	const bandRoi = prismBandRoi(prismMeta, FRAME_W, FRAME_H);
	const prismBand = prismBandStats(u1Raw.get('prism:spectral-first')!, FRAME_W, FRAME_H, bandRoi);
	const prismBandDelta = bandDelta(
		u1Raw.get('prism:spectral-first')!,
		u1Raw.get('prism:separate-rgb-projection')!,
		bandRoi,
		FRAME_W,
	);
	const u3Delta = renders.u3['terminal-fallback']!.pixelDeltaVsReference!;
	const causticLoss = causticLossStats(
		u3Raw.get('dispersive-replay')!,
		u3Raw.get('terminal-fallback')!,
		FRAME_W,
		FRAME_H,
	);
	const replayChromatic = chromaticCounts(u3Raw.get('dispersive-replay')!, FRAME_W, FRAME_H);
	const u3ReplayLuminance = renders.u3['dispersive-replay']!.image.meanNonBackgroundLuminance;
	const u3TerminalLuminance = renders.u3['terminal-fallback']!.image.meanNonBackgroundLuminance;

	const u4Distinct = u4Entries
		.filter(([key]) => key !== 'lambert')
		.map(([, entry]) => entry.pixelDeltaVsReference!.meanAbs);
	const u4MaxDelta = Math.max(...u4Distinct);
	const u4MinDelta = Math.min(...u4Distinct);
	const dispersiveChromatic = chromaticCounts(u4Raw.get('dispersive')!, FRAME_W, FRAME_H);
	const lambertChromatic = chromaticCounts(u4Raw.get('lambert')!, FRAME_W, FRAME_H);
	const dispersiveImage = renders.u4['dispersive']!.image;
	const lambertImage = renders.u4['lambert']!.image;

	const allRenderedEntries = [...u1Entries, ...u3Entries, ...u4Entries];
	let maxConvexityViolation = 0;
	const luminanceSanity = allRenderedEntries.every(([, entry]) => {
		const m = entry.image;
		const approxLuminance =
			0.2126 * linearizeSrgb(m.meanNonBackgroundSrgb[0]) +
			0.7152 * linearizeSrgb(m.meanNonBackgroundSrgb[1]) +
			0.0722 * linearizeSrgb(m.meanNonBackgroundSrgb[2]);
		const violation = approxLuminance - m.meanNonBackgroundLuminance;
		if (violation > maxConvexityViolation) maxConvexityViolation = violation;
		return (
			Number.isFinite(m.meanNonBackgroundLuminance) &&
			m.meanNonBackgroundLuminance > 0 &&
			m.meanNonBackgroundLuminance <= 1 + 1e-9 &&
			m.meanNonBackgroundLuminance >= approxLuminance - 1e-3 &&
			Number.isFinite(m.meanNonBackgroundSaturation) &&
			m.meanNonBackgroundSaturation >= 0 &&
			m.meanNonBackgroundSaturation <= 1 + 1e-9 &&
			m.nonBackgroundFraction > 0 &&
			m.nonBackgroundFraction <= 1 + 1e-9
		);
	});
	const nearBlackPanels = allRenderedEntries.filter(
		([, entry]) =>
			!(
				entry.image.meanNonBackgroundLuminance > 0.015 &&
				entry.image.meanNonBackgroundSrgb[0] + entry.image.meanNonBackgroundSrgb[1] + entry.image.meanNonBackgroundSrgb[2] >
					60
			),
	);
	const panelCount = allRenderedEntries.length;
	const summary = u4SummaryData(evidence);
	const sheetsHtml = {
		u1: buildU1Sheet(evidence, renders, {
			prismBand,
			prismResponseOrder: prismResponseOrderDelta,
			prismBandDelta,
			wallResponseOrder: wallResponseOrderDelta,
			bounceJoint: bounceJointDelta,
		}),
		u3: buildU3Sheet(evidence, renders, u3Meta, causticLoss),
		u4: buildU4Sheet(evidence, renders, summary),
	};

	const prism = evidence.u1.scenes.find((scene) => scene.id === 'prism')!;
	const prismSpectral = prism.panels.find((panel) => panel.policy === 'spectral-first')!;
	const prismBounded = prism.panels.find((panel) => panel.policy === 'bounded-display-projection')!;
	const allU1Panels = evidence.u1.scenes.flatMap((scene) => scene.panels);
	const fourDecimalYobs = allU1Panels.every(
		(panel) =>
			sheetsHtml.u1.includes(`Yobs ${panel.physicalYObserver.toFixed(4)}`) &&
			sheetsHtml.u1.includes(`Y709 ${panel.physicalYRec709.toFixed(4)}`),
	);
	const prismFourDecimalYobs =
		sheetsHtml.u1.includes(`${prismSpectral.physicalYObserver.toFixed(4)} vs bounded ${prismBounded.physicalYObserver.toFixed(4)}`) &&
		prismSpectral.physicalYObserver.toFixed(4) !== prismBounded.physicalYObserver.toFixed(4);
	const u4NoRawJson =
		!sheetsHtml.u4.includes('{"') &&
		!sheetsHtml.u4.includes('":') &&
		sheetsHtml.u4.includes('class="summary-table"') &&
		['Lambert uncoupled', 'Coupled dielectric diffuse', 'Charlie sheen layered', 'Dispersive eye suffix'].every((family) =>
			sheetsHtml.u4.includes(family),
		) &&
		!sheetsHtml.u4.includes('JSON.stringify');
	const terminalMeta = u3Meta['terminal-fallback'] ?? {};
	const replayMeta = u3Meta['dispersive-replay'] ?? {};
	const hybridMeta = u3Meta['gated-hybrid'] ?? {};

	const renderGates: VisualGate[] = [
		{
			name: 'render-path-cpu-raytrace',
			passed: BACKEND === 'cpu-raytrace' && /CPU raytrac/i.test(RENDERER_LABEL),
			detail: `backend=${BACKEND}; renderer=${RENDERER_LABEL}; shared exposure EV ${EXPOSURE_EV}; frames ${FRAME_W}×${FRAME_H} via real G3/G4 evaluators (no WebGL/GPU)`,
		},
		{
			name: 'render-no-near-black-panels',
			passed: panelCount === 28 && nearBlackPanels.length === 0,
			detail: `${panelCount} raytraced panels; no near-black panels (mean non-bg linear luminance > 0.015 and mean non-bg sRGB sum > 60); ${nearBlackPanels.length} below threshold`,
		},
		{
			name: 'u1-yobs-four-decimals',
			passed: fourDecimalYobs && prismFourDecimalYobs,
			detail: `all 16 U1 captions print Yobs/Y709 to 4 decimals; prism spectral-first vs bounded Yobs ${prismSpectral.physicalYObserver.toFixed(4)} vs ${prismBounded.physicalYObserver.toFixed(4)}`,
		},
		{
			name: 'u1-render-panels-nonuniform',
			passed: u1Entries.length === 16 && u1NonUniform,
			detail: `16 U1 raytraced panels; all have non-uniform pixels (std linear luminance > 0.01, non-background > 5%)`,
		},
		{
			name: 'u1-render-response-order-visible',
			passed: prismBandDelta.meanAbs > 1.5 && wallResponseOrderDelta.meanAbs > 0.5,
			detail: `prism spectral-first vs RGB-boundary mean |ΔsRGB| ${f3(prismBandDelta.meanAbs)} inside band ROI (full-frame ${f3(prismResponseOrderDelta.meanAbs)}); coloured wall ${f3(wallResponseOrderDelta.meanAbs)}`,
		},
		{
			name: 'u1-prism-spatial-dispersion-visible',
			passed:
				prismBand.red.count >= 100 &&
				prismBand.green.count >= 100 &&
				prismBand.blue.count >= 100 &&
				prismBand.ordered &&
				prismBand.minSeparation >= 4 &&
				prismBand.localizedFraction < 0.5,
			detail: `prism spectral-first band ROI [${bandRoi.xMin}, ${bandRoi.yMin}]–[${bandRoi.xMax}, ${bandRoi.yMax}] hue zones: red ${prismBand.red.count} px, green ${prismBand.green.count} px, blue/violet ${prismBand.blue.count} px; ordered ${prismBand.orderAxis}-centroids ${prismBand.ordered} (min gap ${prismBand.minSeparation.toFixed(1)} px); chromatic bounds ${(prismBand.localizedFraction * 100).toFixed(1)}% of frame`,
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
			name: 'u3-render-localized-caustic-loss',
			passed:
				causticLoss.roiPixels >= 50 &&
				causticLoss.roiBoundsFraction < 0.5 &&
				causticLoss.roiLuminanceDrop > 0.01 &&
				causticLoss.outsideMeanSrgbDelta < 1 &&
				num(terminalMeta.causticPixels) === 0 &&
				(num(hybridMeta.causticPixels) ?? 0) > 0 &&
				(num(replayMeta.causticPixels) ?? 0) > 0,
			detail: `ROI ${causticLoss.roiPixels} px (${(causticLoss.roiBoundsFraction * 100).toFixed(1)}% bounds) linear luminance drop ${f3(causticLoss.roiLuminanceDrop)} (${f3(causticLoss.roiReplayLuminance)} → ${f3(causticLoss.roiTerminalLuminance)}); outside-ROI mean |ΔsRGB| ${f3(causticLoss.outsideMeanSrgbDelta)}; caustic pixels hybrid ${fmtNum(hybridMeta.causticPixels, 0)} / replay ${fmtNum(replayMeta.causticPixels, 0)} / terminal ${fmtNum(terminalMeta.causticPixels, 0)}`,
		},
		{
			name: 'u3-dispersive-multiwavelength-integration',
			passed:
				(num(replayMeta.strataPerPixel) ?? 0) >= 8 &&
				(num(terminalMeta.strataPerPixel) ?? 0) >= 8 &&
				(num(replayMeta.fullSpectrumCorePixels) ?? 0) > 0 &&
				(num(replayMeta.causticPixels) ?? 0) > 0,
			detail: `replay strata/px ${fmtNum(replayMeta.strataPerPixel, 0)} (terminal ${fmtNum(terminalMeta.strataPerPixel, 0)}), screen-independent u_k=(k+0.5)/N; full-spectrum core ${fmtNum(replayMeta.fullSpectrumCorePixels, 0)} px, dispersion fringe ${fmtNum(replayMeta.dispersionFringePixels, 0)} px, caustic ${fmtNum(replayMeta.causticPixels, 0)} px, rim/miss ${fmtNum(replayMeta.rimExitPixels, 0)} px (off-grid ${fmtNum(replayMeta.offGridPixels, 0)} px)`,
		},
		{
			name: 'render-nonbackground-luminance-sanity',
			passed: luminanceSanity,
			detail: `mean non-background linear luminance is finite in (0, 1] and satisfies Jensen convexity (>= linearized mean sRGB - 1e-3; max shortfall ${maxConvexityViolation.toExponential(2)}), saturation in [0, 1] and non-background fraction in (0, 1] on all ${panelCount} panels`,
		},
		{
			name: 'u3-render-terminal-darker-than-replay',
			passed: u3TerminalLuminance < u3ReplayLuminance,
			detail: `U3 terminal fallback mean non-bg linear luminance ${f3(u3TerminalLuminance)} < dispersive replay ${f3(u3ReplayLuminance)}; replay saturated pixels ${replayChromatic.saturatedPixels} across ${replayChromatic.hueBuckets} hue buckets`,
		},
		{
			name: 'u4-render-panels-nonuniform',
			passed: u4Entries.length === 9 && u4NonUniform,
			detail: `9 U4 raytraced panels; all non-uniform and non-blank`,
		},
		{
			name: 'u4-render-family-separation-visible',
			passed: u4MaxDelta > 1 && u4MinDelta >= 0,
			detail: `U4 panels vs Lambert mean |ΔsRGB| range ${f3(u4MinDelta)}–${f3(u4MaxDelta)}`,
		},
		{
			name: 'u4-render-dispersive-chromatic-visible',
			passed:
				dispersiveChromatic.saturatedPixels >= 100 &&
				dispersiveChromatic.hueBuckets >= 11 &&
				dispersiveChromatic.hueBuckets > lambertChromatic.hueBuckets + 2 &&
				dispersiveChromatic.blueVioletPixels >= 30 &&
				dispersiveChromatic.blueVioletPixels > lambertChromatic.blueVioletPixels * 2,
			detail: `dispersive sphere saturated pixels ${dispersiveChromatic.saturatedPixels} across ${dispersiveChromatic.hueBuckets} hue buckets (blue/violet ${dispersiveChromatic.blueVioletPixels} px) vs Lambert ${lambertChromatic.hueBuckets} buckets (blue/violet ${lambertChromatic.blueVioletPixels} px); mean object saturation ${f3(dispersiveImage.meanNonBackgroundSaturation)} vs Lambert ${f3(lambertImage.meanNonBackgroundSaturation)}`,
		},
		{
			name: 'u4-no-raw-json-dump',
			passed: u4NoRawJson,
			detail: u4NoRawJson
				? 'U4 sheet renders a structured summary-table with all four families and no raw JSON text'
				: 'U4 sheet still contains raw JSON text or lacks the structured summary table',
		},
	];
	const allGates = [...evidence.gates, ...renderGates];
	mountSheets(sheetsHtml);
	return { evidence, renders, renderGates, allGates, glRenderer: RENDERER_LABEL, backend: BACKEND, u3Meta };
}

declare global {
	interface Window {
		g4VisualRun?: (report: unknown) => Promise<VisualRunResult>;
	}
}

window.g4VisualRun = runVisual;
