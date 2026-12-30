/**
 * G3 · the view-tile overlay: a renderer-owned full-view pass, never a World
 * material lease. It draws last in the World pass with the renderer's own
 * exposure and shoulder; its alpha is the tile's ownership mask, gated per
 * draw so only the main view (never G2's secondary views, LF3 capture or a
 * shadow pass) sees it.
 *
 * Texels are uploaded in premultiplied alpha (`rgb * a, a`) and blended with
 * `OneFactor` / `OneMinusSrcAlphaFactor` so `LinearFilter` upsampling when the
 * tile is capped below the viewport resolution never double-multiplies alpha
 * into a dark silhouette halo.
 */
import {
	CustomBlending,
	DataTexture,
	DataUtils,
	ExternalTexture,
	HalfFloatType,
	LinearFilter,
	Mesh,
	OneFactor,
	OneMinusSrcAlphaFactor,
	PlaneGeometry,
	RGBAFormat,
	type Camera,
	type Texture,
} from 'three';
import { MeshBasicNodeMaterial, type TextureNode } from 'three/webgpu';
import { positionGeometry, texture as textureNode, uniform, uv, vec2, vec4 } from 'three/tsl';
import { tagCaptureQuiet } from '../resources/capture-fallback';
import type { TracePass } from './host';

export const G3_RENDER_ORDER = 1_000_000;
/** How long the traced picture takes to come over the drawn one, and the most it gains in a draw. */
const FADE_MS = 500;
const MOST_A_DRAW = 1 / 30;

export type TileOverlayDraw = {
	/** The overlay mesh's real visibility at the renderer draw call. */
	readonly visible: boolean;
	/** Epoch of the pass texture currently bound to the overlay material, or null. */
	readonly boundEpoch: string | null;
	readonly camera: Camera;
};

/** Bytes of one shown tile; the denoiser makes the next one beside it. */
export function overlayBytes(size: { width: number; height: number }, clean: boolean): number {
	return size.width * size.height * 8 * (clean ? 2 : 1);
}

export function createTileOverlay(
	visibleTo: (camera: Camera) => boolean,
	onBeforeDraw?: (draw: TileOverlayDraw) => boolean,
) {
	const gate = uniform(0);
	/** How much of the tile is on screen, and when that was last drawn. */
	let share = 0;
	let drawnAt = 0;
	/** The tile takes its place little by little: the drawn picture under it is of the same light. */
	function comesOver(): number {
		const now = performance.now();
		if (share === 0) drawnAt = now - FADE_MS;
		share = Math.min(1, share + Math.min(MOST_A_DRAW, (now - drawnAt) / FADE_MS));
		drawnAt = now;
		return share;
	}
	let tex: DataTexture | null = null;
	/** A cleaned tile that already lies on the GPU; its maker owns the memory. */
	let external: ExternalTexture | null = null;
	/** Tells the maker that nothing drawn from here on reads it. */
	let giveBack: (() => void) | null = null;
	let boundEpoch: string | null = null;
	let bytes = 0;
	const material = new MeshBasicNodeMaterial({
		transparent: true,
		// Texels are already premultiplied on upload; keep `premultipliedAlpha: false`
		// so three's node output does not multiply `s.rgb` by `s.a` a second time.
		premultipliedAlpha: false,
		blending: CustomBlending,
		blendSrc: OneFactor,
		blendDst: OneMinusSrcAlphaFactor,
		blendSrcAlpha: OneFactor,
		blendDstAlpha: OneMinusSrcAlphaFactor,
		depthTest: false,
		depthWrite: false,
		fog: false,
	});
	material.toneMapped = true;
	material.vertexNode = vec4(positionGeometry.xy, 0, 1);
	const untagCapture = tagCaptureQuiet(material, { kind: 'hide' });
	const geometry = new PlaneGeometry(2, 2);
	const mesh = new Mesh(geometry, material);
	mesh.name = 'g3-view-tile';
	mesh.frustumCulled = false;
	mesh.renderOrder = G3_RENDER_ORDER;
	mesh.castShadow = false;
	mesh.receiveShadow = false;
	mesh.userData.g3Overlay = true;
	mesh.visible = false;
	mesh.onBeforeRender = (_renderer, _scene, camera) => {
		const allowed = onBeforeDraw
			? onBeforeDraw({ visible: mesh.visible, boundEpoch, camera })
			: true;
		const shows = mesh.visible && allowed && visibleTo(camera);
		// A picture that someone keeps has all of the tile.
		gate.value = !shows ? 0 : mesh.userData.whole ? 1 : comesOver();
	};

	/** Bound once: later tiles only change the texture, which needs no new pipeline. */
	let bound: TextureNode<'vec4'> | null = null;
	function sample(source: Texture) {
		if (bound) {
			bound.value = source;
			return;
		}
		// The tile's row 0 is the view's top. Flip in the lookup: `flipY` on a
		// half-float data upload is honoured by one backend and not the other.
		bound = textureNode(source, vec2(uv().x, uv().y.oneMinus()));
		material.colorNode = bound.rgb.mul(gate);
		material.opacityNode = bound.a.mul(gate);
		material.needsUpdate = true;
	}

	function drop() {
		tex?.dispose();
		external?.dispose();
		tex = null;
		external = null;
		giveBack?.();
		giveBack = null;
		boundEpoch = null;
		bytes = 0;
	}

	return {
		mesh,
		bytes: () => bytes,
		/** Shows the tile that was installed, or takes it off the screen at once. */
		show(on: boolean) {
			if (on && !mesh.visible) share = 0;
			mesh.visible = on;
		},
		/** Whether more of the tile is to come with the next draw. */
		comes: () => mesh.visible && share < 1,
		/**
		 * Show one pass: upload it (premultiplied half float; alpha is the ownership mask), or bind
		 * `clean`, the same tile as the display denoiser left it on the GPU. A tile on loan stays until
		 * another takes its place, and `release` gives it back.
		 */
		install(
			pass: TracePass,
			epoch: string | null = null,
			clean: object | null = null,
			release: (() => void) | null = null,
		) {
			if (clean) {
				if (external?.sourceTexture !== clean) {
					drop();
					external = new ExternalTexture(clean as never);
					external.format = RGBAFormat;
					external.type = HalfFloatType;
					external.magFilter = LinearFilter;
					external.minFilter = LinearFilter;
					external.generateMipmaps = false;
					external.flipY = false;
					external.needsUpdate = true;
					sample(external);
				} else giveBack?.();
				giveBack = release;
				boundEpoch = epoch;
				bytes = overlayBytes(pass, true);
				return;
			}
			if (external) drop();
			boundEpoch = epoch;
			const n = pass.width * pass.height * 4;
			const half = new Uint16Array(n);
			for (let i = 0; i < n; i += 4) {
				const a = pass.radiance[i + 3]!;
				half[i] = DataUtils.toHalfFloat(pass.radiance[i]! * a);
				half[i + 1] = DataUtils.toHalfFloat(pass.radiance[i + 1]! * a);
				half[i + 2] = DataUtils.toHalfFloat(pass.radiance[i + 2]! * a);
				half[i + 3] = DataUtils.toHalfFloat(a);
			}
			if (!tex || tex.image.width !== pass.width || tex.image.height !== pass.height) {
				tex?.dispose();
				tex = new DataTexture(half, pass.width, pass.height, RGBAFormat, HalfFloatType);
				tex.magFilter = LinearFilter;
				tex.minFilter = LinearFilter;
				tex.flipY = false;
				sample(tex);
			} else tex.image.data = half;
			tex.needsUpdate = true;
			bytes = half.byteLength;
		},
		/** Drop the GPU texture on a renderer-generation change (rebuilt on next install). */
		resetTexture: drop,
		/** Hide and drop uploaded texels: invalid/release leaves zero ghost and zero bytes. */
		clear() {
			mesh.visible = false;
			drop();
		},
		dispose() {
			untagCapture();
			mesh.visible = false;
			drop();
			material.dispose();
			geometry.dispose();
		},
	};
}
