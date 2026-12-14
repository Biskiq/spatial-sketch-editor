/**
 * LF2 — presenter routing and lifecycle against a recording renderer.
 *
 * No GPU: this proves which path a frame takes, that the surface's counted draw is
 * issued exactly once, that renderer state is restored, and that resources are
 * released once. Pixel behaviour is the browser witness's job.
 */
import { describe, expect, it, vi } from 'vitest';
import { CustomToneMapping, NoToneMapping, PerspectiveCamera, Scene } from 'three';
import { createFramePresenter } from '$lib/render/presentation/frame-presenter';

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
