/**
 * G4 Stage 6b WS5 mounted qualification entry point.
 *
 * Reuses the real production Stage (`StageCanvas`) and Preview
 * (`VisitorPreviewSurface`) via `Ws5MountedExhibition.svelte`, adding a
 * `metalCaustic` variant where G4 actively traces, reconstructs and publishes,
 * plus an in-Worker `MessageChannel` vs `setTimeout(0)` microbenchmark (C19).
 */
import { mount } from 'svelte';
import * as control from '../g4-stage-6b/control';
import Ws5MountedExhibition from './Ws5MountedExhibition.svelte';
import { measureWorkerCancellation, type CancellationLatencyOptions } from './cancellation-latency';
import type { CausticWorkerStatus } from '../../../src/lib/render/optics/scene-recipes';

const backend = new URLSearchParams(location.search).get('backend') ?? 'webgpu';
const requestedGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
if (backend === 'webgl2') {
	Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
}

const root = document.getElementById('mount-root')!;
const app = mount(Ws5MountedExhibition, { target: root });

type AppExports = {
	load: (options?: Record<string, unknown>) => Promise<unknown>;
	setPose: (pose: {
		readonly eye: readonly [number, number, number];
		readonly target: readonly [number, number, number];
		readonly fov: number;
	}) => unknown;
	setNamedPose: (name: string) => unknown;
	prepareSwaps: (hours?: readonly number[]) => Promise<number>;
	swapPrepared: (index: number) => boolean;
	info: () => unknown;
};

const exports = app as unknown as AppExports;

/**
 * Measure `MessageChannel` vs `setTimeout(0)` yield latency INSIDE a real
 * Web Worker thread (adjudication C19), avoiding main-thread vsync/DOM noise.
 */
function runWorkerYieldBench(
	mcRuns = 40,
	timerRuns = 20,
): Promise<{ readonly messageChannelMs: number[]; readonly setTimeoutZeroMs: number[] }> {
	const code = `
		self.onmessage = async (ev) => {
			const { mcRuns, timerRuns } = ev.data;
			const mc = new MessageChannel();
			const messageChannelMs = [];
			for (let i = 0; i < mcRuns; i++) {
				const t0 = performance.now();
				await new Promise((res) => {
					mc.port1.onmessage = () => res();
					mc.port2.postMessage(null);
				});
				messageChannelMs.push(performance.now() - t0);
			}
			mc.port1.close();
			mc.port2.close();
			const setTimeoutZeroMs = [];
			for (let i = 0; i < timerRuns; i++) {
				const t0 = performance.now();
				await new Promise((res) => setTimeout(res, 0));
				setTimeoutZeroMs.push(performance.now() - t0);
			}
			self.postMessage({ messageChannelMs, setTimeoutZeroMs });
		};
	`;
	const blob = new Blob([code], { type: 'application/javascript' });
	const url = URL.createObjectURL(blob);
	return new Promise((resolve, reject) => {
		const worker = new Worker(url);
		worker.onmessage = (ev) => {
			URL.revokeObjectURL(url);
			worker.terminate();
			resolve(ev.data);
		};
		worker.onerror = (err) => {
			URL.revokeObjectURL(url);
			worker.terminate();
			reject(err);
		};
		worker.postMessage({ mcRuns, timerRuns });
	});
}

type WorldQualification = {
	readonly stage?: { readonly causticWorkerStatus?: () => Promise<CausticWorkerStatus | null> };
};

/**
 * Real worker cancellation-to-scratch-release latency: arm on a Stage caustic
 * job holding worker `job-scratch`, supersede it with a prepared swap, and
 * confirm via the worker's own exit sample (not main-thread residency).
 */
function measureCancellation(swapIndex: number, options?: CancellationLatencyOptions) {
	const world = () =>
		(window as unknown as { __biskiqWorldQualification?: WorldQualification })
			.__biskiqWorldQualification;
	return measureWorkerCancellation(
		{
			now: () => performance.now(),
			epochNow: () => performance.timeOrigin + performance.now(),
			sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
			queryStatus: async () => (await world()?.stage?.causticWorkerStatus?.()) ?? null,
			trigger: () => {
				exports.swapPrepared(swapIndex);
			},
		},
		options,
	);
}

Object.assign(window, {
	g4Backend: backend,
	g4RequestedGpuPresent: requestedGpu,
	g4Control: control,
	g4Ws5WorkerYieldBench: runWorkerYieldBench,
	g4Ws5Cancellation: measureCancellation,
	g4Exhibition: {
		load: (options?: Record<string, unknown>) => exports.load(options),
		setPose: (pose: Parameters<AppExports['setPose']>[0]) => exports.setPose(pose),
		setNamedPose: (name: string) => exports.setNamedPose(name),
		prepareSwaps: (hours?: readonly number[]) => exports.prepareSwaps(hours),
		swapPrepared: (index: number) => exports.swapPrepared(index),
		info: () => exports.info(),
	},
});
