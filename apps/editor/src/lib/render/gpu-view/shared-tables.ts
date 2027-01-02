/**
 * G4 · tables of a World that several kernels read, on the GPU once.
 *
 * Paths, pilots, gathers, exchange rays and the view all ask the same geometry and materials what a
 * ray meets. Whoever asks first brings a table to the device; the others hold the same buffer. After
 * an edit the new table starts as a copy of the last one of its kind, and only what differs is
 * written. The old one stays for as long as somebody reads it, an undo or a repair for example.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { hasRoom, USAGE, type GpuBuffer, type GpuDevice, wasLeft } from './device';
import { letGo } from './let-go';

export type TableWords = Uint32Array | Float32Array;
/** What a table is of. The last of each kind is what the next one is made from. */
export type TableKind =
	| 'geometry'
	| 'materials'
	| 'sheet-materials'
	| 'view-sources'
	| 'view-patches'
	| 'cell-places'
	| 'patch-places';

export type SharedTable = {
	readonly buffer: GpuBuffer;
	/** May be called more than once. */
	release(): void;
};

type Entry = {
	readonly kind: TableKind;
	readonly words: TableWords;
	readonly id: string;
	buffer: GpuBuffer | null;
	lease: CapacityLease | null;
	readonly capacity: OpticalCapacity | undefined;
	holders: number;
	gone: boolean;
	ready: Promise<'optical-budget' | 'buffer-size' | 'out-of-memory' | null>;
};

type Tables = {
	readonly byWords: Map<TableWords, Entry>;
	readonly last: Map<TableKind, Entry>;
	/** Whether the last ones are not to wait for another World. */
	closing: boolean;
};

const OWNER = 'gpu-shared-tables';
/** Equal words between two changed ones that are written along with them. */
const GAP_WORDS = 64;
/** Rebuilding one costs the packing and the upload. */
const RECOMPUTE_MS = 60;

const devices = new WeakMap<GpuDevice, Tables>();
let serial = 0;
const counts = { made: 0, joined: 0, writtenBytes: 0, copiedBytes: 0 };

/** Every table that is on a device. */
const standing = new Set<Entry>();

/**
 * What was done so far: tables brought, holders that found one there, and bytes sent or copied. And
 * what stands now, by kind: a World has one table of each, however many read it.
 */
export function sharedTableCounts() {
	const now: Partial<Record<TableKind, { tables: number; holders: number; bytes: number }>> = {};
	for (const { kind, holders, words } of standing) {
		const own = (now[kind] ??= { tables: 0, holders: 0, bytes: 0 });
		own.tables++;
		own.holders += holders;
		own.bytes += Math.max(16, words.byteLength);
	}
	return { ...counts, now };
}

/** Where two tables differ, as `[from, to)` in words (including any grown tail). */
export function changedRanges(before: TableWords, after: TableWords): [number, number][] {
	const wordsOf = ({ buffer, byteOffset, length }: TableWords) =>
		new Uint32Array(buffer, byteOffset, length);
	const [a, b] = [wordsOf(before), wordsOf(after)];
	const common = Math.min(a.length, b.length);
	const ranges: [number, number][] = [];
	for (let i = 0; i < common; i++) {
		if (a[i] === b[i]) continue;
		const last = ranges.at(-1);
		if (last && i - last[1] < GAP_WORDS) last[1] = i + 1;
		else ranges.push([i, i + 1]);
	}
	if (b.length > common) {
		const last = ranges.at(-1);
		if (last && common - last[1] < GAP_WORDS) last[1] = b.length;
		else ranges.push([common, b.length]);
	}
	return ranges;
}

function tablesOf(device: GpuDevice): Tables {
	let tables = devices.get(device);
	if (!tables) {
		const made: Tables = { byWords: new Map(), last: new Map(), closing: false };
		tables = made;
		devices.set(device, made);
		void device.lost.then(() => {
			made.last.clear();
			for (const entry of [...made.byWords.values()]) drop(device, made, entry);
		});
	}
	return tables;
}

function drop(device: GpuDevice, tables: Tables, entry: Entry): void {
	if (entry.gone) return;
	entry.gone = true;
	standing.delete(entry);
	if (tables.byWords.get(entry.words) === entry) tables.byWords.delete(entry.words);
	if (tables.last.get(entry.kind) === entry) tables.last.delete(entry.kind);
	entry.capacity?.unregisterCache(entry.id);
	void letGo(device, { buffers: entry.buffer ? [entry.buffer] : [], leases: [entry.lease] });
	entry.buffer = null;
	entry.lease = null;
}

async function bring(
	device: GpuDevice,
	tables: Tables,
	entry: Entry,
): Promise<Awaited<Entry['ready']>> {
	const { kind, words, capacity } = entry;
	const size = Math.max(16, words.byteLength);
	if (size > device.limits.maxStorageBufferBindingSize) return 'buffer-size';
	// The words themselves stay on the host for the next table to be compared with.
	const bytes = { gpu: size, cpu: words.byteLength };
	entry.lease = capacity?.reserve(OWNER, bytes, 'reproducible-cache', RECOMPUTE_MS) ?? null;
	if (capacity && !entry.lease) return 'optical-budget';
	const room = await hasRoom(device, () => {
		const usage = USAGE.storage | USAGE.from | USAGE.to;
		entry.buffer = device.createBuffer({ size, usage, label: `${OWNER}:${kind}` });
	}).catch(() => false);
	if (entry.gone) return 'out-of-memory';
	if (!room) {
		if (!wasLeft(device)) capacity?.noteShortage();
		return 'out-of-memory';
	}
	const before = tables.last.get(kind);
	const from = before?.buffer ? before : null;
	const common = from ? Math.min(from.words.length, words.length) : 0;
	const ranges = from
		? changedRanges(from.words, words)
		: words.length > 0
			? [[0, words.length] as const]
			: [];
	const written = ranges.reduce((sum, [a, b]) => sum + b - a, 0);
	if (from && common > 0 && written < words.length / 2) {
		const copyBytes = 4 * common;
		const encoder = device.createCommandEncoder();
		encoder.copyBufferToBuffer(from.buffer!, 0, entry.buffer!, 0, copyBytes);
		device.queue.submit([encoder.finish()]);
		for (const [a, b] of ranges) device.queue.writeBuffer(entry.buffer!, 4 * a, words, a, b - a);
		counts.copiedBytes += copyBytes;
		counts.writtenBytes += 4 * written;
	} else if (words.length > 0) {
		device.queue.writeBuffer(entry.buffer!, 0, words);
		counts.writtenBytes += words.byteLength;
	}
	counts.made++;
	standing.add(entry);
	tables.last.set(kind, entry);
	if (before && before !== entry && before.holders === 0) drop(device, tables, before);
	capacity?.registerCache({
		id: entry.id,
		owner: OWNER,
		bytes,
		recomputeCostMs: RECOMPUTE_MS,
		isPinned: () => entry.holders > 0,
		evict: () => drop(device, tables, entry),
	});
	return null;
}

/** Nobody is about to ask for tables here: those that are held go with their last holder, the rest now. */
export function closeTables(device: GpuDevice): void {
	const tables = devices.get(device);
	if (!tables) return;
	tables.closing = true;
	for (const entry of [...tables.byWords.values()])
		if (entry.holders === 0) drop(device, tables, entry);
}

/**
 * Holds the buffer with these words, which must never change; whoever has the same array shares it.
 * A string says why there is none.
 */
export async function holdTable(
	device: GpuDevice,
	kind: TableKind,
	words: TableWords,
	capacity?: OpticalCapacity,
): Promise<SharedTable | 'optical-budget' | 'buffer-size' | 'out-of-memory'> {
	const tables = tablesOf(device);
	tables.closing = false;
	let entry = tables.byWords.get(words);
	if (entry) counts.joined++;
	else {
		const made: Entry = {
			kind,
			words,
			id: `${OWNER}:${++serial}`,
			buffer: null,
			lease: null,
			capacity,
			holders: 0,
			gone: false,
			ready: Promise.resolve(null),
		};
		entry = made;
		tables.byWords.set(words, made);
		made.ready = bring(device, tables, made).catch(() => 'out-of-memory' as const);
	}
	const held = entry;
	held.holders++;
	const refused = await held.ready;
	let open = true;
	const release = () => {
		if (!open) return;
		open = false;
		// The last of its kind stays for the next World, until its room is needed.
		if (--held.holders > 0) return;
		if (tables.closing || tables.last.get(held.kind) !== held) drop(device, tables, held);
	};
	if (refused || held.gone) {
		release();
		return refused ?? 'out-of-memory';
	}
	return { buffer: held.buffer!, release };
}
