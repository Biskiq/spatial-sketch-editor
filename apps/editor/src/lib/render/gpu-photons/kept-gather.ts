/**
 * G4 · the light that a sky gave each cell through flat sheets, kept on the GPU for the next World.
 *
 * What a cell gathers follows from its own shape and name, the sheets, the sky, the air and what its
 * rays met. The kernel notes which parts of space those rays passed, into the open included. A cell
 * whose rays kept clear of all that has changed would gather the same light again to the last digit,
 * so its light and its evidence are taken over; the others are gathered afresh.
 */
import { groupsOf } from '../gpu-view/folding';
import { GATHER_BATCHES, type GatherCells, type GatherSetup } from '../g4/gather-block';
import type { GatherSheets } from '../g4/receiver-gather';
import { GATHERED_PLANE } from '../g4/solve-help';
import { ValueHasher } from '../g4/value-hasher';
import { nearOf, reachOf, worldObjects, type WorldObjects } from '../g4/world-objects';
import type { OpticalScene } from '../optics/scene';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import {
	COMPUTE,
	hasRoom,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import { ownedCellsOf } from './owned-gather';
import {
	GATHER_NOTE_WORDS,
	gatherItemWords,
	TAKE_OVER_UNIFORM_WORDS,
	takeOverProgram,
} from './wgsl/kept-gather';

const OWNER = 'gpu-gather-kept';
const RECOMPUTE_MS = 2500;
const NONE = 0xffffffff;
const UNIFORM_STRIDE = 256;
/** What an object of the World takes beside its text: its entry and two corners. */
const OBJECT_BYTES = 200;

type Vec3 = readonly [number, number, number];
export type GatherGrid = {
	readonly min: Vec3;
	readonly max: Vec3;
	readonly scale: Vec3;
	readonly cells: Vec3;
};

/** Where the light and the evidence of a sky lie, in values and in words. */
export type SkyPlace = {
	readonly source: number;
	readonly name: string;
	readonly planes: number;
	readonly evidence: number;
	readonly quantum: number;
	/** True for distant sources whose plane block also holds `shown` at `GATHERED_PLANE.shown`. */
	readonly hasShown: boolean;
};

/** Immutable per-cell provenance lookup for gathered planes. */
export type GatherCellOwner = (
	cell: number,
) => { readonly token: object; readonly slot: number } | null;

/*
 * Kept planes name the owners of their cells for as long as they are kept. These are made out here
 * because one made where the light was gathered would hold all of that solve as well.
 */

/** Every cell is its own, of the light with this token. */
export const ownCells =
	(token: object): GatherCellOwner =>
	(slot) => ({ token, slot });

const ownersOf =
	(tokens: readonly (object | null)[], slots: Uint32Array): GatherCellOwner =>
	(cell) => {
		const token = tokens[cell];
		return token ? { token, slot: slots[cell]! } : null;
	};

/** Everything that the light of the skies of a World follows from. */
export type SkyGather = {
	readonly cells: GatherCells;
	/** What each of the cells' materials does with light. */
	readonly looks: readonly string[];
	readonly objects: WorldObjects;
	/** The sheets as they stand and what they are made of. */
	readonly sheets: string;
	readonly sheetCount: number;
	readonly grid: GatherGrid;
	readonly places: readonly SkyPlace[];
	/** Cells that some source's reverse integral owns: no ray says where their light passed. */
	readonly owned?: readonly number[];
	/** Optional immutable per-cell provenance by source index (carried transitively across repairs). */
	readonly provenanceBySource?: ReadonlyMap<number, GatherCellOwner>;
};

type Kept = SkyGather & {
	readonly device: GpuDevice;
	readonly planes: GpuBuffer;
	readonly evidence: GpuBuffer;
	readonly id: string;
	readonly token: object;
	readonly provenanceByPlace: readonly GatherCellOwner[];
	/** One for the light with what is held here, one for the evidence. */
	leases: readonly (CapacityLease | null)[];
	readers: number;
	/** Let go of while somebody read it: it goes with the last reader. */
	left: boolean;
};

/** Light that was gathered and is not yet known to be whole. Nobody can find it before it is. */
export type KeptOffer = {
	/**
	 * Settles it, once, when nobody else reads the planes: the light is copied out of them and can be
	 * taken over from then on if it is `whole` and the GPU had room for it, and goes otherwise. The
	 * planes have to stand until this resolves; it says whether the light stayed.
	 */
	settle(whole: boolean): Promise<boolean>;
};

/** Bytes that a World's description keeps here beside what it has on the GPU. */
function hostBytesOf({ cells, looks, objects, sheets, places }: SkyGather): number {
	const { names, starts, corners, areas, frames, material, materials } = cells;
	let bytes = 2 * sheets.length + 12 * cells.count * places.length;
	for (const part of [names, starts, corners, areas, frames, material]) bytes += part.byteLength;
	for (const text of [...materials, ...looks]) bytes += 2 * text.length;
	for (const [path, { is }] of objects) bytes += 2 * (path.length + is.length) + OBJECT_BYTES;
	return bytes;
}

export const skyEvidenceWords = (cells: number, sheets: number): number =>
	cells * (GATHER_NOTE_WORDS + GATHER_BATCHES * gatherItemWords(sheets));

/** A grid over the cells and the sheets: between them lies every ray that can still find light. */
function gridOver({ corners }: GatherCells, sheets: GatherSheets): GatherGrid {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	const take = (at: ArrayLike<number>, from = 0) => {
		for (let c = 0; c < 3; c++) {
			min[c] = Math.min(min[c]!, at[from + c]!);
			max[c] = Math.max(max[c]!, at[from + c]!);
		}
	};
	for (let at = 0; at < corners.length; at += 3) take(corners, at);
	for (const { centre, u, v } of sheets.byPath.values())
		for (const [a, b] of [
			[1, 1],
			[1, -1],
			[-1, 1],
			[-1, -1],
		] as const)
			take([0, 1, 2].map((c) => centre[c]! + a * u[c]! + b * v[c]!));
	for (let c = 0; c < 3; c++) {
		const near = 2 * nearOf(Math.max(Math.abs(min[c]!), Math.abs(max[c]!)));
		min[c]! -= near;
		max[c]! += near;
	}
	const size = [0, 1, 2].map((c) => max[c]! - min[c]!);
	const cells = [1, 1, 1];
	for (let parts = 1; parts < 32 * GATHER_NOTE_WORDS; parts *= 2) {
		const wide = [0, 1, 2].reduce((a, b) => (size[b]! / cells[b]! > size[a]! / cells[a]! ? b : a));
		cells[wide]! *= 2;
	}
	return {
		min: min as unknown as Vec3,
		max: max as unknown as Vec3,
		scale: cells.map((n, c) => n / size[c]!) as unknown as Vec3,
		cells: cells as unknown as Vec3,
	};
}

/** The parts of the grid near what changed, or `null` when some of it lies outside. */
function changedParts(before: WorldObjects, now: WorldObjects, grid: GatherGrid) {
	const parts = new Uint32Array(GATHER_NOTE_WORDS);
	for (const [a, b] of [
		[before, now],
		[now, before],
	] as const)
		for (const [path, { is, min, max }] of a) {
			if (b.get(path)?.is === is) continue;
			if ([0, 1, 2].some((c) => min[c]! < grid.min[c]! || max[c]! > grid.max[c]!)) return null;
			const cell = (c: number, at: number) =>
				Math.min(grid.cells[c]! - 1, Math.max(0, Math.floor((at - grid.min[c]!) * grid.scale[c]!)));
			const near = nearOf(reachOf({ ...grid, from: grid.min }, min, max));
			const lo = [0, 1, 2].map((c) => cell(c, min[c]! - near));
			const hi = [0, 1, 2].map((c) => cell(c, max[c]! + near));
			for (let z = lo[2]!; z <= hi[2]!; z++)
				for (let y = lo[1]!; y <= hi[1]!; y++)
					for (let x = lo[0]!; x <= hi[0]!; x++) {
						const bit = x + grid.cells[0] * (y + grid.cells[1] * z);
						parts[bit >> 5]! |= 1 << (bit & 31);
					}
		}
	return parts;
}

/** Of each cell its place among those before, if it is the same cell in every number. */
export function* sameCellsSteps(
	before: Pick<SkyGather, 'cells' | 'looks'>,
	now: Pick<SkyGather, 'cells' | 'looks'>,
): Generator<void, Uint32Array, void> {
	const [a, b] = [before.cells, now.cells];
	const placeOf = new Map<number, number>();
	for (let i = 0; i < a.count; i++) placeOf.set(a.names[i]!, i);
	const out = new Uint32Array(b.count).fill(NONE);
	const lookOf = ({ cells, looks }: typeof now, i: number) => {
		const material = cells.material[i]!;
		return material < 0 ? '' : looks[material];
	};
	const alike = (i: number, j: number) => {
		const [from, to, own] = [a.starts[i]!, a.starts[i + 1]!, b.starts[j]!];
		if (to - from !== b.starts[j + 1]! - own || lookOf(before, i) !== lookOf(now, j)) return false;
		for (let k = 0; k < 4; k++) if (a.frames[4 * i + k] !== b.frames[4 * j + k]) return false;
		for (let k = 0; k < to - from; k++) if (a.areas[from + k] !== b.areas[own + k]) return false;
		for (let k = 0; k < 9 * (to - from); k++)
			if (a.corners[9 * from + k] !== b.corners[9 * own + k]) return false;
		return true;
	};
	for (let j = 0; j < b.count; j++) {
		if (j % 2048 === 2047) yield;
		const i = placeOf.get(b.names[j]!);
		if (i !== undefined && alike(i, j)) out[j] = i;
	}
	return out;
}

/**
 * Leaves out the cells that the reverse integral owns, or owned before. They were computed without
 * rays, so nothing noted what a change could have come between, and who owns a cell may differ.
 */
export function leaveOwned(
	same: Uint32Array,
	before: readonly number[],
	now: readonly number[],
): void {
	for (const cell of now) same[cell] = NONE;
	if (before.length === 0) return;
	const gone = new Set(before);
	for (const [cell, old] of same.entries()) if (gone.has(old)) same[cell] = NONE;
}

/** What a distant or sky source sends the cells, and how they ask for it, by name. */
function skyName(
	{ sources, air, seed }: GatherSetup,
	source: number,
	samples: number,
	quantum: number,
): string {
	const hasher = new ValueHasher();
	hasher.text(JSON.stringify([source, samples, seed, quantum, air.fog, air.weather]));
	hasher.text(JSON.stringify(air.rectEmitters ?? null));
	const own = sources[source]!;
	if (own.kind === 'distant') {
		hasher.text(JSON.stringify(own));
		return hasher.digest();
	}
	if (own.kind !== 'sky') throw new Error('gather-not-a-sky');
	const { field } = own;
	if (field.kind === 'uniform') hasher.text(JSON.stringify(field.radiance));
	else {
		hasher.text(`${field.columns}×${field.rows}`);
		for (const value of field.rgb) hasher.number(value);
	}
	return hasher.digest();
}

export function describeSkies(input: {
	readonly scene: OpticalScene;
	readonly setup: GatherSetup;
	readonly sheets: GatherSheets;
	/** Samples of each source in each batch. */
	readonly samples: readonly number[];
	readonly planesFrom: readonly number[];
	readonly quanta: readonly number[];
}): SkyGather {
	const { scene, setup, sheets, samples, planesFrom, quanta } = input;
	const objects = worldObjects(scene, setup.surfaces);
	const words = skyEvidenceWords(setup.cells.count, sheets.byPath.size);
	const lit = setup.sources.flatMap(({ kind }, source) =>
		(kind === 'sky' || kind === 'distant') && planesFrom[source + 1]! > planesFrom[source]!
			? [source]
			: [],
	);
	return {
		cells: setup.cells,
		looks: setup.cells.materials.map((id) => JSON.stringify(setup.receivers.get(id)) ?? ''),
		objects,
		sheets: JSON.stringify([
			sheets.groups,
			[...sheets.byPath.keys()].map((path) => [path, objects.get(path)?.is]),
		]),
		sheetCount: sheets.byPath.size,
		owned: ownedCellsOf(setup).cells,
		grid: gridOver(setup.cells, sheets),
		places: lit.map((source, i) => ({
			source,
			name: skyName(setup, source, samples[source]!, quanta[source]!),
			planes: planesFrom[source]!,
			evidence: i * words,
			quantum: quanta[source]!,
			hasShown:
				planesFrom[source + 1]! - planesFrom[source]! >= GATHERED_PLANE.values * setup.cells.count,
		})),
	};
}

export type SkyRepair = {
	readonly grid: GatherGrid;
	/**
	 * Takes the cells over that nothing changed for, and says which: a one for each, by the place of
	 * their sky. `null` when there was no room, and then nothing was written.
	 */
	take(into: {
		readonly planes: GpuBuffer;
		readonly evidence: GpuBuffer;
		readonly notes: GpuBuffer;
		/** First word of the notes of a source. */
		readonly noteOf: (source: number) => number;
		/** Words of the notes of one batch. */
		readonly noteWords: number;
	}): Promise<Uint32Array | null>;
	/** Build transitive per-cell provenance map for `taken` cells and freshly gathered cells. */
	provenanceFor(taken: Uint32Array, nowToken: object): ReadonlyMap<number, GatherCellOwner>;
	done(): void;
};

export function createKeptGather(options: {
	readonly capacity?: OpticalCapacity;
	readonly read: (
		device: GpuDevice,
		from: GpuBuffer,
		at: number,
		bytes: number,
	) => Promise<Uint32Array | null>;
}) {
	const { capacity } = options;
	let kept: Kept | null = null;
	let made = 0;
	let status = { cells: 0, taken: 0, declined: null as string | null };
	/** Cells of every sky so far: those that were asked for, and those that were taken over. */
	const all = { asked: 0, kept: 0 };
	const pipelines = new WeakMap<GpuDevice, Promise<{ pipeline: GpuPipeline; layout: unknown }>>();

	/** Light that is not settled yet; nothing is taken over from it. */
	let offered: { drop(): void } | null = null;

	const free = ({ device, planes, evidence, leases }: Kept) =>
		void letGo(device, { buffers: [planes, evidence], leases });
	const forget = (own: Kept | null) => {
		if (!own || kept !== own) return;
		kept = null;
		capacity?.unregisterCache(own.id);
		if (own.readers > 0) own.left = true;
		else free(own);
	};
	const doneWith = (own: Kept) => {
		own.readers--;
		if (own.left && own.readers === 0) free(own);
	};

	const bytesOf = (own: Kept | null) => {
		const sum = { gpu: 0, cpu: 0 };
		for (const lease of own?.leases ?? []) {
			sum.gpu += lease?.bytes().gpu ?? 0;
			sum.cpu += lease?.bytes().cpu ?? 0;
		}
		return sum;
	};
	/** Registered from out here: a cache entry made where planes are taken over would hold that solve. */
	const keep = (own: Kept) => {
		kept = own;
		capacity?.registerCache({
			id: own.id,
			owner: OWNER,
			bytes: bytesOf(own),
			recomputeCostMs: RECOMPUTE_MS,
			evict: () => forget(own),
			isPinned: () => own.readers > 0,
		});
	};

	function kernel(device: GpuDevice) {
		let ready = pipelines.get(device);
		if (!ready) {
			ready = (async () => {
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
								minBindingSize: 4 * TAKE_OVER_UNIFORM_WORDS,
							},
						},
						...[1, 2, 3].map((binding) => storage(binding, 'read-only-storage')),
						...[4, 5, 6, 7].map((binding) => storage(binding, 'storage')),
					],
				});
				const pipeline = await device.createComputePipelineAsync({
					layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
					compute: {
						module: device.createShaderModule({ code: takeOverProgram() }),
						entryPoint: 'takeOver',
					},
				});
				return { pipeline, layout };
			})();
			pipelines.set(device, ready);
			// Whoever asks next tries again.
			ready.catch(() => pipelines.delete(device));
		}
		return ready;
	}

	async function take(
		from: Kept,
		now: SkyGather,
		same: Uint32Array,
		changed: Uint32Array,
		{ planes, evidence, notes, noteOf, noteWords }: Parameters<SkyRepair['take']>[0],
	): Promise<Uint32Array | null> {
		const { device } = from;
		const n = now.cells.count;
		const pairs = now.places.flatMap((place, i) => {
			const old = from.places.find(({ name }) => name === place.name);
			return old ? [{ place, old, i }] : [];
		});
		const sizes = {
			uniform: pairs.length * UNIFORM_STRIDE,
			asked: 4 * (n + changed.length),
			taken: 4 * n * now.places.length,
		};
		const gpu = sizes.uniform + sizes.asked + sizes.taken;
		const lease = capacity?.reserve(OWNER, { gpu, cpu: sizes.asked }, 'job-scratch') ?? null;
		if (capacity && !lease) return null;
		const buffers: GpuBuffer[] = [];
		try {
			const ready = await kernel(device).catch(() => null);
			if (!ready) {
				status = { ...status, declined: 'no-kernel' };
				return null;
			}
			const { pipeline, layout } = ready;
			const made = await hasRoom(device, () => {
				for (const [size, usage] of [
					[sizes.uniform, USAGE.uniform | USAGE.to],
					[sizes.asked, USAGE.storage | USAGE.to],
					[sizes.taken, USAGE.storage | USAGE.from],
				] as const)
					buffers.push(device.createBuffer({ size, usage }));
			}).catch(() => false);
			if (!made) return null;
			const [uniform, asked, taken] = buffers as [GpuBuffer, GpuBuffer, GpuBuffer];
			device.queue.writeBuffer(asked, 0, same);
			device.queue.writeBuffer(asked, 4 * n, changed);
			const words = new Uint32Array((UNIFORM_STRIDE / 4) * pairs.length);
			for (const [k, { place, old, i }] of pairs.entries()) {
				const at = (UNIFORM_STRIDE / 4) * k;
				words.set(
					[
						n,
						from.cells.count,
						now.sheetCount,
						i * n,
						place.planes,
						old.planes,
						place.evidence,
						old.evidence,
						noteOf(place.source),
					],
					at,
				);
				new Float32Array(words.buffer)[at + 9] = place.quantum;
				words[at + 10] = noteWords;
				words[at + 11] = place.hasShown ? 1 : 0;
			}
			device.queue.writeBuffer(uniform, 0, words);
			const bound = [uniform, asked, from.planes, from.evidence, planes, evidence, notes, taken];
			const group = device.createBindGroup({
				layout,
				entries: bound.map((buffer, binding) => ({
					binding,
					resource: binding === 0 ? { buffer, size: 4 * TAKE_OVER_UNIFORM_WORDS } : { buffer },
				})),
			});
			const encoder = device.createCommandEncoder();
			const pass = encoder.beginComputePass();
			pass.setPipeline(pipeline);
			for (const k of pairs.keys()) {
				pass.setBindGroup(0, group, [k * UNIFORM_STRIDE]);
				pass.dispatchWorkgroups(...groupsOf(n, device));
			}
			pass.end();
			device.queue.submit([encoder.finish()]);
			const found = await options.read(device, taken, 0, sizes.taken);
			// What was written cannot be taken back: whoever asked starts again with empty planes.
			if (!found) throw new Error('gather-repair-unread');
			let count = 0;
			for (const one of found) count += one;
			status = { cells: n * now.places.length, taken: count, declined: null };
			all.kept += count;
			return found;
		} finally {
			void letGo(device, { buffers, leases: [lease], hostGone: true });
		}
	}

	return {
		status: () => ({ ...status, ...all, bytes: bytesOf(kept).gpu, hostBytes: bytesOf(kept).cpu }),
		warm: (device: GpuDevice) => void kernel(device),
		/** What of the World before still holds, if anything does. Held until `done`. */
		*repairSteps(device: GpuDevice, now: SkyGather): Generator<void, SkyRepair | null, void> {
			const own = kept;
			all.asked += now.cells.count * now.places.length;
			const decline = (declined: string) => {
				status = { cells: now.cells.count * now.places.length, taken: 0, declined };
				return null;
			};
			if (!own) return decline('not-kept');
			if (own.device !== device) return decline('another-device');
			if (own.sheets !== now.sheets) return decline('sheets');
			if (!now.places.some(({ name }) => own.places.some((old) => old.name === name)))
				return decline('sources');
			const changed = changedParts(own.objects, now.objects, own.grid);
			if (!changed) return decline('beyond-the-grid');
			own.readers++;
			let whole = false;
			try {
				const same = yield* sameCellsSteps(own, now);
				leaveOwned(same, own.owned ?? [], now.owned ?? []);
				whole = true;
				let held = true;
				return {
					grid: own.grid,
					take: (into) => take(own, now, same, changed, into),
					provenanceFor(taken, nowToken) {
						const map = new Map<number, GatherCellOwner>();
						const n = now.cells.count;
						for (const [placeIdx, place] of now.places.entries()) {
							const oldIdx = own.places.findIndex(({ name }) => name === place.name);
							const prevOwner = oldIdx >= 0 ? own.provenanceByPlace[oldIdx]! : null;
							const offset = placeIdx * n;
							const tokens = new Array<object | null>(n);
							const slots = new Uint32Array(n);
							for (let cell = 0; cell < n; cell++) {
								let resolved: { readonly token: object; readonly slot: number } | null = null;
								if (prevOwner && taken[offset + cell] === 1) {
									const oldCell = same[cell]!;
									if (oldCell !== NONE) resolved = prevOwner(oldCell);
								}
								if (resolved) {
									tokens[cell] = resolved.token;
									slots[cell] = resolved.slot;
								} else {
									tokens[cell] = nowToken;
									slots[cell] = cell;
								}
							}
							map.set(place.source, ownersOf(tokens, slots));
						}
						return map;
					},
					done() {
						if (held) doneWith(own);
						held = false;
					},
				};
			} finally {
				if (!whole) doneWith(own);
			}
		},
		/**
		 * Offers what was gathered in place of what was kept before, and takes its evidence. It counts for
		 * nothing until it is settled, and its light is copied no sooner: a solve needs the most room while
		 * it still reads the planes. `null` when there is nothing to keep, or what is kept is being read.
		 */
		offer(
			device: GpuDevice,
			now: SkyGather,
			from: {
				readonly planes: GpuBuffer;
				readonly evidence: GpuBuffer;
				/** Makes the evidence ours, with its charge. */
				readonly takeEvidence: () => CapacityLease | null;
			},
		): KeptOffer | null {
			const { places, cells, sheetCount } = now;
			offered?.drop();
			if (!places.length || (kept && kept.readers > 0)) return null;
			forget(kept);
			const baseValues = GATHERED_PLANE.sky * cells.count;
			const shownValues = 3 * cells.count;
			const offsets: number[] = [];
			let totalValues = 0;
			for (const place of places) {
				offsets.push(totalValues);
				totalValues += baseValues + (place.hasShown ? shownValues : 0);
			}
			const planeBytes = 8 * totalValues;
			const evidenceBytes = 4 * skyEvidenceWords(cells.count, sheetCount) * places.length;
			let lease: CapacityLease | null = null;
			const buffers: GpuBuffer[] = [];
			const copy = async (): Promise<boolean> => {
				if (!open) return false;
				lease =
					capacity?.reserve(
						OWNER,
						{ gpu: planeBytes, cpu: hostBytesOf(now) },
						'reproducible-cache',
						RECOMPUTE_MS,
					) ?? null;
				if (capacity && !lease) return false;
				return hasRoom(device, () => {
					buffers.push(device.createBuffer({ size: planeBytes, usage: USAGE.storage | USAGE.to }));
					const encoder = device.createCommandEncoder();
					for (const [i, place] of places.entries()) {
						const dst = offsets[i]!;
						encoder.copyBufferToBuffer(
							from.planes,
							8 * place.planes,
							buffers[0]!,
							8 * dst,
							8 * baseValues,
						);
						if (place.hasShown)
							encoder.copyBufferToBuffer(
								from.planes,
								8 * (place.planes + GATHERED_PLANE.shown * cells.count),
								buffers[0]!,
								8 * (dst + baseValues),
								8 * shownValues,
							);
					}
					device.queue.submit([encoder.finish()]);
				}).catch(() => false);
			};
			const charged = from.takeEvidence();
			let settled: Promise<boolean> | null = null;
			let open = true;
			const drop = () => {
				if (!open) return;
				open = false;
				if (offered === mine) offered = null;
				void letGo(device, { buffers: [...buffers, from.evidence], leases: [lease, charged] });
			};
			const mine = { drop };
			offered = mine;
			/** The evidence stands already: only the way it is charged changes, with nothing in between. */
			const chargeKept = (): CapacityLease | null => {
				charged?.release();
				return (
					capacity?.reserve(
						OWNER,
						{ gpu: evidenceBytes, cpu: 0 },
						'reproducible-cache',
						RECOMPUTE_MS,
					) ?? null
				);
			};
			const install = (): boolean => {
				if (!open || (kept && kept.readers > 0)) {
					drop();
					return false;
				}
				open = false;
				offered = null;
				forget(kept);
				const evidenceLease = chargeKept();
				const ownToken = {};
				const provenanceByPlace = places.map(
					({ source }) => now.provenanceBySource?.get(source) ?? ownCells(ownToken),
				);
				const own: Kept = {
					...now,
					places: places.map((place, i) => ({ ...place, planes: offsets[i]! })),
					device,
					planes: buffers[0]!,
					evidence: from.evidence,
					id: `${OWNER}:${made++}`,
					token: ownToken,
					provenanceByPlace,
					leases: [lease, evidenceLease],
					readers: 0,
					left: false,
				};
				if (capacity && !evidenceLease) {
					// There is no room to keep it. It is charged until the GPU is done with it all the same.
					const going = capacity.require(OWNER, { gpu: evidenceBytes, cpu: 0 }, 'job-scratch');
					free({ ...own, leases: [lease, going] });
					return false;
				}
				keep(own);
				return true;
			};
			return {
				settle(whole) {
					settled ??= (whole ? copy() : Promise.resolve(false)).then((stands) => {
						if (stands) return install();
						drop();
						return false;
					});
					return settled;
				},
			};
		},
		release: () => {
			offered?.drop();
			forget(kept);
		},
	};
}
