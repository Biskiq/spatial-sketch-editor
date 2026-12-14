/**
 * G3 · the view-tile overlay: a renderer-owned full-view pass, never a World
 * material lease. It draws last in the World pass with the renderer's own
 * exposure and shoulder; its alpha is the tile's ownership mask, gated per
 * draw so only the main view (never G2's secondary views, LF3 capture or a
 * shadow pass) sees it.
 */
import {
	DataTexture,
	DataUtils,
	HalfFloatType,
	LinearFilter,
	Mesh,
	PlaneGeometry,
	RGBAFormat,
	type Camera,
} from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { positionGeometry, texture as textureNode, uniform, uv, vec2, vec4 } from 'three/tsl';
import type { TracePass } from './host';

export const G3_RENDER_ORDER = 1_000_000;

export function createTileOverlay(visibleTo: (camera: Camera) => boolean) {
	const gate = uniform(0);
	let tex: DataTexture | null = null;
	let bytes = 0;
	const material = new MeshBasicNodeMaterial({
		transparent: true,
		depthTest: false,
		depthWrite: false,
		fog: false,
	});
	material.toneMapped = true;
	material.vertexNode = vec4(positionGeometry.xy, 0, 1);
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
		gate.value = mesh.visible && visibleTo(camera) ? 1 : 0;
	};

	return {
		mesh,
		bytes: () => bytes,
		/** Upload one pass (half float; alpha is the ownership mask). */
		install(pass: TracePass) {
			const n = pass.width * pass.height * 4;
			const half = new Uint16Array(n);
			for (let i = 0; i < n; i++) half[i] = DataUtils.toHalfFloat(pass.radiance[i]!);
			if (!tex || tex.image.width !== pass.width || tex.image.height !== pass.height) {
				tex?.dispose();
				tex = new DataTexture(half, pass.width, pass.height, RGBAFormat, HalfFloatType);
				tex.magFilter = LinearFilter;
				tex.minFilter = LinearFilter;
				// The tile's row 0 is the view's top. Flip in the lookup: `flipY` on a
				// half-float data upload is honoured by one backend and not the other.
				tex.flipY = false;
				const s = textureNode(tex, vec2(uv().x, uv().y.oneMinus()));
				material.colorNode = s.rgb;
				material.opacityNode = s.a.mul(gate);
				material.needsUpdate = true;
			} else tex.image.data = half;
			tex.needsUpdate = true;
			bytes = half.byteLength;
		},
		dispose() {
			tex?.dispose();
			tex = null;
			material.dispose();
			geometry.dispose();
		},
	};
}
