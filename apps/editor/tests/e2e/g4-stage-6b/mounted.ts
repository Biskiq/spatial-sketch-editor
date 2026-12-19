/**
 * G4 Stage 6b WS0 mounted exhibition qualification entry point.
 *
 * Boots the real production Stage (`StageCanvas`) and detached Preview
 * (`VisitorPreviewSurface`) on the accepted exhibition World. Backend
 * forcing follows the existing qualification convention: `webgl2` removes
 * `navigator.gpu` before any renderer boots so WebGPURenderer executes its
 * WebGL2 backend and compiles GLSL.
 */
import { mount } from 'svelte';
import * as control from './control';
import MountedExhibition from './MountedExhibition.svelte';

const backend = new URLSearchParams(location.search).get('backend') ?? 'webgpu';
const requestedGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
if (backend === 'webgl2') {
	Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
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
	setNamedPose: (name: string) => unknown;
	info: () => unknown;
};

const exports = app as unknown as AppExports;

Object.assign(window, {
	g4Backend: backend,
	g4RequestedGpuPresent: requestedGpu,
	g4Control: control,
	g4Exhibition: {
		load: (options?: Record<string, unknown>) => exports.load(options),
		setPose: (pose: Parameters<AppExports['setPose']>[0]) => exports.setPose(pose),
		setNamedPose: (name: string) => exports.setNamedPose(name),
		info: () => exports.info(),
	},
});
