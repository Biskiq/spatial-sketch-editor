<script module lang="ts">
	/**
	 * X1 · DEV-only offscreen readback of a live hosted canvas, plus G4 Stage 6b
	 * WS0 linear (scene-linear float) readback and camera view control.
	 *
	 * A studio capture is not a production rendering path: it draws the live
	 * scene with the live camera on the existing renderer, through Three's own
	 * output pass into a reusable 8-bit target, then reads that target back. It
	 * never changes `preserveDrawingBuffer`, `renderMode`, the canvas presenter
	 * or the production frame loop. It exists so headless qualification can see
	 * the final presentation the renderer actually builds, not a compositor
	 * screenshot of a continuously redrawn canvas.
	 *
	 * The linear mode renders the same live scene on the same renderer into a
	 * float RGBA target with tone mapping disabled, so per-term linear values can
	 * be read without display grading. The returned preview PNG is explicitly a
	 * graded preview, not a product output.
	 */
	import { encodeSrgb } from './presentation/reproduction';

	export type CanvasCapturePoint = readonly [number, number, number];

	export type CanvasCaptureResult = {
		readonly width: number;
		readonly height: number;
		readonly backend: string | null;
		readonly dataUrl: string;
		readonly style: unknown;
		readonly illumination: unknown;
		readonly presenter: unknown;
		readonly camera: {
			readonly position: readonly [number, number, number];
			readonly direction: readonly [number, number, number];
		};
	};

	export type LinearCapturePointSample = {
		readonly ndc: readonly [number, number];
		readonly pixel: readonly [number, number];
		readonly inside: boolean;
		readonly value: readonly [number, number, number, number] | null;
	};

	export type LinearCaptureResult =
		| {
				readonly ok: true;
				readonly width: number;
				readonly height: number;
				readonly backend: string | null;
				readonly finite: boolean;
				readonly nonFiniteValues: number;
				readonly minLuminance: number;
				readonly maxLuminance: number;
				readonly meanLuminance: number;
				readonly p95Luminance: number;
				readonly nonZeroPixels: number;
				readonly previewGain: number;
				readonly dataUrl: string;
				readonly camera: {
					readonly position: readonly [number, number, number];
					readonly direction: readonly [number, number, number];
				};
				readonly points: readonly LinearCapturePointSample[];
				/** The picture itself, row 0 at the top, when asked for. */
				readonly rgba?: Float32Array;
		  }
		| { readonly ok: false; readonly reason: string };

	export type CanvasViewRead = {
		readonly position: readonly [number, number, number];
		readonly direction: readonly [number, number, number];
		readonly fov: number | null;
		readonly aspect: number | null;
		readonly near: number | null;
		readonly far: number | null;
		readonly projection: readonly number[];
		readonly canvas: { readonly width: number; readonly height: number };
		readonly cameraClass: string;
	};

	export type CanvasViewSet = {
		readonly position: CanvasCapturePoint;
		readonly target: CanvasCapturePoint;
		readonly fov?: number;
		// An evaluated projection matrix, when a harness matches a second surface
		// to an authored ViewportEvaluation lens. Preview does not run the camera
		// director in the no-Experience path.
		readonly projection?: readonly number[];
	};

	export type CanvasProjectedPoint = {
		readonly ndc: readonly [number, number];
		readonly pixel: readonly [number, number];
		readonly inside: boolean;
		readonly inFront: boolean;
	};

	export type CanvasCaptureOptions = {
		readonly mode?: 'graded' | 'linear';
		readonly points?: readonly CanvasCapturePoint[];
		/** Linear mode: also hand over every pixel, for a comparison inside the page. */
		readonly rgba?: boolean;
		/** Linear mode: the World as it is drawn, without the traced picture over it. */
		readonly drawn?: boolean;
	};

	type Capture = (options?: CanvasCaptureOptions) => Promise<CanvasCaptureResult | LinearCaptureResult | null>;
	type ViewRead = () => CanvasViewRead;
	type ViewSet = (next: CanvasViewSet) => CanvasViewRead;
	type Project = (points: readonly CanvasCapturePoint[]) => readonly CanvasProjectedPoint[];
	const captures = new Map<string, Capture>();
	const viewReaders = new Map<string, ViewRead>();
	const viewSetters = new Map<string, ViewSet>();
	const projectors = new Map<string, Project>();
	let installed = false;
	function install() {
		if (!import.meta.env.DEV) return;
		const target = globalThis as {
			__biskiqCanvasCapture?: unknown;
			__biskiqCanvasView?: unknown;
			__biskiqCanvasProject?: unknown;
		};
		if (installed) return;
		installed = true;
		target.__biskiqCanvasCapture = async (surface = 'preview', options?: CanvasCaptureOptions) => {
			const capture = captures.get(surface);
			return capture === undefined ? null : capture(options);
		};
		target.__biskiqCanvasView = (surface: string, next?: CanvasViewSet) => {
			if (next !== undefined) {
				const setter = viewSetters.get(surface);
				return setter === undefined ? null : setter(next);
			}
			const reader = viewReaders.get(surface);
			return reader === undefined ? null : reader();
		};
		target.__biskiqCanvasProject = (surface: string, points: readonly CanvasCapturePoint[]) => {
			const project = projectors.get(surface);
			return project === undefined ? null : project(points);
		};
	}
</script>

<script lang="ts">
	import { onDestroy } from 'svelte';
	import { useThrelte } from '@threlte/core';
	import {
		Color,
		FloatType,
		NoToneMapping,
		PerspectiveCamera,
		RenderTarget,
		UnsignedByteType,
		Vector3,
		type Camera,
		type Scene,
	} from 'three';
	import type { WebGPURenderer } from 'three/webgpu';
	import { useCanvasRendererState } from './renderer-context';
	import { G3_RENDER_ORDER } from './transport/overlay';

	let { surface = 'stage' }: { surface?: string } = $props();
	const { scene, camera, invalidate } = useThrelte();
	const rendererState = useCanvasRendererState();
	let target: RenderTarget | null = null;
	let linearTarget: RenderTarget | null = null;

	function flipRows(pixels: Uint8Array, width: number, height: number): Uint8Array {
		const rowBytes = width * 4;
		const flipped = new Uint8Array(pixels.length);
		for (let y = 0; y < height; y += 1) {
			flipped.set(pixels.subarray((height - 1 - y) * rowBytes, (height - y) * rowBytes), y * rowBytes);
		}
		return flipped;
	}

	function flipFloatRows(pixels: Float32Array, width: number, height: number): Float32Array {
		const rowValues = width * 4;
		const flipped = new Float32Array(pixels.length);
		for (let y = 0; y < height; y += 1) {
			flipped.set(
				pixels.subarray((height - 1 - y) * rowValues, (height - y) * rowValues),
				y * rowValues,
			);
		}
		return flipped;
	}

	function captureSize(): { width: number; height: number } {
		const canvas = rendererState.renderer?.domElement as HTMLCanvasElement | undefined;
		const sourceWidth = Math.max(1, canvas?.width ?? 1);
		const sourceHeight = Math.max(1, canvas?.height ?? 1);
		const scale = Math.min(1, 960 / sourceWidth);
		return {
			width: Math.max(2, Math.round(sourceWidth * scale)),
			height: Math.max(2, Math.round(sourceHeight * scale)),
		};
	}

	function updateLens(lens: Camera): void {
		lens.updateMatrixWorld();
		lens.matrixWorldInverse.copy(lens.matrixWorld).invert();
	}

	function viewRead(lens: Camera): CanvasViewRead {
		updateLens(lens);
		const direction = new Vector3();
		lens.getWorldDirection(direction);
		const world = new Vector3().setFromMatrixPosition(lens.matrixWorld);
		const perspective = lens instanceof PerspectiveCamera;
		return {
			position: [world.x, world.y, world.z],
			direction: [direction.x, direction.y, direction.z],
			fov: perspective ? lens.fov : null,
			aspect: perspective ? lens.aspect : null,
			near: perspective ? lens.near : null,
			far: perspective ? lens.far : null,
			projection: Array.from(lens.projectionMatrix.elements),
			canvas: {
				width: Math.max(1, rendererState.renderer?.domElement?.width ?? 1),
				height: Math.max(1, rendererState.renderer?.domElement?.height ?? 1),
			},
			cameraClass: lens.type,
		};
	}

	function projectWith(
		lens: Camera,
		points: readonly CanvasCapturePoint[],
		width: number,
		height: number,
	): CanvasProjectedPoint[] {
		updateLens(lens);
		const view = lens.matrixWorldInverse.elements;
		const projection = lens.projectionMatrix.elements;
		const mul = (m: ArrayLike<number>, x: number, y: number, z: number, w: number) => [
			m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w,
			m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w,
			m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w,
			m[3]! * x + m[7]! * y + m[11]! * z + m[15]! * w,
		];
		return points.map((point) => {
			const eye = mul(view, point[0], point[1], point[2], 1);
			const clip = mul(projection, eye[0], eye[1], eye[2], eye[3]);
			const w = clip[3]!;
			const ndcX = w !== 0 ? clip[0]! / w : Number.NaN;
			const ndcY = w !== 0 ? clip[1]! / w : Number.NaN;
			// Right-handed view space looks down -Z; affine view matrices keep eye[3] = 1.
			const inFront = eye[2]! < 0 && clip[3]! > 0;
			const inside =
				inFront && Number.isFinite(ndcX) && Number.isFinite(ndcY) && Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1;
			const pixelX = Math.min(width - 1, Math.max(0, Math.floor(((ndcX + 1) / 2) * width)));
			const pixelY = Math.min(height - 1, Math.max(0, Math.floor(((1 - ndcY) / 2) * height)));
			return {
				ndc: [ndcX, ndcY] as const,
				pixel: [pixelX, pixelY] as const,
				inside,
				inFront,
			};
		});
	}

	async function captureGraded(): Promise<CanvasCaptureResult | null> {
		const renderer = rendererState.renderer as WebGPURenderer | null;
		const lens = camera.current as Camera | undefined;
		if (renderer === null || lens === undefined) return null;
		const { width, height } = captureSize();
		if (
			target === null ||
			target.width !== width ||
			target.height !== height ||
			target.texture.type !== UnsignedByteType
		) {
			target?.dispose();
			target = new RenderTarget(width, height, { type: UnsignedByteType, samples: 0 });
		}
		const previousTarget = renderer.getRenderTarget();
		const previousOutput = renderer.getOutputRenderTarget();
		const previousMapping = renderer.toneMapping;
		const previousExposure = renderer.toneMappingExposure;
		const previousAutoClear = renderer.autoClear;
		const previousScissorTest = renderer.getScissorTest();
		const previousColor = renderer.getClearColor(new Color());
		const previousAlpha = renderer.getClearAlpha();
		let copy: Promise<ArrayLike<number> | Uint8Array> | null = null;
		try {
			target.viewport.set(0, 0, width, height);
			target.scissor.set(0, 0, width, height);
			target.scissorTest = false;
			renderer.autoClear = true;
			// Three's own output pass applies the live tone mapping/exposure and the
			// output colour space to the offscreen target, exactly as to the canvas.
			renderer.setRenderTarget(null);
			renderer.setOutputRenderTarget(target);
			const draw = () => drawWhole(() => renderer.render(scene as Scene, lens));
			if (rendererState.presenter !== null) {
				if (rendererState.presenter.drawSnapshot(draw) === null) return null;
			} else draw();
			copy = renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
		} catch {
			return null;
		} finally {
			renderer.setOutputRenderTarget(previousOutput);
			renderer.setRenderTarget(previousTarget);
			renderer.toneMapping = previousMapping;
			renderer.toneMappingExposure = previousExposure;
			renderer.autoClear = previousAutoClear;
			renderer.setScissorTest(previousScissorTest);
			renderer.setClearColor(previousColor, previousAlpha);
		}
		if (copy === null) return null;
		try {
			const raw = await copy;
			const read = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
			const rows =
				read.length === width * height * 4 ? read : read.subarray(0, width * height * 4);
			const pixels = rendererState.backend === 'webgpu' ? rows : flipRows(rows, width, height);
			const bitmapCanvas = document.createElement('canvas');
			bitmapCanvas.width = width;
			bitmapCanvas.height = height;
			const context = bitmapCanvas.getContext('2d');
			if (context === null) return null;
			const image = context.createImageData(width, height);
			image.data.set(pixels);
			context.putImageData(image, 0, 0);
			const direction = new Vector3();
			lens.updateMatrixWorld();
			lens.getWorldDirection(direction);
			const worldPosition = new Vector3().setFromMatrixPosition(lens.matrixWorld);
			const stats = globalThis as {
				__biskiqStyleStatsBySurface?: Record<string, unknown>;
				__biskiqIlluminationControl?: { state?: () => unknown };
				__biskiqLocalReflectionControl?: { state?: () => unknown };
			};
			const presenterStats = rendererState.presenter === null ? null : rendererState.presenter.stats();
			return {
				width,
				height,
				backend: rendererState.backend,
				dataUrl: bitmapCanvas.toDataURL('image/png'),
				style: stats.__biskiqStyleStatsBySurface?.[surface] ?? null,
				illumination: stats.__biskiqIlluminationControl?.state?.() ?? null,
				camera: {
					position: [worldPosition.x, worldPosition.y, worldPosition.z],
					direction: [direction.x, direction.y, direction.z],
				},
				presenter:
					presenterStats === null
						? null
						: {
								path: presenterStats.path,
								snapshotDraws: presenterStats.snapshotDraws,
								lensResolution: presenterStats.lensResolution,
								lensFrames: presenterStats.lensFrames,
								dofFrames: presenterStats.dofFrames,
								mixedFrames: presenterStats.mixedFrames,
								lastFrameDraws: presenterStats.lastFrameDraws,
								attachmentBytes: presenterStats.attachmentBytes,
								attachmentSize: presenterStats.attachmentSize,
							},
			};
		} catch {
			return null;
		}
	}

	function normalizeLinearReadback(raw: unknown, expectedValues: number): Float32Array | null {
		if (raw instanceof Float32Array) {
			return raw.length >= expectedValues ? raw.subarray(0, expectedValues) : null;
		}
		if (ArrayBuffer.isView(raw)) {
			const view = raw as unknown as {
				buffer: ArrayBuffer;
				byteOffset: number;
				byteLength: number;
				BYTES_PER_ELEMENT: number;
			};
			if (view.BYTES_PER_ELEMENT === 4) {
				const values = new Float32Array(view.buffer, view.byteOffset, Math.floor(view.byteLength / 4));
				return values.length >= expectedValues ? values.subarray(0, expectedValues) : null;
			}
			if (view.BYTES_PER_ELEMENT === 2) {
				// Half-float readback: convert each 16-bit value to float32.
				const halves = new Uint16Array(view.buffer, view.byteOffset, Math.floor(view.byteLength / 2));
				if (halves.length < expectedValues) return null;
				const values = new Float32Array(expectedValues);
				for (let i = 0; i < expectedValues; i += 1) {
					const h = halves[i]!;
					const sign = h & 0x8000 ? -1 : 1;
					const exponent = (h >> 10) & 0x1f;
					const fraction = h & 0x3ff;
					values[i] =
						exponent === 0
							? sign * 2 ** -14 * (fraction / 1024)
							: exponent === 31
								? fraction === 0
									? sign * Infinity
									: Number.NaN
								: sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
				}
				return values;
			}
		}
		return null;
	}

	/** Draws a picture to keep: a traced tile that is still coming over the drawn view is all there. */
	function drawWhole(draw: () => void) {
		const traced = (scene as Scene).children.filter((o) => o.renderOrder === G3_RENDER_ORDER);
		for (const overlay of traced) overlay.userData.whole = true;
		try {
			draw();
		} finally {
			for (const overlay of traced) overlay.userData.whole = false;
		}
	}

	async function captureLinear(options?: CanvasCaptureOptions): Promise<LinearCaptureResult> {
		const renderer = rendererState.renderer as WebGPURenderer | null;
		const lens = camera.current as Camera | undefined;
		if (renderer === null || lens === undefined) return { ok: false, reason: 'renderer-or-camera-missing' };
		const { width, height } = captureSize();
		if (
			linearTarget === null ||
			linearTarget.width !== width ||
			linearTarget.height !== height ||
			linearTarget.texture.type !== FloatType
		) {
			linearTarget?.dispose();
			linearTarget = new RenderTarget(width, height, { type: FloatType, samples: 0 });
		}
		const previousTarget = renderer.getRenderTarget();
		const previousOutput = renderer.getOutputRenderTarget();
		const previousMapping = renderer.toneMapping;
		const previousExposure = renderer.toneMappingExposure;
		const previousAutoClear = renderer.autoClear;
		const previousScissorTest = renderer.getScissorTest();
		const previousColor = renderer.getClearColor(new Color());
		const previousAlpha = renderer.getClearAlpha();
		let raw: unknown;
		try {
			linearTarget.viewport.set(0, 0, width, height);
			linearTarget.scissor.set(0, 0, width, height);
			linearTarget.scissorTest = false;
			renderer.autoClear = true;
			renderer.toneMapping = NoToneMapping;
			renderer.toneMappingExposure = 1;
			renderer.setOutputRenderTarget(null);
			renderer.setRenderTarget(linearTarget);
			const traced = options?.drawn
				? (scene as Scene).children.filter((o) => o.visible && o.renderOrder === G3_RENDER_ORDER)
				: [];
			const draw = () => {
				for (const overlay of traced) overlay.visible = false;
				drawWhole(() => renderer.render(scene as Scene, lens));
				for (const overlay of traced) overlay.visible = true;
			};
			if (rendererState.presenter !== null) {
				if (rendererState.presenter.drawSnapshot(draw) === null) {
					return { ok: false, reason: 'presenter-snapshot-unavailable' };
				}
			} else draw();
			raw = await renderer.readRenderTargetPixelsAsync(linearTarget, 0, 0, width, height);
		} catch (error) {
			return { ok: false, reason: `linear-capture-failed:${error instanceof Error ? error.message : String(error)}` };
		} finally {
			renderer.setOutputRenderTarget(previousOutput);
			renderer.setRenderTarget(previousTarget);
			renderer.toneMapping = previousMapping;
			renderer.toneMappingExposure = previousExposure;
			renderer.autoClear = previousAutoClear;
			renderer.setScissorTest(previousScissorTest);
			renderer.setClearColor(previousColor, previousAlpha);
		}
		const expected = width * height * 4;
		const normalized = normalizeLinearReadback(raw, expected);
		if (normalized === null) {
			return { ok: false, reason: `unexpected-linear-readback:${String((raw as { length?: number } | null)?.length ?? 'unknown')}` };
		}
		const pixels =
			rendererState.backend === 'webgpu'
				? normalized
				: flipFloatRows(normalized, width, height);
		let nonFiniteValues = 0;
		let minLuminance = Infinity;
		let maxLuminance = 0;
		let sumLuminance = 0;
		let nonZeroPixels = 0;
		const luminances = new Float32Array(width * height);
		for (let i = 0, p = 0; i < pixels.length; i += 4, p += 1) {
			const r = pixels[i]!;
			const g = pixels[i + 1]!;
			const b = pixels[i + 2]!;
			if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
				nonFiniteValues += 1;
				luminances[p] = 0;
				continue;
			}
			const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
			luminances[p] = lum;
			minLuminance = Math.min(minLuminance, lum);
			maxLuminance = Math.max(maxLuminance, lum);
			sumLuminance += lum;
			if (lum > 0) nonZeroPixels += 1;
		}
		if (!Number.isFinite(minLuminance)) minLuminance = 0;
		const sorted = Array.from(luminances).sort((a, b) => a - b);
		const p95Luminance = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
		const previewGain = 1 / Math.max(1e-6, p95Luminance);
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d');
		if (context === null) return { ok: false, reason: 'canvas-2d-unavailable' };
		const image = context.createImageData(width, height);
		for (let i = 0; i < pixels.length; i += 4) {
			image.data[i] = Math.round(encodeSrgb(Math.min(1, Math.max(0, (pixels[i] ?? 0) * previewGain))) * 255);
			image.data[i + 1] = Math.round(encodeSrgb(Math.min(1, Math.max(0, (pixels[i + 1] ?? 0) * previewGain))) * 255);
			image.data[i + 2] = Math.round(encodeSrgb(Math.min(1, Math.max(0, (pixels[i + 2] ?? 0) * previewGain))) * 255);
			image.data[i + 3] = 255;
		}
		context.putImageData(image, 0, 0);
		const projected = projectWith(lens, options?.points ?? [], width, height);
		const points = projected.map((point) => {
			if (!point.inside || !point.inFront) {
				return { ndc: point.ndc, pixel: point.pixel, inside: false, value: null };
			}
			const index = (point.pixel[1] * width + point.pixel[0]) * 4;
			return {
				ndc: point.ndc,
				pixel: point.pixel,
				inside: true,
				value: [
					pixels[index] ?? 0,
					pixels[index + 1] ?? 0,
					pixels[index + 2] ?? 0,
					pixels[index + 3] ?? 0,
				] as const,
			};
		});
		const view = viewRead(lens);
		return {
			ok: true,
			width,
			height,
			backend: rendererState.backend,
			finite: nonFiniteValues === 0,
			nonFiniteValues,
			minLuminance,
			maxLuminance,
			meanLuminance: sumLuminance / (width * height),
			p95Luminance,
			nonZeroPixels,
			previewGain,
			dataUrl: canvas.toDataURL('image/png'),
			camera: { position: view.position, direction: view.direction },
			points,
			...(options?.rgba ? { rgba: pixels } : {}),
		};
	}

	const capture: Capture = async (options) => {
		if (options?.mode === 'linear') return captureLinear(options);
		return captureGraded();
	};

	install();
	captures.set(surface, capture);
	viewReaders.set(surface, () => {
		const lens = camera.current as Camera | undefined;
		if (lens === undefined) throw new Error('camera missing');
		return viewRead(lens);
	});
	viewSetters.set(surface, (next) => {
		const lens = camera.current as Camera | undefined;
		if (lens === undefined) throw new Error('camera missing');
		lens.position.set(next.position[0], next.position[1], next.position[2]);
		lens.lookAt(next.target[0], next.target[1], next.target[2]);
		if (next.fov !== undefined && lens instanceof PerspectiveCamera) {
			lens.fov = next.fov;
			lens.updateProjectionMatrix();
		}
		if (
			next.projection !== undefined &&
			next.projection.length === 16 &&
			lens instanceof PerspectiveCamera
		) {
			lens.projectionMatrix.fromArray(next.projection as number[]);
			lens.projectionMatrixInverse.copy(lens.projectionMatrix).invert();
		}
		updateLens(lens);
		invalidate();
		return viewRead(lens);
	});
	projectors.set(surface, (points) => {
		const lens = camera.current as Camera | undefined;
		if (lens === undefined) return [];
		const { width, height } = captureSize();
		return projectWith(lens, points, width, height);
	});
	onDestroy(() => {
		if (captures.get(surface) === capture) captures.delete(surface);
		viewReaders.delete(surface);
		viewSetters.delete(surface);
		projectors.delete(surface);
		target?.dispose();
		target = null;
		linearTarget?.dispose();
		linearTarget = null;
	});
</script>
