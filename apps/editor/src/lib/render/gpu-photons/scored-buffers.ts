/**
 * The GPU side of one call that counts the roots of every goal: a meta buffer with the goals' table
 * and counts behind it, and what of the counts and of the root notes is brought back.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { hasRoom, MAP_READ, USAGE, type GpuBuffer, type GpuDevice } from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import { litCounts, type ScoredOfLight, type ScoredTable } from './scored-counts';

const OWNER = 'gpu-scored-roots';
/** Where the words of the counting begin in the uniforms of the photon kernel. */
const SCORED_WORDS = 40;

export type ScoringBuffers = {
	/** The meta of the replicates, as large as it was, with the table and the counts behind it. */
	readonly meta: GpuBuffer;
	/** Tells the kernel where they are, and whether it counts every root or only those that notes cannot name. */
	words(uniforms: Uint32Array, offset: number, all: boolean): void;
	clearCounts(): void;
	/** `[replicate * goals + goal]`. */
	readCounts(): Promise<Uint32Array>;
	release(): void;
};

/** Reads back a part of a buffer, through one of its own. */
export async function readBack(
	device: GpuDevice,
	from: GpuBuffer,
	offset: number,
	bytes: number,
): Promise<Uint32Array> {
	const buffer = device.createBuffer({
		size: Math.max(16, bytes),
		usage: USAGE.read | USAGE.to,
		label: 'gpu-photons:read',
	});
	try {
		const enc = device.createCommandEncoder();
		enc.copyBufferToBuffer(from, offset, buffer, 0, bytes);
		device.queue.submit([enc.finish()]);
		await buffer.mapAsync(MAP_READ, 0, bytes);
		const words = new Uint32Array(buffer.getMappedRange(0, bytes)).slice();
		buffer.unmap();
		return words;
	} finally {
		void letGo(device, { buffers: [buffer], leases: [] });
	}
}

/** `null` where there is no room: the roots of this call are then not counted. */
export async function openScoring(
	device: GpuDevice,
	capacity: OpticalCapacity | undefined,
	table: ScoredTable,
	metaBytes: number,
	replicates: number,
): Promise<ScoringBuffers | null> {
	const at = metaBytes / 4;
	const list = at + table.offsets.length;
	const counts = list + table.list.length;
	const countWords = replicates * table.goals;
	const bytes = 4 * (counts + countWords);
	if (table.goals === 0 || bytes > device.limits.maxStorageBufferBindingSize) return null;
	const lease: CapacityLease | null =
		capacity?.reserve(OWNER, { gpu: bytes + 4 * countWords, cpu: 8 * countWords }, 'job-scratch') ??
		null;
	if (capacity && !lease) return null;
	let meta: GpuBuffer | null = null;
	const made = await hasRoom(device, () => {
		meta = device.createBuffer({ size: bytes, usage: USAGE.storage | USAGE.from | USAGE.to });
	}).catch(() => false);
	const release = () =>
		void letGo(device, { buffers: meta ? [meta] : [], leases: [lease], hostGone: true });
	if (!made || !meta) {
		release();
		return null;
	}
	const buffer: GpuBuffer = meta;
	device.queue.writeBuffer(buffer, 4 * at, table.offsets);
	if (table.list.length) device.queue.writeBuffer(buffer, 4 * list, table.list);
	return {
		meta: buffer,
		words(uniforms, offset, all) {
			uniforms.set([at, list, counts, table.goals, all ? 1 : 0], offset + SCORED_WORDS);
		},
		clearCounts() {
			const enc = device.createCommandEncoder();
			enc.clearBuffer(buffer, 4 * counts, 4 * countWords);
			device.queue.submit([enc.finish()]);
		},
		readCounts: () => readBack(device, buffer, 4 * counts, 4 * countWords),
		release,
	};
}

/**
 * What the roots of a source are counted by, once all of them are traced; `null` when nobody waits for
 * it any more, which is asked after the last read: light that was given up is not kept either.
 *
 * Notes have no room of their own in the trace. Without it nothing is counted, since counts without the
 * notes that belong to them would be too low.
 */
export async function readScored({
	device,
	capacity,
	scoring,
	notes,
	replicates,
	ended,
}: {
	readonly device: GpuDevice;
	readonly capacity: OpticalCapacity | undefined;
	readonly scoring: { readonly buffers: ScoringBuffers; readonly table: ScoredTable } | null;
	readonly notes: { readonly from: GpuBuffer; readonly bytes: number } | null;
	readonly replicates: number;
	readonly ended: () => boolean;
}): Promise<{
	readonly found: Pick<ScoredOfLight, 'key' | 'lit' | 'counts' | 'notes'>;
	/** Once whoever keeps the light is charged for the notes. */
	release(): void;
} | null> {
	const nothing = { key: null, lit: [], counts: new Uint32Array(), notes: null };
	const bytes = notes?.bytes ?? 0;
	const lease = bytes
		? (capacity?.reserve(OWNER, { gpu: bytes, cpu: bytes }, 'job-scratch') ?? null)
		: null;
	const release = () => lease?.release();
	const room = !bytes || !capacity || lease !== null;
	let stands = false;
	try {
		const counted =
			scoring && room
				? {
						key: scoring.table.key,
						...litCounts(scoring.table, await scoring.buffers.readCounts(), replicates),
					}
				: null;
		const read = notes && room ? await readBack(device, notes.from, 0, notes.bytes) : null;
		if (ended()) return null;
		stands = true;
		return { found: { ...nothing, ...counted, notes: read }, release };
	} finally {
		if (!stands) release();
	}
}
