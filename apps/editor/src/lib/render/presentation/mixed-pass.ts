/**
 * The mixed Stage frame (World graded, ink ungraded), the X2 miniature lens
 * route, and the attachments they own.
 * See `frame-presenter.ts` for the frame contract; this module is its one
 * implementation so the presenter's router stays small.
 *
 * The X2 lens path uses a non-MSAA half-float target with a sampleable
 * Depth32F depth texture, a bounded 32-tap golden-angle disk gather (linear
 * scene colour in, linear scene colour out), the same display grading as the
 * ordinary mixed frame (or calibrated view gain), preserved depth for Stage
 * ink, and one sRGB present. Lens blur never touches the non-lens path.
 */
import {
	DepthTexture,
	FloatType,
	HalfFloatType,
	LinearFilter,
	NoBlending,
	NoToneMapping,
	OrthographicCamera,
	RGBAFormat,
	RenderTarget,
	Vector2,
	Vector4,
	type Camera,
	type Object3D,
	type Scene,
} from 'three';
import { screenUV, texture, toneMappingExposure, uniform } from 'three/tsl';
import { NodeMaterial, QuadMesh, type WebGPURenderer } from 'three/webgpu';
import { spatialShoulderPremultiplied } from './spatial-shoulder';
import { buildLensDofNode, buildLensWritebackNode } from './lens-nodes';
import type { PresentationLensQualified } from './optics/thin-lens';

const SCRATCH = new Vector2();
const QUAD_CAMERA = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
const VIEWPORT = new Vector4();
const SCISSOR = new Vector4();

function worldBytesOf(width: number, height: number, samples: number): number {
	const px = width * height;
	// RGBA16F colour (+ MSAA copy) + 32-bit depth/stencil (x samples).
	const colour = px * 8 * (1 + (samples > 0 ? samples : 0));
	const depth = px * 4 * Math.max(1, samples);
	return colour + depth;
}

function scratchBytesOf(width: number, height: number): number {
	return width * height * 8;
}

function lensBytesOf(width: number, height: number): number {
	// RGBA16F colour + 32-bit sampleable depth texture; no MSAA.
	return width * height * 12;
}

export type MixedPassStats = {
	readonly mixedFrames: number;
	readonly lensFrames: number;
	readonly dofFrames: number;
	readonly attachmentBytes: number;
	readonly attachmentSamples: number;
	readonly attachmentSize: readonly [number, number] | null;
	readonly lastFrameDraws: number;
};

export type LensPassOptions = {
	readonly lens: PresentationLensQualified;
	/** True when the World response is `spatial-v1`; false is calibrated gain only. */
	readonly spatial: boolean;
	/** Shoulder exposure (`2^EV * viewGain`) when spatial is true. */
	readonly exposure: number;
	/** Calibrated linear view gain when spatial is false. */
	readonly calibratedGain: number;
	/** Ink layer index to draw after the World+grade, or null for no ink draw. */
	readonly inkLayer: number | null;
};

export function createMixedPass(options: {
	readonly renderer: WebGPURenderer;
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
}) {
	const { renderer, rawRender } = options;
	let mixedFrames = 0;
	let lensFrames = 0;
	let dofFrames = 0;
	let lastFrameDraws = 0;

	let world: RenderTarget | null = null;
	let lens: RenderTarget | null = null;
	let scratch: RenderTarget | null = null;
	let gradeQuad: QuadMesh | null = null;
	let writebackQuad: QuadMesh | null = null;
	let presentQuad: QuadMesh | null = null;
	let lensDofQuad: QuadMesh | null = null;
	let lensWritebackQuad: QuadMesh | null = null;
	let lensPresentQuad: QuadMesh | null = null;
	let worldSize: [number, number] | null = null;
	let lensSize: [number, number] | null = null;
	let scratchSize: [number, number] | null = null;
	let samples = 0;
	let lastSize: [number, number] | null = null;

	const uNear = uniform(1);
	const uFar = uniform(1000);
	const uLookScale = uniform(1);
	const uAperture = uniform(1);
	const uFocal = uniform(0.023);
	const uRepresentedFocus = uniform(1);
	const uFocusMeters = uniform(1);
	const uHalo = uniform(0);
	const uMaxRadius = uniform(12);
	const uViewportHeight = uniform(720);
	const uTexel = uniform(new Vector2(1 / 1280, 1 / 720));
	const uWriteSpatial = uniform(0);
	const uExposure = uniform(1);
	const uCalibratedGain = uniform(1);

	function makeMaterial(fragment: unknown): NodeMaterial {
		const material = new NodeMaterial();
		material.fragmentNode = fragment as never;
		material.depthTest = false;
		material.depthWrite = false;
		material.blending = NoBlending;
		material.toneMapped = false;
		return material;
	}

	function disposeQuad(quad: QuadMesh | null): void {
		(quad?.material as { dispose(): void } | undefined)?.dispose();
		quad?.geometry?.dispose?.();
	}

	function ensureScratch(width: number, height: number): RenderTarget {
		if (scratch === null) {
			scratch = new RenderTarget(width, height, {
				type: HalfFloatType,
				format: RGBAFormat,
				depthBuffer: false,
				stencilBuffer: false,
				generateMipmaps: false,
				minFilter: LinearFilter,
				magFilter: LinearFilter,
				samples: 0,
			});
			scratchSize = [width, height];
		} else if (scratchSize![0] !== width || scratchSize![1] !== height) {
			scratch.setSize(width, height);
			scratchSize = [width, height];
		}
		return scratch;
	}

	function ensureWorldResources(
		width: number,
		height: number,
	): { world: RenderTarget; scratch: RenderTarget } {
		const wantedSamples = (renderer as unknown as { samples: number }).samples ?? 0;
		const scratchTarget = ensureScratch(width, height);
		if (world === null) {
			world = new RenderTarget(width, height, {
				type: HalfFloatType,
				format: RGBAFormat,
				depthBuffer: true,
				stencilBuffer: true,
				generateMipmaps: false,
				minFilter: LinearFilter,
				magFilter: LinearFilter,
				samples: wantedSamples,
			});
			// The ink pass loads the World's multisampled colour and depth/stencil
			// back instead of finding them invalidated after the resolve.
			(world as unknown as { storeMultisampledColorBuffer: boolean }).storeMultisampledColorBuffer =
				true;
			(world as unknown as { storeMultisampledDepthBuffer: boolean }).storeMultisampledDepthBuffer =
				true;
			worldSize = [width, height];
			samples = wantedSamples;

			gradeQuad = new QuadMesh(
				makeMaterial(
					(spatialShoulderPremultiplied as unknown as (c: unknown, e: unknown) => unknown)(
						texture(world.texture, screenUV),
						toneMappingExposure,
					),
				),
			);
			writebackQuad = new QuadMesh(makeMaterial(texture(scratchTarget.texture, screenUV)));
			presentQuad = new QuadMesh(makeMaterial(texture(world.texture, screenUV)));
		} else if (worldSize![0] !== width || worldSize![1] !== height) {
			world.setSize(width, height);
			worldSize = [width, height];
		}
		return { world, scratch: scratchTarget };
	}

	function lensDofNode(target: RenderTarget) {
		return buildLensDofNode(target, {
			uNear,
			uFar,
			uLookScale,
			uAperture,
			uFocal,
			uRepresentedFocus,
			uFocusMeters,
			uHalo,
			uMaxRadius,
			uViewportHeight,
			uTexel,
		});
	}

	function lensWritebackNode(target: RenderTarget) {
		return buildLensWritebackNode(target, { uExposure, uCalibratedGain, uWriteSpatial });
	}

	function ensureLensResources(
		width: number,
		height: number,
	): { lens: RenderTarget; scratch: RenderTarget } {
		const scratchTarget = ensureScratch(width, height);
		if (lens === null) {
			const depthTexture = new DepthTexture(width, height, FloatType);
			depthTexture.name = 'X2LensDepth';
			lens = new RenderTarget(width, height, {
				type: HalfFloatType,
				format: RGBAFormat,
				depthBuffer: true,
				stencilBuffer: false,
				depthTexture,
				generateMipmaps: false,
				minFilter: LinearFilter,
				magFilter: LinearFilter,
				samples: 0,
			});
			lensSize = [width, height];
			lensDofQuad = new QuadMesh(makeMaterial(lensDofNode(lens)));
			lensWritebackQuad = new QuadMesh(makeMaterial(lensWritebackNode(scratchTarget)));
			lensPresentQuad = new QuadMesh(makeMaterial(texture(lens.texture, screenUV)));
		} else if (lensSize![0] !== width || lensSize![1] !== height) {
			// RenderTarget.setSize does not resize an explicit depth texture, so
			// recreate the lens target and the quads that close over its textures.
			lens.dispose();
			lens.depthTexture?.dispose();
			disposeQuad(lensDofQuad);
			disposeQuad(lensWritebackQuad);
			disposeQuad(lensPresentQuad);
			const depthTexture = new DepthTexture(width, height, FloatType);
			depthTexture.name = 'X2LensDepth';
			lens = new RenderTarget(width, height, {
				type: HalfFloatType,
				format: RGBAFormat,
				depthBuffer: true,
				stencilBuffer: false,
				depthTexture,
				generateMipmaps: false,
				minFilter: LinearFilter,
				magFilter: LinearFilter,
				samples: 0,
			});
			lensSize = [width, height];
			lensDofQuad = new QuadMesh(makeMaterial(lensDofNode(lens)));
			lensWritebackQuad = new QuadMesh(makeMaterial(lensWritebackNode(scratchTarget)));
			lensPresentQuad = new QuadMesh(makeMaterial(texture(lens.texture, screenUV)));
		}
		return { lens, scratch: scratchTarget };
	}

	function full(target: RenderTarget): void {
		target.viewport.set(0, 0, target.width, target.height);
		target.scissor.set(0, 0, target.width, target.height);
		target.scissorTest = false;
	}

	function run(scene: Scene, camera: Camera, inkLayer: number, forward: () => void): void {
		const buffer = renderer.getDrawingBufferSize(SCRATCH);
		const width = Math.max(1, Math.round(buffer.x));
		const height = Math.max(1, Math.round(buffer.y));
		const { world: worldTarget, scratch: scratchTarget } = ensureWorldResources(width, height);
		samples = (worldTarget as unknown as { samples: number }).samples ?? 0;
		lastSize = [width, height];
		const bit = 1 << inkLayer;
		const mask = camera.layers.mask;
		const ratio = renderer.getPixelRatio();
		const viewport = renderer.getViewport(VIEWPORT).clone();
		const scissor = renderer.getScissor(SCISSOR).clone();
		const scissorTest = renderer.getScissorTest();
		const previousTarget = renderer.getRenderTarget();
		const previousAutoClear = renderer.autoClear;
		const previousBackground = scene.background;
		const previousTone = renderer.toneMapping;
		let draws = 0;
		try {
			try {
				// 1. World, into the preserved-attachment target, through the counted draw.
				worldTarget.viewport.set(
					viewport.x * ratio,
					viewport.y * ratio,
					viewport.z * ratio,
					viewport.w * ratio,
				);
				worldTarget.scissor.set(
					scissor.x * ratio,
					scissor.y * ratio,
					scissor.z * ratio,
					scissor.w * ratio,
				);
				worldTarget.scissorTest = scissorTest;
				camera.layers.mask = mask & ~bit;
				renderer.setRenderTarget(worldTarget);
				renderer.autoClear = true;
				forward();
				draws += 1;

				// 2. Grade into scratch; 3. write the graded colour back, nothing else.
				renderer.autoClear = false;
				full(scratchTarget);
				full(worldTarget);
				renderer.setRenderTarget(scratchTarget);
				rawRender(gradeQuad!, QUAD_CAMERA);
				renderer.setRenderTarget(worldTarget);
				rawRender(writebackQuad!, QUAD_CAMERA);
				draws += 2;

				// 4. Ink on the preserved depth/stencil: same camera, no background, no clear.
				worldTarget.viewport.set(
					viewport.x * ratio,
					viewport.y * ratio,
					viewport.z * ratio,
					viewport.w * ratio,
				);
				worldTarget.scissor.set(
					scissor.x * ratio,
					scissor.y * ratio,
					scissor.z * ratio,
					scissor.w * ratio,
				);
				worldTarget.scissorTest = scissorTest;
				camera.layers.mask = bit;
				scene.background = null;
				renderer.setRenderTarget(worldTarget);
				rawRender(scene, camera);
				draws += 1;
			} finally {
				camera.layers.mask = mask;
				scene.background = previousBackground;
			}
			// 5. Present: sRGB only. The viewport covers the whole target; the surface's
			// own scissor (a Look-through frame) still bounds what is written.
			camera.layers.mask = mask;
			renderer.setRenderTarget(previousTarget);
			renderer.toneMapping = NoToneMapping;
			renderer.autoClear = false;
			renderer.setViewport(0, 0, worldTarget.width / ratio, worldTarget.height / ratio);
			rawRender(presentQuad!, QUAD_CAMERA);
			draws += 1;
		} finally {
			renderer.toneMapping = previousTone;
			renderer.autoClear = previousAutoClear;
			renderer.setViewport(viewport.x, viewport.y, viewport.z, viewport.w);
			renderer.setScissor(scissor.x, scissor.y, scissor.z, scissor.w);
			renderer.setScissorTest(scissorTest);
			renderer.setRenderTarget(previousTarget);
		}
		mixedFrames += 1;
		lastFrameDraws = draws;
	}

	function runLens(
		scene: Scene,
		camera: Camera,
		forward: () => void,
		lensOptions: LensPassOptions,
	): void {
		const buffer = renderer.getDrawingBufferSize(SCRATCH);
		const width = Math.max(1, Math.round(buffer.x));
		const height = Math.max(1, Math.round(buffer.y));
		const { lens: lensTarget, scratch: scratchTarget } = ensureLensResources(width, height);
		lastSize = [width, height];
		const inkLayer = lensOptions.inkLayer;
		const bit = inkLayer === null ? 0 : 1 << inkLayer;
		const mask = camera.layers.mask;
		const ratio = renderer.getPixelRatio();
		const viewport = renderer.getViewport(VIEWPORT).clone();
		const scissor = renderer.getScissor(SCISSOR).clone();
		const scissorTest = renderer.getScissorTest();
		const previousTarget = renderer.getRenderTarget();
		const previousAutoClear = renderer.autoClear;
		const previousBackground = scene.background;
		const previousTone = renderer.toneMapping;
		const perspective = camera as unknown as { near?: number; far?: number };
		const near =
			typeof perspective.near === 'number' &&
			Number.isFinite(perspective.near) &&
			perspective.near > 0
				? perspective.near
				: 0.1;
		const far =
			typeof perspective.far === 'number' &&
			Number.isFinite(perspective.far) &&
			perspective.far > near
				? perspective.far
				: 1000;
		uNear.value = near;
		uFar.value = far;
		uLookScale.value = lensOptions.lens.lookScale;
		uAperture.value = lensOptions.lens.aperture;
		uFocal.value = lensOptions.lens.focalLengthMeters;
		uRepresentedFocus.value = lensOptions.lens.representedFocusMeters;
		uFocusMeters.value = lensOptions.lens.focusMeters;
		uHalo.value = lensOptions.lens.halo;
		uMaxRadius.value = lensOptions.lens.previewBlurRadiusPx;
		uViewportHeight.value = lensTarget.height;
		uTexel.value.set(1 / lensTarget.width, 1 / lensTarget.height);
		uWriteSpatial.value = lensOptions.spatial ? 1 : 0;
		uExposure.value = lensOptions.exposure;
		uCalibratedGain.value = lensOptions.calibratedGain;
		let draws = 0;
		try {
			try {
				// 1. World into the linear lens target (counted once).
				lensTarget.viewport.set(
					viewport.x * ratio,
					viewport.y * ratio,
					viewport.z * ratio,
					viewport.w * ratio,
				);
				lensTarget.scissor.set(
					scissor.x * ratio,
					scissor.y * ratio,
					scissor.z * ratio,
					scissor.w * ratio,
				);
				lensTarget.scissorTest = scissorTest;
				camera.layers.mask = inkLayer === null ? mask : mask & ~bit;
				renderer.setRenderTarget(lensTarget);
				renderer.autoClear = true;
				forward();
				draws += 1;

				// 2. Bounded disk gather from linear colour + depth into scratch.
				renderer.autoClear = false;
				full(scratchTarget);
				full(lensTarget);
				renderer.setRenderTarget(scratchTarget);
				rawRender(lensDofQuad!, QUAD_CAMERA);
				draws += 1;

				// 3. Grade/apply calibrated gain back over colour; depth stays intact.
				renderer.setRenderTarget(lensTarget);
				rawRender(lensWritebackQuad!, QUAD_CAMERA);
				draws += 1;

				// 4. Untouched ink on the preserved depth, below output.
				if (inkLayer !== null) {
					lensTarget.viewport.set(
						viewport.x * ratio,
						viewport.y * ratio,
						viewport.z * ratio,
						viewport.w * ratio,
					);
					lensTarget.scissor.set(
						scissor.x * ratio,
						scissor.y * ratio,
						scissor.z * ratio,
						scissor.w * ratio,
					);
					lensTarget.scissorTest = scissorTest;
					camera.layers.mask = bit;
					scene.background = null;
					renderer.setRenderTarget(lensTarget);
					rawRender(scene, camera);
					draws += 1;
				}
			} finally {
				camera.layers.mask = mask;
				scene.background = previousBackground;
			}
			// 5. Present once: output sRGB transfer only.
			camera.layers.mask = mask;
			renderer.setRenderTarget(previousTarget);
			renderer.toneMapping = NoToneMapping;
			renderer.autoClear = false;
			renderer.setViewport(0, 0, lensTarget.width / ratio, lensTarget.height / ratio);
			rawRender(lensPresentQuad!, QUAD_CAMERA);
			draws += 1;
		} finally {
			renderer.toneMapping = previousTone;
			renderer.autoClear = previousAutoClear;
			renderer.setViewport(viewport.x, viewport.y, viewport.z, viewport.w);
			renderer.setScissor(scissor.x, scissor.y, scissor.z, scissor.w);
			renderer.setScissorTest(scissorTest);
			renderer.setRenderTarget(previousTarget);
		}
		lensFrames += 1;
		dofFrames += 1;
		lastFrameDraws = draws;
	}

	function totalAttachmentBytes(): number {
		let bytes = 0;
		if (world !== null && worldSize !== null)
			bytes += worldBytesOf(worldSize[0], worldSize[1], samples);
		if (lens !== null && lensSize !== null) bytes += lensBytesOf(lensSize[0], lensSize[1]);
		if (scratch !== null && scratchSize !== null)
			bytes += scratchBytesOf(scratchSize[0], scratchSize[1]);
		return bytes;
	}

	return {
		run,
		runLens,
		stats(): MixedPassStats {
			return {
				mixedFrames,
				lensFrames,
				dofFrames,
				attachmentBytes: totalAttachmentBytes(),
				attachmentSamples: samples,
				attachmentSize: lastSize,
				lastFrameDraws,
			};
		},
		dispose(): void {
			world?.dispose();
			lens?.dispose();
			lens?.depthTexture?.dispose();
			scratch?.dispose();
			for (const quad of [
				gradeQuad,
				writebackQuad,
				presentQuad,
				lensDofQuad,
				lensWritebackQuad,
				lensPresentQuad,
			]) {
				disposeQuad(quad);
			}
			world = lens = scratch = null;
			gradeQuad = writebackQuad = presentQuad = null;
			lensDofQuad = lensWritebackQuad = lensPresentQuad = null;
			worldSize = lensSize = scratchSize = lastSize = null;
			samples = 0;
		},
	};
}
