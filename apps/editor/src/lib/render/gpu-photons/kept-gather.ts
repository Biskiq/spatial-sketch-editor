/**
 * G4 · the light that a sky gave each cell through flat sheets, kept on the GPU for the next World.
 *
 * What a cell gathers follows from its own shape and name, the sheets, the sky, the air and what its
 * rays met. The kernel notes which parts of space those rays passed, into the open included. A cell
 * whose rays kept clear of all that has changed would gather the same light again to the last digit,
 * so its light and its evidence are taken over; the others are gathered afresh.
 */
import { GATHER_BATCHES, type GatherCells, type GatherSetup } from '../g4/gather-block';
import type { GatherSheets } from '../g4/receiver-gather';
import { GATHERED_PLANE } from '../g4/solve-help';
import { ValueHasher } from '../g4/value-hasher';
import { worldObjects, type WorldObjects } from '../g4/world-objects';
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
/** How near to a cell of the grid something counts as inside it, in metres. */
const NEAR_M = 1e-3;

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
};

type Kept = SkyGather & {
	readonly device: GpuDevice;
	readonly planes: GpuBuffer;
	readonly evidence: GpuBuffer;
	readonly id: string;
	readonly lease: CapacityLease | null;
	readers: number;
};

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
		min[c]! -= 2 * NEAR_M;
		max[c]! += 2 * NEAR_M;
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
			const lo = [0, 1, 2].map((c) => cell(c, min[c]! - NEAR_M));
			const hi = [0, 1, 2].map((c) => cell(c, max[c]! + NEAR_M));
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

/** What a sky sends the cells, and how they ask for it, by name. */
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
		kind === 'sky' && planesFrom[source + 1]! > planesFrom[source]! ? [source] : [],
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
		grid: gridOver(setup.cells, sheets),
		places: lit.map((source, i) => ({
			source,
			name: skyName(setup, source, samples[source]!, quanta[source]!),
			planes: planesFrom[source]!,
			evidence: i * words,
			quantum: quanta[source]!,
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

	const forget = (own: Kept | null) => {
		if (!own || kept !== own) return;
		kept = null;
		capacity?.unregisterCache(own.id);
		void letGo(own.device, { buffers: [own.planes, own.evidence], leases: [own.lease] });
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
			ready.catch(() => {});
			pipelines.set(device, ready);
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
		const { pipeline, layout } = await kernel(device);
		const buffers: GpuBuffer[] = [];
		try {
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
				pass.dispatchWorkgroups(Math.ceil(n / 64));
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
			void letGo(device, { buffers, leases: [lease] });
		}
	}

	return {
		status: () => ({ ...status, ...all, bytes: kept?.lease?.bytes().gpu ?? 0 }),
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
				whole = true;
				let held = true;
				return {
					grid: own.grid,
					take: (into) => take(own, now, same, changed, into),
					done() {
						if (held) own.readers--;
						held = false;
					},
				};
			} finally {
				if (!whole) own.readers--;
			}
		},
		/** Keeps what was gathered in place of what was kept before: its light copied, its evidence taken. */
		keep(
			device: GpuDevice,
			now: SkyGather,
			from: {
				readonly planes: GpuBuffer;
				readonly evidence: GpuBuffer;
				/** Makes the evidence ours, with its charge. */
				readonly takeEvidence: () => CapacityLease | null;
			},
		): (() => void) | null {
			const { places, cells, sheetCount } = now;
			if (!places.length || (kept && kept.readers > 0)) return null;
			forget(kept);
			const values = GATHERED_PLANE.sky * cells.count;
			const planeBytes = 8 * values * places.length;
			const evidenceBytes = 4 * skyEvidenceWords(cells.count, sheetCount) * places.length;
			const gpu = planeBytes + evidenceBytes;
			const charged = from.takeEvidence();
			// It stands already: only the way it is charged changes.
			charged?.release();
			const lease =
				capacity?.reserve(OWNER, { gpu, cpu: 0 }, 'reproducible-cache', RECOMPUTE_MS) ?? null;
			if (capacity && !lease) {
				void letGo(device, { buffers: [from.evidence], leases: [] });
				return null;
			}
			const buffers: GpuBuffer[] = [];
			const room = hasRoom(device, () => {
				buffers.push(device.createBuffer({ size: planeBytes, usage: USAGE.storage | USAGE.to }));
				const encoder = device.createCommandEncoder();
				for (const [i, place] of places.entries())
					encoder.copyBufferToBuffer(
						from.planes,
						8 * place.planes,
						buffers[0]!,
						8 * values * i,
						8 * values,
					);
				device.queue.submit([encoder.finish()]);
			}).catch(() => false);
			const own: Kept = {
				...now,
				places: places.map((place, i) => ({ ...place, planes: values * i })),
				device,
				planes: buffers[0]!,
				evidence: from.evidence,
				id: `${OWNER}:${made++}`,
				lease,
				readers: 0,
			};
			kept = own;
			capacity?.registerCache({
				id: own.id,
				owner: OWNER,
				bytes: { gpu, cpu: 0 },
				recomputeCostMs: RECOMPUTE_MS,
				evict: () => forget(own),
				isPinned: () => own.readers > 0,
			});
			void room.then((stands) => !stands && forget(own));
			return () => forget(own);
		},
		release: () => forget(kept),
	};
}
