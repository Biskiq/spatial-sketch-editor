/**
 * The mixed Stage frame (World graded, ink ungraded) and the attachments it owns.
 * See `frame-presenter.ts` for the five-step contract; this module is its one
 * implementation so the presenter's router stays small.
 */
import {
	HalfFloatType,
	LinearFilter,
	NoBlending,
	OrthographicCamera,
	RenderTarget,
	RGBAFormat,
	Vector2,
	Vector4,
	NoToneMapping,
	type Camera,
	type Object3D,
	type Scene,
} from 'three';
import { screenUV, texture, toneMappingExposure } from 'three/tsl';
import { NodeMaterial, QuadMesh, type WebGPURenderer } from 'three/webgpu';
import { spatialShoulderPremultiplied } from './spatial-shoulder';

const SCRATCH = new Vector2();
const QUAD_CAMERA = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
const VIEWPORT = new Vector4();
const SCISSOR = new Vector4();

function bytesOf(width: number, height: number, samples: number): number {
	const px = width * height;
	// RGBA16F colour (+ MSAA copy) + 32-bit depth/stencil (x samples) + RGBA16F scratch.
	const colour = px * 8 * (1 + (samples > 0 ? samples : 0));
	const depth = px * 4 * Math.max(1, samples);
	const scratch = px * 8;
	return colour + depth + scratch;
}

export type MixedPassStats = {
	readonly mixedFrames: number;
	readonly attachmentBytes: number;
	readonly attachmentSamples: number;
	readonly attachmentSize: readonly [number, number] | null;
	readonly lastFrameDraws: number;
};

export function createMixedPass(options: {
	readonly renderer: WebGPURenderer;
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
}) {
	const { renderer, rawRender } = options;
	let mixedFrames = 0;
	let lastFrameDraws = 0;

	let world: RenderTarget | null = null;
	let scratch: RenderTarget | null = null;
	let gradeQuad: QuadMesh | null = null;
	let writebackQuad: QuadMesh | null = null;
	let presentQuad: QuadMesh | null = null;
	let size: [number, number] | null = null;
	let samples = 0;

	function ensureResources(): { world: RenderTarget; scratch: RenderTarget } {
		const buffer = renderer.getDrawingBufferSize(SCRATCH);
		const width = Math.max(1, Math.round(buffer.x));
		const height = Math.max(1, Math.round(buffer.y));
		const wantedSamples = (renderer as unknown as { samples: number }).samples ?? 0;
		if (world === null || scratch === null) {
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
			samples = wantedSamples;
			size = [width, height];

			gradeQuad = new QuadMesh(
				makeMaterial(
					(spatialShoulderPremultiplied as unknown as (c: unknown, e: unknown) => unknown)(
						texture(world.texture, screenUV),
						toneMappingExposure,
					),
				),
			);
			writebackQuad = new QuadMesh(makeMaterial(texture(scratch.texture, screenUV)));
			presentQuad = new QuadMesh(makeMaterial(texture(world.texture, screenUV)));
		} else if (size![0] !== width || size![1] !== height) {
			world.setSize(width, height);
			scratch.setSize(width, height);
			size = [width, height];
		}
		return { world, scratch };
	}

	function makeMaterial(fragment: unknown): NodeMaterial {
		const material = new NodeMaterial();
		material.fragmentNode = fragment as never;
		material.depthTest = false;
		material.depthWrite = false;
		material.blending = NoBlending;
		material.toneMapped = false;
		return material;
	}

	function run(scene: Scene, camera: Camera, inkLayer: number, forward: () => void): void {
		const { world: worldTarget, scratch: scratchTarget } = ensureResources();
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
		const full = (target: RenderTarget): void => {
			target.viewport.set(0, 0, target.width, target.height);
			target.scissor.set(0, 0, target.width, target.height);
			target.scissorTest = false;
		};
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

	return {
		run,
		stats(): MixedPassStats {
			return {
				mixedFrames,
				attachmentBytes: size === null ? 0 : bytesOf(size[0], size[1], samples),
				attachmentSamples: samples,
				attachmentSize: size,
				lastFrameDraws,
			};
		},
		dispose(): void {
			world?.dispose();
			scratch?.dispose();
			for (const quad of [gradeQuad, writebackQuad, presentQuad]) {
				(quad?.material as { dispose(): void } | undefined)?.dispose();
				quad?.geometry?.dispose?.();
			}
			world = null;
			scratch = null;
			gradeQuad = writebackQuad = presentQuad = null;
			size = null;
		},
	};
}
