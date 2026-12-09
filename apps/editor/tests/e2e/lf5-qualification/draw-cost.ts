import type { Camera, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';

export async function measureDrawCost(renderer: WebGPURenderer, scene: Scene, camera: Camera) {
	const backend = (renderer as unknown as {
		backend: {
			device?: { queue: { onSubmittedWorkDone(): Promise<void> } };
			gl?: WebGL2RenderingContext;
		};
	}).backend;
	const flush = async () => {
		if (backend.device) await backend.device.queue.onSubmittedWorkDone();
		else backend.gl?.finish();
	};
	const cpu: number[] = [];
	const fenced: number[] = [];
	for (let i = 0; i < 24; i++) {
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		const start = performance.now();
		renderer.render(scene, camera);
		const submitted = performance.now();
		await flush();
		if (i < 6) continue;
		cpu.push(submitted - start);
		fenced.push(performance.now() - start);
	}
	const summary = (values: number[]) => {
		values.sort((a,b) => a-b);
		return { median: values[values.length >> 1], p95: values[Math.ceil(0.95 * values.length) - 1] };
	};
	return {
		viewport: [renderer.domElement.width, renderer.domElement.height],
		cpu: summary(cpu),
		fenced: summary(fenced),
		frames: cpu.length,
	};
}
