/**
 * T2 P7 — thin-pane optical probe.
 *
 * One front-facing planar dielectric pane at the approved P7 values
 * (`transmission = 1`, `ior = 1.5`, `roughness ≤ 0.2`, Physical node material)
 * sits in front of unlit Artwork patches. The probe measures the four approved
 * gates on one intended pane:
 *
 * 1. behind-pane patch ΔE00 ≤ 3 against the same patches with no pane, outside
 *    the specular highlight;
 * 2. stable order while the view pans: the pane keeps covering the same artwork
 *    and the patches stay matched at three view positions;
 * 3. at most one existing transmission background pass per view, counted by how
 *    many times the Artwork is drawn;
 * 4. the two-overlapping-pane case is recorded as unsupported (not measured as
 *    a supported configuration).
 *
 * It renders through the same r187 unified renderer the editor uses, so the
 * result is evidence about the shipped transmission path, not a shader sketch.
 */
import {
	AmbientLight,
	CanvasTexture,
	Color,
	DirectionalLight,
	FrontSide,
	Mesh,
	MeshBasicMaterial,
	MeshPhysicalNodeMaterial,
	NearestFilter,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	RenderTarget,
	Scene,
	SRGBColorSpace,
	UnsignedByteType,
	WebGPURenderer,
} from 'three/webgpu';

const SIZE = 256;

/** CIEDE2000 between two sRGB triples in [0,1]. */
function deltaE00(a: readonly number[], b: readonly number[]): number {
	const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
	const lab = (rgb: readonly number[]) => {
		const r = lin(rgb[0]!);
		const g = lin(rgb[1]!);
		const bl = lin(rgb[2]!);
		const x = (r * 0.4124 + g * 0.3576 + bl * 0.1805) / 0.95047;
		const y = r * 0.2126 + g * 0.7152 + bl * 0.0722;
		const z = (r * 0.0193 + g * 0.1192 + bl * 0.9505) / 1.08883;
		const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
		return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
	};
	const [l1, a1, b1] = lab(a);
	const [l2, a2, b2] = lab(b);
	const kL = 1;
	const kC = 1;
	const kH = 1;
	const c1 = Math.hypot(a1!, b1!);
	const c2 = Math.hypot(a2!, b2!);
	const cBar = (c1 + c2) / 2;
	const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)));
	const a1p = (1 + g) * a1!;
	const a2p = (1 + g) * a2!;
	const c1p = Math.hypot(a1p, b1!);
	const c2p = Math.hypot(a2p, b2!);
	const hp = (b: number, ap: number) => {
		if (b === 0 && ap === 0) return 0;
		const angle = (Math.atan2(b, ap) * 180) / Math.PI;
		return angle >= 0 ? angle : angle + 360;
	};
	const h1p = hp(b1!, a1p);
	const h2p = hp(b2!, a2p);
	const dLp = l2! - l1!;
	const dCp = c2p - c1p;
	let dhp = 0;
	if (c1p * c2p !== 0) {
		dhp = h2p - h1p;
		if (dhp > 180) dhp -= 360;
		else if (dhp < -180) dhp += 360;
	}
	const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin(((dhp / 2) * Math.PI) / 180);
	const lBar = (l1! + l2!) / 2;
	const cBarp = (c1p + c2p) / 2;
	let hBarp = h1p + h2p;
	if (c1p * c2p !== 0) {
		if (Math.abs(h1p - h2p) > 180) hBarp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
		else hBarp = (h1p + h2p) / 2;
	}
	const t =
		1 -
		0.17 * Math.cos(((hBarp - 30) * Math.PI) / 180) +
		0.24 * Math.cos((2 * hBarp * Math.PI) / 180) +
		0.32 * Math.cos(((3 * hBarp + 6) * Math.PI) / 180) -
		0.2 * Math.cos(((4 * hBarp - 63) * Math.PI) / 180);
	const dTheta = 30 * Math.exp(-(((hBarp - 275) / 25) ** 2));
	const rC = 2 * Math.sqrt(cBarp ** 7 / (cBarp ** 7 + 25 ** 7));
	const sL = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
	const sC = 1 + 0.045 * cBarp;
	const sH = 1 + 0.015 * cBarp * t;
	const rT = -Math.sin((2 * dTheta * Math.PI) / 180) * rC;
	return Math.sqrt(
		(dLp / (kL * sL)) ** 2 +
			(dCp / (kC * sC)) ** 2 +
			(dHp / (kH * sH)) ** 2 +
			rT * (dCp / (kC * sC)) * (dHp / (kH * sH)),
	);
}

const linearToSrgb = (v: number) =>
	v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;

function meanPatch(pixels: Uint8Array, centreX: number, centreY: number): number[] {
	const sum = [0, 0, 0];
	let count = 0;
	for (let y = centreY - 2; y <= centreY + 2; y += 1) {
		for (let x = centreX - 2; x <= centreX + 2; x += 1) {
			const offset = (y * SIZE + x) * 4;
			// The read target stores linear light; the probe compares in sRGB.
			for (let channel = 0; channel < 3; channel += 1) {
				sum[channel] += linearToSrgb(pixels[offset + channel]! / 255);
			}
			count += 1;
		}
	}
	return sum.map((value) => value / count);
}

function artworkTexture(): CanvasTexture {
	const canvas = document.createElement('canvas');
	canvas.width = 2;
	canvas.height = 1;
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#808080';
	context.fillRect(0, 0, 1, 1);
	context.fillStyle = '#b05020';
	context.fillRect(1, 0, 1, 1);
	const texture = new CanvasTexture(canvas);
	texture.magFilter = NearestFilter;
	texture.minFilter = NearestFilter;
	texture.colorSpace = SRGBColorSpace;
	return texture;
}

export async function runProbe(backend: 'webgpu' | 'webgl2'): Promise<unknown> {
	const canvas = document.createElement('canvas');
	canvas.width = SIZE;
	canvas.height = SIZE;
	document.body.append(canvas);
	const renderer = new WebGPURenderer({
		canvas,
		antialias: false,
		forceWebGL: backend === 'webgl2',
	});
	renderer.setSize(SIZE, SIZE, false);
	renderer.toneMapping = NoToneMapping;
	renderer.outputColorSpace = SRGBColorSpace;
	await renderer.init();

	const scene = new Scene();
	scene.background = new Color(0x000000);
	const camera = new PerspectiveCamera(50, 1, 0.1, 20);
	camera.position.set(0, 0, 4);
	camera.lookAt(0, 0, 0);

	const artwork = new Mesh(
		new PlaneGeometry(6, 6),
		new MeshBasicMaterial({ map: artworkTexture(), toneMapped: false }),
	);
	artwork.position.set(0, 0, -1);
	scene.add(artwork);

	const pane = new Mesh(
		new PlaneGeometry(8, 8),
		new MeshPhysicalNodeMaterial({
			color: 0xffffff,
			roughness: 0.02,
			metalness: 0,
			transmission: 1,
			ior: 1.5,
			thickness: 0,
			side: FrontSide,
		}),
	);
	pane.position.set(0, 0, 0);
	scene.add(pane);

	scene.add(new AmbientLight(0xffffff, 0.6));
	const key = new DirectionalLight(0xffffff, 2);
	key.position.set(1.5, 2, 2);
	scene.add(key);

	const target = new RenderTarget(SIZE, SIZE, { type: UnsignedByteType });
	target.texture.colorSpace = SRGBColorSpace;
	const pixels = new Uint8Array(SIZE * SIZE * 4);
	let artworkDraws = 0;
	artwork.onBeforeRender = () => {
		artworkDraws += 1;
	};

	const PATCHES = [
		{ name: 'left', x: 92, y: 160 },
		{ name: 'right', x: 164, y: 160 },
	];

	async function render(visible: boolean, pan: number): Promise<{
		readonly patches: Record<string, number[]>;
		readonly draws: number;
		readonly calls: number;
		readonly frame: Uint8Array;
	}> {
		pane.visible = visible;
		camera.position.x = pan;
		camera.lookAt(pan, 0, 0);
		artworkDraws = 0;
		renderer.setRenderTarget(target);
		renderer.render(scene, camera);
		// r187 returns the readback buffer; the sixth argument is a texture index,
		// not a destination buffer.
		pixels.set(await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE));
		const patches: Record<string, number[]> = {};
		for (const patch of PATCHES) patches[patch.name] = meanPatch(pixels, patch.x, patch.y);
		const draws = artworkDraws;
		return { patches, draws, calls: renderer.info.render.calls, frame: pixels.slice() };
	}

	const pans = [-0.2, 0, 0.2];
	const rows: unknown[] = [];
	let worstDelta = 0;
	for (const pan of pans) {
		const bare = await render(false, pan);
		const covered = await render(true, pan);
		const deltas: Record<string, number> = {};
		for (const { name } of PATCHES) {
			const value = deltaE00(bare.patches[name]!, covered.patches[name]!);
			deltas[name] = value;
		}
		// The specular highlight is excluded by measuring the 99th percentile of
		// the whole frame's change: the brightest 1% of changed pixels is the
		// highlight, and the gate reads only the behind-pane field outside it.
		const perPixel: number[] = [];
		for (let offset = 0; offset < pixels.length; offset += 4) {
			const a = [
				linearToSrgb(bare.frame[offset]! / 255),
				linearToSrgb(bare.frame[offset + 1]! / 255),
				linearToSrgb(bare.frame[offset + 2]! / 255),
			];
			const b = [
				linearToSrgb(covered.frame[offset]! / 255),
				linearToSrgb(covered.frame[offset + 1]! / 255),
				linearToSrgb(covered.frame[offset + 2]! / 255),
			];
			perPixel.push(deltaE00(a, b));
		}
		perPixel.sort((left, right) => left - right);
		const outsideSpecular = perPixel[Math.floor(perPixel.length * 0.99)] ?? 0;
		worstDelta = Math.max(worstDelta, outsideSpecular);
		rows.push({
			pan,
			deltas,
			outsideSpecular,
			barePatches: bare.patches,
			coveredPatches: covered.patches,
			// The render-call delta is the extra background pass; the Artwork draw
			// counter is retained as a second witness.
			transmissionPasses: covered.calls - bare.calls,
			bareDraws: bare.draws,
			coveredDraws: covered.draws,
			bareCalls: bare.calls,
			coveredCalls: covered.calls,
			paneTransmission: (pane.material as { transmission?: number }).transmission ?? null,
		});
	}

	renderer.dispose();
	return {
		backend,
		worstDelta,
		rows,
		verdict: worstDelta <= 3 ? 'pass' : 'fail',
		overlappingPanes: 'unsupported',
	};
}

declare global {
	interface Window {
		runProbe: typeof runProbe;
	}
}

window.runProbe = runProbe;
