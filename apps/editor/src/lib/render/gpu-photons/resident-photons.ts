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
import {
	limbsToSigned,
	packTelescopingSparseDeltas,
	residentQuantum,
	residentRootsFit,
} from '../g4/resident-pages';
import { U_BAND_STRIDE } from '../g4/u-receiver-table';
import {
	projectSpectralBundle,
	spectralBundlePower,
	WAVELENGTH_NODES,
	wavelengthTables,
} from '../g4/wavelength-lanes';
import {
	changedObjectsNote,
	pilotLaunchKeyOf,
	spatialNoteGridOf,
	type SpatialNoteGrid,
} from '../g4/pilot-repair';
import { hashString128 } from '../g4/measure-stage';
import { worldKeyOf, worldObjects, type WorldObjects } from '../g4/world-objects';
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
	releaseGpuObject,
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
import { createResidentFieldGpuOps, type ResidentFieldGpuOps } from './resident-field-gpu';
import { SURFACE_LABELS, WALK_LABELS } from './wgsl/photons';
import {
	META_CASTER_BASE,
	META_CASTER_STRIDE,
	MAX_PENDING_DEPS,
	META_LABEL_COUNTS_BASE,
	META_LABEL_COUNT_WORDS,
	META_LEDGER_WORDS,
	META_REPAIR_INVALIDATED_OFFSET,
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
	readonly undoHits: number;
	readonly repairHits: number;
	readonly repairRootsReused: number;
	readonly repairRootsRetraced: number;
};

type Kernels = {
	readonly device: GpuDevice;
	readonly pipeline: GpuPipeline;
	readonly layout: unknown;
	readonly ops: ResidentFieldGpuOps;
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
	const pace: Pace = { units: 4096 };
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
		undoHits: 0,
		repairHits: 0,
		repairRootsReused: 0,
		repairRootsRetraced: 0,
	};

	// Bounded exact-key Undo cache (LRU of 2 worlds per source slice, accounted in OpticalCapacity).
	type UndoEntry = {
		readonly exactKey: string;
		readonly result: ResidentPhotonSourceResult;
		readonly bytes: number;
	};
	const undoBySlot = new Map<string, UndoEntry[]>();
	let undoBytes = 0;
	let undoLease: CapacityLease | null = null;
	let undoCharging = false;
	const UNDO_CACHE_ID = 'gpu-resident-photons-undo';
	const MAX_UNDO_PER_SLOT = 2;

	const releaseUndo = () => {
		undoBySlot.clear();
		undoBytes = 0;
		if (!undoLease) return;
		capacity?.unregisterCache(UNDO_CACHE_ID);
		undoLease.release();
		undoLease = null;
	};

	const syncUndoCharge = (): boolean => {
		if (!capacity) return true;
		const wanted = { gpu: 0, cpu: Math.max(4096, undoBytes) };
		undoCharging = true;
		const fits = undoLease
			? undoLease.resize(wanted)
			: (undoLease = capacity.reserve(OWNER, wanted, 'reproducible-cache', 1500)) !== null;
		undoCharging = false;
		if (!fits) return false;
		capacity.unregisterCache(UNDO_CACHE_ID);
		capacity.registerCache({
			id: UNDO_CACHE_ID,
			owner: OWNER,
			bytes: wanted,
			recomputeCostMs: 1500,
			evict: releaseUndo,
			isPinned: () => undoCharging,
		});
		return true;
	};

	// Bounded GPU-resident repair snapshots (exact 64-bit i64 `sum - old + new` across edits).
	type RepairSnapshot = {
		readonly slotKey: string;
		readonly device: GpuDevice;
		readonly launchKey: string;
		readonly leafIdsHash: string;
		readonly leafCount: number;
		readonly casterCount: number;
		readonly noteStride: number;
		readonly metaSlotWords: number;
		readonly leafQ: number;
		readonly uQ: number;
		readonly ledgerQ: number;
		readonly objects: WorldObjects;
		readonly grid: SpatialNoteGrid;
		readonly uniformsBase: Uint32Array;
		readonly geomBuf: GpuBuffer;
		readonly matBuf: GpuBuffer;
		readonly launchBuf: GpuBuffer;
		readonly accumLeaf: GpuBuffer;
		readonly accumU: GpuBuffer;
		readonly metaOut: GpuBuffer;
		readonly notesOut: GpuBuffer;
		readonly leafBytes: number;
		readonly uBytes: number;
		readonly metaBytes: number;
		readonly notesBytes: number;
		readonly gpuBytes: number;
		readonly lease: CapacityLease | null;
		readonly cacheId: string;
		inUse: number;
	};
	const MAX_REPAIR_GPU_BYTES = 128 * 2 ** 20;
	const repairBySlot = new Map<string, RepairSnapshot>();
	let repairGpuTotal = 0;
	let repairSerial = 0;

	const dropRepairSnapshot = (slotKey: string) => {
		const snap = repairBySlot.get(slotKey);
		if (!snap) return;
		repairBySlot.delete(slotKey);
		repairGpuTotal = Math.max(0, repairGpuTotal - snap.gpuBytes);
		capacity?.unregisterCache(snap.cacheId);
		const bufs = [
			snap.geomBuf,
			snap.matBuf,
			snap.launchBuf,
			snap.accumLeaf,
			snap.accumU,
			snap.metaOut,
			snap.notesOut,
		];
		const free = () => {
			for (const b of bufs) b.destroy();
			snap.lease?.release();
		};
		void snap.device.queue.onSubmittedWorkDone().then(free, free);
	};

	const releaseRepairs = () => {
		for (const key of [...repairBySlot.keys()]) dropRepairSnapshot(key);
	};

	const release = () => {
		releaseUndo();
		releaseRepairs();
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
				...[5, 6, 7, 8].map((b) => storage(b, 'storage')),
			],
		});
		void device.lost.then(() => {
			opening = null;
			releaseRepairs();
		});
		device.addEventListener('uncapturederror', ({ error }) => {
			failure ??= `gpu-resident-error: ${error.message.slice(0, 200)}`;
		});
		const [pipeline, ops] = await Promise.all([
			device.createComputePipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
				compute: {
					module: device.createShaderModule({ code: RESIDENT_PHOTON_PROGRAM }),
					entryPoint: 'tracePhotonsResident',
				},
			}),
			createResidentFieldGpuOps(device, capacity),
		]);
		return { device, pipeline, layout, ops };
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
		release,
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
				readonly leafIdsHash: string;
				readonly worldKey: string;
				readonly objects: WorldObjects;
				readonly grid: SpatialNoteGrid;
				readonly paths: readonly string[];
				readonly labels: readonly string[];
				readonly byId: ReadonlyMap<string, ForwardTransportContext>;
				readonly sourceRowById: ReadonlyMap<string, number>;
				readonly uniformsBase: Uint32Array;
				readonly geomBuf: GpuBuffer;
				readonly matBuf: GpuBuffer;
				readonly launchBuf: GpuBuffer;
				readonly geomBytes: number;
				readonly matBytes: number;
				readonly launchBytes: number;
				readonly accumLeaf: GpuBuffer;
				readonly accumU: GpuBuffer;
				readonly metaOut: GpuBuffer;
				readonly notesOut: GpuBuffer;
				readonly asked: GpuBuffer;
				readonly uniform: GpuBuffer;
				readonly leafDomainBuf: GpuBuffer;
				readonly meanLeafBuf: GpuBuffer;
				readonly readbackMeta: GpuBuffer;
				readonly group: unknown;
				readonly leafBytes: number;
				readonly uBytes: number;
				readonly metaBytes: number;
				readonly notesBytes: number;
				readonly meanLeafBytes: number;
				readonly noteStride: number;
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
				// Persistent 64-bit spatial dependency notes buffer (per-replicate root notes for incremental repair).
				const noteStride = SLICE_ROOTS;
				const notesBytes = Math.max(16, input.replicates * noteStride * 8);

				if (
					Math.max(
						packed.geometry.byteLength,
						materials.rows.byteLength,
						combinedLaunch.byteLength,
						leafBytes,
						uBytes,
						metaBytes,
						notesBytes,
					) > maxBind
				) {
					status = { ...status, refused: 'buffer-size' };
					return false;
				}
				// No full-size readbackLeaf / readbackU staging buffers: GPU compaction & reduceLeafStats map ONLY compact outputs!
				const leafDomainBytes = Math.max(16, places.leafCount * 4);
				const meanLeafBytes = Math.max(16, places.leafCount * 3 * 4);
				const totalGpuBytes =
					packed.geometry.byteLength +
					materials.rows.byteLength +
					combinedLaunch.byteLength +
					askedBytes +
					uniformBytes +
					leafBytes +
					uBytes +
					metaBytes * 2 +
					notesBytes +
					leafDomainBytes +
					meanLeafBytes;
				// Account for CPU working buffers alongside GPU allocations.
				const cpuWorkingBytes =
					places.table.byteLength + leafBytes + metaBytes + places.leafCount * (3 * 8 + 4);
				own.lease =
					capacity?.reserve(OWNER, { gpu: totalGpuBytes, cpu: cpuWorkingBytes }, 'job-scratch') ??
					null;
				if (capacity && !own.lease) {
					status = { ...status, refused: 'optical-budget' };
					return false;
				}

				const makeBuf = (size: number, usage: number, label?: string) => {
					const b = device.createBuffer({ size, usage, ...(label ? { label } : {}) });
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
				let notesOut!: GpuBuffer;
				let leafDomainBuf!: GpuBuffer;
				let meanLeafBuf!: GpuBuffer;
				let readbackMeta!: GpuBuffer;

				const ok = await hasRoom(device, () => {
					const sceneUsage = USAGE.storage | USAGE.from | USAGE.to;
					geomBuf = makeBuf(packed.geometry.byteLength, sceneUsage);
					matBuf = makeBuf(materials.rows.byteLength, sceneUsage);
					launchBuf = makeBuf(combinedLaunch.byteLength, sceneUsage);
					device.queue.writeBuffer(geomBuf, 0, packed.geometry);
					device.queue.writeBuffer(matBuf, 0, materials.rows);
					device.queue.writeBuffer(launchBuf, 0, combinedLaunch);

					askedBuf = makeBuf(askedBytes, USAGE.storage | USAGE.to);
					uniformBuf = makeBuf(uniformBytes, USAGE.uniform | USAGE.to);
					const rw = USAGE.storage | USAGE.from | USAGE.to;
					accumLeaf = makeBuf(leafBytes, rw);
					accumU = makeBuf(uBytes, rw);
					metaOut = makeBuf(metaBytes, rw);
					notesOut = makeBuf(notesBytes, rw);
					leafDomainBuf = makeBuf(leafDomainBytes, USAGE.storage | USAGE.to);
					device.queue.writeBuffer(leafDomainBuf, 0, places.leafDomainIndex);
					meanLeafBuf = makeBuf(meanLeafBytes, rw);
					readbackMeta = makeBuf(metaBytes, USAGE.read | USAGE.to, 'gpu-resident-photons:meta');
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
						{ binding: 8, resource: { buffer: notesOut } },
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
				const spatialGrid = spatialNoteGridOf(aperture.bounds.min, aperture.bounds.max);
				const leafIdsHash = hashString128(places.leafIds.join('\0'));
				const worldKey = worldKeyOf(input.scene);
				const currentObjects = worldObjects(input.scene, input.shadingByMaterialId);
				state = {
					held,
					places,
					leafIdsHash,
					worldKey,
					objects: currentObjects,
					grid: spatialGrid,
					paths: packed.paths,
					labels,
					byId: new Map(accepted.map((c) => [c.source.sourceId, c])),
					sourceRowById: launch.sources,
					uniformsBase,
					geomBuf,
					matBuf,
					launchBuf,
					geomBytes: packed.geometry.byteLength,
					matBytes: materials.rows.byteLength,
					launchBytes: combinedLaunch.byteLength,
					accumLeaf,
					accumU,
					metaOut,
					notesOut,
					asked: askedBuf,
					uniform: uniformBuf,
					leafDomainBuf,
					meanLeafBuf,
					readbackMeta,
					group,
					leafBytes,
					uBytes,
					metaBytes,
					notesBytes,
					meanLeafBytes,
					noteStride,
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
				const device = state?.held.device;
				if (device && state) releaseGpuObject(device, state.group);
				for (const b of own.buffers) b.destroy();
				own.buffers.length = 0;
				const { lease } = own;
				own.lease = null;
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
						held: { device, pipeline, layout, ops },
						places,
						leafIdsHash,
						worldKey,
						objects: currentObjects,
						grid: spatialGrid,
						uniformsBase,
						geomBuf,
						matBuf,
						launchBuf,
						geomBytes,
						matBytes,
						launchBytes,
						accumLeaf,
						accumU,
						metaOut,
						notesOut,
						asked,
						uniform,
						leafDomainBuf,
						meanLeafBuf,
						readbackMeta,
						group,
						leafBytes,
						uBytes,
						metaBytes,
						notesBytes,
						metaSlotWords,
						noteStride,
						casterCount,
						termMost,
						labels,
						paths,
					} = state;

					// 1 · Exact-key Undo cache check (0 GPU dispatches, 0 bulk maps, bitwise exact).
					const launchKey = pilotLaunchKeyOf(ctx, spatialGrid);
					const slotKey = `${sourceId}|r${replicates}|f${firstOrdinal}|n${rootsPerReplicate}`;
					const exactKey = hashString128(`${worldKey}|${launchKey}|${leafIdsHash}|${slotKey}`);
					const undoList = undoBySlot.get(slotKey);
					if (undoList) {
						const hitIdx = undoList.findIndex((entry) => entry.exactKey === exactKey);
						if (hitIdx >= 0) {
							const hit = undoList[hitIdx]!;
							if (hitIdx > 0) {
								undoList.splice(hitIdx, 1);
								undoList.unshift(hit);
							}
							status = { ...status, undoHits: status.undoHits + 1 };
							return { ...hit.result, elapsedMs: performance.now() - t0 };
						}
					}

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

					// 2 · Exact GPU `sum - old + new` incremental repair if a compatible GPU snapshot exists!
					let usedGpuRepair = false;
					let preReadMeta: Uint32Array | null = null;
					const activeMetaBytes = replicates * metaSlotWords * 4;
					const prevSnap = repairBySlot.get(slotKey);
					if (
						prevSnap &&
						rootsPerReplicate <= SLICE_ROOTS &&
						prevSnap.device === device &&
						prevSnap.launchKey === launchKey &&
						prevSnap.leafIdsHash === leafIdsHash &&
						prevSnap.leafCount === places.leafCount &&
						prevSnap.casterCount === casterCount &&
						prevSnap.noteStride === noteStride &&
						prevSnap.metaSlotWords === metaSlotWords &&
						prevSnap.leafQ === leafQ &&
						prevSnap.uQ === uQ &&
						prevSnap.ledgerQ === ledgerQ
					) {
						prevSnap.inUse++;
						let shouldDropSnap = false;
						try {
							const [maskLo, maskHi] = changedObjectsNote(
								prevSnap.objects,
								currentObjects,
								spatialGrid,
							);
							const builtByRep: ReturnType<typeof askPaths>[] = [];
							const dirtyByRep: Uint32Array[] = [];
							let totalAskAll = 0;
							let totalDirtyAll = 0;
							let filterOk = true;
							for (let r = 0; r < replicates; r++) {
								const built = askPaths(
									ctx,
									{ sourceId, replicateId: `r${r}`, firstOrdinal, count: rootsPerReplicate },
									sourceRow,
								);
								builtByRep.push(built);
								const repAsk = built.asked.length / 4;
								totalAskAll += repAsk;
								if (repAsk === 0) {
									dirtyByRep.push(new Uint32Array(0));
									continue;
								}
								const filtered = await ops.filterDirtyNotes(
									prevSnap.notesOut,
									repAsk,
									maskLo,
									maskHi,
									repAsk,
									r * noteStride,
								);
								if (!filtered || filtered.totalDirty > repAsk) {
									filterOk = false;
									break;
								}
								dirtyByRep.push(filtered.indices);
								totalDirtyAll += filtered.indices.length;
							}
							// Only run incremental repair when <= 50% of roots are dirty.
							if (filterOk && totalAskAll > 0 && totalDirtyAll <= Math.floor(totalAskAll * 0.5)) {
								let repairOk = true;
								// Copy retained GPU 64-bit accumulators & notes directly on GPU (0 CPU transfer!).
								{
									const enc = device.createCommandEncoder();
									enc.copyBufferToBuffer(prevSnap.accumLeaf, 0, accumLeaf, 0, leafBytes);
									enc.copyBufferToBuffer(prevSnap.accumU, 0, accumU, 0, uBytes);
									enc.copyBufferToBuffer(prevSnap.metaOut, 0, metaOut, 0, metaBytes);
									enc.copyBufferToBuffer(prevSnap.notesOut, 0, notesOut, 0, notesBytes);
									device.queue.submit([enc.finish()]);
								}
								const oldGroup = device.createBindGroup({
									layout,
									entries: [
										{ binding: 0, resource: { buffer: uniform, size: 4 * RESIDENT_UNIFORM_WORDS } },
										{ binding: 1, resource: { buffer: prevSnap.geomBuf } },
										{ binding: 2, resource: { buffer: prevSnap.matBuf } },
										{ binding: 3, resource: { buffer: prevSnap.launchBuf } },
										{ binding: 4, resource: { buffer: asked } },
										{ binding: 5, resource: { buffer: accumLeaf } },
										{ binding: 6, resource: { buffer: accumU } },
										{ binding: 7, resource: { buffer: metaOut } },
										{ binding: 8, resource: { buffer: notesOut } },
									],
								});
								try {
									for (let r = 0; r < replicates; r++) {
										if (stopped() || done || failure) return null;
										const built = builtByRep[r]!;
										const dirty = dirtyByRep[r]!;
										// Map Pass B compacted dirty indices back to original root ordinals!
										const dirtyPlaces = new Uint32Array(dirty.length);
										for (let i = 0; i < dirty.length; i++) {
											dirtyPlaces[i] = built.places[dirty[i]!]!;
										}
										slicePlacesByRep.push([{ firstOrd: firstOrdinal, places: dirtyPlaces }]);
										if (built.places.length < rootsPerReplicate) {
											ledgerAcc.missed += rootsPerReplicate - built.places.length;
										}
										if (dirty.length === 0) continue;
										const dirtyAsk = new Uint32Array(dirty.length * 4);
										for (let i = 0; i < dirty.length; i++) {
											const srcOff = dirty[i]! * 4;
											const dstOff = i * 4;
											dirtyAsk[dstOff] = built.asked[srcOff]!;
											dirtyAsk[dstOff + 1] = built.asked[srcOff + 1]!;
											dirtyAsk[dstOff + 2] = built.asked[srcOff + 2]!;
											dirtyAsk[dstOff + 3] = built.asked[srcOff + 3]!;
										}
										device.queue.writeBuffer(asked, 0, dirtyAsk);

										// Pass A: subtract OLD contributions (`signDir = -1`, exact 64-bit i64)
										for (let first = 0; first < dirty.length; ) {
											if (stopped() || done || failure) return null;
											const fits = 64 * Math.max(1, Math.round(pace.units / 64));
											const piece = Math.min(fits, dirty.length - first);
											const words = prevSnap.uniformsBase.slice();
											words[8] = first;
											words[9] = piece;
											words[10] = r;
											words[34] = 0;
											words[36] = 0;
											words[37] = 0; // never clobber notesOut on subtract pass
											words[38] = 0;
											const wf = new Float32Array(words.buffer);
											wf[16] = leafQ;
											wf[17] = uQ;
											wf[18] = ledgerQ;
											wf[19] = -1;
											device.queue.writeBuffer(uniform, 0, words);
											const enc = device.createCommandEncoder();
											const pass = enc.beginComputePass();
											pass.setPipeline(pipeline);
											pass.setBindGroup(0, oldGroup, [0]);
											pass.dispatchWorkgroups(Math.ceil(piece / 64));
											pass.end();
											first += piece;
											await pacer.submit(enc.finish(), piece);
										}

										// Pass B: add NEW contributions (`signDir = +1`) & capture updated notes into flat scratch buffer
										const scratchNotesBytes = Math.max(16, dirty.length * 8);
										const scratchLease =
											capacity?.reserve(OWNER, { gpu: scratchNotesBytes, cpu: 0 }, 'job-scratch') ??
											null;
										if (capacity && !scratchLease) {
											repairOk = false;
											break;
										}
										let scratchNotes: GpuBuffer | null = null;
										const scratchRoom = await hasRoom(device, () => {
											scratchNotes = device.createBuffer({
												size: scratchNotesBytes,
												usage: USAGE.storage | USAGE.from | USAGE.to,
											});
										}).catch(() => false);
										if (!scratchRoom || !scratchNotes) {
											scratchLease?.release();
											repairOk = false;
											break;
										}
										const newRepairGroup = device.createBindGroup({
											layout,
											entries: [
												{
													binding: 0,
													resource: { buffer: uniform, size: 4 * RESIDENT_UNIFORM_WORDS },
												},
												{ binding: 1, resource: { buffer: geomBuf } },
												{ binding: 2, resource: { buffer: matBuf } },
												{ binding: 3, resource: { buffer: launchBuf } },
												{ binding: 4, resource: { buffer: asked } },
												{ binding: 5, resource: { buffer: accumLeaf } },
												{ binding: 6, resource: { buffer: accumU } },
												{ binding: 7, resource: { buffer: metaOut } },
												{ binding: 8, resource: { buffer: scratchNotes } },
											],
										});
										let scattered = false;
										try {
											for (let first = 0; first < dirty.length; ) {
												if (stopped() || done || failure) return null;
												const fits = 64 * Math.max(1, Math.round(pace.units / 64));
												const piece = Math.min(fits, dirty.length - first);
												const words = uniformsBase.slice();
												words[8] = first;
												words[9] = piece;
												words[10] = r;
												words[34] = 0;
												words[36] = 0;
												words[37] = dirty.length;
												words[38] = 1; // flat scratchNotes[0..dirty.length-1]
												const wf = new Float32Array(words.buffer);
												wf[16] = leafQ;
												wf[17] = uQ;
												wf[18] = ledgerQ;
												wf[19] = 1;
												device.queue.writeBuffer(uniform, 0, words);
												const enc = device.createCommandEncoder();
												const pass = enc.beginComputePass();
												pass.setPipeline(pipeline);
												pass.setBindGroup(0, newRepairGroup, [0]);
												pass.dispatchWorkgroups(Math.ceil(piece / 64));
												pass.end();
												first += piece;
												await pacer.submit(enc.finish(), piece);
											}
											scattered = await ops.scatterNotes({
												srcNotesBuf: scratchNotes,
												dstNotesBuf: notesOut,
												dirtyIndices: dirty,
												dstOffset: r * noteStride,
												srcOffset: 0,
											});
											await device.queue.onSubmittedWorkDone();
										} finally {
											releaseGpuObject(device, newRepairGroup);
											(scratchNotes as GpuBuffer).destroy();
											scratchLease?.release();
										}
										if (!scattered) {
											repairOk = false;
											break;
										}
									}
								} finally {
									releaseGpuObject(device, oldGroup);
								}

								// Validate repaired metadata before accepting: abort cleanly to fresh trace if any
								// non-monotonic max was invalidated by a removed root, Pass A saw undecided, or scatter failed!
								if (repairOk && !stopped() && !done && !failure) {
									const checkEnc = device.createCommandEncoder();
									checkEnc.copyBufferToBuffer(metaOut, 0, readbackMeta, 0, activeMetaBytes);
									device.queue.submit([checkEnc.finish()]);
									try {
										await readbackMeta.mapAsync(MAP_READ, 0, activeMetaBytes);
										const checkedMeta = new Uint32Array(
											readbackMeta.getMappedRange(0, activeMetaBytes),
										).slice();
										readbackMeta.unmap();
										for (let r = 0; r < replicates; r++) {
											const mBase = r * metaSlotWords;
											if (
												checkedMeta[mBase + META_REPAIR_INVALIDATED_OFFSET]! > 0 ||
												checkedMeta[mBase + META_LEDGER_WORDS + 8]! > 0 ||
												checkedMeta[mBase + META_LEDGER_WORDS + 6]! > MAX_UNDECIDED
											) {
												repairOk = false;
												break;
											}
										}
										if (repairOk) preReadMeta = checkedMeta;
									} catch {
										repairOk = false;
									}
								}

								if (repairOk) {
									usedGpuRepair = true;
									status = {
										...status,
										repairHits: status.repairHits + 1,
										repairRootsReused: status.repairRootsReused + (totalAskAll - totalDirtyAll),
										repairRootsRetraced: status.repairRootsRetraced + totalDirtyAll,
									};
								} else {
									// Fail closed cleanly: reset state and fall through to exact fresh trace!
									shouldDropSnap = true;
									slicePlacesByRep.length = 0;
									ledgerAcc.missed = 0;
									preReadMeta = null;
								}
							}
						} finally {
							prevSnap.inUse = Math.max(0, prevSnap.inUse - 1);
						}
						if (shouldDropSnap) dropRepairSnapshot(slotKey);
					}

					if (!usedGpuRepair) {
						// Clear resident accumulators ONCE before fresh tracing of all replicates of this source!
						const enc = device.createCommandEncoder();
						enc.clearBuffer(accumLeaf, 0, leafBytes);
						enc.clearBuffer(accumU, 0, uBytes);
						enc.clearBuffer(metaOut, 0, metaBytes);
						device.queue.submit([enc.finish()]);
					}

					for (let r = 0; !usedGpuRepair && r < replicates; r++) {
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
								words[36] = 0;
								words[37] = totalAsk <= noteStride ? noteStride : 0;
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

					// Compact GPU readback: map `metaOut` first, run CPU fallback for any tiny undecided roots,
					// fold undecided + optional planar deltas via GPU `addSparseI64`, then run GPU `reduceLeafStats`
					// (producing GPU-resident `meanLeafBuf` + ~1.2 KB `domainTotals`) alongside compact U/leaf readback!
					let metaAll!: Uint32Array;
					try {
						if (preReadMeta) {
							metaAll = preReadMeta;
						} else {
							const finalEnc = device.createCommandEncoder();
							finalEnc.copyBufferToBuffer(metaOut, 0, readbackMeta, 0, activeMetaBytes);
							device.queue.submit([finalEnc.finish()]);
							await readbackMeta.mapAsync(MAP_READ, 0, activeMetaBytes);
							metaAll = new Uint32Array(readbackMeta.getMappedRange(0, activeMetaBytes)).slice();
							readbackMeta.unmap();
						}
					} catch (error) {
						status = { ...status, refused: `readback:${String(error).slice(0, 120)}` };
						end();
						return null;
					}
					if (done || failure) return null;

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
						for (let bit = 0; bit < META_LABEL_COUNT_WORDS; bit++) {
							if ((metaAll[mBase + META_LABEL_COUNTS_BASE + bit]! | 0) > 0) {
								ledgerAcc.labelBits |= 1 << bit;
							}
						}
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

					// Exact CPU fallback for the tiny `undecidedList` (including non-separable U-leaves),
					// folded back into GPU-resident `accumLeaf` via exact telescoping i64 `addSparseI64`!
					const undecidedDeposits: KeptDeposit[] = [];
					const undecidedLabels = new Set<string>();
					const leafIndexById = new Map(places.leafIds.map((id, i) => [id, i]));
					const undecidedLeafDeltas: {
						readonly rep: number;
						readonly leafIndices: number[];
						readonly values: [number[], number[], number[]];
						readonly u: number;
					}[] = [];
					if (undecidedList.length > 0) {
						const traceUndecided = function* (): Generator<void, boolean> {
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
									return false;
								}
								const res = traceForwardRoot(ctx, repId, ordinal, binding);
								if (res.stats.unresolvedReason !== null) {
									status = { ...status, refused: `unresolved:${res.stats.unresolvedReason}` };
									return false;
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
								const depLeafIdx: number[] = [];
								const depVals: [number[], number[], number[]] = [[], [], []];
								for (const deposit of res.closedRoot?.deposits ?? []) {
									undecidedDeposits.push(deposit);
									if (deposit.payload.kind !== 'spectral-bundle') continue;
									const li = leafIndexById.get(deposit.leafId);
									if (li === undefined) continue;
									const rgb = projectSpectralBundle(deposit.payload);
									depLeafIdx.push(li);
									depVals[0].push(rgb[0]!);
									depVals[1].push(rgb[1]!);
									depVals[2].push(rgb[2]!);
									ledgerAcc.sensorPower += spectralBundlePower(deposit.payload);
									ledgerAcc.deposits++;
									if (deposit.address.chart.kind !== 's1-chart') continue;
									const { ranking } = ws6PilotDepositScores(deposit.payload);
									if (Number.isFinite(ranking) && ranking > 0) score += ranking;
								}
								if (depLeafIdx.length > 0) {
									// Deterministic root-keyed uniform in [0, 1) for telescoping unbiased i64 rounding
									const uHash =
										((ordinal * 2654435761 + replicateIndex * 2246822519) >>> 0) / 4294967296;
									undecidedLeafDeltas.push({
										rep: replicateIndex,
										leafIndices: depLeafIdx,
										values: depVals,
										u: uHash,
									});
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
							return true;
						};
						clock.beginUnit();
						const uDone = await runCooperativeSteps(
							traceUndecided(),
							clock,
							() => stopped() || done,
						);
						clock.endUnit();
						if (!uDone || !uDone.value) return null;
					}

					// Fold undecided CPU roots directly into GPU-resident 64-bit `accumLeaf` via telescoping `addSparseI64`!
					if (undecidedLeafDeltas.length > 0) {
						const chunks: Uint32Array[] = [];
						let totalWords = 0;
						for (const entry of undecidedLeafDeltas) {
							for (let lane = 0; lane < 3; lane++) {
								const packed = packTelescopingSparseDeltas({
									leafCount: places.leafCount,
									rep: entry.rep,
									lane,
									leafIndices: entry.leafIndices,
									values: entry.values[lane]!,
									quantum: leafQ,
									uniformU: (entry.u + lane * 0.3333333333333333) % 1,
									sign: 1,
								});
								if (packed.length > 0) {
									chunks.push(packed);
									totalWords += packed.length;
								}
							}
						}
						if (totalWords > 0) {
							const merged = new Uint32Array(totalWords);
							let off = 0;
							for (const c of chunks) {
								merged.set(c, off);
								off += c.length;
							}
							const okFold = await ops.addSparseI64(
								accumLeaf,
								replicates * places.leafCount * 3,
								merged,
							);
							if (!okFold) {
								status = { ...status, refused: 'sparse-i64-fold' };
								return null;
							}
						}
					}

					// Compute GPU-resident `meanLeafBuf` + compact domain totals (~1.2 KB) via `reduceLeafStats`
					// in parallel with GPU-compacted lit leaf & lit U readbacks!
					const domainCount = places.domainKeys.length;
					const domQExp = Math.max(
						-10,
						Math.min(20, Math.floor(20 - Math.log2(Math.max(1e-6, most)))),
					);
					const domainQuantum = 2 ** domQExp;
					let gpuDomainTotals: Float64Array | null = null;
					let compactLeaves: Awaited<ReturnType<ResidentFieldGpuOps['compactLitLeaves']>> = null;
					let compactU: Awaited<ReturnType<ResidentFieldGpuOps['compactLitU']>> = null;
					try {
						const [dTotals, cLeaves, cU] = await Promise.all([
							ops.reduceLeafStats({
								accumLeaf,
								leafDomain: leafDomainBuf,
								meanLeafOut: meanLeafBuf,
								leafCount: places.leafCount,
								replicates,
								domainCount,
								invQuantum: invLeafQ,
								rootsPerReplicate,
								domainQuantum,
							}),
							ops.compactLitLeaves(accumLeaf, replicates, places.leafCount),
							ops.compactLitU(accumU, places.leafCount, invUQ),
						]);
						gpuDomainTotals = dTotals;
						compactLeaves = cLeaves;
						compactU = cU;
					} catch (error) {
						status = { ...status, refused: `readback:${String(error).slice(0, 120)}` };
						end();
						return null;
					}
					if (done || failure || !compactLeaves || !compactU) return null;
					const domMapBytes = gpuDomainTotals ? Math.max(1, replicates * domainCount * 3) * 8 : 0;
					const totalMapped =
						activeMetaBytes + domMapBytes + compactLeaves.mappedBytes + compactU.mappedBytes;
					status = {
						...status,
						rootsTraced: status.rootsTraced + replicates * rootsPerReplicate,
						mapCount: status.mapCount + (gpuDomainTotals ? 4 : 3),
						mappedBytes: status.mappedBytes + totalMapped,
					};
					options.onMap?.({
						owner: OWNER,
						sourceId,
						bytes: totalMapped,
						roots: replicates * rootsPerReplicate,
					});

					const settle = function* (): Generator<void, ResidentPhotonSourceResult | null> {
						yield;
						// Decode exact 64-bit signed integer leaf sums `[rep][leaf][3]` from GPU-compacted lit entries
						// (already includes GPU-folded undecided roots via `addSparseI64`!)
						const leafCount = places.leafCount;
						const stride = leafCount * 3;
						const sums = new Float64Array(replicates * stride);
						const meanExtensive = new Float64Array(stride);
						const invRootsPerRep = 1 / rootsPerReplicate;
						const invReps = 1 / replicates;
						const { keys: litKeys, leafWords } = compactLeaves!;
						const domRepTotals = gpuDomainTotals ?? new Float64Array(replicates * domainCount * 3);
						for (let k = 0; k < litKeys.length; k++) {
							const packedKey = litKeys[k]!;
							const rep = packedKey >>> 24;
							const li = packedKey & 0xffffff;
							const dst = rep * stride + li * 3;
							const src = k * 6;
							const sr = limbsToSigned(leafWords[src]!, leafWords[src + 1]!) * invLeafQ;
							const sg = limbsToSigned(leafWords[src + 2]!, leafWords[src + 3]!) * invLeafQ;
							const sb = limbsToSigned(leafWords[src + 4]!, leafWords[src + 5]!) * invLeafQ;
							sums[dst] = sr;
							sums[dst + 1] = sg;
							sums[dst + 2] = sb;
							const l3 = li * 3;
							meanExtensive[l3]! += sr * invRootsPerRep * invReps;
							meanExtensive[l3 + 1]! += sg * invRootsPerRep * invReps;
							meanExtensive[l3 + 2]! += sb * invRootsPerRep * invReps;
							if (!gpuDomainTotals) {
								const di = (rep * domainCount + places.leafDomainIndex[li]!) * 3;
								domRepTotals[di]! += sr * invRootsPerRep;
								domRepTotals[di + 1]! += sg * invRootsPerRep;
								domRepTotals[di + 2]! += sb * invRootsPerRep;
							}
						}

						yield;
						// Decode exact 64-bit signed integer U-moments + GPU-converted f32 spectral bands!
						const totalRoots = replicates * rootsPerReplicate;
						const { litIndices: litLeafIndices, uWords } = compactU!;
						const uFloats = new Float32Array(uWords.buffer, uWords.byteOffset, uWords.length);
						const uMomValues = new Float64Array(litLeafIndices.length * 4);
						const uBandValues = new Float32Array(litLeafIndices.length * U_BAND_STRIDE);
						for (let k = 0; k < litLeafIndices.length; k++) {
							const base = k * 44;
							for (let m = 0; m < 4; m++) {
								uMomValues[k * 4 + m] =
									limbsToSigned(uWords[base + 2 * m]!, uWords[base + 2 * m + 1]!) * momentScale[m]!;
							}
							uBandValues.set(
								uFloats.subarray(base + 8, base + 8 + U_BAND_STRIDE),
								k * U_BAND_STRIDE,
							);
						}

						yield;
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
					const result = settled?.value ?? null;
					if (!result) return null;

					// Retain exact-key Undo entry (bounded LRU of 2 per slot, accounted in OpticalCapacity).
					{
						const entryBytes =
							result.replicateSums.sums.byteLength +
							result.meanExtensive.byteLength +
							(result.uMoments
								? result.uMoments.cells.byteLength +
									result.uMoments.moments.byteLength +
									result.uMoments.bands.byteLength
								: 0) +
							1024;
						let list = undoBySlot.get(slotKey);
						if (!list) {
							list = [];
							undoBySlot.set(slotKey, list);
						}
						const dup = list.findIndex((e) => e.exactKey === exactKey);
						if (dup >= 0) {
							undoBytes -= list[dup]!.bytes;
							list.splice(dup, 1);
						}
						while (list.length >= MAX_UNDO_PER_SLOT) {
							const evicted = list.pop()!;
							undoBytes -= evicted.bytes;
						}
						list.unshift({ exactKey, result, bytes: entryBytes });
						undoBytes += entryBytes;
						if (!syncUndoCharge()) {
							list.shift();
							undoBytes -= entryBytes;
						}
					}

					// Retain GPU-resident repair snapshot when single-slice & 0 undecided roots (bounded by capacity & 64 MiB).
					if (
						!done &&
						!failure &&
						rootsPerReplicate <= SLICE_ROOTS &&
						result.undecidedCount === 0
					) {
						const snapGpuBytes =
							geomBytes + matBytes + launchBytes + leafBytes + uBytes + metaBytes + notesBytes;
						if (snapGpuBytes <= MAX_REPAIR_GPU_BYTES) {
							dropRepairSnapshot(slotKey);
							while (
								repairGpuTotal + snapGpuBytes > MAX_REPAIR_GPU_BYTES &&
								repairBySlot.size > 0
							) {
								const oldest = repairBySlot.keys().next().value;
								if (oldest !== undefined) dropRepairSnapshot(oldest);
								else break;
							}
							const snapLease =
								capacity?.reserve(
									OWNER,
									{ gpu: snapGpuBytes, cpu: 0 },
									'reproducible-cache',
									1200,
								) ?? null;
							if (!capacity || snapLease) {
								const snapBufs: GpuBuffer[] = [];
								const snapUsage = USAGE.storage | USAGE.from | USAGE.to;
								const mkSnap = (sz: number) => {
									const b = device.createBuffer({ size: sz, usage: snapUsage });
									snapBufs.push(b);
									return b;
								};
								let sGeom!: GpuBuffer;
								let sMat!: GpuBuffer;
								let sLaunch!: GpuBuffer;
								let sLeaf!: GpuBuffer;
								let sU!: GpuBuffer;
								let sMeta!: GpuBuffer;
								let sNotes!: GpuBuffer;
								const snapOk = await hasRoom(device, () => {
									sGeom = mkSnap(geomBytes);
									sMat = mkSnap(matBytes);
									sLaunch = mkSnap(launchBytes);
									sLeaf = mkSnap(leafBytes);
									sU = mkSnap(uBytes);
									sMeta = mkSnap(metaBytes);
									sNotes = mkSnap(notesBytes);
								}).catch(() => false);
								if (snapOk && !done) {
									const enc = device.createCommandEncoder();
									enc.copyBufferToBuffer(geomBuf, 0, sGeom, 0, geomBytes);
									enc.copyBufferToBuffer(matBuf, 0, sMat, 0, matBytes);
									enc.copyBufferToBuffer(launchBuf, 0, sLaunch, 0, launchBytes);
									enc.copyBufferToBuffer(accumLeaf, 0, sLeaf, 0, leafBytes);
									enc.copyBufferToBuffer(accumU, 0, sU, 0, uBytes);
									enc.copyBufferToBuffer(metaOut, 0, sMeta, 0, metaBytes);
									enc.copyBufferToBuffer(notesOut, 0, sNotes, 0, notesBytes);
									device.queue.submit([enc.finish()]);
									const cacheId = `${OWNER}:repair:${++repairSerial}`;
									const snapEntry: RepairSnapshot = {
										slotKey,
										device,
										launchKey,
										leafIdsHash,
										leafCount: places.leafCount,
										casterCount,
										noteStride,
										metaSlotWords,
										leafQ,
										uQ,
										ledgerQ,
										objects: currentObjects,
										grid: spatialGrid,
										uniformsBase: uniformsBase.slice(),
										geomBuf: sGeom,
										matBuf: sMat,
										launchBuf: sLaunch,
										accumLeaf: sLeaf,
										accumU: sU,
										metaOut: sMeta,
										notesOut: sNotes,
										leafBytes,
										uBytes,
										metaBytes,
										notesBytes,
										gpuBytes: snapGpuBytes,
										lease: snapLease,
										cacheId,
										inUse: 0,
									};
									repairBySlot.set(slotKey, snapEntry);
									repairGpuTotal += snapGpuBytes;
									capacity?.registerCache({
										id: cacheId,
										owner: OWNER,
										bytes: { gpu: snapGpuBytes, cpu: 0 },
										recomputeCostMs: 1200,
										isPinned: () => snapEntry.inUse > 0,
										evict: () => dropRepairSnapshot(slotKey),
									});
								} else {
									for (const b of snapBufs) b.destroy();
									snapLease?.release();
								}
							}
						}
					}
					return result;
				},
				async foldPlanarSums({ sourceId, planarReplicateSums, sign = 1 }) {
					if (!(await ready) || !state || done || failure) return false;
					const ctx = state.byId.get(sourceId);
					if (!ctx) return false;
					const {
						held: { ops },
						places,
						accumLeaf,
					} = state;
					const most = computeConservativeSourceBound(ctx);
					const leafQ = residentQuantum(most);
					const reps = Math.min(state.replicates, planarReplicateSums.roots.length);
					const leafCount = places.leafCount;
					const stride = leafCount * 3;
					const chunks: Uint32Array[] = [];
					let totalWords = 0;
					for (let r = 0; r < reps; r++) {
						const rBase = r * stride;
						for (let lane = 0; lane < 3; lane++) {
							const leafIdx: number[] = [];
							const vals: number[] = [];
							for (let li = 0; li < leafCount; li++) {
								const v = planarReplicateSums.sums[rBase + li * 3 + lane]!;
								if (v !== 0) {
									leafIdx.push(li);
									vals.push(v);
								}
							}
							if (leafIdx.length === 0) continue;
							const packed = packTelescopingSparseDeltas({
								leafCount,
								rep: r,
								lane,
								leafIndices: leafIdx,
								values: vals,
								quantum: leafQ,
								uniformU: (((r * 3 + lane + 1) * 2654435761) >>> 0) / 4294967296,
								sign,
							});
							if (packed.length > 0) {
								chunks.push(packed);
								totalWords += packed.length;
							}
						}
					}
					if (totalWords === 0) return true;
					const merged = new Uint32Array(totalWords);
					let off = 0;
					for (const c of chunks) {
						merged.set(c, off);
						off += c.length;
					}
					return ops.addSparseI64(accumLeaf, reps * leafCount * 3, merged);
				},
				end,
			};
		},
	};
}
