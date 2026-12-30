/**
 * Where the gather's points fall on a cell of unlike triangles, by the shader's own functions: the
 * share of each triangle, and the mean place, against its area. The control takes the triangle and
 * the place within it from one word cut in equal parts, which is uneven unless the triangles are.
 */
import { COMPUTE, MAP_READ, openDevice, USAGE } from '$lib/render/gpu-view/device';
import { gatherPointsWgsl } from '$lib/render/gpu-photons/wgsl/gather-points';

const POINTS = 1 << 14;
const SALTS = 8;

/** Triangles of one plane, `[ax, ay, bx, by, cx, cy]`: a square's half, a sliver and a mote. */
const CELL = [
	[0, 0, 1, 0, 0, 1],
	[1, 0, 9, 0, 1, 0.01],
	[2, 2, 2.1, 2, 2, 2.1],
];

export async function samplePoints() {
	const areas = CELL.map(([ax, ay, bx, by, cx, cy]) => Math.abs((bx! - ax!) * (cy! - ay!) - (cx! - ax!) * (by! - ay!)) / 2);
	const total = areas.reduce((a, b) => a + b, 0);
	const rows = new Float32Array(12 * CELL.length);
	let sum = 0;
	for (const [t, [ax, ay, bx, by, cx, cy]] of CELL.entries()) rows.set([ax!, ay!, 0, (sum += areas[t]!), bx!, by!, 0, 0, cx!, cy!, 0, 0], 12 * t);
	const device = (await openDevice())!;
	const module = device.createShaderModule({
		code: `struct Start { position: vec3f, normal: vec3f, node: u32, sheet: u32 }
const ANON = 0xfffffffeu;
@group(0) @binding(0) var<storage, read> launch: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> out: array<vec4f>;
${gatherPointsWgsl()}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
	let k = id.x % ${POINTS}u;
	let seed = mixed(id.x / ${POINTS}u + 1u);
	let header = vec4f(0., 0., 1., bitcast<f32>(0u));
	let u0 = f32(sobolWord(k, seed, 0u) >> 8u) / 16777216.;
	let u1 = f32(sobolWord(k, seed, 1u) >> 8u) / 16777216.;
	let inside = pointInside(header, ${CELL.length}u, u0, u1).position;
	let whole = u0 * ${CELL.length}.;
	let legacy = pointOn(header, ${CELL.length}u, u0, fract(whole), u1).position;
	out[id.x] = vec4f(inside.xy, legacy.xy);
}`,
	});
	const layout = device.createBindGroupLayout({
		entries: ['read-only-storage', 'storage'].map((type, binding) => ({ binding, visibility: COMPUTE, buffer: { type } })),
	});
	const pipeline = await device.createComputePipelineAsync({
		layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
		compute: { module, entryPoint: 'main' },
	});
	const size = 16 * POINTS * SALTS;
	const make = (bytes: number, usage: number) => device.createBuffer({ size: bytes, usage });
	const input = make(rows.byteLength, USAGE.storage | USAGE.to);
	const output = make(size, USAGE.storage | USAGE.from);
	const read = make(size, USAGE.read | USAGE.to);
	device.queue.writeBuffer(input, 0, rows);
	const encoder = device.createCommandEncoder();
	const pass = encoder.beginComputePass();
	pass.setPipeline(pipeline);
	pass.setBindGroup(0, device.createBindGroup({ layout, entries: [input, output].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
	pass.dispatchWorkgroups(Math.ceil((POINTS * SALTS) / 64));
	pass.end();
	encoder.copyBufferToBuffer(output, 0, read, 0, size);
	device.queue.submit([encoder.finish()]);
	await read.mapAsync(MAP_READ, 0, size);
	const found = new Float32Array(read.getMappedRange(0, size).slice(0));
	device.destroy();
	// The mean place over the cell by its areas.
	const mean = [0, 1].map((axis) => CELL.reduce((all, t, i) => all + (areas[i]! / total) * ((t[axis]! + t[axis + 2]! + t[axis + 4]!) / 3), 0));
	const inTriangle = (x: number, y: number, [ax, ay, bx, by, cx, cy]: number[]) => {
		const side = (px: number, py: number, qx: number, qy: number) => (qx - px) * (y - py) - (qy - py) * (x - px);
		const all = [side(ax!, ay!, bx!, by!), side(bx!, by!, cx!, cy!), side(cx!, cy!, ax!, ay!)];
		return all.every((s) => s >= -1e-5) || all.every((s) => s <= 1e-5);
	};
	return (['inside', 'legacy'] as const).map((name, at) => {
		let share = 0;
		let place = 0;
		for (let salt = 0; salt < SALTS; salt++) {
			const hits = CELL.map(() => 0);
			const centre = [0, 0];
			for (let k = 0; k < POINTS; k++) {
				const i = 4 * (salt * POINTS + k) + 2 * at;
				const [x, y] = [found[i]!, found[i + 1]!];
				hits[CELL.findIndex((t) => inTriangle(x, y, t))]!++;
				centre[0]! += x / POINTS;
				centre[1]! += y / POINTS;
			}
			share = Math.max(share, ...hits.map((n, t) => Math.abs(n / POINTS - areas[t]! / total)));
			place = Math.max(place, Math.hypot(centre[0]! - mean[0]!, centre[1]! - mean[1]!));
		}
		return { name, share, place };
	});
}
