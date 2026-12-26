/**
 * G4 · GPU-resident 64-bit signed integer photon accumulator.
 *
 * Eliminates routine per-batch photon deposit maps (was 1,153 MB across 275 maps on exhibition)
 * by resolving `(entry, front, position) -> sortedLeafIdx` on GPU and accumulating settled
 * deposits atomically into signed 64-bit integer `(lo, hi)` buffers (`accumLeaf`, `accumU`,
 * `metaOut`). Performs ONE single readback per source at milestone seal and falls back cleanly
 * to CPU `traceForwardRoot` for any undecided root (`< 0.1%`).
 */
import {
	traceForwardRoot,
	validateForwardProducerBinding,
	type ForwardTransportContext,
} from '../g4/forward-transport';
import { coneSolidAngle, emitterArea } from '../emitters/sampling';
import { pathAim, pathShares } from '../g4/path-budgets';
import type { KeptDeposit } from '../g4/production-u-store';
import { rootNodeLimit } from '../g4/forward-surface-address';
import { matteResponseOf } from '../g4/matte-response';
import type { ReceiverMesh } from '../g4/receiver-coverage';
import type { V1PatchChartBinding } from '../g4/receiver-v1-geometry';
import { limbsToSigned, residentQuantum, residentRootsFit } from '../g4/resident-pages';
import { U_BAND_STRIDE } from '../g4/u-receiver-table';
import {
	projectSpectralBundle,
	spectralBundlePower,
	WAVELENGTH_NODES,
	wavelengthTables,
} from '../g4/wavelength-lanes';
import type {
	ResidentPhotonBeginInput,
	ResidentPhotonLedger,
	ResidentPhotonSession,
	ResidentPhotonSourceResult,
} from '../g4/solve-help';
import type { Ws6ReplicateLeafSums, Ws6SparseReplicateSums } from '../g4/ws6-terminal-checks';
import { ws6PilotDepositScores } from '../g4/ws6-pilots';
import { createPacer, UNIFORM_STRIDE, type Pace } from '../gpu-view/batches';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	openDevice,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from '../gpu-view/device';
import { NONE, packScene } from '../gpu-view/scene-pack';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { createSliceClock, runCooperativeSteps } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import { yieldBehind } from '../optics/yield';
import {
	askPaths,
	noteGridOf,
	packLaunch,
	packPhotonMaterialsSteps,
	photonRefusal,
	Rows,
	sourceRefusal,
} from './photon-pack';
import {
	NON_SEPARABLE_U,
	packReceiverPlacesSteps,
	type PackedReceiverPlaces,
} from './receiver-places';
import { SURFACE_LABELS, WALK_LABELS } from './wgsl/photons';
import {
	META_CASTER_BASE,
	META_CASTER_STRIDE,
	MAX_PENDING_DEPS,
	META_LEDGER_WORDS,
	RESIDENT_PHOTON_PROGRAM,
	RESIDENT_UNIFORM_WORDS,
} from './wgsl/resident-photons';

const SLICE_ROOTS = 16_384;
const MAX_UNDECIDED = 8192;
const SLICE_MS = 6;
const OWNER = 'gpu-resident-photons';

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);
const u32BitsToF32 = (bits: number): number => {
	_u32Scratch[0] = bits >>> 0;
	return _f32Scratch[0]!;
};

/**
 * Derive a conservative physical upper bound on a single root's deposited channel magnitude
 * from the source's calibrated radiance/irradiance, aperture/emitter area, importance-sampling
 * inverse probability, spectral dual norm, and Russian-roulette survival boost.
 */
export function computeConservativeSourceBound(ctx: ForwardTransportContext): number {
	const { source, aperture, pathBudget } = ctx;
	const apertureArea = Math.max(1, Math.PI * aperture.radius * aperture.radius);
	let basePower = 1;
	switch (source.kind) {
		case 'distant': {
			const angle = source.cone.angularRadius;
			const omega = coneSolidAngle(angle);
			const facing =
				source.calibration === 'exact-normal-irradiance' ? Math.PI * Math.sin(angle) ** 2 : omega;
			const gain = angle === 0 ? 1 : omega / Math.max(1e-12, facing);
			const maxIrr = Math.max(
				1e-6,
				Math.abs(source.irradiance[0] ?? 0),
				Math.abs(source.irradiance[1] ?? 0),
				Math.abs(source.irradiance[2] ?? 0),
			);
			basePower = maxIrr * gain * apertureArea;
			break;
		}
		case 'sky': {
			const f = source.field;
			let maxRad = 1e-6;
			if (f.kind === 'uniform') {
				maxRad = Math.max(
					maxRad,
					Math.abs(f.radiance[0] ?? 0),
					Math.abs(f.radiance[1] ?? 0),
					Math.abs(f.radiance[2] ?? 0),
				);
			} else {
				for (let i = 0; i < f.rgb.length; i++) {
					const v = Math.abs(f.rgb[i] ?? 0);
					if (v > maxRad) maxRad = v;
				}
			}
			basePower = maxRad * 4 * Math.PI * apertureArea;
			break;
		}
		case 'point': {
			const inten = source.light.intensity;
			const maxI = Math.max(
				1e-6,
				Math.abs(inten[0] ?? 0),
				Math.abs(inten[1] ?? 0),
				Math.abs(inten[2] ?? 0),
			);
			basePower = maxI * 4 * Math.PI * 100;
			break;
		}
		case 'rect':
		case 'disc': {
			const rad = source.radiance;
			const maxR = Math.max(
				1e-6,
				Math.abs(rad[0] ?? 0),
				Math.abs(rad[1] ?? 0),
				Math.abs(rad[2] ?? 0),
			);
			basePower = maxR * Math.PI * Math.max(1e-4, emitterArea(source.emitter));
			break;
		}
	}
	// Account for importance-sampling inverse box/general share, spectral dual norm (~4),
	// unit scaling, and Russian roulette survival boost (<= 64×).
	let maxInvShare = 1;
	if (pathBudget) {
		for (const s of pathShares(pathBudget)) {
			if (s > 0) maxInvShare = Math.max(maxInvShare, 1 / s);
		}
	}
	const { units } = ctx.plan.getSpec();
	const unitScale =
		units.kind === 'relative'
			? 1
			: Math.max(1, Math.abs(units.spectrumScale * units.powerConversion));
	return Math.max(1e-6, basePower * unitScale * Math.min(maxInvShare, 1024) * 4 * 64);
}

export type {
	ResidentPhotonBeginInput,
	ResidentPhotonLedger,
	ResidentPhotonSession,
	ResidentPhotonSourceResult,
};

export type ResidentPhotonStatus = {
	readonly refused: string | null;
	readonly packMs: number;
	readonly bytes: number;
	readonly submissions: number;
	readonly longestSubmissionMs: number;
	readonly rootsTraced: number;
	readonly undecidedRoots: number;
	readonly mapCount: number;
	readonly mappedBytes: number;
};

type Kernels = {
	readonly device: GpuDevice;
	readonly pipeline: GpuPipeline;
	readonly layout: unknown;
};

export function createGpuResidentPhotons(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
	readonly onMap?: (event: {
		readonly owner: string;
		readonly sourceId: string;
		readonly bytes: number;
		readonly roots: number;
	}) => void;
}) {
	const { capacity } = options;
	const pace: Pace = { units: 2048 };
	let opening: Promise<Kernels | null> | null = null;
	let failure: string | null = null;
	let status: ResidentPhotonStatus = {
		refused: null,
		packMs: 0,
		bytes: 0,
		submissions: 0,
		longestSubmissionMs: 0,
		rootsTraced: 0,
		undecidedRoots: 0,
		mapCount: 0,
		mappedBytes: 0,
	};

	function kernels(): Promise<Kernels | null> {
		opening ??= (options.device ?? openDevice)()
			.then((device) => device && build(device))
			.catch((error) => {
				failure = `gpu-resident-photons: ${String(error).slice(0, 200)}`;
				return null;
			});
		return opening.then((held) => (failure ? null : held));
	}

	async function build(device: GpuDevice): Promise<Kernels> {
		const storage = (binding: number, type: string) => ({
			binding,
			visibility: COMPUTE,
			buffer: { type },
		});
		const layout = device.createBindGroupLayout({
			entries: [
				{
					binding: 0,
					visibility: COMPUTE,
					buffer: {
						type: 'uniform',
						hasDynamicOffset: true,
						minBindingSize: 4 * RESIDENT_UNIFORM_WORDS,
					},
				},
				...[1, 2, 3, 4].map((b) => storage(b, 'read-only-storage')),
				...[5, 6, 7].map((b) => storage(b, 'storage')),
			],
		});
		void device.lost.then(() => {
			opening = null;
		});
		device.addEventListener('uncapturederror', ({ error }) => {
			failure ??= `gpu-resident-error: ${error.message.slice(0, 200)}`;
		});
		const pipeline = await device.createComputePipelineAsync({
			layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
			compute: {
				module: device.createShaderModule({ code: RESIDENT_PHOTON_PROGRAM }),
				entryPoint: 'tracePhotonsResident',
			},
		});
		return { device, pipeline, layout };
	}

	async function runSteps<T>(
		steps: Generator<void, T, undefined>,
		ended: () => boolean,
	): Promise<T | null> {
		let since = performance.now();
		for (let step = steps.next(); ; step = steps.next()) {
			if (step.done) return step.value;
			if (performance.now() - since < SLICE_MS) continue;
			await yieldBehind();
			if (ended()) return null;
			since = performance.now();
		}
	}

	return {
		warm() {
			void kernels();
		},
		status: (): ResidentPhotonStatus => status,
		begin(input: {
			readonly scene: OpticalScene;
			readonly contexts: readonly ForwardTransportContext[];
			readonly mesh: ReceiverMesh;
			readonly bindings: readonly V1PatchChartBinding[];
			readonly leafPatchKeys: Readonly<Record<string, string>>;
			readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
			readonly replicates: number;
		}): ResidentPhotonSession {
			let done = false;
			const own: { buffers: GpuBuffer[]; lease: CapacityLease | null } = {
				buffers: [],
				lease: null,
			};
			let state: {
				readonly held: Kernels;
				readonly places: PackedReceiverPlaces;
				readonly paths: readonly string[];
				readonly labels: readonly string[];
				readonly byId: ReadonlyMap<string, ForwardTransportContext>;
				readonly sourceRowById: ReadonlyMap<string, number>;
				readonly uniformsBase: Uint32Array;
				readonly accumLeaf: GpuBuffer;
				readonly accumU: GpuBuffer;
				readonly metaOut: GpuBuffer;
				readonly asked: GpuBuffer;
				readonly uniform: GpuBuffer;
				readonly readbackLeaf: GpuBuffer;
				readonly readbackU: GpuBuffer;
				readonly readbackMeta: GpuBuffer;
				readonly group: unknown;
				readonly leafBytes: number;
				readonly uBytes: number;
				readonly metaBytes: number;
				readonly metaSlotWords: number;
				readonly casterCount: number;
				readonly termMost: number;
				readonly replicates: number;
			} | null = null;

			const ready = (async (): Promise<boolean> => {
				const held = await kernels();
				if (done || !held) {
					status = { ...status, refused: failure ?? 'no-gpu' };
					return false;
				}
				const t0 = performance.now();
				const accepted = input.contexts.filter((c) => sourceRefusal(c) === null);
				if (accepted.length === 0) {
					status = { ...status, refused: 'no-source' };
					return false;
				}
				const { shading, limits, aperture } = accepted[0]!;
				const packed = packScene(input.scene);
				const pRefusal = photonRefusal(input.scene, packed.materials, shading);
				if (pRefusal) {
					status = { ...status, refused: pRefusal };
					return false;
				}
				const materials = await runSteps(
					packPhotonMaterialsSteps(packed.materials, shading),
					() => done,
				);
				if (!materials || done) {
					status = { ...status, refused: 'too-many-labels' };
					return false;
				}
				const launch = packLaunch(accepted, packed.paths);

				// Append `dual[WAVELENGTH_NODES]`, separable U-material tables, and `places` onto `launch.rows`.
				const extra = new Rows();
				const launchBaseRow = launch.rows.length / 4;
				const { dual } = wavelengthTables();
				const dualLocal = extra.add(WAVELENGTH_NODES);
				for (let n = 0; n < WAVELENGTH_NODES; n++) {
					extra.floats(dualLocal + n, [dual[3 * n]!, dual[3 * n + 1]!, dual[3 * n + 2]!, 0]);
				}
				const dualRow = launchBaseRow + dualLocal;

				const uMatRowByMaterial = new Map<string, number>();
				/** The most that a response makes of one watt. */
				let termMost = 0;
				for (const [id, surface] of input.shadingByMaterialId) {
					const response = matteResponseOf(surface);
					if (!response) continue;
					if (!response.separable || response.kernel.material.anisotropy > 1e-4) {
						uMatRowByMaterial.set(id, NON_SEPARABLE_U);
						continue;
					}
					const termLocal = extra.add(WAVELENGTH_NODES);
					const term0 = response.terms[0]!;
					for (let n = 0; n < WAVELENGTH_NODES; n++) {
						extra.floats(termLocal + n, term0.subarray(3 * n, 3 * n + 3));
					}
					const incLocal = extra.add(16);
					const incTable = new Float32Array(64);
					for (let k = 0; k < 64; k++) {
						const c = k / 63;
						const s = Math.sqrt(Math.max(0, 1 - c * c));
						incTable[k] = response.kernel.material.incidentFactor([s, 0, c]);
					}
					termMost = Math.max(
						termMost,
						term0.reduce((most, value) => Math.max(most, Math.abs(value)), 0) *
							incTable.reduce((most, value) => Math.max(most, Math.abs(value) / Math.PI), 1),
					);
					for (let q = 0; q < 16; q++)
						extra.floats(incLocal + q, incTable.subarray(4 * q, 4 * q + 4));
					const matLocal = extra.add(1);
					const isLambert = response.descriptor.family === 'lambert-uncoupled' ? 1 : 0;
					extra.words(matLocal, [
						launchBaseRow + termLocal,
						launchBaseRow + incLocal,
						isLambert,
						0,
					]);
					uMatRowByMaterial.set(id, launchBaseRow + matLocal);
				}

				const extraFloats = extra.pack();
				const placesBaseRow = launchBaseRow + extraFloats.length / 4;
				const places = await runSteps(
					packReceiverPlacesSteps({
						scene: packed,
						mesh: input.mesh,
						bindings: input.bindings,
						leafPatchKeys: input.leafPatchKeys,
						uMatRowByMaterial,
						baseRow: placesBaseRow,
					}),
					() => done,
				);
				if (!places || done) {
					status = { ...status, refused: 'receiver-places' };
					return false;
				}

				// Concatenate `launch.rows + extraFloats + places.table` into one unified `launch` GPU buffer!
				const combinedWords = launch.rows.length + extraFloats.length + places.table.length;
				const combinedLaunch = new Float32Array(combinedWords);
				combinedLaunch.set(launch.rows, 0);
				combinedLaunch.set(extraFloats, launch.rows.length);
				combinedLaunch.set(
					new Float32Array(places.table.buffer, places.table.byteOffset, places.table.length),
					launch.rows.length + extraFloats.length,
				);

				const { device, layout } = held;
				const maxBind = device.limits.maxStorageBufferBindingSize;
				const leafBytes = Math.max(16, input.replicates * places.leafCount * 3 * 2 * 4);
				const uBytes = Math.max(16, places.leafCount * 40 * 2 * 4);
				const casterCount = packed.paths.length;
				const metaSlotWords =
					META_CASTER_BASE + casterCount * 2 * META_CASTER_STRIDE + MAX_UNDECIDED;
				const metaBytes = Math.max(16, input.replicates * metaSlotWords * 4);
				const askedBytes = SLICE_ROOTS * 4 * 4;
				const uniformBytes = UNIFORM_STRIDE;

				if (
					Math.max(
						packed.geometry.byteLength,
						materials.rows.byteLength,
						combinedLaunch.byteLength,
						leafBytes,
						uBytes,
						metaBytes,
					) > maxBind
				) {
					status = { ...status, refused: 'buffer-size' };
					return false;
				}
				const totalGpuBytes =
					packed.geometry.byteLength +
					materials.rows.byteLength +
					combinedLaunch.byteLength +
					askedBytes +
					uniformBytes +
					(leafBytes + uBytes + metaBytes) * 2;
				// Account for CPU working + readback staging buffers alongside GPU allocations.
				// The sums and moments are decoded beside them: a double of each sum, and its mean.
				const cpuWorkingBytes =
					places.table.byteLength +
					leafBytes * 2 +
					uBytes +
					metaBytes +
					places.leafCount * (3 * 8 + 4 + 4 * 8 + U_BAND_STRIDE * 4);
				own.lease =
					capacity?.reserve(OWNER, { gpu: totalGpuBytes, cpu: cpuWorkingBytes }, 'job-scratch') ??
					null;
				if (capacity && !own.lease) {
					status = { ...status, refused: 'optical-budget' };
					return false;
				}

				const makeBuf = (size: number, usage: number) => {
					const b = device.createBuffer({ size, usage });
					own.buffers.push(b);
					return b;
				};
				let geomBuf!: GpuBuffer;
				let matBuf!: GpuBuffer;
				let launchBuf!: GpuBuffer;
				let askedBuf!: GpuBuffer;
				let uniformBuf!: GpuBuffer;
				let accumLeaf!: GpuBuffer;
				let accumU!: GpuBuffer;
				let metaOut!: GpuBuffer;
				let readbackLeaf!: GpuBuffer;
				let readbackU!: GpuBuffer;
				let readbackMeta!: GpuBuffer;

				const ok = await hasRoom(device, () => {
					geomBuf = makeBuf(packed.geometry.byteLength, USAGE.storage | USAGE.to);
					matBuf = makeBuf(materials.rows.byteLength, USAGE.storage | USAGE.to);
					launchBuf = makeBuf(combinedLaunch.byteLength, USAGE.storage | USAGE.to);
					device.queue.writeBuffer(geomBuf, 0, packed.geometry);
					device.queue.writeBuffer(matBuf, 0, materials.rows);
					device.queue.writeBuffer(launchBuf, 0, combinedLaunch);

					askedBuf = makeBuf(askedBytes, USAGE.storage | USAGE.to);
					uniformBuf = makeBuf(uniformBytes, USAGE.uniform | USAGE.to);
					const rw = USAGE.storage | USAGE.from | USAGE.to;
					accumLeaf = makeBuf(leafBytes, rw);
					accumU = makeBuf(uBytes, rw);
					metaOut = makeBuf(metaBytes, rw);
					readbackLeaf = makeBuf(leafBytes, USAGE.read | USAGE.to);
					readbackU = makeBuf(uBytes, USAGE.read | USAGE.to);
					readbackMeta = makeBuf(metaBytes, USAGE.read | USAGE.to);
				}).catch(() => false);
				if (!ok || done) {
					if (!ok) capacity?.noteShortage();
					status = { ...status, refused: 'out-of-memory' };
					return false;
				}

				const group = device.createBindGroup({
					layout,
					entries: [
						{ binding: 0, resource: { buffer: uniformBuf, size: 4 * RESIDENT_UNIFORM_WORDS } },
						{ binding: 1, resource: { buffer: geomBuf } },
						{ binding: 2, resource: { buffer: matBuf } },
						{ binding: 3, resource: { buffer: launchBuf } },
						{ binding: 4, resource: { buffer: askedBuf } },
						{ binding: 5, resource: { buffer: accumLeaf } },
						{ binding: 6, resource: { buffer: accumU } },
						{ binding: 7, resource: { buffer: metaOut } },
					],
				});

				const bounces = limits!.maxBounces!;
				const uniformsBase = new Uint32Array(RESIDENT_UNIFORM_WORDS);
				uniformsBase.set([
					packed.at.entries,
					packed.at.triangles,
					packed.at.normals,
					launch.basis,
					launch.rects,
					launch.rectCount,
					bounces,
					rootNodeLimit(bounces),
					0,
					0,
					0,
					places.leafCount,
					places.entryIndexRow,
					places.leafMapRow,
					places.leafMetaRow,
					dualRow,
				]);
				const grid = noteGridOf(aperture.bounds.min, aperture.bounds.max);
				const uf = new Float32Array(uniformsBase.buffer);
				uf.set(grid.from, 20);
				uf.set(grid.scale, 24);
				uniformsBase.set(grid.cells, 28);
				uniformsBase.set([casterCount, MAX_UNDECIDED, 0, metaSlotWords], 32);

				const labels = Array.from(
					{ length: 32 },
					(_, bit) => (bit < SURFACE_LABELS ? materials.labels[bit] : '') ?? '',
				);
				for (const [i, label] of WALK_LABELS.entries()) labels[31 - i] = label;

				status = {
					...status,
					refused: null,
					packMs: performance.now() - t0,
					bytes: totalGpuBytes,
				};
				state = {
					held,
					places,
					paths: packed.paths,
					labels,
					byId: new Map(accepted.map((c) => [c.source.sourceId, c])),
					sourceRowById: launch.sources,
					uniformsBase,
					accumLeaf,
					accumU,
					metaOut,
					asked: askedBuf,
					uniform: uniformBuf,
					readbackLeaf,
					readbackU,
					readbackMeta,
					group,
					leafBytes,
					uBytes,
					metaBytes,
					metaSlotWords,
					casterCount,
					termMost,
					replicates: input.replicates,
				};
				return true;
			})();

			const end = () => {
				if (done) return;
				done = true;
				for (const b of own.buffers) b.destroy();
				own.buffers.length = 0;
				const { lease } = own;
				own.lease = null;
				const device = state?.held.device;
				state = null;
				// What was sent out still reads these buffers, and the device keeps them until then.
				const free = () => lease?.release();
				if (device) void device.queue.onSubmittedWorkDone().then(free, free);
				else free();
			};

			return {
				ready,
				accepts: (sourceId) => Boolean(state?.sourceRowById.has(sourceId)),
				async traceSource({
					sourceId,
					replicates,
					rootsPerReplicate,
					firstOrdinal = 0,
					stopped,
					clock = createSliceClock(),
				}) {
					if (!(await ready) || !state || done || stopped()) return null;
					const ctx = state.byId.get(sourceId);
					const sourceRow = state.sourceRowById.get(sourceId);
					if (!ctx || sourceRow === undefined || replicates > state.replicates) return null;
					const t0 = performance.now();
					const {
						held: { device, pipeline },
						places,
						uniformsBase,
						accumLeaf,
						accumU,
						metaOut,
						asked,
						uniform,
						readbackLeaf,
						readbackU,
						readbackMeta,
						group,
						leafBytes,
						uBytes,
						metaBytes,
						metaSlotWords,
						casterCount,
						termMost,
						labels,
						paths,
					} = state;

					// Of the source alone, so every prefix of it is counted in the same unit. The kernel
					// refuses a value beyond the bound, and this many roots of such values still fit.
					if (!residentRootsFit(replicates * rootsPerReplicate, MAX_PENDING_DEPS)) {
						status = { ...status, refused: 'i64-range' };
						return null;
					}
					const most = computeConservativeSourceBound(ctx);
					const leafQ = residentQuantum(most);
					// The terms of a response are thousandths of the watts that they come from.
					const uQ = residentQuantum(most * (termMost || 1));
					const ledgerQ = leafQ;
					const invLeafQ = 1 / leafQ;
					const invUQ = 1 / uQ;
					const momentScale = [invUQ, invUQ, invUQ, invLeafQ];
					const invLedgerQ = 1 / ledgerQ;

					// Clear resident accumulators ONCE before tracing all replicates of this source!
					{
						const enc = device.createCommandEncoder();
						enc.clearBuffer(accumLeaf, 0, leafBytes);
						enc.clearBuffer(accumU, 0, uBytes);
						enc.clearBuffer(metaOut, 0, metaBytes);
						device.queue.submit([enc.finish()]);
					}

					const undecidedList: { replicateIndex: number; ordinal: number }[] = [];
					const casterStats = new Map<
						string,
						{ positiveRoots: number; absoluteTotal: number; maxAbsolute: number }[]
					>();
					const aimedStats = new Map<
						string,
						{ positiveRoots: number; absoluteTotal: number; maxAbsolute: number }[]
					>();
					const mergeStat = (
						target: Map<
							string,
							{ positiveRoots: number; absoluteTotal: number; maxAbsolute: number }[]
						>,
						cPath: string,
						r: number,
						posRoots: number,
						absTotal: number,
						maxAbs: number,
					) => {
						if (!(posRoots > 0) || !(absTotal > 0)) return;
						let arr = target.get(cPath);
						if (!arr) {
							arr = Array.from({ length: replicates }, () => ({
								positiveRoots: 0,
								absoluteTotal: 0,
								maxAbsolute: 0,
							}));
							target.set(cPath, arr);
						}
						const e = arr[r]!;
						e.positiveRoots += posRoots;
						e.absoluteTotal += absTotal;
						if (maxAbs > e.maxAbsolute) e.maxAbsolute = maxAbs;
					};
					const ledgerAcc = {
						launchPower: 0,
						diffuseTerminatedPower: 0,
						absorbedPower: 0,
						escapedPower: 0,
						interceptedPower: 0,
						omittedMassBound: 0,
						rouletteResidual: 0,
						sensorPower: 0,
						queries: 0,
						coincident: 0,
						rouletteKills: 0,
						deposits: 0,
						truncated: 0,
						missed: 0,
						labelBits: 0,
					};

					const slicePlacesByRep: { firstOrd: number; places: Uint32Array }[][] = [];
					const pacer = createPacer(device, pace, (ms) => {
						status = {
							...status,
							submissions: status.submissions + 1,
							longestSubmissionMs: Math.max(status.longestSubmissionMs, ms),
						};
					});
					for (let r = 0; r < replicates; r++) {
						if (stopped() || done || failure) return null;
						const replicateId = `r${r}`;
						const startOrd = firstOrdinal;
						const slicePlaces: { firstOrd: number; places: Uint32Array }[] = [];
						slicePlacesByRep.push(slicePlaces);
						for (
							let firstOrd = startOrd, sliceIdx = 0;
							firstOrd < startOrd + rootsPerReplicate;
							firstOrd += SLICE_ROOTS, sliceIdx++
						) {
							if (stopped() || done || failure) return null;
							const count = Math.min(SLICE_ROOTS, startOrd + rootsPerReplicate - firstOrd);
							const range = {
								sourceId,
								replicateId,
								firstOrdinal: firstOrd,
								count,
							};
							const built = askPaths(ctx, range, sourceRow);
							slicePlaces.push({ firstOrd, places: built.places });
							const totalAsk = built.asked.length / 4;
							if (totalAsk === 0) {
								ledgerAcc.missed += count;
								continue;
							}
							device.queue.writeBuffer(asked, 0, built.asked);
							for (let first = 0; first < totalAsk; ) {
								if (stopped() || done || failure) return null;
								const fits = 64 * Math.max(1, Math.round(pace.units / 64));
								const piece = Math.min(fits, totalAsk - first);
								const words = uniformsBase.slice();
								words[8] = first;
								words[9] = piece;
								words[10] = r;
								words[34] = sliceIdx;
								const wf = new Float32Array(words.buffer);
								wf[16] = leafQ;
								wf[17] = uQ;
								wf[18] = ledgerQ;
								wf[19] = 1;
								device.queue.writeBuffer(uniform, 0, words);
								const enc = device.createCommandEncoder();
								const pass = enc.beginComputePass();
								pass.setPipeline(pipeline);
								pass.setBindGroup(0, group, [0]);
								pass.dispatchWorkgroups(Math.ceil(piece / 64));
								pass.end();
								first += piece;
								await pacer.submit(enc.finish(), piece);
							}
							if (built.places.length < count) {
								ledgerAcc.missed += count - built.places.length;
							}
						}
					}

					if (stopped() || done || failure) return null;

					// ONE SINGLE READBACK of `accumLeaf` + `accumU` + `metaOut` for the ENTIRE source across ALL replicates!
					const finalEnc = device.createCommandEncoder();
					const activeLeafBytes = replicates * places.leafCount * 3 * 2 * 4;
					const activeMetaBytes = replicates * metaSlotWords * 4;
					finalEnc.copyBufferToBuffer(accumLeaf, 0, readbackLeaf, 0, activeLeafBytes);
					finalEnc.copyBufferToBuffer(accumU, 0, readbackU, 0, uBytes);
					finalEnc.copyBufferToBuffer(metaOut, 0, readbackMeta, 0, activeMetaBytes);
					device.queue.submit([finalEnc.finish()]);
					try {
						await Promise.all([
							readbackLeaf.mapAsync(MAP_READ, 0, activeLeafBytes),
							readbackU.mapAsync(MAP_READ, 0, uBytes),
							readbackMeta.mapAsync(MAP_READ, 0, activeMetaBytes),
						]);
					} catch (error) {
						// The device is gone, or the session ended: nothing more comes of these buffers.
						status = { ...status, refused: `readback:${String(error).slice(0, 120)}` };
						end();
						return null;
					}
					if (done || failure) return null;
					const leafWords = new Uint32Array(
						readbackLeaf.getMappedRange(0, activeLeafBytes),
					).slice();
					const uWords = new Uint32Array(readbackU.getMappedRange(0, uBytes)).slice();
					const metaAll = new Uint32Array(readbackMeta.getMappedRange(0, activeMetaBytes)).slice();
					readbackLeaf.unmap();
					readbackU.unmap();
					readbackMeta.unmap();
					const totalMapped = activeLeafBytes + uBytes + activeMetaBytes;
					status = {
						...status,
						rootsTraced: status.rootsTraced + replicates * rootsPerReplicate,
						mapCount: status.mapCount + 3,
						mappedBytes: status.mappedBytes + totalMapped,
					};

					const settle = function* (): Generator<void, ResidentPhotonSourceResult | null> {
						for (let r = 0; r < replicates; r++) {
							const mBase = r * metaSlotWords;
							const uCount = metaAll[mBase + META_LEDGER_WORDS + 6]!;
							const overflowCount = metaAll[mBase + META_LEDGER_WORDS + 8]!;
							if (overflowCount > 0) {
								status = { ...status, refused: `i64-overflow:${overflowCount}` };
								return null;
							}
							if (uCount > MAX_UNDECIDED) {
								status = { ...status, refused: `too-many-undecided:${uCount}` };
								return null;
							}
							const readI64 = (idx: number, invQ: number) =>
								limbsToSigned(metaAll[mBase + idx]!, metaAll[mBase + idx + 1]!) * invQ;
							ledgerAcc.launchPower += readI64(0, invLedgerQ);
							ledgerAcc.diffuseTerminatedPower += readI64(2, invLedgerQ);
							ledgerAcc.absorbedPower += readI64(4, invLedgerQ);
							ledgerAcc.escapedPower += readI64(6, invLedgerQ);
							ledgerAcc.interceptedPower += readI64(8, invLedgerQ);
							ledgerAcc.omittedMassBound += readI64(10, invLedgerQ);
							ledgerAcc.rouletteResidual += readI64(12, invLedgerQ);
							ledgerAcc.sensorPower += readI64(14, invLedgerQ);
							ledgerAcc.queries += metaAll[mBase + META_LEDGER_WORDS]!;
							ledgerAcc.coincident += metaAll[mBase + META_LEDGER_WORDS + 1]!;
							ledgerAcc.rouletteKills += metaAll[mBase + META_LEDGER_WORDS + 2]!;
							ledgerAcc.deposits += metaAll[mBase + META_LEDGER_WORDS + 3]!;
							ledgerAcc.truncated += metaAll[mBase + META_LEDGER_WORDS + 4]!;
							ledgerAcc.labelBits |= metaAll[mBase + META_LEDGER_WORDS + 5]!;
							ledgerAcc.missed += metaAll[mBase + META_LEDGER_WORDS + 7]!;
							for (let ci = 0; ci < casterCount; ci++) {
								const cOff = META_CASTER_BASE + META_CASTER_STRIDE * ci;
								const cPos = metaAll[mBase + cOff]!;
								if (cPos > 0) {
									const cTotal = readI64(cOff + 1, invLedgerQ);
									const cMax = u32BitsToF32(metaAll[mBase + cOff + 3]!);
									mergeStat(casterStats, paths[ci]!, r, cPos, cTotal, cMax);
								}
								const aOff = META_CASTER_BASE + META_CASTER_STRIDE * (casterCount + ci);
								const aPos = metaAll[mBase + aOff]!;
								if (aPos > 0) {
									const aTotal = readI64(aOff + 1, invLedgerQ);
									const aMax = u32BitsToF32(metaAll[mBase + aOff + 3]!);
									mergeStat(aimedStats, paths[ci]!, r, aPos, aTotal, aMax);
								}
							}
							if (uCount > 0) {
								const slicePlaces = slicePlacesByRep[r]!;
								const uBase = mBase + META_CASTER_BASE + 2 * META_CASTER_STRIDE * casterCount;
								for (let ui = 0; ui < uCount; ui++) {
									const packedIdx = metaAll[uBase + ui]!;
									const sIdx = packedIdx >>> 16;
									const askIdx = packedIdx & 0xffff;
									const sp = slicePlaces[sIdx]!;
									const ord = sp.firstOrd + sp.places[askIdx]!;
									undecidedList.push({ replicateIndex: r, ordinal: ord });
								}
							}
						}
						status = {
							...status,
							undecidedRoots: status.undecidedRoots + undecidedList.length,
						};
						options.onMap?.({
							owner: OWNER,
							sourceId,
							bytes: totalMapped,
							roots: replicates * rootsPerReplicate,
						});

						yield;
						// Decode exact 64-bit signed integer leaf sums `[rep][leaf][3]`!
						const leafCount = places.leafCount;
						const stride = leafCount * 3;
						const sums = new Float64Array(replicates * stride);
						for (let i = 0; i < sums.length; i++) {
							const lo = leafWords[2 * i]!;
							const hi = leafWords[2 * i + 1]!;
							if (lo !== 0 || hi !== 0) {
								sums[i] = limbsToSigned(lo, hi) * invLeafQ;
							}
						}

						yield;
						// Decode exact 64-bit signed integer U-moments + 12 spectral bands for lit leaves!
						// Note: `traced` U-moments store the unnormalized SUM over all roots (`uCollector.buildSteps`
						// divides by `totalRootsBySource[sourceId]`).
						const totalRoots = replicates * rootsPerReplicate;
						const litLeafIndices: number[] = [];
						for (let li = 0; li < leafCount; li++) {
							const base = li * 80;
							const wLo = uWords[base + 6]!;
							const wHi = uWords[base + 7]!;
							if (wLo !== 0 || wHi !== 0) litLeafIndices.push(li);
						}
						const uMomValues = new Float64Array(litLeafIndices.length * 4);
						const uBandValues = new Float32Array(litLeafIndices.length * U_BAND_STRIDE);
						for (let k = 0; k < litLeafIndices.length; k++) {
							const base = litLeafIndices[k]! * 80;
							for (let m = 0; m < 4; m++) {
								uMomValues[k * 4 + m] =
									limbsToSigned(uWords[base + 2 * m]!, uWords[base + 2 * m + 1]!) * momentScale[m]!;
							}
							for (let b = 0; b < U_BAND_STRIDE; b++) {
								const off = base + (4 + b) * 2;
								uBandValues[k * U_BAND_STRIDE + b] =
									limbsToSigned(uWords[off]!, uWords[off + 1]!) * invUQ;
							}
						}

						yield;
						// Exact CPU fallback for the tiny `undecidedList` (including non-separable U-leaves!)
						const undecidedDeposits: KeptDeposit[] = [];
						const undecidedLabels = new Set<string>();
						const leafIndexById = new Map(places.leafIds.map((id, i) => [id, i]));
						const bindingsByRep = new Map<
							number,
							ReturnType<typeof validateForwardProducerBinding>
						>();
						for (const { replicateIndex, ordinal } of undecidedList) {
							yield;
							const repId = `r${replicateIndex}`;
							let binding = bindingsByRep.get(replicateIndex);
							if (!binding) {
								binding = validateForwardProducerBinding(
									ctx,
									repId,
									firstOrdinal,
									rootsPerReplicate,
								);
								bindingsByRep.set(replicateIndex, binding);
							}
							if (!binding.ok) {
								status = { ...status, refused: `binding:${binding.reason}` };
								return null;
							}
							const res = traceForwardRoot(ctx, repId, ordinal, binding);
							if (res.stats.unresolvedReason !== null) {
								status = { ...status, refused: `unresolved:${res.stats.unresolvedReason}` };
								return null;
							}
							const eb = res.exclusiveBreakdown;
							ledgerAcc.launchPower += eb.launchPower;
							ledgerAcc.diffuseTerminatedPower += eb.diffuseTerminatedPower;
							ledgerAcc.absorbedPower += eb.absorbedPower;
							ledgerAcc.escapedPower += eb.escapedPower;
							ledgerAcc.interceptedPower += eb.interceptedPower;
							ledgerAcc.omittedMassBound += eb.omittedMassBound;
							ledgerAcc.rouletteResidual += eb.rouletteResidual;
							ledgerAcc.queries += res.stats.queries;
							ledgerAcc.coincident += res.stats.coincident;
							ledgerAcc.rouletteKills += res.stats.rouletteKills;
							if (res.stats.truncated) ledgerAcc.truncated++;
							if (res.closedRoot?.isAllMiss) ledgerAcc.missed++;
							for (const label of res.labels) undecidedLabels.add(label);
							let score = 0;
							for (const deposit of res.closedRoot?.deposits ?? []) {
								undecidedDeposits.push(deposit);
								if (deposit.payload.kind !== 'spectral-bundle') continue;
								const li = leafIndexById.get(deposit.leafId);
								if (li === undefined) continue;
								const rgb = projectSpectralBundle(deposit.payload);
								const dst = replicateIndex * stride + li * 3;
								sums[dst]! += rgb[0]!;
								sums[dst + 1]! += rgb[1]!;
								sums[dst + 2]! += rgb[2]!;
								ledgerAcc.sensorPower += spectralBundlePower(deposit.payload);
								ledgerAcc.deposits++;
								// As the kernel does: what lies on no chart gives a caster no score.
								if (deposit.address.chart.kind !== 's1-chart') continue;
								const { ranking } = ws6PilotDepositScores(deposit.payload);
								if (Number.isFinite(ranking) && ranking > 0) score += ranking;
							}
							if (score > 0) {
								if (res.firstCasterOccurrencePath) {
									mergeStat(
										casterStats,
										res.firstCasterOccurrencePath,
										replicateIndex,
										1,
										score,
										score,
									);
								}
								const aim = ctx.pathBudget && pathAim(ctx.pathBudget, ordinal);
								const aimedAt = aim && ctx.launchGuide?.boxes[aim.box]?.occurrencePath;
								if (aimedAt) {
									mergeStat(aimedStats, aimedAt, replicateIndex, 1, score, score);
								}
							}
						}

						yield;
						// Mean extensive flux per leaf + per-domain flux & 8-replicate covariance
						const meanExtensive = new Float64Array(stride);
						const domainCount = places.domainKeys.length;
						const domRepTotals = new Float64Array(replicates * domainCount * 3);
						const invRootsPerRep = 1 / rootsPerReplicate;
						const invReps = 1 / replicates;
						for (let r = 0; r < replicates; r++) {
							const rBase = r * stride;
							const dBase = r * domainCount * 3;
							for (let li = 0; li < leafCount; li++) {
								const l3 = li * 3;
								const vr = sums[rBase + l3]! * invRootsPerRep;
								const vg = sums[rBase + l3 + 1]! * invRootsPerRep;
								const vb = sums[rBase + l3 + 2]! * invRootsPerRep;
								meanExtensive[l3]! += vr * invReps;
								meanExtensive[l3 + 1]! += vg * invReps;
								meanExtensive[l3 + 2]! += vb * invReps;
								const di = places.leafDomainIndex[li]! * 3;
								domRepTotals[dBase + di]! += vr;
								domRepTotals[dBase + di + 1]! += vg;
								domRepTotals[dBase + di + 2]! += vb;
							}
						}
						const domainMoments = new Map<
							string,
							{
								readonly flux: readonly [number, number, number];
								readonly covariance: number[][] | null;
							}
						>();
						for (let di = 0; di < domainCount; di++) {
							const mean: [number, number, number] = [0, 0, 0];
							for (let r = 0; r < replicates; r++) {
								const off = (r * domainCount + di) * 3;
								mean[0] += domRepTotals[off]! * invReps;
								mean[1] += domRepTotals[off + 1]! * invReps;
								mean[2] += domRepTotals[off + 2]! * invReps;
							}
							const cov =
								replicates < 2
									? null
									: [0, 1, 2].map((c) =>
											[0, 1, 2].map((d) => {
												let s = 0;
												for (let r = 0; r < replicates; r++) {
													const off = (r * domainCount + di) * 3;
													s +=
														(domRepTotals[off + c]! - mean[c]!) *
														(domRepTotals[off + d]! - mean[d]!);
												}
												return s / (replicates * (replicates - 1));
											}),
										);
							domainMoments.set(places.domainKeys[di]!, { flux: mean, covariance: cov });
						}

						const labelList = labels.filter(
							(name, bit) => name !== '' && ((ledgerAcc.labelBits >>> bit) & 1) !== 0,
						);
						return {
							sourceId,
							replicateSums: {
								roots: new Array<number>(replicates).fill(rootsPerReplicate),
								dimension: 3,
								sums,
							},
							meanExtensive,
							domainMoments,
							uMoments:
								litLeafIndices.length > 0
									? {
											cells: Uint32Array.from(litLeafIndices),
											moments: uMomValues,
											bands: uBandValues,
										}
									: null,
							ledger: {
								launchPower: ledgerAcc.launchPower,
								diffuseTerminatedPower: ledgerAcc.diffuseTerminatedPower,
								absorbedPower: ledgerAcc.absorbedPower,
								escapedPower: ledgerAcc.escapedPower,
								interceptedPower: ledgerAcc.interceptedPower,
								omittedMassBound: ledgerAcc.omittedMassBound,
								rouletteResidual: ledgerAcc.rouletteResidual,
								sensorPower: ledgerAcc.sensorPower,
								queries: ledgerAcc.queries,
								coincident: ledgerAcc.coincident,
								rouletteKills: ledgerAcc.rouletteKills,
								deposits: ledgerAcc.deposits,
								truncated: ledgerAcc.truncated,
								missed: ledgerAcc.missed,
								labels: [...new Set([...labelList, ...undecidedLabels])],
							},
							casterStats,
							aimedStats,
							undecidedDeposits,
							undecidedCount: undecidedList.length,
							totalRoots,
							elapsedMs: performance.now() - t0,
						};
					};
					// Thousands of roots may be traced again here: that makes way like any other work.
					clock.beginUnit();
					const settled = await runCooperativeSteps(settle(), clock, () => stopped() || done);
					clock.endUnit();
					return settled?.value ?? null;
				},
				end,
			};
		},
	};
}
