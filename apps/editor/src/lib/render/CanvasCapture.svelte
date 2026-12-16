<script module lang="ts">
	/**
	 * X1 · DEV-only offscreen readback of a live hosted canvas.
	 *
	 * A studio capture is not a production rendering path: it draws the live
	 * scene with the live camera on the existing renderer, through Three's own
	 * output pass into a reusable 8-bit target, then reads that target back. It
	 * never changes `preserveDrawingBuffer`, `renderMode`, the canvas presenter
	 * or the production frame loop. It exists so headless qualification can see
	 * the final presentation the renderer actually builds, not a compositor
	 * screenshot of a continuously redrawn canvas.
	 */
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
	type Capture = () => Promise<CanvasCaptureResult | null>;
	const captures = new Map<string, Capture>();
	function install() {
		if (!import.meta.env.DEV) return;
		(globalThis as { __biskiqCanvasCapture?: unknown }).__biskiqCanvasCapture = async (
			surface = 'preview',
		) => {
			const capture = captures.get(surface);
			return capture === undefined ? null : capture();
		};
	}
</script>

<script lang="ts">
	import { onDestroy } from 'svelte';
	import { useThrelte } from '@threlte/core';
	import { Color, RenderTarget, UnsignedByteType, Vector3, type Camera, type Scene } from 'three';
	import type { WebGPURenderer } from 'three/webgpu';
	import { useCanvasRendererState } from './renderer-context';

	let { surface = 'stage' }: { surface?: string } = $props();
	const { scene, camera } = useThrelte();
	const rendererState = useCanvasRendererState();
	let target: RenderTarget | null = null;

	function flipRows(pixels: Uint8Array, width: number, height: number): Uint8Array {
		const rowBytes = width * 4;
		const flipped = new Uint8Array(pixels.length);
		for (let y = 0; y < height; y += 1) {
			flipped.set(pixels.subarray((height - 1 - y) * rowBytes, (height - y) * rowBytes), y * rowBytes);
		}
		return flipped;
	}

	async function capture(): Promise<CanvasCaptureResult | null> {
		const renderer = rendererState.renderer as WebGPURenderer | null;
		const lens = camera.current as Camera | undefined;
		if (renderer === null || lens === undefined) return null;
		const canvas = renderer.domElement as HTMLCanvasElement;
		const sourceWidth = Math.max(1, canvas.width);
		const sourceHeight = Math.max(1, canvas.height);
		const scale = Math.min(1, 960 / sourceWidth);
		const width = Math.max(2, Math.round(sourceWidth * scale));
		const height = Math.max(2, Math.round(sourceHeight * scale));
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
			const draw = () => renderer.render(scene as Scene, lens);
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

	install();
	captures.set(surface, capture);
	onDestroy(() => {
		if (captures.get(surface) === capture) captures.delete(surface);
		target?.dispose();
		target = null;
	});
</script>
