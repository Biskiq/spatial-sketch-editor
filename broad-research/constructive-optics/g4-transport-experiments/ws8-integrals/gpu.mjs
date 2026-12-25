// Internal compute benchmark. Serve the empty document from a Playwright route only.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const code = readFileSync(new URL('./spans.wgsl', import.meta.url), 'utf8');
const browser = await chromium.launch({
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	const page = await browser.newPage();
	await page.route('**/*', (route) =>
		route.fulfill({
			contentType: 'text/html',
			body: '<!doctype html><title>WS8 projected spans</title>',
		}),
	);
	await page.goto('https://localhost/');
	const result = await page.evaluate(
		async ({ code, rays, blockers }) => {
			const a = await navigator.gpu.requestAdapter();
			if (!a) throw Error('No WebGPU adapter');
			const info = a.info;
			if (info.isFallbackAdapter || info.vendor !== 'apple') throw Error('No Apple adapter');
			const d = await a.requestDevice();
			try {
				const errors = [];
				d.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
				const create = (size, usage) => d.createBuffer({ size, usage });
				const U = GPUBufferUsage;
				let start = performance.now();
				const input = new Float32Array(rays),
					geo = new Float32Array(blockers);
				const b = [
					create(input.byteLength, U.STORAGE | U.COPY_DST),
					create(geo.byteLength, U.STORAGE | U.COPY_DST),
					create(32 * 128 * 200, U.STORAGE),
					create(160000, U.STORAGE | U.COPY_SRC),
				];
				const stage = create(160000, U.MAP_READ | U.COPY_DST);
				const module = d.createShaderModule({ code });
				const notes = await module.getCompilationInfo();
				if (notes.messages.some((m) => m.type === 'error'))
					throw Error(notes.messages.map((m) => m.message).join(' '));
				const pipelines = await Promise.all(
					['project', 'integrate'].map((entryPoint) =>
						d.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
					),
				);
				const groups = pipelines.map((p, i) =>
					d.createBindGroup({
						layout: p.getBindGroupLayout(0),
						entries: (i ? [2, 3] : [0, 1, 2]).map((binding) => ({
							binding,
							resource: { buffer: b[binding] },
						})),
					}),
				);
				const setup = performance.now() - start;
				let output,
					times = [];
				for (let i = 0; i < 25; i++) {
					const t = performance.now();
					d.queue.writeBuffer(b[0], 0, input);
					d.queue.writeBuffer(b[1], 0, geo);
					const enc = d.createCommandEncoder();
					for (let j = 0; j < 2; j++) {
						const pass = enc.beginComputePass();
						pass.setPipeline(pipelines[j]);
						pass.setBindGroup(0, groups[j]);
						pass.dispatchWorkgroups(j ? 625 : 400);
						pass.end();
					}
					enc.copyBufferToBuffer(b[3], 0, stage, 0, 160000);
					d.queue.submit([enc.finish()]);
					await stage.mapAsync(GPUMapMode.READ);
					output = new Float32Array(stage.getMappedRange().slice(0));
					stage.unmap();
					times.push(performance.now() - t);
				}
				return {
					vendor: info.vendor,
					architecture: info.architecture,
					device: info.device,
					description: info.description,
					fallback: info.isFallbackAdapter,
					errors,
					setup,
					times,
					v: Array.from(output),
				};
			} finally {
				d.destroy();
			}
		},
		{ code, rays: data.rays, blockers: data.blockers },
	);
	let den = 0,
		ss = 0,
		peak = 0,
		max = 0,
		bias = 0;
	for (const [i, y] of result.v.entries()) {
		const x = data.rows[i];
		den += x * x;
		ss += (x - y) ** 2;
		peak = Math.max(x, peak);
		max = Math.max(max, Math.abs(x - y));
		bias += y - x;
	}
	delete result.v;
	console.log(
		'gpu',
		JSON.stringify({
			browser: browser.version(),
			...result,
			cpu: data.cpu,
			relativeRMS: Math.sqrt(ss / den),
			peak,
			max,
			bias: bias / 40000,
		}),
	);
	if (!Number.isFinite(ss) || result.errors.length || ss / den > 1e-6)
		throw Error('Invalid comparison');
} finally {
	await browser.close();
}
