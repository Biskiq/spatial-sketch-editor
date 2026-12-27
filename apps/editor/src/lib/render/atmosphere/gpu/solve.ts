/**
 * WS9 · the directional table of a recipe, solved on the GPU.
 *
 * Four bands at a time, order by order. Each order's moments come back and are added up in double
 * precision by the rule the CPU solver stops by (`ms-order-sum.ts`). Orders go out a few ahead,
 * since waiting for one costs more than solving the next.
 *
 * Anything out of the ordinary (no device, no room, an error, a number that is none) gives `null`,
 * and the CPU solves the table.
 */
import { COMPUTE, hasRoom, MAP_READ, USAGE } from '../../gpu-view/device';
import type { GpuBuffer, GpuDevice, GpuEncoder, GpuPipeline } from '../../gpu-view/device';
import type { ColumnTable } from '../spectral/columns';
import type { SpectralMedium } from '../spectral/medium';
import { MS_SOLVER_DEFAULTS, type MsBandSolution } from '../spectral/ms-chords';
import { buildMsGrid, type MsGrid } from '../spectral/ms-grid';
import { directGround } from '../spectral/ms-orders';
import { createOrderSum } from '../spectral/ms-order-sum';
import { DIRECTIONAL_GRID } from '../spectral/ms-recipe';
import { LANES, packBands, packGeometry } from './pack';
import { DIRECTIONAL_GPU_BYTES } from './memory';
import { solverProgram } from './wgsl';

const KERNELS = [
	'firstOrder',
	'sweep',
	'turnIn',
	'gather',
	'ground',
	'turnOut',
	'scatter',
] as const;
type Kernel = (typeof KERNELS)[number];
/** Orders that are on their way at a time. */
const AHEAD = 3;
/** Distance of the uniforms of two dispatches: every device takes it. */
const STRIDE = 256;

/** A recipe beyond the bytes a solve may hold: the CPU's, and no trouble of the device. */
export const TOO_LARGE = 'too-large';

export type DirectionalGpu = {
	/** Whether the device went, which says nothing about the machine. */
	lost(): boolean;
	solve(
		medium: SpectralMedium,
		columns: ColumnTable,
	): Promise<MsBandSolution[] | typeof TOO_LARGE | null>;
	close(): void;
};

export async function openDirectionalGpu(
	open: () => Promise<GpuDevice | null>,
): Promise<DirectionalGpu | null> {
	const device = await open();
	if (!device) return null;
	let lost = false;
	let gone = false;
	const went = () => {
		lost = gone = true;
	};
	device.lost.then(went, went);
	device.addEventListener('uncapturederror', () => (lost = true));
	const kinds = (read: number) =>
		Array.from({ length: 10 }, (_, binding) => ({
			binding,
			visibility: COMPUTE,
			buffer:
				binding === 0
					? { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 }
					: binding === 1
						? { type: 'uniform' }
						: { type: binding <= read ? 'read-only-storage' : 'storage' },
		}));
	// A kernel may see eight storage buffers, and none of these needs more.
	const used: Record<Kernel, readonly number[]> = {
		firstOrder: [0, 1, 2, 3, 4, 5, 9],
		sweep: [0, 1, 2, 3, 4, 5, 6, 7, 9],
		turnIn: [0, 1, 2, 5, 8],
		gather: [0, 1, 2, 8, 9],
		ground: [0, 1, 2, 8, 9],
		turnOut: [0, 1, 2, 8, 9],
		scatter: [0, 1, 2, 6, 7, 8, 9],
	};
	const layouts = {} as Record<Kernel, unknown>;
	for (const kernel of KERNELS)
		layouts[kernel] = device.createBindGroupLayout({
			entries: kinds(4).filter(({ binding }) => used[kernel].includes(binding)),
		});
	const compiled = new Map<string, Promise<Record<Kernel, GpuPipeline>>>();
	const pipelines = (grid: MsGrid, width: number) => {
		const code = solverProgram(grid, width);
		let found = compiled.get(code);
		if (!found) {
			const module = device.createShaderModule({ code });
			found = Promise.all(
				KERNELS.map(async (kernel) => [
					kernel,
					await device.createComputePipelineAsync({
						layout: device.createPipelineLayout({ bindGroupLayouts: [layouts[kernel]] }),
						compute: { module, entryPoint: kernel },
					}),
				]),
			).then((entries) => Object.fromEntries(entries) as Record<Kernel, GpuPipeline>);
			compiled.set(code, found);
		}
		return found;
	};

	async function solve(
		medium: SpectralMedium,
		table: ColumnTable,
	): Promise<MsBandSolution[] | null> {
		const grid = buildMsGrid(medium, DIRECTIONAL_GRID);
		const program = pipelines(grid, table.width);
		const geometry = packGeometry(medium, grid);
		const pipeline = await program;
		const o = grid.options;
		const J = o.cosineCount;
		const nodes = grid.nodeCount;
		const cells = o.radiusCount * J;
		const M = o.degree + 1;
		const momentRows = cells * grid.termCount;
		const answerBytes = 16 * (momentRows + J);
		const up = grid.groupStart[1];
		const parts = [
			// Upward views from the top row down, then the others from the ground up.
			...Array.from({ length: o.radiusCount }, (_, i) => [o.radiusCount - 1 - i, 0, up, 0]),
			...Array.from({ length: o.radiusCount }, (_, i) => [i, up, grid.viewCount - up, 0]),
		];
		const buffers: GpuBuffer[] = [];
		let bytes = 0;
		const make = (size: number, usage: number, label?: string) => {
			bytes += size;
			if (bytes > DIRECTIONAL_GPU_BYTES) throw new RangeError('directional-gpu-bytes');
			const buffer = device!.createBuffer({ size, usage, ...(label ? { label } : {}) });
			buffers.push(buffer);
			return buffer;
		};
		let data!: Record<
			| 'part'
			| 'medium'
			| 'grid'
			| 'chords'
			| 'corners'
			| 'radiance'
			| 'rayleigh'
			| 'aerosol'
			| 'sums'
			| 'moments'
			| 'steps'
			| 'columns',
			GpuBuffer
		>;
		const answers: GpuBuffer[] = [];
		const into = USAGE.storage | USAGE.to;
		const room = await hasRoom(device!, () => {
			data = {
				part: make(STRIDE * parts.length, USAGE.uniform | USAGE.to),
				medium: make(32, USAGE.uniform | USAGE.to),
				grid: make(geometry.grid.byteLength, into),
				chords: make(16 * 5 * o.radiusCount * grid.viewCount, into),
				corners: make(geometry.corners.byteLength, into),
				radiance: make(16 * nodes, into),
				rayleigh: make(16 * nodes, into),
				aerosol: make(16 * nodes, into),
				sums: make(16 * cells * grid.viewCount * M, into),
				moments: make(answerBytes + 16 * J, into | USAGE.from),
				steps: make(64 * geometry.steps, into),
				columns: make(16 * table.width * table.height, into),
			};
			for (let i = 0; i < AHEAD; i += 1)
				answers.push(make(answerBytes, USAGE.read | USAGE.to, 'gpu-atmosphere:lut-readback'));
		});
		try {
			if (!room) return null;
			const { queue } = device!;
			const places = new Uint32Array((STRIDE / 4) * parts.length);
			parts.forEach((part, i) => {
				places.set(part, (STRIDE / 4) * i);
			});
			queue.writeBuffer(data.part, 0, places);
			queue.writeBuffer(data.grid, 0, geometry.grid);
			queue.writeBuffer(data.corners, 0, geometry.corners);
			const groups = {} as Record<Kernel, unknown>;
			for (const kernel of KERNELS) {
				const first = kernel === 'firstOrder';
				const all = [
					data.part,
					data.medium,
					data.grid,
					first ? data.steps : data.chords,
					first ? data.columns : data.corners,
					data.radiance,
					data.rayleigh,
					data.aerosol,
					data.sums,
					data.moments,
				];
				groups[kernel] = device!.createBindGroup({
					layout: layouts[kernel],
					entries: used[kernel].map((binding) => ({
						binding,
						resource: binding === 0 ? { buffer: all[0], size: 16 } : { buffer: all[binding] },
					})),
				});
			}
			const run = (encoder: GpuEncoder, kernel: Kernel, count: number, part = 0, size = 64) => {
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline[kernel]);
				pass.setBindGroup(0, groups[kernel], [STRIDE * part]);
				pass.dispatchWorkgroups(Math.ceil(count / size));
				pass.end();
			};
			const turns = cells * grid.viewCount * M;
			/** Moments of the radiance of an order, sent to `answer`. */
			const conclude = (encoder: GpuEncoder, answer: GpuBuffer) => {
				run(encoder, 'turnIn', turns);
				run(encoder, 'gather', momentRows);
				run(encoder, 'ground', J, 0, J);
				encoder.copyBufferToBuffer(data.moments, 0, answer, 0, answerBytes);
			};
			const solutions: MsBandSolution[] = [];
			for (let first = 0; first < medium.rayleigh.length; first += LANES) {
				const bands = Array.from(
					{ length: Math.min(LANES, medium.rayleigh.length - first) },
					(_, i) => first + i,
				);
				const packed = packBands(medium, grid, table, geometry, bands);
				queue.writeBuffer(data.steps, 0, packed.steps);
				queue.writeBuffer(data.columns, 0, packed.columns);
				queue.writeBuffer(data.chords, 0, packed.chords);
				queue.writeBuffer(
					data.medium,
					0,
					Float32Array.of(medium.aerosolAsymmetry, 0, 0, 0, ...packed.albedo),
				);
				const lit = new Float64Array(bands.length * J);
				directGround(medium, table, grid, bands, lit);
				const lanes = new Float32Array(LANES * J);
				lit.forEach((value, i) => {
					lanes[LANES * (i % J) + Math.floor(i / J)] = value;
				});
				queue.writeBuffer(data.moments, answerBytes, lanes);

				const sum = createOrderSum(grid, bands, MS_SOLVER_DEFAULTS);
				const moments = new Float32Array(bands.length * momentRows);
				const irradiance = new Float32Array(bands.length * J);
				let sound = true;
				const read = async (order: number, answer: GpuBuffer, before?: Promise<void>) => {
					await answer.mapAsync(MAP_READ, 0, answerBytes);
					await before;
					if (!sum.done()) {
						const rows = new Float32Array(answer.getMappedRange(0, answerBytes));
						for (let b = 0; b < bands.length; b += 1) {
							for (let i = 0; i < momentRows; i += 1) {
								const value = rows[LANES * i + b]!;
								if (!Number.isFinite(value)) sound = false;
								moments[b * momentRows + i] = value;
							}
							for (let j = 0; j < J; j += 1)
								irradiance[b * J + j] = rows[LANES * (momentRows + j) + b]!;
						}
						sum.add(order, moments, irradiance);
					}
					answer.unmap();
				};
				const reads: Promise<void>[] = [];
				for (let order = 1; order <= MS_SOLVER_DEFAULTS.maxOrders; order += 1) {
					const slot = order % AHEAD;
					await reads[slot];
					if (sum.done() || !sound || lost) break;
					if (order === 1) {
						// The long one: a submission for each row, so that the page can draw between them.
						for (let row = 0; row < o.radiusCount; row += 1) {
							const encoder = device!.createCommandEncoder();
							run(encoder, 'firstOrder', nodes / o.radiusCount, o.radiusCount + row);
							queue.submit([encoder.finish()]);
						}
					}
					const encoder = device!.createCommandEncoder();
					if (order > 1) {
						run(encoder, 'turnOut', turns);
						run(encoder, 'scatter', nodes);
						parts.forEach((part, i) => {
							run(encoder, 'sweep', J * part[2]! * grid.azimuthCount, i);
						});
					}
					conclude(encoder, answers[slot]!);
					queue.submit([encoder.finish()]);
					reads[slot] = read(order, answers[slot]!, reads[(order - 1) % AHEAD]);
					// Whoever awaits it finds the failure; until then it is nobody's.
					reads[slot]!.catch(() => {});
				}
				await Promise.all(reads);
				const solution = sum.solution();
				const dark = solution.diagnostics.some(({ orders }) => orders === 0);
				if (!sound || lost || dark || !solution.groundIrradiance.some((value) => value > 0))
					return null;
				solutions.push(solution);
			}
			return solutions;
		} finally {
			for (const buffer of buffers) buffer.destroy();
		}
	}

	return {
		solve: (medium, columns) =>
			solve(medium, columns).catch((error) => (error instanceof RangeError ? TOO_LARGE : null)),
		lost: () => gone,
		close: () => device.destroy(),
	};
}
