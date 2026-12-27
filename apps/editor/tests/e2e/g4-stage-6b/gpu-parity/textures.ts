/** Reads a texture that shaders may only sample. */
import { MAP_READ, USAGE, type GpuDevice, type GpuTexture } from '$lib/render/gpu-view/device';

const WGSL = /* wgsl */ `
@group(0) @binding(0) var from_: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> to_: array<vec4f>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
	let size = textureDimensions(from_);
	if (any(g.xy >= size)) { return; }
	to_[g.y * size.x + g.x] = textureLoad(from_, g.xy, 0);
}
`;

/** Four values for each pixel. */
export async function readTexture(device: GpuDevice, texture: GpuTexture): Promise<Float32Array> {
	const { width, height } = texture as unknown as { width: number; height: number };
	const module = device.createShaderModule({ code: WGSL });
	const pipeline = await device.createComputePipelineAsync({
		layout: device.createPipelineLayout({
			bindGroupLayouts: [
				device.createBindGroupLayout({
					entries: [
						{ binding: 0, visibility: 4, texture: { sampleType: 'unfilterable-float' } },
						{ binding: 1, visibility: 4, buffer: { type: 'storage' } },
					],
				}),
			],
		}),
		compute: { module, entryPoint: 'main' },
	});
	const size = 16 * width * height;
	const rows = device.createBuffer({ size, usage: USAGE.storage | USAGE.from });
	const back = device.createBuffer({ size, usage: USAGE.read | USAGE.to });
	const encoder = device.createCommandEncoder();
	const pass = encoder.beginComputePass();
	pass.setPipeline(pipeline);
	pass.setBindGroup(
		0,
		device.createBindGroup({
			layout: pipeline.getBindGroupLayout(0),
			entries: [
				{ binding: 0, resource: texture.createView() },
				{ binding: 1, resource: { buffer: rows } },
			],
		}),
	);
	pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
	pass.end();
	encoder.copyBufferToBuffer(rows, 0, back, 0, size);
	device.queue.submit([encoder.finish()]);
	await back.mapAsync(MAP_READ, 0, size);
	const out = new Float32Array(back.getMappedRange(0, size).slice(0));
	rows.destroy();
	back.destroy();
	return out;
}
