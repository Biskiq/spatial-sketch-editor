/**
 * G4 · the light of a source by pages of a square metre, kept from one World to the next.
 *
 * Fresh photons leave one run of rows. An edit leaves that run as it is and brings a second one, with
 * the pages that it changed; the next edit replaces that second run, never the first, until so little
 * of the first is left that all is packed again. Runs are immutable and counted: an undo, a repair and
 * the light on screen read the same rows, which are charged once, until the last of them lets go.
 */
import {
	cellPlaces,
	NO_PLACE,
	samePages,
	throughPlaces,
	type CellPlaces,
	type PageTable,
	type ResidentPageDirectory,
} from '../g4/resident-pages';
import type { KeptLight, KeptRun, PackedRows } from '../g4/solve-help';
import { hasRoom, MAP_READ, USAGE, type GpuBuffer } from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import { holdTable, type SharedTable } from '../gpu-view/shared-tables';
import type { OpticalCapacity } from '../optics/capacity';
import { packedRowBytes, type LightFields, type ResidentFieldGpuOps } from './resident-field-gpu';

const OWNER = 'gpu-resident-photons';
const RECOMPUTE_MS = 1200;
/** With more than this of the first run replaced, all is packed anew. */
const MOST_REPLACED = 1 / 2;
let nextRunId = 1;

const tables = new WeakMap<ResidentPageDirectory, PageTable>();
export function pageTableOf(directory: ResidentPageDirectory): PageTable {
	let table = tables.get(directory);
	if (!table) {
		const { pages, pageCount, pageLeaves, leafToPage, leafCount } = directory;
		tables.set(directory, (table = { pages, pageCount, pageLeaves, leafToPage, leafCount }));
	}
	return table;
}
export const pageTableBytes = ({ pageCount, leafCount }: PageTable) =>
	160 * pageCount + 8 * leafCount;

/** From one World to the next: where its cells are, and which pages have the same cells. */
export type PageStep = {
	readonly places: CellPlaces;
	readonly same: Uint32Array;
	readonly leafToPage?: Uint32Array;
};

const steps = new WeakMap<PageTable, WeakMap<PageTable, PageStep>>();
const composed = new WeakMap<CellPlaces, WeakMap<CellPlaces, CellPlaces>>();

function remembered<A extends object, B extends object, T>(
	map: WeakMap<A, WeakMap<B, T>>,
	a: A,
	b: B,
	make: () => T,
): T {
	let own = map.get(a);
	if (!own) map.set(a, (own = new WeakMap()));
	let made = own.get(b);
	if (!made) own.set(b, (made = make()));
	return made;
}

/** Every source of an edit asks for the same step, and they share the table of it on the GPU. */
export const pageStepOf = (then: PageTable, now: PageTable, leafNow: () => Uint32Array): PageStep =>
	remembered(steps, then, now, () => {
		const places = cellPlaces(leafNow(), now);
		return { places, same: samePages(then, now, places), leafToPage: now.leafToPage };
	});

/** Pages that cannot be as they were: other cells, or light that is in the second run already. */
export function pagesAtOnce({ same }: PageStep, light: KeptLight): Uint32Array {
	const before = light.replaced?.pages;
	return Uint32Array.from(same, (page) => (page === NO_PLACE || before?.[page] ? 1 : 0));
}

/** GPU bytes of these lights, with what they share counted once. */
export function lightBytes(lights: Iterable<KeptLight>): number {
	const runs = new Set<KeptRun>();
	let bytes = 0;
	for (const { base, replaced } of lights) {
		runs.add(base);
		if (!replaced) continue;
		runs.add(replaced.run);
		bytes += replaced.pageFlags.size;
	}
	for (const run of runs) bytes += run.bytes;
	return bytes;
}

/** GPU bytes that are free once each of these lights is let go of, as often as it is named. */
export function bytesFreedBy(lights: Iterable<KeptLight>): number {
	const count = <T>(all: Iterable<T>) => {
		const counts = new Map<T, number>();
		for (const one of all) counts.set(one, (counts.get(one) ?? 0) + 1);
		return counts;
	};
	let bytes = 0;
	const runs: KeptRun[] = [];
	for (const [light, times] of count(lights)) {
		if (light.holders() > times) continue;
		runs.push(light.base);
		if (!light.replaced) continue;
		runs.push(light.replaced.run);
		bytes += light.replaced.pageFlags.size;
	}
	for (const [run, times] of count(runs)) if (run.holders() <= times) bytes += run.bytes;
	return bytes;
}

export type LightKeeper = {
	/** Of one scope for a whole edit: its light counts only if everything that made it had room. */
	readonly ops: ResidentFieldGpuOps;
	readonly capacity: OpticalCapacity | undefined;
	readonly replicates: number;
	readonly cells: number;
	readonly leafQ: number;
	readonly momentQ: number;
	readonly ended: () => boolean;
};

const fieldsOf = ({ replicates, cells }: LightKeeper, { leaf, moment }: LightFields) =>
	[
		{ field: leaf, rows: replicates * cells, words: 6 },
		{ field: moment, rows: cells, words: 80 },
	] as const;
const runBytes = ([lit, litMoment]: readonly number[]) =>
	packedRowBytes(lit!, 6) + packedRowBytes(litMoment!, 80);

async function packRun(
	keeper: LightKeeper,
	from: LightFields,
	counts: readonly number[],
): Promise<KeptRun | null> {
	const { ops, capacity, cells, ended } = keeper;
	const { device } = ops;
	const bytes = runBytes(counts);
	const lease =
		capacity?.reserve(OWNER, { gpu: bytes, cpu: 0 }, 'reproducible-cache', RECOMPUTE_MS) ?? null;
	if (capacity && !lease) return null;
	const buffers: GpuBuffer[] = [];
	const free = () => void letGo(device, { buffers, leases: [lease] });
	const rows = (count: number, words: number): PackedRows => {
		const [index, data] = [4 * count, 4 * count * words].map((size) => {
			const usage = USAGE.storage | USAGE.from | USAGE.to;
			const buffer = device.createBuffer({ size: Math.max(16, size), usage });
			buffers.push(buffer);
			return buffer;
		}) as [GpuBuffer, GpuBuffer];
		return { count, words, index, data };
	};
	let packed = false;
	let leafRows!: PackedRows;
	let momentRows!: PackedRows;
	try {
		const room = hasRoom(device, () => {
			leafRows = rows(counts[0]!, 6);
			momentRows = rows(counts[1]!, 80);
		}).catch(() => false);
		if (!momentRows) return null;
		const [leafField, momentField] = fieldsOf(keeper, from);
		const packing = ops.packRows([
			{ ...leafField, ...leafRows },
			{ ...momentField, ...momentRows },
		]);
		packed = (await Promise.all([room, packing, ops.sure()])).every(Boolean) && !ended();
	} finally {
		if (!packed) free();
	}
	if (!packed) return null;
	let holders = 1;
	const id = nextRunId++;
	return {
		id,
		leafRows,
		momentRows,
		cells,
		bytes,
		holders: () => holders,
		hold: () => void holders++,
		letGo: () => {
			if (holders > 0 && --holders === 0) free();
		},
	};
}

/** A light of these runs. It takes them over, and lets go of them with its last holder. */
function lightOf(
	{ ops, cells, leafQ, momentQ }: LightKeeper,
	base: KeptRun,
	replaced: KeptLight['replaced'],
	free: () => void,
	leafToPage?: Uint32Array,
): KeptLight {
	let holders = 1;
	const baseId = base.id ?? 0;
	const replacedId = replaced?.run.id ?? 0;
	let oldLeafOf: Int32Array | null = null;
	const cellOwner = (cell: number): { readonly runId: number; readonly slot: number } => {
		if (!replaced || !leafToPage) return { runId: baseId, slot: cell };
		const pg = leafToPage[cell]!;
		if (replaced.pages[pg]) return { runId: replacedId, slot: cell };
		if (!oldLeafOf) {
			oldLeafOf = new Int32Array(cells).fill(-1);
			const words = replaced.places.words;
			for (let old = 0; 2 * old < words.length; old++) {
				const nowCell = words[2 * old]!;
				if (nowCell < cells) oldLeafOf[nowCell] = old;
			}
		}
		return { runId: baseId, slot: oldLeafOf[cell]! };
	};
	return {
		device: ops.device,
		cells,
		base,
		replaced,
		leafQ,
		momentQ,
		cellOwner,
		bytes: base.bytes + (replaced ? replaced.run.bytes + replaced.pageFlags.size : 0),
		holders: () => holders,
		hold: () => void holders++,
		letGo: () => {
			if (!(holders > 0) || --holders > 0) return;
			base.letGo();
			replaced?.run.letGo();
			free();
		},
	};
}

/** The light of photons that were all traced. */
export const keepWhole = (keeper: LightKeeper, from: LightFields): Promise<KeptLight | null> =>
	packWhole({ ...keeper, ops: keeper.ops.scope() }, from);

async function packWhole(keeper: LightKeeper, from: LightFields): Promise<KeptLight | null> {
	const counts = await keeper.ops.countRows([...fieldsOf(keeper, from)]);
	if (!counts || keeper.ended()) return null;
	const run = await packRun(keeper, from, counts as number[]);
	return run && lightOf(keeper, run, null, () => undefined);
}

/** The pages of an edit while they are being replaced. */
export type PageEdit = {
	readonly placeRows: GpuBuffer;
	/** Of the old roots, by the cells of the World before; empty until it is written. */
	readonly taken: LightFields;
	/** After the new roots: brings the light that was kept to every page that they changed. */
	replace(into: LightFields, lost: { buffer: GpuBuffer; word: number }): Promise<boolean>;
	/** The light of the present World; all of `into` that is not of a replaced page is empty. */
	keep(into: LightFields): Promise<KeptLight | null>;
	release(): void;
};
export type PageOutcome = {
	readonly pages: number;
	readonly replaced: number;
	/** Bytes that stay where they are, and those that were packed. */
	readonly sharedBytes: number;
	readonly newBytes: number;
};

/** Room to edit the pages of `light`, which it holds until it is released; `null` without it. */
export async function openPageEdit(
	keeper: LightKeeper,
	light: KeptLight,
	{ before, step }: { readonly before: PageTable; readonly step: PageStep },
	taken: LightFields,
	done: (outcome: PageOutcome) => void,
): Promise<PageEdit | null> {
	const { ops, capacity, replicates, cells, ended } = keeper;
	const { device } = ops;
	const { places } = step;
	const pages = step.same.length;
	const size = Math.max(16, 4 * pages);
	const tables: SharedTable[] = [];
	const buffers: GpuBuffer[] = [];
	const lease = capacity?.reserve(OWNER, { gpu: 2 * size, cpu: size }, 'job-scratch') ?? null;
	light.hold();
	let open = true;
	const release = () => {
		if (!open) return;
		open = false;
		light.letGo();
		for (const table of tables) table.release();
		void letGo(device, { buffers, leases: [lease] });
	};
	try {
		if (capacity && !lease) return (release(), null);
		if (before.leafCount !== light.cells) throw new Error('light of another World');
		const table = await holdTable(device, 'cell-places', places.words, capacity);
		if (typeof table === 'string') return (release(), null);
		tables.push(table);
		let flags!: GpuBuffer;
		let read!: GpuBuffer;
		const room = await hasRoom(device, () => {
			flags = device.createBuffer({
				size,
				usage: USAGE.storage | USAGE.from | USAGE.to,
			});
			buffers.push(flags);
			read = device.createBuffer({
				size,
				usage: USAGE.read | USAGE.to,
				label: 'gpu-kept-light:read',
			});
			buffers.push(read);
		}).catch(() => false);
		if (!room || ended()) return (release(), null);
		device.queue.writeBuffer(flags, 0, pagesAtOnce(step, light));
		const input = (into: LightFields, lost: { buffer: GpuBuffer; word: number }) => ({
			light,
			taken,
			into,
			replicates,
			placeRows: table.buffer,
			cells,
			flags,
			lost,
		});
		let lostIn: { buffer: GpuBuffer; word: number } | null = null;
		return {
			placeRows: table.buffer,
			taken,
			replace(into, lost) {
				lostIn = lost;
				return ops.replacePages(input(into, lost));
			},
			async keep(into) {
				const enc = device.createCommandEncoder();
				enc.copyBufferToBuffer(flags, 0, read, 0, size);
				device.queue.submit([enc.finish()]);
				const [counts] = await Promise.all([
					ops.countRows([...fieldsOf(keeper, into)]),
					read.mapAsync(MAP_READ, 0, size),
				]);
				const replaced = new Uint32Array(read.getMappedRange(0, size)).slice(0, pages);
				read.unmap();
				if (!counts || ended()) return null;
				if (runBytes(counts as number[]) > MOST_REPLACED * light.base.bytes) {
					if (!lostIn || !(await ops.bringRest(input(into, lostIn)))) return null;
					const whole = await packWhole(keeper, into);
					if (whole)
						done({
							pages,
							replaced: pages,
							sharedBytes: 0,
							newBytes: whole.bytes,
						});
					return whole;
				}
				return keepReplaced(replaced, counts as number[], into);
			},
			release,
		};
	} catch (error) {
		release();
		throw error;
	}

	async function keepReplaced(
		replaced: Uint32Array,
		counts: readonly number[],
		into: LightFields,
	): Promise<KeptLight | null> {
		// From the World of the first run, by way of the one between.
		const since = light.replaced
			? remembered(composed, light.replaced.places, places, () =>
					throughPlaces(light.replaced!.places, places),
				)
			: places;
		const flagBytes = { gpu: size, cpu: 4 * pages };
		const own = capacity?.reserve(OWNER, flagBytes, 'reproducible-cache', RECOMPUTE_MS) ?? null;
		if (capacity && !own) return null;
		const held: GpuBuffer[] = [];
		let table: SharedTable | null = null;
		let run: KeptRun | null = null;
		const free = () => {
			table?.release();
			void letGo(device, { buffers: held, leases: [own] });
		};
		let kept: KeptLight | null = null;
		try {
			const found = await holdTable(device, 'cell-places', since.words, capacity);
			if (typeof found === 'string') return null;
			table = found;
			const room = await hasRoom(device, () => {
				held.push(
					device.createBuffer({
						size,
						usage: USAGE.storage | USAGE.from | USAGE.to,
					}),
				);
			}).catch(() => false);
			if (!room || ended()) return null;
			device.queue.writeBuffer(held[0]!, 0, replaced);
			run = await packRun(keeper, into, counts);
			if (!run) return null;
			light.base.hold();
			kept = lightOf(
				keeper,
				light.base,
				{
					run,
					pages: replaced,
					pageFlags: held[0]!,
					places: since,
					placeRows: found.buffer,
				},
				free,
				step.leafToPage,
			);
			done({
				pages,
				replaced: replaced.reduce((sum, flag) => sum + flag, 0),
				sharedBytes: light.base.bytes,
				newBytes: run.bytes + size,
			});
			return kept;
		} finally {
			if (!kept) free();
		}
	}
}
