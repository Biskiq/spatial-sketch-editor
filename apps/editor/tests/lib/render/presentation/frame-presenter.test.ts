/**
 * LF2 — presenter routing and lifecycle against a recording renderer.
 *
 * No GPU: this proves which path a frame takes, that the surface's counted draw is
 * issued exactly once, that renderer state is restored, and that resources are
 * released once. Pixel behaviour is the browser witness's job.
 */
import { describe, expect, it, vi } from 'vitest';
import { CustomToneMapping, NoToneMapping, PerspectiveCamera, Scene } from 'three';
import type { ScenePresentation } from '@portfolio/project-model/units';
import { createFramePresenter } from '$lib/render/presentation/frame-presenter';

const MINIATURE: ScenePresentation = {
	kind: 'miniature',
	lookScale: 0.1,
	aperture: 2.8,
	halo: 0.25,
	focusMeters: 2,
};
const LENS_CAMERA = {
	projection: 'perspective' as const,
	verticalFovDegrees: 54,
	focusDistanceMeters: 3,
	nearMeters: 0.1,
	farMeters: 100,
};

function recordingRenderer() {
	const state = {
		toneMapping: NoToneMapping as number,
		toneMappingExposure: 1,
		autoClear: true,
		target: null as unknown,
		viewport: [0, 0, 640, 360] as [number, number, number, number],
	};
	const calls: string[] = [];
	const renderer = {
		get toneMapping() { return state.toneMapping; },
		set toneMapping(v: number) { state.toneMapping = v; },
		get toneMappingExposure() { return state.toneMappingExposure; },
		set toneMappingExposure(v: number) { state.toneMappingExposure = v; },
		get autoClear() { return state.autoClear; },
		set autoClear(v: boolean) { state.autoClear = v; },
		samples: 4,
		getDrawingBufferSize: (v: { x: number; y: number; set(x: number, y: number): unknown }) => v.set(1280, 720) && v,
		getPixelRatio: () => 2,
		getViewport: (v: { set(...n: number[]): unknown }) => { v.set(...state.viewport); return v; },
		getScissor: (v: { set(...n: number[]): unknown }) => { v.set(...state.viewport); return v; },
		getScissorTest: () => false,
		getRenderTarget: () => state.target,
		setRenderTarget: (t: unknown) => { state.target = t; calls.push(t === null ? 'target:canvas' : 'target:rt'); },
		setViewport: (...a: number[]) => { state.viewport = a as never; },
		setScissor: () => undefined,
		setScissorTest: () => undefined,
	};
	return { renderer, state, calls };
}

function setup() {
	const { renderer, state, calls } = recordingRenderer();
	const raw = vi.fn((object: { type?: string }) => { calls.push(`raw:${object.type ?? 'quad'}`); });
	const presenter = createFramePresenter({ renderer: renderer as never, rawRender: raw as never });
	const scene = new Scene();
	const camera = new PerspectiveCamera();
	return { presenter, state, calls, raw, scene, camera };
}

describe('frame presenter routing', () => {
	it('calibrated forwards once and touches nothing', () => {
		const { presenter, state, raw, scene, camera } = setup();
		const forward = vi.fn();
		presenter.draw(scene, camera, forward);
		expect(forward).toHaveBeenCalledTimes(1);
		expect(raw).not.toHaveBeenCalled();
		expect(state.toneMapping).toBe(NoToneMapping);
		expect(presenter.stats()).toMatchObject({ path: 'calibrated', attachmentBytes: 0 });
	});

	it('spatial without ink uses the built-in output mapping in one draw', () => {
		const { presenter, state, raw, scene, camera } = setup();
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 1 });
		const forward = vi.fn();
		presenter.draw(scene, camera, forward);
		expect(forward).toHaveBeenCalledTimes(1);
		expect(raw).not.toHaveBeenCalled();
		expect(state.toneMapping).toBe(CustomToneMapping);
		expect(state.toneMappingExposure).toBe(2);
		expect(presenter.stats().path).toBe('spatial-plain');
		expect(presenter.stats().attachmentBytes).toBe(0);
	});

	it('ink-only frames are never graded and the mapping is restored', () => {
		const { presenter, state, scene, camera } = setup();
		presenter.setInkLayer(2);
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
		camera.layers.mask = 1 << 2;
		let seen = -1;
		presenter.draw(scene, camera, () => { seen = state.toneMapping; });
		expect(seen).toBe(NoToneMapping);
		expect(state.toneMapping).toBe(CustomToneMapping);
		expect(presenter.stats().path).toBe('spatial-ink-only');
	});

	it('a mask that excludes the ink layer takes the plain path', () => {
		const { presenter, scene, camera } = setup();
		presenter.setInkLayer(2);
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
		camera.layers.mask = 1;
		presenter.draw(scene, camera, () => undefined);
		expect(presenter.stats().path).toBe('spatial-plain');
	});

	it('a mixed frame forwards the World draw once, issues five draws and restores state', () => {
		const { presenter, state, raw, scene, camera } = setup();
		presenter.setInkLayer(2);
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
		camera.layers.mask = 1 | (1 << 2);
		const masks: number[] = [];
		const forward = vi.fn(() => masks.push(camera.layers.mask));
		presenter.draw(scene, camera, forward);
		expect(forward).toHaveBeenCalledTimes(1);
		expect(masks).toEqual([1]);
		// grade, writeback, ink, present
		expect(raw).toHaveBeenCalledTimes(4);
		expect(camera.layers.mask).toBe(1 | (1 << 2));
		expect(state.autoClear).toBe(true);
		expect(state.target).toBeNull();
		expect(state.toneMapping).toBe(CustomToneMapping);
		const stats = presenter.stats();
		expect(stats).toMatchObject({ path: 'spatial-mixed', mixedFrames: 1, lastFrameDraws: 5, attachmentSamples: 4 });
		expect(stats.attachmentSize).toEqual([1280, 720]);
		expect(stats.attachmentBytes).toBeGreaterThan(0);
	});

	it('a snapshot draw forwards through the ordinary entry without optics or grading', () => {
		const { presenter, state, scene, camera } = setup();
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 1 });
		// The snapshot host owns the grading state. A normal spatial draw would
		// re-apply the presenter's response here; the snapshot purpose must not.
		state.toneMapping = NoToneMapping;
		let seen = -1;
		const result = presenter.drawSnapshot(() =>
			presenter.draw(scene, camera, () => {
				seen = state.toneMapping;
			}),
		);
		expect(result).toBeUndefined();
		expect(seen).toBe(NoToneMapping);
		expect(presenter.stats()).toMatchObject({ path: null, snapshotDraws: 1 });
		expect(presenter.stats().optics.passes).toBe(0);
	});

	it('a snapshot scope refuses after disposal and resets after a throw', () => {
		const { presenter, scene, camera } = setup();
		expect(() => presenter.drawSnapshot(() => { throw new Error('snapshot'); })).toThrow('snapshot');
		presenter.draw(scene, camera, () => undefined);
		expect(presenter.stats().path).toBe('calibrated');
		presenter.dispose();
		expect(presenter.drawSnapshot(() => 1)).toBeNull();
	});

	it('restores camera mask and renderer state even when a pass throws', () => {
		const { presenter, state, scene, camera } = setup();
		presenter.setInkLayer(2);
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
		camera.layers.mask = 1 | (1 << 2);
		expect(() => presenter.draw(scene, camera, () => { throw new Error('boom'); })).toThrow('boom');
		expect(camera.layers.mask).toBe(1 | (1 << 2));
		expect(state.target).toBeNull();
		expect(state.autoClear).toBe(true);
	});
});

describe('frame presenter X2 miniature lens routing', () => {
	it('routes a qualified calibrated miniature lens through DoF, writeback and present', () => {
		const { presenter, state, raw, scene, camera } = setup();
		presenter.setPresentation(MINIATURE);
		presenter.setLens(LENS_CAMERA);
		const forward = vi.fn();
		presenter.draw(scene, camera, forward);
		expect(forward).toHaveBeenCalledTimes(1);
		// DoF gather, grade/writeback, sRGB present.
		expect(raw).toHaveBeenCalledTimes(3);
		expect(state.toneMapping).toBe(NoToneMapping);
		const stats = presenter.stats();
		expect(stats).toMatchObject({
			path: 'calibrated-lens-plain',
			lastFrameDraws: 4,
			lensFrames: 1,
			dofFrames: 1,
			attachmentSamples: 0,
			attachmentSize: [1280, 720],
		});
		// Non-MSAA lens colour + Depth32F + scratch: 20 bytes/pixel.
		expect(stats.attachmentBytes).toBe(1280 * 720 * 20);
		expect(stats.lensResolution).toMatchObject({
			status: 'qualified',
			previewBlurRadiusPx: 12,
			previewBlurRadiusClamped: true,
		});
	});

	it('splits the Stage ink layer out of a qualified spatial lens frame', () => {
		const { presenter, state, raw, scene, camera } = setup();
		presenter.setPresentation(MINIATURE);
		presenter.setLens(LENS_CAMERA);
		presenter.setInkLayer(2);
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
		camera.layers.mask = 1 | (1 << 2);
		const masks: number[] = [];
		const forward = vi.fn(() => masks.push(camera.layers.mask));
		presenter.draw(scene, camera, forward);
		expect(forward).toHaveBeenCalledTimes(1);
		expect(masks).toEqual([1]);
		// DoF gather, graded writeback, ink, present.
		expect(raw).toHaveBeenCalledTimes(4);
		expect(camera.layers.mask).toBe(1 | (1 << 2));
		expect(state.target).toBeNull();
		expect(state.autoClear).toBe(true);
		expect(state.toneMapping).toBe(CustomToneMapping);
		expect(presenter.stats()).toMatchObject({
			path: 'spatial-lens-mixed',
			lastFrameDraws: 5,
			lensFrames: 1,
			attachmentSamples: 0,
		});
	});

	it('keeps zero aperture, orthographic and unavailable lenses on exact ordinary routes', () => {
		// Zero aperture is blur-free identity.
		{
			const { presenter, raw, scene, camera } = setup();
			presenter.setPresentation({ kind: 'miniature', lookScale: 0.1, halo: 0 });
			presenter.setLens(LENS_CAMERA);
			const forward = vi.fn();
			presenter.draw(scene, camera, forward);
			expect(forward).toHaveBeenCalledTimes(1);
			expect(raw).not.toHaveBeenCalled();
			expect(presenter.stats()).toMatchObject({
				path: 'calibrated',
				lensFrames: 0,
				attachmentBytes: 0,
				lensResolution: { status: 'identity', reason: 'zero-aperture' },
			});
		}
		// Orthographic views keep their projection and explicit sharp presentation.
		{
			const { presenter, raw, scene, camera } = setup();
			presenter.setPresentation(MINIATURE);
			presenter.setLens({ ...LENS_CAMERA, projection: 'orthographic' });
			presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
			const forward = vi.fn();
			presenter.draw(scene, camera, forward);
			expect(forward).toHaveBeenCalledTimes(1);
			expect(raw).not.toHaveBeenCalled();
			expect(presenter.stats()).toMatchObject({
				path: 'spatial-plain',
				lensResolution: { status: 'identity', reason: 'orthographic-sharp' },
			});
		}
		// Focus before the virtual focal length reports unavailable and draws sharp.
		{
			const { presenter, raw, scene, camera } = setup();
			presenter.setPresentation({ kind: 'miniature', lookScale: 0.02, aperture: 2.8, halo: 0, focusMeters: 0.05 });
			presenter.setLens(LENS_CAMERA);
			presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
			const forward = vi.fn();
			presenter.draw(scene, camera, forward);
			expect(forward).toHaveBeenCalledTimes(1);
			expect(raw).not.toHaveBeenCalled();
			expect(presenter.stats()).toMatchObject({
				path: 'spatial-plain',
				lensResolution: { status: 'unavailable', reason: 'focus-before-focal' },
			});
		}
	});

	it('keeps snapshot draws sharp under a qualified lens', () => {
		const { presenter, raw, scene, camera } = setup();
		presenter.setPresentation(MINIATURE);
		presenter.setLens(LENS_CAMERA);
		let seen = 0;
		presenter.drawSnapshot(() => {
			presenter.draw(scene, camera, () => (seen += 1));
		});
		expect(seen).toBe(1);
		expect(raw).not.toHaveBeenCalled();
		expect(presenter.stats()).toMatchObject({ path: null, snapshotDraws: 1, lensFrames: 0 });
	});
});

describe('frame presenter lifecycle', () => {
	it('requests exactly one frame per changed response and none for identical edits', () => {
		const { presenter } = setup();
		const request = vi.fn();
		presenter.setFrameRequester(request);
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 1 });
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 1 });
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 2 });
		expect(request).toHaveBeenCalledTimes(2);
	});

	it('requests one view frame per presentation or lens change and ignores equal lens samples', () => {
		const { presenter } = setup();
		const request = vi.fn();
		presenter.setFrameRequester(request);
		presenter.setPresentation(MINIATURE);
		presenter.setPresentation(MINIATURE);
		expect(request).toHaveBeenCalledTimes(1);
		presenter.setLens(LENS_CAMERA);
		presenter.setLens({ ...LENS_CAMERA });
		expect(request).toHaveBeenCalledTimes(2);
		presenter.setLens({ ...LENS_CAMERA, focusDistanceMeters: 4 });
		expect(request).toHaveBeenCalledTimes(3);
		presenter.setPresentation({ ...MINIATURE, halo: 0.5 });
		expect(request).toHaveBeenCalledTimes(4);
	});

	it('disposes once and ignores later draws and edits', () => {
		const { presenter, scene, camera } = setup();
		presenter.setInkLayer(2);
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 0 });
		camera.layers.mask = 1 | (1 << 2);
		presenter.draw(scene, camera, () => undefined);
		presenter.dispose();
		presenter.dispose();
		const forward = vi.fn();
		presenter.draw(scene, camera, forward);
		expect(forward).not.toHaveBeenCalled();
		expect(presenter.stats()).toMatchObject({ disposed: true, attachmentBytes: 0, attachmentSize: null });
	});
});
