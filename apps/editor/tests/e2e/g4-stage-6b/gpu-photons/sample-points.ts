/**
 * Where the gather's points fall on a cell, by the shader's own functions and its own stream of
 * draws: the share of each triangle, and the mean place, against its area. The control takes the
 * triangle and the place within it from one word cut in equal parts, which is uneven unless the
 * triangles are.
 */
import { COMPUTE, MAP_READ, openDevice, USAGE } from '$lib/render/gpu-view/device';
import { HASH_WGSL } from '$lib/render/gpu-view/wgsl/random';
import { LATTICE } from '$lib/render/g4/receiver-gather';
import { GATHER_STREAM_WGSL, gatherPointsWgsl } from '$lib/render/gpu-photons/wgsl/gather-points';

const POINTS = 1 << 20;
const SALTS = 8;

/** Triangles of one plane, `[ax, ay, bx, by, cx, cy]`: a square's half, a sliver and a mote. */
const UNLIKE = [
	[0, 0, 1, 0, 0, 1],
	[1, 0, 9, 0, 1, 0.01],
	[2, 2, 2.1, 2, 2, 2.1],
];
/** Of one size: two fill the grid of the gather at 16 samples, and three do not. */
const ALIKE = [
	[0, 0, 1, 0, 0, 1],
	[2, 0, 3, 0, 2, 1],
	[0, 2, 1, 2, 0, 3],
];
/** As `gatherCells` takes a sample of direct and of reflected light, and the control. */
const TAKE = {
	direct: (samples: number) => `pointOnStratified(header, count, k, ${samples}u, fract(shift + f32(k) * LATTICE).xy)`,
	reflected: () => 'pointOn(header, count, u0, u1, u2)',
	legacy: () => 'pointOn(header, count, u0, fract(u0 * f32(count)), u1)',
};

export async function samplePoints() {
	const cases: [string, readonly number[][], keyof typeof TAKE, number][] = [
		['unlike', UNLIKE, 'direct', 16],
		['alike', ALIKE.slice(0, 2), 'direct', 16],
		['three alike', ALIKE, 'direct', 16],
		['few', UNLIKE, 'direct', 8],
		['few alike', ALIKE.slice(0, 2), 'direct', 8],
		['reflected', UNLIKE, 'reflected', 16],
		['legacy', UNLIKE, 'legacy', 16],
	];
	const told = [];
	for (const [name, cell, take, samples] of cases) told.push({ name, ...(await pointsOf(cell, take, samples)) });
	return told;
}

async function pointsOf(CELL: readonly number[][], take: keyof typeof TAKE, samples: number) {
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
@group(0) @binding(1) var<storage, read_write> out: array<vec2f>;
${HASH_WGSL}
${GATHER_STREAM_WGSL}
${gatherPointsWgsl(3)}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
	const LATTICE = vec4f(${LATTICE.join(', ')});
	let header = vec4f(0., 0., 1., bitcast<f32>(0u));
	let count = ${CELL.length}u;
	// One item to an invocation: its stream, and its samples one after another.
	streamState = vec4u(0x51ed270bu, id.x, 0u, 0u);
	for (var i = 0u; i < 12u; i++) { nextWord(); }
	${take === 'direct' ? 'let s0 = next(); let s1 = next(); let s2 = next(); let s3 = next();\n\tlet shift = vec4f(s0, s1, s2, s3);\n\tlet word = nextWord();' : ''}
	for (var k = 0u; k < ${samples}u; k++) {
		${take === 'direct' ? '' : 'let u0 = next(); let u1 = next(); let u2 = next();'}
		out[id.x * ${samples}u + k] = ${TAKE[take](samples)}.position.xy;
	}
}`,
	});
	const layout = device.createBindGroupLayout({
		entries: ['read-only-storage', 'storage'].map((type, binding) => ({ binding, visibility: COMPUTE, buffer: { type } })),
	});
	const pipeline = await device.createComputePipelineAsync({
		layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
		compute: { module, entryPoint: 'main' },
	});
	const size = 8 * POINTS * SALTS;
	const make = (bytes: number, usage: number) => device.createBuffer({ size: bytes, usage });
	const input = make(rows.byteLength, USAGE.storage | USAGE.to);
	const output = make(size, USAGE.storage | USAGE.from);
	const read = make(size, USAGE.read | USAGE.to);
	device.queue.writeBuffer(input, 0, rows);
	const encoder = device.createCommandEncoder();
	const pass = encoder.beginComputePass();
	pass.setPipeline(pipeline);
	pass.setBindGroup(0, device.createBindGroup({ layout, entries: [input, output].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
	pass.dispatchWorkgroups(Math.ceil((POINTS * SALTS) / samples / 64));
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
	let share = 0;
	let place = 0;
	for (let salt = 0; salt < SALTS; salt++) {
		const hits = CELL.map(() => 0);
		const centre = [0, 0];
		for (let k = 0; k < POINTS; k++) {
			const i = 2 * (salt * POINTS + k);
			const [x, y] = [found[i]!, found[i + 1]!];
			hits[CELL.findIndex((t) => inTriangle(x, y, t))]!++;
			centre[0]! += x / POINTS;
			centre[1]! += y / POINTS;
		}
		share = Math.max(share, ...hits.map((n, t) => Math.abs(n / POINTS - areas[t]! / total)));
		place = Math.max(place, Math.hypot(centre[0]! - mean[0]!, centre[1]! - mean[1]!));
	}
	return { share, place };
}
