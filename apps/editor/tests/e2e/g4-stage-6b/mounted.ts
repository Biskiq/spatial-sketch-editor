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
import { createPresentationEpochProbe } from '$lib/render/qualification/presentation-epoch';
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
	/**
	 * Discriminating negative control for the shared production epoch probe.
	 * The probe is the same `createPresentationEpochProbe` instance type that
	 * `createG3Stage` uses; this feeds it known-good and known-stale frames.
	 */
	g4SyntheticEpochProbe() {
		const probe = createPresentationEpochProbe('synthetic');
		const controlMatch = probe.observe({
			surface: 'synthetic',
			presented: true,
			shownEpoch: 'epoch-A',
			currentEpoch: 'epoch-A',
		});
		const detected = probe.observe({
			surface: 'synthetic',
			presented: true,
			shownEpoch: 'epoch-A',
			currentEpoch: 'epoch-B',
		});
		const recovered = probe.observe({
			surface: 'synthetic',
			presented: true,
			shownEpoch: 'epoch-B',
			currentEpoch: 'epoch-B',
		});
		const unpresentedStale = probe.observe({
			surface: 'synthetic',
			presented: false,
			shownEpoch: 'epoch-B',
			currentEpoch: 'epoch-C',
		});
		return {
			controlMatch,
			detected,
			recovered,
			unpresentedStale,
			stats: probe.stats(),
		};
	},
});
