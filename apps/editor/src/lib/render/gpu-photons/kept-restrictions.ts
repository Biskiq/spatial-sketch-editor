/**
 * G4 C1e · how the cells of a light field share themselves out among patches, kept on the device.
 * The light of one World is projected more than once, and an undo projects what stood before: only
 * the light differs then. What is kept never changes, so a projection may read it while others come
 * and go.
 */
import { hasRoom, USAGE, type GpuBuffer, type GpuDevice } from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import { changedRanges } from '../gpu-view/shared-tables';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';

export type Restriction = {
	readonly rowPtr: Uint32Array;
	readonly cellIdx: Uint32Array;
	readonly areaShare: Float32Array;
	readonly cellRho: Float32Array;
};
type Words = Uint32Array | Float32Array;
const partsOf = ({ rowPtr, cellIdx, areaShare, cellRho }: Restriction): Words[] => [
	rowPtr,
	cellIdx,
	areaShare,
	cellRho,
];

const OWNER = 'gpu-d1-restriction';
/** The World on show and the one that an undo brings back. */
const KEPT = 2;
const REMAKE_MS = 20;
let serial = 0;

const bitsOf = (words: Words) => new Uint32Array(words.buffer, words.byteOffset, words.length);
function same(a: Words, b: Words): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	// By their bits: a zero of the other sign is another number to a kernel.
	const [mine, theirs] = [bitsOf(a), bitsOf(b)];
	for (let i = 0; i < mine.length; i++) if (mine[i] !== theirs[i]) return false;
	return true;
}

type Kept = {
	readonly id: string;
	/** Copies of its own: nobody else may change what is compared with. */
	readonly parts: readonly Words[];
	readonly buffers: readonly GpuBuffer[];
	readonly lease: CapacityLease | null;
	users: number;
	gone: boolean;
};
export type HeldRestriction = {
	/** Rows, cells, shares and reflectance, in this order. */
	readonly buffers: readonly GpuBuffer[];
	/** Must be called once the work that reads it was submitted and is done. */
	release(): void;
};

export function createKeptRestrictions(device: GpuDevice, capacity?: OpticalCapacity) {
	/** The last one used stands last. */
	const kept: Kept[] = [];
	const counts = { made: 0, reused: 0, writtenBytes: 0, copiedBytes: 0 };
	let lost = false;
	/** Raised by each teardown: what was asked for before it must not be installed after it. */
	let cleared = 0;

	const free = ({ buffers, lease }: Kept) =>
		void letGo(device, { buffers: [...buffers], leases: [lease] });
	function drop(one: Kept) {
		if (one.gone) return;
		one.gone = true;
		kept.splice(kept.indexOf(one), 1);
		capacity?.unregisterCache(one.id);
		if (!one.users) free(one);
	}
	function use(one: Kept): HeldRestriction {
		one.users++;
		let held = true;
		return {
			buffers: one.buffers,
			release() {
				if (!held) return;
				held = false;
				if (!--one.users && one.gone) free(one);
			},
		};
	}
	function find(parts: readonly Words[]): Kept | null {
		const at = kept.findLastIndex((one) => one.parts.every((part, i) => same(part, parts[i]!)));
		if (at < 0) return null;
		const [one] = kept.splice(at, 1);
		kept.push(one!);
		capacity?.touchCache(one!.id);
		counts.reused++;
		return one!;
	}

	return {
		/** `null` where the device has no room for it, fails on it, is gone or was cleared meanwhile. */
		async hold(asked: Restriction): Promise<HeldRestriction | null> {
			if (lost) return null;
			const parts = partsOf(asked);
			const there = find(parts);
			if (there) return use(there);
			const sizes = parts.map(({ byteLength }) => Math.max(16, byteLength));
			const gpu = sizes.reduce((sum, size) => sum + size, 0);
			const cpu = parts.reduce((sum, { byteLength }) => sum + byteLength, 0);
			const lease = capacity?.reserve(OWNER, { gpu, cpu }, 'reproducible-cache', REMAKE_MS) ?? null;
			if (capacity && !lease) return null;
			const asOf = cleared;
			const buffers: GpuBuffer[] = [];
			let installed = false;
			try {
				const copies = parts.map((part) => part.slice());
				const made = await hasRoom(device, () => {
					for (const size of sizes)
						buffers.push(
							device.createBuffer({ size, usage: USAGE.storage | USAGE.from | USAGE.to }),
						);
				});
				if (!made || lost || cleared !== asOf) return null;
				// Whoever asked for the same meanwhile was served first.
				const meanwhile = find(copies);
				if (meanwhile) return use(meanwhile);
				const prev = kept.at(-1) ?? null;
				for (const [i, copy] of copies.entries()) {
					const before = prev?.parts[i];
					const common = before ? Math.min(before.length, copy.length) : 0;
					const ranges = before ? changedRanges(before, copy) : null;
					const written = ranges ? ranges.reduce((sum, [a, b]) => sum + b - a, 0) : copy.length;
					if (prev && common > 0 && ranges && written < copy.length / 2) {
						const copyBytes = 4 * common;
						const enc = device.createCommandEncoder();
						enc.copyBufferToBuffer(prev.buffers[i]!, 0, buffers[i]!, 0, copyBytes);
						device.queue.submit([enc.finish()]);
						for (const [a, b] of ranges)
							device.queue.writeBuffer(buffers[i]!, 4 * a, copy, a, b - a);
						counts.copiedBytes += copyBytes;
						counts.writtenBytes += 4 * written;
					} else {
						device.queue.writeBuffer(buffers[i]!, 0, copy);
						counts.writtenBytes += copy.byteLength;
					}
				}
				counts.made++;
				const id = `${OWNER}:${++serial}`;
				const one: Kept = { id, parts: copies, buffers, lease, users: 0, gone: false };
				capacity?.registerCache({
					id,
					owner: OWNER,
					bytes: { gpu, cpu },
					recomputeCostMs: REMAKE_MS,
					yields: true,
					isPinned: () => one.users > 0,
					evict: () => drop(one),
				});
				kept.push(one);
				installed = true;
				const held = use(one);
				while (kept.length > KEPT) drop(kept[0]!);
				return held;
			} catch {
				// A device that throws on it has no room for it: the caller takes its other way.
				return null;
			} finally {
				if (!installed) void letGo(device, { buffers, leases: [lease] });
			}
		},
		status: () => ({ ...counts, kept: kept.length }),
		/** Gives up all of it; with its device, for good. */
		clear(gone = false) {
			lost ||= gone;
			cleared++;
			for (const one of [...kept]) drop(one);
		},
	};
}
