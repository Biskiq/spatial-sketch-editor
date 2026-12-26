/**
 * G4 Stage 6b WS0 mounted exhibition qualification entry point.
 *
 * Boots the real production Stage (`StageCanvas`) and detached Preview
 * (`VisitorPreviewSurface`) on the accepted exhibition World. G4 qualification
 * requires WebGPU; a non-webgpu `backend` parameter refuses with
 * `webgpu-required` and records the refusal instead of mounting a WebGL2 run.
 */
import { mount } from 'svelte';
import * as control from './control';
import MountedExhibition from './MountedExhibition.svelte';

const backend = new URLSearchParams(location.search).get('backend') ?? 'webgpu';
const requestedGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
const refusal =
	backend === 'webgpu'
		? null
		: {
				requestedBackend: backend,
				reason: 'webgpu-required',
				message: `G4 qualification requires WebGPU; '${backend}' is unsupported (webgpu-required).`,
			};
if (refusal) {
	Object.assign(window, {
		g4Backend: backend,
		g4RequestedGpuPresent: requestedGpu,
		g4UnsupportedBackend: refusal,
	});
	throw new Error(refusal.message);
}

const root = document.getElementById('mount-root')!;
const app = mount(MountedExhibition, { target: root });

type AppExports = {
	load: (options?: Record<string, unknown>) => Promise<unknown>;
	setPose: (pose: {
		readonly eye: readonly [number, number, number];
		readonly target: readonly [number, number, number];
		readonly fov: number;
	}) => unknown;
	setTurn: (turn: 'both' | 'stage' | 'preview') => void;
	hold(next: boolean): void;
	draftHour(localHour: number | null): void;
	setNamedPose: (name: string) => unknown;
	info: () => unknown;
};

const exports = app as unknown as AppExports;

Object.assign(window, {
	g4Backend: backend,
	g4RequestedGpuPresent: requestedGpu,
	g4UnsupportedBackend: null,
	g4Control: control,
	g4Exhibition: {
		load: (options?: Record<string, unknown>) => exports.load(options),
		setPose: (pose: Parameters<AppExports['setPose']>[0]) => exports.setPose(pose),
		setTurn: (turn: Parameters<AppExports['setTurn']>[0]) => exports.setTurn(turn),
		hold: (next: boolean) => exports.hold(next),
		draftHour: (localHour: number | null) => exports.draftHour(localHour),
		setNamedPose: (name: string) => exports.setNamedPose(name),
		info: () => exports.info(),
	},
});
