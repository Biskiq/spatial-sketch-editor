/**
 * G4 CP3B · reconstructed Q irradiance projected onto D1 patches where it is.
 *
 * What patches exchange is assembled and solved in `diffuse/held-solve.ts`, on the device or else on
 * the host in 64 bits; this makes only the caustic part of the right-hand side.
 */
import { FOLDED, groupsOf, PLACE } from '../gpu-view/folding';
import { hasRoom, MAP_READ, USAGE, type GpuBuffer, type GpuDevice } from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import type { OpticalCapacity } from '../optics/capacity';
import { createKeptRestrictions, type HeldRestriction } from './kept-restrictions';

/** `b[p] = Σ areaShare[e] · rho[cell] · E[cell]` over the cells of each patch, with what lights it. */
export const RESIDENT_D1_WGSL = /* wgsl */ `
struct ProjectUniforms {
	patchCount: u32,
	_p0: u32,
	_p1: u32,
	_p2: u32,
}

@group(0) @binding(0) var<uniform> pu: ProjectUniforms;
@group(0) @binding(1) var<storage, read> pRowPtr: array<u32>;
@group(0) @binding(2) var<storage, read> pCellIdx: array<u32>;
@group(0) @binding(3) var<storage, read> pAreaShare: array<f32>;
@group(0) @binding(4) var<storage, read> cellRho: array<f32>;
@group(0) @binding(5) var<storage, read> cellIrradiance: array<f32>;
@group(0) @binding(6) var<storage, read_write> causticRhsOut: array<f32>;

@compute @workgroup_size(64) fn projectQToPatches(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pu.patchCount) { return; }
	let p = g.x;
	var sumRhs = vec3f(0.0);
	var sumInc = vec3f(0.0);
	var sumRho = vec3f(0.0);
	let e0 = pRowPtr[p];
	let e1 = pRowPtr[p + 1u];
	for (var e = e0; e < e1; e++) {
		let c = pCellIdx[e];
		let share = pAreaShare[e];
		let r = vec3f(cellRho[c * 3u], cellRho[c * 3u + 1u], cellRho[c * 3u + 2u]);
		let irr = vec3f(cellIrradiance[c * 3u], cellIrradiance[c * 3u + 1u], cellIrradiance[c * 3u + 2u]);
		let lit = share * irr;
		sumInc += lit;
		sumRhs += lit * r;
		sumRho += share * r;
	}
	let naive = sumInc * sumRho;
	let o = p * 9u;
	causticRhsOut[o] = sumRhs.x;
	causticRhsOut[o + 1u] = sumRhs.y;
	causticRhsOut[o + 2u] = sumRhs.z;
	causticRhsOut[o + 3u] = sumInc.x;
	causticRhsOut[o + 4u] = sumInc.y;
	causticRhsOut[o + 5u] = sumInc.z;
	causticRhsOut[o + 6u] = naive.x;
	causticRhsOut[o + 7u] = naive.y;
	causticRhsOut[o + 8u] = naive.z;
}
`;

export type GpuD1Solver = {
	readonly device: GpuDevice;
	/** What the cells' light comes to on the patches, and what those reflect of it; `null` without room. */
	project(input: {
		readonly patchCount: number;
		readonly rowPtr: Uint32Array;
		readonly cellIdx: Uint32Array;
		readonly areaShare: Float32Array;
		readonly cellRho: Float32Array;
		readonly gpuCellIrradiance: GpuBuffer;
	}): Promise<{
		readonly rhs: Float64Array;
		readonly incident: Float64Array;
		readonly naiveProduct: Float64Array;
	} | null>;
	/** What was kept of how cells share themselves out among patches. */
	restrictions(): { made: number; reused: number; writtenBytes: number; kept: number };
	/** Lets go of what was kept, and of its capacity. */
	release(): void;
};

export async function createGpuD1Solver(
	device: GpuDevice,
	capacity?: OpticalCapacity,
): Promise<GpuD1Solver> {
	const module = device.createShaderModule({ code: RESIDENT_D1_WGSL });
	const projectPipeline = await device.createComputePipelineAsync({
		layout: 'auto',
		compute: { module, entryPoint: 'projectQToPatches' },
	});
	const projectLayout = projectPipeline.getBindGroupLayout(0);
	const restrictions = createKeptRestrictions(device, capacity);
	void device.lost.then(() => restrictions.clear(true));

	const project: GpuD1Solver['project'] = async ({
		patchCount,
		rowPtr,
		cellIdx,
		areaShare,
		cellRho,
		gpuCellIrradiance,
	}) => {
		if (patchCount === 0) {
			return {
				rhs: new Float64Array(0),
				incident: new Float64Array(0),
				naiveProduct: new Float64Array(0),
			};
		}
		const outBytes = Math.max(16, patchCount * 9 * 4);
		const projGpuBytes = 16 + 2 * outBytes;
		const projCpuBytes = outBytes + patchCount * 9 * 8;
		const projLease =
			capacity?.reserve(
				'gpu-d1-project-q',
				{ gpu: projGpuBytes, cpu: projCpuBytes },
				'job-scratch',
			) ?? null;
		if (capacity && !projLease) return null;
		const bufs: GpuBuffer[] = [];
		let group: unknown = null;
		let restriction: HeldRestriction | null = null;
		try {
			restriction = await restrictions.hold({ rowPtr, cellIdx, areaShare, cellRho });
			if (!restriction) return null;
			let uBuf!: GpuBuffer;
			let outBuf!: GpuBuffer;
			let readBuf!: GpuBuffer;
			const ok = await hasRoom(device, () => {
				uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
				bufs.push(uBuf);
				outBuf = device.createBuffer({
					size: outBytes,
					usage: USAGE.storage | USAGE.from | USAGE.to,
				});
				bufs.push(outBuf);
				readBuf = device.createBuffer({
					size: outBytes,
					usage: USAGE.read | USAGE.to,
					label: 'gpu-d1:project-q-rhs',
				});
				bufs.push(readBuf);
			});
			if (!ok) return null;
			device.queue.writeBuffer(uBuf, 0, Uint32Array.of(patchCount, 0, 0, 0));
			group = device.createBindGroup({
				layout: projectLayout,
				entries: [uBuf, ...restriction.buffers, gpuCellIrradiance, outBuf].map(
					(buffer, binding) => ({
						binding,
						resource: { buffer },
					}),
				),
			});
			const enc = device.createCommandEncoder();
			const pass = enc.beginComputePass();
			pass.setPipeline(projectPipeline);
			pass.setBindGroup(0, group);
			pass.dispatchWorkgroups(...groupsOf(patchCount, device));
			pass.end();
			enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
			device.queue.submit([enc.finish()]);
			await readBuf.mapAsync(MAP_READ, 0, outBytes);
			const f32 = new Float32Array(readBuf.getMappedRange(0, outBytes), 0, patchCount * 9);
			const rhs = new Float64Array(patchCount * 3);
			const incident = new Float64Array(patchCount * 3);
			const naiveProduct = new Float64Array(patchCount * 3);
			for (let p = 0; p < patchCount; p++) {
				const s = p * 9;
				const d = p * 3;
				rhs[d] = f32[s]!;
				rhs[d + 1] = f32[s + 1]!;
				rhs[d + 2] = f32[s + 2]!;
				incident[d] = f32[s + 3]!;
				incident[d + 1] = f32[s + 4]!;
				incident[d + 2] = f32[s + 5]!;
				naiveProduct[d] = f32[s + 6]!;
				naiveProduct[d + 1] = f32[s + 7]!;
				naiveProduct[d + 2] = f32[s + 8]!;
			}
			readBuf.unmap();
			return { rhs, incident, naiveProduct };
		} finally {
			restriction?.release();
			void letGo(device, {
				objects: [group],
				buffers: bufs,
				leases: [projLease],
				hostGone: true,
			});
		}
	};

	return {
		device,
		release() {
			restrictions.clear();
		},
		restrictions: () => restrictions.status(),
		project,
	};
}

/**
 * The solver of whichever device there is, opened when it is first asked. Whoever asks can do the same
 * sums on the host, so a device that fails or goes meanwhile is no answer (`null`) and no error, and
 * the next one to ask tries again.
 */
export function createD1Projection(
	device: () => Promise<GpuDevice | null>,
	capacity?: OpticalCapacity,
): { readonly project: GpuD1Solver['project']; release(): void } {
	let opening: Promise<GpuD1Solver | null> | null = null;
	let current: GpuD1Solver | null = null;
	let released = false;
	const open = (): Promise<GpuD1Solver | null> => {
		if (opening) return opening;
		const own: Promise<GpuD1Solver | null> = device()
			.then((there) => (there ? createGpuD1Solver(there, capacity) : null))
			.catch(() => null)
			.then((solver) => {
				const forget = () => {
					if (opening === own) opening = null;
				};
				if (!solver || released) {
					solver?.release();
					forget();
					return null;
				}
				current = solver;
				void solver.device.lost.then(() => {
					solver.release();
					if (current === solver) current = null;
					forget();
				});
				return solver;
			});
		opening = own;
		return own;
	};
	return {
		async project(input) {
			if (released) return null;
			const solver = await open();
			return solver ? solver.project(input).catch(() => null) : null;
		},
		release() {
			released = true;
			current?.release();
			current = null;
			opening = null;
		},
	};
}
