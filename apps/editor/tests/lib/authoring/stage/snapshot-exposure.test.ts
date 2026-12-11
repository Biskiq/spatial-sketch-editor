/**
 * LF ground repair — a snapshot is graded **before** 8-bit storage.
 *
 * The live frame applies the presentation view gain in Three's output pass. A
 * snapshot that drew scene-linear radiance straight into an 8-bit target would
 * clamp every daylight value to white before any gain could apply, so a graded
 * snapshot must route through the same output transform (`setOutputRenderTarget`)
 * with the same tone-mapping state the presenter uses.
 */
import { describe, expect, it } from 'vitest';
import { Camera, Color, LinearToneMapping, NoToneMapping, Scene, Vector4, type RenderTarget } from 'three';
import type { WebGPURenderer } from 'three/webgpu';

import { renderStageSnapshot } from '$lib/authoring/stage/shell/StageSnapshotRenderer.svelte';
import type { SnapshotRequest } from '$lib/authoring/stage/stage-snapshots';
import { presentationOutputState } from '$lib/render/presentation/frame-presenter';
import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';

const REQUEST: SnapshotRequest = {
	viewId: 'view-exposure',
	sourceRevision: 'revision-1',
	pose: { eye: [3, 1.6, 2], target: [3.6, 1.2, 6], fovDegrees: 60 },
	aspect: 1.6
};

type Draw = { toneMapping: number; exposure: number; output: unknown; target: unknown };

function stateRenderer() {
	const draws: Draw[] = [];
	const live = { toneMapping: NoToneMapping as number, toneMappingExposure: 0.75, output: null as unknown, target: null as unknown };
	const stub = {
		autoClear: true,
		get toneMapping() {
			return live.toneMapping;
		},
		set toneMapping(value: number) {
			live.toneMapping = value;
		},
		get toneMappingExposure() {
			return live.toneMappingExposure;
		},
		set toneMappingExposure(value: number) {
			live.toneMappingExposure = value;
		},
		getRenderTarget: () => live.target,
		setRenderTarget: (target: unknown) => {
			live.target = target;
		},
		getOutputRenderTarget: () => live.output,
		setOutputRenderTarget: (target: unknown) => {
			live.output = target;
		},
		getClearColor: (color: Color) => color,
		getClearAlpha: () => 1,
		setClearColor: () => {},
		getScissorTest: () => false,
		setScissorTest: () => {},
		getViewport: (vector: Vector4) => vector,
		setViewport: () => {},
		getScissor: (vector: Vector4) => vector,
		setScissor: () => {},
		clear: () => {},
		render: (_scene: Scene, _camera: Camera) => {
			draws.push({
				toneMapping: live.toneMapping,
				exposure: live.toneMappingExposure,
				output: live.output,
				target: live.target
			});
		},
		readRenderTargetPixelsAsync: async (_t: unknown, _x: number, _y: number, w: number, h: number) =>
			new Uint8Array(w * h * 4)
	};
	return { renderer: stub as unknown as WebGPURenderer, draws, live };
}

async function snapshot(response: DisplayResponse, viewGain: number) {
	const host = stateRenderer();
	const frame = await renderStageSnapshot(
		host.renderer,
		new Scene(),
		REQUEST,
		null,
		null,
		'webgpu',
		null,
		response,
		viewGain
	);
	return { ...host, frame };
}

describe('snapshot presentation exposure', () => {
	it('keeps an ungraded Calibrated snapshot on the linear 8-bit target', async () => {
		const { draws, frame, live } = await snapshot(CALIBRATED_RESPONSE, 1);
		expect(frame?.encoding).toBe('linear8');
		expect(draws).toHaveLength(1);
		expect(draws[0]!.target).toBe(frame!.target);
		expect(draws[0]!.output).toBeNull();
		expect(live.toneMappingExposure).toBe(0.75);
	});

	it('grades a geographic Calibrated snapshot through the output pass before quantization', async () => {
		const gain = 2.4e-5;
		const { draws, frame, live } = await snapshot(CALIBRATED_RESPONSE, gain);
		expect(frame?.encoding).toBe('srgb8');
		expect(draws[0]!.target).toBeNull();
		expect(draws[0]!.output).toBe(frame!.target as RenderTarget);
		expect(draws[0]!.toneMapping).toBe(LinearToneMapping);
		expect(draws[0]!.exposure).toBe(gain);
		// The live presenter's state is restored after the draw.
		expect(live.output).toBeNull();
		expect(live.toneMapping).toBe(NoToneMapping);
		expect(live.toneMappingExposure).toBe(0.75);
	});

	it('uses the presenter state for Spatial, including the view gain', async () => {
		const spatial: DisplayResponse = { kind: 'spatial-v1', exposureEV: 0.5 };
		const gain = 3e-4;
		const { draws, frame } = await snapshot(spatial, gain);
		const expected = presentationOutputState(spatial, gain);
		expect(frame?.encoding).toBe('srgb8');
		expect(draws[0]!.toneMapping).toBe(expected.toneMapping);
		expect(draws[0]!.exposure).toBeCloseTo(expected.toneMappingExposure, 12);
	});
});
