/**
 * G4 · GPU-resident 64-bit signed integer photon accumulator.
 *
 * Eliminates routine per-batch photon deposit maps (was 1,153 MB across 275 maps on exhibition)
 * by resolving `(entry, front, position) -> sortedLeafIdx` on GPU and accumulating settled
 * deposits atomically into signed 64-bit integer `(lo, hi)` buffers (`accumLeaf`, `accumU`,
 * `metaOut`). Performs ONE single readback per source at milestone seal and falls back cleanly
 * to CPU `traceForwardRoot` for any undecided root (`< 0.1%`).
 */
import { groupsOf } from '../gpu-view/folding';
import {
	traceForwardRoot,
	validateForwardProducerBinding,
	type ForwardTransportContext,
} from '../g4/forward-transport';
import { coneSolidAngle, emitterArea } from '../emitters/sampling';
import { pathAim, pathShares } from '../g4/path-budgets';
import type { KeptDeposit } from '../g4/production-u-store';
import { rootNodeLimit } from '../g4/forward-surface-address';
import { jointMomentOf, type JointMoment } from '../g4/joint-moments';
import { matteResponseOf } from '../g4/matte-response';
import type { ReceiverMesh } from '../g4/receiver-coverage';
import type { V1PatchChartBinding } from '../g4/receiver-v1-geometry';
import {
	limbsToSigned,
	packTelescopingSparseDeltas,
	residentQuantum,
	residentRootsFit,
	residentPageDirectorySteps,
	type PageTable,
} from '../g4/resident-pages';
import { U_BAND_STRIDE } from '../g4/u-receiver-table';
import {
	projectSpectralBundle,
	spectralBundlePower,
	WAVELENGTH_NODES,
	wavelengthTables,
} from '../g4/wavelength-lanes';
import { LAMBDA_PDF } from '../transport/spectrum';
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
	ResidentPhotonLight,
	KeptLight,
} from '../g4/solve-help';
import { ws6PilotDepositScores } from '../g4/ws6-pilots';
import { createPacer, UNIFORM_STRIDE, type Pace } from '../gpu-view/batches';
import { openScoring, readScored, type ScoringBuffers } from './scored-buffers';
import { scoredLightBytes, unnamedNotes } from './scored-counts';
import { NOTE_LEAF_BITS } from './wgsl/scored-counts';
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
	wasLeft,
} from '../gpu-view/device';
import { createFaults, keepOpening } from '../gpu-view/faults';
import { letGo } from '../gpu-view/let-go';
import {
	holdTable,
	type SharedTable,
	type TableKind,
	type TableWords,
} from '../gpu-view/shared-tables';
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
import {
	keepWhole,
	bytesFreedBy,
	lightBytes,
	openPageEdit,
	pageStepOf,
	pageTableBytes,
	pageTableOf,
	type LightKeeper,
	type PageEdit,
} from './kept-light';
import { createResidentFieldGpuOps, type ResidentFieldGpuOps } from './resident-field-gpu';
import { shadowMost } from '../weather/clouds';
import { SURFACE_LABELS, WALK_LABELS } from './wgsl/photons';
import {
	META_CASTER_BASE,
	META_CASTER_STRIDE,
	META_LABEL_COUNTS_BASE,
	META_LABEL_COUNT_WORDS,
	META_LEDGER_WORDS,
	META_LOST_OFFSET,
	META_UNDECIDED_OFFSET,
	RESIDENT_PHOTON_PROGRAM,
	RESIDENT_UNIFORM_WORDS,
	ROOT_NOTE_WORDS,
} from './wgsl/resident-photons';

const SLICE_ROOTS = 16_384;
/** Slices of a prefix of which every root is noted. A longer prefix is traced afresh after an edit. */
const NOTED_SLICES = 4;
const NOTED_ROOTS = NOTED_SLICES * SLICE_ROOTS;
const MAX_UNDECIDED = 8192;
/** A changed root is traced twice, to be taken away and to be added: with more than this, all afresh is sooner. */
const REPAIR_SHARE = 1 / 4;
/** Parts of a repair in one submission. */
const REPAIR_PARTS = 32;
const SLICE_MS = 6;
const OWNER = 'gpu-resident-photons';

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);
const u32BitsToF32 = (bits: number): number => {
	_u32Scratch[0] = bits >>> 0;
	return _f32Scratch[0]!;
};

/** Cells that lie alike share a name and a number after it, and which is which may change. */
const sameCell = (id: string, all: ReadonlyMap<string, number>) => {
	const cell = id.split(':', 1)[0]!;
	return !cell.includes('.') && !all.has(`${cell}.1`);
};
/** Where each of these is among those of another World; `NONE` when it is not there. */
export function rowsNow(
	then: readonly string[],
	now: readonly string[],
	certain: (id: string, all: ReadonlyMap<string, number>) => boolean = () => true,
): Uint32Array {
	const [there, here] = [then, now].map((ids) => new Map(ids.map((id, i) => [id, i] as const)));
	return Uint32Array.from(then, (id) =>
		certain(id, there!) && certain(id, here!) ? (here!.get(id) ?? NONE) : NONE,
	);
}

/** What of the receivers is needed to bring light here. */
type MirrorPlaces = Pick<
	PackedReceiverPlaces,
	'leafIds' | 'domainKeys' | 'leafDomainIndex' | 'leafCount'
>;
/** The World that light was traced in, as far as it tells one from another. */
export type TracedWorld = {
	readonly key: string;
	readonly objects: WorldObjects;
	readonly places: MirrorPlaces;
	/** Host memory, by estimate. */
	readonly bytes: number;
};

export function tracedWorldOf(
	key: string,
	objects: WorldObjects,
	{ leafIds, domainKeys, leafDomainIndex, leafCount }: MirrorPlaces,
): TracedWorld {
	let bytes = leafDomainIndex.byteLength;
	for (const id of leafIds) bytes += 16 + 2 * id.length;
	for (const id of domainKeys) bytes += 16 + 2 * id.length;
	for (const [path, { is }] of objects) bytes += 160 + 2 * (path.length + is.length);
	// Without the packed table, which only the trace reads.
	return { key, objects, places: { leafIds, domainKeys, leafDomainIndex, leafCount }, bytes };
}

const alike = (a: ArrayLike<unknown>, b: ArrayLike<unknown>) => {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};

export function sameTracedWorld(a: TracedWorld, b: TracedWorld): boolean {
	if (a === b) return true;
	if (a.key !== b.key || a.objects.size !== b.objects.size) return false;
	for (const [path, now] of a.objects) {
		const then = b.objects.get(path);
		if (then?.is !== now.is || !alike(then.min, now.min) || !alike(then.max, now.max)) return false;
	}
	return (
		alike(a.places.leafIds, b.places.leafIds) &&
		alike(a.places.domainKeys, b.places.domainKeys) &&
		alike(a.places.leafDomainIndex, b.places.leafDomainIndex)
	);
}

/** The spectral dual norm, about four, and what Russian roulette can add, at most 64×. */
const DEPOSIT_MARGIN = 4 * 64;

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
			// Behind clouds a sun may have a thousandth of its light, which would drown in the rounding.
			if (source.cloud && ctx.weather)
				basePower *= shadowMost(
					ctx.weather.layer,
					aperture.center,
					source.cone.direction,
					aperture.radius,
					angle,
				);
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
	return Math.max(1e-6, basePower * unitScale * Math.min(maxInvShare, 1024) * DEPOSIT_MARGIN);
}

/**
 * The most that the ledger counts of a root. A root that starts anywhere has its light over the density
 * of its wavelength, twice that where its colour is far from grey, before it meets anything. That is
 * more than it can leave, and only the ledger pays for it: a coarser unit of light moves more of it.
 */
export function computeConservativeLedgerBound(ctx: ForwardTransportContext): number {
	return computeConservativeSourceBound(ctx) * Math.max(1, 2 / LAMBDA_PDF / DEPOSIT_MARGIN);
}

/** A World, its lights and its receivers as the kernels read them, or why they cannot. */
export function* packResidentWorldSteps(input: Omit<ResidentPhotonBeginInput, 'replicates'>) {
	const accepted = input.contexts.filter((c) => sourceRefusal(c) === null);
	if (accepted.length === 0) return 'no-source';
	const { shading, limits, aperture } = accepted[0]!;
	const packed = packScene(input.scene);
	const pRefusal = photonRefusal(input.scene, packed.materials, shading);
	if (pRefusal) return pRefusal;
	yield;
	const materials = yield* packPhotonMaterialsSteps(packed.materials, shading);
	if (!materials) return 'too-many-labels';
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
		for (let q = 0; q < 16; q++) extra.floats(incLocal + q, incTable.subarray(4 * q, 4 * q + 4));
		const matLocal = extra.add(1);
		const isLambert = response.descriptor.family === 'lambert-uncoupled' ? 1 : 0;
		extra.words(matLocal, [launchBaseRow + termLocal, launchBaseRow + incLocal, isLambert, 0]);
		uMatRowByMaterial.set(id, launchBaseRow + matLocal);
	}

	const extraFloats = extra.pack();
	const placesBaseRow = launchBaseRow + extraFloats.length / 4;
	const places = yield* packReceiverPlacesSteps({
		scene: packed,
		mesh: input.mesh,
		bindings: input.bindings,
		leafPatchKeys: input.leafPatchKeys,
		uMatRowByMaterial,
		baseRow: placesBaseRow,
	});
	if (!places) return 'receiver-places';
	const pages = pageTableOf(yield* residentPageDirectorySteps(input.mesh));

	// Concatenate `launch.rows + extraFloats + places.table` into one unified `launch` GPU buffer!
	const combinedWords = launch.rows.length + extraFloats.length + places.table.length;
	const combinedLaunch = new Float32Array(combinedWords);
	combinedLaunch.set(launch.rows, 0);
	combinedLaunch.set(extraFloats, launch.rows.length);
	combinedLaunch.set(
		new Float32Array(places.table.buffer, places.table.byteOffset, places.table.length),
		launch.rows.length + extraFloats.length,
	);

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
	const labels = Array.from(
		{ length: 32 },
		(_, bit) => (bit < SURFACE_LABELS ? materials.labels[bit] : '') ?? '',
	);
	for (const [i, label] of WALK_LABELS.entries()) labels[31 - i] = label;

	return {
		packed,
		materials: materials.rows,
		launch: combinedLaunch,
		sourceRows: launch.sources,
		places,
		pages,
		uniforms: uniformsBase,
		termMost,
		accepted,
		labels,
	};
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
	/** Why the last source that was seen before was traced afresh; `null` when it was repaired. */
	readonly repairDeclined: string | null;
	/** The same of the last sources that were, by source and prefix. */
	readonly repairDeclines: readonly string[];
	readonly repairRootsReused: number;
	readonly repairRootsRetraced: number;
	/** Pages of repaired sources whose light stayed where it was, and those that were replaced. */
	readonly pagesKept: number;
	readonly pagesReplaced: number;
	/** Bytes of their light that stayed, and that were packed for the replaced pages. */
	readonly keptLightBytes: number;
	readonly newLightBytes: number;
	/** Repaired sources of which so much had changed that all was packed again. */
	readonly wholeRepacks: number;
};

type Kernels = {
	readonly device: GpuDevice;
	readonly pipeline: GpuPipeline;
	readonly layout: unknown;
	readonly ops: ResidentFieldGpuOps;
};

const NO_PLACE = 0xffffffff;

/** One root that the CPU finished, as `ScoredOfLight.loose` has it. */
function addLoose(
	loose: number[],
	replicate: number,
	cells: readonly number[],
	light: readonly (readonly number[])[],
): void {
	loose.push(replicate, cells.length);
	for (const [i, cell] of cells.entries()) {
		const mask = light.reduce((bits, lane, channel) => bits | (lane[i] ? 1 << channel : 0), 0);
		loose.push((cell | (mask << NOTE_LEAF_BITS)) >>> 0);
	}
}

export function createGpuResidentPhotons(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
	/** Most of the roots of a source that an edit may change for it to be repaired. */
	readonly repairShare?: number;
	readonly onMap?: (event: {
		readonly owner: string;
		readonly sourceId: string;
		readonly bytes: number;
		readonly roots: number;
	}) => void;
}) {
	const { capacity, repairShare = REPAIR_SHARE } = options;
	const pace: Pace = { units: 4096 };
	const faults = createFaults();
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
		repairDeclined: null,
		repairDeclines: [],
		repairRootsReused: 0,
		repairRootsRetraced: 0,
		pagesKept: 0,
		pagesReplaced: 0,
		keptLightBytes: 0,
		newLightBytes: 0,
		wholeRepacks: 0,
	};

	// Bounded exact-key Undo cache (LRU of 2 worlds per source slice, accounted in OpticalCapacity).
	type UndoEntry = {
		readonly exactKey: string;
		readonly launchKey: string;
		readonly world: TracedWorld;
		readonly light: Omit<ResidentPhotonLight, 'elapsedMs'>;
		readonly bytes: number;
	};
	const undoBySlot = new Map<string, UndoEntry[]>();
	let undoLease: CapacityLease | null = null;
	let undoCharging = false;
	const UNDO_CACHE_ID = 'gpu-resident-photons-undo';
	const MAX_UNDO_PER_SLOT = 2;

	const releaseUndo = () => {
		for (const list of undoBySlot.values()) for (const { light } of list) light.kept.letGo();
		undoBySlot.clear();
		if (!undoLease) return;
		capacity?.unregisterCache(UNDO_CACHE_ID);
		undoLease.release();
		undoLease = null;
	};

	/** Charged with the light itself, which others may hold as well. */
	const undoGpuBytes = () =>
		lightBytes([...undoBySlot.values()].flat().map(({ light }) => light.kept));

	/** The same World as light is kept for already, so that it is held once. */
	const keptWorldLike = (traced: TracedWorld): TracedWorld => {
		for (const list of undoBySlot.values())
			for (const { world } of list) if (sameTracedWorld(world, traced)) return world;
		return traced;
	};

	/** Host memory of all that is kept, with each World counted once. */
	const undoHostBytes = (): number => {
		const all = [...undoBySlot.values()].flat();
		const worlds = new Set(all.map(({ world }) => world));
		return (
			all.reduce((sum, { bytes }) => sum + bytes, 0) +
			[...worlds].reduce((sum, { bytes }) => sum + bytes, 0)
		);
	};

	/** What of the light is free with one more cache, once `gone` have let go of theirs. */
	const freedWith = (gone: ReadonlySet<string>, own: KeptLight | null, id: string): number => {
		const undone = () => [...undoBySlot.values()].flat().map(({ light }) => light.kept);
		const before = [...(id !== UNDO_CACHE_ID && gone.has(UNDO_CACHE_ID) ? undone() : [])];
		for (const { cacheId, light } of repairBySlot.values())
			if (cacheId !== id && gone.has(cacheId)) before.push(light);
		return bytesFreedBy([...before, ...(own ? [own] : undone())]) - bytesFreedBy(before);
	};

	const syncUndoCharge = (): boolean => {
		if (!capacity) return true;
		const wanted = { gpu: 0, cpu: Math.max(4096, undoHostBytes()) };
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
			bytes: { gpu: undoGpuBytes(), cpu: wanted.cpu },
			frees: (gone) => ({
				gpu: freedWith(gone, null, UNDO_CACHE_ID),
				cpu: wanted.cpu,
			}),
			recomputeCostMs: 1500,
			evict: releaseUndo,
			isPinned: () => undoCharging,
		});
		return true;
	};

	/** Keeps the light of a source for the World it was traced in: an LRU of 2 a prefix. */
	const rememberLight = (
		slotKey: string,
		{ exactKey, launchKey, world }: Pick<UndoEntry, 'exactKey' | 'launchKey' | 'world'>,
		light: Omit<ResidentPhotonLight, 'elapsedMs'>,
	) => {
		const bytes =
			4096 +
			(light.settled?.byteLength ?? 0) +
			512 * light.undecidedDeposits.length +
			(light.scored ? scoredLightBytes(light.scored) : 0);
		let list = undoBySlot.get(slotKey);
		if (!list) undoBySlot.set(slotKey, (list = []));
		const drop = (at: number) => {
			const [gone] = list.splice(at, 1);
			if (!gone) return;
			gone.light.kept.letGo();
		};
		const same = list.findIndex((entry) => entry.exactKey === exactKey);
		if (same >= 0) drop(same);
		while (list.length >= MAX_UNDO_PER_SLOT) drop(list.length - 1);
		light.kept.hold();
		list.unshift({ exactKey, launchKey, world, light, bytes });
		if (!syncUndoCharge()) drop(0);
	};

	// Bounded GPU-resident repair snapshots (exact 64-bit i64 `sum - old + new` across edits).
	/** A World as the kernels read it, once for all sources that were traced in it. */
	type KeptScene = {
		readonly shared: readonly SharedTable[];
		readonly geomBuf: GpuBuffer;
		readonly matBuf: GpuBuffer;
		readonly launchBuf: GpuBuffer;
		readonly lease: CapacityLease | null;
		readonly bytes: number;
		readonly leafIds: readonly string[];
		readonly pages: PageTable;
		readers: number;
	};
	type RepairSnapshot = {
		readonly slotKey: string;
		readonly device: GpuDevice;
		readonly launchKey: string;
		readonly sourceRow: number;
		readonly labels: string;
		readonly paths: readonly string[];
		readonly noteStride: number;
		readonly metaSlotWords: number;
		readonly leafQ: number;
		readonly uQ: number;
		readonly ledgerQ: number;
		readonly objects: WorldObjects;
		readonly grid: SpatialNoteGrid;
		readonly uniformsBase: Uint32Array;
		readonly scene: KeptScene;
		readonly light: KeptLight;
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
	/**
	 * Every source of a World has to stay for any to be repaired: with less room each would push out
	 * the one that is needed next. The ledger takes them back when others need the memory.
	 */
	const mostRepairBytes = () => Math.max(128 * 2 ** 20, (capacity?.stats().limits.gpu ?? 0) / 2);
	const repairBySlot = new Map<string, RepairSnapshot>();
	let repairGpuTotal = 0;
	let repairSerial = 0;

	const leaveScene = (device: GpuDevice, scene: KeptScene) => {
		if (--scene.readers > 0) return;
		repairGpuTotal = Math.max(0, repairGpuTotal - scene.bytes);
		void letGo(device, {
			buffers: [scene.launchBuf],
			leases: [scene.lease],
		});
		for (const table of scene.shared) table.release();
	};

	/**
	 * Out here, and not where the snapshot is made: what a cache is registered with lives for as long as
	 * the cache does, and in there it would hold the whole solve that traced the light.
	 */
	const registerRepairSnapshot = (entry: RepairSnapshot, ownBytes: number) => {
		const { cacheId, light, slotKey } = entry;
		capacity?.registerCache({
			id: cacheId,
			owner: OWNER,
			bytes: { gpu: ownBytes + light.bytes, cpu: 0 },
			// Others may read the same light, and then it stays.
			frees: (gone) => ({ gpu: ownBytes + freedWith(gone, light, cacheId), cpu: 0 }),
			recomputeCostMs: 1200,
			isPinned: () => entry.inUse > 0,
			evict: () => dropRepairSnapshot(slotKey),
		});
	};

	const dropRepairSnapshot = (slotKey: string) => {
		const snap = repairBySlot.get(slotKey);
		if (!snap) return;
		repairBySlot.delete(slotKey);
		repairGpuTotal = Math.max(0, repairGpuTotal - snap.gpuBytes);
		capacity?.unregisterCache(snap.cacheId);
		void letGo(snap.device, { buffers: [snap.metaOut, snap.notesOut], leases: [snap.lease] });
		snap.light.letGo();
		leaveScene(snap.device, snap.scene);
	};

	const releaseRepairs = () => {
		for (const key of [...repairBySlot.keys()]) dropRepairSnapshot(key);
	};

	const release = () => {
		releaseUndo();
		releaseRepairs();
	};

	const opening = keepOpening('gpu-resident-photons', faults, async (gone) => {
		const device = await (options.device ?? openDevice)();
		return device && build(device, gone);
	});
	const kernels = () => opening.get();

	async function build(device: GpuDevice, gone: () => boolean): Promise<Kernels> {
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
			if (!gone()) return;
			faults.note('gpu-lost');
			releaseUndo();
			releaseRepairs();
		});
		device.addEventListener('uncapturederror', ({ error }) => {
			faults.note(`gpu-resident-error: ${error.message}`);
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
			const fault = faults.since();
			const own: {
				buffers: GpuBuffer[];
				shared: SharedTable[];
				lease: CapacityLease | null;
				device: GpuDevice | null;
			} = {
				device: null,
				buffers: [],
				shared: [],
				lease: null,
			};
			let state: {
				readonly held: Kernels;
				readonly places: PackedReceiverPlaces;
				readonly pages: PageTable;
				readonly leafIdsHash: string;
				readonly worldKey: string;
				readonly looksKey: string;
				readonly traced: TracedWorld;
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
				readonly tables: readonly (readonly [TableKind, TableWords])[];
				readonly launchBytes: number;
				readonly accumLeaf: GpuBuffer;
				readonly accumU: GpuBuffer;
				readonly metaOut: GpuBuffer;
				readonly notesOut: GpuBuffer;
				readonly asked: GpuBuffer;
				readonly uniform: GpuBuffer;
				readonly readbackMeta: GpuBuffer;
				readonly group: unknown;
				readonly leafBytes: number;
				readonly uBytes: number;
				readonly metaBytes: number;
				readonly notesBytes: number;
				readonly noteStride: number;
				kept: KeptScene | null;
				readonly metaSlotWords: number;
				readonly casterCount: number;
				readonly termMost: number;
				readonly replicates: number;
			} | null = null;

			const ready = (async (): Promise<boolean> => {
				const held = await kernels();
				if (done || !held) {
					status = { ...status, refused: fault() ?? 'no-gpu' };
					return false;
				}
				const t0 = performance.now();
				const world = await runSteps(packResidentWorldSteps(input), () => done);
				if (world === null || typeof world === 'string') {
					status = { ...status, refused: world ?? 'ended' };
					return false;
				}
				const { packed, places, pages, termMost, accepted, labels } = world;
				const { shading, aperture } = accepted[0]!;
				const { launch: combinedLaunch, uniforms: uniformsBase } = world;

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
				const noteStride = NOTED_ROOTS;
				const notesBytes = Math.max(16, input.replicates * noteStride * ROOT_NOTE_WORDS * 4);

				if (
					Math.max(
						packed.geometry.byteLength,
						world.materials.byteLength,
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
				const leafDomainBytes = Math.max(16, places.leafCount * 4);
				const totalGpuBytes =
					combinedLaunch.byteLength +
					askedBytes +
					uniformBytes +
					leafBytes +
					uBytes +
					metaBytes * 2 +
					notesBytes +
					leafDomainBytes;
				// Account for CPU working buffers alongside GPU allocations.
				const cpuWorkingBytes =
					places.table.byteLength + leafBytes + metaBytes + places.leafCount * (3 * 8 + 4);
				own.lease =
					capacity?.reserve(OWNER, { gpu: totalGpuBytes, cpu: cpuWorkingBytes }, 'job-scratch') ??
					null;
				own.device = device;
				if (capacity && !own.lease) {
					status = { ...status, refused: 'optical-budget' };
					return false;
				}

				const geometry = await holdTable(device, 'geometry', packed.geometry, capacity);
				if (typeof geometry !== 'string') own.shared.push(geometry);
				const materials = await holdTable(device, 'materials', world.materials, capacity);
				if (typeof materials !== 'string') own.shared.push(materials);
				const missing = [geometry, materials].find((table) => typeof table === 'string');
				if (missing || done) {
					status = { ...status, refused: done ? 'ended' : (missing as string) };
					return false;
				}
				const { buffer: geomBuf } = geometry as SharedTable;
				const { buffer: matBuf } = materials as SharedTable;
				const makeBuf = (size: number, usage: number, label?: string) => {
					const b = device.createBuffer({ size, usage, ...(label ? { label } : {}) });
					own.buffers.push(b);
					return b;
				};
				let launchBuf!: GpuBuffer;
				let askedBuf!: GpuBuffer;
				let uniformBuf!: GpuBuffer;
				let accumLeaf!: GpuBuffer;
				let accumU!: GpuBuffer;
				let metaOut!: GpuBuffer;
				let notesOut!: GpuBuffer;
				let readbackMeta!: GpuBuffer;

				const ok = await hasRoom(device, () => {
					const sceneUsage = USAGE.storage | USAGE.from | USAGE.to;
					launchBuf = makeBuf(combinedLaunch.byteLength, sceneUsage);
					device.queue.writeBuffer(launchBuf, 0, combinedLaunch);

					askedBuf = makeBuf(askedBytes, USAGE.storage | USAGE.to);
					uniformBuf = makeBuf(uniformBytes, USAGE.uniform | USAGE.to);
					const rw = USAGE.storage | USAGE.from | USAGE.to;
					accumLeaf = makeBuf(leafBytes, rw);
					accumU = makeBuf(uBytes, rw);
					metaOut = makeBuf(metaBytes, rw);
					notesOut = makeBuf(notesBytes, rw);
					readbackMeta = makeBuf(metaBytes, USAGE.read | USAGE.to, 'gpu-resident-photons:meta');
				}).catch(() => false);
				if (!ok || done) {
					if (!ok && !wasLeft(device)) capacity?.noteShortage();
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

				uniformsBase.set([casterCount, MAX_UNDECIDED, 0, metaSlotWords], 32);

				status = {
					...status,
					refused: null,
					packMs: performance.now() - t0,
					bytes: totalGpuBytes,
				};
				const spatialGrid = spatialNoteGridOf(aperture.bounds.min, aperture.bounds.max);
				const leafIdsHash = hashString128(places.leafIds.join('\0'));
				const worldKey = worldKeyOf(input.scene);
				const currentObjects = worldObjects(input.scene, shading);
				// How things look is no part of what the World is named by, and paths follow from it all the same.
				const looksKey = hashString128(
					JSON.stringify(Array.from(currentObjects, ([path, { is }]) => [path, is]).sort()),
				);
				state = {
					held,
					places,
					pages,
					leafIdsHash,
					worldKey,
					looksKey,
					traced: keptWorldLike(tracedWorldOf(worldKey, currentObjects, places)),
					objects: currentObjects,
					grid: spatialGrid,
					paths: packed.paths,
					labels,
					byId: new Map(accepted.map((c) => [c.source.sourceId, c])),
					sourceRowById: world.sourceRows,
					uniformsBase,
					geomBuf,
					matBuf,
					launchBuf,
					tables: [
						['geometry', packed.geometry],
						['materials', world.materials],
					],
					launchBytes: combinedLaunch.byteLength,
					accumLeaf,
					accumU,
					metaOut,
					notesOut,
					asked: askedBuf,
					uniform: uniformBuf,
					readbackMeta,
					group,
					leafBytes,
					uBytes,
					metaBytes,
					notesBytes,
					noteStride,
					kept: null,
					metaSlotWords,
					casterCount,
					termMost,
					replicates: input.replicates,
				};
				return true;
			})().finally(() => {
				// What came only after the session had ended has nobody else to give it back.
				if (done) for (const table of own.shared.splice(0)) table.release();
			});

			let endWaits!: (came: false) => void;
			const ending = new Promise<false>((resolve) => (endWaits = resolve));
			/** Whether `buffer` can be read; `false` once the session has ended, however busy the GPU is. */
			const readable = async (buffer: GpuBuffer, bytes: number): Promise<boolean> =>
				Promise.race([buffer.mapAsync(MAP_READ, 0, bytes).then(() => true), ending]);
			/** Traces that are still at it, which use what the session has until they notice that it ended. */
			let tracing = 0;
			let letGoOfAll: (() => void) | null = null;
			const end = () => {
				if (done) return;
				done = true;
				endWaits(false);
				const device = state?.held.device ?? own.device;
				const tables = own.shared.splice(0);
				const made = { buffers: [...own.buffers], leases: [own.lease] };
				const objects = state ? [state.group] : [];
				own.buffers.length = 0;
				own.lease = null;
				state = null;
				const all = () => {
					for (const table of tables) table.release();
					if (device) void letGo(device, { ...made, objects, hostGone: true });
					else made.leases[0]?.release();
				};
				if (tracing) letGoOfAll = all;
				else all();
			};

			/** Pages of a source that are being replaced, until its light is kept or given up. */
			type EditInHand = { edit: PageEdit | null; scoring: ScoringBuffers | null };
			const traceKept = async (
				{
					sourceId,
					replicates,
					rootsPerReplicate,
					firstOrdinal = 0,
					scored,
					stopped,
					clock = createSliceClock(),
				}: Parameters<NonNullable<ResidentPhotonSession['traceLight']>>[0],
				inHand: EditInHand,
			): Promise<ResidentPhotonLight | null> => {
				if (!(await ready) || !state || done || stopped()) return null;
				const ctx = state.byId.get(sourceId);
				const sourceRow = state.sourceRowById.get(sourceId);
				if (!ctx || sourceRow === undefined || replicates > state.replicates) return null;
				const t0 = performance.now();
				const {
					held,
					places,
					pages,
					leafIdsHash,
					worldKey,
					looksKey,
					traced,
					objects: currentObjects,
					grid: spatialGrid,
					uniformsBase,
					geomBuf,
					matBuf,
					launchBuf,
					tables,
					launchBytes,
					accumLeaf,
					accumU,
					notesOut,
					asked,
					uniform,
					readbackMeta,
					leafBytes,
					uBytes,
					metaBytes,
					metaSlotWords,
					casterCount,
					termMost,
					labels,
					paths,
				} = state;
				const { device, pipeline, layout, ops: everywhere } = held;

				const noted = rootsPerReplicate <= NOTED_ROOTS;
				const noteStride = noted ? rootsPerReplicate : 0;
				const notesBytes = replicates * noteStride * ROOT_NOTE_WORDS * 4;

				// 1 · Exact-key Undo cache check (0 GPU dispatches, 0 bulk maps, bitwise exact).
				const launchKey = pilotLaunchKeyOf(ctx, spatialGrid);
				const slotKey = `${sourceId}|r${replicates}|f${firstOrdinal}|n${rootsPerReplicate}`;
				const exactKey = hashString128(
					`${worldKey}|${looksKey}|${launchKey}|${leafIdsHash}|${slotKey}|${scored?.key ?? ''}`,
				);
				const undoList = undoBySlot.get(slotKey);
				if (undoList) {
					// A hash finds it. What it was traced in says whether it is the same.
					const hitIdx = undoList.findIndex(
						(entry) =>
							entry.exactKey === exactKey &&
							entry.launchKey === launchKey &&
							sameTracedWorld(entry.world, traced),
					);
					if (hitIdx >= 0) {
						const hit = undoList[hitIdx]!;
						if (hitIdx > 0) {
							undoList.splice(hitIdx, 1);
							undoList.unshift(hit);
						}
						status = { ...status, undoHits: status.undoHits + 1 };
						hit.light.kept.hold();
						return { ...hit.light, elapsedMs: performance.now() - t0 };
					}
				}

				// Of the source alone, so every prefix of it is counted in the same unit. The kernel
				// refuses a root beyond the bound, and this many roots within it still fit.
				if (!residentRootsFit(replicates * rootsPerReplicate)) {
					status = { ...status, refused: 'i64-range' };
					return null;
				}
				const most = computeConservativeSourceBound(ctx);
				const leafQ = residentQuantum(most);
				// The terms of a response are thousandths of the watts that they come from.
				const uQ = residentQuantum(most * (termMost || 1));
				const ledgerQ = residentQuantum(computeConservativeLedgerBound(ctx));
				const invLeafQ = 1 / leafQ;
				const invUQ = 1 / uQ;
				const invLedgerQ = 1 / ledgerQ;

				// Roots are counted by goal behind the meta, in a buffer of this call where there are goals.
				inHand.scoring = scored
					? await openScoring(device, capacity, scored, state.metaBytes, replicates)
					: null;
				if (done || !state) return null;
				const scoring = inHand.scoring;
				const metaOut = scoring?.meta ?? state.metaOut;
				const group = scoring
					? device.createBindGroup({
							layout,
							entries: [
								uniform,
								geomBuf,
								matBuf,
								launchBuf,
								asked,
								accumLeaf,
								accumU,
								metaOut,
								notesOut,
							].map((buffer, binding) => ({
								binding,
								resource: binding === 0 ? { buffer, size: 4 * RESIDENT_UNIFORM_WORDS } : { buffer },
							})),
						})
					: state.group;

				const undecidedList: { replicateIndex: number; ordinal: number }[] = [];
				const casterStats = new Map<
					string,
					{
						positiveRoots: number;
						absoluteTotal: number;
						maxAbsolute: number;
					}[]
				>();
				const aimedStats = new Map<
					string,
					{
						positiveRoots: number;
						absoluteTotal: number;
						maxAbsolute: number;
					}[]
				>();
				const mergeStat = (
					target: Map<
						string,
						{
							positiveRoots: number;
							absoluteTotal: number;
							maxAbsolute: number;
						}[]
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
				/** The same of every noted root, where a repair traced only some of them. */
				let notedPlacesByRep = slicePlacesByRep;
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
				const ops = everywhere.scope();
				const keeper: LightKeeper = {
					ops,
					capacity,
					replicates,
					cells: places.leafCount,
					leafQ,
					momentQ: uQ,
					ended: () => done || fault() !== null,
				};
				const fields = { leaf: accumLeaf, moment: accumU };
				const activeMetaBytes = replicates * metaSlotWords * 4;
				const prevSnap = repairBySlot.get(slotKey);
				const declined =
					!prevSnap || !noted
						? noted
							? 'not-kept'
							: 'prefix-too-long'
						: prevSnap.device !== device
							? 'another-device'
							: prevSnap.launchKey !== launchKey
								? 'launch-distribution'
								: prevSnap.labels !== labels.join('\n')
									? 'labels'
									: prevSnap.leafQ !== leafQ || prevSnap.uQ !== uQ || prevSnap.ledgerQ !== ledgerQ
										? 'quantum'
										: '';
				const decline = (why: string) => {
					status = {
						...status,
						repairDeclined: why,
						repairDeclines: [...status.repairDeclines, `${slotKey}: ${why}`].slice(-32),
					};
				};
				if (declined) decline(declined);
				if (prevSnap && declined === '') {
					prevSnap.inUse++;
					/** What was kept is taken apart to repair it: it serves once, whatever comes of it. */
					let taken = false;
					const { leafIds, pages: pagesThen } = prevSnap.scene;
					const step = pageStepOf(pagesThen, pages, () =>
						rowsNow(leafIds, places.leafIds, sameCell),
					);
					const casterNow = rowsNow(prevSnap.paths, paths);
					const named: GpuBuffer[] = [];
					const old: GpuBuffer[] = [];
					let oldLease: CapacityLease | null = null;
					let heldPlaces: SharedTable | null = null;
					let edit: PageEdit | null = null;
					const namedBytes = 16 + casterNow.byteLength;
					const namedLease =
						capacity?.reserve(OWNER, { gpu: namedBytes, cpu: namedBytes }, 'job-scratch') ?? null;
					try {
						const mayName = !capacity || namedLease !== null;
						const hasNamed =
							mayName &&
							hasRoom(device, () => {
								const size = Math.max(16, casterNow.byteLength);
								const buffer = device.createBuffer({ size, usage: USAGE.storage | USAGE.to });
								named.push(buffer);
								device.queue.writeBuffer(buffer, 0, casterNow);
							}).catch(() => false);
						const [casterNowBuf] = named;
						// Held by name: the filter asks it where the receivers of every note are.
						const leafTable = mayName
							? await holdTable(device, 'cell-places', step.places.words, capacity)
							: 'no-room';
						const leafNowBuf = typeof leafTable === 'string' ? null : leafTable.buffer;
						if (typeof leafTable !== 'string') heldPlaces = leafTable;
						const [maskLo, maskHi] = changedObjectsNote(
							prevSnap.objects,
							currentObjects,
							spatialGrid,
						);
						type Part = {
							readonly r: number;
							readonly slice: number;
							readonly firstOrd: number;
							readonly count: number;
							readonly built: ReturnType<typeof askPaths>;
							dirty: Uint32Array;
						};
						const parts: Part[] = [];
						let totalAskAll = 0;
						let totalDirtyAll = 0;
						for (let r = 0; r < replicates; r++)
							for (
								let from = 0, slice = 0;
								from < rootsPerReplicate;
								from += SLICE_ROOTS, slice++
							) {
								const firstOrd = firstOrdinal + from;
								const count = Math.min(SLICE_ROOTS, rootsPerReplicate - from);
								const built = askPaths(
									ctx,
									{ sourceId, replicateId: `r${r}`, firstOrdinal: firstOrd, count },
									sourceRow,
								);
								parts.push({ r, slice, firstOrd, count, built, dirty: new Uint32Array(0) });
							}
						const noteAt = (part: Part) => part.r * noteStride + part.slice * SLICE_ROOTS;
						const found = await Promise.all(
							(leafNowBuf ? parts : []).map((part) => {
								const asks = part.built.asked.length / 4;
								totalAskAll += asks;
								return ops.filterDirtyNotes(
									prevSnap.notesOut,
									asks,
									maskLo,
									maskHi,
									asks,
									noteAt(part),
									leafNowBuf,
									leafIds.length,
								);
							}),
						);
						const namedRoom = (await hasNamed) && leafNowBuf !== null;
						if (stopped() || done) return null;
						let filterOk = namedRoom;
						if (!namedRoom) decline('no-room');
						for (const [i, part] of (namedRoom ? parts : []).entries()) {
							const filtered = found[i];
							if (!filtered || filtered.totalDirty !== filtered.indices.length) {
								filterOk = false;
								decline(filtered ? 'dirty-list' : 'dirty-search');
								break;
							}
							part.dirty = filtered.indices;
							totalDirtyAll += filtered.indices.length;
						}
						const few = totalDirtyAll <= Math.floor(totalAskAll * repairShare);
						if (filterOk && !few) decline(`dirty:${totalDirtyAll}/${totalAskAll}`);
						let [oldLeaf, oldU]: GpuBuffer[] = [];
						let spread = false;
						let repairRoom: {
							uniforms: GpuBuffer;
							asked: GpuBuffer;
							notes: GpuBuffer;
						} | null = null;
						if (filterOk && totalAskAll > 0 && few) {
							// What the old roots take away is gathered apart from the light that was kept.
							const againBytes = [
								REPAIR_PARTS * UNIFORM_STRIDE,
								Math.max(16, 16 * totalDirtyAll),
								Math.max(32, 4 * ROOT_NOTE_WORDS * totalDirtyAll),
							] as const;
							const size =
								prevSnap.leafBytes +
								prevSnap.uBytes +
								againBytes.reduce((sum, own) => sum + own, 0);
							oldLease = capacity?.reserve(OWNER, { gpu: size, cpu: 0 }, 'job-scratch') ?? null;
							spread =
								(!capacity || oldLease !== null) &&
								(await hasRoom(device, () => {
									for (const size of [prevSnap.leafBytes, prevSnap.uBytes])
										old.push(device.createBuffer({ size, usage: USAGE.storage | USAGE.to }));
									const [uniforms, roots, notes] = againBytes;
									repairRoom = {
										uniforms: device.createBuffer({
											size: uniforms,
											usage: USAGE.uniform | USAGE.to,
										}),
										asked: device.createBuffer({ size: roots, usage: USAGE.storage | USAGE.to }),
										notes: device.createBuffer({ size: notes, usage: USAGE.storage }),
									};
									old.push(...Object.values(repairRoom));
								}).catch(() => false));
							[oldLeaf, oldU] = old;
							if (spread)
								edit = await openPageEdit(
									keeper,
									prevSnap.light,
									{ before: pagesThen, step },
									{ leaf: oldLeaf!, moment: oldU! },
									(outcome) => {
										status = {
											...status,
											pagesKept: status.pagesKept + outcome.pages - outcome.replaced,
											pagesReplaced: status.pagesReplaced + outcome.replaced,
											keptLightBytes: status.keptLightBytes + outcome.sharedBytes,
											newLightBytes: status.newLightBytes + outcome.newBytes,
											wholeRepacks: status.wholeRepacks + Number(outcome.sharedBytes === 0),
										};
									},
								);
							spread &&= edit !== null;
							if (stopped() || done) return null;
							if (!spread) decline('no-room');
						}
						if (spread) {
							let repairOk = true;
							taken = true;
							const again = repairRoom!;
							const oldGroup = device.createBindGroup({
								layout,
								entries: [
									{
										binding: 0,
										resource: { buffer: again.uniforms, size: 4 * RESIDENT_UNIFORM_WORDS },
									},
									{ binding: 1, resource: { buffer: prevSnap.scene.geomBuf } },
									{ binding: 2, resource: { buffer: prevSnap.scene.matBuf } },
									{ binding: 3, resource: { buffer: prevSnap.scene.launchBuf } },
									{ binding: 4, resource: { buffer: again.asked } },
									{ binding: 5, resource: { buffer: oldLeaf! } },
									{ binding: 6, resource: { buffer: oldU! } },
									{ binding: 7, resource: { buffer: prevSnap.metaOut } },
									{ binding: 8, resource: { buffer: prevSnap.notesOut } },
								],
							});
							const newGroup = device.createBindGroup({
								layout,
								entries: [
									{
										binding: 0,
										resource: { buffer: again.uniforms, size: 4 * RESIDENT_UNIFORM_WORDS },
									},
									...[
										geomBuf,
										matBuf,
										launchBuf,
										again.asked,
										accumLeaf,
										accumU,
										metaOut,
										again.notes,
									].map((buffer, k) => ({ binding: k + 1, resource: { buffer } })),
								],
							});
							/**
							 * Traces the dirty roots of all parts, as the World that `row` belongs to names their
							 * source. Many small parts go in one submission: each would else wait for a frame.
							 */
							const traceAgain = async (
								bound: unknown,
								row: number,
								base: Uint32Array,
								sign: 1 | -1,
							): Promise<boolean> => {
								const roots = new Uint32Array(4 * totalDirtyAll);
								let at = 0;
								for (const { built, dirty } of parts)
									for (const i of dirty) {
										roots.set(built.asked.subarray(4 * i, 4 * i + 3), at);
										roots[at + 3] = row;
										at += 4;
									}
								device.queue.writeBuffer(again.asked, 0, roots);
								const words = new Uint32Array((REPAIR_PARTS * UNIFORM_STRIDE) / 4);
								const floats = new Float32Array(words.buffer);
								const pieces: number[] = [];
								let units = 0;
								const flush = async () => {
									if (pieces.length === 0) return;
									device.queue.writeBuffer(again.uniforms, 0, words);
									const enc = device.createCommandEncoder();
									const pass = enc.beginComputePass();
									pass.setPipeline(pipeline);
									for (const [k, piece] of pieces.entries()) {
										pass.setBindGroup(0, bound, [k * UNIFORM_STRIDE]);
										pass.dispatchWorkgroups(...groupsOf(piece, device));
									}
									pass.end();
									const submitted = units;
									pieces.length = units = 0;
									await pacer.submit(enc.finish(), submitted);
								};
								let from = 0;
								for (const { r, slice, dirty } of parts) {
									for (let first = 0; first < dirty.length; ) {
										if (stopped() || done || fault()) return false;
										const fits = 64 * Math.max(1, Math.round(pace.units / 64));
										if (units >= fits || pieces.length === REPAIR_PARTS) await flush();
										// Whole workgroups, but for what ends its part.
										const space = 64 * Math.ceil((fits - units) / 64);
										const piece = Math.min(space, dirty.length - first);
										const o = (pieces.length * UNIFORM_STRIDE) / 4;
										words.set(base, o);
										words[o + 8] = first;
										words[o + 9] = piece;
										words[o + 10] = r;
										words[o + 34] = sign > 0 ? slice : 0;
										// What was noted of the old roots stays until the new ones have theirs.
										words[o + 36] = sign > 0 ? from : 0;
										words[o + 37] = sign > 0 ? dirty.length : 0;
										words[o + 38] = from;
										floats.set([leafQ, uQ, ledgerQ, sign], o + 16);
										// What notes can name is counted from them, once they are all in place.
										if (sign > 0) scoring?.words(words, o, false);
										pieces.push(piece);
										units += piece;
										first += piece;
									}
									from += dirty.length;
								}
								await flush();
								return true;
							};
							notedPlacesByRep = [];
							try {
								for (const part of parts) {
									if (stopped() || done || fault()) return null;
									const { r, built, dirty } = part;
									(notedPlacesByRep[r] ??= []).push({
										firstOrd: part.firstOrd,
										places: built.places,
									});
									// Map Pass B compacted dirty indices back to original root ordinals!
									const dirtyPlaces = new Uint32Array(dirty.length);
									for (let i = 0; i < dirty.length; i++) {
										dirtyPlaces[i] = built.places[dirty[i]!]!;
									}
									(slicePlacesByRep[r] ??= []).push({
										firstOrd: part.firstOrd,
										places: dirtyPlaces,
									});
									ledgerAcc.missed += part.count - built.places.length;
								}
								// Pass A takes away what the old roots left, as the exact integers that they were.
								if (!(await traceAgain(oldGroup, prevSnap.sourceRow, prevSnap.uniformsBase, -1)))
									return null;
								if (stopped() || done || fault()) return null;
								// What was noted moves to where its receivers and casters are in this World.
								{
									const enc = device.createCommandEncoder();
									enc.clearBuffer(accumLeaf, 0, leafBytes);
									enc.clearBuffer(accumU, 0, uBytes);
									enc.clearBuffer(metaOut, 0, metaBytes);
									enc.copyBufferToBuffer(prevSnap.notesOut, 0, notesOut, 0, notesBytes);
									for (let r = 0; r < replicates; r++) {
										const [src, dst] = [r * prevSnap.metaSlotWords * 4, r * metaSlotWords * 4];
										enc.copyBufferToBuffer(
											prevSnap.metaOut,
											src,
											metaOut,
											dst,
											META_CASTER_BASE * 4,
										);
										// Every root that was undecided is traced again, and named again if it still is.
										enc.clearBuffer(metaOut, dst + META_UNDECIDED_OFFSET * 4, 4);
									}
									device.queue.submit([enc.finish()]);
								}
								const [castersThen, castersNow] = [prevSnap.paths.length, casterCount];
								repairOk = await ops.carry({
									moves: [
										// Those that light met, then those that it was aimed at.
										...[0, 1].map((half) => ({
											from: prevSnap.metaOut,
											to: metaOut,
											rowNow: casterNowBuf!,
											rows: castersNow,
											blocks: replicates,
											words: META_CASTER_STRIDE,
											srcRows: castersThen,
											srcBase: META_CASTER_BASE + half * META_CASTER_STRIDE * castersThen,
											srcStride: prevSnap.metaSlotWords,
											dstBase: META_CASTER_BASE + half * META_CASTER_STRIDE * castersNow,
											dstStride: metaSlotWords,
											// The brightest root is looked for again.
											loose: 1,
										})),
									],
									lost: { buffer: metaOut, offset: 4 * META_LOST_OFFSET },
									notes: notesOut,
									noteCount: replicates * noteStride,
									leafNow: leafNowBuf!,
									leafCount: leafIds.length,
									casterNow: casterNowBuf!,
									casterCount: castersThen,
								});
								// Pass B adds what the new ones bring, and notes what they met.
								if (repairOk) {
									scoring?.clearCounts();
									if (!(await traceAgain(newGroup, sourceRow, uniformsBase, 1))) return null;
									const at = new Uint32Array(totalDirtyAll);
									let from = 0;
									for (const part of parts) {
										for (const [i, root] of part.dirty.entries())
											at[from + i] = noteAt(part) + root;
										from += part.dirty.length;
									}
									repairOk = await ops.scatterNotes({
										srcNotesBuf: again.notes,
										dstNotesBuf: notesOut,
										dirtyIndices: at,
										dstOffset: 0,
									});
								}
							} finally {
								releaseGpuObject(device, oldGroup);
								releaseGpuObject(device, newGroup);
							}
							if (stopped() || done) return null;
							// Only the pages that the edit changed get their light written.
							repairOk &&= await edit!.replace(fields, {
								buffer: metaOut,
								word: META_LOST_OFFSET,
							});
							repairOk &&= await ops.recastMaxima({
								notes: notesOut,
								meta: metaOut,
								notesPerReplicate: noteStride,
								replicates,
								casterCount,
								metaStride: metaSlotWords,
								casterBase: META_CASTER_BASE,
							});

							// What was repaired is taken only when nothing in it overflowed; else all is traced afresh.
							const sure = ops.sure();
							if (repairOk && !stopped() && !done && !fault()) {
								const checkEnc = device.createCommandEncoder();
								checkEnc.copyBufferToBuffer(metaOut, 0, readbackMeta, 0, activeMetaBytes);
								device.queue.submit([checkEnc.finish()]);
								try {
									if (!(await readable(readbackMeta, activeMetaBytes))) return null;
									const checkedMeta = new Uint32Array(
										readbackMeta.getMappedRange(0, activeMetaBytes),
									).slice();
									readbackMeta.unmap();
									for (let r = 0; r < replicates; r++) {
										const mBase = r * metaSlotWords;
										if (
											checkedMeta[mBase + META_LEDGER_WORDS + 8]! > 0 ||
											checkedMeta[mBase + META_LOST_OFFSET]! > 0 ||
											checkedMeta[mBase + META_LEDGER_WORDS + 6]! > MAX_UNDECIDED
										) {
											repairOk = false;
											break;
										}
									}
									repairOk &&= await sure;
									if (repairOk) preReadMeta = checkedMeta;
								} catch {
									repairOk = false;
								}
							}

							if (repairOk) {
								usedGpuRepair = true;
								inHand.edit = edit;
								edit = null;
								status = {
									...status,
									repairDeclined: null,
									repairHits: status.repairHits + 1,
									repairRootsReused: status.repairRootsReused + (totalAskAll - totalDirtyAll),
									repairRootsRetraced: status.repairRootsRetraced + totalDirtyAll,
								};
							} else {
								// Fail closed cleanly: reset state and fall through to exact fresh trace!
								decline('repair-failed');
								slicePlacesByRep.length = 0;
								notedPlacesByRep = slicePlacesByRep;
								ledgerAcc.missed = 0;
								preReadMeta = null;
							}
						}
					} finally {
						prevSnap.inUse = Math.max(0, prevSnap.inUse - 1);
						if (taken) dropRepairSnapshot(slotKey);
						edit?.release();
						heldPlaces?.release();
						void letGo(device, { buffers: [...named, ...old], leases: [namedLease, oldLease] });
					}
				}

				if (stopped() || done || fault()) return null;
				if (!usedGpuRepair) {
					// Clear resident accumulators ONCE before fresh tracing of all replicates of this source!
					const enc = device.createCommandEncoder();
					enc.clearBuffer(accumLeaf, 0, leafBytes);
					enc.clearBuffer(accumU, 0, uBytes);
					enc.clearBuffer(metaOut, 0, metaBytes);
					if (noted) enc.clearBuffer(notesOut, 0, notesBytes);
					device.queue.submit([enc.finish()]);
					// A repair that was given up has counted some.
					scoring?.clearCounts();
				}

				for (let r = 0; !usedGpuRepair && r < replicates; r++) {
					if (stopped() || done || fault()) return null;
					const replicateId = `r${r}`;
					const startOrd = firstOrdinal;
					const slicePlaces: { firstOrd: number; places: Uint32Array }[] = [];
					slicePlacesByRep.push(slicePlaces);
					for (
						let firstOrd = startOrd, sliceIdx = 0;
						firstOrd < startOrd + rootsPerReplicate;
						firstOrd += SLICE_ROOTS, sliceIdx++
					) {
						if (stopped() || done || fault()) return null;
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
							if (stopped() || done || fault()) return null;
							const fits = 64 * Math.max(1, Math.round(pace.units / 64));
							const piece = Math.min(fits, totalAsk - first);
							const words = uniformsBase.slice();
							words[8] = first;
							words[9] = piece;
							words[10] = r;
							words[34] = sliceIdx;
							words[36] = r * noteStride + sliceIdx * SLICE_ROOTS;
							words[37] = noteStride;
							const wf = new Float32Array(words.buffer);
							wf[16] = leafQ;
							wf[17] = uQ;
							wf[18] = ledgerQ;
							wf[19] = 1;
							scoring?.words(words, 0, true);
							device.queue.writeBuffer(uniform, 0, words);
							const enc = device.createCommandEncoder();
							const pass = enc.beginComputePass();
							pass.setPipeline(pipeline);
							pass.setBindGroup(0, group, [0]);
							pass.dispatchWorkgroups(...groupsOf(piece, device));
							pass.end();
							first += piece;
							await pacer.submit(enc.finish(), piece);
						}
						if (built.places.length < count) {
							ledgerAcc.missed += count - built.places.length;
						}
					}
				}

				if (stopped() || done || fault()) return null;

				// Compact GPU readback: map `metaOut` first, run CPU fallback for any tiny undecided roots,
				// fold undecided + optional planar deltas via GPU `addSparseI64`, then run GPU `reduceLeafStats`
				let metaAll!: Uint32Array;
				try {
					if (preReadMeta) {
						metaAll = preReadMeta;
					} else {
						const finalEnc = device.createCommandEncoder();
						finalEnc.copyBufferToBuffer(metaOut, 0, readbackMeta, 0, activeMetaBytes);
						device.queue.submit([finalEnc.finish()]);
						if (!(await readable(readbackMeta, activeMetaBytes))) return null;
						metaAll = new Uint32Array(readbackMeta.getMappedRange(0, activeMetaBytes)).slice();
						readbackMeta.unmap();
					}
				} catch (error) {
					status = { ...status, refused: `readback:${String(error).slice(0, 120)}` };
					end();
					return null;
				}
				if (done || fault()) return null;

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
				// The GPU names them as it comes to them.
				undecidedList.sort((a, b) => a.replicateIndex - b.replicateIndex || a.ordinal - b.ordinal);
				status = {
					...status,
					undecidedRoots: status.undecidedRoots + undecidedList.length,
				};

				const keepForRepair = async (light: KeptLight): Promise<void> => {
					const own = activeMetaBytes + notesBytes;
					const sceneBytes = launchBytes;
					const sceneHostBytes = pageTableBytes(pages) + 8 * places.leafCount;
					const room = (scene: KeptScene | null) => own + light.bytes + (scene ? 0 : sceneBytes);
					dropRepairSnapshot(slotKey);
					const most = mostRepairBytes();
					if (own + light.bytes + sceneBytes > most) return;
					let scene = state!.kept && state!.kept.readers > 0 ? state!.kept : null;
					while (repairGpuTotal + room(scene) > most && repairBySlot.size > 0) {
						dropRepairSnapshot(repairBySlot.keys().next().value!);
						if (scene && scene.readers === 0) scene = null;
					}
					// Held from here on, so that nobody else lets go of it.
					if (scene) scene.readers++;
					const lease = capacity?.reserve(OWNER, { gpu: own, cpu: 0 }, 'reproducible-cache', 1200);
					const sceneLease = scene
						? null
						: capacity?.reserve(
								OWNER,
								{ gpu: sceneBytes, cpu: sceneHostBytes },
								'reproducible-cache',
								1200,
							);
					const made: GpuBuffer[] = [];
					const make = (size: number) => {
						const usage = USAGE.storage | USAGE.from | USAGE.to;
						const buffer = device.createBuffer({ size: Math.max(16, size), usage });
						made.push(buffer);
						return buffer;
					};
					let sMeta!: GpuBuffer;
					let sNotes!: GpuBuffer;
					let fresh: GpuBuffer | null = null;
					// The World itself is held as it is, not copied.
					const shared: SharedTable[] = [];
					if (!scene)
						for (const [kind, words] of tables) {
							const table = await holdTable(device, kind, words, capacity);
							if (typeof table !== 'string') shared.push(table);
						}
					const stands =
						(!capacity || (!!lease && (scene !== null || !!sceneLease))) &&
						(scene !== null || shared.length === tables.length) &&
						(await hasRoom(device, () => {
							sMeta = make(activeMetaBytes);
							sNotes = make(notesBytes);
							if (!scene) fresh = make(launchBytes);
						}).catch(() => false));
					if (!stands || done) {
						void letGo(device, { buffers: made, leases: [lease ?? null, sceneLease ?? null] });
						for (const table of shared) table.release();
						if (scene) leaveScene(device, scene);
						return;
					}
					const enc = device.createCommandEncoder();
					enc.copyBufferToBuffer(metaOut, 0, sMeta, 0, activeMetaBytes);
					enc.copyBufferToBuffer(notesOut, 0, sNotes, 0, notesBytes);
					if (!scene) {
						const sLaunch = fresh as unknown as GpuBuffer;
						enc.copyBufferToBuffer(launchBuf, 0, sLaunch, 0, launchBytes);
						scene = {
							shared,
							geomBuf: shared[0]!.buffer,
							matBuf: shared[1]!.buffer,
							launchBuf: sLaunch,
							lease: sceneLease ?? null,
							bytes: sceneBytes,
							leafIds: places.leafIds,
							pages,
							readers: 1,
						};
						state!.kept = scene;
						repairGpuTotal += sceneBytes;
					}
					device.queue.submit([enc.finish()]);
					const cacheId = `${OWNER}:repair:${++repairSerial}`;
					light.hold();
					const entry: RepairSnapshot = {
						slotKey,
						device,
						launchKey,
						sourceRow,
						labels: labels.join('\n'),
						paths,
						noteStride,
						metaSlotWords,
						leafQ,
						uQ,
						ledgerQ,
						objects: currentObjects,
						grid: spatialGrid,
						uniformsBase: uniformsBase.slice(),
						scene,
						light,
						metaOut: sMeta,
						notesOut: sNotes,
						leafBytes,
						uBytes,
						metaBytes: activeMetaBytes,
						notesBytes,
						gpuBytes: own + light.bytes,
						lease: lease ?? null,
						cacheId,
						inUse: 0,
					};
					repairBySlot.set(slotKey, entry);
					repairGpuTotal += own + light.bytes;
					registerRepairSnapshot(entry, own);
				};

				// Kept for a repair: only what the GPU itself settled. Roots that the CPU is about to finish are
				// traced again each time, so nothing of theirs is ever taken away.
				const kept =
					done || fault()
						? null
						: await (inHand.edit ? inHand.edit.keep(fields) : keepWhole(keeper, fields));
				if (!kept) {
					status = { ...status, refused: status.refused ?? 'light-room' };
					return null;
				}
				let handed = false;
				let read: Awaited<ReturnType<typeof readScored>> = null;
				try {
					if (noted) await keepForRepair(kept);

					// Exact CPU fallback for the tiny `undecidedList` (including non-separable U-leaves),
					// folded back into GPU-resident `accumLeaf` via exact telescoping i64 `addSparseI64`!
					const undecidedDeposits: KeptDeposit[] = [];
					const undecidedLabels = new Set<string>();
					const leafIndexById = new Map(places.leafIds.map((id, i) => [id, i]));
					const loose: number[] = [];
					/** The place of each loose root among the notes of its replicate. */
					const loosePlaces: number[] = [];
					const notePlaceOf = (replicate: number, ordinal: number): number => {
						const slice = Math.floor((ordinal - firstOrdinal) / SLICE_ROOTS);
						const own = notedPlacesByRep[replicate]?.[slice];
						const at = own ? own.places.indexOf(ordinal - own.firstOrd) : -1;
						// A place that no note has: whoever asks for every root finds this one missing.
						return at < 0 ? NO_PLACE : slice * SLICE_ROOTS + at;
					};
					const undecidedLeafDeltas: {
						readonly rep: number;
						readonly randomizationId: string;
						readonly ordinal: number;
						readonly leafIndices: number[];
						readonly values: [number[], number[], number[]];
					}[] = [];
					const planSpec = ctx.plan.getSpec();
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
									// Its light alone: an undo hands it to a World of another name.
									undecidedDeposits.push({
										leafId: deposit.leafId,
										sourceId: deposit.sourceId,
										payload: deposit.payload,
										incomingDirection: deposit.incomingDirection,
										address: { shadingNormal: deposit.address.shadingNormal },
									});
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
								// Who counts later has to see that a root was finished, also one that lit nothing.
								if (depLeafIdx.length > 0 || !scored) {
									addLoose(loose, replicateIndex, depLeafIdx, depVals);
									loosePlaces.push(notePlaceOf(replicateIndex, ordinal));
								}
								if (depLeafIdx.length > 0) {
									undecidedLeafDeltas.push({
										rep: replicateIndex,
										randomizationId: launchKey,
										ordinal,
										leafIndices: depLeafIdx,
										values: depVals,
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
					let settledRoots: Uint32Array | null = null;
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
									uniformU: undecidedRoundingUniform(
										entry.randomizationId,
										sourceId,
										entry.rep,
										entry.ordinal,
										lane,
									),
									sign: 1,
								});
								if (packed.length > 0) {
									chunks.push(packed);
									totalWords += packed.length;
								}
							}
						}
						if (totalWords > 0) {
							settledRoots = new Uint32Array(totalWords);
							let off = 0;
							for (const c of chunks) {
								settledRoots.set(c, off);
								off += c.length;
							}
						}
					}
					status = {
						...status,
						rootsTraced: status.rootsTraced + replicates * rootsPerReplicate,
						mapCount: status.mapCount + 1,
						mappedBytes: status.mappedBytes + activeMetaBytes,
					};
					const labelList = labels.filter(
						(name, bit) => name !== '' && ((ledgerAcc.labelBits >>> bit) & 1) !== 0,
					);
					const totalRoots = replicates * rootsPerReplicate;
					// The kernel counted every root only where it knew the goals and traced them all.
					const wantsNotes = noted && (!scoring || usedGpuRepair);
					read = await readScored({
						device,
						capacity,
						scoring: scoring ? { buffers: scoring, table: scored! } : null,
						notes: wantsNotes ? { from: notesOut, bytes: notesBytes } : null,
						replicates,
						ended: () => stopped() || done || Boolean(fault()),
					});
					if (!read) return null;
					// Who counts by goals is not always here before the first roots are. What was lit must not
					// depend on it, so the few roots that lit more cells than a note names are looked up.
					if (!scoring && read.found.notes) {
						const { notes } = read.found;
						const lookUp = function* (): Generator<void, void> {
							const bindings = new Map<number, ReturnType<typeof validateForwardProducerBinding>>();
							for (const { replicate, at } of unnamedNotes(notes, noteStride, replicates)) {
								yield;
								const slice = notedPlacesByRep[replicate]?.[Math.floor(at / SLICE_ROOTS)];
								const place = slice?.places[at % SLICE_ROOTS];
								if (!slice || place === undefined) continue;
								const repId = `r${replicate}`;
								const binding =
									bindings.get(replicate) ??
									validateForwardProducerBinding(ctx, repId, firstOrdinal, rootsPerReplicate);
								bindings.set(replicate, binding);
								if (!binding.ok) continue;
								const res = traceForwardRoot(ctx, repId, slice.firstOrd + place, binding);
								// One that the CPU cannot finish stays uncounted: too low, never too high.
								if (res.stats.unresolvedReason !== null) continue;
								const cells: number[] = [];
								const light: [number[], number[], number[]] = [[], [], []];
								for (const { leafId, payload } of res.closedRoot?.deposits ?? []) {
									const cell = leafIndexById.get(leafId);
									if (payload.kind !== 'spectral-bundle' || cell === undefined) continue;
									cells.push(cell);
									for (const [lane, value] of projectSpectralBundle(payload).entries())
										light[lane]!.push(value);
								}
								addLoose(loose, replicate, cells, light);
								loosePlaces.push(at);
							}
						};
						clock.beginUnit();
						const looked = await runCooperativeSteps(lookUp(), clock, () => stopped() || done);
						clock.endUnit();
						if (!looked) return null;
					}
					const light: Omit<ResidentPhotonLight, 'elapsedMs'> = {
						sourceId,
						rootsPerReplicate,
						kept,
						settled: settledRoots,
						scored: {
							...read.found,
							stride: noteStride,
							loose: Uint32Array.from(loose),
							cellIds: places.leafIds,
							of: {
								sourceId,
								firstOrdinal,
								count: rootsPerReplicate,
								replicates: Array.from({ length: replicates }, (_, r) => r),
								loose: Uint32Array.from(loosePlaces),
								asked: read.found.notes && {
									slice: SLICE_ROOTS,
									roots: Uint32Array.from(
										notedPlacesByRep.flatMap((own) => own.map(({ places }) => places.length)),
									),
								},
							},
						},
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
						mirror: mirrorBy({ device, ops, places: traced.places, replicates }),
					};
					rememberLight(slotKey, { exactKey, launchKey, world: traced }, light);
					handed = true;
					return { ...light, elapsedMs: performance.now() - t0 };
				} finally {
					read?.release();
					if (!handed) kept.letGo();
				}
			};

			const session: ResidentPhotonSession = {
				ready,
				accepts: (sourceId) => Boolean(state?.sourceRowById.has(sourceId)),
				async traceSource(input) {
					const light = await session.traceLight!(input);
					if (!light) return null;
					try {
						return await light.mirror(input.stopped);
					} finally {
						light.kept.letGo();
					}
				},
				async traceLight(input) {
					const held: EditInHand = { edit: null, scoring: null };
					tracing++;
					try {
						return await traceKept(input, held);
					} finally {
						held.edit?.release();
						held.scoring?.release();
						if (--tracing === 0) {
							letGoOfAll?.();
							letGoOfAll = null;
						}
					}
				},
				end,
			};
			return session;
		},
	};

	/**
	 * How light is brought here later on. Made apart from the trace, so that light which is kept keeps
	 * nothing else of the trace alive.
	 */
	function mirrorBy(
		by: Pick<Parameters<typeof mirrorOf>[0], 'device' | 'ops' | 'places' | 'replicates'>,
	): ResidentPhotonLight['mirror'] {
		return function (this: Omit<ResidentPhotonLight, 'elapsedMs'>, stopped = () => false) {
			return mirrorOf({ ...by, light: this, stopped });
		};
	}

	/** Brings what photons left to the CPU, for whoever cannot read it where it is. */
	async function mirrorOf({
		device,
		ops: everywhere,
		light,
		places,
		replicates,
		stopped,
	}: {
		readonly device: GpuDevice;
		readonly ops: ResidentFieldGpuOps;
		readonly light: Omit<ResidentPhotonLight, 'elapsedMs'>;
		readonly places: MirrorPlaces;
		readonly replicates: number;
		readonly stopped: () => boolean;
	}): Promise<ResidentPhotonSourceResult | null> {
		const t0 = performance.now();
		const ops = everywhere.scope();
		const { sourceId, rootsPerReplicate, kept, settled: folded } = light;
		const { leafQ, momentQ: uQ } = kept;
		const invLeafQ = 1 / leafQ;
		const invUQ = 1 / uQ;
		const momentScale = [invUQ, invUQ, invUQ, invLeafQ];
		const domainCount = places.domainKeys.length;
		const sizes = [
			replicates * places.leafCount * 24,
			places.leafCount * 320,
			Math.max(4, places.leafDomainIndex.length * 4),
		].map((size) => Math.max(16, size));
		const gpu = sizes.reduce((sum, size) => sum + size, 0);
		const lease = capacity?.reserve(OWNER, { gpu, cpu: 0 }, 'job-scratch') ?? null;
		if (capacity && !lease) return null;
		const made: GpuBuffer[] = [];
		kept.hold();
		let gpuDomainTotals: Float64Array | null = null;
		let compactLeaves: Awaited<ReturnType<ResidentFieldGpuOps['compactLitLeaves']>> = null;
		let compactU: Awaited<ReturnType<ResidentFieldGpuOps['compactLitU']>> = null;
		try {
			const usage = USAGE.storage | USAGE.from | USAGE.to;
			const room = await hasRoom(device, () => {
				for (const size of sizes) made.push(device.createBuffer({ size, usage }));
			});
			if (!room) return null;
			const [accumLeaf, accumU, leafDomain] = made as [GpuBuffer, GpuBuffer, GpuBuffer];
			device.queue.writeBuffer(leafDomain, 0, places.leafDomainIndex);
			const placed = await ops.unpackLight(kept, {
				leaf: accumLeaf,
				moment: accumU,
			});
			if (!placed || !(await ops.sure())) return null;
			if (folded && !(await ops.addSparseI64(accumLeaf, replicates * places.leafCount * 3, folded)))
				return null;
			[gpuDomainTotals, compactLeaves, compactU] = await Promise.all([
				ops.reduceDomains({
					accumLeaf,
					leafDomain,
					leafCount: places.leafCount,
					replicates,
					domainCount,
					quantum: leafQ,
					rootsPerReplicate,
				}),
				ops.compactLitLeaves(accumLeaf, replicates, places.leafCount),
				ops.compactLitU(accumU, places.leafCount, invUQ),
			]);
		} catch (error) {
			status = { ...status, refused: `readback:${String(error).slice(0, 120)}` };
			return null;
		} finally {
			kept.letGo();
			void letGo(device, { buffers: made, leases: [lease] });
		}
		if (stopped() || !compactLeaves || !compactU) return null;
		const domMapBytes = gpuDomainTotals ? Math.max(1, replicates * domainCount * 3) * 8 : 0;
		const totalMapped = domMapBytes + compactLeaves.mappedBytes + compactU.mappedBytes;
		status = {
			...status,
			mapCount: status.mapCount + (gpuDomainTotals ? 3 : 2),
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
				if (!gpuDomainTotals) {
					const di = (rep * domainCount + places.leafDomainIndex[li]!) * 3;
					domRepTotals[di]! += sr * invRootsPerRep;
					domRepTotals[di + 1]! += sg * invRootsPerRep;
					domRepTotals[di + 2]! += sb * invRootsPerRep;
				}
			}

			// In one order, whichever the GPU found the cells in: the same roots give the same bits.
			for (let i = 0; i < sums.length; i++)
				if (sums[i] !== 0) meanExtensive[i % stride]! += sums[i]! * invRootsPerRep * invReps;

			yield;
			// Decode exact 64-bit signed integer U-moments + GPU-converted f32 spectral bands!
			const totalRoots = replicates * rootsPerReplicate;
			const { litIndices: litLeafIndices, uWords } = compactU!;
			const uFloats = new Float32Array(uWords.buffer, uWords.byteOffset, uWords.length);
			const uMomValues = new Float64Array(litLeafIndices.length * 4);
			const uBandValues = new Float32Array(litLeafIndices.length * U_BAND_STRIDE);
			const rows = Uint32Array.from(litLeafIndices.keys()).sort(
				(a, b) => litLeafIndices[a]! - litLeafIndices[b]!,
			);
			for (let k = 0; k < rows.length; k++) {
				const base = rows[k]! * 44;
				for (let m = 0; m < 4; m++) {
					uMomValues[k * 4 + m] =
						limbsToSigned(uWords[base + 2 * m]!, uWords[base + 2 * m + 1]!) * momentScale[m]!;
				}
				uBandValues.set(uFloats.subarray(base + 8, base + 8 + U_BAND_STRIDE), k * U_BAND_STRIDE);
			}

			yield;
			const domainMoments = new Map<string, JointMoment>();
			const joint = new Float64Array(replicates * 3);
			for (let di = 0; di < domainCount; di++) {
				const perReplicate = new Float64Array(replicates * 3);
				for (let r = 0; r < replicates; r++)
					for (let c = 0; c < 3; c++) {
						const value = domRepTotals[(r * domainCount + di) * 3 + c]!;
						perReplicate[r * 3 + c] = value;
						joint[r * 3 + c]! += value;
					}
				domainMoments.set(places.domainKeys[di]!, jointMomentOf(perReplicate, replicates));
			}

			return {
				sourceId,
				...(light.scored ? { scored: light.scored } : {}),
				replicateSums: {
					roots: new Array<number>(replicates).fill(rootsPerReplicate),
					dimension: 3,
					sums,
				},
				meanExtensive,
				domainMoments,
				jointMoment: jointMomentOf(joint, replicates),
				uMoments:
					litLeafIndices.length > 0
						? {
								cells: rows.map((row) => litLeafIndices[row]!),
								moments: uMomValues,
								bands: uBandValues,
							}
						: null,
				ledger: light.ledger,
				casterStats: light.casterStats,
				aimedStats: light.aimedStats,
				undecidedDeposits: light.undecidedDeposits,
				undecidedCount: light.undecidedCount,
				totalRoots,
				elapsedMs: performance.now() - t0,
			};
		};
		// Thousands of roots may be traced again here: that makes way like any other work.
		const settled = await runCooperativeSteps(settle(), createSliceClock(), stopped);
		const result = settled?.value ?? null;
		if (!result) return null;

		return result;
	}
}

/**
 * Frozen unbiased rounding uniform in [0, 1) for CPU undecided telescoping i64 deposits.
 * Bound to run seed / replicate randomization, source identity, replicate, absolute root ordinal,
 * and lane so independent run seeds and sources never repeat a fixed rounding offset at (0, 0).
 */
export function undecidedRoundingUniform(
	randomizationId: string,
	sourceId: string,
	replicateIndex: number,
	ordinal: number,
	lane: number,
): number {
	let h = 0x811c9dc5;
	const mix = (x: number) => {
		h ^= x >>> 0;
		h = Math.imul(h, 0x01000193) >>> 0;
	};
	const mixStr = (s: string) => {
		for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
		mix(0xff);
	};
	mixStr('g4-undecided-round-v1');
	mixStr(randomizationId);
	mixStr(sourceId);
	mix(replicateIndex);
	mix(ordinal);
	mix(lane);
	// Murmur3 fmix32 avalanche
	h ^= h >>> 16;
	h = Math.imul(h, 0x85ebca6b) >>> 0;
	h ^= h >>> 13;
	h = Math.imul(h, 0xc2b2ae35) >>> 0;
	h ^= h >>> 16;
	return (h >>> 0) / 4294967296;
}
