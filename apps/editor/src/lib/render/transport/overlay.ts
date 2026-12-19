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
	HalfFloatType,
	LinearFilter,
	Mesh,
	OneFactor,
	OneMinusSrcAlphaFactor,
	PlaneGeometry,
	RGBAFormat,
	type Camera,
} from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { positionGeometry, texture as textureNode, uniform, uv, vec2, vec4 } from 'three/tsl';
import { tagCaptureQuiet } from '../resources/capture-fallback';
import type { TracePass } from './host';

export const G3_RENDER_ORDER = 1_000_000;

export type TileOverlayDraw = {
	/** The overlay mesh's real visibility at the renderer draw call. */
	readonly visible: boolean;
	/** Epoch of the pass texture currently bound to the overlay material, or null. */
	readonly boundEpoch: string | null;
	readonly camera: Camera;
};

export function createTileOverlay(
	visibleTo: (camera: Camera) => boolean,
	onBeforeDraw?: (draw: TileOverlayDraw) => boolean,
) {
	const gate = uniform(0);
	let tex: DataTexture | null = null;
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
		gate.value = mesh.visible && allowed && visibleTo(camera) ? 1 : 0;
	};

	return {
		mesh,
		bytes: () => bytes,
		/** Upload one pass (premultiplied half float; alpha is the ownership mask). */
		install(pass: TracePass, epoch: string | null = null) {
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
				// The tile's row 0 is the view's top. Flip in the lookup: `flipY` on a
				// half-float data upload is honoured by one backend and not the other.
				tex.flipY = false;
				const s = textureNode(tex, vec2(uv().x, uv().y.oneMinus()));
				material.colorNode = s.rgb.mul(gate);
				material.opacityNode = s.a.mul(gate);
				material.needsUpdate = true;
			} else tex.image.data = half;
			tex.needsUpdate = true;
			bytes = half.byteLength;
		},
		/** Drop the GPU texture on a renderer-generation change (rebuilt on next install). */
		resetTexture() {
			tex?.dispose();
			tex = null;
			boundEpoch = null;
			bytes = 0;
		},
		/** Hide and drop uploaded texels: invalid/release leaves zero ghost and zero bytes. */
		clear() {
			mesh.visible = false;
			tex?.dispose();
			tex = null;
			boundEpoch = null;
			bytes = 0;
		},
		dispose() {
			untagCapture();
			mesh.visible = false;
			tex?.dispose();
			tex = null;
			boundEpoch = null;
			bytes = 0;
			material.dispose();
			geometry.dispose();
		},
	};
}
